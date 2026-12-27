export const prerender = false;

import type { APIRoute } from "astro";
import { SignJWT, type JWK } from "jose";
import { verifySignature } from "http-message-sig";
import { parseDictionary } from "structured-headers";
import crypto from "node:crypto";
import { isAllowedEvpSecFetchDest, jsonResponse, MAX_REQUEST_BODY_BYTES, readBoundedText } from "./_http";
import { getSigningKeyForBrowserJwk, PROVIDER_SIGNING_ALGS } from "./_keys";

const ML_DSA_ALGS = new Set(["ML-DSA-44", "ML-DSA-65"]);
const ACCEPTED_SIGNATURE_KEY_ALGS = new Set<string>([...PROVIDER_SIGNING_ALGS, "EdDSA"]);
const OKP_HTTP_SIG_ALGS = new Set(["ed25519", "Ed25519", "EdDSA"]);
const EC_HTTP_SIG_ALGS = new Set(["es256", "ES256", "ecdsa-p256-sha256"]);
const RSA_HTTP_SIG_ALGS = new Set(["rs256", "RS256", "rsa-v1_5-sha256"]);
const AKP_HTTP_SIG_ALGS_BY_ALG: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["ML-DSA-44", new Set(["ML-DSA-44", "ml-dsa-44"])],
  ["ML-DSA-65", new Set(["ML-DSA-65", "ml-dsa-65"])],
]);
const AKP_HTTP_SIG_ALGS = [...AKP_HTTP_SIG_ALGS_BY_ALG.values()].flatMap((algs) => [...algs]);
const HTTP_SIG_POLICY_ALGORITHMS = [
  ...OKP_HTTP_SIG_ALGS,
  ...EC_HTTP_SIG_ALGS,
  ...RSA_HTTP_SIG_ALGS,
  ...AKP_HTTP_SIG_ALGS,
];
const HTTP_SIG_POLICY_ALGORITHM_SET = new Set<string>(HTTP_SIG_POLICY_ALGORITHMS);
const EXCLUDED_VERIFY_HEADERS = new Set([
  "host",
  "connection",
  "keep-alive",
  "proxy-connection",
  "te",
  "transfer-encoding",
  "upgrade",
]);

function findUnsupportedSignatureInputAlg(signatureInputHeader: string): string | null {
  try {
    const dictionary = parseDictionary(signatureInputHeader);
    for (const [, [, params]] of dictionary.entries()) {
      if (!params.has("alg")) {
        continue;
      }
      const alg = getStringParam(params, "alg");
      if (!alg || !HTTP_SIG_POLICY_ALGORITHM_SET.has(alg)) {
        return String(params.get("alg"));
      }
    }
  } catch {
    // Let verifySignature report malformed Signature-Input headers as invalid_signature.
  }
  return null;
}

function getStringParam(params: Map<string, unknown>, key: string): string | undefined {
  const value = params.get(key);
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function validateBrowserJwk(jwk: JWK): string | null {
  switch (jwk.kty) {
    case "OKP":
      if (jwk.crv !== "Ed25519" || !jwk.x) {
        return "Signature-Key OKP key must specify crv='Ed25519' and 'x'.";
      }
      if (jwk.alg && jwk.alg !== "Ed25519" && jwk.alg !== "EdDSA") {
        return `Signature-Key 'alg' (${jwk.alg}) is incompatible with OKP Ed25519 key.`;
      }
      return null;
    case "EC":
      if (jwk.crv !== "P-256" || !jwk.x || !jwk.y) {
        return "Signature-Key EC key must specify crv='P-256', 'x', and 'y'.";
      }
      if (jwk.alg && jwk.alg !== "ES256") {
        return `Signature-Key 'alg' (${jwk.alg}) is incompatible with EC P-256 key.`;
      }
      return null;
    case "RSA":
      if (!jwk.n || !jwk.e) {
        return "Signature-Key RSA key must specify 'n' and 'e'.";
      }
      if (jwk.alg && jwk.alg !== "RS256") {
        return `Signature-Key 'alg' (${jwk.alg}) is incompatible with RSA key.`;
      }
      return null;
    case "AKP":
      if (!jwk.pub) {
        return "Signature-Key AKP key must specify 'pub'.";
      }
      if (!jwk.alg) {
        return "Signature-Key AKP key must specify 'alg'.";
      }
      if (!ML_DSA_ALGS.has(jwk.alg)) {
        return `Signature-Key 'alg' (${jwk.alg}) is incompatible with AKP ML-DSA key.`;
      }
      return null;
    default:
      return `Unsupported key type '${String(jwk.kty)}' in Signature-Key header.`;
  }
}

function resolveHttpSigAlgorithm(browserJwk: JWK, claimedAlgorithm: string | undefined): string {
  switch (browserJwk.kty) {
    case "AKP": {
      const akpAlg = browserJwk.alg ?? "ML-DSA-44";
      const allowed = AKP_HTTP_SIG_ALGS_BY_ALG.get(akpAlg);
      return claimedAlgorithm && allowed?.has(claimedAlgorithm) ? claimedAlgorithm : akpAlg.toLowerCase();
    }
    case "EC":
      return claimedAlgorithm && EC_HTTP_SIG_ALGS.has(claimedAlgorithm) ? claimedAlgorithm : "ecdsa-p256-sha256";
    case "RSA":
      return claimedAlgorithm && RSA_HTTP_SIG_ALGS.has(claimedAlgorithm) ? claimedAlgorithm : "rsa-v1_5-sha256";
    case "OKP":
    default:
      return claimedAlgorithm && OKP_HTTP_SIG_ALGS.has(claimedAlgorithm) ? claimedAlgorithm : "ed25519";
  }
}

function verifyBrowserSignatureBytes(browserJwk: JWK, data: Uint8Array, signature: Uint8Array): boolean {
  try {
    const publicKey = crypto.createPublicKey({
      key: browserJwk as crypto.JsonWebKeyInput["key"],
      format: "jwk",
    });
    if (browserJwk.kty === "EC") {
      return crypto.verify("sha256", data, { key: publicKey, dsaEncoding: "ieee-p1363" }, signature);
    }
    if (browserJwk.kty === "RSA") {
      return crypto.verify("sha256", data, publicKey, signature);
    }
    return crypto.verify(undefined, data, publicKey, signature);
  } catch {
    return false;
  }
}

type ParsedSignatureKeyError = { msg: string; details?: string; code?: string };
type ParsedSignatureKeyResult = { browserJwk: JWK } | ParsedSignatureKeyError;

function parseSignatureKeyJwk(signatureKeyHeader: string, label: string): ParsedSignatureKeyResult {
  try {
    const dictionary = parseDictionary(signatureKeyHeader);
    const sigEntry = dictionary.get(label);
    if (!sigEntry || Array.isArray(sigEntry[0])) {
      return { msg: `Signature-Key header is missing the '${label}' parameter.` };
    }

    const [schemeToken, params] = sigEntry;
    const scheme =
      typeof schemeToken === "object" && schemeToken !== null && "value" in schemeToken
        ? (schemeToken as unknown as { value: string }).value
        : String(schemeToken);

    const kty = getStringParam(params, "kty");
    if (scheme !== "hwk" || !kty) {
      return { msg: "Signature-Key header does not use the 'hwk' scheme or is malformed." };
    }

    let algParam: string | undefined;
    if (params.has("alg")) {
      algParam = getStringParam(params, "alg");
      if (!algParam || !ACCEPTED_SIGNATURE_KEY_ALGS.has(algParam)) {
        return {
          msg: `Unsupported algorithm '${String(params.get("alg"))}' in Signature-Key header.`,
          code: "unsupported_algorithm",
        };
      }
    }

    const browserJwk: JWK = { kty };
    if (algParam) browserJwk.alg = algParam;
    const crv = getStringParam(params, "crv");
    const x = getStringParam(params, "x");
    const y = getStringParam(params, "y");
    const n = getStringParam(params, "n");
    const e = getStringParam(params, "e");
    const pub = getStringParam(params, "pub");
    if (crv) browserJwk.crv = crv;
    if (x) browserJwk.x = x;
    if (y) browserJwk.y = y;
    if (n) browserJwk.n = n;
    if (e) browserJwk.e = e;
    if (pub) browserJwk.pub = pub;

    const jwkValidationError = validateBrowserJwk(browserJwk);
    if (jwkValidationError) {
      return { msg: jwkValidationError };
    }

    return { browserJwk };
  } catch (err: unknown) {
    return {
      msg: "Signature-Key header parsing failed.",
      details: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * Validates an RFC 9530 `Content-Digest` structured dictionary header for a matching
 * 32-byte `sha-256` Byte Sequence member using constant-time comparison.
 */
function verifyContentDigest(contentDigestHeader: string, rawBody: string): boolean {
  try {
    const dictionary = parseDictionary(contentDigestHeader);
    const sha256Entry = dictionary.get("sha-256");
    if (!sha256Entry || Array.isArray(sha256Entry[0])) {
      return false;
    }
    const bareValue = sha256Entry[0];
    if (!(bareValue instanceof ArrayBuffer) || bareValue.byteLength !== 32) {
      return false;
    }
    const expected = crypto.createHash("sha256").update(rawBody, "utf8").digest();
    return crypto.timingSafeEqual(expected, new Uint8Array(bareValue));
  } catch {
    return false;
  }
}

/**
 * Extracts and verifies the RFC 9421 HTTP Message Signature from the request.
 * Returns the browser's parsed public JWK on success, or a 400 Response on failure.
 */
async function verifyRequestSignature(
  request: Request,
  url: URL,
  logger: { warn: (message: string) => void; error: (message: string) => void },
  rawBody: string,
): Promise<{ browserJwk: JWK } | Response> {
  const signatureHeader = request.headers.get("signature");
  const signatureInputHeader = request.headers.get("signature-input");
  const signatureKeyHeader = request.headers.get("signature-key");
  const contentDigestHeader = request.headers.get("content-digest");

  const returnError = (msg: string, details?: string, signatureErrorCode = "invalid_signature") => {
    const errorBody: Record<string, unknown> = {
      error: "invalid_signature",
      error_description: msg,
    };
    if (!import.meta.env.PROD && details) {
      errorBody.debug = { details };
    }
    const detailSuffix = details ? ` - ${details}` : "";
    logger.warn(`EVP Request Signature Validation Failed: ${msg}${detailSuffix}`);

    return jsonResponse(errorBody, {
      status: 400,
      headers: {
        "Signature-Error": `error=${signatureErrorCode}`,
      },
    });
  };

  if (!signatureHeader || !signatureInputHeader || !signatureKeyHeader || !contentDigestHeader) {
    return returnError(
      "Missing required HTTP Message Signature headers (Signature, Signature-Input, Signature-Key, or Content-Digest).",
    );
  }

  if (!verifyContentDigest(contentDigestHeader, rawBody)) {
    return returnError("Content-Digest verification failed.");
  }

  const unsupportedInputAlg = findUnsupportedSignatureInputAlg(signatureInputHeader);
  if (unsupportedInputAlg !== null) {
    return returnError(
      `Unsupported algorithm '${unsupportedInputAlg}' in Signature-Input header.`,
      undefined,
      "unsupported_algorithm",
    );
  }

  // Forward all safe incoming headers so clients covering additional components
  // (e.g. content-type or sec-fetch-dest) verify cleanly, while stripping host and
  // X-Forwarded-* so @authority strictly uses Astro's validated url.origin.
  const verifyHeaders = new Headers();
  for (const [name, value] of request.headers.entries()) {
    const lower = name.toLowerCase();
    if (EXCLUDED_VERIFY_HEADERS.has(lower) || lower.startsWith("x-forwarded-")) {
      continue;
    }
    verifyHeaders.append(name, value);
  }

  const requestLike = new Request(`${url.origin}${url.pathname}`, {
    method: request.method,
    headers: verifyHeaders,
  });

  let resolvedBrowserJwk: JWK | null = null;
  let signatureKeyError: ParsedSignatureKeyError | null = null;

  try {
    await verifySignature(requestLike, {
      policy: {
        algorithms: HTTP_SIG_POLICY_ALGORITHMS,
        requiredComponents: ["@method", "@authority", "@path", "content-digest", "signature-key"],
        requiredParameters: ["created"],
        maxAge: 300,
        clockSkew: 60,
      },
      resolveVerifier: (untrustedCandidate) => {
        const parsedKey = parseSignatureKeyJwk(signatureKeyHeader, untrustedCandidate.label);
        if (!("browserJwk" in parsedKey)) {
          signatureKeyError = parsedKey;
          throw new Error(parsedKey.msg);
        }
        resolvedBrowserJwk = parsedKey.browserJwk;
        const algorithm = resolveHttpSigAlgorithm(parsedKey.browserJwk, untrustedCandidate.algorithm);

        return {
          algorithm,
          verify: (data: Uint8Array, signature: Uint8Array) =>
            verifyBrowserSignatureBytes(parsedKey.browserJwk, data, signature),
        };
      },
    });
  } catch (err: unknown) {
    if (signatureKeyError !== null) {
      const keyErr: ParsedSignatureKeyError = signatureKeyError;
      return returnError(keyErr.msg, keyErr.details, keyErr.code);
    }
    return returnError("HTTP Message Signature verification failed.", err instanceof Error ? err.message : String(err));
  }

  if (!resolvedBrowserJwk) {
    return returnError("HTTP Message Signature verification failed.");
  }

  return { browserJwk: resolvedBrowserJwk };
}

/**
 * Issuer Issuance Endpoint (EVP Standard API Route — RFC 9421 Path A only)
 *
 * The browser makes a credentialed JSON POST signed with HTTP Message Signatures
 * (RFC 9421 + RFC 9530 Content-Digest + Signature-Key hwk) to obtain an EVT.
 */
export const GET: APIRoute = () =>
  jsonResponse(
    {
      error: "invalid_request",
      error_description: "Use POST for token issuance requests.",
    },
    { status: 405, headers: { Allow: "POST" } },
  );

export const POST: APIRoute = async (context) => {
  const { request, cookies, url } = context;
  const logger = context.logger || console;

  const sendResponse = (
    bodyObj: { error?: string; error_description?: string; issuance_token?: string },
    status: number,
  ) => {
    if (status !== 200) {
      const message = `EVP Issuance ${status >= 500 ? "Error" : "Warning"} (${status}): ${bodyObj.error_description || bodyObj.error || "Bad Request"}`;
      if (status >= 500) {
        logger.error(message);
      } else {
        logger.warn(message);
      }
    }
    return jsonResponse(bodyObj, { status });
  };

  try {
    // STEP 1: Enforce strict Fetch Metadata (Sec-Fetch-Dest)
    if (!isAllowedEvpSecFetchDest(request)) {
      return sendResponse(
        {
          error: "invalid_request",
          error_description: "Invalid or missing Sec-Fetch-Dest header.",
        },
        400,
      );
    }

    // STEP 2: Require application/json (RFC 9421 Path A only)
    const rawContentType = request.headers.get("content-type") ?? "";
    const mediaType = rawContentType.split(";")[0].trim().toLowerCase();
    if (mediaType !== "application/json") {
      return sendResponse(
        {
          error: "invalid_request",
          error_description: "Content-Type must be application/json.",
        },
        415,
      );
    }

    // STEP 3: Read bounded request body (64 KB cap) and verify HTTP Message Signature
    const bodyRead = await readBoundedText(request, MAX_REQUEST_BODY_BYTES);
    if (!bodyRead.ok) {
      return sendResponse(
        {
          error: "invalid_request",
          error_description: bodyRead.error,
        },
        bodyRead.status,
      );
    }

    const signatureResult = await verifyRequestSignature(request, url, logger, bodyRead.text);
    if (signatureResult instanceof Response) {
      return signatureResult;
    }
    const { browserJwk } = signatureResult;

    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(bodyRead.text);
    } catch {
      return sendResponse(
        {
          error: "invalid_request",
          error_description: "Invalid or malformed JSON request body.",
        },
        400,
      );
    }

    if (typeof parsedBody !== "object" || parsedBody === null || Array.isArray(parsedBody)) {
      return sendResponse(
        {
          error: "invalid_request",
          error_description: "Request body must be a JSON object.",
        },
        400,
      );
    }

    const body = parsedBody as Record<string, unknown>;
    if (body.private_email || body.directed_email) {
      return sendResponse(
        {
          error: "private_email_not_supported",
          error_description: "This issuer does not support private email addresses.",
        },
        400,
      );
    }

    if (typeof body.email !== "string" || body.email.length === 0) {
      return sendResponse(
        {
          error: "invalid_request",
          error_description: "Missing or invalid 'email' field in request body.",
        },
        400,
      );
    }
    const email = body.email;

    // STEP 4: Session Authentication & Ownership Check
    const session = cookies.get("__session")?.value;
    if (session !== "active" || email.toLowerCase() !== "demo@rowan.fyi") {
      return sendResponse(
        {
          error: "authentication_required",
          error_description: "User must be authenticated and have control of the requested email address.",
        },
        401,
      );
    }

    // STEP 5: Issue Email Verification Token (EVT) using deterministic alg + cached CryptoKey
    const { signingAlg, kid, privateKey } = await getSigningKeyForBrowserJwk(browserJwk);
    const currentTime = Math.floor(Date.now() / 1000);

    const evtJwt = await new SignJWT({
      iss: url.origin,
      iat: currentTime,
      exp: currentTime + 300,
      cnf: {
        jwk: browserJwk,
      },
      email,
      email_verified: true,
    })
      .setProtectedHeader({
        alg: signingAlg,
        kid,
        typ: "evt+jwt",
      })
      .sign(privateKey);

    return sendResponse(
      {
        issuance_token: `${evtJwt}~`,
      },
      200,
    );
  } catch (error) {
    logger.error(
      `EVP Issuance Unhandled Error: ${error instanceof Error ? error.stack || error.message : String(error)}`,
    );
    return sendResponse(
      {
        error: "server_error",
        error_description: "Internal server error.",
      },
      500,
    );
  }
};
