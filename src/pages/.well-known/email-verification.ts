export const prerender = false;

import type { APIRoute } from "astro";
import {
  getSigningAlgsForMode,
  ISSUER_ALGS_COOKIE,
  parseIssuerAlgMode,
  shuffleSigningAlgorithms,
} from "@/pages/made/email-provider/_keys";

export const GET: APIRoute = async ({ url, cookies }) => {
  const origin = url.origin;
  const mode = parseIssuerAlgMode(cookies?.get?.(ISSUER_ALGS_COOKIE)?.value);
  const supportedAlgs = getSigningAlgsForMode(mode);

  return new Response(
    JSON.stringify({
      issuer: origin,
      issuance_endpoint: `${origin}/made/email-provider/issuance`,
      jwks_uri: `${origin}/made/email-provider/jwks`,
      signing_alg_values_supported: shuffleSigningAlgorithms(supportedAlgs),
      private_email_supported: false,
    }),
    {
      status: 200,
      headers: {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
        "Cache-Control": "no-cache, no-store, must-revalidate",
        Pragma: "no-cache",
        Expires: "0",
        Vary: "Cookie",
      },
    },
  );
};
