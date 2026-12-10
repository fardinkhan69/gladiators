import pg from "pg";
import { createApp } from "./app.ts";
import { Coordinator, type Journal } from "./sessions/coordinator.ts";
import { makeTranslator, defaultProviders } from "./rules/compile.ts";
import { PgJournal, loadJournal } from "./db/journal.ts";

const providers = defaultProviders();
console.log(`LLM pool: ${providers.map((p) => p.name).join(", ") || "(none)"}`);

let pool: pg.Pool | null = null;
let journal: (Journal & { flush?: () => Promise<void> }) | undefined;
if (process.env.DATABASE_URL) {
  pool = new pg.Pool({ connectionString: process.env.DATABASE_URL, max: 4, connectionTimeoutMillis: 10000, idleTimeoutMillis: 30000 });
  pool.on("error", (e) => console.error("[pg] pool error", e.message));
  journal = new PgJournal(pool);
}

const coord = new Coordinator({
  translate: makeTranslator(providers),
  journal,
  compileBudgetMs: Number(process.env.COMPILE_BUDGET_MS ?? 6500),
});

if (pool) {
  try {
    const t0 = Date.now();
    const sessions = await loadJournal(pool);
    for (const entries of sessions.values()) coord.restore(entries);
    console.log(`[recovery] restored ${sessions.size} sessions in ${Date.now() - t0}ms`);
  } catch (e) {
    console.error("[recovery] failed, starting empty:", (e as Error).message);
  }
}

const port = Number(process.env.PORT ?? 3000);
const server = createApp(coord).listen(port, "0.0.0.0", () => console.log(`Night Watch listening on :${port}`));
server.keepAliveTimeout = 65000;
server.headersTimeout = 66000;

async function shutdown(sig: string) {
  console.log(`${sig}: shutting down`);
  server.close();
  await journal?.flush?.();
  await pool?.end();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
