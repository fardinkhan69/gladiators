import type pg from "pg";
import type { Ev } from "../http/validate.ts";
import { parseExact, stringifyExact } from "../http/integers.ts";
import type { Journal, JournalEntry, StoredEvent } from "../sessions/coordinator.ts";

export class PgJournal implements Journal {
  private pool: pg.Pool;
  constructor(pool: pg.Pool) { this.pool = pool; }

  /** One atomic command for a contiguous batch from a single night. */
  async append(entries: JournalEntry[]): Promise<void> {
    const first = entries[0]!;
    const start = first.type === "SESSION_START";
    const cfg = start ? (parseExact(first.canon) as Ev).config as Record<string, unknown> : {};
    await this.pool.query(
      `WITH new_session AS (
         INSERT INTO night_watch.sessions
           (session_id, next_seq, night_start, night_end, hold_capacity_per_hour, gap_timeout_ms, active_ruleset)
         SELECT $1, 2, $3::timestamptz, $4::timestamptz, $5::integer, $6::integer, '{}'::jsonb
         WHERE $2::boolean ON CONFLICT (session_id) DO NOTHING
       )
       INSERT INTO night_watch.events
         (session_id, seq, event_type, ts, payload_json, http_status, response_body, compiled_rules)
       SELECT $1, seq, type, ts, canon, status, text, compiled FROM jsonb_to_recordset($7::jsonb)
         AS batch(seq integer, type text, ts timestamptz, canon text, status integer, text text, compiled jsonb)`,
      [first.sessionId, start, cfg.night_start, cfg.night_end, cfg.hold_capacity_per_hour, cfg.gap_timeout_ms, stringifyExact(entries)],
    );
  }

  async loadSession(id: string): Promise<StoredEvent[]> {
    return (await loadJournal(this.pool, id)).get(id) ?? [];
  }
}

export async function loadJournal(pool: pg.Pool, sessionId?: string): Promise<Map<string, StoredEvent[]>> {
  const { rows } = await pool.query<{
    session_id: string; seq: number; event_type: string; payload_json: string;
    http_status: number; response_body: string; compiled_rules: string | null;
  }>(`SELECT session_id, seq, event_type, payload_json, http_status, response_body, compiled_rules::text
      FROM night_watch.events ${sessionId === undefined ? "" : "WHERE session_id = $1"} ORDER BY session_id, seq`,
    sessionId === undefined ? [] : [sessionId]);
  const out = new Map<string, StoredEvent[]>();
  for (const r of rows) {
    const payload = parseExact(r.payload_json) as Ev;
    let list = out.get(r.session_id);
    if (!list) out.set(r.session_id, (list = []));
    list.push({
      sessionId: r.session_id, seq: r.seq, type: r.event_type, ts: payload.ts, canon: r.payload_json,
      status: r.http_status, text: r.response_body,
      compiled: r.compiled_rules ? parseExact(r.compiled_rules) as JournalEntry["compiled"] : null, payload,
    });
  }
  return out;
}
