import http from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createServerHandler, getFramingHeaders, selectCompression } from "../server.mjs";

async function startTestServer(handler: (req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>) {
  const server = http.createServer((req, res) => {
    void handler(req, res);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Expected numeric port");
  }
  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function rawRequest(
  baseUrl: string,
  reqPath: string,
  options: { method?: string; headers?: Record<string, string>; body?: string | Buffer } = {},
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const url = new URL(reqPath, baseUrl);
    const req = http.request(
      {
        hostname: url.hostname,
        port: url.port,
        path: url.pathname + url.search,
        method: options.method ?? "GET",
        headers: options.headers,
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk) => chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)));
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks) }),
        );
      },
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(options.body);
    }
    req.end();
  });
}

describe("server.mjs", () => {
  const tempDirs: string[] = [];
  const servers: Array<{ close: () => Promise<void> }> = [];

  afterEach(async () => {
    await Promise.all(servers.splice(0).map((s) => s.close()));
    await Promise.all(tempDirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
  });

  test("path-aware framing headers match security policy", () => {
    expect(getFramingHeaders("/")).toEqual({ csp: "frame-ancestors 'self'", xFrameOptions: "SAMEORIGIN" });
    expect(getFramingHeaders("/posts/building-atoll/")).toEqual({
      csp: "frame-ancestors 'self'",
      xFrameOptions: "SAMEORIGIN",
    });
    expect(getFramingHeaders("/made/email-provider/")).toEqual({
      csp: "frame-ancestors 'none'",
      xFrameOptions: "DENY",
    });
    expect(getFramingHeaders("/made/email-verification/pqc/")).toEqual({
      csp: "frame-ancestors 'none'",
      xFrameOptions: "DENY",
    });
    expect(getFramingHeaders("/made/iframer/")).toEqual({});
    expect(getFramingHeaders("/made/samesite-sandbox/crosssite/")).toEqual({});
    expect(getFramingHeaders("/made/reduced-ua/embed/")).toEqual({});
  });

  test("compression selection prefers brotli over gzip", () => {
    expect(selectCompression("gzip, deflate, br")).toBe("br");
    expect(selectCompression("gzip, deflate")).toBe("gzip");
    expect(selectCompression(undefined)).toBeNull();
  });

  test("serves static assets with cache headers, .well-known text/plain, compression, 301 redirects, 413 limits, and preview noindex", async () => {
    const clientDir = await mkdtemp(path.join(os.tmpdir(), "rowan-fyi-server-test-"));
    tempDirs.push(clientDir);

    await mkdir(path.join(clientDir, "_astro"), { recursive: true });
    await mkdir(path.join(clientDir, "img"), { recursive: true });
    await mkdir(path.join(clientDir, "data", "chromium-timeline"), { recursive: true });
    await mkdir(path.join(clientDir, "made", "chromium-timeline"), { recursive: true });
    await mkdir(path.join(clientDir, ".well-known"), { recursive: true });
    await writeFile(path.join(clientDir, "index.html"), "<!doctype html><h1>Hello rowan.fyi</h1>");
    await writeFile(path.join(clientDir, "_astro", "app.1234.js"), "console.log('immutable');");
    await writeFile(path.join(clientDir, "sharetech.woff2"), Buffer.from("woff2-bytes"));
    await writeFile(path.join(clientDir, "img", "icon.svg"), "<svg></svg>");
    await writeFile(path.join(clientDir, "data", "chromium-timeline", "core.json"), '{"v":3}');
    await writeFile(path.join(clientDir, "made", "chromium-timeline", "index.html"), "<!doctype html><main></main>");
    await writeFile(
      path.join(clientDir, ".well-known", "site.standard.publication"),
      "at://did:plc:abc/site.standard.publication/123\n",
    );
    await writeFile(path.join(clientDir, ".secret"), "nope");

    const ssrHandler = vi.fn((_req: http.IncomingMessage, res: http.ServerResponse) => {
      res.writeHead(200, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify({ ssr: true, hostHeader: _req.headers["x-forwarded-host"] ?? null }));
    });

    const srv = await startTestServer(createServerHandler({ ssrHandler, clientDir }));
    servers.push(srv);

    // Static HTML with brotli + security headers
    const home = await rawRequest(srv.baseUrl, "/", { headers: { "Accept-Encoding": "gzip, br" } });
    expect(home.status).toBe(200);
    expect(home.headers["content-encoding"]).toBe("br");
    expect(home.headers["vary"]).toBe("Accept-Encoding");
    expect(home.headers["x-content-type-options"]).toBe("nosniff");
    expect(home.headers["referrer-policy"]).toBe("strict-origin-when-cross-origin");
    expect(home.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");
    expect(home.headers["permissions-policy"]).toBe("camera=(), microphone=(), geolocation=()");
    expect(home.headers["content-security-policy"]).toBe("frame-ancestors 'self'");
    expect(home.headers["x-frame-options"]).toBe("SAMEORIGIN");
    expect(home.headers["x-robots-tag"]).toBeUndefined();
    expect(home.headers["etag"]).toMatch(/^W\/"[0-9a-f]+-[0-9a-f]+"$/);
    expect(zlib.brotliDecompressSync(home.body).toString("utf8")).toContain("Hello rowan.fyi");

    // Repeated brotli fetch hits compressed cache and If-None-Match returns 304 Not Modified
    const homeCached = await rawRequest(srv.baseUrl, "/", { headers: { "Accept-Encoding": "br" } });
    expect(homeCached.status).toBe(200);
    expect(zlib.brotliDecompressSync(homeCached.body).toString("utf8")).toContain("Hello rowan.fyi");

    const notModified = await rawRequest(srv.baseUrl, "/", {
      headers: { "Accept-Encoding": "br", "If-None-Match": String(home.headers["etag"]) },
    });
    expect(notModified.status).toBe(304);
    expect(notModified.body).toHaveLength(0);
    expect(notModified.headers["etag"]).toBe(home.headers["etag"]);
    expect(notModified.headers["vary"]).toBe("Accept-Encoding");

    // Immutable /_astro/* cache header
    const asset = await rawRequest(srv.baseUrl, "/_astro/app.1234.js", { headers: { "Accept-Encoding": "gzip" } });
    expect(asset.status).toBe(200);
    expect(asset.headers["cache-control"]).toBe("public, max-age=31536000, immutable");
    expect(asset.headers["content-encoding"]).toBe("gzip");
    expect(zlib.gunzipSync(asset.body).toString("utf8")).toContain("immutable");

    // 1-day cache header on font & /img/*; 1-hour cache on /data/chromium-timeline/*
    const font = await rawRequest(srv.baseUrl, "/sharetech.woff2");
    expect(font.status).toBe(200);
    expect(font.headers["cache-control"]).toBe("public, max-age=86400");
    const img = await rawRequest(srv.baseUrl, "/img/icon.svg");
    expect(img.status).toBe(200);
    expect(img.headers["cache-control"]).toBe("public, max-age=86400");
    const timelineData = await rawRequest(srv.baseUrl, "/data/chromium-timeline/core.json");
    expect(timelineData.status).toBe(200);
    expect(timelineData.headers["cache-control"]).toBe("public, max-age=3600");

    // Strict CSP + COOP + CORP on /made/chromium-timeline/
    const timelinePage = await rawRequest(srv.baseUrl, "/made/chromium-timeline/");
    expect(timelinePage.status).toBe(200);
    expect(timelinePage.headers["content-security-policy"]).toContain("require-trusted-types-for 'script'");
    expect(timelinePage.headers["content-security-policy"]).toContain("connect-src 'self'");
    expect(timelinePage.headers["cross-origin-opener-policy"]).toBe("same-origin-allow-popups");
    expect(timelinePage.headers["cross-origin-resource-policy"]).toBe("same-origin");

    // /.well-known/site.standard.publication served as text/plain; charset=utf-8 without redirect
    const pub = await rawRequest(srv.baseUrl, "/.well-known/site.standard.publication");
    expect(pub.status).toBe(200);
    expect(pub.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(pub.body.toString("utf8")).toContain("at://did:plc:abc");

    // Hidden dotfiles outside /.well-known/ are never served statically
    const secret = await rawRequest(srv.baseUrl, "/.secret");
    expect(secret.body.toString("utf8")).not.toContain("nope");

    // 301 trailing-slash redirect for HTML route + 400 for invalid percent-encoding
    const redirect = await rawRequest(srv.baseUrl, "/posts/fractious?foo=1");
    expect(redirect.status).toBe(301);
    expect(redirect.headers.location).toBe("/posts/fractious/?foo=1");

    const badEncoding = await rawRequest(srv.baseUrl, "/%E0%A4%A");
    expect(badEncoding.status).toBe(400);
    expect(badEncoding.headers["x-content-type-options"]).toBe("nosniff");

    // Exempt extensionless endpoint passes through to SSR without 301 & gets compressed + framing DENY
    const jwks = await rawRequest(srv.baseUrl, "/made/email-provider/jwks", {
      headers: { "Accept-Encoding": "gzip" },
    });
    expect(jwks.status).toBe(200);
    expect(jwks.headers["x-frame-options"]).toBe("DENY");
    expect(jwks.headers["content-security-policy"]).toBe("frame-ancestors 'none'");
    expect(jwks.headers["content-encoding"]).toBe("gzip");
    expect(JSON.parse(zlib.gunzipSync(jwks.body).toString("utf8"))).toEqual({ ssr: true, hostHeader: null });

    // Cloud Run preview host gets X-Robots-Tag: noindex, nofollow
    const preview = await rawRequest(srv.baseUrl, "/", {
      headers: { Host: "pr-84---rowan-fyi-abc-ew.a.run.app" },
    });
    expect(preview.headers["x-robots-tag"]).toBe("noindex, nofollow");

    // Untrusted .run.app x-forwarded-host is stripped before SSR sees it
    const badHost = await rawRequest(srv.baseUrl, "/made/email-provider/jwks", {
      headers: { "X-Forwarded-Host": "attacker-service.a.run.app" },
    });
    expect(JSON.parse(badHost.body.toString("utf8"))).toEqual({ ssr: true, hostHeader: null });

    // 413 Payload Too Large on POST > 65536 bytes
    const oversized = await rawRequest(srv.baseUrl, "/made/email-provider/issuance", {
      method: "POST",
      headers: { "Content-Type": "text/plain" },
      body: "x".repeat(70_000),
    });
    expect(oversized.status).toBe(413);
    expect(oversized.headers["x-content-type-options"]).toBe("nosniff");
  });
});
