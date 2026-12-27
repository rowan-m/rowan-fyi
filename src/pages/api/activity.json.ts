export const prerender = false;

import type { APIRoute } from "astro";
import { getCachedActivity } from "@/utils/activity";

export const GET: APIRoute = async () => {
  const payload = await getCachedActivity();

  return new Response(JSON.stringify(payload), {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "public, max-age=60, stale-while-revalidate=300",
    },
  });
};
