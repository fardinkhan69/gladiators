import pg from "pg";
import { createApp } from "./app.ts";
import { Coordinator } from "./sessions/coordinator.ts";
import { makeTranslator, defaultProviders } from "./rules/compile.ts";
import { PgJournal, loadJournal } from "./db/journal.ts";

const providers = defaultProviders();
console.log(`LLM pool: ${providers.map((p) => p.name).join(", ") || "(none)"}`);

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required for durable session recovery");
const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000 });
pool.on("error", (e) => console.error("[pg] pool error", e.message));
const journal = new PgJournal(pool);

const coord = new Coordinator({
  translate: makeTranslator(providers),
  journal,
  compileBudgetMs: Number(process.env.COMPILE_BUDGET_MS ?? 6500),
});

try {
  const t0 = Date.now();
  const sessions = await loadJournal(pool);
  for (const entries of sessions.values()) coord.restore(entries);
  console.log(`[recovery] restored ${sessions.size} sessions in ${Date.now() - t0}ms`);
} catch (e) {
  await pool.end();
  throw e;
}

const port = Number(process.env.PORT ?? 3000);
const server = createApp(coord).listen(port, "0.0.0.0", () => console.log(`Night Watch listening on :${port}`));
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

async function shutdown(sig: string) {
  console.log(`${sig}: shutting down`);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await pool.end();
  process.exit(0);
}
process.once("SIGTERM", () => void shutdown("SIGTERM"));
process.once("SIGINT", () => void shutdown("SIGINT"));
