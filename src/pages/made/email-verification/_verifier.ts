import { createHash } from "node:crypto";
import dns from "node:dns/promises";
import net from "node:net";
import { SdJwtInstance, decodeSdJwtSync } from "@sd-jwt/core";
import { compactVerify, decodeProtectedHeader, importJWK, type JWK } from "jose";

export const CLASSICAL_ALLOWED_ALGS = [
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

export const ALLOWED_ASYMMETRIC_ALGS = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87", ...CLASSICAL_ALLOWED_ALGS] as const;

export const MAX_RAW_TOKEN_BYTES = 32768;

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

// Public Chrome Origin Trial enrollment value for https://rowan.fyi (sent in Origin-Trial header and meta tag).
export const EVP_ORIGIN_TRIAL_HEADER =
  "ArKu+PU5iTHo52lQPci1jMEe2+YG/sfFJNB6T5r+rCPLsNizTsha1N/Kmld6SE8XD3V2yTVsJLkHlvuH/K79EwIAAABceyJvcmlnaW4iOiJodHRwczovL3Jvd2FuLmZ5aTo0NDMiLCJmZWF0dXJlIjoiRW1haWxWZXJpZmljYXRpb25Qcm90b2NvbCIsImV4cGlyeSI6MTgwMzk0NTYwMH0=";

export interface VerifyEvtOptions {
  rawToken: string;
  jwksKeys: Array<JWK & { kid?: string; alg?: string }>;
  expectedIssuer?: string;
  expectedNonce: string;
  expectedAudience: string;
  allowedAlgs?: readonly string[];
  maxAgeSeconds?: number;
  clockSkewSeconds?: number;
  onIssuerVerified?: () => void;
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

const DNS_LABEL_CHARS_RE = /^[a-z0-9-]+$/;

const EVT_CLAIM_ERROR_CODES = new Set([
  "JWT_EXPIRED",
  "JWT_TOO_OLD",
  "JWT_NOT_YET_VALID",
  "MISSING_REQUIRED_CLAIMS",
  "INVALID_ISSUER",
]);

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
 * In production (`isProd = true`), requires `https:` and a valid public DNS hostname (rejecting
 * localhost, `.local`/`.internal` suffixes, and all IP literals).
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
    if (host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) {
      return false;
    }
    return isValidDnsIssuerDomain(host);
  } catch {
    return false;
  }
}

/**
 * Reads and parses a JSON response body while enforcing an upper byte limit (`maxBytes`).
 */
export async function readBoundedJson<T = Record<string, unknown>>(
  response: Response,
  url: string,
  maxBytes = 131072,
): Promise<T> {
  const contentLength = response.headers.get("content-length");
  if (contentLength && Number(contentLength) > maxBytes) {
    throw new Error(`Response from ${url} exceeds maximum allowed size of ${maxBytes} bytes.`);
  }
  const text = await response.text();
  if (Buffer.byteLength(text, "utf8") > maxBytes) {
    throw new Error(`Response from ${url} exceeds maximum allowed size of ${maxBytes} bytes.`);
  }
  return JSON.parse(text) as T;
}

/**
 * SHA-256 / IANA hash callback required by `@sd-jwt/core`.
 */
export function sdJwtHasher(data: string | ArrayBuffer | Uint8Array, alg: string): Uint8Array {
  const input = data instanceof ArrayBuffer ? new Uint8Array(data) : data;
  return new Uint8Array(
    createHash(alg === "sha-256" ? "sha256" : alg)
      .update(input)
      .digest(),
  );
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
  const keysToTry = kid ? jwksKeys.filter((k) => k.kid === kid) : jwksKeys;
  for (const jwk of keysToTry) {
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

/**
 * Verifies an EVP token (`<EVT>~<KB-JWT>`) by delegating SD-JWT/KB-JWT claim, freshness,
 * algorithm, `sd_hash`, nonce, and audience validation to `@sd-jwt/core`, and JWS signature
 * verification to `jose`.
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
    verifier: async (data, sig) => {
      const { verified, alg } = await verifyIssuerSignatureWithJwks(`${data}.${sig}`, options.jwksKeys, allowedAlgs);
      if (verified) {
        evtHeaderAlg = alg;
        options.onIssuerVerified?.();
      }
      return verified;
    },
    kbVerifier: async (data, sig, payload) => {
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

  return {
    payload: result.payload as Record<string, unknown>,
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

  const evtPayload = decodedSdJwt.jwt.payload as EvtPayload;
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

  if (evtPayload.email?.toLowerCase() !== submittedEmail.toLowerCase()) {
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
  const domain = submittedEmail.split("@")[1];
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
    signal: AbortSignal.timeout(5000),
  });
  if (!metadataResponse.ok) {
    step.status = "failed";
    throw new Error(`Failed to discover issuer metadata at ${discoveryUrl}: ${metadataResponse.statusText}`);
  }

  const metadata = await readBoundedJson<{ issuer?: string; jwks_uri?: string }>(metadataResponse, discoveryUrl);
  step.outputReceived = { issuerMetadata: metadata };

  // Verify the metadata 'issuer' property matches the expected issuer identifier
  // byte-for-byte if present (EVP Section 3.3 / RFC 8414 Section 3.3).
  // Missing 'issuer' is tolerated for Origin Trial compatibility with early issuers.
  if (metadata.issuer && metadata.issuer !== iss) {
    step.status = "failed";
    throw new Error(
      `Issuer metadata validation failed at ${discoveryUrl}: expected issuer '${iss}', got '${metadata.issuer}'.`,
    );
  }

  const jwksUri = metadata.jwks_uri;
  if (!jwksUri || !isSafeIssuerUrl(jwksUri)) {
    step.status = "failed";
    throw new Error(`Issuer metadata at ${discoveryUrl} has a missing or unsafe 'jwks_uri'.`);
  }

  step.serverCalled = `${discoveryUrl} & ${jwksUri}`;
  const jwksResponse = await fetchFn(jwksUri, {
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!jwksResponse.ok) {
    step.status = "failed";
    throw new Error(`Failed to fetch JWKS from ${jwksUri}`);
  }

  const jwksData = await readBoundedJson<{ keys: Array<JWK & { kid?: string; alg?: string }> }>(jwksResponse, jwksUri);
  step.outputReceived = { issuerMetadata: metadata, issuerJWKS: jwksData };
  step.status = "success";

  return jwksData.keys;
}

/**
 * Runs the full 6-step EVP Relying Party verification flow on a submitted token and
 * returns the verified result (or error message) together with step-by-step trace details.
 */
export async function verifyEmailSubmission(options: VerifySubmissionOptions): Promise<VerifySubmissionOutcome> {
  const trace = createInitialTrace();
  const [step1, step2, step3, step4, step5, step6] = trace;
  const resolveTxt = options.resolveTxt ?? dns.resolveTxt;
  const fetchFn = options.fetchFn ?? fetch;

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
    try {
      const verified = await verifyEvtAndKbJwt({
        rawToken: options.rawToken,
        jwksKeys,
        expectedIssuer: iss,
        expectedNonce: verifiedNonce,
        expectedAudience: options.expectedAudience,
        allowedAlgs,
        onIssuerVerified: () => {
          issuerSigVerified = true;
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
      const errCode = (err as { code?: string })?.code;
      const isEvtError = !issuerSigVerified || (typeof errCode === "string" && EVT_CLAIM_ERROR_CODES.has(errCode));
      if (isEvtError) {
        step5.status = "failed";
      } else {
        step5.outputReceived = { cryptographicallyVerified: true };
        step5.status = "success";
        step6.status = "failed";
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
