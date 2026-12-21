export const MAX_REQUEST_BODY_BYTES = 65536;

/**
 * Allowed Fetch Metadata destinations for browser-initiated EVP / FedCM requests.
 *
 * The WICG draft specifies "email-verification", while Chromium's RequestDestination
 * table emits unhyphenated "emailverification" (and "webidentity" for FedCM).
 */
export const ALLOWED_EVP_SEC_FETCH_DEST = new Set(["email-verification", "emailverification", "webidentity"]);

export function isAllowedEvpSecFetchDest(request: Request): boolean {
  const secFetchDest = request.headers.get("sec-fetch-dest");
  return secFetchDest !== null && ALLOWED_EVP_SEC_FETCH_DEST.has(secFetchDest);
}

export interface JsonResponseOptions {
  status?: number;
  cors?: boolean;
  cacheControl?: string;
  headers?: Record<string, string>;
}

/**
 * Creates a JSON HTTP response with RFC 9111 `Cache-Control: no-store` by default.
 */
export function jsonResponse(body: unknown, options: JsonResponseOptions = {}): Response {
  const headers: Record<string, string> = {
    "Cache-Control": options.cacheControl ?? "no-store",
    ...options.headers,
  };
  if (options.cors) {
    headers["Access-Control-Allow-Origin"] = "*";
  }
  return Response.json(body, {
    status: options.status ?? 200,
    headers,
  });
}

export type BoundedBytesResult =
  { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false; status: 413; error: string };

/**
 * Streams a Request body into memory while enforcing a hard byte cap (`maxBytes`).
 * Cancels the stream immediately if the payload exceeds `maxBytes` (preventing
 * unbounded memory buffering on chunked or oversized requests).
 */
export async function readBoundedBytes(
  request: Request,
  maxBytes = MAX_REQUEST_BODY_BYTES,
): Promise<BoundedBytesResult> {
  const contentLength = request.headers.get("content-length");
  if (contentLength !== null) {
    const parsedLength = Number(contentLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await request.body?.cancel();
      return {
        ok: false,
        status: 413,
        error: `Request body exceeds maximum allowed size of ${maxBytes} bytes.`,
      };
    }
  }

  if (!request.body) {
    return { ok: true, bytes: new Uint8Array(0) };
  }

  const reader = request.body.getReader();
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
        return {
          ok: false,
          status: 413,
          error: `Request body exceeds maximum allowed size of ${maxBytes} bytes.`,
        };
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
  return { ok: true, bytes: combined };
}

export type BoundedTextResult = { ok: true; text: string } | { ok: false; status: 413; error: string };

export async function readBoundedText(request: Request, maxBytes = MAX_REQUEST_BODY_BYTES): Promise<BoundedTextResult> {
  const result = await readBoundedBytes(request, maxBytes);
  if (!result.ok) {
    return result;
  }
  return { ok: true, text: new TextDecoder("utf-8").decode(result.bytes) };
}

export type BoundedFormDataResult = { ok: true; formData: FormData } | { ok: false; status: 400 | 413; error: string };

/**
 * Safely parses `application/x-www-form-urlencoded` or `multipart/form-data`
 * bodies within `maxBytes`, returning structured 400/413 errors instead of
 * throwing unhandled 500s on invalid Content-Types or malformed payloads.
 */
export async function parseBoundedFormData(
  request: Request,
  maxBytes = MAX_REQUEST_BODY_BYTES,
): Promise<BoundedFormDataResult> {
  const rawContentType = request.headers.get("content-type") ?? "";
  const mediaType = rawContentType.split(";")[0].trim().toLowerCase();
  if (mediaType !== "application/x-www-form-urlencoded" && mediaType !== "multipart/form-data") {
    return {
      ok: false,
      status: 400,
      error: "Unsupported form Content-Type.",
    };
  }

  const bytesResult = await readBoundedBytes(request, maxBytes);
  if (!bytesResult.ok) {
    return bytesResult;
  }

  try {
    const formData = await new Response(bytesResult.bytes, {
      headers: { "content-type": rawContentType },
    }).formData();
    return { ok: true, formData };
  } catch {
    return {
      ok: false,
      status: 400,
      error: "Malformed form submission.",
    };
  }
}
