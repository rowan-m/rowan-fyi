export const prerender = false;

import type { APIRoute } from "astro";
import { getPublicJwksJson } from "./_keys";

export const GET: APIRoute = () => {
  return new Response(getPublicJwksJson(), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
      "Cache-Control": "public, max-age=3600",
      Vary: "Accept-Encoding",
    },
  });
};
