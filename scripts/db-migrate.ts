// Apply Lanes' database migrations to the allocated schema, then exit.
//
//   pnpm db:migrate                 # DATABASE_URL from the environment
//
// The server also migrates at boot (MIGRATE_ON_BOOT, default on). Never prints DATABASE_URL.

import { databaseConfig } from "../src/server/config.ts";
import { connectDb } from "../src/server/db.ts";
import { migrate, MIGRATIONS } from "../src/server/migrations.ts";

const { databaseUrl, databaseSchema } = databaseConfig(process.env);
if (!databaseUrl) {
  console.error("DATABASE_URL is required");
  process.exit(2);
}
const db = connectDb(databaseUrl, { schema: databaseSchema, max: 1 });
try {
  const applied = await migrate(db);
  console.log(applied.length ? `applied ${applied.join(", ")} in schema "${db.schema}"` : `schema "${db.schema}" is up to date (${MIGRATIONS.length} migrations)`);
} catch (e) {
  console.error(`migration failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exitCode = 1;
} finally {
  await db.close();
}
