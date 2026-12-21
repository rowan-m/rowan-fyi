import { describe, expect, test } from "vitest";
import { createGrid, firstGrapheme, parseThemeFromParams, stepWorld } from "./_life";

describe("viral-content Game of Life helpers", () => {
  test("preserves multi-codepoint emoji graphemes", () => {
    expect(firstGrapheme("❤️💔")).toBe("❤️");
    expect(firstGrapheme("👨‍👩‍👧‍👦🎉")).toBe("👨‍👩‍👧‍👦");
    expect(firstGrapheme(null, "⚪")).toBe("⚪");
    expect(firstGrapheme("", "🔴")).toBe("🔴");
  });

  test("safely parses partial ?t= query parameters", () => {
    const params = new URLSearchParams("t=Custom");
    expect(parseThemeFromParams(params)).toEqual(["Custom", "🔴", "⭕", "⚪"]);

    const full = new URLSearchParams("t=Hearts&l=❤️&d=💔&c=🖤");
    expect(parseThemeFromParams(full)).toEqual(["Hearts", "❤️", "💔", "🖤"]);

    expect(parseThemeFromParams(new URLSearchParams())).toBeNull();
  });

  test("advances a blinker oscillator and records touched cells", () => {
    const world = createGrid(5, 5);
    const touched = createGrid(5, 5);
    world[1][2] = true;
    world[2][2] = true;
    world[3][2] = true;

    const next = stepWorld(world, touched);
    expect(next[2][1]).toBe(true);
    expect(next[2][2]).toBe(true);
    expect(next[2][3]).toBe(true);
    expect(next[1][2]).toBe(false);
    expect(touched[1][2]).toBe(true);
  });
});
