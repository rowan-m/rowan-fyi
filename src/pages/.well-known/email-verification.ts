export const prerender = false;

import type { APIRoute } from "astro";
import { jsonResponse } from "@/pages/made/email-provider/_http";
import { shuffleSigningAlgorithms } from "@/pages/made/email-provider/_keys";

export const GET: APIRoute = ({ url }) => {
  const origin = url.origin;
  return jsonResponse(
    {
      issuer: origin,
      issuance_endpoint: `${origin}/made/email-provider/issuance`,
      jwks_uri: `${origin}/made/email-provider/jwks`,
      signing_alg_values_supported: shuffleSigningAlgorithms(),
      private_email_supported: false,
    },
    { cors: true },
  );
};
