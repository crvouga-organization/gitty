// Secrets the server reads, and where they live in Vault (https://vault.chrisvouga.dev).
//
// This repository owns the KV documents `secret/apps/crvouga-organization/gitty/<dev|prd>`;
// shared platform values (DATABASE_URL) come from `secret/platform/<dev|prd>`. In production the
// platform injects the names platform.json declares (`secrets` from the repository's document,
// `platform` from the platform's) under the same name. Keys production does not inject keep the
// `LANES_` name they had in the old shared document. Locally `personal infra-vault run` merges
// both documents (see .vault.yaml); the server accepts the plain or the `LANES_` name (config.ts).
//
// scripts/check-vault.ts verifies these keys exist in Vault (CI runs it on every change).

/** The repository's own Vault documents: `secret/<VAULT_PROJECT>/<config>`. */
export const VAULT_PROJECT = "apps/crvouga-organization/gitty";

export interface VaultKey {
  /** Name the server reads at runtime. */
  env: string;
  /** Document that holds it: the repository's own (`secret/apps/…/<config>`) or the platform's (`secret/platform/<config>`). */
  document: "repo" | "platform";
  /** Key in that document. */
  vault: string;
  /** Deploys fail without it. */
  required: boolean;
  /** Returns a problem with the value (never the value itself), or null. */
  check?: (value: string) => string | null;
  purpose: string;
}

export const VAULT_KEYS: readonly VaultKey[] = [
  {
    env: "SESSION_SECRET",
    document: "repo",
    vault: "SESSION_SECRET",
    required: true,
    check: (v) => (Buffer.byteLength(v) >= 32 ? null : "must be at least 32 bytes (openssl rand -base64 48)"),
    purpose: "Encrypts the session cookie. Generate with `openssl rand -base64 48`; keep it stable.",
  },
  {
    env: "GITHUB_CLIENT_ID",
    document: "repo",
    vault: "LANES_GITHUB_CLIENT_ID",
    required: true,
    check: (v) => (/^((Iv|Ov)[0-9A-Za-z.]+|[0-9a-f]{20})$/.test(v.trim()) ? null : "does not look like a GitHub client ID (Iv…)"),
    purpose: "Lanes GitHub App → Client ID.",
  },
  {
    env: "GITHUB_CLIENT_SECRET",
    document: "repo",
    vault: "LANES_GITHUB_CLIENT_SECRET",
    required: true,
    check: (v) => (v.trim().length >= 20 ? null : "too short for a GitHub client secret"),
    purpose: "Lanes GitHub App → Generate a new client secret.",
  },
  {
    env: "GITHUB_WEBHOOK_SECRET",
    document: "repo",
    vault: "GITHUB_WEBHOOK_SECRET",
    required: true,
    check: (v) => (Buffer.byteLength(v) >= 20 ? null : "must be at least 20 bytes (openssl rand -hex 32)"),
    purpose: "Lanes GitHub App → webhook secret (`openssl rand -hex 32`).",
  },
  {
    env: "TOKEN_ENCRYPTION_KEY",
    document: "repo",
    vault: "LANES_TOKEN_ENCRYPTION_KEY",
    required: true,
    check: (v) => (Buffer.byteLength(v) >= 32 ? null : "must be at least 32 bytes (openssl rand -base64 48)"),
    purpose: "Encrypts linked GitHub tokens in PostgreSQL. Generate with `openssl rand -base64 48`; keep it stable (rotating disconnects every GitHub link).",
  },
  {
    env: "DATABASE_URL",
    document: "platform",
    vault: "DATABASE_URL",
    required: true,
    check: (v) => (/^postgres(ql)?:\/\//.test(v) ? null : "is not a postgres:// URL"),
    purpose: "Shared PostgreSQL connection URL, provided by the platform; Lanes uses only its allocated schema.",
  },
  {
    env: "ZERO_UPSTREAM_DB",
    document: "repo",
    vault: "ZERO_UPSTREAM_DB",
    required: false,
    check: (v) => (/^postgres(ql)?:\/\//.test(v) ? null : "is not a postgres:// URL"),
    purpose: "Optional direct (unpooled) PostgreSQL URL for zero-cache replication. Defaults to DATABASE_URL; the sidecar needs it when DATABASE_URL is pooled.",
  },
  {
    env: "ZERO_API_KEY",
    document: "repo",
    vault: "ZERO_API_KEY",
    required: true,
    check: (v) => (v.trim().length >= 16 ? null : "must be at least 16 characters (openssl rand -base64 32)"),
    purpose: "Shared key between the Lanes server and the zero-cache sidecar (X-Api-Key on /internal/zero/*). Generate with `openssl rand -base64 32`; keep it stable.",
  },
  {
    env: "ZERO_ADMIN_PASSWORD",
    document: "repo",
    vault: "ZERO_ADMIN_PASSWORD",
    required: true,
    check: (v) => (v.trim().length >= 16 ? null : "must be at least 16 characters (openssl rand -base64 24)"),
    purpose: "zero-cache admin/inspector password for the `lanes-zero` sidecar. Generate with `openssl rand -base64 24`; keep it stable.",
  },
  {
    env: "GITHUB_PUBLIC_TOKEN",
    document: "repo",
    vault: "LANES_GITHUB_PUBLIC_TOKEN",
    required: false,
    purpose: "Optional. Fine-grained token with no repository access; raises the anonymous rate limit for public repositories.",
  },
];

/** Fill each runtime name from its Vault key or its legacy `LANES_` name when only those are set. */
export function withVaultAliases(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const out = { ...env };
  for (const k of VAULT_KEYS) {
    if (out[k.env]) continue;
    const value = out[k.vault] || out[`LANES_${k.env}`];
    if (value) out[k.env] = value;
  }
  return out;
}
