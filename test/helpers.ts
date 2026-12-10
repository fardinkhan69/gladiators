import { readFileSync } from "node:fs";
import type { ModelRule } from "../src/rules/ast.ts";
import type { Translate } from "../src/rules/compile.ts";

export const N0 = JSON.parse(readFileSync(new URL("../problem_set/Night_Watch_Night_0.json", import.meta.url), "utf8"));

export const ATO2: ModelRule = {
  i: 0,
  when: { all: [
    { fact: "f.mins_since_sim_swap", op: "lte", value: 60 },
    { fact: "counterparty.is_new", op: "eq", value: true },
    { any: [{ fact: "event.amount", op: "gte", value: 50000 }, { fact: "f.out_count_10m", op: "gte", value: 1 }] },
  ] },
  decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: true, stop: true,
};
export const ATO3: ModelRule = {
  i: 1,
  when: { all: [{ fact: "f.failed_logins_45m", op: "gte", value: 2 }, { fact: "f.mins_since_sim_swap", op: "lte", value: 60 }] },
  decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false, stop: false,
};

/** Deterministic translator: exact text -> rule body. Throws for unknown text (=> 422). */
export function goldenTranslator(table: Record<string, Omit<ModelRule, "i">>): Translate & { calls: number } {
  const fn = (async (texts: string[]) => {
    fn.calls++;
    return texts.map((t, i) => {
      const b = table[t];
      if (!b) throw new Error(`no golden for: ${t.slice(0, 40)}`);
      return { ...b, i };
    });
  }) as Translate & { calls: number };
  fn.calls = 0;
  return fn;
}

export function n0Translator() {
  const r1 = N0.deliveries[0].event.config.rules.rules[0].text;
  const [r2a, r2b] = N0.deliveries[4].event.rules.rules.map((r: { text: string }) => r.text);
  return goldenTranslator({ [r1]: ATO2, [r2a]: ATO2, [r2b]: ATO3 });
}

/** Expression DSL for writing rules in tests. */
export const rule = (id: string, priority: number, when: ModelRule["when"], decision: ModelRule["decision"],
  reason: ModelRule["reason"], opts: { freeze?: boolean; stop?: boolean } = {}) =>
  ({ id, priority, text: `TEXT:${id}`, body: { when, decision, reason, freeze: opts.freeze ?? false, stop: opts.stop ?? false } });
