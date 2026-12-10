import { expect, it } from "vitest";
import request from "supertest";
import { parseExact, stringifyExact } from "../../src/http/integers.ts";
import { parseModelReply, type WireRuleset } from "../../src/rules/compile.ts";
import { createApp } from "../../src/app.ts";
import { Coordinator, type JournalEntry } from "../../src/sessions/coordinator.ts";
import { NightBuilder, customer, coordinatorFor } from "../fixtures.ts";

it("waits for the journal before replying, including duplicates, while another night progresses", async () => {
  const a = new NightBuilder("delayed"), b = new NightBuilder("independent");
  const gate = Promise.withResolvers<void>();
  const writing = Promise.withResolvers<void>();
  const c = new Coordinator({ translate: a.translator(), journal: {
    async append(entries) {
      if (entries[0].sessionId === a.sid) { writing.resolve(); await gate.promise; }
    },
    async loadSession() { return []; },
  } });
  const start = a.start([["A", "C", 20]]);
  const answers: number[] = [];
  const first = c.submit(start).then(r => answers.push(r.status));
  const duplicate = c.submit(start).then(r => answers.push(r.status));
  await writing.promise;
  expect((await c.submit(b.start([["A", "C", 2]]))).status).toBe(200);
  expect(answers).toEqual([]);
  gate.resolve();
  await Promise.all([first, duplicate]);
  expect(answers).toEqual([200, 200]);
});

it.each([false, true])("recovers a failed write before retrying (committed = %s)", async committed => {
  const b = new NightBuilder("retry");
  const durable: JournalEntry[] = [];
  let fail = false;
  const c = new Coordinator({ translate: b.translator(), journal: {
    async append(entries) {
      if (!fail || committed) durable.push(...entries);
      if (fail) { fail = false; throw Error("connection lost"); }
    },
    async loadSession() { return durable.map(e => ({ ...e, payload: JSON.parse(e.canon) })); },
  } });
  await c.submit(b.start([["A", "C", 200]]));
  const debit = b.transfer("A", "C", 80);
  fail = true;
  expect((await c.submit(debit)).status).toBe(503);
  expect((await c.submit(debit)).body).toMatchObject({ balance_after: 120 });
  expect((await c.submit(b.transfer("A", "C", 10))).body).toMatchObject({ balance_after: 110 });
  expect(durable.map(e => e.seq)).toEqual([1, 2, 3]);
});

it("accepts LOGIN with unrelated money fields", async () => {
  const b = new NightBuilder("extras");
  const c = coordinatorFor(b);
  await c.submit(b.start([["A", "C", 100]]));
  const login = b.ev("LOGIN", { customer: customer("C"), device_id: "D", geo: "Dhaka", success: true, account_id: "unknown", amount: 1 });
  expect(await c.submit(login)).toMatchObject({ status: 200, body: { decision: "ACK" } });
});

it("returns the exact numeric token for balances above 2^53, including replay after restart", async () => {
  const b = new NightBuilder("exact");
  const durable: JournalEntry[] = [];
  const c = new Coordinator({ translate: b.translator(), journal: {
    async append(entries) { durable.push(...entries); }, async loadSession() { return []; },
  } });
  await c.submit(b.start([["A", "C", Number.MAX_SAFE_INTEGER]]));
  const credit = () => b.ev("SALARY_CREDIT", { customer: customer("C"), account_id: "A", amount: 1, source: "pay" });
  await c.submit(credit());
  const last = credit();
  const response = await request(createApp(c)).post("/decide").send(last);
  expect(response.text).toContain('"balance_after":9007199254740993');
  const restored = coordinatorFor(b);
  restored.restore(durable.map(e => ({ ...e, payload: JSON.parse(e.canon) })));
  expect((await request(createApp(restored)).post("/decide").send(last)).text).toBe(response.text);
  expect((await restored.submit(b.transfer("A", "C", 2))).body).toMatchObject({ balance_after: Number.MAX_SAFE_INTEGER });
});

it("holds and settles an exact large INTERNAL payment using a large rule literal", async () => {
  const big = 9007199254740993n;
  const b = new NightBuilder("large-transfer");
  const c = new Coordinator({ translate: async () => parseModelReply(
    '{"rules":[{"i":0,"when":{"fact":"event.amount","op":"eq","value":9007199254740993},"decision":"HOLD","reason":"MULE_ACTIVITY","stop":true}]}', 1) });
  const app = createApp(c);
  const send = async (ev: unknown) => {
    const r = await request(app).post("/decide").type("json").send(stringifyExact(ev));
    expect(r.status).toBe(200);
    return parseExact(r.text);
  };
  const start = b.start([["A", "C", 0], ["B", "D", 0]]);
  const config = start.config as { accounts: { balance: number | bigint }[]; rules: WireRuleset };
  config.accounts[0].balance = big;
  config.rules.rules.push({ id: "wide", priority: 1, enabled: true, text: "Exact large payment" });
  await send(start);
  const debit = { ...b.transfer("A", "C", 1, "B", { rail: "INTERNAL" }), amount: big };
  expect(await send(debit)).toMatchObject({ decision: "HOLD", balance_after: 0 });
  await send(b.ev("ANALYST_VERDICT", { ref_seq: debit.seq, verdict: "LEGIT" }));
  const incoming = b.ev("SALARY_CREDIT", { customer: customer("D"), account_id: "B", amount: 1, source: "pay" });
  expect(await send(incoming)).toMatchObject({ balance_after: big + 1n });
});
