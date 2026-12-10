import { describe, expect, it } from "vitest";
import { NightBuilder, coordinatorFor, customer } from "../fixtures.ts";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("ordering, gaps and idempotency", () => {
  it("processes a reversed pair in seq order", async () => {
    const b = new NightBuilder("S-ord");
    const c = coordinatorFor(b);
    expect((await c.submit(b.start([["A-1", "C-1", 1000]]))).status).toBe(200);
    const e2 = b.transfer("A-1", "C-1", 600);
    const e3 = b.transfer("A-1", "C-1", 600);
    const p3 = c.submit(e3);
    await sleep(20);
    const p2 = c.submit(e2);
    const [r2, r3] = await Promise.all([p2, p3]);
    expect((r2.body as { decision: string }).decision).toBe("APPROVE");
    expect((r3.body as { reason_codes: string[] }).reason_codes).toEqual(["INSUFFICIENT_FUNDS"]);
  });

  it("gives up a missing slot after the gap timeout, then answers the late copy with STALE_SEQ", async () => {
    const b = new NightBuilder("S-gap");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 1000]], [], 5, 80));
    const lost = b.transfer("A-1", "C-1", 900);
    const next = b.transfer("A-1", "C-1", 900);
    const t0 = Date.now();
    const r = await c.submit(next);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(70);
    expect((r.body as { decision: string }).decision).toBe("APPROVE"); // lost debit never applied
    expect(await c.submit(lost)).toEqual({ status: 409, body: { error: "STALE_SEQ" } });
  });

  it("replays duplicates and rejects mismatches, pending or committed", async () => {
    const b = new NightBuilder("S-dup");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 1000]]));
    const e2 = b.transfer("A-1", "C-1", 100);
    const e3 = b.transfer("A-1", "C-1", 100);
    const p3a = c.submit(e3);
    const p3b = c.submit({ ...e3 });
    expect(await c.submit({ ...e3, amount: 101 })).toEqual({ status: 409, body: { error: "PAYLOAD_MISMATCH" } });
    await c.submit(e2);
    const [a, bb] = await Promise.all([p3a, p3b]);
    expect(a).toEqual(bb);
    // key order does not matter
    const reordered = Object.fromEntries(Object.entries(e2).reverse()) as typeof e2;
    expect((await c.submit(reordered)).body).toMatchObject({ decision: "APPROVE", balance_after: 900 });
    expect(await c.submit({ ...e2, memo: "x" })).toEqual({ status: 409, body: { error: "PAYLOAD_MISMATCH" } });
  });

  it("treats a copy that differs only in received_at as a duplicate, pending or committed", async () => {
    const b = new NightBuilder("S-dup-rx");
    const c = coordinatorFor(b);
    await c.submit(b.start([["A-1", "C-1", 1000]]));
    const e2 = b.transfer("A-1", "C-1", 100);
    const e3 = b.transfer("A-1", "C-1", 100);
    const p3a = c.submit(e3);
    const p3b = c.submit({ ...e3, received_at: "2026-12-10T23:59:59+06:00" });
    const r2 = await c.submit(e2);
    const [a, bb] = await Promise.all([p3a, p3b]);
    expect(bb).toEqual(a);
    expect(a.body).toMatchObject({ balance_after: 800 });
    // committed: late redelivery with a new received_at replays the stored reply, no second debit
    expect(await c.submit({ ...e2, received_at: "2026-12-11T01:00:00+06:00" })).toEqual(r2);
    // any other field change is still a mismatch
    expect(await c.submit({ ...e2, received_at: "2026-12-11T01:00:00+06:00", ts: "2026-12-11T01:00:00+06:00" }))
      .toEqual({ status: 409, body: { error: "PAYLOAD_MISMATCH" } });
  });

  it("rejects unknown session and unknown accounts without consuming the seq", async () => {
    const b = new NightBuilder("S-unk");
    const c = coordinatorFor(b);
    expect(await c.submit(b.transfer("A-1", "C-1", 1, "X-1", {}, { seq: 2 }))).toEqual({ status: 400, body: { error: "UNKNOWN_SESSION" } });
    b.seq = 1;
    await c.submit(b.start([["A-1", "C-1", 1000], ["A-2", "C-2", 0]]));
    expect(await c.submit(b.transfer("A-9", "C-1", 1, "X-1", {}, { seq: 2 }))).toEqual({ status: 400, body: { error: "UNKNOWN_ACCOUNT" } });
    expect(await c.submit(b.transfer("A-1", "C-1", 1, "A-7", { rail: "INTERNAL" }, { seq: 2 }))).toEqual({ status: 400, body: { error: "UNKNOWN_ACCOUNT" } });
    const ok = await c.submit(b.transfer("A-1", "C-1", 10, "A-2", { rail: "INTERNAL" }, { seq: 2 }));
    expect(ok.body).toMatchObject({ decision: "APPROVE", balance_after: 990 });
    // receiver got the credit: an outgoing 10 from A-2 now passes funds
    const r = await c.submit(b.ev("BILL_PAY", { customer: customer("C-2"), account_id: "A-2", amount: 10, biller_category: "GAS" }, { seq: 3 }));
    expect(r.body).toMatchObject({ decision: "APPROVE", balance_after: 0 });
  });

  it("keeps identical ids in two concurrent nights isolated", async () => {
    const run = async (sid: string, amount: number) => {
      const b = new NightBuilder(sid);
      const c = coordinatorFor(b);
      await c.submit(b.start([["A-1", "C-1", 1000]]));
      return c.submit(b.transfer("A-1", "C-1", amount));
    };
    const [x, y] = await Promise.all([run("S-iso-1", 100), run("S-iso-2", 300)]);
    expect(x.body).toMatchObject({ balance_after: 900 });
    expect(y.body).toMatchObject({ balance_after: 700 });
  });

  it("30-request shuffled burst equals serial processing", async () => {
    const mk = (sid: string) => {
      const b = new NightBuilder(sid);
      const start = b.start([["A-1", "C-1", 10000], ["A-2", "C-2", 0]]);
      const evs = Array.from({ length: 30 }, (_, i) => i % 3 === 0
        ? b.transfer("A-1", "C-1", 700, "A-2", { rail: "INTERNAL" })
        : b.ev("MFS_CASHOUT", { customer: customer("C-1"), account_id: "A-1", amount: 450, agent_id: `AG-${i}`, geo: "Dhaka" }));
      return { b, start, evs };
    };
    const serial = mk("S-burst-serial");
    const cs = coordinatorFor(serial.b);
    await cs.submit(serial.start);
    const want: unknown[] = [];
    for (const e of serial.evs) want.push((await cs.submit(e)).body);

    const burst = mk("S-burst-shuffled");
    const cb = coordinatorFor(burst.b);
    await cb.submit(burst.start);
    const shuffled = [...burst.evs].sort(() => Math.random() - 0.5);
    const got = await Promise.all(shuffled.map((e) => cb.submit(e).then((r) => [e.seq, r.body] as const)));
    const bySeq = new Map(got);
    expect(burst.evs.map((e) => bySeq.get(e.seq))).toEqual(want);
  });
});
