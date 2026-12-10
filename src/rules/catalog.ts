// Single source of truth for the rule vocabulary (Rule Language §2).
// Used by the compiler prompt, AST validation, the feature engine and tests.

export const EVENT_TYPES = [
  "SESSION_START", "RULES_UPDATE", "SESSION_END", "LOGIN", "DEVICE_CHANGE", "SIM_SWAP",
  "PASSWORD_RESET", "BENEFICIARY_ADD", "TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY",
  "SALARY_CREDIT", "REMITTANCE_IN", "ANALYST_VERDICT",
] as const;
export type EventType = (typeof EVENT_TYPES)[number];

export const MONEY_OUT_TYPES = ["TRANSFER", "MFS_CASHOUT", "CARD_TXN", "BILL_PAY"] as const;
export const MONEY_IN_TYPES = ["SALARY_CREDIT", "REMITTANCE_IN"] as const;
export const OUT: readonly EventType[] = MONEY_OUT_TYPES;

export const DECISIONS = ["APPROVE", "HOLD", "DECLINE"] as const;
export type Decision = (typeof DECISIONS)[number];
export const RULE_REASONS = [
  "ACCOUNT_TAKEOVER", "MULE_ACTIVITY", "SOCIAL_ENGINEERING_SCAM", "CARD_TESTING",
  "DORMANT_REACTIVATION", "NONE",
] as const;
export type RuleReason = (typeof RULE_REASONS)[number];
export const OPERATORS = ["eq", "neq", "gt", "gte", "lt", "lte", "in", "not_in", "contains_any", "is_missing"] as const;
export type Operator = (typeof OPERATORS)[number];

/** Published event paths with their meaning. */
export const EVENT_FIELDS: Record<string, string> = {
  "event.type": "the event type (LOGIN, DEVICE_CHANGE, SIM_SWAP, PASSWORD_RESET, BENEFICIARY_ADD, TRANSFER, MFS_CASHOUT, CARD_TXN, BILL_PAY, SALARY_CREDIT, REMITTANCE_IN, ANALYST_VERDICT)",
  "event.amount": "the amount in whole Taka (money events)",
  "event.account_id": "the customer's own account (money events)",
  "event.customer.id": "the customer",
  "event.customer.segment": "customer segment: STUDENT, SALARIED, BUSINESS, ELDERLY, EXPAT_FAMILY or GENERAL",
  "event.customer.age_band": "customer age band: \"18-25\", \"26-35\", \"36-45\", \"46-59\" or \"60+\"",
  "event.customer.account_age_days": "days since the customer's account was opened",
  "event.customer.last_active_days": "days since the customer was last active before tonight",
  "event.customer.avg_monthly_out": "the customer's average monthly outgoing amount in Taka",
  "event.customer.home_geo": "the customer's usual city or district",
  "event.geo": "where this event was made (transfer, MFS cash-out, login)",
  "event.device_id": "the device used (transfer, login, password reset)",
  "event.rail": "transfer rail: NPSB, BEFTN, RTGS or INTERNAL",
  "event.memo": "free text the customer wrote on a transfer or MFS cash-out",
  "event.counterparty.account_id": "the payee's account (transfer)",
  "event.counterparty.bank": "the payee's bank (transfer)",
  "event.counterparty.name": "the payee's name (transfer)",
  "event.counterparty.first_seen": "date this customer first paid this payee, or null if never (transfer)",
  "event.agent_id": "the MFS agent who paid the cash out",
  "event.card_id": "the card used (card payment)",
  "event.merchant.id": "the merchant (card payment)",
  "event.merchant.category": "what the merchant sells, e.g. GROCERY (card payment)",
  "event.merchant.country": "the merchant's country, e.g. BD (card payment)",
  "event.entry_mode": "how the card was used: ONLINE or POS",
  "event.biller_category": "what kind of bill, e.g. ELECTRICITY (bill payment)",
  "event.source": "who paid the salary (salary credit)",
  "event.source_country": "where the remittance came from (incoming remittance)",
  "event.success": "whether the login worked (login)",
  "event.old_device_id": "the device before the change (device change)",
  "event.new_device_id": "the device after the change (device change)",
  "event.method": "how the password was reset, e.g. SMS_OTP or CALL_CENTER (password reset)",
  "event.beneficiary.account_id": "the account saved as a payee (beneficiary add)",
  "event.beneficiary.bank": "the saved payee's bank (beneficiary add)",
  "event.beneficiary.name": "the saved payee's name (beneficiary add)",
  "event.ref_seq": "the seq of the earlier event the verdict is about (analyst verdict)",
  "event.verdict": "FRAUD or LEGIT (analyst verdict)",
};

export const BUILTINS: Record<string, string> = {
  "account.balance": "integer: what the customer could still spend from account_id just before this event (money-out only)",
  "txn.hour": "integer 0-23: the hour a clock in Dhaka showed when the event happened (money-out only)",
  "txn.geo_is_home": "boolean: geo is exactly customer.home_geo (money-out events that carry a geo)",
  "txn.amount_pct_of_monthly_avg": "integer: floor(amount x 100 / max(1, avg_monthly_out)) (money-out only)",
  "counterparty.is_new": "boolean: transfer to a payee this customer has never paid before (first_seen is null). Transfers only",
  "counterparty.first_seen_days": "integer: how many days ago (Dhaka calendar) the customer first paid this payee; missing if never. Transfers only",
  "counterparty.confirmed_fraud": "boolean: the analysts confirmed this payee as a fraudster (FRAUD verdict on an earlier transfer to it). Transfers only",
  "counterparty.mins_since_beneficiary_add": "integer: full minutes since this customer last added this payee as a beneficiary; missing if never. Transfers only",
};

/** Grouping key shared between the current and past events. */
export type FeatureKey = "A" | "C" | "K" | "D" | "P";
export const KEY_PATH: Record<FeatureKey, string[]> = {
  A: ["account_id"], C: ["customer", "id"], K: ["card_id"], D: ["device_id"], P: ["counterparty", "account_id"],
};

export type Measure =
  | { kind: "count" }
  | { kind: "distinct"; path: string[] }
  | { kind: "sum" }
  | { kind: "max" }
  | { kind: "latest"; path: string[] }
  | { kind: "since" };

export type FilterName = "failed" | "succeeded" | "amount_ge_10000" | "amount_le_100" | "new_payee";

export interface FeatureSpec {
  name: string;
  types: readonly EventType[];
  key: FeatureKey;
  measure: Measure;
  filter?: FilterName;
  /** minutes; null = whole night so far */
  window: number | null;
  /** current event counts if it qualifies */
  inclusive: boolean;
}

const f = (name: string, types: readonly EventType[], key: FeatureKey, measure: Measure,
  window: number | null, inclusive = false, filter?: FilterName): FeatureSpec =>
  ({ name, types, key, measure, window, inclusive, filter });

const COUNT: Measure = { kind: "count" };
const SUM: Measure = { kind: "sum" };
const MAX: Measure = { kind: "max" };
const SINCE: Measure = { kind: "since" };

export const FEATURES: readonly FeatureSpec[] = [
  f("f.agents_90m", ["MFS_CASHOUT"], "A", { kind: "distinct", path: ["agent_id"] }, 90, true),
  f("f.bills_20m", ["BILL_PAY"], "A", COUNT, 20),
  f("f.card_30m", ["CARD_TXN"], "K", COUNT, 30),
  f("f.card_cnt_5m", ["CARD_TXN"], "K", COUNT, 5),
  f("f.card_count_10m", ["CARD_TXN"], "K", COUNT, 10),
  f("f.card_txn_15m", ["CARD_TXN"], "K", COUNT, 15),
  f("f.card_max_120m", ["CARD_TXN"], "K", MAX, 120, true),
  f("f.card_max_30m", ["CARD_TXN"], "K", MAX, 30),
  f("f.cash_count_60m", ["MFS_CASHOUT"], "C", COUNT, 60),
  f("f.cash_max_45m", ["MFS_CASHOUT"], "A", MAX, 45),
  f("f.cashouts_10m", ["MFS_CASHOUT"], "A", COUNT, 10),
  f("f.cp_senders_30m", ["TRANSFER"], "P", { kind: "distinct", path: ["account_id"] }, 30, true),
  f("f.cust_amt_60m", ["TRANSFER", "LOGIN"], "C", SUM, 60),
  f("f.dev_big_60m", ["TRANSFER", "MFS_CASHOUT"], "D", COUNT, 60, false, "amount_ge_10000"),
  f("f.dev_fail_30m", ["LOGIN"], "D", COUNT, 30, false, "failed"),
  f("f.dev_people_60m", ["LOGIN", "TRANSFER"], "D", { kind: "distinct", path: ["customer", "id"] }, 60),
  f("f.devices_60m", ["LOGIN"], "C", { kind: "distinct", path: ["device_id"] }, 60),
  f("f.failed_25m", ["LOGIN"], "C", COUNT, 25, false, "failed"),
  ...[20, 30, 45, 60].map((n) => f(`f.failed_logins_${n}m`, ["LOGIN"], "C", COUNT, n, false, "failed")),
  f("f.last_memo", ["TRANSFER"], "A", { kind: "latest", path: ["memo"] }, null),
  f("f.last_out_memo", ["TRANSFER", "MFS_CASHOUT"], "A", { kind: "latest", path: ["memo"] }, null),
  f("f.last_reset_method", ["PASSWORD_RESET"], "C", { kind: "latest", path: ["method"] }, null),
  f("f.mins_since_device_change", ["DEVICE_CHANGE"], "C", SINCE, null),
  f("f.mins_since_fail", ["LOGIN"], "C", SINCE, null, false, "failed"),
  f("f.mins_since_login", ["LOGIN"], "C", SINCE, null, false, "succeeded"),
  f("f.mins_since_out", OUT, "A", SINCE, null),
  f("f.mins_since_reset", ["PASSWORD_RESET"], "C", SINCE, null),
  f("f.mins_since_sim_swap", ["SIM_SWAP"], "C", SINCE, null),
  f("f.new_device", ["DEVICE_CHANGE"], "C", { kind: "latest", path: ["new_device_id"] }, null),
  f("f.out_cnt_60m", OUT, "A", COUNT, 60),
  ...[10, 15, 20, 25, 30].map((n) => f(`f.out_count_${n}m`, OUT, "A", COUNT, n)),
  f("f.out_new_sum_90m", ["TRANSFER"], "A", SUM, 90, false, "new_payee"),
  f("f.out_sum_30m_inc", OUT, "A", SUM, 30, true),
  ...[15, 30, 60, 90].map((n) => f(`f.out_sum_${n}m`, OUT, "A", SUM, n)),
  f("f.payers_60m", ["TRANSFER"], "P", { kind: "distinct", path: ["account_id"] }, 60),
  f("f.senders_15m", ["TRANSFER"], "P", { kind: "distinct", path: ["account_id"] }, 15, true),
  f("f.senders_to_cp_60m", ["TRANSFER"], "P", { kind: "distinct", path: ["account_id"] }, 60, true),
  f("f.small_card_10m", ["CARD_TXN"], "K", COUNT, 10, false, "amount_le_100"),
  f("f.tr_max_60m", ["TRANSFER"], "A", MAX, 60),
];

export const FEATURE_BY_NAME = new Map(FEATURES.map((s) => [s.name, s]));

export function isKnownFact(name: string): boolean {
  return name in EVENT_FIELDS || name in BUILTINS || FEATURE_BY_NAME.has(name);
}

// ---------- plain-language descriptions for the compiler prompt ----------

const TYPE_WORD: Partial<Record<EventType, string>> = {
  TRANSFER: "transfers", MFS_CASHOUT: "MFS cash-outs", CARD_TXN: "card payments", BILL_PAY: "bill payments",
  LOGIN: "logins", DEVICE_CHANGE: "device changes", SIM_SWAP: "SIM swaps", PASSWORD_RESET: "password resets",
};
const KEY_WORD: Record<FeatureKey, string> = {
  A: "of the same account (account_id)", C: "of the same customer (customer.id)",
  K: "of the same card (card_id)", D: "of the same device (device_id)",
  P: "to the same payee account (counterparty.account_id)",
};
const FILTER_WORD: Record<FilterName, string> = {
  failed: " whose login failed (success = false)",
  succeeded: " whose login succeeded (success = true)",
  amount_ge_10000: " whose amount is at least 10000",
  amount_le_100: " whose amount is at most 100",
  new_payee: " whose counterparty.first_seen is missing or null (payee never paid before)",
};

export function describeFeature(s: FeatureSpec): string {
  const types = s.types.map((t) => TYPE_WORD[t] ?? t).join(" or ");
  const flt = s.filter ? FILTER_WORD[s.filter] : "";
  const win = s.window === null ? "" : `, in the ${s.window} minutes before this event (both ends included)`;
  const cur = s.window === null ? "" : s.inclusive ? "; the current event ALSO counts" : "; the current event does NOT count";
  const what = `earlier ${types}${flt} ${KEY_WORD[s.key]}`;
  switch (s.measure.kind) {
    case "count": return `Number of ${what}${win}${cur}. 0 if none.`;
    case "distinct": return `Number of different ${s.measure.path.join(".")} values among ${what}${win}${cur}. 0 if none.`;
    case "sum": return `Sum of amount over ${what}${win}${cur}. 0 if none.`;
    case "max": return `Largest amount among ${what}${win}${cur}. Missing if none.`;
    case "latest": return `The ${s.measure.path.join(".")} of the latest of the ${what}. Missing if none.`;
    case "since": return `Whole minutes since the latest of the ${what}. Missing if none.`;
  }
}
