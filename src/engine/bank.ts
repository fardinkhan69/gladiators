import { compactInteger, type Integer } from "../http/integers.ts";
import type { Ev } from "../http/validate.ts";
import type { ActiveRuleset } from "../rules/ast.ts";
import { MONEY_IN_TYPES, MONEY_OUT_TYPES, isKnownFact } from "../rules/catalog.ts";
import { History, MISSING, computeFact, type FactValue } from "./features.ts";
import { makeResolver, runRules } from "./evaluate.ts";

export interface Account { customerId: string; balance: bigint; frozen: boolean }
interface Hold { sender: string; receiver: string | null; amount: bigint; open: boolean }

export interface DecideBody {
  decision: "APPROVE" | "HOLD" | "DECLINE";
  reason_codes: string[];
  matched_rules: string[];
  actions: { type: "FREEZE"; account_id: string }[];
  balance_after: Integer;
  facts?: Record<string, string | Integer | boolean | null>;
  explanation: string;
}
export const ACK = { decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] } as const;

const isOut = (t: string) => (MONEY_OUT_TYPES as readonly string[]).includes(t);
const isIn = (t: string) => (MONEY_IN_TYPES as readonly string[]).includes(t);

const fmt = (v: unknown) => (typeof v === "string" ? JSON.stringify(v) : String(v));

/** All mutable state of one night. Pure in-memory; driven strictly in seq order. */
export class Night {
  accounts = new Map<string, Account>();
  history = new History();
  holds = new Map<number, Hold>();
  holdHours = new Map<string, number>();
  fraudPayees = new Set<string>();
  processed = new Map<number, Ev>();
  ended = false;

  holdCapacity: number;
  ruleset: ActiveRuleset;

  constructor(holdCapacity: number, ruleset: ActiveRuleset, accounts: { account_id: string; customer_id: string; balance: Integer }[]) {
    this.holdCapacity = holdCapacity;
    this.ruleset = ruleset;
    for (const a of accounts) this.accounts.set(a.account_id, { customerId: a.customer_id, balance: BigInt(a.balance), frozen: false });
  }

  /** Record an event as processed (history + verdict lookup). Call once per consumed seq. */
  record(ev: Ev): void {
    this.history.add(ev);
    this.processed.set(ev.seq, ev);
  }

  /** Money / verdict / plain events. START and UPDATE are handled by the coordinator. */
  apply(ev: Ev): DecideBody | typeof ACK {
    let out: DecideBody | typeof ACK;
    if (isIn(ev.type)) out = this.credit(ev);
    else if (isOut(ev.type)) out = this.moneyOut(ev);
    else {
      if (ev.type === "ANALYST_VERDICT") this.verdict(ev);
      if (ev.type === "SESSION_END") this.ended = true;
      out = ACK;
    }
    this.record(ev);
    return out;
  }

  private credit(ev: Ev): DecideBody {
    const acc = this.accounts.get(ev.account_id as string)!;
    acc.balance += BigInt(ev.amount as Integer);
    return {
      decision: "APPROVE", reason_codes: ["NONE"], matched_rules: [], actions: [], balance_after: compactInteger(acc.balance),
      explanation: `APPROVE: incoming ${ev.type} of ${ev.amount} credited to ${ev.account_id}; no rules apply to money coming in.`,
    };
  }

  private moneyOut(ev: Ev): DecideBody {
    const accId = ev.account_id as string;
    const acc = this.accounts.get(accId)!;
    const amount = BigInt(ev.amount as Integer);
    if (acc.frozen) {
      return { decision: "DECLINE", reason_codes: ["ACCOUNT_FROZEN"], matched_rules: [], actions: [], balance_after: compactInteger(acc.balance),
        explanation: `DECLINE: account ${accId} is frozen (ACCOUNT_FROZEN).` };
    }
    if (acc.balance < amount) {
      return { decision: "DECLINE", reason_codes: ["INSUFFICIENT_FUNDS"], matched_rules: [], actions: [], balance_after: compactInteger(acc.balance),
        explanation: `DECLINE: available balance ${acc.balance} is lower than amount ${amount} (INSUFFICIENT_FUNDS).` };
    }

    // Step 4: rules on the pre-event snapshot.
    const bankView = { balanceOf: (id: string) => this.accounts.get(id)?.balance, isFraudPayee: (id: string) => this.fraudPayees.has(id) };
    const values = new Map<string, FactValue>();
    for (const name of this.ruleset.deps) values.set(name, computeFact(name, ev, this.history, bankView));
    const res = runRules(this.ruleset, makeResolver(ev, values));
    const facts: Record<string, string | Integer | boolean | null> = {};
    for (const name of this.ruleset.deps) {
      if (!isKnownFact(name)) continue;
      const v = values.get(name)!;
      facts[name] = v === MISSING ? null : v;
    }

    let decision = res.decision;
    let reasons = res.reasons;
    const matchedIds = res.matched.map((r) => r.id);
    let why = res.matched.length
      ? `${res.decision} by ${matchedIds.join(", ")} (${res.reasons.join(", ")})`
      : `${res.decision} by default (${res.reasons.join(", ")})`;

    // Step 5: hold capacity per Dhaka clock hour of ts.
    if (decision === "HOLD") {
      const hour = ev.ts.slice(0, 13);
      const used = this.holdHours.get(hour) ?? 0;
      if (used >= this.holdCapacity) {
        decision = "APPROVE";
        reasons = ["HOLD_CAPACITY_EXCEEDED"];
        why = `APPROVE: ${why} but this hour's hold capacity of ${this.holdCapacity} is used up (HOLD_CAPACITY_EXCEEDED)`;
      } else this.holdHours.set(hour, used + 1);
    }

    // Step 6: freeze.
    const actions: DecideBody["actions"] = [];
    if (decision === "DECLINE" && res.freeze) {
      actions.push({ type: "FREEZE", account_id: accId });
      acc.frozen = true;
      why += `; account ${accId} frozen`;
    }

    // Step 7: money effect.
    const internalTo = ev.type === "TRANSFER" && ev.rail === "INTERNAL"
      ? ((ev.counterparty as { account_id: string }).account_id) : null;
    if (decision === "APPROVE") {
      acc.balance -= amount;
      if (internalTo) { const r = this.accounts.get(internalTo); if (r) r.balance += amount; }
    } else if (decision === "HOLD") {
      acc.balance -= amount;
      this.holds.set(ev.seq, { sender: accId, receiver: internalTo, amount, open: true });
    }

    const factText = Object.entries(facts).map(([k, v]) => `${k}=${fmt(v)}`).join(", ");
    return {
      decision, reason_codes: reasons, matched_rules: matchedIds, actions, balance_after: compactInteger(acc.balance), facts,
      explanation: `${why}; facts: ${factText || "none"}.`,
    };
  }

  private verdict(ev: Ev): void {
    const ref = ev.ref_seq as number;
    const target = this.processed.get(ref);
    if (!target) return; // never processed, skipped, or in the future
    const hold = this.holds.get(ref);
    if (hold && hold.open) {
      hold.open = false;
      if (ev.verdict === "FRAUD") {
        const s = this.accounts.get(hold.sender); if (s) s.balance += hold.amount;
      } else if (hold.receiver) {
        const r = this.accounts.get(hold.receiver); if (r) r.balance += hold.amount;
      }
    }
    if (ev.verdict === "FRAUD" && target.type === "TRANSFER") {
      const cp = target.counterparty as { account_id?: unknown } | undefined;
      if (cp && typeof cp.account_id === "string") this.fraudPayees.add(cp.account_id);
    }
  }
}
