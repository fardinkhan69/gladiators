import { compactInteger, isNumeric, type Integer } from "../http/integers.ts";
import { BUILTINS, FEATURE_BY_NAME, KEY_PATH, MONEY_OUT_TYPES, type FeatureKey, type FeatureSpec, type FilterName } from "../rules/catalog.ts";
import type { Ev } from "../http/validate.ts";

export const MISSING: unique symbol = Symbol("missing");
export type Scalar = string | Integer | boolean;
export type FactValue = Scalar | typeof MISSING;

/** Walk a path; absent, null, objects and arrays are missing. */
export function getPath(ev: Record<string, unknown>, path: readonly string[]): FactValue {
  let cur: unknown = ev;
  for (const p of path) {
    if (typeof cur !== "object" || cur === null || Array.isArray(cur)) return MISSING;
    if (!Object.prototype.hasOwnProperty.call(cur, p)) return MISSING;
    cur = (cur as Record<string, unknown>)[p];
  }
  if (typeof cur === "string" || isNumeric(cur) || typeof cur === "boolean") return cur;
  return MISSING;
}

/** Epoch seconds of a "+06:00" timestamp. */
export const epoch = (ts: string): number => Date.parse(ts) / 1000;

interface HEv { ev: Ev; t: number }
const typedKey = (v: Scalar) => `${typeof v}:${String(v)}`;
const KEYS: FeatureKey[] = ["A", "C", "K", "D", "P"];

/** Append-only history of processed events of one night, indexed by every feature key. */
export class History {
  private idx: Record<FeatureKey, Map<string, HEv[]>> = { A: new Map(), C: new Map(), K: new Map(), D: new Map(), P: new Map() };

  add(ev: Ev): void {
    const h = { ev, t: epoch(ev.ts) };
    for (const k of KEYS) {
      const v = getPath(ev, KEY_PATH[k]);
      if (v === MISSING) continue;
      const key = typedKey(v);
      let list = this.idx[k].get(key);
      if (!list) this.idx[k].set(key, (list = []));
      list.push(h);
    }
  }

  list(k: FeatureKey, v: Scalar): HEv[] { return this.idx[k].get(typedKey(v)) ?? []; }
}

function passes(ev: Ev, filter: FilterName | undefined): boolean {
  switch (filter) {
    case undefined: return true;
    case "failed": return ev.success === false;
    case "succeeded": return ev.success === true;
    case "amount_ge_10000": return isNumeric(ev.amount) && ev.amount >= 10000;
    case "amount_le_100": return isNumeric(ev.amount) && ev.amount <= 100;
    case "new_payee": return getPath(ev, ["counterparty", "first_seen"]) === MISSING;
  }
}

export function computeFeature(spec: FeatureSpec, cur: Ev, hist: History): FactValue {
  const keyVal = getPath(cur, KEY_PATH[spec.key]);
  if (keyVal === MISSING) return MISSING;
  const t = epoch(cur.ts);
  const lo = spec.window === null ? -Infinity : t - spec.window * 60;
  const items: Ev[] = [];
  let lastT = -Infinity;
  for (const h of hist.list(spec.key, keyVal)) {
    if (h.ev.seq === cur.seq) continue;
    if (!spec.types.includes(h.ev.type)) continue;
    if (h.t < lo || h.t > t) continue;
    if (!passes(h.ev, spec.filter)) continue;
    items.push(h.ev);
    lastT = h.t;
  }
  if (spec.inclusive && spec.types.includes(cur.type) && passes(cur, spec.filter)) items.push(cur);

  const m = spec.measure;
  switch (m.kind) {
    case "count": return items.length;
    case "distinct": {
      const s = new Set<string>();
      for (const e of items) { const v = getPath(e, m.path); if (v !== MISSING) s.add(typedKey(v)); }
      return s.size;
    }
    case "sum": {
      let sum = 0n;
      for (const e of items) if (isNumeric(e.amount)) sum += BigInt(e.amount);
      return compactInteger(sum);
    }
    case "max": {
      let best: Integer | null = null;
      for (const e of items) if (isNumeric(e.amount) && (best === null || e.amount > best)) best = e.amount;
      return best === null ? MISSING : best;
    }
    case "latest": {
      const last = items[items.length - 1];
      return last ? getPath(last, m.path) : MISSING;
    }
    case "since": {
      if (!items.length) return MISSING;
      return Math.floor((t - lastT) / 60);
    }
  }
}

export interface BankView {
  balanceOf(accountId: string): Integer | undefined;
  isFraudPayee(accountId: string): boolean;
}

const isOut = (ev: Ev) => (MONEY_OUT_TYPES as readonly string[]).includes(ev.type);

function dayNumber(dateStr: string): number {
  const [y, m, d] = dateStr.slice(0, 10).split("-").map(Number) as [number, number, number];
  return Date.UTC(y, m - 1, d) / 86400000;
}

export function computeBuiltin(name: string, ev: Ev, hist: History, bank: BankView): FactValue {
  const transfer = ev.type === "TRANSFER";
  const cp = ev.counterparty as Record<string, unknown> | undefined;
  switch (name) {
    case "account.balance": {
      if (!isOut(ev)) return MISSING;
      const b = bank.balanceOf(String(ev.account_id));
      return typeof b === "bigint" ? compactInteger(b) : b ?? MISSING;
    }
    case "txn.hour": return isOut(ev) ? Number(ev.ts.slice(11, 13)) : MISSING;
    case "txn.geo_is_home": {
      if (!isOut(ev) || typeof ev.geo !== "string") return MISSING;
      const home = getPath(ev, ["customer", "home_geo"]);
      return home === MISSING ? MISSING : ev.geo === home;
    }
    case "txn.amount_pct_of_monthly_avg": {
      if (!isOut(ev) || !isNumeric(ev.amount)) return MISSING;
      const avg = getPath(ev, ["customer", "avg_monthly_out"]);
      if (!isNumeric(avg)) return MISSING;
      return compactInteger((BigInt(ev.amount) * 100n) / BigInt(avg > 0 ? avg : 1));
    }
    case "counterparty.is_new":
      return transfer && cp ? cp.first_seen === null || cp.first_seen === undefined : MISSING;
    case "counterparty.first_seen_days": {
      if (!transfer || !cp || typeof cp.first_seen !== "string") return MISSING;
      return dayNumber(ev.ts) - dayNumber(cp.first_seen);
    }
    case "counterparty.confirmed_fraud":
      return transfer && cp && typeof cp.account_id === "string" ? bank.isFraudPayee(cp.account_id) : MISSING;
    case "counterparty.mins_since_beneficiary_add": {
      if (!transfer || !cp || typeof cp.account_id !== "string") return MISSING;
      const cust = getPath(ev, ["customer", "id"]);
      if (cust === MISSING) return MISSING;
      const t = epoch(ev.ts);
      let last = -Infinity;
      for (const h of hist.list("C", cust)) {
        if (h.ev.seq === ev.seq || h.ev.type !== "BENEFICIARY_ADD") continue;
        if (getPath(h.ev, ["beneficiary", "account_id"]) !== cp.account_id) continue;
        if (h.t <= t) last = h.t;
      }
      return last === -Infinity ? MISSING : Math.floor((t - last) / 60);
    }
  }
  return MISSING;
}

/** Value of any non-event fact keyword. Unknown names are missing. */
export function computeFact(name: string, ev: Ev, hist: History, bank: BankView): FactValue {
  const spec = FEATURE_BY_NAME.get(name);
  if (spec) return computeFeature(spec, ev, hist);
  if (name in BUILTINS) return computeBuiltin(name, ev, hist, bank);
  return MISSING;
}
