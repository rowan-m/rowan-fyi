// @ts-check
import http from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import zlib from "node:zlib";
import { evaluateTrailingSlashRequest } from "./src/utils/trailing-slash.ts";

const brotliCompress = promisify(zlib.brotliCompress);
const gzipCompress = promisify(zlib.gzip);

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_CLIENT_DIR = path.join(__dirname, "dist", "client");
const MAX_BODY_BYTES = 65_536;
const BODY_METHODS = new Set(["POST", "PUT", "PATCH"]);
const TEXT_PLAIN = "text/plain; charset=utf-8";
const STATIC_BROTLI_OPTS = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 6 } };
const SSR_BROTLI_OPTS = { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 5 } };
const MAX_COMPRESSED_CACHE_ENTRIES = 128;
const MAX_COMPRESSED_CACHE_BYTES = 16 * 1024 * 1024;
/** @type {Map<string, Buffer>} */
const compressedStaticCache = new Map();
let compressedStaticCacheBytes = 0;

const RUN_APP_SUFFIXES = [".a.run.app", ".europe-west1.run.app"];
const HOST_LABEL_RE = /^[a-z0-9-]+$/;

/**
 * Checks whether a `.run.app` hostname belongs to this `rowan-fyi` Cloud Run service.
 *
 * @param {string} host
 * @returns {boolean}
 */
function isAllowedRunAppHost(host) {
  const suffix = RUN_APP_SUFFIXES.find((s) => host.endsWith(s));
  if (!suffix) return false;
  const label = host.slice(0, -suffix.length);
  if (!HOST_LABEL_RE.test(label)) return false;
  if (label.startsWith("rowan-fyi-")) return true;
  const tagIdx = label.indexOf("---rowan-fyi-");
  return tagIdx > 0;
}

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".mp3", "audio/mpeg"],
  [".mp4", "video/mp4"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", TEXT_PLAIN],
  [".wasm", "application/wasm"],
  [".webm", "video/webm"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
  [".xml", "application/xml; charset=utf-8"],
]);

const COMPRESSIBLE_CONTENT_TYPE_RE = /^(?:text\/|application\/(?:javascript|json|xml|manifest\+json)|image\/svg\+xml)/i;

/**
 * Computes path-aware framing headers for a request pathname.
 *
 * @param {string} pathname
 * @returns {{ csp?: string; xFrameOptions?: string }}
 */
export function getFramingHeaders(pathname) {
  if (
    pathname === "/made/email-provider" ||
    pathname.startsWith("/made/email-provider/") ||
    pathname === "/made/email-verification" ||
    pathname.startsWith("/made/email-verification/")
  ) {
    return { csp: "frame-ancestors 'none'", xFrameOptions: "DENY" };
  }

  if (
    pathname === "/made/iframer" ||
    pathname.startsWith("/made/iframer/") ||
    pathname === "/made/samesite-sandbox" ||
    pathname.startsWith("/made/samesite-sandbox/") ||
    pathname === "/made/reduced-ua/embed" ||
    pathname.startsWith("/made/reduced-ua/embed/")
  ) {
    return {};
  }

  return { csp: "frame-ancestors 'self'", xFrameOptions: "SAMEORIGIN" };
}

/**
 * Extracts the first hostname (port-stripped) from forwarded/host headers.
 *
 * @param {http.IncomingHttpHeaders} headers
 * @returns {string}
 */
function getEffectiveHost(headers) {
  const raw = headers["x-forwarded-host"] ?? headers.host ?? "";
  const first = (Array.isArray(raw) ? raw[0] : raw).split(",")[0].trim().toLowerCase();
  return first.replace(/:\d+$/, "");
}

const CHROMIUM_TIMELINE_CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'self'",
  "require-trusted-types-for 'script'",
].join("; ");

/**
 * Applies baseline HTTP security headers and Cloud Run preview noindex headers.
 *
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {string} pathname
 */
export function applySecurityHeaders(req, res, pathname) {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Strict-Transport-Security", "max-age=31536000; includeSubDomains");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");

  const isChromiumTimeline = pathname === "/made/chromium-timeline" || pathname.startsWith("/made/chromium-timeline/");
  if (isChromiumTimeline && pathname !== "/made/chromium-timeline/feature.json") {
    res.setHeader("Content-Security-Policy", CHROMIUM_TIMELINE_CSP);
    res.setHeader("X-Frame-Options", "SAMEORIGIN");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
  } else {
    const { csp, xFrameOptions } = getFramingHeaders(pathname);
    if (csp) {
      res.setHeader("Content-Security-Policy", csp);
    }
    if (xFrameOptions) {
      res.setHeader("X-Frame-Options", xFrameOptions);
    }
  }

  if (getEffectiveHost(req.headers).endsWith(".run.app")) {
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
  }
}

/**
 * Picks the preferred supported compression encoding from `Accept-Encoding`.
 *
 * @param {string | string[] | undefined} acceptEncoding
 * @returns {"br" | "gzip" | null}
 */
export function selectCompression(acceptEncoding) {
  if (!acceptEncoding) return null;
  const header = (Array.isArray(acceptEncoding) ? acceptEncoding.join(",") : acceptEncoding).toLowerCase();
  if (header.includes("br")) return "br";
  if (header.includes("gzip")) return "gzip";
  return null;
}

/**
 * @param {string} pathname
 * @returns {string}
 */
function getStaticContentType(pathname) {
  if (pathname === "/.well-known/site.standard.publication") {
    return TEXT_PLAIN;
  }
  const ext = path.extname(pathname).toLowerCase();
  return MIME_TYPES.get(ext) ?? "application/octet-stream";
}

/**
 * @param {string} pathname
 * @returns {string}
 */
function getStaticCacheControl(pathname) {
  if (pathname.startsWith("/_astro/")) {
    return "public, max-age=31536000, immutable";
  }
  if (pathname === "/sharetech.woff2" || pathname.startsWith("/img/")) {
    return "public, max-age=86400";
  }
  if (pathname.startsWith("/data/chromium-timeline/")) {
    return "public, max-age=3600";
  }
  return "public, max-age=0, must-revalidate";
}

/**
 * Safely resolves a request pathname to a static file inside `clientDir`.
 *
 * @param {string} clientDir
 * @param {string} pathname
 * @returns {Promise<{ filePath: string; resolvedUrlPath: string; size: number; mtimeMs: number } | null>}
 */
async function resolveStaticFile(clientDir, pathname) {
  let decoded;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    return null;
  }

  const normalized = path.posix.normalize(decoded.replaceAll("\\", "/"));
  const segments = normalized.split("/").filter(Boolean);
  const isWellKnown = normalized.startsWith("/.well-known/");
  if (!isWellKnown && segments.some((seg) => seg.startsWith("."))) {
    return null;
  }

  const resolvedClientDir = path.resolve(clientDir);
  const candidateRel = normalized.endsWith("/") ? `${normalized}index.html` : normalized;
  const candidatePath = path.resolve(resolvedClientDir, `.${candidateRel}`);
  if (candidatePath !== resolvedClientDir && !candidatePath.startsWith(resolvedClientDir + path.sep)) {
    return null;
  }

  try {
    // eslint-disable-next-line security/detect-non-literal-fs-filename -- strictly confined inside clientDir above
    const info = await stat(candidatePath);
    if (info.isFile()) {
      return { filePath: candidatePath, resolvedUrlPath: candidateRel, size: info.size, mtimeMs: info.mtimeMs };
    }
  } catch {
    return null;
  }

  return null;
}

/**
 * Checks whether an `If-None-Match` header matches a weak ETag.
 *
 * @param {string | string[] | undefined} header
 * @param {string} etag
 * @returns {boolean}
 */
function ifNoneMatchMatches(header, etag) {
  if (!header) return false;
  const raw = Array.isArray(header) ? header.join(",") : header;
  /** @param {string} v */
  const stripWeak = (v) => v.trim().replace(/^W\//i, "");
  const target = stripWeak(etag);
  for (const part of raw.split(",")) {
    const trimmed = part.trim();
    if (trimmed === "*" || stripWeak(trimmed) === target) return true;
  }
  return false;
}

/**
 * Stores a compressed static payload in a bounded LRU cache.
 *
 * @param {string} key
 * @param {Buffer} buf
 */
function setCompressedCache(key, buf) {
  if (buf.length > MAX_COMPRESSED_CACHE_BYTES / 4) return;
  const existing = compressedStaticCache.get(key);
  if (existing) {
    compressedStaticCacheBytes -= existing.length;
    compressedStaticCache.delete(key);
  }
  while (
    compressedStaticCache.size >= MAX_COMPRESSED_CACHE_ENTRIES ||
    compressedStaticCacheBytes + buf.length > MAX_COMPRESSED_CACHE_BYTES
  ) {
    const oldestKey = compressedStaticCache.keys().next().value;
    if (!oldestKey) break;
    const oldestVal = compressedStaticCache.get(oldestKey);
    compressedStaticCache.delete(oldestKey);
    if (oldestVal) compressedStaticCacheBytes -= oldestVal.length;
  }
  compressedStaticCache.set(key, buf);
  compressedStaticCacheBytes += buf.length;
}

/**
 * Sanitizes untrusted `.run.app` forwarded hosts so Astro only accepts rowan-fyi Cloud Run hosts.
 *
 * @param {http.IncomingMessage} req
 */
function sanitizeForwardedHost(req) {
  const raw = req.headers["x-forwarded-host"];
  if (!raw) return;
  const first = (Array.isArray(raw) ? raw[0] : raw).split(",")[0].trim().toLowerCase().replace(/:\d+$/, "");
  if (first.endsWith(".run.app") && !isAllowedRunAppHost(first)) {
    delete req.headers["x-forwarded-host"];
  }
}

/**
 * Enforces the 65536-byte max request body limit on POST/PUT/PATCH requests,
 * rejecting both oversized `Content-Length` headers and chunked streams with 413.
 * Returns a replayable request stream when within bounds, or `null` if rejected.
 *
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @returns {Promise<http.IncomingMessage | null>}
 */
async function readBoundedRequest(req, res) {
  if (!BODY_METHODS.has(req.method ?? "")) return req;

  const contentLengthHeader = req.headers["content-length"];
  const declaredLength = contentLengthHeader ? Number(contentLengthHeader) : Number.NaN;
  if (Number.isFinite(declaredLength) && declaredLength > MAX_BODY_BYTES) {
    res.writeHead(413, { "Content-Type": TEXT_PLAIN });
    res.end("Payload Too Large");
    req.resume();
    return null;
  }

  /** @type {Buffer[]} */
  const chunks = [];
  let receivedBytes = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    receivedBytes += buf.length;
    if (receivedBytes > MAX_BODY_BYTES) {
      res.writeHead(413, { "Content-Type": TEXT_PLAIN, Connection: "close" });
      res.end("Payload Too Large");
      req.destroy();
      return null;
    }
    chunks.push(buf);
  }

  const bodyBuffer = Buffer.concat(chunks);
  const replay = Readable.from(bodyBuffer.length > 0 ? [bodyBuffer] : []);
  Object.assign(replay, {
    method: req.method,
    url: req.url,
    headers: req.headers,
    httpVersion: req.httpVersion,
    socket: req.socket,
  });
  return /** @type {http.IncomingMessage} */ (/** @type {unknown} */ (replay));
}

/**
 * Serves a resolved static file with cache headers, ETag/304 revalidation,
 * and cached brotli/gzip compression.
 *
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {{ filePath: string; resolvedUrlPath: string; size: number; mtimeMs: number }} file
 */
async function serveStaticFile(req, res, file) {
  const contentType = getStaticContentType(file.resolvedUrlPath);
  const cacheControl = getStaticCacheControl(file.resolvedUrlPath);
  const etag = `W/"${file.size.toString(16)}-${Math.trunc(file.mtimeMs).toString(16)}"`;
  const isCompressible = COMPRESSIBLE_CONTENT_TYPE_RE.test(contentType);

  res.setHeader("Cache-Control", cacheControl);
  res.setHeader("ETag", etag);
  if (isCompressible) {
    res.setHeader("Vary", "Accept-Encoding");
  }

  if (ifNoneMatchMatches(req.headers["if-none-match"], etag)) {
    res.writeHead(304);
    res.end();
    return;
  }

  res.setHeader("Content-Type", contentType);
  const encoding = isCompressible ? selectCompression(req.headers["accept-encoding"]) : null;

  if (encoding) {
    const cacheKey = `${file.filePath}:${file.mtimeMs}:${file.size}:${encoding}`;
    let compressed = compressedStaticCache.get(cacheKey);
    if (compressed) {
      // Refresh LRU insertion order
      compressedStaticCache.delete(cacheKey);
      compressedStaticCache.set(cacheKey, compressed);
    } else {
      // eslint-disable-next-line security/detect-non-literal-fs-filename -- resolved and validated inside clientDir
      const rawBody = await readFile(file.filePath);
      compressed = encoding === "br" ? await brotliCompress(rawBody, STATIC_BROTLI_OPTS) : await gzipCompress(rawBody);
      setCompressedCache(cacheKey, compressed);
    }
    res.setHeader("Content-Encoding", encoding);
    res.setHeader("Content-Length", String(compressed.length));
    res.writeHead(200);
    res.end(req.method === "HEAD" ? undefined : compressed);
    return;
  }

  // eslint-disable-next-line security/detect-non-literal-fs-filename -- resolved and validated inside clientDir
  const rawBody = await readFile(file.filePath);
  res.setHeader("Content-Length", String(rawBody.length));
  res.writeHead(200);
  res.end(req.method === "HEAD" ? undefined : rawBody);
}

/**
 * Filters an outgoing header map, optionally removing specific lowercase header names.
 *
 * @param {http.OutgoingHttpHeaders} headers
 * @param {Set<string>} removeLower
 * @returns {http.OutgoingHttpHeaders}
 */
function filterHeaders(headers, removeLower) {
  return Object.fromEntries(Object.entries(headers).filter(([k]) => !removeLower.has(k.toLowerCase())));
}

/**
 * Looks up a header value case-insensitively across an outgoing header map and `res`.
 *
 * @param {http.OutgoingHttpHeaders} headers
 * @param {http.ServerResponse} res
 * @param {string} targetLower
 * @returns {string}
 */
function readHeaderCaseInsensitive(headers, res, targetLower) {
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === targetLower && v !== undefined) {
      return Array.isArray(v) ? v.join(", ") : String(v);
    }
  }
  const existing = res.getHeader(targetLower);
  if (existing === undefined) return "";
  return Array.isArray(existing) ? existing.join(", ") : String(existing);
}

/**
 * Wraps `res.writeHead` / `res.write` / `res.end` to compress compressible SSR
 * responses with brotli or gzip when supported by `Accept-Encoding`.
 *
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 */
function attachSsrCompression(req, res) {
  if (req.method === "HEAD") return;
  const encoding = selectCompression(req.headers["accept-encoding"]);
  if (!encoding) return;

  const origWriteHead = res.writeHead.bind(res);
  const origWrite = res.write.bind(res);
  const origEnd = res.end.bind(res);

  /** @type {zlib.BrotliCompress | zlib.Gzip | null} */
  let compressor = null;

  /** @type {(...args: unknown[]) => http.ServerResponse} */
  const wrappedWriteHead = (statusCode, statusMessageOrHeaders, maybeHeaders) => {
    const code = Number(statusCode);
    const hasReason = typeof statusMessageOrHeaders === "string";
    const rawHeaders = hasReason ? maybeHeaders : statusMessageOrHeaders;
    const headersObj =
      rawHeaders && typeof rawHeaders === "object" && !Array.isArray(rawHeaders)
        ? /** @type {http.OutgoingHttpHeaders} */ (rawHeaders)
        : {};

    const ctStr = readHeaderCaseInsensitive(headersObj, res, "content-type");
    const ceStr = readHeaderCaseInsensitive(headersObj, res, "content-encoding");
    let finalHeaders = headersObj;

    if (code !== 204 && code !== 304 && !ceStr && COMPRESSIBLE_CONTENT_TYPE_RE.test(ctStr)) {
      const varyVal = readHeaderCaseInsensitive(headersObj, res, "vary");
      const removeKeys = new Set(["content-length"]);
      res.removeHeader("content-length");
      if (!varyVal.toLowerCase().includes("accept-encoding")) {
        res.setHeader("Vary", varyVal ? `${varyVal}, Accept-Encoding` : "Accept-Encoding");
        removeKeys.add("vary");
      }
      finalHeaders = filterHeaders(headersObj, removeKeys);
      res.setHeader("Content-Encoding", encoding);
      compressor = encoding === "br" ? zlib.createBrotliCompress(SSR_BROTLI_OPTS) : zlib.createGzip();
      compressor.on("data", (chunk) => origWrite(chunk));
      compressor.on("end", () => origEnd());
      compressor.on("error", () => res.destroy());
    }

    if (hasReason) {
      return origWriteHead(code, statusMessageOrHeaders, finalHeaders);
    }
    return origWriteHead(code, finalHeaders);
  };

  /** @type {(...args: unknown[]) => boolean} */
  const wrappedWrite = (chunk, ...rest) => {
    if (compressor) {
      return compressor.write(chunk);
    }
    return /** @type {(...args: unknown[]) => boolean} */ (origWrite)(chunk, ...rest);
  };

  /** @type {(...args: unknown[]) => http.ServerResponse} */
  const wrappedEnd = (chunk, ...rest) => {
    if (compressor) {
      if (chunk !== undefined && typeof chunk !== "function") {
        compressor.end(chunk);
      } else {
        compressor.end();
      }
      return res;
    }
    return /** @type {(...args: unknown[]) => http.ServerResponse} */ (origEnd)(chunk, ...rest);
  };

  Reflect.set(res, "writeHead", wrappedWriteHead);
  Reflect.set(res, "write", wrappedWrite);
  Reflect.set(res, "end", wrappedEnd);
}

/**
 * @typedef {(req: http.IncomingMessage, res: http.ServerResponse) => void | Promise<void>} NodeRequestHandler
 */

/**
 * Creates the Node HTTP request listener combining canonical trailing-slash normalization,
 * static serving, body-size enforcement, security headers, compression, and Astro SSR delegation.
 *
 * @param {NodeRequestHandler | { ssrHandler: NodeRequestHandler; clientDir?: string }} handlerOrOptions
 * @returns {(req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>}
 */
export function createServerHandler(handlerOrOptions) {
  const ssrHandler = typeof handlerOrOptions === "function" ? handlerOrOptions : handlerOrOptions.ssrHandler;
  const clientDir =
    typeof handlerOrOptions === "function" ? DEFAULT_CLIENT_DIR : (handlerOrOptions.clientDir ?? DEFAULT_CLIENT_DIR);

  return async (req, res) => {
    const rawUrl = req.url ?? "/";
    const hashIdx = rawUrl.indexOf("#");
    const cleanUrl = hashIdx >= 0 ? rawUrl.slice(0, hashIdx) : rawUrl;
    const queryIdx = cleanUrl.indexOf("?");
    const pathname = queryIdx >= 0 ? cleanUrl.slice(0, queryIdx) : cleanUrl;

    sanitizeForwardedHost(req);
    applySecurityHeaders(req, res, pathname);

    const decision = evaluateTrailingSlashRequest(rawUrl, req.method ?? "GET");
    if (decision.action === "bad-request") {
      res.writeHead(400, { "Content-Type": TEXT_PLAIN });
      res.end("Bad Request");
      return;
    }
    if (decision.action === "redirect") {
      res.writeHead(decision.status, { Location: decision.location });
      res.end();
      return;
    }

    const boundedReq = await readBoundedRequest(req, res);
    if (!boundedReq) {
      return;
    }

    if (req.method === "GET" || req.method === "HEAD") {
      const staticFile = await resolveStaticFile(clientDir, pathname);
      if (staticFile) {
        await serveStaticFile(req, res, staticFile);
        return;
      }
    }

    attachSsrCompression(boundedReq, res);
    await ssrHandler(boundedReq, res);
  };
}

/**
 * Loads the built Astro middleware handler without triggering server autostart.
 * Resolves the entry URL dynamically so `tsc --noEmit` passes before `npm run build`.
 *
 * @returns {Promise<(req: http.IncomingMessage, res: http.ServerResponse) => Promise<void>>}
 */
export async function loadAstroHandler() {
  process.env.ASTRO_NODE_AUTOSTART = "disabled";
  const entryUrl = new URL("./dist/server/entry.mjs", import.meta.url).href;
  const { handler } = /** @type {{ handler: NodeRequestHandler }} */ (
    // eslint-disable-next-line no-unsanitized/method -- fixed build output resolved relative to import.meta.url
    await import(entryUrl)
  );
  return createServerHandler(handler);
}

/**
 * Starts the HTTP server on `HOST`/`PORT` (defaults: `0.0.0.0:8080`).
 *
 * @param {{ host?: string; port?: number }} [options]
 * @returns {Promise<{ server: http.Server; port: number; close: () => Promise<void> }>}
 */
export async function startServer(options = {}) {
  const host = options.host ?? process.env.HOST ?? "0.0.0.0";
  const port = options.port ?? (process.env.PORT ? Number(process.env.PORT) : 8080);
  const requestHandler = await loadAstroHandler();
  const server = http.createServer((req, res) => {
    void requestHandler(req, res).catch((err) => {
      console.error("Unhandled server error:", err);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": TEXT_PLAIN });
        res.end("Internal Server Error");
      } else {
        res.destroy();
      }
    });
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, host, () => resolve(undefined));
  });

  const address = server.address();
  const boundPort = typeof address === "object" && address ? address.port : port;

  return {
    server,
    port: boundPort,
    close: () =>
      new Promise((resolve, reject) => {
        server.close((err) => (err ? reject(err) : resolve(undefined)));
      }),
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startServer()
    .then(({ port, close }) => {
      const host = process.env.HOST ?? "0.0.0.0";
      console.log(`Server listening on http://${host}:${port}`);
      const shutdown = () => {
        void close().finally(() => process.exit(0));
      };
      process.on("SIGTERM", shutdown);
      process.on("SIGINT", shutdown);
    })
    .catch((err) => {
      console.error("Failed to start server:", err);
      process.exitCode = 1;
    });
}
