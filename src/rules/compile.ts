import { parseExact } from "../http/integers.ts";
import { generateText, type LanguageModel } from "ai";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createGroq } from "@ai-sdk/groq";
import { BUILTINS, EVENT_FIELDS, FEATURES, FEATURE_BY_NAME, describeFeature, isKnownFact } from "./catalog.ts";
import { collectFacts, depth, modelOutputSchema, simplify, sortRules, type ActiveRuleset, type CompiledRule, type Condition, type ModelRule } from "./ast.ts";

export const PROMPT_REVISION = "p3";

// ---------------------------------------------------------------- prompt

function vocabulary(): string {
  const ev = Object.entries(EVENT_FIELDS).map(([k, v]) => `- ${k}: ${v}`).join("\n");
  const bi = Object.entries(BUILTINS).map(([k, v]) => `- ${k}: ${v}`).join("\n");
  const fe = FEATURES.map((s) => `- ${s.name}: ${describeFeature(s)}`).join("\n");
  return `EVENT FIELDS (current event):\n${ev}\n\nBUILT-IN FACTS:\n${bi}\n\nFEATURES (history of tonight; "earlier" = before this event):\n${fe}`;
}

export const SYSTEM_PROMPT = `You translate a bank risk desk's spoken English fraud rules into an exact JSON rule language. Translate literally: every part of the condition that is said, and nothing else.

CONDITION LANGUAGE
condition := {"fact": KEYWORD, "op": OP, "value": VALUE} | {"all": [condition,...]} | {"any": [condition,...]} | {"not": condition}
OP: eq, neq, gt, gte, lt, lte, in, not_in, contains_any, is_missing
- "X or more" / "at least X" -> gte. "X or less" / "no more than X" -> lte. "more than X" -> gt. "less than X" -> lt.
- "is not equal to" / "is something other than" -> neq. "it is not the case that ..." -> {"not": ...} over exactly the group it covers.
- "is missing or null" -> is_missing with "value": null.
- "is one of" -> in, "is none of" -> not_in (also for a list of one element); value is a JSON array with every element in order.
- "contains any of these, ignoring case" -> contains_any with a JSON array of strings.
- "both ... and ...", "all of these", "N things come together", a list joined with "and" -> all. "either ... or ...", "any one of these" -> any.
- An empty list/group said explicitly stays empty: "one of an empty list" -> {"op":"in","value":[]}; "all of an empty list of conditions" -> {"all": []}; "any of an empty list" -> {"any": []}.

VALUES
- Numbers exactly as written, as JSON integers (50000, -5). "Taka"/"minutes" are units, drop them.
- Quoted open text stays an exact JSON string: keep case, spaces, Bangla. Never change it.
- Enum values said in words map to their exact code: "elderly" -> "ELDERLY", "aged 60 or more" -> "60+", "sent by RTGS" -> "RTGS", "online" -> "ONLINE", "salaried" -> "SALARIED".
- Booleans true/false, null is null. If the text names a different type ("the number 1", "the string \\"7000\\""), use exactly that JSON type ("value": 1 or "value": "7000") even if it can never match.
- "a transfer to a payee they have never paid before" -> {"fact":"counterparty.is_new","op":"eq","value":true}. Do NOT add an extra event.type check for it.
- Only add an event.type condition when the text explicitly restricts the kind of event (e.g. "it is a card payment" -> {"fact":"event.type","op":"eq","value":"CARD_TXN"}).
- A count with a filter is one feature. Apply the stated count threshold to that filtered feature, never split it into an unfiltered count and a separate existence test.

KEYWORDS
Pick the ONE keyword whose meaning matches exactly: same event kinds, same key (account / customer / card / device / payee), same filter, same window in minutes, and whether the current event counts ("before this one" = current does not count; "including this one" = current counts). If the text names something no keyword defines (a risk score, a window that is not listed, an unknown field), use the fact "unknown.<short_snake_case_name>" for that leaf and keep its op and value. Never invent a f.* name that is not listed. Irregular names: failed logins in the 25 minutes before -> f.failed_25m (there is NO f.failed_logins_25m); outgoing payments count in the 60 minutes before -> f.out_cnt_60m (there is NO f.out_count_60m).

${vocabulary()}

OUTCOME (always said once)
- decision: "approve" -> APPROVE, "hold" -> HOLD, "decline" -> DECLINE.
- reason: "account takeover" -> ACCOUNT_TAKEOVER, "mule activity" -> MULE_ACTIVITY, "social engineering scam" -> SOCIAL_ENGINEERING_SCAM, "card testing" -> CARD_TESTING, "dormant reactivation" -> DORMANT_REACTIVATION, "no fraud reason" -> NONE.
- freeze: true only if it says "freeze the account", else false.
- stop: true for "don't check any further rules", false for "keep checking the rest".

EXAMPLE
Rule 0: "Decline it as an account takeover and freeze the account when three things come together: the customer's latest SIM swap was 60 minutes ago or less, it's a transfer to a payee this customer has never paid before, and either the amount is at least 50000 Taka or this account already made at least 1 outgoing payment (a transfer, MFS cash-out, card payment or bill payment) in the 10 minutes before this one. Once that matches, don't check any further rules."
Rule 1: "If the customer has failed to log in 2 or more times in the 45 minutes before this event, and their SIM was swapped 60 minutes ago or less, hold it for the analysts as an account takeover, and keep checking the rest."
Output:
{"rules":[
{"i":0,"when":{"all":[{"fact":"f.mins_since_sim_swap","op":"lte","value":60},{"fact":"counterparty.is_new","op":"eq","value":true},{"any":[{"fact":"event.amount","op":"gte","value":50000},{"fact":"f.out_count_10m","op":"gte","value":1}]}]},"decision":"DECLINE","reason":"ACCOUNT_TAKEOVER","freeze":true,"stop":true},
{"i":1,"when":{"all":[{"fact":"f.failed_logins_45m","op":"gte","value":2},{"fact":"f.mins_since_sim_swap","op":"lte","value":60}]},"decision":"HOLD","reason":"ACCOUNT_TAKEOVER","freeze":false,"stop":false}
]}

OUTPUT
Return ONLY a JSON object {"rules":[...]} with exactly one entry per input rule, using its index as "i". No prose, no code fences.`;

export function userPrompt(texts: string[]): string {
  return texts.map((t, i) => `Rule ${i}: ${JSON.stringify(t)}`).join("\n");
}

// Quoted memos and names are data, even when they contain a number or duration.
function unquoted(text: string): string { return text.replace(/"(?:\\.|[^"\\])*"/g, ""); }

function minuteValues(text: string): Set<number> {
  const prose = unquoted(text);
  return new Set(Array.from(prose.matchAll(/\b(\d+)(?:\s+|-)minutes?\b/gi), m => Number(m[1])));
}

function checkQuantities(c: Condition, minutes: Set<number>, numbers: Set<string>): Condition {
  if ("fact" in c) {
    // The rule language spells every numeric comparison value in digits.
    const values = Array.isArray(c.value) ? c.value : [c.value];
    for (const v of values) {
      if ((typeof v === "number" || typeof v === "bigint") && !numbers.has(String(v))) {
        throw new Error(`Model introduced an unstated comparison value of ${v}`);
      }
    }
    const window = FEATURE_BY_NAME.get(c.fact)?.window;
    if (window == null || !minutes.size || minutes.has(window)) return c;
    const [stated] = minutes;
    if (minutes.size === 1 && !FEATURES.some(f => f.window === stated)) {
      // No published windowed feature could express this duration. Preserve the
      // comparison and group structure so is_missing and not still work correctly.
      return { ...c, fact: "unknown." + c.fact.slice(2).replace(/_\d+m(?=_|$)/, `_${stated}m`) };
    }
    throw new Error(`Model selected ${c.fact} without its ${window}-minute window in the rule`);
  }
  if ("not" in c) return { not: checkQuantities(c.not, minutes, numbers) };
  if ("all" in c) return { all: c.all.map(k => checkQuantities(k, minutes, numbers)) };
  return { any: c.any.map(k => checkQuantities(k, minutes, numbers)) };
}

// ---------------------------------------------------------------- providers

/** hedgeMs: start only after this delay, or immediately once every non-hedged provider has failed. */
export interface Provider {
  name: string;
  /** Vercel AI SDK model (google:/groq: specs). */
  model?: LanguageModel;
  /** Direct call returning raw text (openai: specs, OpenAI-standard /chat/completions). */
  call?: (system: string, prompt: string, signal: AbortSignal) => Promise<string>;
  options?: Record<string, unknown>;
  hedgeMs?: number;
}

// ---------------------------------------------------------------- OpenAI-standard chat completions

/**
 * Any OpenAI-compatible endpoint (OpenAI, OpenRouter, Groq, Together, a local vLLM ...).
 * LLM_BASE_URL wins; otherwise an OpenRouter key (sk-or-...) selects OpenRouter, anything else OpenAI.
 */
export function openAiBaseUrl(apiKey: string): string {
  const explicit = process.env.LLM_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  return apiKey.startsWith("sk-or-") ? "https://openrouter.ai/api/v1" : "https://api.openai.com/v1";
}

export function openAiChat(model: string, apiKey: string, baseUrl = openAiBaseUrl(apiKey)) {
  return async (system: string, prompt: string, signal: AbortSignal): Promise<string> => {
    const body: Record<string, unknown> = {
      model,
      temperature: 0,
      messages: [{ role: "system", content: system }, { role: "user", content: prompt }],
    };
    if (process.env.LLM_JSON_MODE === "1") body.response_format = { type: "json_object" };
    const res = await fetch(`${baseUrl}/chat/completions`, {
      method: "POST",
      signal,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
        "X-Title": process.env.LLM_APP_NAME ?? "Night Watch",
        ...(process.env.LLM_APP_URL ? { "HTTP-Referer": process.env.LLM_APP_URL } : {}),
      },
      body: JSON.stringify(body),
    });
    const raw = await res.text();
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${raw.slice(0, 200)}`);
    const json = JSON.parse(raw) as { choices?: { message?: { content?: string | null } }[]; error?: { message?: string } };
    if (json.error) throw new Error(json.error.message ?? "provider error");
    const text = json.choices?.[0]?.message?.content;
    if (!text) throw new Error("empty completion");
    return text;
  };
}

/**
 * Measured 10 Dec 19:30: both Gemini flash-lite models 10/10 on the unseen corpus (~2 s per chunk);
 * Groq gpt-oss-120b 7/10 at low reasoning and 8k TPM free tier, so it is a delayed hedge ("@ms").
 */
export const DEFAULT_POOL = "google:gemini-3.5-flash-lite,google:gemini-flash-lite-latest@2500,groq:openai/gpt-oss-120b@4000";

export function providerFromSpec(spec: string): Provider | null {
  const [main, hedge] = spec.trim().split("@");
  if (!main) return null;
  const [kind, ...rest] = main!.split(":");
  const id = rest.join(":");
  const hedgeMs = hedge ? Number(hedge) : undefined;
  // openai:<model> uses LLM_API_KEY; openai2:<model> uses LLM_API_KEY_2 (and LLM_BASE_URL_2 if set), etc.
  const oa = /^openai(\d*)$/.exec(kind ?? "");
  if (oa) {
    const suffix = oa[1] && oa[1] !== "1" ? `_${oa[1]}` : "";
    const key = process.env[`LLM_API_KEY${suffix}`];
    if (!key) return null;
    const base = process.env[`LLM_BASE_URL${suffix}`]?.trim().replace(/\/+$/, "") || openAiBaseUrl(key);
    return { name: spec, call: openAiChat(id, key, base), hedgeMs };
  }
  if (kind === "google" && process.env.GOOGLE_GENERATIVE_AI_API_KEY) {
    const google = createGoogleGenerativeAI({ apiKey: process.env.GOOGLE_GENERATIVE_AI_API_KEY });
    return { name: spec, model: google(id), hedgeMs, options: { google: { responseMimeType: "application/json" } } };
  }
  if (kind === "groq" && process.env.GROQ_API_KEY) {
    const groq = createGroq({ apiKey: process.env.GROQ_API_KEY });
    return { name: spec, model: groq(id), hedgeMs, options: { groq: { reasoningEffort: process.env.GROQ_REASONING ?? "medium" } } };
  }
  return null;
}

/** Pool spec: LLM_POOL, else LLM_MODEL over the OpenAI-standard endpoint, else the Gemini/Groq default. */
export function poolSpec(): string {
  if (process.env.LLM_POOL) return process.env.LLM_POOL;
  if (process.env.LLM_API_KEY && process.env.LLM_MODEL) return `openai:${process.env.LLM_MODEL}`;
  return DEFAULT_POOL;
}

export function defaultProviders(): Provider[] {
  return poolSpec().split(",").map(providerFromSpec).filter((p): p is Provider => p !== null);
}

export function extractJson(text: string): unknown {
  const s = text.indexOf("{"), e = text.lastIndexOf("}");
  if (s < 0 || e <= s) throw new Error("no JSON object in model output");
  return parseExact(text.slice(s, e + 1));
}

/** Parse + validate one model reply for `n` rules. Throws on any defect. */
export function parseModelReply(text: string, n: number): ModelRule[] {
  const parsed = modelOutputSchema.parse(extractJson(text));
  const byIndex = new Map<number, ModelRule>();
  for (const r of parsed.rules) {
    if (r.i < 0 || r.i >= n || byIndex.has(r.i)) throw new Error(`bad rule index ${r.i}`);
    if (depth(r.when) > 6) throw new Error("condition too deep");
    byIndex.set(r.i, { ...r, when: simplify(r.when), freeze: r.decision === "DECLINE" ? r.freeze : false });
  }
  if (byIndex.size !== n) throw new Error(`expected ${n} rules, got ${byIndex.size}`);
  return Array.from({ length: n }, (_, i) => byIndex.get(i)!);
}

/** True if a condition reads a name that is neither a published keyword nor an explicit unknown.* leaf. */
export function hasInventedFacts(c: Condition): boolean {
  if ("fact" in c) return !c.fact.startsWith("unknown.") && !isKnownFact(c.fact);
  if ("not" in c) return hasInventedFacts(c.not);
  return ("all" in c ? c.all : c.any).some(hasInventedFacts);
}

export async function callProvider(p: Provider, texts: string[], signal: AbortSignal): Promise<ModelRule[]> {
  const prompt = userPrompt(texts);
  if (!p.call && !p.model) throw new Error(`${p.name}: no model`);
  const text = p.call ? await p.call(SYSTEM_PROMPT, prompt, signal) : (await generateText({
    model: p.model!,
    system: SYSTEM_PROMPT,
    prompt,
    temperature: 0,
    maxRetries: 0,
    abortSignal: signal,
    providerOptions: p.options as never,
  })).text;
  return parseModelReply(text, texts.length).map(rule => {
    const source = texts[rule.i]!;
    const numbers = new Set(Array.from(unquoted(source).matchAll(/-?\d+/g), m => BigInt(m[0]).toString()));
    return { ...rule, when: checkQuantities(rule.when, minuteValues(source), numbers) };
  });
}

/** Race all providers; first fully valid reply wins. Rejects if all fail or the deadline passes. */
export async function raceProviders(providers: Provider[], texts: string[], deadlineMs: number): Promise<{ rules: ModelRule[]; provider: string }> {
  if (!providers.length) throw new Error("no LLM provider configured");
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), Math.max(0, deadlineMs));
  // First clean reply wins; a reply using invented keywords is only a fallback.
  let fallback: { rules: ModelRule[]; provider: string } | null = null;
  try {
    return await new Promise((resolve, reject) => {
      let left = providers.length;
      let primariesLeft = providers.filter((p) => p.hedgeMs === undefined).length;
      const errors: string[] = [];
      const hedges: (() => void)[] = [];
      const settle = () => { if (--left === 0) fallback ? resolve(fallback) : reject(new Error(`all providers failed: ${errors.join(" | ")}`)); };
      const launch = (p: Provider) => {
        callProvider(p, texts, ctl.signal).then((rules) => {
          const res = { rules, provider: p.name };
          if (rules.some((r) => hasInventedFacts(r.when))) { fallback ??= res; settle(); }
          else resolve(res);
        }, (e: Error) => {
          errors.push(`${p.name}: ${e.message.slice(0, 120)}`);
          if (p.hedgeMs === undefined && --primariesLeft === 0) hedges.forEach((h) => h());
          settle();
        });
      };
      for (const p of providers) {
        if (p.hedgeMs === undefined) { launch(p); continue; }
        let started = false;
        const go = () => { if (!started && !ctl.signal.aborted) { started = true; clearTimeout(t); launch(p); } };
        const t = setTimeout(go, p.hedgeMs);
        hedges.push(go);
        ctl.signal.addEventListener("abort", () => { clearTimeout(t); if (!started) { started = true; errors.push(`${p.name}: not started`); settle(); } });
      }
      if (primariesLeft === 0) hedges.forEach((h) => h());
    });
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
}

// ---------------------------------------------------------------- ruleset compilation

export interface WireRule { id: string; priority: number; enabled: boolean; text: string }
export interface WireRuleset { version: string; default: { decision: string; reason: string }; rules: WireRule[] }

export type Translate = (texts: string[], deadlineMs: number) => Promise<ModelRule[]>;

type Body = Omit<ModelRule, "i">;
const CHUNK = Number(process.env.COMPILE_CHUNK ?? 3);
const cache = new Map<string, Body>();
const inflight = new Map<string, Promise<void>>();

export function makeTranslator(providers = defaultProviders()): Translate {
  return async (texts, deadlineMs) => {
    const t0 = Date.now();
    try {
      const r = await raceProviders(providers, texts, deadlineMs);
      console.log(`[compile] ${texts.length} rule(s) by ${r.provider} in ${Date.now() - t0}ms`);
      return r.rules;
    } catch (e) {
      const left = deadlineMs - (Date.now() - t0);
      if (left < 2500) throw e;
      console.warn(`[compile] retrying after: ${(e as Error).message.slice(0, 200)}`);
      await new Promise((r) => setTimeout(r, 300));
      return (await raceProviders(providers, texts, left - 300)).rules;
    }
  };
}

/**
 * Compile a full wire ruleset. Throws (=> 422) if any enabled text cannot be translated in time.
 * Successful translations are cached by exact text.
 */
export async function compileRuleset(rs: WireRuleset, translate: Translate, deadlineAt: number): Promise<ActiveRuleset> {
  const enabled = rs.rules.filter((r) => r.enabled);
  const key = (t: string) => `${PROMPT_REVISION}\u0000${t}`;
  const missing = [...new Set(enabled.map((r) => r.text).filter((t) => !cache.has(key(t))))];

  if (missing.length) {
    // Single-flight per text; new texts go out in parallel chunks to keep latency near one call.
    const fresh = missing.filter((t) => !inflight.has(key(t)));
    for (let i = 0; i < fresh.length; i += CHUNK) {
      const chunk = fresh.slice(i, i + CHUNK);
      const job = translate(chunk, deadlineAt - Date.now()).then((out) => {
        chunk.forEach((t, j) => { const { i: _i, ...body } = out[j]!; cache.set(key(t), body); });
      });
      for (const t of chunk) {
        const k = key(t);
        inflight.set(k, job);
        job.finally(() => inflight.delete(k)).catch(() => {});
      }
    }
    await Promise.all(missing.map((t) => inflight.get(key(t)) ?? Promise.resolve()));
  }

  const rules: CompiledRule[] = sortRules(enabled.map((r) => {
    const b = cache.get(key(r.text));
    if (!b) throw new Error("translation missing after compile");
    return { id: r.id, priority: r.priority, when: b.when, decision: b.decision, reason: b.reason, freeze: b.freeze, stop: b.stop };
  }));
  const deps: string[] = [];
  for (const r of rules) collectFacts(r.when, deps);
  return {
    version: rs.version,
    default: rs.default as ActiveRuleset["default"],
    rules,
    deps,
  };
}

export function emptyRuleset(rs: WireRuleset): ActiveRuleset {
  return { version: rs.version, default: rs.default as ActiveRuleset["default"], rules: [], deps: [] };
}

export function clearCompileCache(): void { cache.clear(); }
