// Replay Night 0 against a running service.
// Usage: node scripts/replay-n0.ts [baseUrl] [sessionSuffix]
import { readFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";

const base = process.argv[2] ?? "http://localhost:3000";
const suffix = process.argv[3] ?? `-${Date.now()}`;
const n0 = JSON.parse(readFileSync("problem_set/Night_Watch_Night_0.json", "utf8"));
type D = { event: Record<string, unknown>; status: number; body: unknown };
const bySeq = new Map<number, D>(n0.deliveries.map((d: D) => [d.event.seq as number, d]));
let failures = 0;

async function send(seq: number) {
  const d = bySeq.get(seq)!;
  const ev = { ...d.event, session_id: `${d.event.session_id}${suffix}` };
  const t0 = Date.now();
  const r = await fetch(`${base}/decide`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(ev), signal: AbortSignal.timeout(8000) });
  const body = await r.json();
  const ok = r.status === d.status && isDeepStrictEqual(body, d.body);
  if (!ok) failures++;
  console.log(`seq ${seq}: ${r.status} ${Date.now() - t0}ms ${ok ? "OK" : "MISMATCH " + JSON.stringify(body)}`);
}

const h0 = Date.now();
const h = await fetch(`${base}/health`, { signal: AbortSignal.timeout(90000) });
const health = await h.json();
if (h.status !== 200 || !isDeepStrictEqual(health, { status: "ok" })) throw new Error("Health check failed");
console.log(`health ${h.status} ${Date.now() - h0}ms ${JSON.stringify(health)}`);
await send(1);
await send(2);
const p4 = send(4);
await new Promise((r) => setTimeout(r, 50));
await Promise.all([p4, send(3)]);
for (const s of [5, 6, 7]) await send(s);
console.log(failures ? `${failures} MISMATCHES` : "ALL 7 OK");
process.exitCode = failures ? 1 : 0;
