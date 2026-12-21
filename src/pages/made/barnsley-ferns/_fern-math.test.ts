import { describe, expect, it } from "vitest";
import {
  createDefaultFernRules,
  getRuleParam,
  isFernParam,
  selectFernRule,
  setRuleParam,
  stepFern,
} from "./_fern-math";

describe("barnsley-ferns math", () => {
  it("falls back to the last rule when all probabilities are lowered below r", () => {
    const rules = createDefaultFernRules();
    rules[3].p = 0.5;
    // r = 0.99 exceeds every rule.p, must not return undefined
    const chosen = selectFernRule(rules, 0.99);
    expect(chosen).toBe(rules[3]);
  });

  it("validates parameter allowlist and updates values safely", () => {
    expect(isFernParam("a")).toBe(true);
    expect(isFernParam("p")).toBe(true);
    expect(isFernParam("__proto__")).toBe(false);
    expect(isFernParam("z")).toBe(false);

    const rules = createDefaultFernRules();
    setRuleParam(rules[1], "a", 0.9);
    expect(getRuleParam(rules[1], "a")).toBeCloseTo(0.9);
    setRuleParam(rules[1], "a", Number.NaN);
    expect(getRuleParam(rules[1], "a")).toBeCloseTo(0.9);
  });

  it("computes affine fern step accurately", () => {
    const rules = createDefaultFernRules();
    const next = stepFern(1, 2, rules[1]);
    expect(next.x).toBeCloseTo(0.85 * 1 + 0.04 * 2);
    expect(next.y).toBeCloseTo(-0.04 * 1 + 0.85 * 2 + 1.6);
  });
});
