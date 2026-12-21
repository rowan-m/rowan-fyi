export const prerender = false;

import type { APIRoute } from "astro";
import { filterSandboxCookies, parseCookieHeader } from "./_cookies";

export const GET: APIRoute = ({ request }) => {
  const cookies = filterSandboxCookies(parseCookieHeader(request.headers.get("cookie")));

  return new Response(JSON.stringify(cookies), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Cache-Control": "no-store",
    },
  });
};
