export const prerender = false;

import type { APIRoute } from "astro";
import { isAllowedEvpSecFetchDest, jsonResponse } from "./_http";

/**
 * FedCM Accounts Endpoint
 *
 * Serves at /made/email-provider/accounts
 * Standard browsers call this endpoint with credentials (cookies) during EVP / FedCM
 * validation to retrieve the list of accounts currently logged in.
 *
 * The browser compares the email of these accounts against the autofilled email
 * address to verify identity ownership.
 */
export const GET: APIRoute = ({ request, cookies }) => {
  if (!isAllowedEvpSecFetchDest(request)) {
    return jsonResponse(
      {
        error: "invalid_request",
        error_description: "Invalid or missing Sec-Fetch-Dest header.",
      },
      { status: 403 },
    );
  }

  const isLoggedIn = cookies.get("__session")?.value === "active";

  return jsonResponse({
    accounts: isLoggedIn
      ? [
          {
            id: "demo-evt-user",
            name: "Demosthenes User",
            email: "demo@rowan.fyi",
            given_name: "Demo",
          },
        ]
      : [],
  });
};
