import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import { describe, expect, test } from "vitest";
import { createRequest } from "astro/app/node";
import { SignJWT, type JWK } from "jose";
import astroConfig from "../../../../astro.config.mjs";
import { generateKeyPairForAlg, resolveFetchUrl, signJwt } from "../email-provider/_test-helpers";
import { detectChromeEvpSupport } from "./_evp-client";
import {
  ALLOWED_ASYMMETRIC_ALGS,
  createPinnedFetch,
  EVP_ORIGIN_TRIAL_HEADER,
  isBareOrigin,
  isPublicIpAddress,
  isSafeIssuerUrl,
  isValidDnsIssuerDomain,
  MAX_JWKS_KEYS,
  MAX_RAW_TOKEN_BYTES,
  PQC_ALLOWED_ALGS,
  readBoundedJson,
  sdJwtHasher,
  verifyEmailSubmission,
  verifyEvtAndKbJwt,
} from "./_verifier";

const ISSUER_ORIGIN = "https://rowan.fyi";
const DISCOVERY_URL = `${ISSUER_ORIGIN}/.well-known/email-verification`;
const RP_ORIGIN = "https://rp.example";
const DEMO_EMAIL = "demo@rowan.fyi";
const VALID_NONCE = "test-session-nonce-123";
const VALID_DNS_RECORD = "iss=rowan.fyi";

// Ephemeral issuer keys owned strictly by this test suite (never importing provider private keys)
const DEFAULT_ISSUER_ED25519 = generateKeyPairForAlg("Ed25519");
const DEFAULT_ISSUER_ED25519_KID = "test-issuer-ed25519";
const DEFAULT_ISSUER_ED25519_JWK: JWK & { kid: string } = {
  ...(DEFAULT_ISSUER_ED25519.publicKey.export({ format: "jwk" }) as JWK),
  kid: DEFAULT_ISSUER_ED25519_KID,
};

const DEFAULT_ISSUER_ES256 = generateKeyPairForAlg("ES256");
const DEFAULT_ISSUER_ES256_KID = "test-issuer-es256";
const DEFAULT_ISSUER_ES256_JWK: JWK & { kid: string } = {
  ...(DEFAULT_ISSUER_ES256.publicKey.export({ format: "jwk" }) as JWK),
  alg: "ES256",
  kid: DEFAULT_ISSUER_ES256_KID,
};

const DEFAULT_JWKS_KEYS: Array<JWK & { kid?: string; alg?: string }> = [
  DEFAULT_ISSUER_ED25519_JWK,
  DEFAULT_ISSUER_ES256_JWK,
];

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
  extraDisclosures?: string[];
}): Promise<string> {
  const now = Math.floor(Date.now() / 1000);
  const evtAlg = options?.evtAlg ?? "Ed25519";
  const kbAlg = options?.kbAlg ?? "Ed25519";
  const browserKeys = options?.browserKeyPair ?? crypto.generateKeyPairSync("ed25519");
  const browserPubJwk = {
    ...(browserKeys.publicKey.export({ format: "jwk" }) as JWK),
    alg: options?.cnfAlg ?? kbAlg,
  };
  const issuerPrivateKey = options?.issuerKey ?? DEFAULT_ISSUER_ED25519.privateKey;

  const evtJwt = await new SignJWT({
    iss: options?.iss ?? ISSUER_ORIGIN,
    iat: now,
    exp: now + 300,
    cnf: { jwk: browserPubJwk },
    email: options?.email ?? DEMO_EMAIL,
    email_verified: options?.emailVerified ?? true,
  })
    .setProtectedHeader({ alg: evtAlg, kid: options?.issuerKid ?? DEFAULT_ISSUER_ED25519_KID, typ: "evt+jwt" })
    .sign(issuerPrivateKey);

  const disclosurePart = options?.extraDisclosures?.length ? `${options.extraDisclosures.join("~")}~` : "";
  const issuanceToken = `${evtJwt}~${disclosurePart}`;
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

function createMockFetch(overrides?: { metadata?: unknown; jwks?: unknown }): typeof fetch {
  const metadata =
    overrides && "metadata" in overrides
      ? overrides.metadata
      : {
          issuer: ISSUER_ORIGIN,
          issuance_endpoint: `${ISSUER_ORIGIN}/made/email-provider/issuance`,
          jwks_uri: `${ISSUER_ORIGIN}/made/email-provider/jwks`,
        };
  const jwks = overrides && "jwks" in overrides ? overrides.jwks : { keys: DEFAULT_JWKS_KEYS };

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

describe("SSRF, DNS, IP-pinning, and bounded JSON helpers", () => {
  test("enforces bare origins, canonical DNS issuer domains, and production HTTPS port 443 bounds", () => {
    const ipv4Loopback = [127, 0, 0, 1].join(".");
    const ipv4LinkLocal = [169, 254, 169, 254].join(".");
    const ipv4Public = [8, 8, 8, 8].join(".");

    expect(isBareOrigin(ISSUER_ORIGIN)).toBe(true);
    expect(isBareOrigin(`${ISSUER_ORIGIN}/`)).toBe(false);
    expect(isBareOrigin(`${ISSUER_ORIGIN}/path`)).toBe(false);
    expect(isBareOrigin("https://user:pass@rowan.fyi")).toBe(false);

    expect(isValidDnsIssuerDomain("rowan.fyi")).toBe(true);
    expect(isValidDnsIssuerDomain("accounts.google.com")).toBe(true);
    expect(isValidDnsIssuerDomain(ISSUER_ORIGIN)).toBe(false);
    expect(isValidDnsIssuerDomain("Rowan.fyi")).toBe(false);
    expect(isValidDnsIssuerDomain("rowan.fyi:8443")).toBe(false);
    expect(isValidDnsIssuerDomain("rowan.fyi/path")).toBe(false);
    expect(isValidDnsIssuerDomain(ipv4Loopback)).toBe(false);
    expect(isValidDnsIssuerDomain("localhost")).toBe(false);

    expect(isSafeIssuerUrl(DISCOVERY_URL, true)).toBe(true);
    expect(isSafeIssuerUrl("https://rowan.fyi:443/.well-known/email-verification", true)).toBe(true);
    expect(isSafeIssuerUrl("https://rowan.fyi:8443/.well-known/email-verification", true)).toBe(false);
    expect(isSafeIssuerUrl("http://localhost:4321/.well-known/email-verification", true)).toBe(false);
    expect(isSafeIssuerUrl("http://localhost:4321/.well-known/email-verification", false)).toBe(true);
    expect(isSafeIssuerUrl(`https://${ipv4LinkLocal}/latest/meta-data/`, true)).toBe(false);
    expect(isSafeIssuerUrl(`https://${ipv4Public}/.well-known/email-verification`, true)).toBe(false);
    expect(isSafeIssuerUrl("https://[::1]/.well-known/email-verification", true)).toBe(false);
    expect(isSafeIssuerUrl("https://service.internal/.well-known/email-verification", true)).toBe(false);
  });

  test("isPublicIpAddress blocks all non-public IPv4/IPv6 ranges and IPv4-mapped IPv6 addresses", () => {
    const v4 = (...octets: number[]) => octets.join(".");
    const v6 = (...parts: string[]) => parts.join(":");
    const blockedIps = [
      v4(0, 0, 0, 0),
      v4(10, 0, 0, 1),
      v4(100, 64, 0, 1),
      v4(127, 0, 0, 1),
      v4(127, 255, 255, 254),
      v4(169, 254, 169, 254),
      v4(172, 16, 0, 1),
      v4(172, 31, 255, 254),
      v4(192, 168, 1, 1),
      v4(192, 0, 2, 1),
      v4(198, 18, 0, 1),
      v4(224, 0, 0, 1),
      v4(255, 255, 255, 255),
      "::",
      "::1",
      v6("fc00", "", "1"),
      v6("fd12", "3456", "789a", "", "1"),
      v6("fe80", "", "1"),
      `${v6("fe80", "", "1")}%eth0`,
      v6("ff02", "", "1"),
      v6("2001", "db8", "", "1"),
      `::ffff:${v4(127, 0, 0, 1)}`,
      `::ffff:${v4(169, 254, 169, 254)}`,
      `::ffff:${v4(10, 0, 0, 5)}`,
      v6("", "ffff", "7f00", "1"),
      `${v6("64", "ff9b", "")}:${v4(127, 0, 0, 1)}`,
      "not-an-ip",
    ];
    for (const ip of blockedIps) {
      expect(isPublicIpAddress(ip), `expected ${ip} to be blocked`).toBe(false);
    }

    const publicIps = [
      v4(93, 184, 216, 34),
      v4(1, 1, 1, 1),
      v4(8, 8, 8, 8),
      v6("2606", "2800", "220", "1", "248", "1893", "25c8", "1946"),
      v6("2001", "4860", "4860", "", "8888"),
    ];
    for (const ip of publicIps) {
      expect(isPublicIpAddress(ip), `expected ${ip} to be allowed`).toBe(true);
    }
  });

  test("createPinnedFetch rejects DNS answers containing private/metadata IPs or non-default ports before connecting", async () => {
    const metadataIp = [169, 254, 169, 254].join(".");
    const examplePublicIp = [93, 184, 216, 34].join(".");
    const mappedLoopback = `::ffff:${[127, 0, 0, 1].join(".")}`;

    const privateLookup = createPinnedFetch({
      isProd: true,
      lookupFn: async () => [{ address: metadataIp, family: 4 }],
    });
    await expect(privateLookup("https://rebind.example/.well-known/email-verification")).rejects.toThrow(
      /non-public IP address/i,
    );

    const mixedLookup = createPinnedFetch({
      isProd: true,
      lookupFn: async () => [
        { address: examplePublicIp, family: 4 },
        { address: mappedLoopback, family: 6 },
      ],
    });
    await expect(mixedLookup("https://dual-record.example/.well-known/email-verification")).rejects.toThrow(
      /non-public IP address/i,
    );

    await expect(privateLookup("https://rebind.example:8443/jwks")).rejects.toThrow(/Unsafe or invalid issuer URL/i);
  });

  test("readBoundedJson streams chunks and cancels immediately without buffering unbounded bodies", async () => {
    const okRes = new Response(JSON.stringify({ issuer: ISSUER_ORIGIN }), { status: 200 });
    await expect(readBoundedJson(okRes, DISCOVERY_URL, 1024)).resolves.toEqual({ issuer: ISSUER_ORIGIN });

    let pulls = 0;
    let cancelled = false;
    const chunkedBomb = new ReadableStream<Uint8Array>({
      pull(controller) {
        pulls += 1;
        controller.enqueue(new Uint8Array(600).fill(97));
      },
      cancel() {
        cancelled = true;
      },
    });
    // No Content-Length header (chunked transfer encoding simulation)
    const bombResponse = new Response(chunkedBomb, { status: 200 });

    await expect(readBoundedJson(bombResponse, DISCOVERY_URL, 1024)).rejects.toThrow(/exceeds maximum allowed size/i);
    expect(cancelled).toBe(true);
    expect(pulls).toBeLessThanOrEqual(2);
  });

  test("sdJwtHasher allowlists sha-256, sha-384, sha-512 and rejects unsupported algorithms cleanly", () => {
    expect(sdJwtHasher("hello", "sha-256")).toHaveLength(32);
    expect(sdJwtHasher("hello", "sha-384")).toHaveLength(48);
    expect(sdJwtHasher("hello", "sha-512")).toHaveLength(64);
    expect(() => sdJwtHasher("hello", "blake2b-256")).toThrow(/Unsupported disclosure hash algorithm/i);
    expect(() => sdJwtHasher("hello", "k12-256")).toThrow(/Unsupported disclosure hash algorithm/i);
  });
});

describe("verifyEvtAndKbJwt strict cryptographic & claim checks", () => {
  test("validates standard time, nonce, audience, signature, sd_hash, alg, issuer, typ, and key-use constraints", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const { privateKey: attackerPrivateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;

    const buildAndVerify = async (
      evtOverrides: Record<string, unknown> = {},
      kbOverrides: Record<string, unknown> = {},
      options: {
        expectedIssuer?: string;
        expectedEmail?: string;
        expectedNonce?: string;
        expectedAudience?: string;
        clockSkewSeconds?: number;
        kbSigningKey?: crypto.KeyObject;
        evtSigningKey?: crypto.KeyObject;
        evtAlg?: string;
        evtTyp?: string;
        kbAlg?: string;
        omitKbJwt?: boolean;
        jwksKeys?: Array<JWK & { kid?: string; alg?: string }>;
      } = {},
    ) => {
      const now = Math.floor(Date.now() / 1000);
      const evtJwt = await signJwt(
        {
          iss: ISSUER_ORIGIN,
          iat: now,
          exp: now + 300,
          cnf: { jwk: browserPublicKeyJwk },
          email: DEMO_EMAIL,
          email_verified: true,
          ...evtOverrides,
        },
        {
          alg: options.evtAlg ?? "EdDSA",
          kid: DEFAULT_ISSUER_ED25519_KID,
          typ: options.evtTyp ?? "evt+jwt",
        },
        options.evtSigningKey ?? DEFAULT_ISSUER_ED25519.privateKey,
      );

      const sdJwtPortion = `${evtJwt}~`;
      const calculatedHash = crypto.createHash("sha256").update(sdJwtPortion).digest("base64url");
      const kbJwt = options.omitKbJwt
        ? ""
        : await signJwt(
            {
              aud: ISSUER_ORIGIN,
              nonce: "demo-nonce",
              iat: now,
              sd_hash: calculatedHash,
              ...kbOverrides,
            },
            { alg: options.kbAlg ?? "Ed25519", typ: "kb+jwt" },
            options.kbSigningKey ?? privateKey,
          );

      const verified = await verifyEvtAndKbJwt({
        rawToken: `${sdJwtPortion}${kbJwt}`,
        jwksKeys: options.jwksKeys ?? [DEFAULT_ISSUER_ED25519_JWK],
        expectedIssuer: options.expectedIssuer ?? ISSUER_ORIGIN,
        expectedEmail: options.expectedEmail,
        expectedNonce: options.expectedNonce ?? "demo-nonce",
        expectedAudience: options.expectedAudience ?? ISSUER_ORIGIN,
        clockSkewSeconds: options.clockSkewSeconds,
      });

      return verified.payload as { exp?: number; iat?: number; email?: string };
    };

    expect((await buildAndVerify()).email).toBe(DEMO_EMAIL);
    expect((await buildAndVerify({ exp: undefined })).exp).toBeUndefined();

    // Expiry & freshness
    const now = Math.floor(Date.now() / 1000);
    await expect(buildAndVerify({ iat: now - 100, exp: now - 10 }, {}, { clockSkewSeconds: 0 })).rejects.toThrow(
      "expired",
    );
    await expect(buildAndVerify({ iat: now - 100, exp: now - 10 })).resolves.toMatchObject({ email: DEMO_EMAIL });
    await expect(buildAndVerify({ iat: now - 200, exp: now - 120 })).rejects.toThrow("expired");
    await expect(buildAndVerify({ iat: now - 600, exp: now + 100 })).rejects.toThrow("JWT is too old");
    await expect(buildAndVerify({ iat: now + 120 })).rejects.toThrow(/not yet valid/i);
    await expect(buildAndVerify({}, { iat: now - 600 })).rejects.toThrow("Key Binding JWT is too old");

    // cnf.jwk constraints & Ed25519 <-> EdDSA interop
    await expect(buildAndVerify({ cnf: { jwk: { ...browserPublicKeyJwk, alg: "ES256" } } })).rejects.toThrow(
      /Invalid JWT Signature/i,
    );
    await expect(
      buildAndVerify({ cnf: { jwk: { ...browserPublicKeyJwk, crv: "Ed448", alg: "EdDSA" } } }),
    ).rejects.toThrow(/Invalid JWT Signature/i);
    await expect(
      buildAndVerify({ cnf: { jwk: { ...browserPublicKeyJwk, alg: "EdDSA" } } }, {}, { kbAlg: "Ed25519" }),
    ).resolves.toMatchObject({ email: DEMO_EMAIL });
    await expect(
      buildAndVerify({ cnf: { jwk: { ...browserPublicKeyJwk, alg: "Ed25519" } } }, {}, { kbAlg: "EdDSA" }),
    ).resolves.toMatchObject({ email: DEMO_EMAIL });

    // Nonce, audience, holder key, sd_hash, missing KB-JWT, disallowed symmetric algs, issuer, typ
    await expect(buildAndVerify({}, {}, { expectedNonce: "wrong-nonce" })).rejects.toThrow(/Invalid Nonce/i);
    await expect(buildAndVerify({}, {}, { expectedAudience: "https://evil.example" })).rejects.toThrow(
      /Invalid Key Binding audience/i,
    );
    await expect(buildAndVerify({}, {}, { kbSigningKey: attackerPrivateKey })).rejects.toThrow(
      /Invalid JWT Signature/i,
    );
    await expect(buildAndVerify({}, { sd_hash: "AAAAAAAAAAAAAAAA" })).rejects.toThrow(/Invalid sd_hash/i);
    await expect(buildAndVerify({}, {}, { omitKbJwt: true })).rejects.toThrow(/Key Binding JWT/i);
    await expect(
      buildAndVerify({}, {}, { evtAlg: "HS256", evtSigningKey: crypto.createSecretKey(Buffer.alloc(32)) }),
    ).rejects.toThrow(/Disallowed alg HS256/i);
    await expect(
      buildAndVerify({}, {}, { kbAlg: "HS256", kbSigningKey: crypto.createSecretKey(Buffer.alloc(32)) }),
    ).rejects.toThrow(/Disallowed Key Binding alg HS256/i);
    await expect(buildAndVerify({}, {}, { expectedIssuer: "https://other.example" })).rejects.toThrow(
      /Invalid issuer/i,
    );
    await expect(buildAndVerify({}, {}, { evtTyp: "jwt" })).rejects.toThrow(/Invalid JWT Signature/i);

    // Rejects JWKS keys marked use: "enc" or key_ops without "verify"
    await expect(buildAndVerify({}, {}, { jwksKeys: [{ ...DEFAULT_ISSUER_ED25519_JWK, use: "enc" }] })).rejects.toThrow(
      /Invalid JWT Signature/i,
    );
    await expect(
      buildAndVerify({}, {}, { jwksKeys: [{ ...DEFAULT_ISSUER_ED25519_JWK, key_ops: ["encrypt"] }] }),
    ).rejects.toThrow(/Invalid JWT Signature/i);
    await expect(
      buildAndVerify({}, {}, { jwksKeys: [{ ...DEFAULT_ISSUER_ED25519_JWK, use: "sig", key_ops: ["verify"] }] }),
    ).resolves.toMatchObject({ email: DEMO_EMAIL });

    // Enforces email & email_verified === true directly on verified payload
    await expect(buildAndVerify({ email_verified: false })).rejects.toThrow(/email_verified/i);
    await expect(buildAndVerify({}, {}, { expectedEmail: "other@rowan.fyi" })).rejects.toThrow(/Email mismatch/i);
  });

  test("Cloud Run allowedDomains resolves multi-label origins for Step 6 audience verification", async () => {
    const resolveForwardedOrigin = (forwardedHost: string, forwardedProto = "https") => {
      const mockReq = {
        method: "POST",
        url: "/made/email-verification/",
        headers: {
          host: "localhost:8080",
          "x-forwarded-host": forwardedHost,
          "x-forwarded-proto": forwardedProto,
        },
        socket: {},
      } as unknown as IncomingMessage;
      const req = createRequest(mockReq, {
        allowedDomains: astroConfig.security?.allowedDomains,
        port: 8080,
      });
      return new URL(req.url).origin;
    };

    const previewOrigin = "https://pr-84---rowan-fyi-djl63hrafq-ew.a.run.app";
    expect(resolveForwardedOrigin("pr-84---rowan-fyi-djl63hrafq-ew.a.run.app")).toBe(previewOrigin);
    expect(resolveForwardedOrigin("rowan-fyi-315620914732.europe-west1.run.app")).toBe(
      "https://rowan-fyi-315620914732.europe-west1.run.app",
    );
    expect(resolveForwardedOrigin("rowan.fyi")).toBe(ISSUER_ORIGIN);
    expect(resolveForwardedOrigin("evil.example.com")).toBe("http://localhost:8080");
    expect(resolveForwardedOrigin("run.app")).toBe("http://localhost:8080");
    expect(resolveForwardedOrigin("evilrun.app")).toBe("http://localhost:8080");
    expect(resolveForwardedOrigin("pr-84---rowan-fyi-djl63hrafq-ew.a.run.app", "http")).toBe("http://localhost:8080");

    const rawToken = await createSignedEvtPresentation({
      kbAudience: previewOrigin,
      kbNonce: "chrome-preview-nonce",
    });
    const verified = await verifyEvtAndKbJwt({
      rawToken,
      jwksKeys: [DEFAULT_ISSUER_ED25519_JWK],
      expectedNonce: "chrome-preview-nonce",
      expectedAudience: resolveForwardedOrigin("pr-84---rowan-fyi-djl63hrafq-ew.a.run.app"),
    });
    expect(verified.payload.email).toBe(DEMO_EMAIL);
    expect(verified.kbPayload.aud).toBe(previewOrigin);
  });
});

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

  test("supports RFC 9901 selectively-disclosed email and email_verified claims", async () => {
    const browserKeys = generateKeyPairForAlg("Ed25519");
    const browserPubJwk = { ...(browserKeys.publicKey.export({ format: "jwk" }) as JWK), alg: "Ed25519" };

    const emailDisclosure = Buffer.from(JSON.stringify(["salt-email-01", "email", DEMO_EMAIL])).toString("base64url");
    const verifiedDisclosure = Buffer.from(JSON.stringify(["salt-verified-02", "email_verified", true])).toString(
      "base64url",
    );
    const emailDigest = crypto.createHash("sha256").update(emailDisclosure, "ascii").digest("base64url");
    const verifiedDigest = crypto.createHash("sha256").update(verifiedDisclosure, "ascii").digest("base64url");

    const now = Math.floor(Date.now() / 1000);
    const evtJwt = await new SignJWT({
      iss: ISSUER_ORIGIN,
      iat: now,
      exp: now + 300,
      cnf: { jwk: browserPubJwk },
      _sd_alg: "sha-256",
      _sd: [emailDigest, verifiedDigest],
    })
      .setProtectedHeader({ alg: "Ed25519", kid: DEFAULT_ISSUER_ED25519_KID, typ: "evt+jwt" })
      .sign(DEFAULT_ISSUER_ED25519.privateKey);

    const sdJwtPart = `${evtJwt}~${emailDisclosure}~${verifiedDisclosure}~`;
    const sdHash = crypto.createHash("sha256").update(sdJwtPart, "utf8").digest("base64url");
    const kbJwt = await new SignJWT({
      aud: RP_ORIGIN,
      nonce: VALID_NONCE,
      iat: now,
      sd_hash: sdHash,
    })
      .setProtectedHeader({ alg: "Ed25519", typ: "kb+jwt" })
      .sign(browserKeys.privateKey);

    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: `${sdJwtPart}${kbJwt}`,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });

    expect(outcome.errorMsg).toBe("");
    expect(outcome.result?.email).toBe(DEMO_EMAIL);
    expect(outcome.result?.evt.email_verified).toBe(true);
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

  test("rejects multi-@ and malformed email addresses at Step 3 before DNS resolution", async () => {
    let dnsCalled = false;
    for (const badEmail of ["victim@attacker.example@target.org", "no-at-sign", "@rowan.fyi", "user@127.0.0.1"]) {
      const rawToken = await createSignedEvtPresentation({ email: badEmail });
      const outcome = await verifyEmailSubmission({
        submittedEmail: badEmail,
        rawToken,
        expectedNonce: VALID_NONCE,
        expectedAudience: RP_ORIGIN,
        resolveTxt: async () => {
          dnsCalled = true;
          return [[VALID_DNS_RECORD]];
        },
        fetchFn: createMockFetch(),
      });

      expect(outcome.result).toBeNull();
      expect(outcome.errorMsg).toMatch(/Invalid email address format/i);
      expect(outcome.trace.map((s) => s.status)).toEqual([
        "success",
        "success",
        "failed",
        "pending",
        "pending",
        "pending",
      ]);
    }
    expect(dnsCalled).toBe(false);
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

  test("fails Step 4 on invalid metadata shape, empty/mismatched issuer, non-array JWKS keys, or > MAX_JWKS_KEYS", async () => {
    const rawToken = await createSignedEvtPresentation();
    const badFetchCases: Array<{ label: string; fetchFn: typeof fetch; pattern: RegExp }> = [
      {
        label: "mismatched metadata issuer",
        fetchFn: createMockFetch({
          metadata: { issuer: "https://impersonator.example", jwks_uri: `${ISSUER_ORIGIN}/jwks` },
        }),
        pattern: /Issuer metadata validation failed/i,
      },
      {
        label: "empty string metadata issuer",
        fetchFn: createMockFetch({
          metadata: { issuer: "", jwks_uri: `${ISSUER_ORIGIN}/jwks` },
        }),
        pattern: /Issuer metadata validation failed/i,
      },
      {
        label: "non-object metadata JSON (null)",
        fetchFn: createMockFetch({ metadata: null }),
        pattern: /must be a JSON object/i,
      },
      {
        label: "malformed JWKS missing keys array",
        fetchFn: createMockFetch({ jwks: { keys: "not-an-array" } }),
        pattern: /must contain a 'keys' array/i,
      },
      {
        label: "JWKS exceeding MAX_JWKS_KEYS",
        fetchFn: createMockFetch({
          jwks: {
            keys: Array.from({ length: MAX_JWKS_KEYS + 1 }, (_, i) => ({
              ...DEFAULT_ISSUER_ED25519_JWK,
              kid: `k-${i}`,
            })),
          },
        }),
        pattern: /exceeds maximum allowed key count/i,
      },
    ];

    for (const { label, fetchFn, pattern } of badFetchCases) {
      const outcome = await verifyEmailSubmission({
        submittedEmail: DEMO_EMAIL,
        rawToken,
        expectedNonce: VALID_NONCE,
        expectedAudience: RP_ORIGIN,
        resolveTxt: async () => [[VALID_DNS_RECORD]],
        fetchFn,
      });
      expect(outcome.result, label).toBeNull();
      expect(outcome.errorMsg, label).toMatch(pattern);
      expect(
        outcome.trace.map((s) => s.status),
        label,
      ).toEqual(["success", "success", "success", "failed", "pending", "pending"]);
    }
  });

  test("attributes issuer signature AND EVT-level SD-JWT failures to Step 5, and KB-JWT failures to Step 6", async () => {
    // Bad issuer signature -> Step 5 failed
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

    // Valid issuer signature + unreferenced disclosure (EVT-level SD-JWT failure) -> Step 5 failed (NOT Step 6!)
    const unreferencedDisclosure = Buffer.from(JSON.stringify(["salt-extra", "extra", "value"])).toString("base64url");
    const badSdJwtToken = await createSignedEvtPresentation({ extraDisclosures: [unreferencedDisclosure] });
    const badSdJwtOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: badSdJwtToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch(),
    });
    expect(badSdJwtOutcome.result).toBeNull();
    expect(badSdJwtOutcome.trace.map((s) => s.status)).toEqual([
      "success",
      "success",
      "success",
      "success",
      "failed",
      "pending",
    ]);

    // Bad KB-JWT nonce -> Step 5 success, Step 6 failed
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
    const mismatchedToken = await createSignedEvtPresentation({
      issuerKey: DEFAULT_ISSUER_ES256.privateKey,
      issuerKid: DEFAULT_ISSUER_ES256_KID,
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

  test("enforces token size limit and supports large (~68 KB) AKP JWKS payloads up to MAX_JWKS_KEYS", async () => {
    const oversizedOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: "a".repeat(MAX_RAW_TOKEN_BYTES + 1),
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
    });
    expect(oversizedOutcome.result).toBeNull();
    expect(oversizedOutcome.errorMsg).toMatch(/exceeds maximum allowed size/i);
    expect(oversizedOutcome.trace[0].status).toBe("failed");

    const mlDsa44Keys = generateKeyPairForAlg("ML-DSA-44");
    const activePubJwk = {
      ...(mlDsa44Keys.publicKey.export({ format: "jwk" }) as JWK),
      kid: "active-mldsa44",
    };
    const fillerPubJwk = generateKeyPairForAlg("ML-DSA-87").publicKey.export({ format: "jwk" }) as JWK;
    const manyKeys = Array.from({ length: MAX_JWKS_KEYS - 1 }, (_, idx) => ({
      ...fillerPubJwk,
      kid: `rotated-mldsa87-${idx}`,
    }));
    manyKeys.push(activePubJwk);
    expect(Buffer.byteLength(JSON.stringify({ keys: manyKeys }), "utf8")).toBeGreaterThan(65000);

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

  test("rejects AKP JWK missing alg and rejects JWK alg mismatch against JWT header alg", async () => {
    const mlDsa44Keys = generateKeyPairForAlg("ML-DSA-44");
    const rawPubJwk = mlDsa44Keys.publicKey.export({ format: "jwk" }) as JWK & { pub: string };
    const jwkWithoutAlg = { kty: "AKP", pub: rawPubJwk.pub, kid: "akp-no-alg" };
    const akpToken = await createSignedEvtPresentation({
      issuerKey: mlDsa44Keys.privateKey,
      issuerKid: "akp-no-alg",
      evtAlg: "ML-DSA-44",
      browserKeyPair: generateKeyPairForAlg("ML-DSA-44"),
      cnfAlg: "ML-DSA-44",
      kbAlg: "ML-DSA-44",
    });
    const akpOutcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: akpToken,
      expectedNonce: VALID_NONCE,
      expectedAudience: RP_ORIGIN,
      resolveTxt: async () => [[VALID_DNS_RECORD]],
      fetchFn: createMockFetch({ jwks: { keys: [jwkWithoutAlg] } }),
    });
    expect(akpOutcome.result).toBeNull();
    expect(akpOutcome.trace[4].status).toBe("failed");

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
    expect(step5Outcome.trace[4].status).toBe("failed");

    const mismatchedKbToken = await createSignedEvtPresentation({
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
    expect(step6Outcome.trace[4].status).toBe("success");
    expect(step6Outcome.trace[5].status).toBe("failed");
  });

  test("enforces PQC_ALLOWED_ALGS policy and custom nonceCookieName", async () => {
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

describe("detectChromeEvpSupport (_evp-client.ts)", () => {
  test("prefers navigator.userAgentData.brands and checks Chrome 150+ (classic) vs 162+ (pqc)", () => {
    const chrome155 = { brands: [{ brand: "Google Chrome", version: "155" }] };
    const chrome161 = { brands: [{ brand: "Google Chrome", version: "161" }] };
    const chrome162 = { brands: [{ brand: "Google Chrome", version: "162" }] };
    const edge162 = {
      brands: [
        { brand: "Chromium", version: "162" },
        { brand: "Microsoft Edge", version: "162" },
      ],
    };

    expect(detectChromeEvpSupport(chrome155, "", "classic")).toEqual({
      browserLabel: "Chrome 155",
      supportLabel: "supported",
      supportClass: "ua-supported",
    });
    expect(detectChromeEvpSupport(chrome155, "", "pqc").supportClass).toBe("ua-partial");
    expect(detectChromeEvpSupport(chrome161, "", "pqc").supportClass).toBe("ua-partial");
    expect(detectChromeEvpSupport(chrome161, "", "negotiation").supportClass).toBe("ua-partial");
    expect(detectChromeEvpSupport(chrome162, "", "pqc")).toEqual({
      browserLabel: "Chrome 162",
      supportLabel: "supported",
      supportClass: "ua-supported",
    });
    expect(detectChromeEvpSupport(chrome162, "", "negotiation")).toEqual({
      browserLabel: "Chrome 162",
      supportLabel: "supported",
      supportClass: "ua-supported",
    });
    expect(detectChromeEvpSupport(edge162, "", "classic").supportClass).toBe("ua-unsupported");

    // Falls back to userAgent string when userAgentData is absent
    expect(
      detectChromeEvpSupport(
        undefined,
        "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/162.0.0.0 Safari/537.36",
        "pqc",
      ).supportClass,
    ).toBe("ua-supported");
    expect(
      detectChromeEvpSupport(
        undefined,
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 Version/18.0 Safari/605.1.15",
        "classic",
      ).supportClass,
    ).toBe("ua-unsupported");
  });
});
