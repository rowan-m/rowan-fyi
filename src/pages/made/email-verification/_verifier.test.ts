import crypto from "node:crypto";
import { describe, expect, test } from "vitest";
import { SignJWT, type JWK } from "jose";
import { PRIVATE_KEY_JWK, PUBLIC_JWKS, PUBLIC_KEY_JWK } from "../email-provider/_keys";
import { ALLOWED_ASYMMETRIC_ALGS, EVP_ORIGIN_TRIAL_HEADER, verifyEmailSubmission } from "./_verifier";

const ISSUER_ORIGIN = "https://rowan.fyi";
const RP_ORIGIN = "https://rp.example";
const DEMO_EMAIL = "demo@rowan.fyi";
const VALID_NONCE = "test-session-nonce-123";
const VALID_DNS_RECORD = "iss=rowan.fyi";

function generateKeyPairForAlg(alg: string): { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject } {
  switch (alg) {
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
    expect(outcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "success",
      "success",
    ]);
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
});
