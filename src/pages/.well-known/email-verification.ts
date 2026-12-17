export const prerender = false;

import type { APIRoute } from "astro";
import { shuffleSigningAlgorithms } from "@/pages/made/email-provider/_keys";

export const GET: APIRoute = async ({ url }) => {
  const origin = url.origin;
  return new Response(
    JSON.stringify({
      issuer: origin,
      issuance_endpoint: `${origin}/made/email-provider/issuance`,
      jwks_uri: `${origin}/made/email-provider/jwks`,
      signing_alg_values_supported: shuffleSigningAlgorithms(),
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
      },
    },
  );
};
