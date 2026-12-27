import { afterEach, describe, expect, test, vi } from "vitest";
import type { APIContext } from "astro";
import { clearActivityCache } from "@/utils/activity";
import { GET } from "./activity.json";

afterEach(() => {
  clearActivityCache();
  vi.restoreAllMocks();
});

describe("GET /api/activity.json", () => {
  test("returns JSON payload with public cache headers", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response(JSON.stringify({}), { status: 200 }));

    const response = await GET({} as APIContext);
    expect(response.status).toBe(200);
    expect(response.headers.get("Content-Type")).toBe("application/json; charset=utf-8");
    expect(response.headers.get("Cache-Control")).toContain("max-age=60");

    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toHaveProperty("lastfm");
    expect(body).toHaveProperty("bluesky");
    expect(body).toHaveProperty("github");
    expect(typeof body.fetchedAt).toBe("string");
  });
});
