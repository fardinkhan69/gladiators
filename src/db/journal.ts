import type pg from "pg";
import type { Ev } from "../http/validate.ts";
import type { Journal, JournalEntry } from "../sessions/coordinator.ts";

/**
 * Write-behind journal: replies never wait for the database. Entries are written strictly
 * in append order through one chain so a session's rows land in seq order.
 */
export class PgJournal implements Journal {
  private chain: Promise<void> = Promise.resolve();
  backlog = 0;
  failures = 0;

  private pool: pg.Pool;
  constructor(pool: pg.Pool) { this.pool = pool; }

  append(e: JournalEntry): void {
    this.backlog++;
    this.chain = this.chain.then(() => this.write(e)).catch((err) => {
      this.failures++;
      console.error(`[journal] ${e.sessionId}#${e.seq} write failed: ${(err as Error).message}`);
    }).finally(() => { this.backlog--; });
  }

  private async write(e: JournalEntry): Promise<void> {
    if (e.type === "SESSION_START") {
      const cfg = (JSON.parse(e.canon) as Ev).config as Record<string, unknown>;
      await this.pool.query(
        `INSERT INTO night_watch.sessions (session_id, next_seq, night_start, night_end, hold_capacity_per_hour, gap_timeout_ms, active_ruleset)
         VALUES ($1, 2, $2, $3, $4, $5, '{}'::jsonb) ON CONFLICT (session_id) DO NOTHING`,
        [e.sessionId, cfg.night_start, cfg.night_end, cfg.hold_capacity_per_hour, cfg.gap_timeout_ms],
      );
    }
    await this.pool.query(
      `INSERT INTO night_watch.events (session_id, seq, event_type, ts, payload_json, http_status, response_body, compiled_rules)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) ON CONFLICT (session_id, seq) DO NOTHING`,
      [e.sessionId, e.seq, e.type, e.ts, e.canon, e.status, e.text, e.compiled ? JSON.stringify(e.compiled) : null],
    );
  }

  flush(): Promise<void> { return this.chain; }
}

export async function loadJournal(pool: pg.Pool): Promise<Map<string, (JournalEntry & { payload: Ev })[]>> {
  const { rows } = await pool.query<{
    session_id: string; seq: number; event_type: string; ts: Date; payload_json: string;
    http_status: number; response_body: string; compiled_rules: unknown;
  }>(`SELECT session_id, seq, event_type, ts, payload_json, http_status, response_body, compiled_rules
      FROM night_watch.events ORDER BY session_id, seq`);
  const out = new Map<string, (JournalEntry & { payload: Ev })[]>();
  for (const r of rows) {
    const payload = JSON.parse(r.payload_json) as Ev;
    let list = out.get(r.session_id);
    if (!list) out.set(r.session_id, (list = []));
    list.push({
      sessionId: r.session_id, seq: r.seq, type: r.event_type, ts: payload.ts, canon: r.payload_json,
      status: r.http_status, text: r.response_body, compiled: (r.compiled_rules ?? null) as JournalEntry["compiled"], payload,
    });
  }
  return out;
}
