export type FernParam = "a" | "b" | "c" | "d" | "e" | "f" | "p";

export interface FernRule {
  p: number;
  a: number;
  b: number;
  c: number;
  d: number;
  e: number;
  f: number;
}

export const FERN_PARAMS: readonly FernParam[] = ["a", "b", "c", "d", "e", "f", "p"];

export function isFernParam(value: string): value is FernParam {
  return (FERN_PARAMS as readonly string[]).includes(value);
}

export function createDefaultFernRules(): FernRule[] {
  return [
    { p: 0.01, a: 0.0, b: 0.0, c: 0.0, d: 0.16, e: 0.0, f: 0.0 },
    { p: 0.86, a: 0.85, b: 0.04, c: -0.04, d: 0.85, e: 0.0, f: 1.6 },
    { p: 0.93, a: 0.2, b: -0.26, c: 0.23, d: 0.22, e: 0.0, f: 1.6 },
    { p: 1.0, a: -0.15, b: 0.28, c: 0.26, d: 0.24, e: 0.0, f: 0.44 },
  ];
}

export function selectFernRule(rules: readonly FernRule[], r: number): FernRule {
  return rules.find((rule) => r < rule.p) ?? rules.at(-1) ?? rules[0];
}

export function stepFern(x: number, y: number, rule: FernRule): { x: number; y: number } {
  return {
    x: rule.a * x + rule.b * y + rule.e,
    y: rule.c * x + rule.d * y + rule.f,
  };
}

export function getRuleParam(rule: FernRule, param: FernParam): number {
  switch (param) {
    case "a":
      return rule.a;
    case "b":
      return rule.b;
    case "c":
      return rule.c;
    case "d":
      return rule.d;
    case "e":
      return rule.e;
    case "f":
      return rule.f;
    case "p":
      return rule.p;
  }
}

export function setRuleParam(rule: FernRule, param: FernParam, value: number): void {
  if (!Number.isFinite(value)) return;
  switch (param) {
    case "a":
      rule.a = value;
      break;
    case "b":
      rule.b = value;
      break;
    case "c":
      rule.c = value;
      break;
    case "d":
      rule.d = value;
      break;
    case "e":
      rule.e = value;
      break;
    case "f":
      rule.f = value;
      break;
    case "p":
      rule.p = value;
      break;
  }
}
