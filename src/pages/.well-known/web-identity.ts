export const prerender = false;

import type { APIRoute } from "astro";
import { jsonResponse } from "@/pages/made/email-provider/_http";

/**
 * FedCM & EVP Well-Known Web Identity Endpoint (/.well-known/web-identity)
 *
 * Standard browsers call this endpoint during Federated Credential Management (FedCM)
 * and EVP discovery.
 *
 * To prevent manifest fingerprinting and satisfy WICG EVP specification Section 3.3,
 * this endpoint returns BOTH:
 * - provider_urls (for FedCM security validation)
 * - accounts_endpoint, login_url, and optional branding.icons (fetched directly by EVP)
 */
export const GET: APIRoute = ({ url }) => {
  const origin = url.origin;
  return jsonResponse(
    {
      provider_urls: [`${origin}/made/email-provider/config.json`],
      accounts_endpoint: `${origin}/made/email-provider/accounts`,
      login_url: `${origin}/made/email-provider/`,
      branding: {
        icons: [
          {
            url: `${origin}/img/icon-128.png`,
            size: 128,
          },
        ],
      },
    },
    { cors: true },
  );
};
