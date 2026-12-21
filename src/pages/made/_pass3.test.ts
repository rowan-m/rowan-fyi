import { describe, it, expect } from "vitest";
import type { APIContext } from "astro";
import { parseChromeUserAgent, reduceUserAgent } from "./reduced-ua/_reduce-ua";
import { buildAcceptChHeader } from "./user-agent-client-hints/_uach";
import { GET as getShowHeaders } from "./user-agent-client-hints/show-headers.json";
import { filterSandboxCookies, parseCookieHeader, SAMESITE_SANDBOX_COOKIES } from "./samesite-sandbox/_cookies";
import { GET as getSameSiteCookies } from "./samesite-sandbox/cookies.json";

const ALLOW_ORIGIN_HEADER = "Access-Control-Allow-Origin";
const CACHE_CONTROL_HEADER = "Cache-Control";

function makeContext(headersInit: Record<string, string> = {}): APIContext {
  return {
    request: new Request("https://rowan.fyi/made/test", {
      headers: headersInit,
    }),
  } as unknown as APIContext;
}

describe("Pass 3 helpers and endpoints", () => {
  describe("reduced-ua (_reduce-ua.ts)", () => {
    it("reduces desktop Windows, Mac, Linux, and ChromeOS Chrome User-Agent strings without undefined tokens", () => {
      const macResult = reduceUserAgent(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.5359.124 Safari/537.36",
      );
      expect(macResult.didReduce).toBe("Yes");
      expect(macResult.newUA).toBe(
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36",
      );
      expect(macResult.newUA).not.toContain("undefined");

      const winResult = reduceUserAgent(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.5414.74 Safari/537.36",
      );
      expect(winResult.didReduce).toBe("Yes");
      expect(winResult.newUA).toBe(
        "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/109.0.0.0 Safari/537.36",
      );

      const linuxResult = reduceUserAgent(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/111.0.5563.64 Safari/537.36",
      );
      expect(linuxResult.didReduce).toBe("Yes");
      expect(linuxResult.newUA).toBe(
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/111.0.0.0 Safari/537.36",
      );

      const crosResult = reduceUserAgent(
        "Mozilla/5.0 (X11; CrOS x86_64 14816.131.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.5359.124 Safari/537.36",
      );
      expect(crosResult.didReduce).toBe("Yes");
      expect(crosResult.newUA).toBe(
        "Mozilla/5.0 (X11; CrOS x86_64 14541.0.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/108.0.0.0 Safari/537.36",
      );
    });

    it("reduces Android mobile Chrome User-Agent strings", () => {
      const androidResult = reduceUserAgent(
        "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.5481.65 Mobile Safari/537.36",
      );
      expect(androidResult.didReduce).toBe("Yes");
      expect(androidResult.newUA).toBe(
        "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/110.0.0.0 Mobile Safari/537.36",
      );
    });

    it("parses Chrome User-Agent segments and returns null for non-Chrome strings", () => {
      const parsed = parseChromeUserAgent(
        "Mozilla/5.0 (X11; CrOS x86_64 14816.131.0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.6099.109 Safari/537.36",
      );
      expect(parsed).toEqual({
        fullPlatform: "X11; CrOS x86_64 14816.131.0",
        reducedPlatform: "X11; CrOS x86_64 14541.0.0",
        major: "120",
        minor: "0.6099.109",
        mobile: "",
      });

      const ff = "Mozilla/5.0 (X11; Linux x86_64; rv:109.0) Gecko/20100101 Firefox/119.0";
      expect(parseChromeUserAgent(ff)).toBeNull();
      const res = reduceUserAgent(ff);
      expect(res.didReduce).toBe("No");
      expect(res.newUA).toBe(ff);
      expect(reduceUserAgent(null).didReduce).toBe("No");
    });
  });

  describe("user-agent-client-hints (_uach.ts and show-headers.json.ts)", () => {
    it("builds deduplicated Accept-CH header from query parameters and filters unknown hints", () => {
      const params = new URLSearchParams(
        "uach=Sec-CH-UA-Arch&uach=Invalid-Hint&uach=Sec-CH-UA-Arch&uach=Sec-CH-UA-Bitness&uach=Sec-CH-UA-Bitness",
      );
      const res = buildAcceptChHeader(params, ["save-data", "ch-save-data"]);
      expect(res.acceptCh).toBe("save-data, ch-save-data, Sec-CH-UA-Arch, Sec-CH-UA-Bitness");
      expect(res.displayHeader).toBe("Accept-CH: save-data, ch-save-data, Sec-CH-UA-Arch, Sec-CH-UA-Bitness");
    });

    it("omits Accept-CH when noheader=noheader is set", () => {
      const params = new URLSearchParams("uach=Sec-CH-UA-Arch&noheader=noheader");
      const res = buildAcceptChHeader(params);
      expect(res.acceptCh).toBeNull();
      expect(res.displayHeader).toBe("[not set]");
    });

    it("returns received Sec-CH-UA and User-Agent headers with Cache-Control: no-store", async () => {
      const response = await getShowHeaders(
        makeContext({
          "Sec-CH-UA": '"Chromium";v="120"',
          "User-Agent": "TestBrowser/1.0",
        }),
      );
      expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("no-store");
      const data = await response.json();
      expect(data["User-Agent"]).toBe("TestBrowser/1.0");
      expect(data["Sec-CH-UA"]["Sec-CH-UA"]).toBe('"Chromium";v="120"');
    });
  });

  describe("samesite-sandbox (_cookies.ts and cookies.json.ts)", () => {
    it("parses Cookie header, filters to sandbox allowlist, and scopes cookies to /made/samesite-sandbox/", () => {
      expect(parseCookieHeader(null)).toEqual({});
      expect(parseCookieHeader("ck00=vl00; ck01=vl%2001; invalid")).toEqual({
        ck00: "vl00",
        ck01: "vl 01",
      });
      expect(filterSandboxCookies({ ck00: "vl00", __session: "secret", evp_rp_nonce: "nonce" })).toEqual({
        ck00: "vl00",
      });
      expect(SAMESITE_SANDBOX_COOKIES).toHaveLength(6);
      for (const header of SAMESITE_SANDBOX_COOKIES) {
        expect(header).toContain("Path=/made/samesite-sandbox/");
        expect(header).not.toMatch(/Path=\/(?:;|$)/);
      }
    });

    it("strips non-sandbox HttpOnly cookies, sets no-store, and omits invalid CORS headers", async () => {
      const response = await getSameSiteCookies(
        makeContext({
          cookie: "__session=secret-session; evp_rp_nonce=nonce123; evp_rp_pqc_nonce=pqc456; ck01=vl01; ck05=vl05",
        }),
      );
      expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("no-store");
      expect(response.headers.get(ALLOW_ORIGIN_HEADER)).toBeNull();
      expect(response.headers.get("Access-Control-Allow-Credentials")).toBeNull();
      expect(await response.json()).toEqual({ ck01: "vl01", ck05: "vl05" });
    });
  });
});
