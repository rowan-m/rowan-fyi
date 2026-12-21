import { describe, expect, test } from "vitest";
import { isValidHex, normalizeHex } from "./_illusion-math";

describe("Lightness Illusion Color Validation", () => {
  describe("isValidHex", () => {
    test("validates 3-digit and 6-digit hex colors", () => {
      expect(isValidHex("#fff")).toBe(true);
      expect(isValidHex("#000000")).toBe(true);
      expect(isValidHex("#da0b0b")).toBe(true);
      expect(isValidHex("#daa60b")).toBe(true);
      expect(isValidHex("#AbC")).toBe(true);
    });

    test("handles whitespace safely", () => {
      expect(isValidHex("  #da0b0b  ")).toBe(true);
    });

    test("rejects invalid hex strings", () => {
      expect(isValidHex("red")).toBe(false);
      expect(isValidHex("rgb(0,0,0)")).toBe(false);
      expect(isValidHex("#ffff")).toBe(false);
      expect(isValidHex("#gggggg")).toBe(false);
      expect(isValidHex("")).toBe(false);
    });
  });

  describe("normalizeHex", () => {
    test("expands 3-digit hex colors to lowercase 6-digit hex", () => {
      expect(normalizeHex("#fff")).toBe("#ffffff");
      expect(normalizeHex("#AbC")).toBe("#aabbcc");
      expect(normalizeHex("  #0f8  ")).toBe("#00ff88");
    });

    test("normalizes valid 6-digit hex colors", () => {
      expect(normalizeHex("  #DA0B0B  ")).toBe("#da0b0b");
      expect(normalizeHex("#daa60b")).toBe("#daa60b");
    });

    test("returns null for invalid hex colors", () => {
      expect(normalizeHex("red")).toBeNull();
      expect(normalizeHex("#1234")).toBeNull();
      expect(normalizeHex("")).toBeNull();
    });
  });
});
