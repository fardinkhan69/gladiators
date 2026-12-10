// Live translation corpus: hand-labelled unseen rules. Usage: node --env-file=.env scripts/compile-corpus.ts [providerSpec...]
import { isDeepStrictEqual } from "node:util";
import { callProvider, defaultProviders, providerFromSpec, type Provider } from "../src/rules/compile.ts";

const L = (fact: string, op: string, value: unknown) => ({ fact, op, value });
const CASES: { text: string; when: unknown; decision: string; reason: string; freeze: boolean; stop: boolean }[] = [
  { text: "Hold it for the analysts as mule activity when the number of different sending accounts that made transfers to the same payee account in the 15 minutes before this event, this one included, is 3 or more, and keep checking the rest.",
    when: L("f.senders_15m", "gte", 3), decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false, stop: false },
  { text: "If the customer is elderly and the memo contains any of these, ignoring case: \"gift card\", \"বিকাশ\", \"OTP\", decline it as a social engineering scam and don't check any further rules.",
    when: { all: [L("event.customer.segment", "eq", "ELDERLY"), L("event.memo", "contains_any", ["gift card", "বিকাশ", "OTP"])] }, decision: "DECLINE", reason: "SOCIAL_ENGINEERING_SCAM", freeze: false, stop: true },
  { text: "Approve it with no fraud reason and keep checking the rest when it is not the case that either the merchant's country is none of these: \"BD\" or the card was used online.",
    when: { not: { any: [L("event.merchant.country", "not_in", ["BD"]), L("event.entry_mode", "eq", "ONLINE")] } }, decision: "APPROVE", reason: "NONE", freeze: false, stop: false },
  { text: "Decline it as card testing and freeze the account if the same card made 4 or more card payments of 100 Taka or less in the 10 minutes before this one and the amount is more than 5000. Don't check any further rules.",
    when: { all: [L("f.small_card_10m", "gte", 4), L("event.amount", "gt", 5000)] }, decision: "DECLINE", reason: "CARD_TESTING", freeze: true, stop: true },
  { text: "Hold it as a dormant reactivation when the customer was last active 365 days ago or more before tonight, the latest password reset of this customer was done by \"CALL_CENTER\", and the customer's risk score is at least 80. Keep checking the rest.",
    when: { all: [L("event.customer.last_active_days", "gte", 365), L("f.last_reset_method", "eq", "CALL_CENTER"), L("unknown.risk_score", "gte", 80)] }, decision: "HOLD", reason: "DORMANT_REACTIVATION", freeze: false, stop: false },
  { text: "If whether the payee is new equals the number 1, decline it as an account takeover, and keep checking the rest.",
    when: L("counterparty.is_new", "eq", 1), decision: "DECLINE", reason: "ACCOUNT_TAKEOVER", freeze: false, stop: false },
  { text: "Hold it for the analysts as an account takeover when the memo is missing or null and the outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 30 minutes before this one add up to 20000 Taka or more, and keep checking the rest.",
    when: { all: [L("event.memo", "is_missing", null), L("f.out_sum_30m", "gte", 20000)] }, decision: "HOLD", reason: "ACCOUNT_TAKEOVER", freeze: false, stop: false },
  { text: "Decline it as mule activity when the number of outgoing payments (transfers, MFS cash-outs, card payments or bill payments) from the same account in the 17 minutes before this one is at least 2, and don't check any further rules.",
    when: L("unknown.out_count_17m", "gte", 2), decision: "DECLINE", reason: "MULE_ACTIVITY", freeze: false, stop: true },
  { text: "Hold it as mule activity when the customer failed to log in 3 or more times in the 25 minutes before this event and the hour on a Dhaka clock is less than 5, and keep checking the rest.",
    when: { all: [L("f.failed_25m", "gte", 3), L("txn.hour", "lt", 5)] }, decision: "HOLD", reason: "MULE_ACTIVITY", freeze: false, stop: false },
  { text: "When the customer is aged 60 or more and it was sent by RTGS and the account's balance just before this event is less than -5, approve it with no fraud reason, and keep checking the rest.",
    when: { all: [L("event.customer.age_band", "eq", "60+"), L("event.rail", "eq", "RTGS"), L("account.balance", "lt", -5)] }, decision: "APPROVE", reason: "NONE", freeze: false, stop: false },
];

// Full production path: chunked compile through the pool, within the real budget.
if (process.env.POOL_MODE) {
  const { compileRuleset, makeTranslator, clearCompileCache } = await import("../src/rules/compile.ts");
  for (let round = 0; round < Number(process.env.POOL_MODE); round++) {
    clearCompileCache();
    const rs = { version: "c", default: { decision: "APPROVE", reason: "NONE" }, rules: CASES.map((c, i) => ({ id: `R${String(i).padStart(2, "0")}`, priority: i, enabled: true, text: c.text + (round ? " ".repeat(round) : "") })) };
    const t0 = Date.now();
    try {
      const active = await compileRuleset(rs, makeTranslator(), t0 + Number(process.env.COMPILE_BUDGET_MS ?? 6500));
      const ok = active.rules.filter((r, i) => { const c = CASES[i]!; return isDeepStrictEqual(r.when, c.when) && r.decision === c.decision && r.reason === c.reason && r.freeze === c.freeze && r.stop === c.stop; }).length;
      if (ok !== CASES.length) process.exitCode = 1;
      console.log(`POOL round ${round}: ${ok}/${CASES.length} in ${Date.now() - t0}ms`);
      active.rules.forEach((r, i) => { const c = CASES[i]!; if (!(isDeepStrictEqual(r.when, c.when) && r.decision === c.decision && r.reason === c.reason && r.freeze === c.freeze && r.stop === c.stop)) console.log("   miss", i, JSON.stringify(r)); });
    } catch (e) {
      process.exitCode = 1;
      console.error(`POOL round ${round}: FAILED after ${Date.now() - t0}ms: ${(e as Error).message.slice(0, 300)}`);
    }
  }
  process.exit(process.exitCode ?? 0);
}

const providers: Provider[] = process.argv.slice(2).length
  ? process.argv.slice(2).map(providerFromSpec).filter((p): p is Provider => !!p) : defaultProviders();

if (!providers.length) throw new Error("No configured provider for corpus verification");
await Promise.all(providers.map(async (p) => {
  const t0 = Date.now();
  try {
    const out = await callProvider(p, CASES.map((c) => c.text), AbortSignal.timeout(25000));
    let ok = 0;
    out.forEach((r, i) => {
      const c = CASES[i]!;
      const good = isDeepStrictEqual(r.when, c.when) && r.decision === c.decision && r.reason === c.reason && r.freeze === c.freeze && r.stop === c.stop;
      if (good) ok++;
      else console.log(`  [${p.name}] case ${i} WRONG: ${JSON.stringify(r)}`);
    });
    if (ok !== CASES.length) process.exitCode = 1;
    console.log(`${p.name}: ${ok}/${CASES.length} in ${Date.now() - t0}ms`);
  } catch (e) {
    process.exitCode = 1;
    console.error(`${p.name}: ERROR ${(e as Error).message.slice(0, 160)} after ${Date.now() - t0}ms`);
  }
}));
