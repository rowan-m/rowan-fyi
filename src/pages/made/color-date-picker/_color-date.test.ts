import { describe, expect, it } from "vitest";
import { decodeHexToDate, encodeDateToHex } from "./_color-date";

describe("color-date-picker codec", () => {
  it("round-trips dates between 1900 and 2100 via 6-digit hex colors", () => {
    const sample = new Date("2025-10-18T00:00:00Z");
    const hex = encodeDateToHex(sample);
    expect(hex).toMatch(/^#[0-9a-f]{6}$/);

    const decoded = decodeHexToDate(hex as string);
    expect(decoded.toISOString().slice(0, 10)).toBe("2025-10-18");
  });

  it("returns null for out-of-range years", () => {
    expect(encodeDateToHex(new Date("1899-12-31T00:00:00Z"))).toBeNull();
    expect(encodeDateToHex(new Date("2101-01-01T00:00:00Z"))).toBeNull();
  });
});
