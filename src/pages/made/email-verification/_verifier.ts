import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import https from "node:https";
import net from "node:net";
import { SdJwtInstance, decodeSdJwtSync, getClaimsSync } from "@sd-jwt/core";
import { compactVerify, decodeProtectedHeader, importJWK, type JWK } from "jose";

const CLASSICAL_ALGS = [
  "Ed25519",
  "EdDSA",
  "ES256",
  "ES384",
  "ES512",
  "RS256",
  "RS384",
  "RS512",
  "PS256",
  "PS384",
  "PS512",
] as const;

export const PQC_ACCEPTED_ALGS = ["ML-DSA-44", "ML-DSA-65", "RS256", "ES256", "Ed25519"] as const;
export const PQC_ALLOWED_ALGS = [...PQC_ACCEPTED_ALGS, "EdDSA"] as const;

export const PQC_ACCEPTED_ALGS_HEADER_NAME = "Email-Verification-Accepted-Alg-Values";
export const PQC_ACCEPTED_ALGS_HEADER_VALUE = PQC_ACCEPTED_ALGS.join(", ");

export const ALLOWED_ASYMMETRIC_ALGS = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87", ...CLASSICAL_ALGS] as const;

export const MAX_RAW_TOKEN_BYTES = 32768;
export const MAX_JWKS_KEYS = 20;
const MAX_VERIFICATION_KEY_ATTEMPTS = 16;
const DEFAULT_FETCH_TIMEOUT_MS = 5000;
const DEFAULT_DNS_TIMEOUT_MS = 3000;

const ALLOWED_SD_HASH_ALGS = ["sha-256", "sha-384", "sha-512"] as const;
const ALLOWED_SD_HASH_ALG_SET = new Set<string>(ALLOWED_SD_HASH_ALGS);
const ED_INTEROP_ALGS = new Set(["Ed25519", "EdDSA"]);

export function areTokenAlgorithmsMatching(evtAlg: string | undefined, kbAlg: string | undefined): boolean {
  if (!evtAlg || !kbAlg) {
    return false;
  }
  if (evtAlg === kbAlg) {
    return true;
  }
  return ED_INTEROP_ALGS.has(evtAlg) && ED_INTEROP_ALGS.has(kbAlg);
}

function isJwkAlgCompatible(jwk: JWK, headerAlg: string): boolean {
  if (jwk.kty === "AKP") {
    return typeof jwk.alg === "string" && jwk.alg === headerAlg;
  }
  if (!jwk.alg || jwk.alg === headerAlg) {
    return true;
  }
  return ED_INTEROP_ALGS.has(jwk.alg) && ED_INTEROP_ALGS.has(headerAlg);
}

function isJwkAllowedForVerification(jwk: JWK): boolean {
  if (jwk.use !== undefined && jwk.use !== "sig") {
    return false;
  }
  if (jwk.key_ops !== undefined && (!Array.isArray(jwk.key_ops) || !jwk.key_ops.includes("verify"))) {
    return false;
  }
  return true;
}

// Public Chrome Origin Trial enrollment value for https://rowan.fyi (sent in Origin-Trial header and meta tag).
export const EVP_ORIGIN_TRIAL_HEADER =
  "ArKu+PU5iTHo52lQPci1jMEe2+YG/sfFJNB6T5r+rCPLsNizTsha1N/Kmld6SE8XD3V2yTVsJLkHlvuH/K79EwIAAABceyJvcmlnaW4iOiJodHRwczovL3Jvd2FuLmZ5aTo0NDMiLCJmZWF0dXJlIjoiRW1haWxWZXJpZmljYXRpb25Qcm90b2NvbCIsImV4cGlyeSI6MTgwMzk0NTYwMH0=";

export interface VerifyEvtOptions {
  rawToken: string;
  jwksKeys: Array<JWK & { kid?: string; alg?: string }>;
  expectedIssuer?: string;
  expectedEmail?: string;
  expectedNonce: string;
  expectedAudience: string;
  allowedAlgs?: readonly string[];
  maxAgeSeconds?: number;
  clockSkewSeconds?: number;
  onIssuerVerified?: () => void;
  onKbVerificationStart?: () => void;
}

export interface VerificationResult {
  email: string;
  evt: Record<string, unknown>;
  kb: Record<string, unknown>;
  alg: string;
  kty: string;
  tokenBytes: number;
}

export interface TraceStep {
  name: string;
  description: string;
  serverCalled?: string;
  inputSent?: unknown;
  outputReceived?: unknown;
  status: "success" | "failed" | "pending";
  error?: string;
}

export interface VerifySubmissionOptions {
  submittedEmail: string;
  rawToken: string;
  expectedNonce?: string;
  nonceCookieName?: string;
  expectedAudience: string;
  allowedAlgs?: readonly string[];
  resolveTxt?: (hostname: string) => Promise<string[][]>;
  fetchFn?: typeof fetch;
}

export interface VerifySubmissionOutcome {
  result: VerificationResult | null;
  errorMsg: string;
  trace: TraceStep[];
}

interface EvtPayload {
  iss?: string;
  email?: string;
  email_verified?: boolean;
  cnf?: {
    jwk?: JWK;
  };
  exp?: number;
  iat?: number;
}

export interface DnsLookupAddress {
  address: string;
  family: number;
}

export type DnsLookupAllFn = (hostname: string) => Promise<DnsLookupAddress[]>;

const DNS_LABEL_CHARS_RE = /^[a-z0-9-]+$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isValidDnsLabel(label: string): boolean {
  return (
    label.length >= 1 &&
    label.length <= 63 &&
    !label.startsWith("-") &&
    !label.endsWith("-") &&
    DNS_LABEL_CHARS_RE.test(label)
  );
}

/**
 * Verifies that an issuer identifier is a bare origin (e.g. "https://rowan.fyi")
 * with no trailing slash, path, query, fragment, or embedded credentials.
 */
export function isBareOrigin(urlStr: string): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.username || parsed.password) {
      return false;
    }
    return parsed.origin !== "null" && parsed.origin === urlStr;
  } catch {
    return false;
  }
}

/**
 * Validates the `iss=` domain value from a `_email-verification.<domain>` DNS TXT record.
 * Per IETF draft-hardt-email-verification (Issuer Discovery / DNS Delegation) and Chrome 156+, the value must be
 * a bare canonical lowercase DNS domain name (no scheme, port, path, uppercase, or IP literal).
 */
export function isValidDnsIssuerDomain(domain: string): boolean {
  if (!domain || domain.length > 253 || domain !== domain.toLowerCase()) {
    return false;
  }
  if (net.isIP(domain) !== 0) {
    return false;
  }
  const labels = domain.split(".");
  if (labels.length < 2) {
    return false;
  }
  return labels.every(isValidDnsLabel);
}

/**
 * Validates that an outbound discovery or JWKS URL is safe to fetch (protecting against SSRF).
 * In production (`isProd = true`), requires `https:`, default port (`443`), and a valid public DNS hostname
 * (rejecting localhost, `.local`/`.internal` suffixes, and all IP literals).
 */
export function isSafeIssuerUrl(urlStr: string, isProd = import.meta.env.PROD): boolean {
  try {
    const parsed = new URL(urlStr);
    if (parsed.username || parsed.password) {
      return false;
    }
    const host = parsed.hostname.toLowerCase();
    const isLocalDev = !isProd && (host === "localhost" || host === "127.0.0.1");
    if (isLocalDev) {
      return parsed.protocol === "https:" || parsed.protocol === "http:";
    }
    if (parsed.protocol !== "https:") {
      return false;
    }
    if (isProd && parsed.port !== "" && parsed.port !== "443") {
      return false;
    }
    if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
      return false;
    }
    return isValidDnsIssuerDomain(host);
  } catch {
    return false;
  }
}

function parseIpv4Octets(ip: string): [number, number, number, number] | null {
  if (!net.isIPv4(ip)) {
    return null;
  }
  const [a, b, c, d] = ip.split(".").map((part) => Number.parseInt(part, 10));
  return [a, b, c, d];
}

function isPublicIpv4Octets([a, b, c]: [number, number, number, number]): boolean {
  if (a === 0 || a === 10 || a === 127 || a >= 224) {
    return false;
  }
  if (a === 100 && b >= 64 && b <= 127) {
    return false; // CGNAT 100.64.0.0/10
  }
  if (a === 169 && b === 254) {
    return false; // Link-local / cloud metadata 169.254.0.0/16
  }
  if (a === 172 && b >= 16 && b <= 31) {
    return false; // RFC 1918 172.16.0.0/12
  }
  if (a === 192 && b === 168) {
    return false; // RFC 1918 192.168.0.0/16
  }
  if (a === 192 && b === 0 && (c === 0 || c === 2)) {
    return false; // IETF protocol assignments & TEST-NET-1
  }
  if (a === 198 && (b === 18 || b === 19)) {
    return false; // Benchmarking 198.18.0.0/15
  }
  if (a === 198 && b === 51 && c === 100) {
    return false; // TEST-NET-2
  }
  if (a === 203 && b === 0 && c === 113) {
    return false; // TEST-NET-3
  }
  return true;
}

function parseIpv6Groups(rawIp: string): number[] | null {
  const zoneIndex = rawIp.indexOf("%");
  const ip = zoneIndex === -1 ? rawIp : rawIp.slice(0, zoneIndex);
  if (!net.isIPv6(ip)) {
    return null;
  }

  let normalized = ip.toLowerCase();
  const lastColon = normalized.lastIndexOf(":");
  const tail = normalized.slice(lastColon + 1);
  if (tail.includes(".")) {
    const octets = parseIpv4Octets(tail);
    if (!octets) {
      return null;
    }
    const [a, b, c, d] = octets;
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const halves = normalized.split("::");
  if (halves.length > 2) {
    return null;
  }
  const left = halves[0] ? halves[0].split(":").map((g) => Number.parseInt(g, 16)) : [];
  const right = halves.length === 2 && halves[1] ? halves[1].split(":").map((g) => Number.parseInt(g, 16)) : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) {
    return null;
  }
  return [...left, ...Array<number>(missing).fill(0), ...right];
}

/**
 * Returns `true` only for globally routable public unicast IPv4/IPv6 addresses.
 * Rejects loopback, RFC 1918, CGNAT, link-local/metadata, ULA, multicast, unspecified,
 * documentation/reserved ranges, and IPv4-mapped IPv6 addresses pointing to non-public IPs.
 */
export function isPublicIpAddress(ip: string): boolean {
  const v4 = parseIpv4Octets(ip);
  if (v4) {
    return isPublicIpv4Octets(v4);
  }
  const groups = parseIpv6Groups(ip);
  if (!groups || groups.length !== 8) {
    return false;
  }
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;

  const isIpv4Mapped = g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff;
  const isNat64 = g0 === 0x0064 && g1 === 0xff9b && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0;
  if (isIpv4Mapped || isNat64) {
    return isPublicIpv4Octets([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff]);
  }

  // Only allow global unicast IPv6 (2000::/3), blocking ::, ::1, ULA (fc00::/7),
  // link-local (fe80::/10), site-local (fec0::/10), multicast (ff00::/8), and discard/mapped blocks.
  if ((g0 & 0xe000) !== 0x2000) {
    return false;
  }
  if (g0 === 0x2001 && (g1 === 0x0db8 || (g1 === 0x0002 && g2 === 0))) {
    return false;
  }
  return true;
}

function defaultDnsLookupAll(hostname: string): Promise<DnsLookupAddress[]> {
  return dns.lookup(hostname, { all: true, verbatim: true });
}

function defaultResolveTxt(hostname: string): Promise<string[][]> {
  const resolver = new dns.Resolver({ timeout: DEFAULT_DNS_TIMEOUT_MS, tries: 1 });
  return resolver.resolveTxt(hostname);
}

function buildResponseHeaders(rawHeaders: Record<string, string | string[] | undefined>): Headers {
  const headers = new Headers();
  for (const [key, value] of Object.entries(rawHeaders)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item);
      }
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  return headers;
}

function pinnedHttpsGet(parsed: URL, pinned: DnsLookupAddress, signal?: AbortSignal): Promise<Response> {
  const urlStr = parsed.toString();
  return new Promise<Response>((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason instanceof Error ? signal.reason : new Error("Request aborted."));
      return;
    }

    const req = https.request(
      {
        host: pinned.address,
        family: pinned.family === 6 ? 6 : 4,
        port: parsed.port ? Number(parsed.port) : 443,
        path: `${parsed.pathname}${parsed.search}`,
        method: "GET",
        servername: parsed.hostname,
        headers: {
          Host: parsed.host,
          Accept: "application/json",
          "Accept-Encoding": "identity",
        },
      },
      (res) => {
        const status = res.statusCode ?? 500;
        if (status >= 300 && status < 400) {
          res.destroy();
          cleanupAbort();
          reject(new Error(`Security Exception: Redirects are not allowed when fetching '${urlStr}'.`));
          return;
        }

        const headers = buildResponseHeaders(res.headers);
        if (status === 204 || status === 304) {
          res.resume();
          cleanupAbort();
          resolve(new Response(null, { status, statusText: res.statusMessage ?? "", headers }));
          return;
        }

        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            res.on("data", (chunk: Buffer) => {
              controller.enqueue(new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength));
            });
            res.on("end", () => {
              cleanupAbort();
              controller.close();
            });
            res.on("error", (err) => {
              cleanupAbort();
              controller.error(err);
            });
          },
          cancel() {
            cleanupAbort();
            res.destroy();
          },
        });

        resolve(new Response(stream, { status, statusText: res.statusMessage ?? "", headers }));
      },
    );

    const onAbort = () => {
      const reason = signal?.reason instanceof Error ? signal.reason : new Error("Request timed out or aborted.");
      req.destroy(reason);
      reject(reason);
    };
    const cleanupAbort = () => {
      signal?.removeEventListener("abort", onAbort);
    };

    signal?.addEventListener("abort", onAbort, { once: true });
    req.setTimeout(DEFAULT_FETCH_TIMEOUT_MS, () => {
      req.destroy(new Error(`Request to '${urlStr}' timed out.`));
    });
    req.on("error", (err) => {
      cleanupAbort();
      reject(err);
    });
    req.end();
  });
}

function resolveFetchInputUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

/**
 * Creates an SSRF-hardened `fetch`-compatible outbound HTTPS client that resolves DNS
 * upfront, verifies every returned IP is publicly routable, pins the validated IP on the
 * outbound `node:https` socket (preserving TLS SNI via `servername` and preventing DNS
 * rebinding), disables redirects, and streams responses for bounded reading.
 */
export function createPinnedFetch(options?: { lookupFn?: DnsLookupAllFn; isProd?: boolean }): typeof fetch {
  const lookupFn = options?.lookupFn ?? defaultDnsLookupAll;
  const isProd = options?.isProd ?? import.meta.env.PROD;

  return (async (input: Parameters<typeof fetch>[0], init?: RequestInit): Promise<Response> => {
    const urlStr = resolveFetchInputUrl(input);
    if (!isSafeIssuerUrl(urlStr, isProd)) {
      throw new Error(`Security Exception: Unsafe or invalid issuer URL '${urlStr}'.`);
    }

    const parsed = new URL(urlStr);
    const host = parsed.hostname.toLowerCase();
    if (!isProd && (host === "localhost" || host === "127.0.0.1")) {
      return fetch(urlStr, { ...init, redirect: "error" });
    }

    const addresses = await lookupFn(parsed.hostname);
    if (addresses.length === 0) {
      throw new Error(`DNS resolution returned no addresses for '${parsed.hostname}'.`);
    }
    for (const entry of addresses) {
      if (!isPublicIpAddress(entry.address)) {
        throw new Error(`Security Exception: Issuer host '${parsed.hostname}' resolved to a non-public IP address.`);
      }
    }

    let lastError: unknown;
    for (const entry of addresses) {
      if (init?.signal?.aborted) {
        throw init.signal.reason instanceof Error ? init.signal.reason : new Error("Request timed out or aborted.");
      }
      try {
        return await pinnedHttpsGet(parsed, entry, init?.signal ?? undefined);
      } catch (err) {
        if (err instanceof Error && err.message.startsWith("Security Exception:")) {
          throw err;
        }
        lastError = err;
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }) as typeof fetch;
}

/**
 * Streams and parses a JSON response body while strictly enforcing an upper byte limit (`maxBytes`).
 * Cancels the underlying stream immediately the moment `totalBytes > maxBytes`.
 */
export async function readBoundedJson<T = Record<string, unknown>>(
  response: Response,
  url: string,
  maxBytes = 131072,
): Promise<T> {
  const contentLength = response.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await response.body?.cancel();
      throw new Error(`Response from ${url} exceeds maximum allowed size of ${maxBytes} bytes.`);
    }
  }

  if (!response.body) {
    const text = await response.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) {
      throw new Error(`Response from ${url} exceeds maximum allowed size of ${maxBytes} bytes.`);
    }
    return JSON.parse(text) as T;
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let totalBytes = 0;

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await reader.cancel();
        throw new Error(`Response from ${url} exceeds maximum allowed size of ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }

  const combined = new Uint8Array(totalBytes);
  let offset = 0;
  for (const chunk of chunks) {
    combined.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return JSON.parse(new TextDecoder("utf-8").decode(combined)) as T;
}

/**
 * SHA-256 / SHA-384 / SHA-512 hash callback required by `@sd-jwt/core`.
 */
export function sdJwtHasher(data: string | ArrayBuffer | Uint8Array, alg: string): Uint8Array {
  if (!ALLOWED_SD_HASH_ALG_SET.has(alg)) {
    throw new Error(`Unsupported disclosure hash algorithm: '${alg}'.`);
  }
  const input = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  return new Uint8Array(createHash(alg).update(input).digest());
}

async function verifyIssuerSignatureWithJwks(
  token: string,
  jwksKeys: Array<JWK & { kid?: string; alg?: string }>,
  allowedAlgs: readonly string[],
): Promise<{ verified: boolean; alg?: string }> {
  const { alg, kid, typ } = decodeProtectedHeader(token);
  if (!alg || typ !== "evt+jwt" || !allowedAlgs.includes(alg)) {
    return { verified: false };
  }
  const matchingKeys = (kid ? jwksKeys.filter((k) => k.kid === kid) : jwksKeys)
    .filter(isJwkAllowedForVerification)
    .slice(0, MAX_VERIFICATION_KEY_ATTEMPTS);

  for (const jwk of matchingKeys) {
    if (!isJwkAlgCompatible(jwk, alg)) {
      continue;
    }
    try {
      const pubKey = await importJWK(jwk, jwk.alg || alg);
      await compactVerify(token, pubKey, { algorithms: [...allowedAlgs] });
      return { verified: true, alg };
    } catch {
      continue;
    }
  }
  return { verified: false };
}

function createEvtClaimError(message: string): Error & { isEvtClaimError: true } {
  return Object.assign(new Error(message), { isEvtClaimError: true as const });
}

function isKeyBindingError(err: unknown, enteredKbVerification: boolean): boolean {
  if (typeof err === "object" && err !== null && "isEvtClaimError" in err) {
    return false;
  }
  if (enteredKbVerification) {
    return true;
  }
  const code = (err as { code?: string })?.code;
  if (typeof code === "string" && code.startsWith("KEY_BINDING_")) {
    return true;
  }
  const msg = err instanceof Error ? err.message : "";
  return /Key Binding|Invalid Nonce|sd_hash/i.test(msg);
}

/**
 * Verifies an EVP token (`<EVT>~<KB-JWT>`) by delegating SD-JWT/KB-JWT claim, freshness,
 * algorithm, `sd_hash`, nonce, and audience validation to `@sd-jwt/core`, and JWS signature
 * verification to `jose`. Enforces `email` and `email_verified === true` on the post-disclosure
 * verified payload.
 */
export async function verifyEvtAndKbJwt(
  options: VerifyEvtOptions,
): Promise<{ payload: Record<string, unknown>; kbPayload: Record<string, unknown> }> {
  const allowedAlgs = options.allowedAlgs ?? ALLOWED_ASYMMETRIC_ALGS;
  const maxAgeSeconds = options.maxAgeSeconds ?? 300;
  const skewSeconds = options.clockSkewSeconds ?? 60;
  let evtHeaderAlg: string | undefined;
  let kbHeaderAlg: string | undefined;

  const sdJwt = new SdJwtInstance({
    hasher: sdJwtHasher,
    allowedDisclosureHashAlgorithms: [...ALLOWED_SD_HASH_ALGS],
    verifier: async (data, sig) => {
      const { verified, alg } = await verifyIssuerSignatureWithJwks(`${data}.${sig}`, options.jwksKeys, allowedAlgs);
      if (verified) {
        evtHeaderAlg = alg;
        options.onIssuerVerified?.();
      }
      return verified;
    },
    kbVerifier: async (data, sig, payload) => {
      options.onKbVerificationStart?.();
      try {
        const browserJwk = payload.cnf?.jwk as JWK | undefined;
        if (!browserJwk) {
          return false;
        }
        const token = `${data}.${sig}`;
        const { alg } = decodeProtectedHeader(token);
        if (!alg || !allowedAlgs.includes(alg) || !isJwkAlgCompatible(browserJwk, alg)) {
          return false;
        }
        const pubKey = await importJWK(browserJwk, browserJwk.alg || alg);
        await compactVerify(token, pubKey, { algorithms: [...allowedAlgs] });
        kbHeaderAlg = alg;
        return true;
      } catch {
        return false;
      }
    },
  });

  const result = await sdJwt.verify(options.rawToken, {
    expectedIssuer: options.expectedIssuer,
    keyBindingNonce: options.expectedNonce,
    expectedKeyBindingAudience: options.expectedAudience,
    allowedIssuerAlgorithms: [...allowedAlgs],
    allowedKeyBindingAlgorithms: [...allowedAlgs],
    maxAgeSeconds,
    keyBindingMaxAgeSeconds: maxAgeSeconds,
    skewSeconds,
  });

  if (!areTokenAlgorithmsMatching(evtHeaderAlg, kbHeaderAlg)) {
    throw new Error(
      `Algorithm mismatch: EVT header alg ('${evtHeaderAlg ?? "unknown"}') does not match KB-JWT header alg ('${kbHeaderAlg ?? "unknown"}').`,
    );
  }

  const verifiedPayload = result.payload as Record<string, unknown>;
  if (typeof verifiedPayload.email !== "string" || verifiedPayload.email.length === 0) {
    throw createEvtClaimError("Verified EVT payload is missing a valid 'email' claim.");
  }
  if (options.expectedEmail && verifiedPayload.email.toLowerCase() !== options.expectedEmail.toLowerCase()) {
    throw createEvtClaimError(
      `Email mismatch: Form input is '${options.expectedEmail}', but verified token holds '${verifiedPayload.email}'.`,
    );
  }
  if (verifiedPayload.email_verified !== true) {
    throw createEvtClaimError("Security Exception: The token 'email_verified' claim must be explicitly true.");
  }

  return {
    payload: verifiedPayload,
    kbPayload: (result.kb?.payload ?? {}) as Record<string, unknown>,
  };
}

function createInitialTrace(): TraceStep[] {
  return [
    {
      name: "Step 1: Parse the token",
      description:
        "Parse the submitted token into its EVT and Key Binding JWT (KB-JWT) components, and decode their headers and payloads.",
      status: "pending",
    },
    {
      name: "Step 2: Validate expected values and session binding",
      description:
        "Verify the email address and verification status claims match the form submission before running cryptographic checks.",
      status: "pending",
    },
    {
      name: "Step 3: Validate DNS record",
      description:
        "Query the domain's DNS TXT record to check if it delegates verification authority to the token issuer.",
      status: "pending",
    },
    {
      name: "Step 4: Issuer discovery & JWKS fetching",
      description: "Fetch the issuer's well-known configuration and JWKS public keys from their authoritative origin.",
      status: "pending",
    },
    {
      name: "Step 5: Issuer signature verification",
      description: "Verify the EVT signature using the fetched issuer public keys.",
      status: "pending",
    },
    {
      name: "Step 6: Ephemeral key binding verification",
      description: "Verify the KB-JWT signature, session nonce, audience, and token hash using @sd-jwt/core.",
      status: "pending",
    },
  ];
}

function parseTokenStep(rawToken: string, step: TraceStep) {
  const tokenBytes = Buffer.byteLength(rawToken, "utf8");
  step.inputSent = { rawToken, tokenBytes };

  if (tokenBytes > MAX_RAW_TOKEN_BYTES) {
    step.status = "failed";
    throw new Error(`Token exceeds maximum allowed size of ${MAX_RAW_TOKEN_BYTES} bytes (${tokenBytes} bytes).`);
  }

  let decodedSdJwt;
  try {
    decodedSdJwt = decodeSdJwtSync(rawToken, sdJwtHasher);
  } catch (e) {
    step.status = "failed";
    throw new Error(`Invalid token format: ${(e as Error).message}`, { cause: e });
  }

  if (!decodedSdJwt.kbJwt) {
    step.status = "failed";
    throw new Error("Missing Key Binding JWT (KB-JWT).");
  }

  // Unpack selectively-disclosed claims for pre-flight display & Step 2 checks while letting
  // cryptographic SD-JWT disclosure validation run cleanly in Step 5 on malformed disclosures.
  let evtPayload = decodedSdJwt.jwt.payload as EvtPayload;
  if (decodedSdJwt.disclosures.length > 0) {
    try {
      evtPayload = getClaimsSync<EvtPayload>(decodedSdJwt.jwt.payload, decodedSdJwt.disclosures, sdJwtHasher);
    } catch {
      evtPayload = decodedSdJwt.jwt.payload as EvtPayload;
    }
  }

  const iss = evtPayload.iss;
  if (!iss || typeof iss !== "string") {
    step.status = "failed";
    throw new Error("EVT is missing the issuer ('iss') claim.");
  }
  if (!isBareOrigin(iss)) {
    step.status = "failed";
    throw new Error(`Security Exception: EVT 'iss' claim ('${iss}') must be a bare origin.`);
  }

  step.outputReceived = {
    tokenBytes,
    evtAlg: decodedSdJwt.jwt.header.alg,
    kbAlg: decodedSdJwt.kbJwt.header.alg,
    holderKeyType: evtPayload.cnf?.jwk?.kty,
    evtJwtDecodedHeader: decodedSdJwt.jwt.header,
    evtJwtDecodedPayload: evtPayload,
    kbJwtDecodedHeader: decodedSdJwt.kbJwt.header,
    kbJwtDecodedPayload: decodedSdJwt.kbJwt.payload,
    disclosures: decodedSdJwt.disclosures,
  };
  step.status = "success";

  return { decodedSdJwt, kbJwt: decodedSdJwt.kbJwt, evtPayload, iss, tokenBytes };
}

function validateSessionClaimsStep(
  submittedEmail: string,
  evtPayload: EvtPayload,
  expectedNonce: string | undefined,
  nonceCookieName: string,
  step: TraceStep,
): string {
  step.inputSent = {
    submittedEmail,
    tokenEmail: evtPayload.email,
    emailVerifiedClaim: evtPayload.email_verified,
    expectedNonce: expectedNonce || null,
  };

  if (!expectedNonce) {
    step.status = "failed";
    throw new Error(
      `Security Exception: Missing or expired session nonce cookie ('${nonceCookieName}'). Please reload the page and try again.`,
    );
  }

  if (typeof evtPayload.email !== "string" || evtPayload.email.toLowerCase() !== submittedEmail.toLowerCase()) {
    step.status = "failed";
    throw new Error(`Email mismatch: Form input is '${submittedEmail}', but token holds '${evtPayload.email}'.`);
  }

  if (evtPayload.email_verified !== true) {
    step.status = "failed";
    throw new Error("Security Exception: The token 'email_verified' claim must be explicitly true.");
  }

  step.outputReceived = {
    localChecksPassed: true,
    details: "Local claims matched. Cryptographic and token binding validation will be performed by the library.",
  };
  step.status = "success";

  return expectedNonce;
}

async function verifyDnsDelegationStep(
  submittedEmail: string,
  iss: string,
  resolveTxt: (hostname: string) => Promise<string[][]>,
  step: TraceStep,
): Promise<void> {
  const emailParts = submittedEmail.split("@");
  if (emailParts.length !== 2 || emailParts[0].length === 0 || !isValidDnsIssuerDomain(emailParts[1].toLowerCase())) {
    step.inputSent = { submittedEmail, tokenIssuer: iss };
    step.status = "failed";
    throw new Error("Invalid email address format.");
  }
  const domain = emailParts[1].toLowerCase();
  const dnsLookupTarget = `_email-verification.${domain}`;
  step.inputSent = { submittedEmail, tokenIssuer: iss, dnsLookupTarget };
  step.serverCalled = "System DNS Server (TXT Resolve)";

  let records: string[][];
  try {
    records = await resolveTxt(dnsLookupTarget);
  } catch (dnsErr) {
    step.status = "failed";
    throw new Error(`DNS delegation lookup failed for ${dnsLookupTarget}: ${(dnsErr as Error).message}`, {
      cause: dnsErr,
    });
  }

  step.outputReceived = { dnsTxtRecords: records };
  const derivedIssuer = extractDelegatedIssuer(records);
  if (derivedIssuer !== iss) {
    step.status = "failed";
    throw new Error(
      `Security Exception: Issuer '${iss}' is not authoritative for the email domain of '${submittedEmail}'.`,
    );
  }

  step.outputReceived = {
    dnsTxtRecords: records,
    derivedIssuerOrigin: derivedIssuer,
    exactOriginMatch: true,
  };
  step.status = "success";
}

function extractDelegatedIssuer(records: string[][]): string | null {
  if (records.length !== 1) {
    return null;
  }
  const txt = records[0].join("");
  if (!txt.startsWith("iss=")) {
    return null;
  }
  const delegatedValue = txt.substring(4).trim();
  if (!isValidDnsIssuerDomain(delegatedValue)) {
    return null;
  }
  return `https://${delegatedValue}`;
}

async function fetchIssuerJwksStep(
  iss: string,
  fetchFn: typeof fetch,
  step: TraceStep,
): Promise<Array<JWK & { kid?: string; alg?: string }>> {
  const discoveryUrl = `${iss}/.well-known/email-verification`;
  step.serverCalled = discoveryUrl;
  step.inputSent = { url: discoveryUrl };

  if (!isSafeIssuerUrl(discoveryUrl)) {
    step.status = "failed";
    throw new Error(`Security Exception: Unsafe or invalid discovery URL '${discoveryUrl}'.`);
  }

  const metadataResponse = await fetchFn(discoveryUrl, {
    redirect: "error",
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });
  if (!metadataResponse.ok) {
    step.status = "failed";
    throw new Error(`Failed to discover issuer metadata at ${discoveryUrl}: ${metadataResponse.statusText}`);
  }

  const metadata = await readBoundedJson<unknown>(metadataResponse, discoveryUrl);
  if (!isPlainRecord(metadata)) {
    step.status = "failed";
    throw new Error(`Issuer metadata at ${discoveryUrl} must be a JSON object.`);
  }
  step.outputReceived = { issuerMetadata: metadata };

  // Verify the metadata 'issuer' property matches the expected issuer identifier
  // byte-for-byte if present (EVP Section 3.3 / RFC 8414 Section 3.3).
  // Missing 'issuer' is tolerated for Origin Trial compatibility with early issuers.
  if (metadata.issuer !== undefined && metadata.issuer !== iss) {
    step.status = "failed";
    throw new Error(
      `Issuer metadata validation failed at ${discoveryUrl}: expected issuer '${iss}', got '${String(metadata.issuer)}'.`,
    );
  }

  const jwksUri = typeof metadata.jwks_uri === "string" ? metadata.jwks_uri : "";
  if (!jwksUri || !isSafeIssuerUrl(jwksUri)) {
    step.status = "failed";
    throw new Error(`Issuer metadata at ${discoveryUrl} has a missing or unsafe 'jwks_uri'.`);
  }

  step.serverCalled = `${discoveryUrl} & ${jwksUri}`;
  const jwksResponse = await fetchFn(jwksUri, {
    redirect: "error",
    signal: AbortSignal.timeout(DEFAULT_FETCH_TIMEOUT_MS),
  });
  if (!jwksResponse.ok) {
    step.status = "failed";
    throw new Error(`Failed to fetch JWKS from ${jwksUri}`);
  }

  const jwksData = await readBoundedJson<unknown>(jwksResponse, jwksUri);
  if (!isPlainRecord(jwksData) || !Array.isArray(jwksData.keys)) {
    step.status = "failed";
    throw new Error(`JWKS response from ${jwksUri} must contain a 'keys' array.`);
  }
  if (jwksData.keys.length > MAX_JWKS_KEYS) {
    step.status = "failed";
    throw new Error(`JWKS from ${jwksUri} exceeds maximum allowed key count of ${MAX_JWKS_KEYS}.`);
  }

  step.outputReceived = { issuerMetadata: metadata, issuerJWKS: jwksData };
  step.status = "success";

  return jwksData.keys as Array<JWK & { kid?: string; alg?: string }>;
}

/**
 * Runs the full 6-step EVP Relying Party verification flow on a submitted token and
 * returns the verified result (or error message) together with step-by-step trace details.
 */
export async function verifyEmailSubmission(options: VerifySubmissionOptions): Promise<VerifySubmissionOutcome> {
  const trace = createInitialTrace();
  const [step1, step2, step3, step4, step5, step6] = trace;
  const resolveTxt = options.resolveTxt ?? defaultResolveTxt;
  const fetchFn = options.fetchFn ?? createPinnedFetch();

  try {
    const { decodedSdJwt, kbJwt, evtPayload, iss, tokenBytes } = parseTokenStep(options.rawToken, step1);
    const verifiedNonce = validateSessionClaimsStep(
      options.submittedEmail,
      evtPayload,
      options.expectedNonce,
      options.nonceCookieName ?? "evp_rp_nonce",
      step2,
    );
    await verifyDnsDelegationStep(options.submittedEmail, iss, resolveTxt, step3);
    const jwksKeys = await fetchIssuerJwksStep(iss, fetchFn, step4);

    const allowedAlgs = options.allowedAlgs ?? ALLOWED_ASYMMETRIC_ALGS;
    step5.inputSent = { signingAlg: decodedSdJwt.jwt.header.alg, allowedAlgs: [...allowedAlgs] };
    step6.inputSent = {
      cnf: evtPayload.cnf,
      kbSigningAlg: kbJwt.header.alg,
      holderKeyType: evtPayload.cnf?.jwk?.kty,
      expectedAudience: options.expectedAudience,
      expectedNonce: verifiedNonce,
    };

    let issuerSigVerified = false;
    let enteredKbVerification = false;
    try {
      const verified = await verifyEvtAndKbJwt({
        rawToken: options.rawToken,
        jwksKeys,
        expectedIssuer: iss,
        expectedEmail: options.submittedEmail,
        expectedNonce: verifiedNonce,
        expectedAudience: options.expectedAudience,
        allowedAlgs,
        onIssuerVerified: () => {
          issuerSigVerified = true;
        },
        onKbVerificationStart: () => {
          enteredKbVerification = true;
        },
      });

      step5.outputReceived = { cryptographicallyVerified: true };
      step5.status = "success";
      step6.outputReceived = {
        keyBindingPassed: true,
        holderVerification: "Holder Private Key possession verified.",
        claimsVerified: "EVT and KB-JWT signatures, nonce, audience, sd_hash, and freshness claims verified.",
      };
      step6.status = "success";

      return {
        result: {
          email: verified.payload.email as string,
          evt: verified.payload,
          kb: verified.kbPayload,
          alg: String(decodedSdJwt.jwt.header.alg ?? ""),
          kty: String(evtPayload.cnf?.jwk?.kty ?? ""),
          tokenBytes,
        },
        errorMsg: "",
        trace,
      };
    } catch (err) {
      const isKbFailure = issuerSigVerified && isKeyBindingError(err, enteredKbVerification);
      if (isKbFailure) {
        step5.outputReceived = { cryptographicallyVerified: true };
        step5.status = "success";
        step6.status = "failed";
      } else {
        step5.status = "failed";
      }
      throw new Error(`Cryptographic Verification Failed: ${(err as Error).message}`, { cause: err });
    }
  } catch (e) {
    const errorMsg = e instanceof Error ? e.message : "Failed to verify the token.";
    const currentStep = trace.find((s) => s.status === "pending" || s.status === "failed");
    if (currentStep) {
      currentStep.status = "failed";
      currentStep.error = errorMsg;
    }
    return { result: null, errorMsg, trace };
  }
}
