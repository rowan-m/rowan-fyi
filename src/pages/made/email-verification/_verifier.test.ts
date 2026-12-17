import crypto from "node:crypto";
import { describe, expect, test } from "vitest";
import { SignJWT, type JWK } from "jose";
import {
  ES256_PRIVATE_KEY_JWK,
  ES256_PUBLIC_KEY_JWK,
  PRIVATE_KEY_JWK,
  PUBLIC_JWKS,
  PUBLIC_KEY_JWK,
} from "../email-provider/_keys";
import {
  ALLOWED_ASYMMETRIC_ALGS,
  CLASSICAL_ALLOWED_ALGS,
  EVP_ORIGIN_TRIAL_HEADER,
  MAX_RAW_TOKEN_BYTES,
  PQC_ALLOWED_ALGS,
  verifyEmailSubmission,
} from "./_verifier";

const ISSUER_ORIGIN = "https://rowan.fyi";
const RP_ORIGIN = "https://rp.example";
const DEMO_EMAIL = "demo@rowan.fyi";
const VALID_NONCE = "test-session-nonce-123";
const VALID_DNS_RECORD = "iss=rowan.fyi";

function generateKeyPairForAlg(alg: string): { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject } {
  switch (alg) {
    case "ML-DSA-44":
      return crypto.generateKeyPairSync("ml-dsa-44");
    case "ML-DSA-65":
      return crypto.generateKeyPairSync("ml-dsa-65");
    case "ML-DSA-87":
      return crypto.generateKeyPairSync("ml-dsa-87");
    case "Ed25519":
    case "EdDSA":
      return crypto.generateKeyPairSync("ed25519");
    case "ES256":
      return crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    case "ES384":
      return crypto.generateKeyPairSync("ec", { namedCurve: "P-384" });
    case "ES512":
      return crypto.generateKeyPairSync("ec", { namedCurve: "P-521" });
    default:
      return crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  }
}

async function createSignedEvtPresentation(options?: {
  iss?: string;
  email?: string;
  emailVerified?: boolean;
  kbNonce?: string;
  kbAudience?: string;
  issuerKey?: crypto.KeyObject;
  issuerKid?: string;
  evtAlg?: string;
  browserKeyPair?: { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject };
  cnfAlg?: string;
  kbAlg?: string;
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const evtAlg = options?.evtAlg ?? "Ed25519";
  const kbAlg = options?.kbAlg ?? "Ed25519";
  const browserKeys = options?.browserKeyPair ?? crypto.generateKeyPairSync("ed25519");
  const browserPubJwk = {
    ...(browserKeys.publicKey.export({ format: "jwk" }) as JWK),
    alg: options?.cnfAlg ?? kbAlg,
  };
  const issuerPrivateKey =
    options?.issuerKey ??
    crypto.createPrivateKey({ key: PRIVATE_KEY_JWK as crypto.JsonWebKeyInput["key"], format: "jwk" });

  const evtJwt = await new SignJWT({
    iss: options?.iss ?? ISSUER_ORIGIN,
    iat: now,
    exp: now + 300,
    cnf: { jwk: browserPubJwk },
    email: options?.email ?? DEMO_EMAIL,
    email_verified: options?.emailVerified ?? true,
  })
    .setProtectedHeader({ alg: evtAlg, kid: options?.issuerKid ?? PRIVATE_KEY_JWK.kid, typ: "evt+jwt" })
    .sign(issuerPrivateKey);

  const issuanceToken = `${evtJwt}~`;
  const sdHash = crypto.createHash("sha256").update(issuanceToken, "utf8").digest("base64url");

  const kbJwt = await new SignJWT({
    aud: options?.kbAudience ?? RP_ORIGIN,
    nonce: options?.kbNonce ?? VALID_NONCE,
    iat: now,
    sd_hash: sdHash,
  })
    .setProtectedHeader({ alg: kbAlg, typ: "kb+jwt" })
    .sign(browserKeys.privateKey);

  return `${issuanceToken}${kbJwt}`;
}

function resolveFetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function createMockFetch(overrides?: {
  metadata?: Record<string, unknown>;
  jwks?: { keys: Array<JWK & { kid?: string; alg?: string }> };
}): typeof fetch {
  const metadata = overrides?.metadata ?? {
    issuer: ISSUER_ORIGIN,
    issuance_endpoint: `${ISSUER_ORIGIN}/made/email-provider/issuance`,
    jwks_uri: `${ISSUER_ORIGIN}/made/email-provider/jwks`,
  };
  const jwks = overrides?.jwks ?? { keys: PUBLIC_JWKS as Array<JWK & { kid?: string; alg?: string }> };

  return (async (input: Parameters<typeof fetch>[0]) => {
    const url = resolveFetchUrl(input);
    if (url.endsWith("/.well-known/email-verification")) {
      return new Response(JSON.stringify(metadata), { status: 200 });
    }
    if (url.endsWith("/jwks")) {
      return new Response(JSON.stringify(jwks), { status: 200 });
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;
}

describe("verifyEmailSubmission", () => {
  test("exports a non-empty Origin Trial header value", () => {
    expect(EVP_ORIGIN_TRIAL_HEADER.length).toBeGreaterThan(20);
  });

  test("completes all 6 verification steps for a valid EVT + KB-JWT presentation", async () => {
    const rawToken = await createSignedEvtPresentation();
    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });

    expect(outcome.errorMsg).toBe("");
    expect(outcome.result?.email).toBe(DEMO_EMAIL);
    expect(outcome.result?.kb.aud).toBe(RP_ORIGIN);
    expect(outcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "success",
      "success",
    ]);
  });

  test("fails Step 1 when token is malformed or missing KB-JWT", async () => {
    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: "not-a-valid-token",
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
    });

    expect(outcome.result).toBeNull();
    expect(outcome.errorMsg).toMatch(/Invalid token format/i);
    expect(outcome.trace[0].status).toBe("failed");
    expect(outcome.trace.slice(1).every((s) => s.status === "pending")).toBe(true);
  });

  test("fails Step 2 when session nonce is missing or email mismatches", async () => {
    const rawToken = await createSignedEvtPresentation();
    const missingNonce = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken,
      expectedNonce: undefined,
      expectedAudience: RP_ORIGIN,
    });
    expect(missingNonce.result).toBeNull();
    expect(missingNonce.errorMsg).toMatch(/nonce/i);
    expect(missingNonce.trace[0].status).toBe("success");
    expect(missingNonce.trace[1].status).toBe("failed");

    const mismatch = await verifyEmailSubmission({
      submittedEmail: "other@rowan.fyi",
      rawToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
    });
    expect(mismatch.result).toBeNull();
    expect(mismatch.errorMsg).toMatch(/Email mismatch/i);
    expect(mismatch.trace[1].status).toBe("failed");
  });

  test("fails Step 3 when DNS TXT record does not authorize the issuer", async () => {
    const rawToken = await createSignedEvtPresentation();
    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [["iss=other-issuer.example"]],
      fetchFn: createMockFetch(),
    });

    expect(outcome.result).toBeNull();
    expect(outcome.errorMsg).toMatch(/not authoritative/i);
    expect(outcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "failed",
      "pending",
      "pending",
      "pending",
    ]);
  });

  test("fails Step 4 when discovery metadata issuer mismatches EVT iss", async () => {
    const rawToken = await createSignedEvtPresentation();
    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({
        metadata: {
          issuer: "https://impersonator.example",
          jwks_uri: `${ISSUER_ORIGIN}/made/email-provider/jwks`,
        },
      }),
    });

    expect(outcome.result).toBeNull();
    expect(outcome.errorMsg).toMatch(/Issuer metadata validation failed/i);
    expect(outcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "failed",
      "pending",
      "pending",
    ]);
  });

  test("attributes issuer signature failures to Step 5 and KB-JWT nonce failures to Step 6", async () => {
    const wrongIssuerKey = crypto.generateKeyPairSync("ed25519").privateKey;
    const badSigToken = await createSignedEvtPresentation({ issuerKey: wrongIssuerKey });
    const badSigOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: badSigToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });

    expect(badSigOutcome.result).toBeNull();
    expect(badSigOutcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "failed",
      "pending",
    ]);

    const badNonceToken = await createSignedEvtPresentation({ kbNonce: "wrong-nonce" });
    const badNonceOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: badNonceToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });

    expect(badNonceOutcome.result).toBeNull();
    expect(badNonceOutcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "success",
      "failed",
    ]);
  });

  const sharedRsaKeyPair = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });

  test.each([...ALLOWED_ASYMMETRIC_ALGS])("completes all 6 verification steps for %s EVT + KB-JWT", async (alg) => {
    const isRsa = alg.startsWith("RS") || alg.startsWith("PS");
    const issuerKeys = isRsa ? sharedRsaKeyPair : generateKeyPairForAlg(alg);
    const browserKeys = isRsa ? sharedRsaKeyPair : generateKeyPairForAlg(alg);
    const issuerKid = `test-${alg}`;
    const issuerPubJwk = {
      ...(issuerKeys.publicKey.export({ format: "jwk" }) as JWK),
      alg,
      kid: issuerKid,
    };

    const rawToken = await createSignedEvtPresentation({
      issuerKey: issuerKeys.privateKey,
      issuerKid,
      evtAlg: alg,
      browserKeyPair: browserKeys,
      cnfAlg: alg,
      kbAlg: alg,
    });

    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [issuerPubJwk] } }),
    });

    expect(outcome.errorMsg).toBe("");
    expect(outcome.result?.email).toBe(DEMO_EMAIL);
    expect(outcome.result?.alg).toBe(alg);
    expect(outcome.result?.tokenBytes).toBe(Buffer.byteLength(rawToken, "utf8"));
    if (alg.startsWith("ML-DSA-")) {
      expect(outcome.result?.kty).toBe("AKP");
      expect(outcome.result?.tokenBytes).toBeGreaterThan(8500);
    }
    expect(outcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "success",
      "success",
    ]);
  });

  test("rejects EVT and KB-JWT algorithm mismatch while allowing EdDSA <-> Ed25519 normalization", async () => {
    // Valid ES256 EVT paired with valid Ed25519 KB-JWT -> must fail Step 6
    const es256IssuerKey = crypto.createPrivateKey({
      key: ES256_PRIVATE_KEY_JWK as crypto.JsonWebKeyInput["key"],
      format: "jwk",
    });
    const mismatchedToken = await createSignedEvtPresentation({
      issuerKey: es256IssuerKey,
      issuerKid: ES256_PUBLIC_KEY_JWK.kid,
      evtAlg: "ES256",
      browserKeyPair: generateKeyPairForAlg("Ed25519"),
      cnfAlg: "Ed25519",
      kbAlg: "Ed25519",
    });
    const mismatchOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: mismatchedToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });
    expect(mismatchOutcome.result).toBeNull();
    expect(mismatchOutcome.errorMsg).toMatch(/Algorithm mismatch/i);
    expect(mismatchOutcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "success",
      "failed",
    ]);

    // Valid ML-DSA-44 EVT paired with valid ML-DSA-65 KB-JWT -> must fail Step 6
    const mlDsa44Issuer = generateKeyPairForAlg("ML-DSA-44");
    const mlDsa65Browser = generateKeyPairForAlg("ML-DSA-65");
    const mlDsa44IssuerJwk = {
      ...(mlDsa44Issuer.publicKey.export({ format: "jwk" }) as JWK),
      kid: "mldsa44-issuer",
    };
    const pqcMismatchToken = await createSignedEvtPresentation({
      issuerKey: mlDsa44Issuer.privateKey,
      issuerKid: "mldsa44-issuer",
      evtAlg: "ML-DSA-44",
      browserKeyPair: mlDsa65Browser,
      cnfAlg: "ML-DSA-65",
      kbAlg: "ML-DSA-65",
    });
    const pqcMismatchOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: pqcMismatchToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [mlDsa44IssuerJwk] } }),
    });
    expect(pqcMismatchOutcome.result).toBeNull();
    expect(pqcMismatchOutcome.errorMsg).toMatch(/Algorithm mismatch/i);
    expect(pqcMismatchOutcome.trace[4].status).toBe("success");
    expect(pqcMismatchOutcome.trace[5].status).toBe("failed");

    // Legacy EdDSA EVT paired with Ed25519 KB-JWT -> must succeed
    const edInteropToken = await createSignedEvtPresentation({
      evtAlg: "EdDSA",
      cnfAlg: "Ed25519",
      kbAlg: "Ed25519",
    });
    const edInteropOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: edInteropToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });
    expect(edInteropOutcome.errorMsg).toBe("");
    expect(edInteropOutcome.result?.email).toBe(DEMO_EMAIL);
  });

  test("enforces token size limit and supports large AKP JWKS payloads", async () => {
    const oversizedOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: "a".repeat(MAX_RAW_TOKEN_BYTES + 1),
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
    });
    expect(oversizedOutcome.result).toBeNull();
    expect(oversizedOutcome.errorMsg).toMatch(/exceeds maximum allowed size/i);
    expect(oversizedOutcome.trace[0].status).toBe("failed");

    // Simulate a large (~80 KB) JWKS response with multiple ML-DSA-87 keys plus the active ML-DSA-44 key
    const mlDsa44Keys = generateKeyPairForAlg("ML-DSA-44");
    const activePubJwk = {
      ...(mlDsa44Keys.publicKey.export({ format: "jwk" }) as JWK),
      kid: "active-mldsa44",
    };
    const fillerPubJwk = generateKeyPairForAlg("ML-DSA-87").publicKey.export({ format: "jwk" }) as JWK;
    const manyKeys = Array.from({ length: 24 }, (_, idx) => ({
      ...fillerPubJwk,
      kid: `rotated-mldsa87-${idx}`,
    }));
    manyKeys.push(activePubJwk);
    expect(Buffer.byteLength(JSON.stringify({ keys: manyKeys }), "utf8")).toBeGreaterThan(70000);

    const rawToken = await createSignedEvtPresentation({
      issuerKey: mlDsa44Keys.privateKey,
      issuerKid: "active-mldsa44",
      evtAlg: "ML-DSA-44",
      browserKeyPair: generateKeyPairForAlg("ML-DSA-44"),
      cnfAlg: "ML-DSA-44",
      kbAlg: "ML-DSA-44",
    });
    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: manyKeys } }),
    });
    expect(outcome.errorMsg).toBe("");
    expect(outcome.result?.alg).toBe("ML-DSA-44");
  });

  test("rejects AKP JWK missing alg parameter", async () => {
    const mlDsa44Keys = generateKeyPairForAlg("ML-DSA-44");
    const rawPubJwk = mlDsa44Keys.publicKey.export({ format: "jwk" }) as JWK & { pub: string };
    const jwkWithoutAlg = { kty: "AKP", pub: rawPubJwk.pub, kid: "akp-no-alg" };
    const rawToken = await createSignedEvtPresentation({
      issuerKey: mlDsa44Keys.privateKey,
      issuerKid: "akp-no-alg",
      evtAlg: "ML-DSA-44",
      browserKeyPair: generateKeyPairForAlg("ML-DSA-44"),
      cnfAlg: "ML-DSA-44",
      kbAlg: "ML-DSA-44",
    });
    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [jwkWithoutAlg] } }),
    });
    expect(outcome.result).toBeNull();
    expect(outcome.trace[4].status).toBe("failed");
  });

  test("rejects JWK alg mismatch against JWT header alg in Step 5 and Step 6", async () => {
    const rsaPubJwk = {
      ...(sharedRsaKeyPair.publicKey.export({ format: "jwk" }) as JWK),
      alg: "RS256",
      kid: "rsa-key-1",
    };

    const mismatchedEvtToken = await createSignedEvtPresentation({
      issuerKey: sharedRsaKeyPair.privateKey,
      issuerKid: "rsa-key-1",
      evtAlg: "PS256",
    });

    const step5Outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: mismatchedEvtToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [rsaPubJwk] } }),
    });

    expect(step5Outcome.result).toBeNull();
    expect(step5Outcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "failed",
      "pending",
    ]);

    const mismatchedKbToken = await createSignedEvtPresentation({
      issuerKey: crypto.createPrivateKey({ key: PRIVATE_KEY_JWK as crypto.JsonWebKeyInput["key"], format: "jwk" }),
      issuerKid: PUBLIC_KEY_JWK.kid,
      evtAlg: "Ed25519",
      browserKeyPair: sharedRsaKeyPair,
      cnfAlg: "RS256",
      kbAlg: "PS256",
    });

    const step6Outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: mismatchedKbToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });

    expect(step6Outcome.result).toBeNull();
    expect(step6Outcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "success",
      "failed",
    ]);
  });
  test("enforces page-specific allowedAlgs policies (classic vs PQC) and custom nonceCookieName", async () => {
    const mlDsa44Keys = generateKeyPairForAlg("ML-DSA-44");
    const mlDsa44Jwk = { ...(mlDsa44Keys.publicKey.export({ format: "jwk" }) as JWK), kid: "mldsa44-k" };
    const mlDsa44Token = await createSignedEvtPresentation({
      issuerKey: mlDsa44Keys.privateKey,
      issuerKid: "mldsa44-k",
      evtAlg: "ML-DSA-44",
      browserKeyPair: generateKeyPairForAlg("ML-DSA-44"),
      cnfAlg: "ML-DSA-44",
      kbAlg: "ML-DSA-44",
    });

    const mlDsa65Keys = generateKeyPairForAlg("ML-DSA-65");
    const mlDsa65Jwk = { ...(mlDsa65Keys.publicKey.export({ format: "jwk" }) as JWK), kid: "mldsa65-k" };
    const mlDsa65Token = await createSignedEvtPresentation({
      issuerKey: mlDsa65Keys.privateKey,
      issuerKid: "mldsa65-k",
      evtAlg: "ML-DSA-65",
      browserKeyPair: generateKeyPairForAlg("ML-DSA-65"),
      cnfAlg: "ML-DSA-65",
      kbAlg: "ML-DSA-65",
    });

    const mlDsa87Keys = generateKeyPairForAlg("ML-DSA-87");
    const mlDsa87Jwk = { ...(mlDsa87Keys.publicKey.export({ format: "jwk" }) as JWK), kid: "mldsa87-k" };
    const mlDsa87Token = await createSignedEvtPresentation({
      issuerKey: mlDsa87Keys.privateKey,
      issuerKid: "mldsa87-k",
      evtAlg: "ML-DSA-87",
      browserKeyPair: generateKeyPairForAlg("ML-DSA-87"),
      cnfAlg: "ML-DSA-87",
      kbAlg: "ML-DSA-87",
    });

    const edToken = await createSignedEvtPresentation({ evtAlg: "Ed25519", cnfAlg: "Ed25519", kbAlg: "Ed25519" });

    // Classic allowlist rejects ML-DSA-44 at Step 5 while accepting classical Ed25519
    const classicRejectsPqc = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: mlDsa44Token,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      allowedAlgs: CLASSICAL_ALLOWED_ALGS,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [mlDsa44Jwk] } }),
    });
    expect(classicRejectsPqc.result).toBeNull();
    expect(classicRejectsPqc.trace[4].status).toBe("failed");

    const classicAcceptsEd = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: edToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      allowedAlgs: CLASSICAL_ALLOWED_ALGS,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });
    expect(classicAcceptsEd.errorMsg).toBe("");
    expect(classicAcceptsEd.result?.alg).toBe("Ed25519");

    // PQC allowlist accepts ML-DSA-44, ML-DSA-65, and classical fallbacks while rejecting unadvertised ML-DSA-87
    const pqcAccepts44 = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: mlDsa44Token,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      allowedAlgs: PQC_ALLOWED_ALGS,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [mlDsa44Jwk] } }),
    });
    expect(pqcAccepts44.errorMsg).toBe("");
    expect(pqcAccepts44.result?.alg).toBe("ML-DSA-44");

    const pqcAccepts65 = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: mlDsa65Token,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      allowedAlgs: PQC_ALLOWED_ALGS,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [mlDsa65Jwk] } }),
    });
    expect(pqcAccepts65.errorMsg).toBe("");
    expect(pqcAccepts65.result?.alg).toBe("ML-DSA-65");

    const pqcAcceptsEd = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: edToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      allowedAlgs: PQC_ALLOWED_ALGS,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });
    expect(pqcAcceptsEd.errorMsg).toBe("");
    expect(pqcAcceptsEd.result?.alg).toBe("Ed25519");

    const pqcRejects87 = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: mlDsa87Token,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      allowedAlgs: PQC_ALLOWED_ALGS,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [mlDsa87Jwk] } }),
    });
    expect(pqcRejects87.result).toBeNull();
    expect(pqcRejects87.trace[4].status).toBe("failed");

    // Custom nonceCookieName is reflected in missing-nonce error
    const missingPqcNonce = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: mlDsa44Token,
      expectedNonce: undefined,
      nonceCookieName: "evp_rp_pqc_nonce",
      expectedAudience: RP_ORIGIN,
      allowedAlgs: PQC_ALLOWED_ALGS,
    });
    expect(missingPqcNonce.errorMsg).toContain("evp_rp_pqc_nonce");
  });
});
