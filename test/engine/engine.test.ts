import { describe, expect, it } from "vitest";
import { evalCondition, evalLeaf } from "../../src/engine/evaluate.ts";
import { MISSING, History, computeFact, computeFeature } from "../../src/engine/features.ts";
import { FEATURES, FEATURE_BY_NAME } from "../../src/rules/catalog.ts";
import { compareCodePoints } from "../../src/rules/ast.ts";
import { parseEvent, ValidationError } from "../../src/http/validate.ts";
import { NightBuilder, at, customer } from "../fixtures.ts";

describe("operators", () => {
  it.each([
    ["eq", 5, 5, true], ["eq", 5, "5", false], ["eq", true, 1, false], ["neq", true, 1, false], ["neq", "a", "b", true],
    ["neq", MISSING, "x", false], ["gte", 10, 10, true], ["gt", 10, 10, false], ["lt", -6, -5, true], ["lte", "5", 5, false],
    ["gte", 2 ** 40, 2 ** 33, true], ["in", "a", ["b", "a"], true], ["in", 1, ["1"], false], ["in", "a", [], false],
    ["not_in", "a", [], true], ["not_in", MISSING, [], false], ["not_in", 1, ["1"], true],
    ["contains_any", "Send BKASH now", ["bkash"], true], ["contains_any", "", [""], true], ["contains_any", "x", [], false],
    ["contains_any", 5, ["5"], false], ["contains_any", "টাকা পাঠান", ["টাকা"], true],
    ["contains_any", "Café", ["café"], true], ["eq", "Cash", "cash", false],
    ["is_missing", MISSING, null, true], ["is_missing", "", null, false], ["is_missing", false, null, false], ["is_missing", 0, null, false],
  ] as const)("%s(%s, %j) = %s", (op, v, value, want) => {
    expect(evalLeaf(v as never, op, value as never)).toBe(want);
  });

  it("groups and not", () => {
    const r = () => MISSING;
    expect(evalCondition({ all: [] }, r)).toBe(true);
    expect(evalCondition({ any: [] }, r)).toBe(false);
    expect(evalCondition({ not: { fact: "x", op: "neq", value: 1 } }, r)).toBe(true);
  });

  it("code point id ordering", () => {
    expect(["b", "a", "B", "\u{1F600}", "￿"].sort(compareCodePoints)).toEqual(["B", "a", "b", "￿", "\u{1F600}"]);
  });
});

describe("features", () => {
  it("catalog has the 49 published keywords", () => {
    expect(FEATURES.length).toBe(49);
    expect(FEATURE_BY_NAME.has("f.out_count_60m")).toBe(false);
    expect(FEATURE_BY_NAME.has("f.failed_logins_25m")).toBe(false);
  });

  const setup = () => {
    const b = new NightBuilder("S-f");
    const h = new History();
    const add = (e: ReturnType<NightBuilder["ev"]>) => { h.add(e); return e; };
    return { b, h, add };
  };
  const bank = { balanceOf: () => 500, isFraudPayee: () => false };

  it("window is inclusive at both ends and excludes the current event", () => {
    const { b, h, add } = setup();
    add(b.transfer("A-1", "C-1", 100, "X-1", {}, { min: 0 }));        // exactly 10 min before
    add(b.transfer("A-1", "C-1", 100, "X-1", {}, { min: 1 }));
    add(b.transfer("A-2", "C-2", 100, "X-1", {}, { min: 5 }));        // other account
    const cur = b.transfer("A-1", "C-1", 100, "X-1", {}, { min: 10 });
    expect(computeFeature(FEATURE_BY_NAME.get("f.out_count_10m")!, cur, h)).toBe(2);
    expect(computeFeature(FEATURE_BY_NAME.get("f.out_sum_30m_inc")!, cur, h)).toBe(300);
    expect(computeFeature(FEATURE_BY_NAME.get("f.senders_15m")!, cur, h)).toBe(2);
    expect(computeFeature(FEATURE_BY_NAME.get("f.payers_60m")!, cur, h)).toBe(2);
    expect(computeFeature(FEATURE_BY_NAME.get("f.tr_max_60m")!, cur, h)).toBe(100);
    expect(computeFeature(FEATURE_BY_NAME.get("f.cash_max_45m")!, cur, h)).toBe(MISSING);
    const late = b.transfer("A-1", "C-1", 100, "X-1", {}, { min: 10 });
    late.ts = at(10, 1);
    expect(computeFeature(FEATURE_BY_NAME.get("f.out_count_10m")!, late, h)).toBe(1);
  });

  it("latest picks the event first, then the field; minutes since floor", () => {
    const { b, h, add } = setup();
    add(b.transfer("A-1", "C-1", 1, "X-1", { memo: "old" }, { min: 0 }));
    add(b.transfer("A-1", "C-1", 1, "X-1", { memo: null }, { min: 1 }));
    const swap = b.ev("SIM_SWAP", { customer: customer("C-1") }, { min: 2 });
    swap.ts = at(2, 1);
    add(swap);
    const cur = b.transfer("A-1", "C-1", 1, "X-1", {}, { min: 4 });
    expect(computeFeature(FEATURE_BY_NAME.get("f.last_memo")!, cur, h)).toBe(MISSING);
    expect(computeFeature(FEATURE_BY_NAME.get("f.mins_since_sim_swap")!, cur, h)).toBe(1);
    expect(computeFeature(FEATURE_BY_NAME.get("f.mins_since_out")!, cur, h)).toBe(3);
  });

  it("missing grouping key gives missing; logins without amount are skipped in sums", () => {
    const { b, h, add } = setup();
    add(b.ev("LOGIN", { customer: customer("C-1"), device_id: "D-1", geo: "Dhaka", success: false }, { min: 0 }));
    add(b.ev("MFS_CASHOUT", { customer: customer("C-1"), account_id: "A-1", amount: 20000, agent_id: "G", geo: "Dhaka" }, { min: 1 }));
    const cash = b.ev("MFS_CASHOUT", { customer: customer("C-1"), account_id: "A-1", amount: 1, agent_id: "G", geo: "Dhaka" }, { min: 2 });
    expect(computeFeature(FEATURE_BY_NAME.get("f.dev_big_60m")!, cash, h)).toBe(MISSING);
    const tr = b.transfer("A-1", "C-1", 1, "X-1", {}, { min: 3 });
    expect(computeFeature(FEATURE_BY_NAME.get("f.dev_big_60m")!, tr, h)).toBe(0);
    expect(computeFeature(FEATURE_BY_NAME.get("f.cust_amt_60m")!, tr, h)).toBe(0);
    expect(computeFeature(FEATURE_BY_NAME.get("f.dev_fail_30m")!, tr, h)).toBe(1);
    expect(computeFeature(FEATURE_BY_NAME.get("f.agents_90m")!, cash, h)).toBe(1);
  });

  it("built-ins", () => {
    const { b, h, add } = setup();
    add(b.ev("BENEFICIARY_ADD", { customer: customer("C-1"), beneficiary: { account_id: "X-1", bank: "B", name: "N" } }, { min: 0 }));
    const tr = b.transfer("A-1", "C-1", 12345, "X-1", { geo: "Rajshahi", counterparty: { account_id: "X-1", bank: "B", name: "N", first_seen: "2026-12-08" } }, { min: 125 });
    expect(computeFact("txn.hour", tr, h, bank)).toBe(0);
    expect(computeFact("txn.geo_is_home", tr, h, bank)).toBe(true);
    expect(computeFact("txn.amount_pct_of_monthly_avg", tr, h, bank)).toBe(41);
    expect(computeFact("counterparty.is_new", tr, h, bank)).toBe(false);
    expect(computeFact("counterparty.first_seen_days", tr, h, bank)).toBe(3);
    expect(computeFact("counterparty.mins_since_beneficiary_add", tr, h, bank)).toBe(125);
    expect(computeFact("account.balance", tr, h, bank)).toBe(500);
    const card = b.ev("CARD_TXN", { customer: customer("C-1", { avg_monthly_out: 0 }), account_id: "A-1", amount: 3, card_id: "K", merchant: { id: "M", category: "G", country: "BD" }, entry_mode: "POS" });
    expect(computeFact("txn.geo_is_home", card, h, bank)).toBe(MISSING);
    expect(computeFact("txn.amount_pct_of_monthly_avg", card, h, bank)).toBe(300);
    expect(computeFact("counterparty.is_new", card, h, bank)).toBe(MISSING);
    expect(computeFact("f.risk_score", card, h, bank)).toBe(MISSING);
  });
});

describe("validation", () => {
  const base = () => ({
    session_id: "S", seq: 2, type: "TRANSFER", ts: at(1), received_at: at(1),
    customer: customer("C-1"), account_id: "A-1", amount: 10, rail: "NPSB", device_id: "D", geo: "G",
    counterparty: { account_id: "X", bank: "B", name: "N", first_seen: null },
  });
  const code = (raw: string) => { try { parseEvent(raw); return "OK"; } catch (e) { return (e as ValidationError).code; } };
  const mut = (f: (o: ReturnType<typeof base>) => void) => { const o = base(); f(o); return JSON.stringify(o); };

  it.each([
    ["valid", JSON.stringify(base()), "OK"],
    ["memo null", mut((o) => Object.assign(o, { memo: null })), "OK"],
    ["broken", "{", "MALFORMED_JSON"], ["array", "[]", "MALFORMED_JSON"], ["null", "null", "MALFORMED_JSON"], ["empty", "", "MALFORMED_JSON"],
    ["no amount", mut((o) => { delete (o as Partial<typeof o>).amount; }), "MISSING_FIELD"],
    ["null amount", mut((o) => Object.assign(o, { amount: null })), "MISSING_FIELD"],
    ["no first_seen key", mut((o) => { delete (o.counterparty as Partial<typeof o.counterparty>).first_seen; }), "MISSING_FIELD"],
    ["nested missing", mut((o) => { delete (o.customer as Partial<typeof o.customer>).home_geo; }), "MISSING_FIELD"],
    ["amount 0", mut((o) => Object.assign(o, { amount: 0 })), "INVALID_FIELD"],
    ["amount frac", mut((o) => Object.assign(o, { amount: 1.5 })), "INVALID_FIELD"],
    ["amount str", mut((o) => Object.assign(o, { amount: "10" })), "INVALID_FIELD"],
    ["rail", mut((o) => Object.assign(o, { rail: "SWIFT" })), "INVALID_FIELD"],
    ["ts zone", mut((o) => Object.assign(o, { ts: "2026-12-10T22:01:00Z" })), "INVALID_FIELD"],
    ["ts date", mut((o) => Object.assign(o, { ts: "2026-02-30T22:01:00+06:00" })), "INVALID_FIELD"],
    ["first_seen bad", mut((o) => Object.assign(o.counterparty, { first_seen: "2026-13-01" })), "INVALID_FIELD"],
    ["segment", mut((o) => Object.assign(o.customer, { segment: "VIP" })), "INVALID_FIELD"],
    ["memo num", mut((o) => Object.assign(o, { memo: 5 })), "INVALID_FIELD"],
    ["seq 0", mut((o) => Object.assign(o, { seq: 0 })), "INVALID_FIELD"],
    ["type", mut((o) => Object.assign(o, { type: "REFUND" })), "UNKNOWN_TYPE"],
    ["type num", mut((o) => Object.assign(o, { type: 5 })), "INVALID_FIELD"],
  ])("%s", (_n, raw, want) => { expect(code(raw)).toBe(want); });
});
