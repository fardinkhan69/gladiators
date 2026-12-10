import { expect, it } from "vitest";
import { FEATURES } from "../../src/rules/catalog.ts";
import { computeFact, History, MISSING } from "../../src/engine/features.ts";
import type { Ev } from "../../src/http/validate.ts";
import { at, customer, NightBuilder } from "../fixtures.ts";

type Sample = "transfer" | "large" | "cash" | "bill" | "card" | "failed" | "login" | "reset" | "swap" | "change";
type Key = "account" | "customer" | "device" | "payee" | "card";
type Value = number | string | typeof MISSING;
type Case = [name: string, past: Sample, key: Key, minutes: number | null, match: Value, empty: Value];

// Independent expected values from the published table. The current payment is 7 Taka,
// the earlier payment is 20 (10000 for the large-transfer filter).
const cases: Case[] = [
  ["agents_90m", "cash", "account", 90, 2, 1],
  ["bills_20m", "bill", "account", 20, 1, 0],
  ...([["card_30m", 30], ["card_cnt_5m", 5], ["card_count_10m", 10], ["card_txn_15m", 15]] as const)
    .map(([name, w]): Case => [name, "card", "card", w, 1, 0]),
  ["card_max_120m", "card", "card", 120, 20, 7],
  ["card_max_30m", "card", "card", 30, 20, MISSING],
  ["cash_count_60m", "cash", "customer", 60, 1, 0],
  ["cash_max_45m", "cash", "account", 45, 20, MISSING],
  ["cashouts_10m", "cash", "account", 10, 1, 0],
  ["cp_senders_30m", "transfer", "payee", 30, 2, 1],
  ["cust_amt_60m", "transfer", "customer", 60, 20, 0],
  ["dev_big_60m", "large", "device", 60, 1, 0],
  ["dev_fail_30m", "failed", "device", 30, 1, 0],
  ["dev_people_60m", "login", "device", 60, 1, 0],
  ["devices_60m", "login", "customer", 60, 1, 0],
  ["failed_25m", "failed", "customer", 25, 1, 0],
  ...[20, 30, 45, 60].map((w): Case => [`failed_logins_${w}m`, "failed", "customer", w, 1, 0]),
  ["last_memo", "transfer", "account", null, "prior memo", MISSING],
  ["last_out_memo", "cash", "account", null, "prior memo", MISSING],
  ["last_reset_method", "reset", "customer", null, "CALL_CENTER", MISSING],
  ["mins_since_device_change", "change", "customer", null, 7, MISSING],
  ["mins_since_fail", "failed", "customer", null, 7, MISSING],
  ["mins_since_login", "login", "customer", null, 7, MISSING],
  ["mins_since_out", "bill", "account", null, 7, MISSING],
  ["mins_since_reset", "reset", "customer", null, 7, MISSING],
  ["mins_since_sim_swap", "swap", "customer", null, 7, MISSING],
  ["new_device", "change", "customer", null, "D-new", MISSING],
  ["out_cnt_60m", "cash", "account", 60, 1, 0],
  ...[10, 15, 20, 25, 30].map((w): Case => [`out_count_${w}m`, "transfer", "account", w, 1, 0]),
  ["out_new_sum_90m", "transfer", "account", 90, 20, 0],
  ["out_sum_30m_inc", "transfer", "account", 30, 27, 7],
  ...[15, 30, 60, 90].map((w): Case => [`out_sum_${w}m`, "card", "account", w, 20, 0]),
  ["payers_60m", "transfer", "payee", 60, 1, 0],
  ["senders_15m", "transfer", "payee", 15, 2, 1],
  ["senders_to_cp_60m", "transfer", "payee", 60, 2, 1],
  ["small_card_10m", "card", "card", 10, 1, 0],
  ["tr_max_60m", "transfer", "account", 60, 20, MISSING],
];

function sample(b: NightBuilder, kind: Sample, current: boolean, minute: number): Ev {
  const money = { account_id: "A", customer: customer("C"), amount: current ? 7 : 20 };
  const opts = { seq: current ? 10 : 2, min: minute };
  switch (kind) {
    case "cash": return b.ev("MFS_CASHOUT", { ...money, agent_id: current ? "G-new" : "G-old", geo: "Dhaka", memo: "prior memo" }, opts);
    case "card": return b.ev("CARD_TXN", { ...money, card_id: "K", merchant: { id: "M", country: "BD", category: "FOOD" }, entry_mode: "POS" }, opts);
    case "bill": return b.ev("BILL_PAY", { ...money, biller_category: "GAS" }, opts);
    case "login": case "failed": return b.ev("LOGIN", { customer: money.customer, geo: "Dhaka", device_id: "D-1", success: kind === "login" }, opts);
    case "change": return b.ev("DEVICE_CHANGE", { customer: money.customer, old_device_id: "D-old", new_device_id: "D-new" }, opts);
    case "reset": return b.ev("PASSWORD_RESET", { customer: money.customer, device_id: "D-1", method: "CALL_CENTER" }, opts);
    case "swap": return b.ev("SIM_SWAP", { customer: money.customer }, opts);
    default: return b.transfer("A", "C", kind === "large" ? 10000 : money.amount, "X", { memo: "prior memo" }, opts);
  }
}

function otherGroup(ev: Ev, key: Key): Ev {
  switch (key) {
    case "customer": return { ...ev, customer: customer("C-other") };
    case "account": return { ...ev, account_id: "A-other" };
    case "device": return { ...ev, device_id: "D-other" };
    case "card": return { ...ev, card_id: "K-other" };
    case "payee": return { ...ev, counterparty: { ...(ev.counterparty as object), account_id: "X-other" } };
  }
}

it("covers every published feature exactly once", () => {
  expect(cases.map(([n]) => "f." + n).sort()).toEqual(FEATURES.map(s => s.name).sort());
});

it.each(cases)("%s handles qualifying, non-qualifying and empty history", (name, kind, key, window, match, empty) => {
  const b = new NightBuilder("golden");
  const cur = sample(b, key === "card" ? "card" : name === "agents_90m" ? "cash" : "transfer", true, 150);
  const past = sample(b, kind, false, 150 - (window ?? 7));
  if (key === "payee") past.account_id = "A-second-sender";
  const read = (...events: Ev[]) => {
    const history = new History();
    for (const ev of events) history.add(ev);
    return computeFact("f." + name, cur, history, { balanceOf: () => 0, isFraudPayee: () => false });
  };
  expect(read()).toBe(empty);
  expect(read(otherGroup(past, key))).toBe(empty);
  expect(read({ ...past, type: "SESSION_END" })).toBe(empty);
  expect(read(past)).toBe(match);
  if (window !== null) expect(read({ ...past, ts: at(149 - window, 59) })).toBe(empty);
  if (kind === "failed" || name === "mins_since_login") expect(read({ ...past, success: !past.success })).toBe(empty);
  if (kind === "large") expect(read({ ...past, amount: 9999 })).toBe(empty);
  if (name === "small_card_10m") expect(read({ ...past, amount: 101 })).toBe(empty);
  if (name === "out_new_sum_90m") expect(read({ ...past, counterparty: { ...(past.counterparty as object), first_seen: "2026-12-01" } })).toBe(empty);
});
