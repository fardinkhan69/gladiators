import { z } from "zod";
import { DECISIONS, OPERATORS, RULE_REASONS, type Decision, type Operator, type RuleReason } from "./catalog.ts";

export type JsonValue = string | number | bigint | boolean | null | JsonValue[] | { [k: string]: JsonValue };

export type Condition =
  | { fact: string; op: Operator; value: JsonValue }
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition };

export interface CompiledRule {
  id: string;
  priority: number;
  when: Condition;
  decision: Decision;
  reason: RuleReason;
  freeze: boolean;
  stop: boolean;
}

export interface ActiveRuleset {
  version: string;
  default: { decision: Decision; reason: RuleReason };
  /** enabled rules only, sorted by priority then id code point */
  rules: CompiledRule[];
  /** ordered unique non-event facts read by enabled rules */
  deps: string[];
}

const jsonValue: z.ZodType<JsonValue> = z.lazy(() =>
  z.union([z.string(), z.number(), z.bigint(), z.boolean(), z.null(), z.array(jsonValue), z.record(z.string(), jsonValue)]));

const conditionSchema: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.object({ fact: z.string().min(1), op: z.enum(OPERATORS), value: jsonValue.optional() })
      .transform((l) => ({ fact: l.fact, op: l.op, value: l.value === undefined ? null : l.value })),
    z.object({ all: z.array(conditionSchema) }).strict(),
    z.object({ any: z.array(conditionSchema) }).strict(),
    z.object({ not: conditionSchema }).strict(),
  ])) as z.ZodType<Condition>;

export const modelRuleSchema = z.object({
  i: z.number().int(),
  when: conditionSchema,
  decision: z.enum(DECISIONS),
  reason: z.enum(RULE_REASONS),
  freeze: z.boolean().optional().default(false),
  stop: z.boolean(),
});
export const modelOutputSchema = z.object({ rules: z.array(modelRuleSchema) });
export type ModelRule = z.infer<typeof modelRuleSchema>;

/** Collapse single-child all/any (semantically identical). Empty groups are kept. */
export function simplify(c: Condition): Condition {
  if ("fact" in c) return c;
  if ("not" in c) return { not: simplify(c.not) };
  const kids = ("all" in c ? c.all : c.any).map(simplify);
  if (kids.length === 1) return kids[0]!;
  return "all" in c ? { all: kids } : { any: kids };
}

export function depth(c: Condition): number {
  if ("fact" in c) return 1;
  if ("not" in c) return 1 + depth(c.not);
  const kids = "all" in c ? c.all : c.any;
  return 1 + (kids.length ? Math.max(...kids.map(depth)) : 0);
}

/** Collect non-event fact names in first-seen order. */
export function collectFacts(c: Condition, out: string[]): void {
  if ("fact" in c) {
    if (!c.fact.startsWith("event.") && !out.includes(c.fact)) out.push(c.fact);
  } else if ("not" in c) collectFacts(c.not, out);
  else for (const k of "all" in c ? c.all : c.any) collectFacts(k, out);
}

/** Code point order comparison (not UTF-16 code units, not locale). */
export function compareCodePoints(a: string, b: string): number {
  const A = Array.from(a), B = Array.from(b);
  const n = Math.min(A.length, B.length);
  for (let i = 0; i < n; i++) {
    const x = A[i]!.codePointAt(0)!, y = B[i]!.codePointAt(0)!;
    if (x !== y) return x - y;
  }
  return A.length - B.length;
}

export function sortRules(rules: CompiledRule[]): CompiledRule[] {
  return [...rules].sort((a, b) => a.priority - b.priority || compareCodePoints(a.id, b.id));
}
