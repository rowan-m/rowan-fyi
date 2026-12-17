import { describe, expect, test } from "vitest";
import type { JsonWebKeyInput } from "node:crypto";
import crypto from "node:crypto";
import type { IncomingMessage } from "node:http";
import type { APIContext } from "astro";
import { createRequest } from "astro/app/node";
import * as jose from "jose";
import { createSignature, verifySignature } from "http-message-sig";
import astroConfig from "../../../../astro.config.mjs";
import {
  CLASSICAL_PROVIDER_SIGNING_ALGS,
  ES256_PUBLIC_KEY_JWK,
  ISSUER_ALGS_COOKIE,
  MLDSA44_PUBLIC_KEY_JWK,
  PRIVATE_KEY_JWK,
  PROVIDER_SIGNING_ALGS,
  PUBLIC_JWKS,
  PUBLIC_KEY_JWK,
  RS256_PUBLIC_KEY_JWK,
} from "./_keys";

type JWK = JsonWebKeyInput["key"];

async function signJwt(payload: Record<string, unknown>, header: jose.JWTHeaderParameters, keyInput: unknown) {
  let key: jose.CryptoKey | jose.KeyObject | Uint8Array;
  if (typeof keyInput === "object" && keyInput !== null && "type" in keyInput) {
    key = keyInput as jose.CryptoKey | jose.KeyObject;
  } else {
    key = await jose.importJWK(keyInput as jose.JWK, header.alg);
  }
  return await new jose.SignJWT(payload).setProtectedHeader(header).sign(key);
}

async function verifyJwt(token: string, keyInput: unknown) {
  let key: jose.CryptoKey | jose.KeyObject | Uint8Array;
  if (typeof keyInput === "object" && keyInput !== null && "type" in keyInput) {
    key = keyInput as jose.CryptoKey | jose.KeyObject;
  } else {
    const decoded = jose.decodeProtectedHeader(token);
    key = await jose.importJWK(keyInput as jose.JWK, decoded.alg || "ES256");
  }
  const { payload } = await jose.jwtVerify<{ email: string; email_verified?: boolean; cnf?: unknown }>(token, key);
  return { payload };
}
import { GET as getDiscovery } from "../../.well-known/email-verification";
import { GET as getWebIdentity } from "../../.well-known/web-identity";
import { GET as getJwks } from "./jwks";
import { POST as postIssuance } from "./issuance";
import {
  isBareOrigin,
  isSafeIssuerUrl,
  isValidDnsIssuerDomain,
  readBoundedJson,
  verifyEmailSubmission,
  verifyEvtAndKbJwt,
} from "../email-verification/_verifier";

const DEMO_EMAIL = "demo@rowan.fyi";
const SEC_FETCH_DEST_EVP = "email-verification";
const ISSUANCE_PATH = "/made/email-provider/issuance";
const ISSUER_ORIGIN = "https://rowan.fyi";
const ISSUANCE_URL = `${ISSUER_ORIGIN}${ISSUANCE_PATH}`;
const DISCOVERY_URL = `${ISSUER_ORIGIN}/.well-known/email-verification`;
const ACTIVE_SESSION_COOKIE = "__session=active";

function defaultAlgForKty(kty: string | undefined, jwkAlg?: string): string {
  if (kty === "AKP") {
    return jwkAlg ?? "ML-DSA-44";
  }
  if (kty === "EC") {
    return "ES256";
  }
  if (kty === "RSA") {
    return "RS256";
  }
  return "Ed25519";
}

function createHttpMessageSigner(kty: string | undefined, privateKeyObj: crypto.KeyObject, akpAlg?: string) {
  if (kty === "AKP") {
    return {
      algorithm: (akpAlg ?? "ML-DSA-44").toLowerCase(),
      sign: (data: Uint8Array) => crypto.sign(undefined, data, privateKeyObj),
    };
  }
  if (kty === "EC") {
    return {
      algorithm: "ecdsa-p256-sha256",
      sign: (data: Uint8Array) => crypto.sign("sha256", data, { key: privateKeyObj, dsaEncoding: "ieee-p1363" }),
    };
  }
  if (kty === "RSA") {
    return {
      algorithm: "rsa-v1_5-sha256",
      sign: (data: Uint8Array) => crypto.sign("sha256", data, privateKeyObj),
    };
  }
  return {
    algorithm: "ed25519",
    sign: (data: Uint8Array) => crypto.sign(undefined, data, privateKeyObj),
  };
}

/**
 * Helper to dynamically sign request headers using RFC 9421 and http-message-sig.
 */
async function generateSignatureHeaders({
  method,
  authority,
  path,
  cookieValue,
  privateKeyJwk,
  publicKeyJwk,
  body = JSON.stringify({ email: DEMO_EMAIL }),
  algParam,
  createdTimestamp,
}: {
  method: string;
  authority: string;
  path: string;
  cookieValue?: string;
  privateKeyJwk: JWK;
  publicKeyJwk: JWK;
  body?: string;
  algParam?: string | null;
  createdTimestamp?: number;
}) {
  const created = createdTimestamp ?? Math.floor(Date.now() / 1000);
  const contentDigest = `sha-256=:${crypto.createHash("sha256").update(body, "utf8").digest("base64")}:`;

  // Signature-Key (hwk format)
  const jwkWithPub = publicKeyJwk as JWK & { pub?: string; alg?: string };
  const defaultAlg = defaultAlgForKty(publicKeyJwk.kty, jwkWithPub.alg);
  const resolvedAlg = algParam === null ? undefined : (algParam ?? defaultAlg);
  const hwkParts = ["sig=hwk", `kty="${publicKeyJwk.kty}"`];
  if (publicKeyJwk.crv) hwkParts.push(`crv="${publicKeyJwk.crv}"`);
  if (publicKeyJwk.x) hwkParts.push(`x="${publicKeyJwk.x}"`);
  if (publicKeyJwk.y) hwkParts.push(`y="${publicKeyJwk.y}"`);
  if (publicKeyJwk.n) hwkParts.push(`n="${publicKeyJwk.n}"`);
  if (publicKeyJwk.e) hwkParts.push(`e="${publicKeyJwk.e}"`);
  if (jwkWithPub.pub) hwkParts.push(`pub="${jwkWithPub.pub}"`);
  if (resolvedAlg) hwkParts.push(`alg="${resolvedAlg}"`);
  const signatureKeyHeader = hwkParts.join("; ");

  const reqHeaders: Record<string, string> = {
    "content-digest": contentDigest,
    "signature-key": signatureKeyHeader,
  };
  if (cookieValue) {
    reqHeaders["cookie"] = cookieValue;
  }

  const requestLike = new Request(`https://${authority}${path}`, {
    method,
    headers: reqHeaders,
  });

  const components = ["@method", "@authority", "@path", "content-digest", "signature-key"];
  if (cookieValue) {
    components.push("cookie");
  }

  const privateKeyObj = crypto.createPrivateKey({
    key: privateKeyJwk as JWK,
    format: "jwk",
  });

  const signer = createHttpMessageSigner(publicKeyJwk.kty, privateKeyObj, jwkWithPub.alg);

  const sigResult = await createSignature(requestLike, {
    label: "sig",
    signer,
    components,
    parameters: {
      created,
      keyid: "sig",
    },
  });

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "content-digest": contentDigest,
    "sec-fetch-dest": SEC_FETCH_DEST_EVP,
    signature: sigResult.signature,
    "signature-input": sigResult.signatureInput,
    "signature-key": signatureKeyHeader,
  };

  if (cookieValue) {
    headers["cookie"] = cookieValue;
  }

  return headers;
}

describe("EVP Cryptographic Flow", () => {
  test("generates and verifies full EVP token flow via HTTP Message Signatures", async () => {
    // 1. Browser generates an ephemeral key pair for holder binding (using Ed25519)
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    // 2. Generate standard signature headers using generateSignatureHeaders helper
    const method = "POST";
    const authority = "rowan.fyi";
    const path = ISSUANCE_PATH;
    const headers = await generateSignatureHeaders({
      method,
      authority,
      path,
      privateKeyJwk: browserPrivateKeyJwk,
      publicKeyJwk: browserPublicKeyJwk,
    });

    // 3. Provider validates the request signature using http-message-sig verify function
    const reqHeaders: Record<string, string> = { ...headers };
    const requestLike = new Request(`https://${authority}${path}`, {
      method,
      headers: reqHeaders,
    });

    let isVerified = false;
    await verifySignature(requestLike, {
      policy: {
        algorithms: ["ed25519"],
        requiredComponents: ["@method", "@authority", "@path", "content-digest", "signature-key"],
        requiredParameters: ["created"],
      },
      resolveVerifier: () => ({
        algorithm: "ed25519",
        verify: (data, signature) => {
          const pubKey = crypto.createPublicKey({
            key: browserPublicKeyJwk as JWK,
            format: "jwk",
          });
          isVerified = crypto.verify(undefined, data, pubKey, signature);
          return isVerified;
        },
      }),
    });

    expect(isVerified).toBe(true);

    // 4. Provider signs an Email Verification Token (EVT)
    const providerPrivateKey = crypto.createPrivateKey({ key: PRIVATE_KEY_JWK as JWK, format: "jwk" });
    const evtPayload = {
      iss: ISSUER_ORIGIN,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      cnf: {
        jwk: browserPublicKeyJwk,
      },
      email: DEMO_EMAIL,
      email_verified: true,
    };

    const evtJwt = await signJwt(
      evtPayload,
      {
        alg: "EdDSA",
        kid: PRIVATE_KEY_JWK.kid,
        typ: "evt+jwt",
      },
      providerPrivateKey,
    );

    const fullEvt = `${evtJwt}~`;

    // 5. Relying party verifies the EVT signature
    const providerPublicKey = crypto.createPublicKey({ key: PUBLIC_KEY_JWK as JWK, format: "jwk" });
    const parsedEvt = fullEvt.split("~")[0];
    const { payload: verifiedEvt } = await verifyJwt(parsedEvt, providerPublicKey);
    expect(verifiedEvt.email.toLowerCase()).toBe(DEMO_EMAIL);
    expect(verifiedEvt.email_verified).toBe(true);

    const cnf = verifiedEvt.cnf as { jwk: typeof browserPublicKeyJwk };
    expect(cnf.jwk.kty).toBe("OKP");
  });

  test("generates and verifies legacy JWT request_token flow", async () => {
    // 1. Browser generates an ephemeral key pair for holder binding (using ES256)
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const browserJwkData = publicKey.export({ format: "jwk" }) as JWK;

    // 2. Browser signs a request token
    const requestToken = await signJwt(
      { email: DEMO_EMAIL },
      {
        alg: "ES256",
        jwk: browserJwkData,
      },
      privateKey,
    );

    // 3. Provider validates the request token
    const decodedHeader = crypto.createPublicKey({ key: browserJwkData as JWK, format: "jwk" });
    const { payload: requestPayload } = await verifyJwt(requestToken, decodedHeader);
    expect(requestPayload.email).toBe(DEMO_EMAIL);

    // 4. Provider signs an Email Verification Token (EVT)
    const providerPrivateKey = crypto.createPrivateKey({ key: PRIVATE_KEY_JWK as JWK, format: "jwk" });
    const evtPayload = {
      iss: ISSUER_ORIGIN,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      cnf: {
        jwk: browserJwkData,
      },
      email: DEMO_EMAIL,
      email_verified: true,
    };

    const evtJwt = await signJwt(
      evtPayload,
      {
        alg: "EdDSA",
        kid: PRIVATE_KEY_JWK.kid,
        typ: "evt+jwt",
      },
      providerPrivateKey,
    );

    const fullEvt = `${evtJwt}~`;

    // 5. Relying party verifies the EVT signature
    const providerPublicKey = crypto.createPublicKey({ key: PUBLIC_KEY_JWK as JWK, format: "jwk" });
    const parsedEvt = fullEvt.split("~")[0];
    const { payload: verifiedEvt } = await verifyJwt(parsedEvt, providerPublicKey);
    expect(verifiedEvt.email.toLowerCase()).toBe(DEMO_EMAIL);
    expect(verifiedEvt.email_verified).toBe(true);

    const cnf = verifiedEvt.cnf as { jwk: typeof browserJwkData };
    expect(cnf.jwk.kty).toBe("EC");
  });
});

describe("EVP Endpoint Unit Tests", () => {
  test("discovery endpoint returns correct metadata", async () => {
    const mockUrl = new URL(DISCOVERY_URL);
    const response = await getDiscovery({
      url: mockUrl,
      request: new Request(mockUrl),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {} as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(response.headers.get("vary")).toBe("Cookie");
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
    expect(data.jwks_uri).toBe("https://rowan.fyi/made/email-provider/jwks");
    expect(data.signing_alg_values_supported).toHaveLength(PROVIDER_SIGNING_ALGS.length);
    expect([...data.signing_alg_values_supported].sort()).toEqual([...PROVIDER_SIGNING_ALGS].sort());
    expect(data.signing_alg_values_supported).toContain("ML-DSA-44");
    expect(data.signing_alg_values_supported).not.toContain("EdDSA");
    expect(data.private_email_supported).toBe(false);
    expect(data.webauthn_supported).toBeUndefined();
  });

  test("discovery endpoint honors evp_issuer_algs cookie modes", async () => {
    const mockUrl = new URL(DISCOVERY_URL);
    const callDiscoveryWithCookie = async (cookieValue?: string) => {
      return getDiscovery({
        url: mockUrl,
        request: new Request(mockUrl),
        params: {},
        props: {},
        redirect: () => new Response(null, { status: 302 }),
        locals: {},
        cookies: {
          get: (name: string) => (name === ISSUER_ALGS_COOKIE && cookieValue ? { value: cookieValue } : undefined),
        } as unknown as APIContext["cookies"],
      } as unknown as APIContext);
    };

    const pqcRes = await callDiscoveryWithCookie("pqc");
    expect(pqcRes.status).toBe(200);
    expect(pqcRes.headers.get("vary")).toBe("Cookie");
    expect(pqcRes.headers.get("cache-control")).toContain("no-store");
    const pqcData = (await pqcRes.json()) as { signing_alg_values_supported: string[] };
    expect(pqcData.signing_alg_values_supported).toEqual(["ML-DSA-44"]);

    const classicalRes = await callDiscoveryWithCookie("classical");
    expect(classicalRes.status).toBe(200);
    const classicalData = (await classicalRes.json()) as { signing_alg_values_supported: string[] };
    expect([...classicalData.signing_alg_values_supported].sort()).toEqual([...CLASSICAL_PROVIDER_SIGNING_ALGS].sort());
    expect(classicalData.signing_alg_values_supported).not.toContain("ML-DSA-44");

    const invalidRes = await callDiscoveryWithCookie("unexpected-mode");
    const invalidData = (await invalidRes.json()) as { signing_alg_values_supported: string[] };
    expect([...invalidData.signing_alg_values_supported].sort()).toEqual([...PROVIDER_SIGNING_ALGS].sort());
  });

  test("web-identity well-known endpoint includes valid branding.icons", async () => {
    const mockUrl = new URL(`${ISSUER_ORIGIN}/.well-known/web-identity`);
    const response = await getWebIdentity({
      url: mockUrl,
      request: new Request(mockUrl),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {} as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    const data = (await response.json()) as {
      provider_urls: string[];
      accounts_endpoint: string;
      login_url: string;
      branding?: { icons?: Array<{ url: string; size: number }> };
    };
    expect(data.branding?.icons).toEqual([
      {
        url: `${ISSUER_ORIGIN}/img/icon-128.png`,
        size: 128,
      },
    ]);
  });

  test("discovery endpoint shuffles signing_alg_values_supported across requests", async () => {
    const mockUrl = new URL(DISCOVERY_URL);
    const distinctOrders = new Set<string>();
    const leadingAlgs = new Set<string>();

    for (let i = 0; i < 40; i += 1) {
      const response = await getDiscovery({
        url: mockUrl,
        request: new Request(mockUrl),
        params: {},
        props: {},
        redirect: () => new Response(null, { status: 302 }),
        locals: {},
        cookies: {} as unknown as APIContext["cookies"],
      } as unknown as APIContext);
      const data = (await response.json()) as { signing_alg_values_supported: string[] };
      expect([...data.signing_alg_values_supported].sort()).toEqual([...PROVIDER_SIGNING_ALGS].sort());
      distinctOrders.add(data.signing_alg_values_supported.join(","));
      leadingAlgs.add(data.signing_alg_values_supported[0]);
    }

    expect(distinctOrders.size).toBeGreaterThan(1);
    expect(leadingAlgs.size).toBeGreaterThan(1);
  });

  test("jwks endpoint returns public keys", async () => {
    const response = await getJwks({
      url: new URL("https://rowan.fyi/made/email-provider/jwks"),
      request: new Request("https://rowan.fyi/made/email-provider/jwks"),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {} as unknown as APIContext["cookies"],
    } as unknown as APIContext);
    expect(response.status).toBe(200);
    const data = (await response.json()) as {
      keys: Array<{ kid: string; kty: string; crv?: string; alg?: string }>;
    };
    expect(data.keys).toHaveLength(PUBLIC_JWKS.length);
    expect(data.keys.find((k) => k.kid === MLDSA44_PUBLIC_KEY_JWK.kid)).toMatchObject({
      kid: "demo-key-mldsa44-2026",
      kty: "AKP",
      alg: "ML-DSA-44",
    });
    expect(data.keys.find((k) => k.kid === PUBLIC_KEY_JWK.kid)).toMatchObject({
      kid: "demo-key-2026",
      kty: "OKP",
      crv: "Ed25519",
    });
    expect(data.keys.find((k) => k.kid === ES256_PUBLIC_KEY_JWK.kid)).toMatchObject({
      kid: "demo-key-es256-2026",
      kty: "EC",
      crv: "P-256",
      alg: "ES256",
    });
    expect(data.keys.find((k) => k.kid === RS256_PUBLIC_KEY_JWK.kid)).toMatchObject({
      kid: "demo-key-rs256-2026",
      kty: "RSA",
      alg: "RS256",
    });
  });

  test("issuance endpoint returns 400 when request token is missing (Path B)", async () => {
    const mockUrl = new URL(ISSUANCE_URL);
    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "sec-fetch-dest": SEC_FETCH_DEST_EVP,
        },
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(400);
    const data = (await response.json()) as {
      error: string;
      error_description: string;
    };
    expect(data.error).toBe("invalid_request");
    expect(data.error_description).toBe("Missing request_token in body.");
  });

  test("issuance endpoint returns 400 on malformed or invalid request_token signature (Path B)", async () => {
    const mockUrl = new URL(ISSUANCE_URL);
    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "sec-fetch-dest": SEC_FETCH_DEST_EVP,
        },
        body: "request_token=invalid.jwt.token",
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(400);
    const data = (await response.json()) as {
      error: string;
      error_description: string;
    };
    expect(data.error).toBe("invalid_signature");
    expect(data.error_description).toBe("request_token signature verification failed.");
  });

  test("issuance endpoint returns 415 Unsupported Media Type when Content-Type is not application/json (Path A)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    const mockUrl = new URL(ISSUANCE_URL);
    const body = "email=demo%40rowan.fyi";
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      body,
    });

    // Override Content-Type to x-www-form-urlencoded
    headers["content-type"] = "application/x-www-form-urlencoded";

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body,
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(415);
    const data = (await response.json()) as { error: string; error_description: string };
    expect(data.error).toBe("invalid_request");
    expect(data.error_description).toContain("Content-Type must be application/json");
  });

  test("issuance endpoint returns 400 when Content-Digest mismatches request body (Path A)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    const mockUrl = new URL(ISSUANCE_URL);
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      body: JSON.stringify({ email: DEMO_EMAIL }),
    });

    // Send a different body than what was digested/signed
    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body: JSON.stringify({ email: "tampered@rowan.fyi" }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(400);
    const data = (await response.json()) as { error: string; error_description: string };
    expect(data.error).toBe("invalid_signature");
    expect(data.error_description).toContain("Content-Digest verification failed");
  });

  test("issuance endpoint returns 401 on missing session (both paths)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    const mockUrl = new URL(ISSUANCE_URL);
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
    });

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body: JSON.stringify({ email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => undefined,
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(401);
    const data = (await response.json()) as { error: string };
    expect(data.error).toBe("authentication_required");
  });

  test("issuance endpoint returns 401 uniform error when requesting unauthorized email (both paths)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    const mockUrl = new URL(ISSUANCE_URL);
    const body = JSON.stringify({ email: "attacker@malicious.com" });
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      body,
    });

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body,
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(401);
    const data = (await response.json()) as { error: string };
    expect(data.error).toBe("authentication_required");
  });

  test("issuance endpoint issues EVT on valid HTTP Message Signature (Path A)", async () => {
    // A. Generate browser's ephemeral key
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    // B. Build signature headers with cookie binding
    const mockUrl = new URL(ISSUANCE_URL);
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
    });

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body: JSON.stringify({ email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBeNull();
    expect(response.headers.get("access-control-allow-credentials")).toBeNull();
    const data = (await response.json()) as { issuance_token: string };
    expect(data.issuance_token).toBeDefined();
    expect(data.issuance_token.endsWith("~")).toBe(true);

    // C. Verify the issued token signature
    const evtJwt = data.issuance_token.split("~")[0];
    expect(jose.decodeProtectedHeader(evtJwt).alg).toBe("Ed25519");
    const providerPublicKey = crypto.createPublicKey({ key: PUBLIC_KEY_JWK as JWK, format: "jwk" });
    const { payload } = await verifyJwt(evtJwt, providerPublicKey);

    expect(payload.email.toLowerCase()).toBe(DEMO_EMAIL);
    expect(payload.email_verified).toBe(true);

    const cnf = payload.cnf as { jwk: typeof browserPublicKeyJwk };
    expect(cnf.jwk.x).toBe(browserPublicKeyJwk.x);
    expect(cnf.jwk.crv).toBe("Ed25519");
    expect(cnf.jwk.alg).toBe("Ed25519");
  });

  test("issuance endpoint issues valid supported-cipher EVT when Signature-Key omits alg parameter (Path A)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    const mockUrl = new URL(ISSUANCE_URL);
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      algParam: null,
    });

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body: JSON.stringify({ email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    const data = (await response.json()) as { issuance_token: string };
    expect(data.issuance_token).toBeDefined();
    const evtJwt = data.issuance_token.split("~")[0];
    const header = jose.decodeProtectedHeader(evtJwt);
    expect(PROVIDER_SIGNING_ALGS).toContain(header.alg);
    const matchingJwk = PUBLIC_JWKS.find((k) => k.kid === header.kid);
    expect(matchingJwk).toBeDefined();
    const providerPublicKey = crypto.createPublicKey({ key: matchingJwk as JWK, format: "jwk" });
    const { payload } = await verifyJwt(evtJwt, providerPublicKey);
    expect(payload.email).toBe(DEMO_EMAIL);
  });

  test("issuance endpoint selects random supported cipher when Signature-Key omits alg (Path A)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;
    const mockUrl = new URL(ISSUANCE_URL);
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      algParam: null,
      body,
    });

    const observedAlgs = new Set<string>();
    for (let i = 0; i < 30; i += 1) {
      const response = await postIssuance({
        url: mockUrl,
        request: new Request(mockUrl, {
          method: "POST",
          headers: new Headers(headers),
          body,
        }),
        params: {},
        props: {},
        redirect: () => new Response(null, { status: 302 }),
        locals: {},
        cookies: {
          get: () => ({ value: "active" }),
        } as unknown as APIContext["cookies"],
      } as unknown as APIContext);

      expect(response.status).toBe(200);
      const data = (await response.json()) as { issuance_token: string };
      const evtJwt = data.issuance_token.split("~")[0];
      const header = jose.decodeProtectedHeader(evtJwt);
      expect(PROVIDER_SIGNING_ALGS).toContain(header.alg);
      observedAlgs.add(header.alg as string);
      const matchingJwk = PUBLIC_JWKS.find((k) => k.kid === header.kid);
      expect(matchingJwk).toBeDefined();
      const providerPublicKey = crypto.createPublicKey({ key: matchingJwk as JWK, format: "jwk" });
      await verifyJwt(evtJwt, providerPublicKey);
    }

    expect(observedAlgs.size).toBeGreaterThan(1);
  });

  test("issuance endpoint returns Signature-Error: error=unsupported_algorithm when alg is unsupported (Path A)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    const mockUrl = new URL(ISSUANCE_URL);
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      algParam: "RSA-PSS",
    });

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body: JSON.stringify({ email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(400);
    expect(response.headers.get("Signature-Error")).toBe("error=unsupported_algorithm");
  });

  test("issuance endpoint accepts signature within 300-second window and rejects outside (Path A)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;
    const mockUrl = new URL(ISSUANCE_URL);
    const now = Math.floor(Date.now() / 1000);

    // 1. 120 seconds skew -> valid under 300-second window
    const validHeaders = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      createdTimestamp: now - 120,
    });

    const validResponse = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(validHeaders),
        body: JSON.stringify({ email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(validResponse.status).toBe(200);

    // 2. 400 seconds skew -> rejected outside 300-second window
    const staleHeaders = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      createdTimestamp: now - 400,
    });

    const staleResponse = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(staleHeaders),
        body: JSON.stringify({ email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(staleResponse.status).toBe(400);
    const staleData = (await staleResponse.json()) as { error: string; debug?: { details?: string } };
    expect(staleData.error).toBe("invalid_signature");
    expect(staleData.debug?.details).toContain("300-second window");
  });

  test("issuance endpoint verifies case-insensitively and echoes requested email byte-for-byte (DEMO@rowan.fyi)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    const mockUrl = new URL(ISSUANCE_URL);
    const body = JSON.stringify({ email: "DEMO@rowan.fyi" });
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      body,
    });

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body,
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    const data = (await response.json()) as { issuance_token: string };
    const evtJwt = data.issuance_token.split("~")[0];
    const providerPublicKey = crypto.createPublicKey({ key: PUBLIC_KEY_JWK as JWK, format: "jwk" });
    const { payload } = await verifyJwt(evtJwt, providerPublicKey);

    expect(payload.email).toBe("DEMO@rowan.fyi");
  });

  test("issuance endpoint issues EVT on valid legacy request token (Path B)", async () => {
    // A. Generate browser's ephemeral key
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    const browserJwkData = publicKey.export({ format: "jwk" }) as JWK;

    // B. Sign a request token
    const requestToken = await signJwt(
      { email: DEMO_EMAIL },
      {
        alg: "ES256",
        jwk: browserJwkData,
      },
      privateKey,
    );

    const mockUrl = new URL(ISSUANCE_URL);
    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "sec-fetch-dest": SEC_FETCH_DEST_EVP,
        },
        body: `request_token=${encodeURIComponent(requestToken)}`,
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    const data = (await response.json()) as { issuance_token: string };
    expect(data.issuance_token).toBeDefined();
    expect(data.issuance_token.endsWith("~")).toBe(true);

    // C. Verify the issued token
    const evtJwt = data.issuance_token.split("~")[0];
    const header = jose.decodeProtectedHeader(evtJwt);
    expect(PROVIDER_SIGNING_ALGS).toContain(header.alg);
    const matchingJwk = PUBLIC_JWKS.find((k) => k.kid === header.kid);
    expect(matchingJwk).toBeDefined();
    const providerPublicKey = crypto.createPublicKey({ key: matchingJwk as JWK, format: "jwk" });
    const { payload } = await verifyJwt(evtJwt, providerPublicKey);

    expect(payload.email.toLowerCase()).toBe(DEMO_EMAIL);
    expect(payload.email_verified).toBe(true);

    const cnf = payload.cnf as { jwk: typeof browserJwkData };
    expect(cnf.jwk.x).toBe(browserJwkData.x);
  });

  test("issuance endpoint returns 400 and private_email_not_supported on private_email request (Path A)", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" }) as JWK;

    const mockUrl = new URL(ISSUANCE_URL);
    const body = JSON.stringify({ email: DEMO_EMAIL, private_email: true });
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      body,
    });

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body,
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(400);
    const data = (await response.json()) as { error: string; error_description: string };
    expect(data.error).toBe("private_email_not_supported");
    expect(data.error_description).toContain("does not support private email");
  });

  test("issuance endpoint returns 400 and private_email_not_supported on private_email request (Path B)", async () => {
    const mockUrl = new URL(ISSUANCE_URL);
    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-dest": SEC_FETCH_DEST_EVP,
        },
        body: JSON.stringify({ private_email: true, email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(400);
    const data = (await response.json()) as { error: string; error_description: string };
    expect(data.error).toBe("private_email_not_supported");
    expect(data.error_description).toContain("does not support private email");
  });

  test("issuance endpoint returns 400 invalid_request when Sec-Fetch-Dest is invalid", async () => {
    const mockUrl = new URL(ISSUANCE_URL);
    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "sec-fetch-dest": "document",
        },
        body: JSON.stringify({ email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(400);
    const data = (await response.json()) as { error: string; error_description: string };
    expect(data.error).toBe("invalid_request");
    expect(data.error_description).toContain("Invalid Sec-Fetch-Dest header");
  });

  test("issuance endpoint accepts Chromium's unhyphenated Sec-Fetch-Dest: emailverification", async () => {
    const mockUrl = new URL(ISSUANCE_URL);
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" });
    const browserPrivateKeyJwk = privateKey.export({ format: "jwk" });
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
    });
    headers["sec-fetch-dest"] = "emailverification";

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body: JSON.stringify({ email: DEMO_EMAIL }),
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    const data = (await response.json()) as { issuance_token: string };
    expect(data.issuance_token).toBeTruthy();
  });

  test("verifies a multi-part SD-JWT with disclosures and correct sd_hash verification", async () => {
    // 1. Generate keys
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;

    // 2. Sign EVT
    const providerPrivateKey = crypto.createPrivateKey({ key: PRIVATE_KEY_JWK as JWK, format: "jwk" });
    const evtPayload = {
      iss: ISSUER_ORIGIN,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 300,
      cnf: {
        jwk: browserPublicKeyJwk,
      },
      email: DEMO_EMAIL,
      email_verified: true,
    };
    const evtJwt = await signJwt(
      evtPayload,
      {
        alg: "EdDSA",
        kid: PRIVATE_KEY_JWK.kid,
        typ: "evt+jwt",
      },
      providerPrivateKey,
    );

    // 3. Create a mock disclosure
    const mockDisclosure = "WyI2SWo3dE0tYTVpVlBHYm9TNXRtdlZBIiwgImVtYWlsIiwgImpvaG5kb2VAZXhhbXBsZS5jb20iXQ";

    // 4. Form the SD-JWT portion
    const sdJwtPortion = `${evtJwt}~${mockDisclosure}~`;

    // 5. Calculate correct sd_hash
    const calculatedHash = crypto.createHash("sha256").update(sdJwtPortion).digest("base64url");

    // 6. Sign Key Binding JWT (KB-JWT)
    const kbPayload = {
      aud: ISSUER_ORIGIN,
      nonce: "demo-nonce",
      iat: Math.floor(Date.now() / 1000),
      sd_hash: calculatedHash,
    };
    const kbJwt = await signJwt(
      kbPayload,
      {
        alg: "Ed25519",
        typ: "kb+jwt",
      },
      privateKey,
    );

    // 7. Reconstruct rawToken sent to the verifier
    const rawToken = `${sdJwtPortion}${kbJwt}`;

    // 8. Re-execute the step 1 and step 2 parsing algorithm from index.astro
    const parts = rawToken.split("~");
    expect(parts).toHaveLength(3); // [evtJwt, mockDisclosure, kbJwt]
    const parsedEvt = parts[0];
    const parsedKb = parts[parts.length - 1];
    const parsedDisclosures = parts.slice(1, -1).filter(Boolean);

    expect(parsedEvt).toBe(evtJwt);
    expect(parsedKb).toBe(kbJwt);
    expect(parsedDisclosures).toEqual([mockDisclosure]);

    // Reconstruct SD-JWT portion to calculate hash
    const reconstructedSdJwtPortion = parts.slice(0, -1).join("~") + "~";
    const parsedHash = crypto.createHash("sha256").update(reconstructedSdJwtPortion).digest("base64url");

    expect(parsedHash).toBe(calculatedHash);
  });

  test("cryptographically verifies rawToken and validates strict standard claims", async () => {
    // 1. Generate keys
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const { privateKey: attackerPrivateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPublicKeyJwk = publicKey.export({ format: "jwk" }) as JWK;

    const providerPrivateKey = crypto.createPrivateKey({ key: PRIVATE_KEY_JWK as JWK, format: "jwk" });

    // Helper to build and verify a token via shared verifier
    const buildAndVerify = async (
      evtOverrides: Record<string, unknown> = {},
      kbOverrides: Record<string, unknown> = {},
      options: {
        expectedIssuer?: string;
        expectedNonce?: string;
        expectedAudience?: string;
        clockSkewSeconds?: number;
        kbSigningKey?: crypto.KeyObject;
        evtSigningKey?: crypto.KeyObject;
        evtAlg?: string;
        evtTyp?: string;
        kbAlg?: string;
        omitKbJwt?: boolean;
      } = {},
    ) => {
      const evtPayload = {
        iss: ISSUER_ORIGIN,
        iat: Math.floor(Date.now() / 1000),
        exp: Math.floor(Date.now() / 1000) + 300,
        cnf: {
          jwk: browserPublicKeyJwk,
        },
        email: DEMO_EMAIL,
        email_verified: true,
        ...evtOverrides,
      };

      const evtJwt = await signJwt(
        evtPayload,
        {
          alg: options.evtAlg ?? "EdDSA",
          kid: PRIVATE_KEY_JWK.kid,
          typ: options.evtTyp ?? "evt+jwt",
        },
        options.evtSigningKey ?? providerPrivateKey,
      );

      const sdJwtPortion = `${evtJwt}~`;
      const calculatedHash = crypto.createHash("sha256").update(sdJwtPortion).digest("base64url");

      const kbPayload = {
        aud: ISSUER_ORIGIN,
        nonce: "demo-nonce",
        iat: Math.floor(Date.now() / 1000),
        sd_hash: calculatedHash,
        ...kbOverrides,
      };

      const kbJwt = options.omitKbJwt
        ? ""
        : await signJwt(
            kbPayload,
            {
              alg: options.kbAlg ?? "Ed25519",
              typ: "kb+jwt",
            },
            options.kbSigningKey ?? privateKey,
          );

      const rawToken = `${sdJwtPortion}${kbJwt}`;

      const verified = await verifyEvtAndKbJwt({
        rawToken,
        jwksKeys: [PUBLIC_KEY_JWK as jose.JWK],
        expectedIssuer: options.expectedIssuer ?? ISSUER_ORIGIN,
        expectedNonce: options.expectedNonce ?? "demo-nonce",
        expectedAudience: options.expectedAudience ?? ISSUER_ORIGIN,
        clockSkewSeconds: options.clockSkewSeconds,
      });

      return verified.payload as { exp?: number; iat?: number; email?: string };
    };

    // Test 1: Valid token verification succeeds
    const payload = await buildAndVerify();
    expect(payload.email).toBe(DEMO_EMAIL);

    // Test: Verification succeeds when exp is omitted
    const payloadNoExp = await buildAndVerify({ exp: undefined });
    expect(payloadNoExp.email).toBe(DEMO_EMAIL);
    expect(payloadNoExp.exp).toBeUndefined();

    // Test 2: Expired token verification fails (exact boundary with 0 skew, and beyond default 60s skew)
    const now = Math.floor(Date.now() / 1000);
    await expect(buildAndVerify({ iat: now - 100, exp: now - 10 }, {}, { clockSkewSeconds: 0 })).rejects.toThrow(
      "expired",
    );
    await expect(buildAndVerify({ iat: now - 100, exp: now - 10 })).resolves.toMatchObject({
      email: DEMO_EMAIL,
    });
    await expect(buildAndVerify({ iat: now - 200, exp: now - 120 })).rejects.toThrow("expired");

    // Test 3: Stale EVT token (too old) fails
    await expect(
      buildAndVerify({ iat: Math.floor(Date.now() / 1000) - 600, exp: Math.floor(Date.now() / 1000) + 100 }),
    ).rejects.toThrow("JWT is too old");

    // Test 4: Future EVT iat beyond clock skew fails (and check iat >= exp when future)
    await expect(
      buildAndVerify({ iat: Math.floor(Date.now() / 1000) + 100, exp: Math.floor(Date.now() / 1000) + 50 }),
    ).rejects.toThrow(/not yet valid/i);

    // Test 5: Future EVT token fails
    await expect(buildAndVerify({ iat: Math.floor(Date.now() / 1000) + 120 })).rejects.toThrow(/not yet valid/i);

    // Test 6: Stale Key Binding JWT fails
    await expect(buildAndVerify({}, { iat: Math.floor(Date.now() / 1000) - 600 })).rejects.toThrow(
      "Key Binding JWT is too old",
    );

    // Test 7: Mismatched cnf.jwk.alg / curve vs KB-JWT fails, while Ed25519 <-> EdDSA stays compatible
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

    // Test 8: Mismatched KB-JWT nonce fails
    await expect(buildAndVerify({}, {}, { expectedNonce: "wrong-nonce" })).rejects.toThrow(/Invalid Nonce/i);

    // Test 9: Mismatched KB-JWT audience fails
    await expect(buildAndVerify({}, {}, { expectedAudience: "https://evil.example" })).rejects.toThrow(
      /Invalid Key Binding audience/i,
    );

    // Test 10: Wrong holder private key signature on KB-JWT fails
    await expect(buildAndVerify({}, {}, { kbSigningKey: attackerPrivateKey })).rejects.toThrow(
      /Invalid JWT Signature/i,
    );

    // Test 11: Tampered sd_hash in KB-JWT fails
    await expect(buildAndVerify({}, { sd_hash: "AAAAAAAAAAAAAAAA" })).rejects.toThrow(/Invalid sd_hash/i);

    // Test 12: Missing KB-JWT fails
    await expect(buildAndVerify({}, {}, { omitKbJwt: true })).rejects.toThrow(/Key Binding JWT/i);

    // Test 13: Disallowed algorithm fails
    await expect(
      buildAndVerify({}, {}, { evtAlg: "HS256", evtSigningKey: crypto.createSecretKey(Buffer.alloc(32)) }),
    ).rejects.toThrow(/Disallowed alg HS256/i);
    await expect(
      buildAndVerify({}, {}, { kbAlg: "HS256", kbSigningKey: crypto.createSecretKey(Buffer.alloc(32)) }),
    ).rejects.toThrow(/Disallowed Key Binding alg HS256/i);

    // Test 14: Wrong EVT issuer or typ fails
    await expect(buildAndVerify({}, {}, { expectedIssuer: "https://other.example" })).rejects.toThrow(
      /Invalid issuer/i,
    );
    await expect(buildAndVerify({}, {}, { evtTyp: "jwt" })).rejects.toThrow(/Invalid JWT Signature/i);
  });

  test("verifier DNS delegation and SSRF helpers enforce strict origin, hostname, IP, and size checks", async () => {
    const ipv4Loopback = [127, 0, 0, 1].join(".");
    const ipv4LinkLocal = [169, 254, 169, 254].join(".");
    const ipv4Public = [8, 8, 8, 8].join(".");

    // 1. Bare origin checks
    expect(isBareOrigin("https://rowan.fyi")).toBe(true);
    expect(isBareOrigin("https://rowan.fyi/")).toBe(false);
    expect(isBareOrigin("https://rowan.fyi/path")).toBe(false);
    expect(isBareOrigin("https://user:pass@rowan.fyi")).toBe(false);

    // 2. Strict DNS _email-verification iss= domain checks (IETF draft-hardt-email-verification and Chrome 156+)
    expect(isValidDnsIssuerDomain("rowan.fyi")).toBe(true);
    expect(isValidDnsIssuerDomain("accounts.google.com")).toBe(true);
    expect(isValidDnsIssuerDomain(ISSUER_ORIGIN)).toBe(false);
    expect(isValidDnsIssuerDomain("Rowan.fyi")).toBe(false);
    expect(isValidDnsIssuerDomain("rowan.fyi:8443")).toBe(false);
    expect(isValidDnsIssuerDomain("rowan.fyi/path")).toBe(false);
    expect(isValidDnsIssuerDomain(ipv4Loopback)).toBe(false);
    expect(isValidDnsIssuerDomain("localhost")).toBe(false);

    // 3. SSRF URL checks in production vs local dev
    expect(isSafeIssuerUrl(DISCOVERY_URL, true)).toBe(true);
    expect(isSafeIssuerUrl("http://localhost:4321/.well-known/email-verification", true)).toBe(false);
    expect(isSafeIssuerUrl("http://localhost:4321/.well-known/email-verification", false)).toBe(true);
    expect(isSafeIssuerUrl(`https://${ipv4LinkLocal}/latest/meta-data/`, true)).toBe(false);
    expect(isSafeIssuerUrl(`https://${ipv4Public}/.well-known/email-verification`, true)).toBe(false);
    expect(isSafeIssuerUrl("https://[::1]/.well-known/email-verification", true)).toBe(false);
    expect(isSafeIssuerUrl("https://service.internal/.well-known/email-verification", true)).toBe(false);

    // 4. Bounded JSON response reader
    const okRes = new Response(JSON.stringify({ issuer: ISSUER_ORIGIN }), { status: 200 });
    await expect(readBoundedJson(okRes, DISCOVERY_URL, 1024)).resolves.toEqual({
      issuer: ISSUER_ORIGIN,
    });

    const oversizedRes = new Response("x".repeat(2048), { status: 200 });
    await expect(readBoundedJson(oversizedRes, DISCOVERY_URL, 1024)).rejects.toThrow("exceeds maximum allowed size");
  });

  test("Cloud Run allowedDomains resolves multi-label origins for Chrome 158 Step 6 audience verification", async () => {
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

    // Simulate exact Chrome 158 ExportPublicKeyEdDsa + EmailVerificationRequest::OnTokenAndKeysFetchComplete token
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
    const browserPubJwk = { ...(publicKey.export({ format: "jwk" }) as jose.JWK), alg: "Ed25519" };
    const providerPrivateKey = crypto.createPrivateKey({ key: PRIVATE_KEY_JWK as JWK, format: "jwk" });
    const now = Math.floor(Date.now() / 1000);
    const evtJwt = await signJwt(
      {
        iss: ISSUER_ORIGIN,
        iat: now,
        exp: now + 300,
        cnf: { jwk: browserPubJwk },
        email: DEMO_EMAIL,
        email_verified: true,
      },
      { alg: "Ed25519", kid: PRIVATE_KEY_JWK.kid, typ: "evt+jwt" },
      providerPrivateKey,
    );
    const issuanceToken = `${evtJwt}~`;
    const sdHash = crypto.createHash("sha256").update(issuanceToken, "utf8").digest("base64url");
    const nonce = "chrome-158-preview-nonce";
    const kbJwt = await signJwt(
      {
        aud: previewOrigin,
        nonce,
        iat: now,
        sd_hash: sdHash,
      },
      { alg: "Ed25519", typ: "kb+jwt" },
      privateKey,
    );

    const verified = await verifyEvtAndKbJwt({
      rawToken: `${issuanceToken}${kbJwt}`,
      jwksKeys: [PUBLIC_KEY_JWK as jose.JWK],
      expectedNonce: nonce,
      expectedAudience: resolveForwardedOrigin("pr-84---rowan-fyi-djl63hrafq-ew.a.run.app"),
    });
    expect(verified.payload.email).toBe(DEMO_EMAIL);
    expect(verified.kbPayload.aud).toBe(previewOrigin);
  });

  const generateEphemeralKeyPair = (alg: string) => {
    if (alg === "ML-DSA-44") {
      return crypto.generateKeyPairSync("ml-dsa-44");
    }
    if (alg === "ML-DSA-65") {
      return crypto.generateKeyPairSync("ml-dsa-65");
    }
    if (alg === "ML-DSA-87") {
      return crypto.generateKeyPairSync("ml-dsa-87");
    }
    if (alg === "ES256") {
      return crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
    }
    if (alg === "RS256") {
      return crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    }
    return crypto.generateKeyPairSync("ed25519");
  };

  const resolveRequestUrl = (input: Parameters<typeof fetch>[0]): string => {
    if (typeof input === "string") {
      return input;
    }
    if (input instanceof URL) {
      return input.toString();
    }
    return input.url;
  };

  const endpointFetch = (async (input: Parameters<typeof fetch>[0]) => {
    const targetUrl = resolveRequestUrl(input);
    if (targetUrl === DISCOVERY_URL) {
      return getDiscovery({
        url: new URL(DISCOVERY_URL),
        request: new Request(DISCOVERY_URL),
        params: {},
        props: {},
        redirect: () => new Response(null, { status: 302 }),
        locals: {},
        cookies: {} as unknown as APIContext["cookies"],
      } as unknown as APIContext);
    }
    if (targetUrl === `${ISSUER_ORIGIN}/made/email-provider/jwks`) {
      return getJwks({
        url: new URL(targetUrl),
        request: new Request(targetUrl),
        params: {},
        props: {},
        redirect: () => new Response(null, { status: 302 }),
        locals: {},
        cookies: {} as unknown as APIContext["cookies"],
      } as unknown as APIContext);
    }
    return new Response("Not Found", { status: 404 });
  }) as typeof fetch;

  const runFullProviderToVerifierFlow = async (
    alg: string,
    keyPair = generateEphemeralKeyPair(alg),
  ): Promise<string> => {
    const browserPublicKeyJwk = keyPair.publicKey.export({ format: "jwk" }) as JWK;
    const browserPrivateKeyJwk = keyPair.privateKey.export({ format: "jwk" }) as JWK;
    const mockUrl = new URL(ISSUANCE_URL);
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const headers = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: browserPublicKeyJwk,
      privateKeyJwk: browserPrivateKeyJwk,
      algParam: alg,
      body,
    });

    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(headers),
        body,
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    const { issuance_token: issuanceToken } = (await response.json()) as { issuance_token: string };
    expect(issuanceToken.endsWith("~")).toBe(true);

    const evtJwt = issuanceToken.split("~")[0];
    const evtHeader = jose.decodeProtectedHeader(evtJwt);
    expect(evtHeader.alg).toBe(alg);

    const evtPayload = jose.decodeJwt(evtJwt) as { cnf?: { jwk?: { alg?: string } } };
    expect(evtPayload.cnf?.jwk?.alg).toBe(alg);

    const now = Math.floor(Date.now() / 1000);
    const sdHash = crypto.createHash("sha256").update(issuanceToken, "utf8").digest("base64url");
    const nonce = `nonce-${alg}-${crypto.randomUUID()}`;
    const kbJwt = await signJwt(
      {
        aud: ISSUER_ORIGIN,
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
      expectedAudience: ISSUER_ORIGIN,
      resolveTxt: async () => [["iss=rowan.fyi"]],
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

    return evtHeader.alg as string;
  };

  test.each([...PROVIDER_SIGNING_ALGS, "EdDSA"])(
    "completes Path A issuance and 6-step verifier validation for %s",
    async (alg) => {
      await runFullProviderToVerifierFlow(alg);
    },
  );

  test("issuance endpoint verifies Chrome ML-DSA-44 hwk format and signs ML-DSA-44 EVT end-to-end", async () => {
    const keyPair = crypto.generateKeyPairSync("ml-dsa-44");
    const browserPubJwk = keyPair.publicKey.export({ format: "jwk" }) as JWK & { pub: string };
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const contentDigest = `sha-256=:${crypto.createHash("sha256").update(body, "utf8").digest("base64")}:`;
    // Exact Chrome 161+ wire format for ML-DSA-44 Signature-Key header
    const signatureKeyHeader = `sig=hwk;alg="ML-DSA-44";kty="AKP";pub="${browserPubJwk.pub}"`;

    const requestLike = new Request(ISSUANCE_URL, {
      method: "POST",
      headers: {
        "content-digest": contentDigest,
        "signature-key": signatureKeyHeader,
        cookie: ACTIVE_SESSION_COOKIE,
      },
    });
    const sigResult = await createSignature(requestLike, {
      label: "sig",
      signer: {
        algorithm: "ml-dsa-44",
        sign: (data) => crypto.sign(undefined, data, keyPair.privateKey),
      },
      components: ["@method", "@authority", "@path", "content-digest", "signature-key", "cookie"],
      parameters: {
        created: Math.floor(Date.now() / 1000),
        keyid: "sig",
      },
    });

    const mockUrl = new URL(ISSUANCE_URL);
    const response = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "content-digest": contentDigest,
          "sec-fetch-dest": "emailverification",
          signature: sigResult.signature,
          "signature-input": sigResult.signatureInput,
          "signature-key": signatureKeyHeader,
          cookie: ACTIVE_SESSION_COOKIE,
        },
        body,
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);

    expect(response.status).toBe(200);
    const { issuance_token: issuanceToken } = (await response.json()) as { issuance_token: string };
    expect(issuanceToken.endsWith("~")).toBe(true);

    const evtJwt = issuanceToken.split("~")[0];
    const evtHeader = jose.decodeProtectedHeader(evtJwt);
    expect(evtHeader).toMatchObject({
      alg: "ML-DSA-44",
      kid: MLDSA44_PUBLIC_KEY_JWK.kid,
      typ: "evt+jwt",
    });

    const sdHash = crypto.createHash("sha256").update(issuanceToken, "utf8").digest("base64url");
    const nonce = "chrome-161-mldsa44-nonce";
    const kbJwt = await signJwt(
      {
        aud: ISSUER_ORIGIN,
        nonce,
        iat: Math.floor(Date.now() / 1000),
        sd_hash: sdHash,
      },
      { alg: "ML-DSA-44", typ: "kb+jwt" },
      keyPair.privateKey,
    );

    const outcome = await verifyEmailSubmission({
      submittedEmail: DEMO_EMAIL,
      rawToken: `${issuanceToken}${kbJwt}`,
      expectedNonce: nonce,
      expectedAudience: ISSUER_ORIGIN,
      resolveTxt: async () => [["iss=rowan.fyi"]],
      fetchFn: endpointFetch,
    });

    expect(outcome.errorMsg).toBe("");
    expect(outcome.result).toMatchObject({
      email: DEMO_EMAIL,
      alg: "ML-DSA-44",
      kty: "AKP",
    });
    expect(outcome.result?.tokenBytes).toBeGreaterThan(8500);
    expect(outcome.result?.tokenBytes).toBeLessThan(12000);
  });

  test("issuance endpoint rejects invalid AKP Signature-Key headers and unsupported ML-DSA variants", async () => {
    const mlDsa44Keys = generateEphemeralKeyPair("ML-DSA-44");
    const mlDsa65Keys = generateEphemeralKeyPair("ML-DSA-65");
    const okpKeys = generateEphemeralKeyPair("Ed25519");
    const mlDsa44Pub = mlDsa44Keys.publicKey.export({ format: "jwk" }) as JWK & { pub: string };
    const mockUrl = new URL(ISSUANCE_URL);
    const body = JSON.stringify({ email: DEMO_EMAIL });
    const contentDigest = `sha-256=:${crypto.createHash("sha256").update(body, "utf8").digest("base64")}:`;

    const postWithSignatureKey = async (signatureKey: string) => {
      return postIssuance({
        url: mockUrl,
        request: new Request(mockUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "content-digest": contentDigest,
            "sec-fetch-dest": SEC_FETCH_DEST_EVP,
            signature: "sig=:AAAA:",
            "signature-input": `sig=("@method" "@authority" "@path" "content-digest" "signature-key");created=${Math.floor(Date.now() / 1000)};keyid="sig"`,
            "signature-key": signatureKey,
          },
          body,
        }),
        params: {},
        props: {},
        redirect: () => new Response(null, { status: 302 }),
        locals: {},
        cookies: {
          get: () => ({ value: "active" }),
        } as unknown as APIContext["cookies"],
      } as unknown as APIContext);
    };

    // Missing pub on AKP
    const missingPub = await postWithSignatureKey('sig=hwk;kty="AKP";alg="ML-DSA-44"');
    expect(missingPub.status).toBe(400);
    expect(((await missingPub.json()) as { error_description: string }).error_description).toContain("'pub'");

    // Missing alg on AKP
    const missingAlg = await postWithSignatureKey(`sig=hwk;kty="AKP";pub="${mlDsa44Pub.pub}"`);
    expect(missingAlg.status).toBe(400);
    expect(((await missingAlg.json()) as { error_description: string }).error_description).toContain("'alg'");

    // Incompatible alg on AKP
    const wrongAlgAkp = await postWithSignatureKey(`sig=hwk;kty="AKP";alg="ES256";pub="${mlDsa44Pub.pub}"`);
    expect(wrongAlgAkp.status).toBe(400);
    expect(((await wrongAlgAkp.json()) as { error_description: string }).error_description).toContain("incompatible");

    // Incompatible ML-DSA-44 alg on OKP key
    const okpWithMlDsa = await generateSignatureHeaders({
      method: "POST",
      authority: "rowan.fyi",
      path: ISSUANCE_PATH,
      cookieValue: ACTIVE_SESSION_COOKIE,
      publicKeyJwk: okpKeys.publicKey.export({ format: "jwk" }) as JWK,
      privateKeyJwk: okpKeys.privateKey.export({ format: "jwk" }) as JWK,
      algParam: "ML-DSA-44",
      body,
    });
    const okpMismatchRes = await postIssuance({
      url: mockUrl,
      request: new Request(mockUrl, {
        method: "POST",
        headers: new Headers(okpWithMlDsa),
        body,
      }),
      params: {},
      props: {},
      redirect: () => new Response(null, { status: 302 }),
      locals: {},
      cookies: {
        get: () => ({ value: "active" }),
      } as unknown as APIContext["cookies"],
    } as unknown as APIContext);
    expect(okpMismatchRes.status).toBe(400);

    // Unsupported ML-DSA-65 variant returns Signature-Error: error=unsupported_algorithm
    const mlDsa65Pub = mlDsa65Keys.publicKey.export({ format: "jwk" }) as JWK & { pub: string };
    const unsupportedVariant = await postWithSignatureKey(`sig=hwk;kty="AKP";alg="ML-DSA-65";pub="${mlDsa65Pub.pub}"`);
    expect(unsupportedVariant.status).toBe(400);
    expect(unsupportedVariant.headers.get("Signature-Error")).toBe("error=unsupported_algorithm");
  });

  test("issuance endpoint rejects Signature-Key when alg mismatches key type", async () => {
    const okpKeys = generateEphemeralKeyPair("Ed25519");
    const ecKeys = generateEphemeralKeyPair("ES256");
    const mockUrl = new URL(ISSUANCE_URL);
    const body = JSON.stringify({ email: DEMO_EMAIL });

    const cases = [
      { keys: okpKeys, mismatchedAlg: "ES256" },
      { keys: ecKeys, mismatchedAlg: "RS256" },
    ];

    for (const { keys, mismatchedAlg } of cases) {
      const headers = await generateSignatureHeaders({
        method: "POST",
        authority: "rowan.fyi",
        path: ISSUANCE_PATH,
        cookieValue: ACTIVE_SESSION_COOKIE,
        publicKeyJwk: keys.publicKey.export({ format: "jwk" }) as JWK,
        privateKeyJwk: keys.privateKey.export({ format: "jwk" }) as JWK,
        algParam: mismatchedAlg,
        body,
      });

      const response = await postIssuance({
        url: mockUrl,
        request: new Request(mockUrl, {
          method: "POST",
          headers: new Headers(headers),
          body,
        }),
        params: {},
        props: {},
        redirect: () => new Response(null, { status: 302 }),
        locals: {},
        cookies: {
          get: () => ({ value: "active" }),
        } as unknown as APIContext["cookies"],
      } as unknown as APIContext);

      expect(response.status).toBe(400);
      const data = (await response.json()) as { error: string };
      expect(data.error).toBe("invalid_signature");
    }
  });

  test("end-to-end discovery, issuance, and verification succeeds across repeated randomized runs", async () => {
    const keyPairsByAlg = new Map<string, ReturnType<typeof generateEphemeralKeyPair>>(
      PROVIDER_SIGNING_ALGS.map((alg) => [alg, generateEphemeralKeyPair(alg)]),
    );
    const observedAlgs = new Set<string>();

    for (let i = 0; i < 25; i += 1) {
      const discoveryRes = await endpointFetch(DISCOVERY_URL);
      expect(discoveryRes.status).toBe(200);
      const discoveryData = (await discoveryRes.json()) as { signing_alg_values_supported: string[] };
      const chosenAlg = discoveryData.signing_alg_values_supported[0];
      expect(PROVIDER_SIGNING_ALGS).toContain(chosenAlg);

      const verifiedAlg = await runFullProviderToVerifierFlow(chosenAlg, keyPairsByAlg.get(chosenAlg));
      observedAlgs.add(verifiedAlg);
    }

    expect(observedAlgs.size).toBeGreaterThan(1);
  });
});
