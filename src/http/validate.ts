import { parseExact } from "./integers.ts";
import { EVENT_TYPES, RULE_REASONS, type EventType } from "../rules/catalog.ts";

export type ErrorCode = "MALFORMED_JSON" | "MISSING_FIELD" | "INVALID_FIELD" | "UNKNOWN_TYPE";
export class ValidationError extends Error {
  code: ErrorCode;
  path: string;
  constructor(code: ErrorCode, path: string) { super(`${code} at ${path}`); this.code = code; this.path = path; }
}

/** A validated event. Fields beyond the envelope depend on `type`. */
export interface Ev {
  session_id: string;
  seq: number;
  type: EventType;
  ts: string;
  received_at: string;
  [k: string]: unknown;
}

type Spec =
  | "money" | "opening" | "string" | "int" | "nonneg" | "posint" | "bool" | "ts" | "date|null" | "nullable-string"
  | { enum: readonly string[] }
  | { obj: Fields }
  | { arr: Spec };
type Fields = Record<string, { spec: Spec; optional?: boolean }>;

const req = (spec: Spec) => ({ spec });
const opt = (spec: Spec) => ({ spec, optional: true });

const TS_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})\+06:00$/;
const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function realDate(y: number, m: number, d: number): boolean {
  if (m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}
export function isTimestamp(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const m = TS_RE.exec(v);
  if (!m) return false;
  const [y, mo, d, h, mi, s] = m.slice(1).map(Number) as [number, number, number, number, number, number];
  return realDate(y, mo, d) && h <= 23 && mi <= 59 && s <= 59;
}
function isDate(v: unknown): boolean {
  if (typeof v !== "string") return false;
  const m = DATE_RE.exec(v);
  return !!m && realDate(Number(m[1]), Number(m[2]), Number(m[3]));
}

const CUSTOMER: Spec = { obj: {
  id: req("string"),
  segment: req({ enum: ["STUDENT", "SALARIED", "BUSINESS", "ELDERLY", "EXPAT_FAMILY", "GENERAL"] }),
  age_band: req({ enum: ["18-25", "26-35", "36-45", "46-59", "60+"] }),
  account_age_days: req("nonneg"),
  last_active_days: req("nonneg"),
  avg_monthly_out: req("opening"),
  home_geo: req("string"),
} };

const RULESET: Spec = { obj: {
  version: req("string"),
  default: req({ obj: {
    decision: req({ enum: ["APPROVE", "HOLD", "DECLINE"] }),
    reason: req({ enum: RULE_REASONS }),
  } }),
  rules: req({ arr: { obj: {
    id: req("string"), priority: req("int"), enabled: req("bool"), text: req("string"),
  } } }),
} };

const MONEY = { customer: req(CUSTOMER), account_id: req("string"), amount: req("money") };

const BY_TYPE: Record<EventType, Fields> = {
  SESSION_START: { config: req({ obj: {
    night_start: req("ts"), night_end: req("ts"),
    hold_capacity_per_hour: req("nonneg"), gap_timeout_ms: req("nonneg"),
    accounts: req({ arr: { obj: { account_id: req("string"), customer_id: req("string"), balance: req("opening") } } }),
    rules: req(RULESET),
  } }) },
  RULES_UPDATE: { rules: req(RULESET) },
  SESSION_END: {},
  LOGIN: { customer: req(CUSTOMER), device_id: req("string"), geo: req("string"), success: req("bool") },
  DEVICE_CHANGE: { customer: req(CUSTOMER), old_device_id: req("string"), new_device_id: req("string") },
  SIM_SWAP: { customer: req(CUSTOMER) },
  PASSWORD_RESET: { customer: req(CUSTOMER), device_id: req("string"), method: req("string") },
  BENEFICIARY_ADD: { customer: req(CUSTOMER), beneficiary: req({ obj: {
    account_id: req("string"), bank: req("string"), name: req("string"),
  } }) },
  TRANSFER: { ...MONEY, rail: req({ enum: ["NPSB", "BEFTN", "RTGS", "INTERNAL"] }),
    device_id: req("string"), geo: req("string"),
    counterparty: req({ obj: {
      account_id: req("string"), bank: req("string"), name: req("string"), first_seen: req("date|null"),
    } }),
    memo: opt("nullable-string") },
  MFS_CASHOUT: { ...MONEY, agent_id: req("string"), geo: req("string"), memo: opt("nullable-string") },
  CARD_TXN: { ...MONEY, card_id: req("string"),
    merchant: req({ obj: { id: req("string"), category: req("string"), country: req("string") } }),
    entry_mode: req({ enum: ["ONLINE", "POS"] }) },
  BILL_PAY: { ...MONEY, biller_category: req("string") },
  SALARY_CREDIT: { ...MONEY, source: req("string") },
  REMITTANCE_IN: { ...MONEY, source_country: req("string") },
  ANALYST_VERDICT: { ref_seq: req("posint"), verdict: req({ enum: ["FRAUD", "LEGIT"] }) },
};

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function check(v: unknown, spec: Spec, path: string): void {
  const bad = () => { throw new ValidationError("INVALID_FIELD", path); };
  if (typeof spec === "string") {
    switch (spec) {
      case "string": if (typeof v !== "string") bad(); return;
      case "nullable-string": if (v !== null && typeof v !== "string") bad(); return;
      case "bool": if (typeof v !== "boolean") bad(); return;
      case "opening":
      case "money":
        if (typeof v !== "bigint" && !(typeof v === "number" && Number.isSafeInteger(v))) return bad();
        if (v < (spec === "money" ? 1 : 0)) bad();
        return;
      case "int": if (typeof v !== "number" || !Number.isSafeInteger(v)) bad(); return;
      case "nonneg": if (typeof v !== "number" || !Number.isSafeInteger(v) || v < 0) bad(); return;
      case "posint": if (typeof v !== "number" || !Number.isSafeInteger(v) || v <= 0) bad(); return;
      case "ts": if (!isTimestamp(v)) bad(); return;
      case "date|null": if (v !== null && !isDate(v)) bad(); return;
    }
  }
  if ("enum" in spec) { if (typeof v !== "string" || !spec.enum.includes(v)) bad(); return; }
  if ("arr" in spec) {
    if (!Array.isArray(v)) bad();
    (v as unknown[]).forEach((x, i) => {
      if (x === null || x === undefined) throw new ValidationError("MISSING_FIELD", `${path}[${i}]`);
      check(x, spec.arr, `${path}[${i}]`);
    });
    return;
  }
  if (!isObj(v)) bad();
  checkFields(v as Record<string, unknown>, spec.obj, path);
}

function checkFields(o: Record<string, unknown>, fields: Fields, path: string): void {
  // Missing fields first, then types: each invalid test event has exactly one problem.
  for (const [k, f] of Object.entries(fields)) {
    const has = Object.prototype.hasOwnProperty.call(o, k);
    if (f.optional) continue;
    if (!has || o[k] === undefined) throw new ValidationError("MISSING_FIELD", `${path}${k}`);
    if (o[k] === null && f.spec !== "date|null") throw new ValidationError("MISSING_FIELD", `${path}${k}`);
  }
  for (const [k, f] of Object.entries(fields)) {
    if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
    check(o[k], f.spec, `${path}${k}.`.slice(0, -1));
  }
}

/** Parse raw text into a validated event or throw ValidationError. */
export function parseEvent(raw: string): Ev {
  let body: unknown;
  try { body = parseExact(raw); } catch { throw new ValidationError("MALFORMED_JSON", ""); }
  if (!isObj(body)) throw new ValidationError("MALFORMED_JSON", "");
  return validateEvent(body);
}

export function validateEvent(body: Record<string, unknown>): Ev {
  const envelope: Fields = {
    session_id: req("string"), seq: req("posint"), type: req("string"), ts: req("ts"), received_at: req("ts"),
  };
  // presence of envelope fields
  for (const k of Object.keys(envelope)) {
    if (body[k] === undefined || body[k] === null) throw new ValidationError("MISSING_FIELD", k);
  }
  if (typeof body.type !== "string") throw new ValidationError("INVALID_FIELD", "type");
  if (!(EVENT_TYPES as readonly string[]).includes(body.type)) throw new ValidationError("UNKNOWN_TYPE", "type");
  const fields = BY_TYPE[body.type as EventType];
  for (const [k, f] of Object.entries(fields)) {
    if (f.optional) continue;
    if (!Object.prototype.hasOwnProperty.call(body, k) || body[k] === null || body[k] === undefined) {
      throw new ValidationError("MISSING_FIELD", k);
    }
  }
  checkFields(body, envelope, "");
  checkFields(body, fields, "");
  return body as Ev;
}

// Duplicate identity uses the complete payload. Only schema fields enter the engine.
export function eventForEngine(ev: Ev): Ev {
  const { session_id, seq, type, ts, received_at } = ev;
  const result: Ev = { session_id, seq, type, ts, received_at };
  for (const [key, field] of Object.entries(BY_TYPE[type])) {
    if (Object.hasOwn(ev, key)) result[key] = declaredValue(ev[key], field.spec);
  }
  return result;
}

function declaredValue(value: unknown, spec: Spec): unknown {
  if (typeof spec !== "object") return value;
  if ("arr" in spec) return (value as unknown[]).map(item => declaredValue(item, spec.arr));
  if ("obj" in spec) {
    const object = value as Record<string, unknown>;
    return Object.fromEntries(Object.entries(spec.obj)
      .filter(([key]) => Object.hasOwn(object, key))
      .map(([key, field]) => [key, declaredValue(object[key], field.spec)]));
  }
  return value;
}
