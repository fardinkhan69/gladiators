import { expect, it } from "vitest";
import { callProvider } from "../../src/rules/compile.ts";

const provider = { name: "fixture", call: async () => JSON.stringify({ rules: [{
  i: 0, when: { not: { fact: "f.out_count_20m", op: "gte", value: 2 } },
  decision: "HOLD", reason: "MULE_ACTIVITY", stop: true,
}] }) };

it("keeps an unsupported minute window missing within a negated condition", async () => {
  const [rule] = await callProvider(provider, ['At least 2 payments in the 17 minutes before this one. Memo contains "20 minutes".'], new AbortController().signal);
  expect(rule.when).toEqual({ not: { fact: "unknown.out_count_17m", op: "gte", value: 2 } });
});

it("rejects a provider that substitutes a different published window", async () => {
  await expect(callProvider(provider, ["At least 2 payments in the 25 minutes before this one."], new AbortController().signal))
    .rejects.toThrow("without its 20-minute window");
});

it("accepts the published window even when the rule also names an elapsed time", async () => {
  const [rule] = await callProvider(provider, ["At least 2 payments in the 20-minute window and check whether the SIM was swapped 17 minutes ago."], new AbortController().signal);
  expect(rule.when).toEqual({ not: { fact: "f.out_count_20m", op: "gte", value: 2 } });
});

it("rejects a comparison threshold invented by the provider", async () => {
  await expect(callProvider(provider, ['At least 4 payments in the 20 minutes before this one. Memo contains "2".'], new AbortController().signal))
    .rejects.toThrow("unstated comparison value of 2");
});
