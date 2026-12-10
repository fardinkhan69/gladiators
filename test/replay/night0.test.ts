import { describe, expect, it, beforeEach } from "vitest";
import request from "supertest";
import { createApp } from "../../src/app.ts";
import { Coordinator } from "../../src/sessions/coordinator.ts";
import { clearCompileCache } from "../../src/rules/compile.ts";
import { N0, n0Translator } from "../helpers.ts";

type Delivery = { event: Record<string, unknown>; status: number; body: unknown; wave: string };

describe("Night 0 replay (golden translator)", () => {
  beforeEach(() => clearCompileCache());

  it("reproduces all 7 responses, with seq 4 arriving before seq 3", async () => {
    const app = createApp(new Coordinator({ translate: n0Translator() }));
    const deliveries: Delivery[] = N0.deliveries;
    const bySeq = new Map(deliveries.map((d) => [d.event.seq as number, d]));
    const results = new Map<number, { status: number; body: unknown }>();
    const send = async (seq: number) => {
      const r = await request(app).post("/decide").set("content-type", "application/json").send(JSON.stringify(bySeq.get(seq)!.event));
      results.set(seq, { status: r.status, body: r.body });
    };
    await send(1);
    await send(2);
    // ooo wave: 4 then 3, concurrently (stagger < 100 ms)
    const p4 = send(4);
    await new Promise((r) => setTimeout(r, 50));
    const p3 = send(3);
    await Promise.all([p4, p3]);
    for (const seq of [5, 6, 7]) await send(seq);

    for (const d of deliveries) {
      const got = results.get(d.event.seq as number)!;
      expect({ seq: d.event.seq, status: got.status, body: got.body }).toEqual({ seq: d.event.seq, status: d.status, body: d.body });
    }

    // duplicate of seq 6 after session end replays the same answer
    const dup = await request(app).post("/decide").send(bySeq.get(6)!.event);
    expect(dup.body).toEqual(bySeq.get(6)!.body);
  });
});
