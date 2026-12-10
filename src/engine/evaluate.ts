import type { ActiveRuleset, CompiledRule, Condition, JsonValue } from "../rules/ast.ts";
import type { Decision } from "../rules/catalog.ts";
import { MISSING, getPath, type FactValue } from "./features.ts";
import type { Ev } from "../http/validate.ts";

export type Resolver = (fact: string) => FactValue;

const sameScalar = (a: FactValue, b: JsonValue): boolean =>
  a !== MISSING && b !== null && typeof b !== "object" && typeof a === typeof b && a === b;

const norm = (s: string) => s.normalize("NFC").toLowerCase();

export function evalLeaf(v: FactValue, op: string, value: JsonValue): boolean {
  if (op === "is_missing") return v === MISSING;
  if (v === MISSING) return false;
  switch (op) {
    case "eq": return sameScalar(v, value);
    case "neq": return value !== null && typeof value !== "object" && typeof v === typeof value && v !== value;
    case "gt": return typeof v === "number" && typeof value === "number" && v > value;
    case "gte": return typeof v === "number" && typeof value === "number" && v >= value;
    case "lt": return typeof v === "number" && typeof value === "number" && v < value;
    case "lte": return typeof v === "number" && typeof value === "number" && v <= value;
    case "in": return Array.isArray(value) && value.some((x) => sameScalar(v, x));
    case "not_in": return Array.isArray(value) && !value.some((x) => sameScalar(v, x));
    case "contains_any": {
      if (typeof v !== "string" || !Array.isArray(value)) return false;
      const hay = norm(v);
      return value.some((x) => typeof x === "string" && hay.includes(norm(x)));
    }
  }
  return false;
}

export function evalCondition(c: Condition, resolve: Resolver): boolean {
  if ("fact" in c) return evalLeaf(resolve(c.fact), c.op, c.value);
  if ("not" in c) return !evalCondition(c.not, resolve);
  if ("all" in c) return c.all.every((k) => evalCondition(k, resolve));
  return c.any.some((k) => evalCondition(k, resolve));
}

const SEVERITY: Record<Decision, number> = { APPROVE: 0, HOLD: 1, DECLINE: 2 };

export interface RuleOutcome {
  decision: Decision;
  reasons: string[];
  matched: CompiledRule[];
  freeze: boolean;
}

/**
 * Multi-match policy (decided 10 Dec 19:10, see TASKS.md): strongest decision wins;
 * reasons = distinct reasons of all matched rules in evaluation order, NONE only if nothing else.
 */
export function aggregate(matched: CompiledRule[], def: ActiveRuleset["default"]): RuleOutcome {
  if (!matched.length) return { decision: def.decision, reasons: [def.reason], matched, freeze: false };
  let decision: Decision = "APPROVE";
  for (const r of matched) if (SEVERITY[r.decision] > SEVERITY[decision]) decision = r.decision;
  const reasons: string[] = [];
  for (const r of matched) if (r.reason !== "NONE" && !reasons.includes(r.reason)) reasons.push(r.reason);
  if (!reasons.length) reasons.push("NONE");
  const freeze = decision === "DECLINE" && matched.some((r) => r.decision === "DECLINE" && r.freeze);
  return { decision, reasons, matched, freeze };
}

export function runRules(rs: ActiveRuleset, resolve: Resolver): RuleOutcome {
  const matched: CompiledRule[] = [];
  for (const r of rs.rules) {
    if (evalCondition(r.when, resolve)) {
      matched.push(r);
      if (r.stop) break;
    }
  }
  return aggregate(matched, rs.default);
}

/** Build a resolver: event.* read from the event, everything else from precomputed facts. */
export function makeResolver(ev: Ev, facts: Map<string, FactValue>): Resolver {
  return (fact) => {
    if (fact.startsWith("event.")) return getPath(ev, fact.slice(6).split("."));
    return facts.get(fact) ?? MISSING;
  };
}
