export const prerender = false;

import type { APIRoute } from "astro";
import { importJWK, jwtVerify, SignJWT, decodeProtectedHeader } from "jose";
import type { JWK } from "jose";
import { verifySignature } from "http-message-sig";
import { parseDictionary } from "structured-headers";
import crypto from "node:crypto";
import { getSigningKeyForAlgorithm, PROVIDER_SIGNING_ALGS } from "./_keys";

const ML_DSA_ALGS = new Set(["ML-DSA-44", "ML-DSA-65", "ML-DSA-87"]);
const ACCEPTED_SIGNATURE_KEY_ALGS = new Set<string>([...PROVIDER_SIGNING_ALGS, "EdDSA"]);
const OKP_HTTP_SIG_ALGS = new Set(["ed25519", "Ed25519", "EdDSA"]);
const EC_HTTP_SIG_ALGS = new Set(["es256", "ES256", "ecdsa-p256-sha256"]);
const RSA_HTTP_SIG_ALGS = new Set(["rs256", "RS256", "rsa-v1_5-sha256"]);
const AKP_HTTP_SIG_ALGS_BY_ALG: ReadonlyMap<string, ReadonlySet<string>> = new Map([
  ["ML-DSA-44", new Set(["ML-DSA-44", "ml-dsa-44"])],
  ["ML-DSA-65", new Set(["ML-DSA-65", "ml-dsa-65"])],
  ["ML-DSA-87", new Set(["ML-DSA-87", "ml-dsa-87"])],
]);
const AKP_HTTP_SIG_ALGS = [...AKP_HTTP_SIG_ALGS_BY_ALG.values()].flatMap((algs) => [...algs]);
const HTTP_SIG_POLICY_ALGORITHMS = [
  ...OKP_HTTP_SIG_ALGS,
  ...EC_HTTP_SIG_ALGS,
  ...RSA_HTTP_SIG_ALGS,
  ...AKP_HTTP_SIG_ALGS,
];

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

type ParsedSignatureKeyResult = { browserJwk: JWK } | { msg: string; details?: string; code?: string };

function parseSignatureKeyJwk(signatureKeyHeader: string): ParsedSignatureKeyResult {
  try {
    const dictionary = parseDictionary(signatureKeyHeader);
    const sigEntry = dictionary.get("sig");
    if (!sigEntry) {
      return { msg: "Signature-Key header is missing the 'sig' parameter." };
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
 * Extracts and verifies the HTTP Message Signature from the request using http-message-sig (Path A).
 * Returns the browser's parsed public JWK on success, or an APIRoute Response on validation failure.
 */
async function verifyRequestSignature(
  request: Request,
  url: URL,
  responseHeaders: Record<string, string>,
  logger: { warn: (message: string) => void; error: (message: string) => void },
  rawBody: string,
): Promise<{ browserJwk: JWK } | Response> {
  const signatureHeader = request.headers.get("signature");
  const signatureInputHeader = request.headers.get("signature-input");
  const signatureKeyHeader = request.headers.get("signature-key");
  const contentDigestHeader = request.headers.get("content-digest");

  const returnError = (msg: string, details?: string, signatureErrorCode = "invalid_signature") => {
    const errorBody = {
      error: "invalid_signature",
      error_description: msg,
      debug: {
        details,
        headers: {
          host: request.headers.get("host"),
          "x-forwarded-host": request.headers.get("x-forwarded-host"),
          "content-digest": contentDigestHeader,
          "signature-key": signatureKeyHeader,
          "signature-input": signatureInputHeader,
          signature: signatureHeader,
        },
      },
    };
    const logMsg = `EVP Request Signature Validation Failed: ${msg}${details ? " - " + details : ""}`;
    logger.warn(logMsg);

    return new Response(JSON.stringify(errorBody), {
      status: 400,
      headers: {
        ...responseHeaders,
        "Signature-Error": `error=${signatureErrorCode}`,
      },
    });
  };

  if (!signatureHeader || !signatureInputHeader || !signatureKeyHeader) {
    return returnError(
      "Missing required HTTP Message Signature headers (Signature, Signature-Input, or Signature-Key).",
    );
  }

  // Parse Signature-Key as a Structured Field Dictionary (RFC 8941)
  const parsedKey = parseSignatureKeyJwk(signatureKeyHeader);
  if (!("browserJwk" in parsedKey)) {
    return returnError(parsedKey.msg, parsedKey.details, parsedKey.code);
  }
  const { browserJwk } = parsedKey;

  // Required components check
  const requiredComponents = ["@method", "@authority", "@path", "content-digest", "signature-key"];
  for (const reqComp of requiredComponents) {
    if (!signatureInputHeader.includes(`"${reqComp}"`)) {
      return returnError(`Required component '${reqComp}' is missing from Signature-Input.`);
    }
  }

  if (!contentDigestHeader) {
    return returnError("Missing required Content-Digest header.");
  }

  const calculatedDigest = `sha-256=:${crypto.createHash("sha256").update(rawBody, "utf8").digest("base64")}:`;
  if (!contentDigestHeader.includes(calculatedDigest)) {
    return returnError(`Content-Digest verification failed. Expected digest to contain ${calculatedDigest}.`);
  }

  // Prepare components and run RFC 9421 validation via http-message-sig
  let hostHeader = request.headers.get("x-forwarded-host") || request.headers.get("host") || url.host;
  const isLocal = hostHeader.includes("localhost") || hostHeader.includes("127.0.0.1");
  if (!isLocal) {
    hostHeader = "rowan.fyi";
  }

  const verifyHeaders: Record<string, string> = {
    signature: signatureHeader,
    "signature-input": signatureInputHeader,
    "signature-key": signatureKeyHeader,
    "content-digest": contentDigestHeader,
  };
  const cookie = request.headers.get("cookie");
  if (cookie) {
    verifyHeaders["cookie"] = cookie;
  }

  const requestLike = new Request(`${url.protocol}//${hostHeader}${url.pathname}`, {
    method: request.method,
    headers: verifyHeaders,
  });

  try {
    await verifySignature(requestLike, {
      policy: {
        algorithms: HTTP_SIG_POLICY_ALGORITHMS,
        requiredComponents: ["@method", "@authority", "@path", "content-digest", "signature-key"],
        requiredParameters: ["created"],
        clockSkew: 300,
        validate: (verified) => {
          const createdTime = typeof verified.parameters.created === "number" ? verified.parameters.created : NaN;
          if (isNaN(createdTime)) {
            throw new Error("Signature-Input is missing the 'created' parameter or it is malformed.");
          }
          const currentTime = Math.floor(Date.now() / 1000);
          if (Math.abs(currentTime - createdTime) > 300) {
            throw new Error(
              `The signature timestamp 'created' is outside the acceptable 300-second window. Server: ${currentTime}, header: ${createdTime}`,
            );
          }
        },
      },
      resolveVerifier: (untrustedCandidate) => {
        const algorithm = resolveHttpSigAlgorithm(browserJwk, untrustedCandidate.algorithm);

        return {
          algorithm,
          verify: (data: Uint8Array, signature: Uint8Array) => verifyBrowserSignatureBytes(browserJwk, data, signature),
        };
      },
    });
  } catch (err: unknown) {
    return returnError("HTTP Message Signature verification failed.", err instanceof Error ? err.message : String(err));
  }

  return { browserJwk };
}

/**
 * Verifies a legacy Origin Trial request_token signed JWT (Path B).
 * Returns the verified email and browser's ephemeral public JWK, or an APIRoute Response on error.
 */
async function verifyLegacyRequestToken(
  request: Request,
  contentType: string,
  sendResponse: (bodyObj: { error?: string; error_description?: string }, status: number) => Response,
): Promise<{ email: string; browserJwk: JWK } | Response> {
  let requestToken = "";

  if (contentType.includes("application/x-www-form-urlencoded")) {
    const formData = await request.formData();
    if (formData.get("private_email") || formData.get("directed_email")) {
      return sendResponse(
        {
          error: "private_email_not_supported",
          error_description: "This issuer does not support private email addresses.",
        },
        400,
      );
    }
    requestToken = (formData.get("request_token") as string) || "";
  } else if (contentType.includes("application/json")) {
    try {
      const body = await request.json();
      if (body.private_email || body.directed_email) {
        return sendResponse(
          {
            error: "private_email_not_supported",
            error_description: "This issuer does not support private email addresses.",
          },
          400,
        );
      }
      requestToken = body.request_token || "";
    } catch {
      // Fall through to missing request_token check
    }
  }

  if (!requestToken) {
    return sendResponse(
      {
        error: "invalid_request",
        error_description: "Missing request_token in body.",
      },
      400,
    );
  }

  try {
    // Decode the JWT header to extract the browser's ephemeral public key ('jwk' claim) using jose
    const header = decodeProtectedHeader(requestToken);
    const browserJwk = header.jwk as JWK | undefined;

    if (!browserJwk) {
      return sendResponse(
        {
          error: "invalid_signature",
          error_description: "Missing ephemeral public key (jwk) in request token header.",
        },
        400,
      );
    }

    // Import browser's public key and verify the request JWT using jose
    const publicKey = await importJWK(browserJwk, header.alg);
    const { payload } = await jwtVerify(requestToken, publicKey);
    const email = payload.email as string;

    if (!email) {
      return sendResponse(
        {
          error: "invalid_request",
          error_description: "Missing email claim in request_token payload.",
        },
        400,
      );
    }

    return { email, browserJwk };
  } catch {
    return sendResponse(
      {
        error: "invalid_signature",
        error_description: "request_token signature verification failed.",
      },
      400,
    );
  }
}

/**
 * Issuer Issuance Endpoint (EVP Standard API Route)
 *
 * In the Email Verification Protocol (EVP), the browser makes a credentialed POST request
 * to this endpoint to request a signed Email Verification Token (EVT).
 *
 * To ease transition and support real-world browser testing today, this endpoint dynamically
 * handles both:
 * - Path A: Modern HTTP Message Signatures (RFC 9421)
 * - Path B: Deprecated signed-JWT request_token via x-www-form-urlencoded (early Chrome/Edge Origin Trials)
 */
export const POST: APIRoute = async (context) => {
  const { request, cookies, url } = context;
  const logger = context.logger || console;
  const responseHeaders: Record<string, string> = {
    "Content-Type": "application/json",
  };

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
    return new Response(JSON.stringify(bodyObj), {
      status,
      headers: responseHeaders,
    });
  };

  try {
    // ==============================================================================
    // STEP 1: Validate Fetch Metadata (Sec-Fetch-Dest)
    // ==============================================================================
    // The draft spec defines "Sec-Fetch-Dest: email-verification", whereas Chromium's
    // RequestDestination table (services/network/public/cpp/request_destination.cc)
    // defines kEmailVerification = "emailverification" (no hyphen, matching Fetch
    // destinations like "webidentity", "serviceworker", etc.). We accept both spellings
    // (plus "webidentity" and missing/"empty" for test clients) while rejecting any
    // other destination (e.g., "document", "iframe", "image").
    const allowedSecFetchDest = new Set(["email-verification", "emailverification", "webidentity", "empty"]);
    const secFetchDest = request.headers.get("sec-fetch-dest");
    if (secFetchDest && !allowedSecFetchDest.has(secFetchDest)) {
      return sendResponse(
        {
          error: "invalid_request",
          error_description: "Invalid Sec-Fetch-Dest header",
        },
        400,
      );
    }

    // ==============================================================================
    // STEP 2: Verify Browser Request & Extract Ephemeral Public Key (Path A or B)
    // ==============================================================================
    const contentType = request.headers.get("content-type") || "";
    const useHttpMessageSignatures =
      request.headers.has("signature") &&
      request.headers.has("signature-input") &&
      request.headers.has("signature-key");

    let email = "";
    let browserJwk: JWK;

    if (useHttpMessageSignatures) {
      // PATH A: HTTP Message Signatures (RFC 9421) Flow
      if (!contentType.includes("application/json")) {
        return sendResponse(
          {
            error: "invalid_request",
            error_description: "Content-Type must be application/json.",
          },
          415,
        );
      }

      const rawBody = await request.text();
      const signatureResult = await verifyRequestSignature(request, url, responseHeaders, logger, rawBody);
      if (signatureResult instanceof Response) {
        return signatureResult;
      }
      browserJwk = signatureResult.browserJwk;

      try {
        const body = JSON.parse(rawBody);
        if (body.private_email || body.directed_email) {
          return sendResponse(
            {
              error: "private_email_not_supported",
              error_description: "This issuer does not support private email addresses.",
            },
            400,
          );
        }
        email = body.email;
      } catch {
        return sendResponse(
          {
            error: "invalid_request",
            error_description: "Invalid or malformed JSON request body.",
          },
          400,
        );
      }

      if (!email) {
        return sendResponse(
          {
            error: "invalid_request",
            error_description: "Missing required 'email' field in request body.",
          },
          400,
        );
      }
    } else {
      // PATH B: Legacy JWT Request Token Flow
      const legacyResult = await verifyLegacyRequestToken(request, contentType, sendResponse);
      if (legacyResult instanceof Response) {
        return legacyResult;
      }
      email = legacyResult.email;
      browserJwk = legacyResult.browserJwk;
    }

    // ==============================================================================
    // STEP 3: Session Authentication & Ownership Check
    // ==============================================================================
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

    // ==============================================================================
    // STEP 4: Issue Email Verification Token (EVT)
    // ==============================================================================
    const { signingAlg, kid, privateKeyJwk } = getSigningKeyForAlgorithm(browserJwk.alg);
    const privateKey = await importJWK({ ...privateKeyJwk, alg: signingAlg }, signingAlg);
    const origin = url.origin;
    const currentTime = Math.floor(Date.now() / 1000);

    const evtPayload = {
      iss: origin,
      iat: currentTime,
      exp: currentTime + 300, // 5 minutes
      cnf: {
        jwk: browserJwk,
      },
      email: email,
      email_verified: true,
    };

    const evtJwt = await new SignJWT(evtPayload)
      .setProtectedHeader({
        alg: signingAlg,
        kid,
        typ: "evt+jwt",
      })
      .sign(privateKey);

    // Standard SD-JWT compatibility requires appending a trailing tilde "~"
    // to separate the signed token from the key binding section.
    const issuanceToken = `${evtJwt}~`;

    return sendResponse(
      {
        issuance_token: issuanceToken,
      },
      200,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : "An internal error occurred during token issuance.";
    return sendResponse(
      {
        error: "server_error",
        error_description: message,
      },
      500,
    );
  }
};
