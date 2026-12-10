import { describe, expect, it } from "vitest";
import { NightBuilder, body, coordinatorFor, customer, leaf } from "../fixtures.ts";

const HOLD_ALL = { id: "R-H", priority: 1, body: body({ all: [] }, "HOLD", "MULE_ACTIVITY") };

describe("bank mechanics", () => {
  it("hold reserves, LEGIT captures and credits INTERNAL receiver once, repeated verdict is a no-op", async () => {
    const b = new NightBuilder("S-legit");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 100], ["A-2", "C-2", 20]], [HOLD_ALL]));
    const h = await c.submit(b.transfer("A-1", "C-1", 40, "A-2", { rail: "INTERNAL" }));
    expect(h.body).toMatchObject({ decision: "HOLD", reason_codes: ["MULE_ACTIVITY"], balance_after: 60, matched_rules: ["R-H"] });
    const v = await c.submit(b.ev("ANALYST_VERDICT", { ref_seq: 2, verdict: "LEGIT" }));
    expect(v.body).toEqual({ decision: "ACK", reason_codes: ["NONE"], matched_rules: [], actions: [] });
    await c.submit(b.ev("ANALYST_VERDICT", { ref_seq: 2, verdict: "LEGIT" }));
    await c.submit(b.ev("ANALYST_VERDICT", { ref_seq: 2, verdict: "FRAUD" }));
    const credit = await c.submit(b.ev("SALARY_CREDIT", { customer: customer("C-2"), account_id: "A-2", amount: 1, source: "X" }));
    expect(credit.body).toMatchObject({ decision: "APPROVE", balance_after: 61 });
    const a1 = await c.submit(b.ev("SALARY_CREDIT", { customer: customer("C-1"), account_id: "A-1", amount: 1, source: "X" }));
    expect(a1.body).toMatchObject({ balance_after: 61 });
  });

  it("FRAUD releases the hold, flags the payee for every sender", async () => {
    const flagRule = { id: "R-F", priority: 1, body: body(leaf("counterparty.confirmed_fraud", "eq", true), "DECLINE", "MULE_ACTIVITY", true, true) };
    const b = new NightBuilder("S-fraud");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 100], ["A-2", "C-2", 100]], [flagRule, { ...HOLD_ALL, priority: 2 }]));
    expect((await c.submit(b.transfer("A-1", "C-1", 40, "X-9"))).body).toMatchObject({ decision: "HOLD", balance_after: 60 });
    await c.submit(b.ev("ANALYST_VERDICT", { ref_seq: 2, verdict: "FRAUD" }));
    const r = await c.submit(b.transfer("A-2", "C-2", 10, "X-9"));
    expect(r.body).toMatchObject({
      decision: "DECLINE", reason_codes: ["MULE_ACTIVITY"], matched_rules: ["R-F"],
      actions: [{ type: "FREEZE", account_id: "A-2" }], balance_after: 100,
      facts: { "counterparty.confirmed_fraud": true },
    });
    const frozen = await c.submit(b.transfer("A-2", "C-2", 10000, "X-1"));
    expect(frozen.body).toMatchObject({ decision: "DECLINE", reason_codes: ["ACCOUNT_FROZEN"], matched_rules: [], actions: [] });
    const a1 = await c.submit(b.ev("BILL_PAY", { customer: customer("C-1"), account_id: "A-1", amount: 100, biller_category: "GAS" }));
    expect(a1.body).toMatchObject({ decision: "HOLD", balance_after: 0 }); // 100 released back
  });

  it("capacity per Dhaka hour turns extra holds into APPROVE without freeing slots", async () => {
    const b = new NightBuilder("S-cap");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 1000]], [HOLD_ALL], 1));
    expect((await c.submit(b.transfer("A-1", "C-1", 10))).body).toMatchObject({ decision: "HOLD", balance_after: 990 });
    await c.submit(b.ev("ANALYST_VERDICT", { ref_seq: 2, verdict: "FRAUD" }));
    const over = await c.submit(b.transfer("A-1", "C-1", 10));
    expect(over.body).toMatchObject({ decision: "APPROVE", reason_codes: ["HOLD_CAPACITY_EXCEEDED"], matched_rules: ["R-H"], balance_after: 990 });
    const nextHour = await c.submit(b.transfer("A-1", "C-1", 10, "X-1", {}, { min: 61 }));
    expect(nextHour.body).toMatchObject({ decision: "HOLD" });
  });

  it("frozen beats insufficient funds; money in credits a frozen account; equality passes funds", async () => {
    const decl = { id: "R-D", priority: 1, body: body(leaf("event.amount", "gte", 500), "DECLINE", "ACCOUNT_TAKEOVER", true) };
    const b = new NightBuilder("S-frz");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 500]], [decl]));
    expect((await c.submit(b.transfer("A-1", "C-1", 500))).body).toMatchObject({ decision: "DECLINE", actions: [{ type: "FREEZE", account_id: "A-1" }], balance_after: 500 });
    expect((await c.submit(b.transfer("A-1", "C-1", 9999))).body).toMatchObject({ reason_codes: ["ACCOUNT_FROZEN"] });
    expect((await c.submit(b.ev("REMITTANCE_IN", { customer: customer("C-1"), account_id: "A-1", amount: 5, source_country: "AE" }))).body)
      .toMatchObject({ decision: "APPROVE", reason_codes: ["NONE"], balance_after: 505 });
  });

  it("multi-match: strictest decision, reasons only from rules with that decision, stop includes its rule", async () => {
    const rules = [
      { id: "b", priority: 5, body: body({ all: [] }, "HOLD", "ACCOUNT_TAKEOVER") },
      { id: "a", priority: 5, body: body({ all: [] }, "APPROVE", "NONE") },
      { id: "c", priority: 9, body: body({ all: [] }, "DECLINE", "MULE_ACTIVITY", false, true) },
      { id: "d", priority: 10, body: body(leaf("f.out_count_10m", "gte", 0), "DECLINE", "CARD_TESTING", true) },
    ];
    const b = new NightBuilder("S-mm");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 500]], rules));
    const r = await c.submit(b.transfer("A-1", "C-1", 1));
    expect(r.body).toMatchObject({
      decision: "DECLINE", reason_codes: ["MULE_ACTIVITY"], matched_rules: ["a", "b", "c"], actions: [],
      facts: { "f.out_count_10m": 0 }, balance_after: 500,
    });
  });

  it("multi-match: distinct reasons of every rule sharing the winning decision, in evaluation order", async () => {
    const rules = [
      { id: "h", priority: 1, body: body({ all: [] }, "HOLD", "SOCIAL_ENGINEERING_SCAM") },
      { id: "d2", priority: 3, body: body({ all: [] }, "DECLINE", "CARD_TESTING") },
      { id: "d1", priority: 2, body: body({ all: [] }, "DECLINE", "ACCOUNT_TAKEOVER") },
      { id: "d3", priority: 4, body: body({ all: [] }, "DECLINE", "ACCOUNT_TAKEOVER") },
      { id: "h2", priority: 5, body: body({ all: [] }, "HOLD", "MULE_ACTIVITY") },
    ];
    const b = new NightBuilder("S-mm2");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 500]], rules));
    expect((await c.submit(b.transfer("A-1", "C-1", 1))).body).toMatchObject({
      decision: "DECLINE", reason_codes: ["ACCOUNT_TAKEOVER", "CARD_TESTING"], matched_rules: ["h", "d1", "d2", "d3", "h2"],
    });
  });

  it("multi-match: NONE is dropped when another rule with the winning decision gives a real reason", async () => {
    const rules = [
      { id: "n1", priority: 1, body: body({ all: [] }, "HOLD", "NONE") },
      { id: "h1", priority: 2, body: body({ all: [] }, "HOLD", "MULE_ACTIVITY") },
      { id: "n2", priority: 3, body: body({ all: [] }, "HOLD", "NONE") },
    ];
    const b = new NightBuilder("S-mm3");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 500]], rules));
    expect((await c.submit(b.transfer("A-1", "C-1", 1))).body).toMatchObject({
      decision: "HOLD", reason_codes: ["MULE_ACTIVITY"], matched_rules: ["n1", "h1", "n2"],
    });
  });

  it("default with non-APPROVE decision and a failed start compile keeps default", async () => {
    const b = new NightBuilder("S-def");
    const c = coordinatorFor(b);
    const start = b.start([["A-1", "C-1", 500]], [], 5, 80, { decision: "HOLD", reason: "DORMANT_REACTIVATION" });
    (start.config as { rules: { rules: unknown[] } }).rules.rules.push({ id: "R-X", priority: 1, enabled: true, text: "untranslatable" });
    expect(await c.submit(start)).toEqual({ status: 422, body: { error: "COMPILATION_FAILED" } });
    expect(await c.submit({ ...start })).toEqual({ status: 422, body: { error: "COMPILATION_FAILED" } });
    const r = await c.submit(b.transfer("A-1", "C-1", 100));
    expect(r.body).toMatchObject({ decision: "HOLD", reason_codes: ["DORMANT_REACTIVATION"], matched_rules: [], facts: {}, balance_after: 400 });
  });
});
