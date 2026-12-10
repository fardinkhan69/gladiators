import { eventForEngine, type Ev } from "../http/validate.ts";
import { parseExact, stringifyExact } from "../http/integers.ts";
import { MONEY_IN_TYPES, MONEY_OUT_TYPES, type EventType } from "../rules/catalog.ts";
import { ACK, Night } from "../engine/bank.ts";
import { compileRuleset, emptyRuleset, type Translate, type WireRuleset } from "../rules/compile.ts";
import type { ActiveRuleset } from "../rules/ast.ts";

const moneyTypes = new Set<EventType>([...MONEY_IN_TYPES, ...MONEY_OUT_TYPES]);

export interface Reply { status: number; body: unknown }
export interface Committed { canon: string; status: number; text: string }

/** Persisted record for one consumed seq. */
export interface JournalEntry {
  sessionId: string; seq: number; type: string; ts: string;
  canon: string; status: number; text: string;
  /** for START/UPDATE: the ruleset that became active (null when compile failed) */
  compiled: ActiveRuleset | null;
}
export type StoredEvent = JournalEntry & { payload: Ev };
export interface Journal {
  append(entries: JournalEntry[]): Promise<void>;
  loadSession(sessionId: string): Promise<StoredEvent[]>;
}

interface Pending { ev: Ev; canon: string; admittedAt: number; waiters: ((r: Reply) => void)[] }

/** Canonical JSON: sorted object keys, arrays in order. Used for duplicate identity. */
export function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${canonical(o[k])}`).join(",")}}`;
  }
  return stringifyExact(v);
}

/**
 * Duplicate identity (organizer clarification): same session_id, seq and payload;
 * only received_at may differ between copies.
 */
export function sameDelivery(a: string, b: string): boolean {
  if (a === b) return true;
  const strip = (c: string) => canonical({ ...(parseExact(c) as Record<string, unknown>), received_at: undefined });
  return strip(a) === strip(b);
}

export interface Options {
  translate: Translate;
  journal?: Journal;
  /** ms budget for compiling, measured from admission */
  compileBudgetMs?: number;
  now?: () => number;
}

class Session {
  night: Night | null = null;
  cursor = 1;
  committed = new Map<number, Committed>();
  pending = new Map<number, Pending>();
  draining = false;
  needsReload = false;
  reloading?: Promise<void>;
  gapTimer: ReturnType<typeof setTimeout> | null = null;
  gapMs = 1500;
  id: string;
  constructor(id: string) { this.id = id; }
}

const err = (status: number, code: string): Reply => ({ status, body: { error: code } });

export class Coordinator {
  private sessions = new Map<string, Session>();
  private journal?: Journal;
  private budget: number;
  private now: () => number;
  private opts: Options;

  constructor(opts: Options) {
    this.opts = opts;
    this.journal = opts.journal;
    this.budget = opts.compileBudgetMs ?? 6500;
    this.now = opts.now ?? Date.now;
  }

  /** Admit one validated event and resolve with its reply once its seq has been processed. */
  submit(ev: Ev): Promise<Reply> {
    let s = this.sessions.get(ev.session_id);
    if (s?.needsReload) return this.reloadAndSubmit(s, ev);
    const canon = canonical(ev);

    if (s) {
      const done = s.committed.get(ev.seq);
      if (done) {
        return Promise.resolve(sameDelivery(done.canon, canon)
          ? { status: done.status, body: parseExact(done.text) }
          : err(409, "PAYLOAD_MISMATCH"));
      }
      const p = s.pending.get(ev.seq);
      if (p) {
        if (!sameDelivery(p.canon, canon)) return Promise.resolve(err(409, "PAYLOAD_MISMATCH"));
        return new Promise((res) => p.waiters.push(res));
      }
      if (ev.seq < s.cursor) return Promise.resolve(err(409, "STALE_SEQ"));
    }

    if (!s || !s.night) {
      // Session not started (or its start still in flight).
      if (ev.type !== "SESSION_START") {
        if (!s || !s.pending.has(1)) return Promise.resolve(err(400, "UNKNOWN_SESSION"));
      }
    }
    if (s?.night && !this.accountsKnown(s.night, ev)) return Promise.resolve(err(400, "UNKNOWN_ACCOUNT"));

    if (!s) { s = new Session(ev.session_id); this.sessions.set(ev.session_id, s); }
    const session = s;
    return new Promise<Reply>((res) => {
      session.pending.set(ev.seq, { ev: eventForEngine(ev), canon, admittedAt: this.now(), waiters: [res] });
      this.kick(session);
    });
  }

  private accountsKnown(n: Night, ev: Ev): boolean {
    if (moneyTypes.has(ev.type) && !n.accounts.has(ev.account_id as string)) return false;
    if (ev.type === "TRANSFER" && ev.rail === "INTERNAL") {
      const cp = ev.counterparty as { account_id: string };
      if (!n.accounts.has(cp.account_id)) return false;
    }
    return true;
  }
  private async reloadAndSubmit(s: Session, ev: Ev): Promise<Reply> {
    // A connection loss may mean PostgreSQL committed but its confirmation was lost.
    // Re-read the durable session before accepting any retry or later sequence.
    if (!s.reloading) {
      s.reloading = this.journal!.loadSession(s.id).then(entries => {
        if (entries.length) this.restore(entries);
        else this.sessions.delete(s.id);
      }).finally(() => { s.reloading = undefined; });
    }
    try { await s.reloading; }
    catch { return err(503, "JOURNAL_UNAVAILABLE"); }
    return this.submit(ev);
  }

  private kick(s: Session): void {
    if (s.pending.has(s.cursor)) {
      if (s.gapTimer) { clearTimeout(s.gapTimer); s.gapTimer = null; }
      if (!s.draining) void this.drain(s);
    } else this.armGap(s);
  }

  private armGap(s: Session): void {
    if (s.draining || s.gapTimer || s.pending.size === 0 || s.pending.has(s.cursor)) return;
    s.gapTimer = setTimeout(() => {
      s.gapTimer = null;
      if (s.draining || s.pending.has(s.cursor) || s.pending.size === 0) return this.kick(s);
      s.cursor = Math.min(...s.pending.keys()); // give up on the missing slot(s)
      this.kick(s);
    }, s.gapMs);
  }

  private async drain(s: Session): Promise<void> {
    s.draining = true;
    try {
      while (s.pending.has(s.cursor)) {
        const batch: { pending: Pending; entry: JournalEntry; reply: Reply }[] = [];
        // Take the contiguous events already waiting. Do not delay an event to fill a batch.
        const end = s.cursor + s.pending.size;
        for (let seq = s.cursor; seq < end; seq++) {
          const p = s.pending.get(seq);
          if (!p) break;
          // Release earlier replies before waiting on an external rule compiler.
          if (batch.length && p.ev.type === "RULES_UPDATE") break;
          if (s.night && !this.accountsKnown(s.night, p.ev)) {
            s.pending.delete(seq);
            for (const w of p.waiters) w(err(400, "UNKNOWN_ACCOUNT"));
            break;
          }
          const { reply, compiled } = await this.process(s, p);
          const entry = { sessionId: s.id, seq, type: p.ev.type, ts: p.ev.ts, canon: p.canon,
            status: reply.status, text: stringifyExact(reply.body), compiled };
          batch.push({ pending: p, entry, reply });
        }
        if (!batch.length) continue;
        if (this.journal) await this.journal.append(batch.map(item => item.entry));
        for (const { pending, entry, reply } of batch) {
          s.committed.set(entry.seq, { canon: entry.canon, status: entry.status, text: entry.text });
          s.pending.delete(entry.seq);
          s.cursor = entry.seq + 1;
          for (const w of pending.waiters) w(reply);
        }
      }
    } catch (error) {
      console.error(`[${s.id}#${s.cursor}] commit failed`, (error as Error).message);
      // This night has speculative changes. Keep it inaccessible until rebuilt.
      s.needsReload = Boolean(this.journal);
      for (const p of s.pending.values()) for (const w of p.waiters) w(err(503, "JOURNAL_UNAVAILABLE"));
      s.pending.clear();
    } finally {
      s.draining = false;
      this.armGap(s);
    }
  }

  private async process(s: Session, p: Pending): Promise<{ reply: Reply; compiled: ActiveRuleset | null }> {
    const ev = p.ev;
    const deadline = p.admittedAt + this.budget;
    if (ev.type === "SESSION_START") {
      const cfg = ev.config as {
        hold_capacity_per_hour: number; gap_timeout_ms: number;
        accounts: { account_id: string; customer_id: string; balance: number }[]; rules: WireRuleset;
      };
      s.gapMs = cfg.gap_timeout_ms;
      let active: ActiveRuleset | null = null;
      try { active = await compileRuleset(cfg.rules, this.opts.translate, deadline); }
      catch (e) { console.warn(`[${s.id}#1] compile failed: ${(e as Error).message}`); }
      s.night = new Night(cfg.hold_capacity_per_hour, active ?? emptyRuleset(cfg.rules), cfg.accounts);
      s.night.record(ev);
      return { reply: active ? { status: 200, body: ACK } : err(422, "COMPILATION_FAILED"), compiled: active };
    }
    const night = s.night!;
    if (ev.type === "RULES_UPDATE") {
      let active: ActiveRuleset | null = null;
      try { active = await compileRuleset(ev.rules as WireRuleset, this.opts.translate, deadline); }
      catch (e) { console.warn(`[${s.id}#${ev.seq}] compile failed: ${(e as Error).message}`); }
      if (active) night.ruleset = active;
      night.record(ev);
      return { reply: active ? { status: 200, body: ACK } : err(422, "COMPILATION_FAILED"), compiled: active };
    }
    return { reply: { status: 200, body: night.apply(ev) }, compiled: null };
  }

  // ---------------------------------------------------------------- recovery

  /** Rebuild a session from its journal (entries in seq order) without calling the compiler. */
  restore(entries: StoredEvent[]): void {
    if (!entries.length) return;
    const s = new Session(entries[0]!.sessionId);
    if (entries[0]!.type !== "SESSION_START") throw new Error(`Missing start for session ${s.id}`);
    for (const e of entries) {
      const ev = eventForEngine(e.payload);
      if (ev.type === "SESSION_START") {
        const cfg = ev.config as { hold_capacity_per_hour: number; gap_timeout_ms: number; accounts: never[]; rules: WireRuleset };
        s.gapMs = cfg.gap_timeout_ms;
        s.night = new Night(cfg.hold_capacity_per_hour, e.compiled ?? emptyRuleset(cfg.rules), cfg.accounts);
        s.night.record(ev);
      } else if (s.night) {
        if (ev.type === "RULES_UPDATE") { if (e.compiled) s.night.ruleset = e.compiled; s.night.record(ev); }
        else s.night.apply(ev);
      }
      s.committed.set(e.seq, { canon: e.canon, status: e.status, text: e.text });
      s.cursor = e.seq + 1;
    }
    this.sessions.set(s.id, s);
  }

  stats() {
    let pending = 0;
    for (const s of this.sessions.values()) pending += s.pending.size;
    return { sessions: this.sessions.size, pending };
  }
}
