import { describe, expect, it } from "vitest";
import { loadConfig } from "../../src/server/config.ts";

const prod = {
  NODE_ENV: "production",
  APP_ORIGIN: "https://git-graph.example.com",
  SESSION_SECRET: "s".repeat(48),
  GITHUB_CLIENT_ID: "Iv23liExample",
  GITHUB_CLIENT_SECRET: "c".repeat(40),
  GITHUB_WEBHOOK_SECRET: "w".repeat(64),
  OIDC_ISSUER: "https://identity.example.com/tenant/",
  OIDC_CLIENT_ID: "lanes-public-client",
  DATABASE_URL: "postgres://user@db.example/app",
  TOKEN_ENCRYPTION_KEY: "k".repeat(48),
};

describe("loadConfig", () => {
  it("reads operator-provided settings and preserves the exact issuer", () => {
    const c = loadConfig(prod);
    expect(c.databaseUrl).toBe(prod.DATABASE_URL);
    expect(c.sessionSecret).toBe(prod.SESSION_SECRET);
    expect(c.githubClientId).toBe(prod.GITHUB_CLIENT_ID);
    expect(c.webhookSecret).toBe(prod.GITHUB_WEBHOOK_SECRET);
    expect(c.tokenEncryptionKey).toBe(prod.TOKEN_ENCRYPTION_KEY);
    expect(c.oidc).toEqual({ issuer: prod.OIDC_ISSUER, clientId: prod.OIDC_CLIENT_ID, redirectUri: `${prod.APP_ORIGIN}/auth/callback`, scopes: "openid email profile" });
  });

  it("sign-in settings come as a group", () => {
    const { DATABASE_URL: _, ...noDb } = prod;
    expect(() => loadConfig({ ...noDb, ALLOW_ANONYMOUS_ONLY: "1" })).toThrow("DATABASE_URL");
    expect(() => loadConfig({ ...prod, TOKEN_ENCRYPTION_KEY: "short" })).toThrow("TOKEN_ENCRYPTION_KEY");
  });

  it("ignores prefixed aliases for required settings", () => {
    for (const key of ["SESSION_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_WEBHOOK_SECRET", "TOKEN_ENCRYPTION_KEY", "DATABASE_URL"] as const) {
      expect(() => loadConfig({ ...prod, [key]: "", [`LANES_${key}`]: prod[key] }), key).toThrow(key);
    }
  });

  it("rejects invalid settings without echoing their values", () => {
    for (const [key, value] of Object.entries({
      SESSION_SECRET: "too-short",
      TOKEN_ENCRYPTION_KEY: "too-short",
      GITHUB_CLIENT_ID: "wrong-format",
      GITHUB_CLIENT_SECRET: "too-short",
      GITHUB_WEBHOOK_SECRET: "too-short",
      DATABASE_URL: "https://invalid.example/db",
      ZERO_UPSTREAM_DB: "https://invalid.example/db",
      ZERO_API_KEY: "too-short",
      ZERO_ADMIN_PASSWORD: "too-short",
      OIDC_ISSUER: "https://user:password@identity.example.com",
      OIDC_REDIRECT_URI: "https://other.example.com/auth/callback",
      OIDC_SCOPES: "email profile",
    })) {
      const configure = () => loadConfig({ ...prod, [key]: value });
      expect(configure, key).toThrow(key);
      expect(configure, key).not.toThrow(value);
    }
  });

  it("accepts HTTP issuers on loopback only and supports custom OIDC scopes", () => {
    const issuer = "http://127.0.0.1:8181/tenant";
    expect(loadConfig({ ...prod, OIDC_ISSUER: issuer, OIDC_SCOPES: "openid" }).oidc).toMatchObject({ issuer, scopes: "openid" });
    for (const invalid of ["http://identity.example.org", "https://example.org?query=1", "https://example.org/#fragment", "invalid"]) {
      expect(() => loadConfig({ ...prod, OIDC_ISSUER: invalid })).toThrow("OIDC_ISSUER");
    }
  });

  it("fails fast in production when a release secret is missing, naming it", () => {
    for (const k of ["APP_ORIGIN", "SESSION_SECRET", "GITHUB_CLIENT_ID", "GITHUB_CLIENT_SECRET", "GITHUB_WEBHOOK_SECRET", "OIDC_ISSUER", "OIDC_CLIENT_ID", "DATABASE_URL", "TOKEN_ENCRYPTION_KEY"] as const) {
      const env: Record<string, string> = { ...prod };
      delete env[k];
      expect(() => loadConfig(env), k).toThrow(k);
    }
  });

  it("ALLOW_ANONYMOUS_ONLY runs production without the GitHub App, but never with half of it", () => {
    const base = { NODE_ENV: "production", APP_ORIGIN: prod.APP_ORIGIN, SESSION_SECRET: prod.SESSION_SECRET, ALLOW_ANONYMOUS_ONLY: "1" };
    expect(loadConfig(base).githubClientId).toBeNull();
    expect(() => loadConfig({ ...base, GITHUB_CLIENT_ID: prod.GITHUB_CLIENT_ID })).toThrow("GITHUB_CLIENT_SECRET");
  });

  it("only writes into a dedicated, non-system PostgreSQL schema", () => {
    expect(loadConfig(prod).databaseSchema).toBe("lanes");
    for (const schema of ["public", "pg_catalog", "information_schema", "pg_toast", "PG_CATALOG", "lanes; drop table accounts", "1lanes"]) {
      expect(() => loadConfig({ ...prod, DATABASE_SCHEMA: schema }), schema).toThrow("DATABASE_SCHEMA");
    }
  });

  it("keeps zero-cache's own schemas out of public and away from the app schema", () => {
    expect(loadConfig(prod).zero?.appId).toBe("lanes_zero");
    expect(() => loadConfig({ ...prod, ZERO_APP_ID: "public" })).toThrow("ZERO_APP_ID");
    expect(() => loadConfig({ ...prod, ZERO_APP_ID: "lanes" })).toThrow("ZERO_APP_ID");
    expect(() => loadConfig({ ...prod, DATABASE_SCHEMA: "lanes_0_0", ZERO_APP_ID: "lanes_0" })).toThrow("ZERO_APP_ID");
  });

  it("requires a shared key when an external zero-cache (sidecar) is configured", () => {
    const cacheUrl = "http://zero-cache:4848/";
    expect(() => loadConfig({ ...prod, ZERO_CACHE_URL: cacheUrl })).toThrow("ZERO_API_KEY");
    expect(() => loadConfig({ ...prod, ZERO_CACHE_URL: "not a url", ZERO_API_KEY: "k".repeat(32) })).toThrow("ZERO_CACHE_URL");
    const c = loadConfig({ ...prod, ZERO_CACHE_URL: cacheUrl, ZERO_API_KEY: "k".repeat(32) });
    expect(c.zero?.cacheUrl).toBe(cacheUrl.replace(/\/+$/, ""));
    expect(c.zero?.apiKey).toBe("k".repeat(32));
    expect(() => loadConfig({ ...prod, ZERO_CACHE_URL: cacheUrl, LANES_ZERO_API_KEY: "v".repeat(32) })).toThrow("ZERO_API_KEY");
  });
});
