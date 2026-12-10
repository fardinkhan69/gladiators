// Usage: node --env-file=.env scripts/probe-llm.ts [modelSpec ...]
// modelSpec: openai:<model-id> (LLM_API_KEY, LLM_BASE_URL) | google:<model-id> | groq:<model-id>
import { readFileSync } from "node:fs";
import { callProvider, poolSpec, providerFromSpec, type Provider } from "../src/rules/compile.ts";

const n0 = JSON.parse(readFileSync("problem_set/Night_Watch_Night_0.json", "utf8"));
const r2 = n0.deliveries[4].event.rules.rules.map((r: { text: string }) => r.text);
const r1 = n0.deliveries[0].event.config.rules.rules.map((r: { text: string }) => r.text);

const ATO2 = { all: [
  { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
  { fact: "counterparty.is_new", op: "eq", value: true },
  { any: [{ fact: "event.amount", op: "gte", value: 50000 }, { fact: "f.out_count_10m", op: "gte", value: 1 }] },
] };
const ATO3 = { all: [{ fact: "f.failed_logins_45m", op: "gte", value: 2 }, { fact: "f.mins_since_sim_swap", op: "lte", value: 60 }] };
const expect = (rules: unknown[], golden: unknown[]) => JSON.stringify(rules) === JSON.stringify(golden);

const specs = process.argv.slice(2).length ? process.argv.slice(2) : poolSpec().split(",").map((x) => x.split("@")[0]!);

function provider(spec: string): Provider {
  const p = providerFromSpec(spec);
  if (!p) throw new Error(`no API key configured for ${spec}`);
  return p;
}

await Promise.all(specs.map(async (spec) => {
  for (const [label, texts, golden] of [["R-1", r1, [ATO2]], ["R-2", r2, [ATO2, ATO3]]] as const) {
    const t0 = Date.now();
    try {
      const rules = await callProvider(provider(spec), texts, AbortSignal.timeout(20000));
      const ok = expect(rules.map((r) => r.when), golden as unknown as unknown[]);
      const outcome = rules.map((r) => `${r.decision}/${r.reason}/f=${r.freeze}/s=${r.stop}`).join(" ");
      console.log(`${spec} ${label} ${Date.now() - t0}ms tree=${ok ? "OK" : "DIFF"} ${outcome}`);
      if (!ok) console.log("   ", JSON.stringify(rules.map((r) => r.when)));
    } catch (e) {
      console.log(`${spec} ${label} ${Date.now() - t0}ms ERROR ${(e as Error).message.slice(0, 200)}`);
    }
  }
}));
