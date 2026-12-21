import { describe, expect, test } from "vitest";
import {
  STANDARD_SITE_DID,
  STANDARD_SITE_PUBLICATION_RKEY,
  STANDARD_SITE_PUBLICATION_URI,
  computeDeterministicTid,
  getStandardSiteDocumentUri,
  isValidTid,
  resolveStandardSiteDocRkey,
} from "./standard-site";

describe("standard-site utilities", () => {
  test("validates ATProto TID syntax", () => {
    expect(isValidTid("3movvj4v5nz2e")).toBe(true);
    expect(isValidTid(STANDARD_SITE_PUBLICATION_RKEY)).toBe(true);
    expect(isValidTid("2222222222222")).toBe(true);
    expect(isValidTid("jzzzzzzzzzzzz")).toBe(true);

    // Invalid: bit 63 set (first char >= 'k'), wrong length, uppercase, invalid base32 chars
    expect(isValidTid("k222222222222")).toBe(false);
    expect(isValidTid("3movvj4v5nz2")).toBe(false);
    expect(isValidTid("3movvj4v5nz2ea")).toBe(false);
    expect(isValidTid("3MOVVJ4V5NZ2E")).toBe(false);
    expect(isValidTid("0movvj4v5nz2e")).toBe(false);
    expect(isValidTid("1movvj4v5nz2e")).toBe(false);
  });

  test("computeDeterministicTid produces valid, deterministic, chronologically sorted TIDs", () => {
    const older = computeDeterministicTid("spin-me-right-round", new Date("2019-07-08T00:00:00.000Z"));
    const newer = computeDeterministicTid("building-atoll", new Date("2026-12-21T00:00:00.000Z"));
    const repeat = computeDeterministicTid("building-atoll", new Date("2026-12-21T00:00:00.000Z"));

    expect(isValidTid(older)).toBe(true);
    expect(isValidTid(newer)).toBe(true);
    expect(newer).toBe(repeat);
    expect(older < newer).toBe(true);
  });

  test("computeDeterministicTid distinguishes different slugs on the same pubDate", () => {
    const sameDate = new Date("2026-12-21T00:00:00.000Z");
    const first = computeDeterministicTid("post-alpha", sameDate);
    const second = computeDeterministicTid("post-beta", sameDate);

    expect(isValidTid(first)).toBe(true);
    expect(isValidTid(second)).toBe(true);
    expect(first).not.toBe(second);
  });

  test("computeDeterministicTid rejects invalid dates", () => {
    expect(() => computeDeterministicTid("bad", new Date("invalid"))).toThrow(RangeError);
    expect(() => computeDeterministicTid("pre-epoch", new Date("1969-12-31T00:00:00.000Z"))).toThrow(RangeError);
  });

  test("resolveStandardSiteDocRkey preserves valid explicit overrides and rejects invalid ones", () => {
    const pubDate = new Date("2025-04-01T00:00:00.000Z");
    expect(resolveStandardSiteDocRkey("modern-noise", pubDate, "3movvj4v5nz2e")).toBe("3movvj4v5nz2e");
    expect(() => resolveStandardSiteDocRkey("modern-noise", pubDate, "not-a-tid")).toThrow(/Invalid standardSiteDoc/);
  });

  test("builds publication and document AT-URIs", () => {
    expect(STANDARD_SITE_PUBLICATION_URI).toBe(
      `at://${STANDARD_SITE_DID}/site.standard.publication/${STANDARD_SITE_PUBLICATION_RKEY}`,
    );
    expect(getStandardSiteDocumentUri("modern-noise", new Date("2025-04-01T00:00:00.000Z"), "3movvj4v5nz2e")).toBe(
      `at://${STANDARD_SITE_DID}/site.standard.document/3movvj4v5nz2e`,
    );
    const derived = getStandardSiteDocumentUri("building-atoll", new Date("2026-12-21T00:00:00.000Z"));
    expect(derived).toMatch(
      /^at:\/\/did:plc:7dtviror2bcs32dnngqsf7ay\/site\.standard\.document\/[2-7a-j][2-7a-z]{12}$/,
    );
  });
});
