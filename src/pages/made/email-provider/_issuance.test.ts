import crypto from "node:crypto";
import { afterEach, describe, expect, test, vi } from "vitest";
import * as jose from "jose";
import { GET as getDiscovery } from "../../.well-known/email-verification";
import { GET as getWebIdentity } from "../../.well-known/web-identity";
import { verifyEmailSubmission } from "../email-verification/_verifier";
import { GET as getIssuance, POST as postIssuance } from "./issuance";
import { GET as getJwks } from "./jwks";
import {
  generateSigningKeysJson,
  getPublicJwks,
  getSigningKeyForAlgorithm,
  PROVIDER_SIGNING_ALGS,
  resetSigningKeyCache,
} from "./_keys";
import {
  createApiContext,
  generateKeyPairForAlg,
  generateSignatureHeaders,
  resolveFetchUrl,
  signJwt,
  verifyJwt,
  type CryptoJwk,
} from "./_test-helpers";

const DEMO_EMAIL = "demo@rowan.fyi";
const SEC_FETCH_DEST_EVP = "email-verification";
const ISSUANCE_PATH = "/made/email-provider/issuance";
const ISSUER_ORIGIN = "https://rowan.fyi";
const ISSUANCE_URL = `${ISSUER_ORIGIN}${ISSUANCE_PATH}`;
const DISCOVERY_URL = `${ISSUER_ORIGIN}/.well-known/email-verification`;
const JWKS_URL = `${ISSUER_ORIGIN}/made/email-provider/jwks`;
const ACTIVE_SESSION_COOKIE = "__session=active";
const CACHE_CONTROL_HEADER = "cache-control";

const PRIVATE_JWK_FIELDS = ["d", "p", "q", "dp", "dq", "qi", "oth", "priv", "k"] as const;

function invokeIssuance(
  headers: HeadersInit,
  body: string,
  options: { url?: string; cookies?: Record<string, string> } = {},
) {
  const targetUrl = options.url ?? ISSUANCE_URL;
  return postIssuance(
    createApiContext(
      new Request(targetUrl, {
        method: "POST",
        headers: new Headers(headers),
        body,
      }),
      { cookies: options.cookies ?? { __session: "active" } },
    ),
  );
}

const endpointFetch = (async (input: Parameters<typeof fetch>[0]) => {
  const targetUrl = resolveFetchUrl(input);
  if (targetUrl.endsWith("/.well-known/email-verification")) {
    return getDiscovery(createApiContext(targetUrl));
  }
  if (targetUrl.endsWith("/made/email-provider/jwks")) {
    return getJwks(createApiContext(targetUrl));
  }
  return new Response("Not Found", { status: 404 });
}) as typeof fetch;

async function runFullProviderToVerifierFlow(
  alg: string,
  options: {
    keyPair?: ReturnType<typeof generateKeyPairForAlg>;
    authority?: string;
    algParam?: string | null;
    secFetchDest?: string;
    signatureKeyHeaderOverride?: string;
    label?: string;
  } = {},
) {
  const keyPair = options.keyPair ?? generateKeyPairForAlg(alg);
  const authority = options.authority ?? "rowan.fyi";
  const origin = `https://${authority}`;
  const browserPublicKeyJwk = keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk;
  const browserPrivateKeyJwk = keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk;
  const body = JSON.stringify({ email: DEMO_EMAIL });

  const headers = await generateSignatureHeaders({
    authority,
    path: ISSUANCE_PATH,
    cookieValue: ACTIVE_SESSION_COOKIE,
    publicKeyJwk: browserPublicKeyJwk,
    privateKeyJwk: browserPrivateKeyJwk,
    algParam: options.algParam === undefined ? alg : options.algParam,
    secFetchDest: options.secFetchDest,
    signatureKeyHeaderOverride: options.signatureKeyHeaderOverride,
    label: options.label,
    body,
  });

  const response = await invokeIssuance(headers, body, { url: `${origin}${ISSUANCE_PATH}` });
  expect(response.status).toBe(200);
  expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("no-store");
  expect(response.headers.get("access-control-allow-origin")).toBeNull();
  expect(response.headers.get("access-control-allow-credentials")).toBeNull();

  const { issuance_token: issuanceToken } = (await response.json()) as { issuance_token: string };
  expect(issuanceToken.endsWith("~")).toBe(true);

  const evtJwt = issuanceToken.split("~")[0];
  const evtHeader = jose.decodeProtectedHeader(evtJwt);
  expect(evtHeader.alg).toBe(alg);

  const now = Math.floor(Date.now() / 1000);
  const sdHash = crypto.createHash("sha256").update(issuanceToken, "utf8").digest("base64url");
  const nonce = `nonce-${alg}-${crypto.randomUUID()}`;
  const kbJwt = await signJwt(
    {
      aud: origin,
      nonce,
      iat: now,
      sd_hash: sdHash,
    },
    { alg, typ: "kb+jwt" },
    keyPair.privateKey,
  );

  const outcome = await verifyEmailSubmission({
    submittedEmail: DEMO_EMAIL,
    rawToken: `${issuanceToken}${kbJwt}`,
    expectedNonce: nonce,
    expectedAudience: origin,
    resolveTxt: async () => [[`iss=${authority}`]],
    fetchFn: endpointFetch,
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

  return { evtHeader, result: outcome.result };
}

describe("EVP signing key management (_keys.ts)", () => {
  const originalEnv = process.env.EVP_SIGNING_KEYS_JSON;

  afterEach(() => {
    if (originalEnv === undefined) {
      delete process.env.EVP_SIGNING_KEYS_JSON;
    } else {
      process.env.EVP_SIGNING_KEYS_JSON = originalEnv;
    }
    resetSigningKeyCache();
  });

  test("generates ephemeral 5-algorithm key ring when EVP_SIGNING_KEYS_JSON is unset and strips private fields", async () => {
    delete process.env.EVP_SIGNING_KEYS_JSON;
    resetSigningKeyCache();

    const jwks = getPublicJwks();
    expect(jwks).toHaveLength(PROVIDER_SIGNING_ALGS.length);
    for (const jwk of jwks) {
      for (const secretField of PRIVATE_JWK_FIELDS) {
        expect(jwk).not.toHaveProperty(secretField);
      }
    }
    // Ed25519 intentionally omits alg to interoperate with legacy EdDSA
    const okp = jwks.find((k) => k.kty === "OKP");
    expect(okp?.alg).toBeUndefined();

    // CryptoKey imports are cached lazily per algorithm
    const first = await getSigningKeyForAlgorithm("Ed25519");
    const second = await getSigningKeyForAlgorithm("Ed25519");
    expect(first.privateKey).toBe(second.privateKey);
  });

  test("loads signing keys from EVP_SIGNING_KEYS_JSON and strips all private parameters from JWKS", async () => {
    const bundleJson = generateSigningKeysJson("secret-mgr-2026");
    process.env.EVP_SIGNING_KEYS_JSON = bundleJson;
    resetSigningKeyCache();

    const response = await getJwks(createApiContext(JWKS_URL));
    expect(response.status).toBe(200);
    expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("public, max-age=3600");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");

    const { keys } = (await response.json()) as { keys: Array<Record<string, unknown>> };
    expect(keys).toHaveLength(5);
    expect(keys.map((k) => k.kid)).toEqual([
      "evp-mldsa44-secret-mgr-2026",
      "evp-mldsa65-secret-mgr-2026",
      "evp-ed25519-secret-mgr-2026",
      "evp-es256-secret-mgr-2026",
      "evp-rs256-secret-mgr-2026",
    ]);
    for (const jwk of keys) {
      for (const secretField of PRIVATE_JWK_FIELDS) {
        expect(jwk).not.toHaveProperty(secretField);
      }
    }

    // End-to-end issuance & verification works with Secret Manager keys
    await runFullProviderToVerifierFlow("ES256");
  });

  test("throws loudly when EVP_SIGNING_KEYS_JSON is malformed or missing a required algorithm", () => {
    process.env.EVP_SIGNING_KEYS_JSON = "{not valid json";
    resetSigningKeyCache();
    expect(() => getPublicJwks()).toThrow(/not valid JSON/i);

    const incomplete = JSON.parse(generateSigningKeysJson("incomplete")) as Record<string, unknown>;
    delete incomplete["ML-DSA-65"];
    process.env.EVP_SIGNING_KEYS_JSON = JSON.stringify(incomplete);
    resetSigningKeyCache();
    expect(() => getPublicJwks()).toThrow(/missing required algorithm "ML-DSA-65"/i);
  });
});

describe("EVP Well-Known & JWKS Endpoints", () => {
  test("discovery endpoint returns RFC 9111 no-store metadata and shuffles signing_alg_values_supported", async () => {
    const response = await getDiscovery(createApiContext(DISCOVERY_URL));

    expect(response.status).toBe(200);
    expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("no-store");
    expect(response.headers.get("pragma")).toBeNull();
    expect(response.headers.get("expires")).toBeNull();
    expect(response.headers.get("access-control-allow-origin")).toBe("*");

    const data = (await response.json()) as {
      issuer: string;
      issuance_endpoint: string;
      jwks_uri: string;
      signing_alg_values_supported: string[];
      private_email_supported: boolean;
      webauthn_supported?: boolean;
    };
    expect(data.issuer).toBe(ISSUER_ORIGIN);
    expect(data.issuance_endpoint).toBe(ISSUANCE_URL);
    expect(data.jwks_uri).toBe(JWKS_URL);
    expect([...data.signing_alg_values_supported].sort()).toEqual([...PROVIDER_SIGNING_ALGS].sort());
    expect(data.signing_alg_values_supported).not.toContain("EdDSA");
    expect(data.private_email_supported).toBe(false);
    expect(data.webauthn_supported).toBeUndefined();

    // Verify Fisher-Yates shuffle uses crypto.randomInt cleanly across calls
    const randomIntSpy = vi.spyOn(crypto, "randomInt").mockImplementation(((max: number) => max - 1) as never);
    try {
      const reversedRes = await getDiscovery(createApiContext(DISCOVERY_URL));
      const reversedData = (await reversedRes.json()) as { signing_alg_values_supported: string[] };
      expect(reversedData.signing_alg_values_supported).toEqual([...PROVIDER_SIGNING_ALGS].reverse());
    } finally {
      randomIntSpy.mockRestore();
    }
  });

  test("web-identity well-known endpoint returns RFC 9111 no-store headers and branding.icons", async () => {
    const response = await getWebIdentity(createApiContext(`${ISSUER_ORIGIN}/.well-known/web-identity`));

    expect(response.status).toBe(200);
    expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("no-store");
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    const data = (await response.json()) as {
      provider_urls: string[];
      accounts_endpoint: string;
      login_url: string;
      branding?: { icons?: Array<{ url: string; size: number }> };
    };
    expect(data.provider_urls).toEqual([`${ISSUER_ORIGIN}/made/email-provider/config.json`]);
    expect(data.branding?.icons).toEqual([{ url: `${ISSUER_ORIGIN}/img/icon-128.png`, size: 128 }]);
  });

  test("jwks endpoint returns all 5 public keys with public Cache-Control and Vary: Accept-Encoding", async () => {
    const response = await getJwks(createApiContext(JWKS_URL));
    expect(response.status).toBe(200);
    expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("public, max-age=3600");
    expect(response.headers.get("vary")).toBe("Accept-Encoding");
    const data = (await response.json()) as {
      keys: Array<{ kid: string; kty: string; crv?: string; alg?: string }>;
    };
    expect(data.keys).toHaveLength(5);
    expect(data.keys.map((k) => k.kty)).toEqual(["AKP", "AKP", "OKP", "EC", "RSA"]);
  });
});

describe("EVP Issuance Endpoint (RFC 9421 Path A Only)", () => {
  test("returns 405 Method Not Allowed with Allow: POST for GET requests", async () => {
    const response = await getIssuance(createApiContext(ISSUANCE_URL));
    expect(response.status).toBe(405);
    expect(response.headers.get("allow")).toBe("POST");
    expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("no-store");
    expect(((await response.json()) as { error: string }).error).toBe("invalid_request");
  });

  test("verifies signatures covering additional safe headers (content-type, sec-fetch-dest)", async () => {
    const keyPair = generateKeyPairForAlg("Ed25519");
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const headers = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
      privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
      body,
      extraComponents: ["content-type", "sec-fetch-dest"],
    });
    const res = await invokeIssuance(headers, body);
    expect(res.status).toBe(200);
  });

  test("returns Signature-Error: error=unsupported_algorithm when Signature-Input declares an unsupported alg", async () => {
    const mlDsa44Pub = generateKeyPairForAlg("ML-DSA-44").publicKey.export({ format: "jwk" }) as CryptoJwk & {
      pub: string;
    };
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const contentDigest = `sha-256=:${crypto.createHash("sha256").update(body, "utf8").digest("base64")}:`;
    const res = await invokeIssuance(
      {
        "content-type": "application/json",
        "content-digest": contentDigest,
        "sec-fetch-dest": SEC_FETCH_DEST_EVP,
        signature: "sig=:AAAA:",
        "signature-input": `sig=("@method" "@authority" "@path" "content-digest" "signature-key");created=${Math.floor(Date.now() / 1000)};alg="ml-dsa-87"`,
        "signature-key": `sig=hwk;kty="AKP";alg="ML-DSA-44";pub="${mlDsa44Pub.pub}"`,
      },
      body,
    );
    expect(res.status).toBe(400);
    expect(res.headers.get("Signature-Error")).toBe("error=unsupported_algorithm");
  });

  test.each([undefined, "empty", "document", "iframe"])(
    "rejects missing or disallowed Sec-Fetch-Dest=%j with 400",
    async (secFetchDest) => {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (secFetchDest !== undefined) {
        headers["sec-fetch-dest"] = secFetchDest;
      }
      const response = await invokeIssuance(headers, JSON.stringify({ email: DEMO_EMAIL }));

      expect(response.status).toBe(400);
      expect(response.headers.get(CACHE_CONTROL_HEADER)).toBe("no-store");
      const data = (await response.json()) as { error: string; error_description: string };
      expect(data.error).toBe("invalid_request");
      expect(data.error_description).toMatch(/Sec-Fetch-Dest/i);
    },
  );

  test.each(["application/x-www-form-urlencoded", "text/plain", ""])(
    "returns 415 Unsupported Media Type for non-JSON Content-Type %j (retiring legacy Path B)",
    async (contentType) => {
      const headers: Record<string, string> = { "sec-fetch-dest": SEC_FETCH_DEST_EVP };
      if (contentType) {
        headers["content-type"] = contentType;
      }
      const response = await invokeIssuance(headers, "request_token=legacy.jwt.token");

      expect(response.status).toBe(415);
      const data = (await response.json()) as { error: string; error_description: string };
      expect(data.error).toBe("invalid_request");
      expect(data.error_description).toContain("Content-Type must be application/json");
    },
  );

  test("returns 400 invalid_signature when any RFC 9421 signature header is missing", async () => {
    const keyPair = generateKeyPairForAlg("Ed25519");
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const fullHeaders = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
      privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
      body,
    });

    for (const omitted of ["signature", "signature-input", "signature-key", "content-digest"] as const) {
      const partial = Object.fromEntries(Object.entries(fullHeaders).filter(([key]) => key !== omitted));
      const response = await invokeIssuance(partial, body);
      expect(response.status).toBe(400);
      expect(response.headers.get("Signature-Error")).toBe("error=invalid_signature");
      const data = (await response.json()) as { error: string; debug?: Record<string, unknown> };
      expect(data.error).toBe("invalid_signature");
      expect(data.debug?.headers).toBeUndefined();
    }
  });

  test("rejects RFC 9530 Content-Digest substring bypasses and never echoes the expected digest", async () => {
    const keyPair = generateKeyPairForAlg("Ed25519");
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const realDigestB64 = crypto.createHash("sha256").update(body, "utf8").digest("base64");
    const baseHeaders = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
      privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
      body,
    });

    const bypassPayloads = [
      `sha-256=:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=:, fake=1;p="sha-256=:${realDigestB64}:"`,
      `x-sha-256=:${realDigestB64}:`,
      "sha-256=:AAAA:",
      "not-a-valid-dictionary===",
    ];

    for (const maliciousDigest of bypassPayloads) {
      const response = await invokeIssuance({ ...baseHeaders, "content-digest": maliciousDigest }, body);
      expect(response.status).toBe(400);
      const rawText = await response.text();
      expect(rawText).toContain("Content-Digest verification failed.");
      expect(rawText).not.toContain(realDigestB64);
    }
  });

  test("verifies @authority from Astro url.origin for Cloud Run previews and ignores spoofed X-Forwarded-Host", async () => {
    const previewAuthority = "pr-84---rowan-fyi-djl63hrafq-ew.a.run.app";
    await runFullProviderToVerifierFlow("Ed25519", { authority: previewAuthority });

    // Spoofing X-Forwarded-Host: localhost.evil.example must NEVER bypass @authority verification
    const keyPair = generateKeyPairForAlg("Ed25519");
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const evilHeaders = await generateSignatureHeaders({
      authority: "localhost.evil.example",
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
      privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
      body,
    });
    evilHeaders["x-forwarded-host"] = "localhost.evil.example";

    const spoofedRes = await invokeIssuance(evilHeaders, body, { url: ISSUANCE_URL });
    expect(spoofedRes.status).toBe(400);
    expect(((await spoofedRes.json()) as { error: string }).error).toBe("invalid_signature");
  });

  test("binds Signature-Key dictionary lookup to the verified signature label", async () => {
    const keyPair = generateKeyPairForAlg("Ed25519");
    const body = JSON.stringify({ email: DEMO_EMAIL });

    // Matching custom label succeeds
    await runFullProviderToVerifierFlow("Ed25519", { keyPair, label: "sig1" });

    // Mismatched label between Signature/Signature-Input ("sig1") and Signature-Key ("sig") is rejected
    const mismatchedHeaders = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
      privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
      label: "sig1",
      signatureKeyLabel: "sig",
      body,
    });
    const mismatchedRes = await invokeIssuance(mismatchedHeaders, body);
    expect(mismatchedRes.status).toBe(400);
    const data = (await mismatchedRes.json()) as { error_description: string };
    expect(data.error_description).toContain("missing the 'sig1' parameter");
  });

  test("enforces pre-crypto freshness via maxAge=300 and clockSkew=60", async () => {
    const keyPair = generateKeyPairForAlg("Ed25519");
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const now = Math.floor(Date.now() / 1000);

    const validHeaders = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
      privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
      createdTimestamp: now - 120,
      body,
    });
    expect((await invokeIssuance(validHeaders, body)).status).toBe(200);

    const staleHeaders = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
      privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
      createdTimestamp: now - 400,
      body,
    });
    const staleRes = await invokeIssuance(staleHeaders, body);
    expect(staleRes.status).toBe(400);
    expect(((await staleRes.json()) as { error: string }).error).toBe("invalid_signature");

    const futureHeaders = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
      privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
      createdTimestamp: now + 120,
      body,
    });
    const futureRes = await invokeIssuance(futureHeaders, body);
    expect(futureRes.status).toBe(400);
  });

  test.each(["Ed25519", "ES256", "RS256"] as const)(
    "deterministically pairs %s browser key with matching %s EVT when Signature-Key omits alg",
    async (alg) => {
      await runFullProviderToVerifierFlow(alg, { algParam: null });
    },
  );

  test("rejects oversized POST bodies (> 64 KB) with 413 and non-string email fields with 400 (not 500)", async () => {
    const oversizedBody = JSON.stringify({ email: DEMO_EMAIL, pad: "x".repeat(70000) });
    const oversizedRes = await invokeIssuance(
      { "content-type": "application/json", "sec-fetch-dest": SEC_FETCH_DEST_EVP },
      oversizedBody,
    );
    expect(oversizedRes.status).toBe(413);

    const keyPair = generateKeyPairForAlg("Ed25519");
    for (const invalidBody of [JSON.stringify({ email: 123 }), JSON.stringify({ email: [DEMO_EMAIL] }), "[]"]) {
      const headers = await generateSignatureHeaders({
        cookieValue: ACTIVE_SESSION_COOKIE,
        publicKeyJwk: keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk,
        privateKeyJwk: keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk,
        body: invalidBody,
      });
      const res = await invokeIssuance(headers, invalidBody);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("invalid_request");
    }
  });

  test("returns 401 on missing session or unauthorized email, 400 on private_email, and preserves email case", async () => {
    const keyPair = generateKeyPairForAlg("Ed25519");
    const pubJwk = keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk;
    const privJwk = keyPair.privateKey.export({ format: "jwk" }) as CryptoJwk;

    // Missing session -> 401
    const demoBody = JSON.stringify({ email: DEMO_EMAIL });
    const demoHeaders = await generateSignatureHeaders({
      publicKeyJwk: pubJwk,
      privateKeyJwk: privJwk,
      body: demoBody,
    });
    const noSessionRes = await invokeIssuance(demoHeaders, demoBody, { cookies: {} });
    expect(noSessionRes.status).toBe(401);
    expect(((await noSessionRes.json()) as { error: string }).error).toBe("authentication_required");

    // Unauthorized email -> 401
    const otherBody = JSON.stringify({ email: "attacker@malicious.example" });
    const otherHeaders = await generateSignatureHeaders({
      publicKeyJwk: pubJwk,
      privateKeyJwk: privJwk,
      body: otherBody,
    });
    const unauthRes = await invokeIssuance(otherHeaders, otherBody);
    expect(unauthRes.status).toBe(401);
    expect(((await unauthRes.json()) as { error: string }).error).toBe("authentication_required");

    // private_email -> 400 private_email_not_supported
    const privEmailBody = JSON.stringify({ email: DEMO_EMAIL, private_email: true });
    const privEmailHeaders = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: pubJwk,
      privateKeyJwk: privJwk,
      body: privEmailBody,
    });
    const privEmailRes = await invokeIssuance(privEmailHeaders, privEmailBody);
    expect(privEmailRes.status).toBe(400);
    expect(((await privEmailRes.json()) as { error: string }).error).toBe("private_email_not_supported");

    // Case-insensitive match echoing exact input casing
    const upperBody = JSON.stringify({ email: "DEMO@rowan.fyi" });
    const upperHeaders = await generateSignatureHeaders({
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: pubJwk,
      privateKeyJwk: privJwk,
      body: upperBody,
    });
    const upperRes = await invokeIssuance(upperHeaders, upperBody);
    expect(upperRes.status).toBe(200);
    const { issuance_token: token } = (await upperRes.json()) as { issuance_token: string };
    const evtJwt = token.split("~")[0];
    const okpPub = getPublicJwks().find((k) => k.kty === "OKP");
    const { payload } = await verifyJwt(evtJwt, crypto.createPublicKey({ key: okpPub as CryptoJwk, format: "jwk" }));
    expect(payload.email).toBe("DEMO@rowan.fyi");
  });

  test("rejects unsupported algorithms and incompatible key/alg combinations with accurate Signature-Error", async () => {
    const mlDsa44Pub = generateKeyPairForAlg("ML-DSA-44").publicKey.export({ format: "jwk" }) as CryptoJwk & {
      pub: string;
    };
    const mlDsa87Pub = generateKeyPairForAlg("ML-DSA-87").publicKey.export({ format: "jwk" }) as CryptoJwk & {
      pub: string;
    };
    const okpKeys = generateKeyPairForAlg("Ed25519");
    const ecKeys = generateKeyPairForAlg("ES256");
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const contentDigest = `sha-256=:${crypto.createHash("sha256").update(body, "utf8").digest("base64")}:`;

    const postWithSignatureKey = (signatureKey: string) =>
      invokeIssuance(
        {
          "content-type": "application/json",
          "content-digest": contentDigest,
          "sec-fetch-dest": SEC_FETCH_DEST_EVP,
          signature: "sig=:AAAA:",
          "signature-input": `sig=("@method" "@authority" "@path" "content-digest" "signature-key");created=${Math.floor(Date.now() / 1000)};keyid="sig"`,
          "signature-key": signatureKey,
        },
        body,
      );

    // Unsupported algorithms -> Signature-Error: error=unsupported_algorithm
    for (const badHeader of [
      `sig=hwk;kty="AKP";alg="ML-DSA-87";pub="${mlDsa87Pub.pub}"`,
      `sig=hwk;kty="OKP";crv="Ed25519";alg="RSA-PSS";x="${(okpKeys.publicKey.export({ format: "jwk" }) as CryptoJwk).x}"`,
    ]) {
      const res = await postWithSignatureKey(badHeader);
      expect(res.status).toBe(400);
      expect(res.headers.get("Signature-Error")).toBe("error=unsupported_algorithm");
    }

    // Malformed AKP / mismatched key-type + alg pairs -> 400 invalid_signature
    expect((await postWithSignatureKey('sig=hwk;kty="AKP";alg="ML-DSA-44"')).status).toBe(400);
    expect((await postWithSignatureKey(`sig=hwk;kty="AKP";pub="${mlDsa44Pub.pub}"`)).status).toBe(400);
    expect((await postWithSignatureKey(`sig=hwk;kty="AKP";alg="ES256";pub="${mlDsa44Pub.pub}"`)).status).toBe(400);

    for (const [keys, mismatchedAlg] of [
      [okpKeys, "ES256"],
      [okpKeys, "ML-DSA-44"],
      [ecKeys, "RS256"],
    ] as const) {
      const headers = await generateSignatureHeaders({
        cookieValue: ACTIVE_SESSION_COOKIE,
        publicKeyJwk: keys.publicKey.export({ format: "jwk" }) as CryptoJwk,
        privateKeyJwk: keys.privateKey.export({ format: "jwk" }) as CryptoJwk,
        algParam: mismatchedAlg,
        body,
      });
      const res = await invokeIssuance(headers, body);
      expect(res.status).toBe(400);
      expect(((await res.json()) as { error: string }).error).toBe("invalid_signature");
    }
  });

  test.each([...PROVIDER_SIGNING_ALGS, "EdDSA"])(
    "completes Path A issuance and 6-step verifier validation for %s",
    async (alg) => {
      await runFullProviderToVerifierFlow(alg);
    },
  );

  test.each([
    { alg: "ML-DSA-44", minBytes: 8500, maxBytes: 12000 },
    { alg: "ML-DSA-65", minBytes: 11500, maxBytes: 15000 },
  ])(
    "verifies Chrome $alg hwk format and Sec-Fetch-Dest: emailverification end-to-end",
    async ({ alg, minBytes, maxBytes }) => {
      const keyPair = generateKeyPairForAlg(alg);
      const pubJwk = keyPair.publicKey.export({ format: "jwk" }) as CryptoJwk & { pub: string };
      const { result } = await runFullProviderToVerifierFlow(alg, {
        keyPair,
        secFetchDest: "emailverification",
        signatureKeyHeaderOverride: `sig=hwk;alg="${alg}";kty="AKP";pub="${pubJwk.pub}"`,
      });
      expect(result?.kty).toBe("AKP");
      expect(result?.tokenBytes).toBeGreaterThan(minBytes);
      expect(result?.tokenBytes).toBeLessThan(maxBytes);
    },
  );
});
