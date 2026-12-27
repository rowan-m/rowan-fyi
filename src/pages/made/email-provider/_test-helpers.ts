import crypto from "node:crypto";
import type { APIContext } from "astro";
import { createSignature } from "http-message-sig";
import * as jose from "jose";

export type CryptoJwk = crypto.JsonWebKeyInput["key"];

export interface CreateApiContextOptions {
  cookies?: ReadonlyMap<string, string> | Record<string, string>;
  headers?: HeadersInit;
}

/**
 * Creates a typed mock Astro `APIContext` for unit-testing route handlers without
 * repeating inline `as unknown as APIContext` boilerplate at every call site.
 */
export function createApiContext(
  requestOrUrl: Request | string | URL,
  options: CreateApiContextOptions = {},
): APIContext {
  const request =
    requestOrUrl instanceof Request ? requestOrUrl : new Request(requestOrUrl, { headers: options.headers });
  const url = new URL(request.url);

  let cookieMap: ReadonlyMap<string, string>;
  if (options.cookies instanceof Map) {
    cookieMap = options.cookies;
  } else if (options.cookies) {
    cookieMap = new Map(Object.entries(options.cookies));
  } else {
    cookieMap = new Map();
  }

  return {
    url,
    request,
    params: {},
    props: {},
    redirect: () => new Response(null, { status: 302 }),
    locals: {},
    cookies: {
      get: (name: string) => {
        const value = cookieMap.get(name);
        return value === undefined ? undefined : { value };
      },
    } as unknown as APIContext["cookies"],
  } as unknown as APIContext;
}

export function generateKeyPairForAlg(alg: string): { publicKey: crypto.KeyObject; privateKey: crypto.KeyObject } {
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

export function resolveFetchUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

export async function signJwt(
  payload: Record<string, unknown>,
  header: jose.JWTHeaderParameters,
  keyInput: unknown,
): Promise<string> {
  const key =
    typeof keyInput === "object" && keyInput !== null && "type" in keyInput
      ? (keyInput as jose.CryptoKey | jose.KeyObject)
      : await jose.importJWK(keyInput as jose.JWK, header.alg);
  return new jose.SignJWT(payload).setProtectedHeader(header).sign(key);
}

export async function verifyJwt(token: string, keyInput: unknown) {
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

export interface GenerateSignatureHeadersOptions {
  method?: string;
  authority?: string;
  path?: string;
  cookieValue?: string;
  privateKeyJwk: CryptoJwk;
  publicKeyJwk: CryptoJwk;
  body?: string;
  algParam?: string | null;
  createdTimestamp?: number;
  label?: string;
  signatureKeyLabel?: string;
  secFetchDest?: string;
  signatureKeyHeaderOverride?: string;
  extraComponents?: readonly string[];
}

/**
 * Dynamically signs request headers using RFC 9421 + RFC 9530 Content-Digest + Signature-Key hwk.
 */
export async function generateSignatureHeaders({
  method = "POST",
  authority = "rowan.fyi",
  path = "/made/email-provider/issuance",
  cookieValue,
  privateKeyJwk,
  publicKeyJwk,
  body = JSON.stringify({ email: "demo@rowan.fyi" }),
  algParam,
  createdTimestamp,
  label = "sig",
  signatureKeyLabel = label,
  secFetchDest = "email-verification",
  signatureKeyHeaderOverride,
  extraComponents = [],
}: GenerateSignatureHeadersOptions): Promise<Record<string, string>> {
  const created = createdTimestamp ?? Math.floor(Date.now() / 1000);
  const contentDigest = `sha-256=:${crypto.createHash("sha256").update(body, "utf8").digest("base64")}:`;

  const jwkWithPub = publicKeyJwk as CryptoJwk & { pub?: string; alg?: string };
  let signatureKeyHeader = signatureKeyHeaderOverride;
  if (!signatureKeyHeader) {
    const defaultAlg = defaultAlgForKty(publicKeyJwk.kty, jwkWithPub.alg);
    const resolvedAlg = algParam === null ? undefined : (algParam ?? defaultAlg);
    const hwkParts = [`${signatureKeyLabel}=hwk`, `kty="${publicKeyJwk.kty}"`];
    if (publicKeyJwk.crv) hwkParts.push(`crv="${publicKeyJwk.crv}"`);
    if (publicKeyJwk.x) hwkParts.push(`x="${publicKeyJwk.x}"`);
    if (publicKeyJwk.y) hwkParts.push(`y="${publicKeyJwk.y}"`);
    if (publicKeyJwk.n) hwkParts.push(`n="${publicKeyJwk.n}"`);
    if (publicKeyJwk.e) hwkParts.push(`e="${publicKeyJwk.e}"`);
    if (jwkWithPub.pub) hwkParts.push(`pub="${jwkWithPub.pub}"`);
    if (resolvedAlg) hwkParts.push(`alg="${resolvedAlg}"`);
    signatureKeyHeader = hwkParts.join("; ");
  }

  const reqHeaders: Record<string, string> = {
    "content-type": "application/json",
    "content-digest": contentDigest,
    "sec-fetch-dest": secFetchDest,
    "signature-key": signatureKeyHeader,
  };
  if (cookieValue) {
    reqHeaders.cookie = cookieValue;
  }

  const requestLike = new Request(`https://${authority}${path}`, {
    method,
    headers: reqHeaders,
  });

  const components = ["@method", "@authority", "@path", "content-digest", "signature-key", ...extraComponents];
  if (cookieValue) {
    components.push("cookie");
  }

  const privateKeyObj = crypto.createPrivateKey({
    key: privateKeyJwk,
    format: "jwk",
  });

  const signer = createHttpMessageSigner(publicKeyJwk.kty, privateKeyObj, jwkWithPub.alg);

  const sigResult = await createSignature(requestLike, {
    label,
    signer,
    components,
    parameters: {
      created,
      keyid: label,
    },
  });

  const headers: Record<string, string> = {
    "content-type": "application/json",
    "content-digest": contentDigest,
    "sec-fetch-dest": secFetchDest,
    signature: sigResult.signature,
    "signature-input": sigResult.signatureInput,
    "signature-key": signatureKeyHeader,
  };

  if (cookieValue) {
    headers.cookie = cookieValue;
  }

  return headers;
}
