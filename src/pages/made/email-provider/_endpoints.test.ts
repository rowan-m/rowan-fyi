import { describe, expect, test } from "vitest";
import type { APIContext } from "astro";
import { GET as getAccounts, prerender as accountsPrerender } from "./accounts";
import { GET as getConfig, prerender as configPrerender } from "./config.json";

const ACCOUNTS_URL = "https://rowan.fyi/made/email-provider/accounts";

function createApiContext(urlString: string, cookieValues: ReadonlyMap<string, string> = new Map()): APIContext {
  const url = new URL(urlString);
  return {
    url,
    request: new Request(url),
    params: {},
    props: {},
    redirect: () => new Response(null, { status: 302 }),
    locals: {},
    cookies: {
      get: (name: string) => {
        const value = cookieValues.get(name);
        return value === undefined ? undefined : { value };
      },
    } as unknown as APIContext["cookies"],
  } as unknown as APIContext;
}

function expectNoCacheJsonHeaders(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("cache-control")).toBe("no-cache, no-store, must-revalidate");
  expect(response.headers.get("pragma")).toBe("no-cache");
  expect(response.headers.get("expires")).toBe("0");
}

describe("FedCM accounts endpoint (/made/email-provider/accounts)", () => {
  test("disables prerendering", () => {
    expect(accountsPrerender).toBe(false);
  });

  test("returns the demo account when __session=active cookie is present", async () => {
    const response = await getAccounts(createApiContext(ACCOUNTS_URL, new Map([["__session", "active"]])));

    expectNoCacheJsonHeaders(response);
    expect(await response.json()).toEqual({
      accounts: [
        {
          id: "demo-evt-user",
          name: "Demosthenes User",
          email: "demo@rowan.fyi",
          given_name: "Demo",
        },
      ],
    });
  });

  test("returns an empty account list when __session cookie is missing", async () => {
    const response = await getAccounts(createApiContext(ACCOUNTS_URL));

    expectNoCacheJsonHeaders(response);
    expect(await response.json()).toEqual({ accounts: [] });
  });

  test.each(["inactive", "", "ACTIVE", "active "])(
    "returns an empty account list when __session cookie is %j",
    async (cookieValue) => {
      const response = await getAccounts(createApiContext(ACCOUNTS_URL, new Map([["__session", cookieValue]])));

      expectNoCacheJsonHeaders(response);
      expect(await response.json()).toEqual({ accounts: [] });
    },
  );

  test("returns an empty account list when only unrelated cookies are active", async () => {
    const response = await getAccounts(createApiContext(ACCOUNTS_URL, new Map([["other_session", "active"]])));

    expectNoCacheJsonHeaders(response);
    expect(await response.json()).toEqual({ accounts: [] });
  });
});

describe("FedCM config endpoint (/made/email-provider/config.json)", () => {
  test("disables prerendering", () => {
    expect(configPrerender).toBe(false);
  });

  test.each([
    ["https://rowan.fyi", "https://rowan.fyi/made/email-provider/config.json"],
    ["https://preview.example.com:8443", "https://preview.example.com:8443/made/email-provider/config.json?v=1"],
  ])("derives endpoints from %s with CORS and no-cache headers", async (origin, requestUrl) => {
    const response = await getConfig(createApiContext(requestUrl));

    expectNoCacheJsonHeaders(response);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual({
      accounts_endpoint: `${origin}/made/email-provider/accounts`,
      id_assertion_endpoint: `${origin}/made/email-provider/issuance`,
      login_url: `${origin}/made/email-provider/`,
    });
  });
});
