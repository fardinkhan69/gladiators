import { getTableName, isTable, sql } from "drizzle-orm";
import { openDatabase } from "../src/db/client.ts";
import * as schema from "../src/db/schema.ts";

const { db, pool } = openDatabase();
try {
  const result = await db.execute<{ table_name: string }>(sql`
    SELECT table_name FROM information_schema.tables
    WHERE table_schema = 'night_watch' AND table_type = 'BASE TABLE'
  `);
  const existing = new Set(result.rows.map((row) => row.table_name));
  const expected = Object.values(schema).flatMap((item) => isTable(item) ? [getTableName(item)] : []);
  const missing = expected.filter((name) => !existing.has(name));
  if (missing.length) {
    console.error("Missing Night Watch tables:", missing.join(", "));
    process.exitCode = 1;
  } else {
    console.log("Verified Night Watch tables:", expected.sort().join(", "));
  }
} catch (error) {
  const cause = error instanceof Error && error.cause ? error.cause : error;
  const code = cause && typeof cause === "object" && "code" in cause ? cause.code : "unknown";
  console.error("Database check failed. Error code:", code);
  process.exitCode = 1;
} finally {
  await pool.end();
}
