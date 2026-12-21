import { randomUUID } from "node:crypto";
import type { AstroGlobal } from "astro";
import { parseBoundedFormData } from "../email-provider/_http";
import {
  EVP_ORIGIN_TRIAL_HEADER,
  PQC_ACCEPTED_ALGS_HEADER_NAME,
  verifyEmailSubmission,
  type TraceStep,
  type VerificationResult,
} from "./_verifier";

export interface HandleEvpVerifierOptions {
  nonceCookieName: string;
  cookiePath: string;
  allowedAlgs: readonly string[];
  acceptedAlgsHeaderValue?: string;
  missingTokenMessage?: string;
  errorLogPrefix: string;
}

export interface EvpVerifierRequestState {
  providerSignedIn: boolean;
  activeNonce: string;
  formData: FormData | null;
  tokenReceived: boolean;
  verificationResult: VerificationResult | null;
  errorMsg: string;
  activeTrace: TraceStep[] | null;
  badRequestResponse: Response | null;
}

/**
 * Shared SSR request lifecycle for EVP relying-party demo pages:
 * - Emits Origin-Trial, Cache-Control: no-store, and optional algorithm-negotiation header.
 * - Consumes and deletes the single-use nonce cookie immediately on POST.
 * - Safely parses bounded form data (returning 400/413 instead of unhandled 500s).
 * - Runs the 6-step EVP verifier and mints a fresh single-use nonce cookie for the next render.
 */
export async function handleEvpVerifierRequest(
  Astro: AstroGlobal,
  options: HandleEvpVerifierOptions,
): Promise<EvpVerifierRequestState> {
  Astro.response.headers.set("Origin-Trial", EVP_ORIGIN_TRIAL_HEADER);
  Astro.response.headers.set("Cache-Control", "no-store");
  if (options.acceptedAlgsHeaderValue) {
    Astro.response.headers.set(PQC_ACCEPTED_ALGS_HEADER_NAME, options.acceptedAlgsHeaderValue);
  }

  const cookieAttrs = {
    path: options.cookiePath,
    httpOnly: true,
    secure: true,
    sameSite: "lax" as const,
  };

  const expectedNonce = Astro.cookies.get(options.nonceCookieName)?.value;
  // Both demos are hosted on rowan.fyi, so this page can read the provider's session
  // cookie directly and show whether the prerequisite is met. A real relying party
  // could never do this: the provider is a different site, and bridging that separation
  // without leaking anything is precisely the problem this protocol exists to solve.
  const providerSignedIn = Astro.cookies.get("__session")?.value === "active";

  let formData: FormData | null = null;
  let tokenReceived = false;
  let verificationResult: VerificationResult | null = null;
  let errorMsg = "";
  let activeTrace: TraceStep[] | null = null;

  if (Astro.request.method === "POST") {
    // Replay Protection: Consume and delete the nonce cookie immediately upon POST receipt.
    Astro.cookies.delete(options.nonceCookieName, cookieAttrs);

    const parsedForm = await parseBoundedFormData(Astro.request);
    if (!parsedForm.ok) {
      return {
        providerSignedIn,
        activeNonce: "",
        formData: null,
        tokenReceived: false,
        verificationResult: null,
        errorMsg: "",
        activeTrace: null,
        badRequestResponse: new Response(parsedForm.error, {
          status: parsedForm.status,
          headers: { "Cache-Control": "no-store" },
        }),
      };
    }

    formData = parsedForm.formData;
    const submittedEmail = String(formData.get("email") ?? "").trim();
    const rawToken = String(formData.get("token") ?? "").trim();
    tokenReceived = rawToken.length > 0;

    if (tokenReceived) {
      const outcome = await verifyEmailSubmission({
        submittedEmail,
        rawToken,
        expectedNonce,
        nonceCookieName: options.nonceCookieName,
        expectedAudience: Astro.url.origin,
        allowedAlgs: options.allowedAlgs,
      });
      verificationResult = outcome.result;
      errorMsg = outcome.errorMsg;
      activeTrace = outcome.trace;
      if (errorMsg) {
        Astro.logger.error(`${options.errorLogPrefix}: ${errorMsg}`);
      }
    } else if (options.missingTokenMessage) {
      errorMsg = options.missingTokenMessage;
    }
  }

  const activeNonce = randomUUID();
  Astro.cookies.set(options.nonceCookieName, activeNonce, {
    ...cookieAttrs,
    maxAge: 300,
  });

  return {
    providerSignedIn,
    activeNonce,
    formData,
    tokenReceived,
    verificationResult,
    errorMsg,
    activeTrace,
    badRequestResponse: null,
  };
}
