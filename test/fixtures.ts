import { Coordinator } from "../src/sessions/coordinator.ts";
import { validateEvent, type Ev } from "../src/http/validate.ts";
import type { ModelRule } from "../src/rules/ast.ts";
import { goldenTranslator } from "./helpers.ts";

export type RuleDef = { id: string; priority: number; enabled?: boolean; body: Omit<ModelRule, "i"> };

const pad = (n: number) => String(n).padStart(2, "0");
/** Minutes after 22:00 Dhaka on 10 Dec -> timestamp. */
export function at(min: number, sec = 0): string {
  const total = 22 * 3600 + min * 60 + sec;
  const day = 10 + Math.floor(total / 86400);
  const s = total % 86400;
  return `2026-12-${pad(day)}T${pad(Math.floor(s / 3600))}:${pad(Math.floor((s % 3600) / 60))}:${pad(s % 60)}+06:00`;
}

export const customer = (id: string, extra: Record<string, unknown> = {}) => ({
  id, segment: "SALARIED", age_band: "26-35", account_age_days: 1000, last_active_days: 1,
  avg_monthly_out: 30000, home_geo: "Rajshahi", ...extra,
});

export class NightBuilder {
  seq = 1;
  minute = 0;
  table: Record<string, Omit<ModelRule, "i">> = {};
  constructor(public sid: string) {}

  ruleset(rules: RuleDef[], def = { decision: "APPROVE", reason: "NONE" }) {
    for (const r of rules) this.table[`TEXT:${r.id}:${JSON.stringify(r.body)}`] = r.body;
    return {
      version: "v", default: def,
      rules: rules.map((r) => ({ id: r.id, priority: r.priority, enabled: r.enabled ?? true, text: `TEXT:${r.id}:${JSON.stringify(r.body)}` })),
    };
  }

  ev(type: string, fields: Record<string, unknown> = {}, opts: { seq?: number; min?: number } = {}): Ev {
    const seq = opts.seq ?? this.seq++;
    const m = opts.min ?? (this.minute += 1);
    return validateEvent({ session_id: this.sid, seq, type, ts: at(m), received_at: at(m), ...fields });
  }

  start(accounts: [string, string, number][], rules: RuleDef[] = [], cap = 5, gap = 80, def?: { decision: string; reason: string }) {
    return this.ev("SESSION_START", { config: {
      night_start: at(0), night_end: at(300), hold_capacity_per_hour: cap, gap_timeout_ms: gap,
      accounts: accounts.map(([account_id, customer_id, balance]) => ({ account_id, customer_id, balance })),
      rules: this.ruleset(rules, def),
    } }, { min: 0 });
  }

  transfer(acc: string, cust: string, amount: number, cp = "X-1", extra: Record<string, unknown> = {}, opts = {}) {
    return this.ev("TRANSFER", {
      customer: customer(cust), account_id: acc, amount, rail: "NPSB", device_id: "D-1", geo: "Dhaka",
      counterparty: { account_id: cp, bank: "B", name: "N", first_seen: null }, ...extra,
    }, opts);
  }

  translator() { return goldenTranslator(this.table); }
}

export function coordinatorFor(b: NightBuilder) {
  return new Coordinator({ translate: b.translator() });
}

export const leaf = (fact: string, op: string, value: unknown) => ({ fact, op, value }) as ModelRule["when"];
export const body = (when: ModelRule["when"], decision: ModelRule["decision"], reason: ModelRule["reason"], freeze = false, stop = false) =>
  ({ when, decision, reason, freeze, stop });
