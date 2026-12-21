import { describe, expect, it } from "vitest";
import { buildHistoryUrl, parseHistoryState } from "./_history-url";

describe("history-has-a URL helpers", () => {
  it("builds URLs anchored to the current pathname instead of site root /", () => {
    expect(buildHistoryUrl("/made/history-has-a/", "query", "pushState", 3)).toBe(
      "/made/history-has-a/?action=pushState&counter=3",
    );
    expect(buildHistoryUrl("/made/history-has-a/", "hash", "replaceHash", 7)).toBe(
      "/made/history-has-a/#action=replaceHash&counter=7",
    );
  });

  it("parses valid query/hash state and safely defaults invalid counters to 0", () => {
    expect(parseHistoryState("?action=assign&counter=4", "")).toEqual({ action: "assign", counter: 4 });
    expect(parseHistoryState("", "#action=pushStateHash&counter=12")).toEqual({
      action: "pushStateHash",
      counter: 12,
    });
    expect(parseHistoryState("?action=unknown&counter=abc", "")).toEqual({ action: "[none]", counter: 0 });
    expect(parseHistoryState("?action=assign&counter=-5", "")).toEqual({ action: "assign", counter: 0 });
  });
});
