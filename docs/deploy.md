# Running Lanes independently

The former application, sync and Storybook services and their DNS records have been retired.
This repository has no live deployment. CI builds and tests the app with disposable fixtures.
Operators supply configuration through the process environment. The server never needs access
to an external configuration service.

## Run locally

1. Use Node 24, pnpm 12, Git and a PostgreSQL database with logical replication enabled.
   For a disposable local database, start the following container and wait until it is ready.

   ```sh
   docker run --rm -d --name lanes-pg -p 127.0.0.1:5432:5432 -e POSTGRES_PASSWORD=pass postgres:17 -c wal_level=logical
   until docker exec lanes-pg pg_isready -h 127.0.0.1 -U postgres; do sleep 1; done
   docker exec lanes-pg psql -U postgres -c 'create schema lanes'
   ```

2. Copy [`.env.example`](../.env.example) to `.env`. For the local database above set
   `DATABASE_URL=postgres://postgres:pass@127.0.0.1:5432/postgres`. Leave the sign-in settings
   empty to browse public repositories anonymously. Keep real secrets out of Git and images.
3. Install, build and run the server. Open `http://localhost:8787`.

   ```sh
   pnpm install --frozen-lockfile
   pnpm build
   node --env-file=.env dist/server/server.mjs
   ```

If you already export the variables, use `pnpm start` or `pnpm dev:server` for auto-reload.
Run `pnpm storybook` for local component development. Stories use offline fixtures.

## Server

The server (`src/server/main.ts`, bundled to `dist/server/server.mjs`) serves:

- the web app (static files from `STATIC_DIR`, with SPA fallback),
- OpenID Connect (OIDC) sign-in (`/auth/login`, `/auth/callback`, `POST /auth/logout`),
- connecting a GitHub account (`/auth/github/connect`, `/auth/github/callback`,
  `POST /auth/github/disconnect`),
- the shared API at `/api/v1` (GitHub repositories only; local repositories are served by the
  `git-graph` CLI companion on the user's machine),
- GitHub webhooks at `POST /webhooks/github`,
- real-time updates over Server-Sent Events (`/api/v1/repositories/:id/events`),
- `GET /health`.

The server runs in one Node process. PostgreSQL holds durable data. The SQLite replica used
by [Zero sync](#zero-sync) is a disposable cache.

- **Accounts** (PostgreSQL, schema `lanes`) are keyed by the verified OIDC
  `(issuer, subject)` pair. Email is profile data. GitHub user-to-server
  tokens are stored encrypted (AES-256-GCM, `TOKEN_ENCRYPTION_KEY`, bound to their row), refreshed
  by the server, and never sent to the browser. One GitHub account connects to one Lanes account.
- **Sessions** live in the browser as one sealed cookie (AES-256-GCM, key from `SESSION_SECRET`)
  holding the account id and in-flight sign-ins. They survive restarts and redeploys.
- **Everything else is an in-memory cache** that is safe to lose: the event hub, the poller, the
  GitHub response cache, recent webhook delivery ids, recently seen sessions and ended session ids.
  After a restart, clients reconnect and resync; a webhook redelivered across a restart is
  processed again, which is safe because processing is idempotent.

### Sign-in and GitHub

1. Register a **public client** with an OIDC provider that supports discovery, the authorization
   code flow, S256 PKCE and token endpoint authentication method `none`. Register the exact callback
   `<APP_ORIGIN>/auth/callback`, for example `http://localhost:8787/auth/callback` locally.
   Set `OIDC_ISSUER` to the provider's exact issuer URL and `OIDC_CLIENT_ID` to the public client ID.
   No OIDC client secret is used.
2. Configure the [GitHub App](github-app.md) separately. Set `GITHUB_CLIENT_ID`,
   `GITHUB_CLIENT_SECRET` and `GITHUB_WEBHOOK_SECRET`. The GitHub callback is
   `<APP_ORIGIN>/auth/github/callback` and webhooks go to `<APP_ORIGIN>/webhooks/github`.
3. Generate **two independent keys** with `openssl rand -base64 48`, one for `SESSION_SECRET`
   and one for `TOKEN_ENCRYPTION_KEY`. Keep them stable. Rotating the first signs everyone out.
   Replacing the second makes saved GitHub connections unreadable.
4. Start the server with these settings and `DATABASE_URL`. Choose **Sign in**, then
   **Connect GitHub**. The sign-in flow binds single-use state and nonce to the browser for
   ten minutes, separately per tab. `openid-client` verifies the ID token's signature, issuer,
   audience, nonce and expiry. Connecting GitHub grants access to the user's repositories.
   Disconnecting GitHub leaves the Lanes session intact.

### PostgreSQL

- Supply `DATABASE_URL` as a PostgreSQL URL. The server passes it to the driver unchanged.
  Create the dedicated `DATABASE_SCHEMA` (default `lanes`) before starting the app and grant
  the database role permission to create objects inside it.
- Raw, parameterized SQL (`postgres` driver) over a pool of `DATABASE_POOL_MAX` (5) connections
  with a 30 s statement timeout. The append-only migrations in `src/server/migrations.ts`
  run at boot (`MIGRATE_ON_BOOT`, default on) under an advisory lock. Run them separately
  with `pnpm db:migrate` using the same exported database settings. For a local file use
  `node --env-file=.env scripts/db-migrate.ts`.
- `/health` never touches the database. If it is down at boot, the server keeps serving public
  repositories and retries migrations with back-off; sign-in answers "unavailable" meanwhile.
- Tests use a fresh PGlite schema per server. The full Zero sync test and browser suite need
  a disposable PostgreSQL database with logical replication.

### Zero sync

The web client reads everything through [Zero](https://zero.rocicorp.dev): PostgreSQL is the
source of truth, zero-cache replicates it to every browser, and the UI renders whatever is in its
local store (no loading states). See [architecture.md](architecture.md#zero-sync).

The server proxies `/zero/*` (HTTP and WebSocket) to zero-cache, so browsers sync with the same
origin and the session cookie. zero-cache calls back `/internal/zero/query` and
`/internal/zero/mutate` with a shared key (`X-Api-Key`). There are two ways to run zero-cache:

- **Embedded (default)** — the server starts zero-cache as a child process
  (`ZERO_PORT`, default 4848, loopback only) once migrations have run. `ZERO_API_KEY` is random
  per boot when unset, so the server and the child always agree.
- **Sidecar** — Set `ZERO_CACHE_URL` to the private address of an external zero-cache.
  Set `ZERO_API_KEY` on the app and use that value for both `ZERO_QUERY_API_KEY` and
  `ZERO_MUTATE_API_KEY` on the sidecar. Keep the sidecar on a private network.

PostgreSQL requirements (both modes):

- `wal_level=logical`; a **direct** (unpooled) connection for `ZERO_UPSTREAM_DB` (defaults to
  `DATABASE_URL`) whose role may replicate (`REPLICATION`) and create event triggers; the
  migration creates the publication `lanes_zero` (needs `CREATE` on the database).
  `ZERO_CVR_DB` / `ZERO_CHANGE_DB` may use a pooler.
- zero-cache keeps its own state in the schemas `lanes_zero`, `lanes_zero_0`, `lanes_zero_0/cdc`
  and `lanes_zero_0/cvr` (from `ZERO_APP_ID`, default `lanes_zero`), unless `ZERO_CVR_DB` /
  `ZERO_CHANGE_DB` move them elsewhere. `DATABASE_SCHEMA` must be a dedicated schema (`lanes`),
  never `public` or a `pg_*` schema; `ZERO_APP_ID` must not equal or collide with it. Both are
  validated at boot.
- The publication's column lists keep tokens and secret hashes in PostgreSQL: they are never
  replicated to zero-cache or browsers.
- zero-cache's SQLite replica (`ZERO_REPLICA_FILE`, `/data/replica.db` in the sidecar,
  `$TMPDIR/lanes-zero-$PORT/replica.db` embedded) is a cache: losing it costs one initial sync at
  the next start. A volume makes restarts faster.

#### Optional sidecar

Use the same version as `@rocicorp/zero`. Replace the example hostnames below with your
private network addresses. Give the sidecar its own direct replication URL and a writable
`/data` directory. The app only needs the sidecar URL and shared key in addition to its usual
settings.

| Sidecar setting | Value |
| --- | --- |
| Image | `ghcr.io/rocicorp/zero:1.11.4` |
| Port / health | `4848` (`ZERO_PORT`); `GET /keepalive` → 200 (allow ≥ 10 min for the first sync) |
| `ZERO_UPSTREAM_DB` | direct PostgreSQL URL for the replication role |
| `ZERO_CVR_DB` / `ZERO_CHANGE_DB` | optional pooled URLs; default to `ZERO_UPSTREAM_DB` |
| `ZERO_APP_ID` / `ZERO_APP_PUBLICATIONS` | `lanes_zero` / `lanes_zero` |
| `ZERO_REPLICA_FILE` | `/data/replica.db` |
| `ZERO_QUERY_URL` | `http://lanes:8787/internal/zero/query` |
| `ZERO_MUTATE_URL` | `http://lanes:8787/internal/zero/mutate` |
| `ZERO_QUERY_API_KEY` / `ZERO_MUTATE_API_KEY` | Set both to the app’s `ZERO_API_KEY` (at least 16 characters) |
| `ZERO_QUERY_FORWARD_COOKIES` / `ZERO_MUTATE_FORWARD_COOKIES` | `true` |
| `ZERO_ENABLE_CRUD_MUTATIONS` | `false` |
| `ZERO_ADMIN_PASSWORD` | Separate admin password of at least 16 characters |
| `ZERO_LOG_LEVEL` / `ZERO_NUM_SYNC_WORKERS` | `warn` / `1` |

## Production mode

Set `NODE_ENV=production`, the exact public `APP_ORIGIN`, and a stable `SESSION_SECRET`.
By default the server also requires all [sign-in and GitHub settings](#sign-in-and-github)
and `DATABASE_URL`. For anonymous access only, set `ALLOW_ANONYMOUS_ONLY=1` and leave the
OIDC, GitHub App and token encryption settings empty. A partial sign-in configuration still
fails at startup. Public browsing in the web app still needs PostgreSQL and Zero.

### Docker

The image runs as the unprivileged `node` user. Provide the settings at runtime and use a
database address reachable from inside the container. With embedded zero-cache, give the
replica a writable temporary directory. With a sidecar the app can run entirely read-only.

```sh
docker build -t lanes .
docker run --rm --read-only --tmpfs /tmp -p 127.0.0.1:8787:8787 --env-file .env -e NODE_ENV=production lanes
curl -fsS http://localhost:8787/health
```

The image probes `/health` and handles `SIGTERM` for graceful shutdown.

### Run exactly one instance

The event hub and poller are in-process. Run **one** replica (scale vertically); with several
replicas, SSE subscribers and webhooks could land on different instances. Sessions need no
server state, so restarts and redeploys keep everyone signed in. After a restart, clients see a
new stream epoch and reconcile automatically (`resync`), and the poller re-reads refs for every
repository with subscribers.

Disable scale-to-zero: SSE streams and the poller need a running process.

## TLS and reverse proxies

Terminate TLS at the platform or a reverse proxy; the server speaks plain HTTP. With an `https`
`APP_ORIGIN` the server sets HSTS, `Secure` + `__Host-` session cookies and
`upgrade-insecure-requests`.

Reverse-proxy requirements:

- Set `TRUST_PROXY` to the number of proxies that append to `X-Forwarded-For`, so rate
  limits see the real client IP. Leave it `0` when the server is reachable directly.
- Do not buffer SSE: the server sends `X-Accel-Buffering: no` (nginx honors it); for other
  proxies disable response buffering for `/api/v1/repositories/*/events` and allow long-lived
  responses (heartbeats every 15 s keep idle connections open).
- Pass the `Host`/`Origin` headers through unchanged. State-changing requests are rejected unless
  `Origin` equals `APP_ORIGIN` (CSRF protection).
- Allow request bodies up to 25 MB on `/webhooks/github` (GitHub's maximum payload).

nginx example:

```nginx
location / {
  proxy_pass http://127.0.0.1:8787;
  proxy_http_version 1.1;
  proxy_set_header Host $host;
  proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
  proxy_set_header Connection "";
  proxy_buffering off;
  proxy_read_timeout 1h;
  client_max_body_size 25m;
}
```

## Environment variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `8787` | HTTP port. |
| `HOST` | `0.0.0.0` | Bind address. |
| `APP_ORIGIN` | `http://localhost:$PORT` | Public origin (scheme+host[+port]). OAuth redirect, CSRF, cookies, HSTS. |
| `NODE_ENV` | `production` in the image | See [Production mode](#production-mode) for required settings. |
| `OIDC_ISSUER` | — | Exact HTTPS issuer URL. HTTP is allowed only on loopback for local testing. |
| `OIDC_CLIENT_ID` | — | Public client ID assigned by your provider. |
| `OIDC_REDIRECT_URI` | `$APP_ORIGIN/auth/callback` | Exact registered callback on the app origin, without a query or fragment. |
| `OIDC_SCOPES` | `openid email profile` | Space-separated scopes including `openid`. |
| `DATABASE_URL` | — | PostgreSQL URL required for web sync and sign-in. |
| `ZERO` | `1` | `0` turns Zero sync off (API, CLI and MCP only). |
| `ZERO_CACHE_URL` | — | External zero-cache's private URL (production sidecar). Empty: run zero-cache as a child process. |
| `ZERO_PORT` | `4848` | Port of the embedded zero-cache (loopback) / sidecar. |
| `ZERO_UPSTREAM_DB` / `ZERO_CVR_DB` / `ZERO_CHANGE_DB` | `DATABASE_URL` / — / — | Replication source (must be direct) and zero-cache's own databases (may be pooled). |
| `ZERO_APP_ID` | `lanes_zero` | Names zero-cache's PostgreSQL schemas; must not collide with `DATABASE_SCHEMA`. |
| `ZERO_API_KEY` / `ZERO_ADMIN_PASSWORD` | random per boot | Shared zero-cache → server key (required with `ZERO_CACHE_URL`); zero-cache admin password. |
| `ZERO_REPLICA_FILE` | `$TMPDIR/lanes-zero-$PORT/replica.db` | zero-cache's SQLite replica (a cache); `/data/replica.db` in the sidecar. |
| `ZERO_CACHE_BIN` | the installed package | Path to zero-cache's `cli.js` (set in the image). |
| `ZERO_LOG_LEVEL` / `ZERO_NUM_SYNC_WORKERS` | `warn` / zero-cache default | |
| `DATABASE_SCHEMA` / `DATABASE_POOL_MAX` | `lanes` / `5` | Allocated schema (never `public` or a `pg_*` schema); pool size. |
| `MIGRATE_ON_BOOT` | `1` | `0` to run `pnpm db:migrate` separately. |
| `TOKEN_ENCRYPTION_KEY` | — | ≥ 32 bytes. Encrypts stored GitHub tokens. |
| `ALLOW_ANONYMOUS_ONLY` | — | `1`: allow production without the GitHub App (public repositories only, no webhooks). |
| `SESSION_SECRET` | random (dev only) | ≥ 32 bytes. Encrypts the session cookie. Rotating it signs everyone out. |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | — | GitHub App or OAuth App client ID and secret (at least 20 characters). |
| `GITHUB_APP_SLUG` | — | Optional; exposed to the UI for install links. |
| `GITHUB_OAUTH_SCOPES` | `read:user` | OAuth App fallback only; `repo read:user` to read private repos. GitHub Apps ignore scopes. |
| `GITHUB_WEBHOOK_SECRET` | — | At least 20 bytes. Verifies `X-Hub-Signature-256`. Omit to disable webhooks in development. |
| `GITHUB_PUBLIC_TOKEN` | — | Optional server token for anonymous reads of **verified-public** repos (higher rate limit). Never used for private repos. |
| `GITHUB_API_URL` | `https://api.github.com` | GitHub Enterprise Server: `https://ghe.example.com/api/v3`. |
| `GITHUB_WEB_URL` | `https://github.com` | GitHub Enterprise Server: `https://ghe.example.com`. |
| `STATIC_DIR` | `dist/web` | Built SPA, relative to the working directory. |
| `TRUST_PROXY` | `0` | Trusted proxy hops for `X-Forwarded-For`. |
| `SESSION_IDLE_TTL_HOURS` | `168` | Idle session lifetime. |
| `SESSION_ABSOLUTE_TTL_HOURS` | `720` | Absolute session lifetime. |
| `RATE_LIMIT_API_BURST` / `RATE_LIMIT_API_PER_SEC` | `300` / `30` | `/api` token bucket per session (or IP when signed out). |
| `RATE_LIMIT_AUTH_BURST` / `RATE_LIMIT_AUTH_PER_SEC` | `20` / `0.2` | `/auth` token bucket per IP. |
| `POLL_FAST_SECONDS` / `POLL_MAX_SECONDS` | `15` / `300` | Reconciliation poller range (see below). |

## How real-time sync works

1. GitHub delivers `push` / `create` / `delete` / `repository` / installation events to
   `/webhooks/github`. The server verifies the signature, drops already-seen delivery ids,
   answers `202` immediately and processes the event on an in-process queue (bounded retries with
   exponential back-off).
2. Ref-affecting events trigger a reconciliation: the server re-reads the refs from GitHub with
   conditional requests (unchanged = `304`, free against the rate limit) and publishes
   `refs.changed` only if the refs version actually changed. Bursts of pushes coalesce into one
   or two reads. Payload state is never applied blindly, so duplicate and out-of-order deliveries
   converge on GitHub's real state.
3. A poller covers missed webhooks, repositories without the App installed, and restarts. It only
   runs for repositories that currently have subscribers: first poll immediately, then
   `POLL_FAST_SECONDS` (or 60 s when webhooks are known to arrive), doubling with jitter while idle
   up to `POLL_MAX_SECONDS`, and stretched when the GitHub rate-limit budget runs low. With the
   defaults an idle repository costs about 16 polls (≈ 48 conditional requests, nearly all `304`)
   per hour while someone is watching it, and nothing when nobody is.
4. `GET /api/v1/repositories/:id/sync` reports the last successful sync, last error, webhook
   coverage, poll interval and current refs version.

Access control: an event stream is only opened after the caller proves read access to the
repository on GitHub. When a repository becomes private, is deleted or loses the App installation,
or a user revokes the App, affected streams receive `access.revoked` and are sealed; reconnecting
re-checks access.

## Security notes

- GitHub tokens are encrypted in PostgreSQL. The session cookie is `HttpOnly`, `SameSite=Lax`
  and uses `__Host-` and `Secure` on HTTPS. The session ID changes on sign-in.
- Logout ends the session in the running process. The list of ended session IDs is held in
  memory, so a copied cookie can remain valid after a restart until the session expires.
  Disconnecting GitHub removes the saved link across sessions.
- OAuth uses PKCE (S256) and a single-use `state` bound to the pre-login session, valid 10 minutes.
  `returnTo` must be a same-origin relative path.
- Strict CSP, `X-Content-Type-Options`, `Referrer-Policy: no-referrer`, `frame-ancestors 'none'`,
  `Permissions-Policy`, HSTS on https.
- Private repositories answer `404` to callers without access, exactly like missing ones.
- Logs never contain tokens; they are JSON lines on stdout/stderr.
