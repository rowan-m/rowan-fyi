import { readdir } from "node:fs/promises";
import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  evaluateTrailingSlashRequest,
  hasFileExtension,
  isExemptExtensionlessEndpoint,
  isInternalPath,
} from "./trailing-slash";

async function findEndpointRoutes(): Promise<string[]> {
  const entries = await readdir("src/pages", { recursive: true, withFileTypes: true });
  const routes: string[] = [];

  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.(?:ts|js)$/.test(entry.name) || entry.name.startsWith("_") || entry.name.includes(".test.")) {
      continue;
    }
    const rel = path.relative("src/pages", path.join(entry.parentPath, entry.name)).split(path.sep).join("/");
    if (rel.split("/").some((seg) => seg.startsWith("_"))) {
      continue;
    }
    routes.push(`/${rel.replace(/\.(?:ts|js)$/, "")}`);
  }

  return routes.sort();
}

describe("trailing-slash policy", () => {
  test("redirects extensionless page routes to trailing slash while preserving query string", () => {
    expect(evaluateTrailingSlashRequest("/posts/building-atoll", "GET")).toEqual({
      action: "redirect",
      status: 301,
      location: "/posts/building-atoll/",
    });
    expect(evaluateTrailingSlashRequest("https://rowan.fyi/made/atoll?day=1", "HEAD")).toEqual({
      action: "redirect",
      status: 301,
      location: "/made/atoll/?day=1",
    });
    expect(evaluateTrailingSlashRequest("/made/email-verification/pqc", "POST")).toEqual({
      action: "redirect",
      status: 308,
      location: "/made/email-verification/pqc/",
    });
  });

  test("collapses duplicate trailing slashes", () => {
    expect(evaluateTrailingSlashRequest("/posts/building-atoll///?x=1", "GET")).toEqual({
      action: "redirect",
      status: 301,
      location: "/posts/building-atoll/?x=1",
    });
    expect(evaluateTrailingSlashRequest("/made/email-verification//", "POST")).toEqual({
      action: "redirect",
      status: 308,
      location: "/made/email-verification/",
    });
  });

  test("passes root, already-slashed pages, files with extensions, and internal paths", () => {
    for (const target of [
      "/",
      "/posts/building-atoll/",
      "/rss.xml",
      "/sitemap-index.xml",
      "/made/email-provider/config.json",
      "/made/heavy-ads/adsrules/ad-m.js",
      "/.well-known/site.standard.publication",
      "/_astro/chunk.js",
      "/_image?href=test.png",
      "/@vite/client",
    ]) {
      expect(evaluateTrailingSlashRequest(target, "GET")).toEqual({ action: "next" });
    }
  });

  test("exempts extensionless API and well-known endpoints for GET and POST", () => {
    for (const endpoint of [
      "/.well-known/email-verification",
      "/.well-known/web-identity",
      "/made/email-provider/accounts",
      "/made/email-provider/issuance",
      "/made/email-provider/jwks",
    ]) {
      expect(isExemptExtensionlessEndpoint(endpoint)).toBe(true);
      expect(evaluateTrailingSlashRequest(endpoint, "GET")).toEqual({ action: "next" });
      expect(evaluateTrailingSlashRequest(endpoint, "POST")).toEqual({ action: "next" });
    }
  });

  test("never open-redirects scheme-relative paths and rejects invalid percent-encoding", () => {
    expect(evaluateTrailingSlashRequest("//evil.example/path", "GET")).toEqual({ action: "next" });
    expect(evaluateTrailingSlashRequest("/\\evil.example", "GET")).toEqual({ action: "next" });
    expect(evaluateTrailingSlashRequest("/%E0%A4%A", "GET")).toEqual({ action: "bad-request" });
  });

  test("helper predicates classify extensions and internal paths accurately", () => {
    expect(hasFileExtension("/rss.xml")).toBe(true);
    expect(hasFileExtension("/made/email-provider/config.json")).toBe(true);
    expect(hasFileExtension("/.well-known/email-verification")).toBe(false);
    expect(hasFileExtension("/posts/building-atoll/")).toBe(false);
    expect(isInternalPath("/_image")).toBe(true);
    expect(isInternalPath("/_astro/app.js")).toBe(true);
    expect(isInternalPath("/posts/foo")).toBe(false);
  });

  test("every extensionless endpoint in src/pages/ is exempted from trailing-slash redirects", async () => {
    const endpointRoutes = await findEndpointRoutes();
    expect(endpointRoutes.length).toBeGreaterThan(0);

    for (const route of endpointRoutes) {
      expect(evaluateTrailingSlashRequest(route, "GET"), `GET ${route} should not redirect`).toEqual({
        action: "next",
      });
      expect(evaluateTrailingSlashRequest(route, "POST"), `POST ${route} should not redirect`).toEqual({
        action: "next",
      });
    }
  });
});
