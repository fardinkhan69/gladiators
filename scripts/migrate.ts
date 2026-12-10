import { migrate } from "drizzle-orm/node-postgres/migrator";
import { openDatabase } from "../src/db/client.ts";

const { db, pool } = openDatabase();
try {
  await migrate(db, {
    migrationsFolder: "./drizzle",
    migrationsSchema: "night_watch_migrations",
  });
  console.log("Night Watch migrations are up to date.");
} catch (error) {
  const cause = error instanceof Error && error.cause ? error.cause : error;
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : "unknown";
  console.error("Database migration failed. Error code:", code);
  process.exitCode = 1;
} finally {
  await pool.end();
}
