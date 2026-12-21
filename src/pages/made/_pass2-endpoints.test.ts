import { describe, it, expect, vi } from "vitest";
import type { APIContext } from "astro";
import { GET as getHeavyAdsScript } from "./heavy-ads/adsrules/ad-m.js";
import {
  ALLOWED_AD_PATHS,
  DEFAULT_AD_PATH,
  computeCpuBurnHash,
  resolveAdIframeSrc,
  resolveProxySiteUrl,
  sendInterventionReports,
} from "./heavy-ads/_helpers";
import { GET as getFractiousManifest } from "./fractious/manifest.json";
import { GET as getNotWheelyManifest } from "./not-wheely/manifest.json";
import { GET as getPegSoloManifest } from "./peg-solo/manifest.json";
import { GET as getPersistenceManifest } from "./persistence/manifest.json";

const dummyContext = {} as APIContext;
const CONTENT_TYPE = "Content-Type";
const MANIFEST_MIME = "application/manifest+json";

describe("Pass 2 static endpoints", () => {
  describe("heavy-ads (ad-m.js and helpers)", () => {
    it("returns the EasyList ad-m.js script with strict allowlist and origin validation", async () => {
      const response = await getHeavyAdsScript(dummyContext);
      expect(response.headers.get(CONTENT_TYPE)).toContain("application/javascript");
      const text = await response.text();
      expect(text).toContain("ALLOWED_ADS = new Set(");
      expect(text).toContain("/made/heavy-ads/adserver-empty/");
      expect(text).toContain("/made/heavy-ads/adserver-cpu/");
      expect(text).toContain("/made/heavy-ads/adserver-network/");
      expect(text).toContain("/made/heavy-ads/adserver-proxy/");
      expect(text).toContain("event.origin !== window.location.origin");
      expect(text).toContain('parsedSite.protocol === "https:"');
      expect(text).not.toContain("frame.scrolling");
    });

    it("restricts ?ad= strictly to the allowlisted ad paths and rejects javascript: payloads", () => {
      expect(ALLOWED_AD_PATHS.size).toBe(3);

      for (const path of ALLOWED_AD_PATHS) {
        expect(resolveAdIframeSrc(`?ad=${encodeURIComponent(path)}`, 12345)).toBe(`${path}?n=12345`);
      }

      const maliciousPayloads = [
        "?ad=javascript:alert(parent.document.domain)//",
        "?ad=JAVASCRIPT:alert(1)",
        "?ad=data:text/html,<script>alert(1)</script>",
        "?ad=https://evil.example/ad",
        "?ad=/made/heavy-ads/adserver-proxy/",
        "?ad=/made/samesite-sandbox/",
      ];
      for (const query of maliciousPayloads) {
        expect(resolveAdIframeSrc(query, 12345)).toBe(DEFAULT_AD_PATH);
      }
    });

    it("restricts ?site= strictly to https: URLs", () => {
      expect(resolveProxySiteUrl("https://example.com/ad?x=1")).toBe("https://example.com/ad?x=1");
      expect(resolveAdIframeSrc("?site=https%3A%2F%2Fexample.com%2Fad", 12345)).toBe(
        "/made/heavy-ads/adserver-proxy/?site=https%3A%2F%2Fexample.com%2Fad",
      );

      expect(resolveProxySiteUrl("javascript:alert(1)")).toBeNull();
      expect(resolveProxySiteUrl("http://example.com/ad")).toBeNull();
      expect(resolveProxySiteUrl("data:text/html,hi")).toBeNull();
      expect(resolveProxySiteUrl("/made/samesite-sandbox/")).toBeNull();
      expect(resolveProxySiteUrl("not a url")).toBeNull();
      expect(resolveAdIframeSrc("?site=javascript:alert(1)", 12345)).toBe(DEFAULT_AD_PATH);
    });

    it("computes deterministic pure-JS CPU burn hashes", () => {
      const h1 = computeCpuBurnHash("seed-a", 4);
      const h2 = computeCpuBurnHash("seed-a", 4);
      const h3 = computeCpuBurnHash("seed-b", 4);
      expect(h1).toMatch(/^[0-9a-f]{32}$/);
      expect(h1).toBe(h2);
      expect(h1).not.toBe(h3);
    });

    it("sends intervention reports as JSON Blobs via sendBeacon and posts to same origin", async () => {
      const postMessage = vi.fn();
      const sendBeacon = vi.fn().mockReturnValue(true);

      vi.stubGlobal("window", {
        location: { origin: "https://rowan.fyi" },
        parent: { postMessage },
      });
      vi.stubGlobal("navigator", { sendBeacon });

      try {
        const sampleReport = { type: "intervention", body: { id: "HeavyAdIntervention" } };
        sendInterventionReports([sampleReport]);

        expect(postMessage).toHaveBeenCalledWith(JSON.stringify(sampleReport, null, 2), "https://rowan.fyi");
        expect(sendBeacon).toHaveBeenCalledTimes(1);
        const [beaconUrl, beaconPayload] = sendBeacon.mock.calls[0] as [string, Blob];
        expect(beaconUrl).toBe("/made/heavy-ads/");
        expect(beaconPayload).toBeInstanceOf(Blob);
        expect(beaconPayload.type).toBe("application/json");
        expect(await beaconPayload.text()).toBe(JSON.stringify(sampleReport));
      } finally {
        vi.unstubAllGlobals();
      }
    });
  });

  it("returns a valid web app manifest for fractious", async () => {
    const response = await getFractiousManifest(dummyContext);
    expect(response.headers.get(CONTENT_TYPE)).toContain(MANIFEST_MIME);
    const json = await response.json();
    expect(json.name).toBe("Fractious");
    expect(json.start_url).toBe("/made/fractious/");
    expect(json.icons).toHaveLength(8);
    expect(json.screenshots).toHaveLength(5);
  });

  it("returns a valid web app manifest for not-wheely", async () => {
    const response = await getNotWheelyManifest(dummyContext);
    expect(response.headers.get(CONTENT_TYPE)).toContain(MANIFEST_MIME);
    const json = await response.json();
    expect(json.name).toBe("Not wheely");
    expect(json.start_url).toBe("/made/not-wheely/");
    expect(json.icons).toHaveLength(2);
  });

  it("returns a valid web app manifest for peg-solo", async () => {
    const response = await getPegSoloManifest(dummyContext);
    expect(response.headers.get(CONTENT_TYPE)).toContain(MANIFEST_MIME);
    const json = await response.json();
    expect(json.short_name).toBe("Peg Solo");
    expect(json.start_url).toBe("/made/peg-solo/");
    expect(json.icons).toHaveLength(1);
  });

  it("returns a valid web app manifest for persistence", async () => {
    const response = await getPersistenceManifest(dummyContext);
    expect(response.headers.get(CONTENT_TYPE)).toContain(MANIFEST_MIME);
    const json = await response.json();
    expect(json.name).toBe("Persistence of Memory");
    expect(json.start_url).toBe("/made/persistence/");
    expect(json.icons).toHaveLength(2);
  });
});
