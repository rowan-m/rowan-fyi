import { describe, expect, test } from "vitest";
import { GET as getAccounts, prerender as accountsPrerender } from "./accounts";
import { GET as getConfig, prerender as configPrerender } from "./config.json";
import { createApiContext } from "./_test-helpers";

const ACCOUNTS_URL = "https://rowan.fyi/made/email-provider/accounts";
const VALID_FETCH_DEST_HEADERS = { "sec-fetch-dest": "webidentity" };

function expectNoStoreJsonHeaders(response: Response) {
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/json");
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("pragma")).toBeNull();
  expect(response.headers.get("expires")).toBeNull();
}

describe("FedCM accounts endpoint (/made/email-provider/accounts)", () => {
  test("disables prerendering", () => {
    expect(accountsPrerender).toBe(false);
  });

  test.each(["webidentity", "email-verification", "emailverification"])(
    "returns the demo account when __session=active and Sec-Fetch-Dest=%s",
    async (secFetchDest) => {
      const response = await getAccounts(
        createApiContext(ACCOUNTS_URL, {
          cookies: { __session: "active" },
          headers: { "sec-fetch-dest": secFetchDest },
        }),
      );

      expectNoStoreJsonHeaders(response);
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
    },
  );

  test.each([undefined, "empty", "document", "iframe"])(
    "rejects Sec-Fetch-Dest=%j with 403 even when logged in",
    async (secFetchDest) => {
      const headers = secFetchDest === undefined ? undefined : { "sec-fetch-dest": secFetchDest };
      const response = await getAccounts(
        createApiContext(ACCOUNTS_URL, {
          cookies: { __session: "active" },
          headers,
        }),
      );

      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toMatchObject({ error: "invalid_request" });
    },
  );

  test("returns an empty account list when __session cookie is missing", async () => {
    const response = await getAccounts(createApiContext(ACCOUNTS_URL, { headers: VALID_FETCH_DEST_HEADERS }));

    expectNoStoreJsonHeaders(response);
    expect(await response.json()).toEqual({ accounts: [] });
  });

  test.each(["inactive", "", "ACTIVE", "active "])(
    "returns an empty account list when __session cookie is %j",
    async (cookieValue) => {
      const response = await getAccounts(
        createApiContext(ACCOUNTS_URL, {
          cookies: { __session: cookieValue },
          headers: VALID_FETCH_DEST_HEADERS,
        }),
      );

      expectNoStoreJsonHeaders(response);
      expect(await response.json()).toEqual({ accounts: [] });
    },
  );

  test("returns an empty account list when only unrelated cookies are active", async () => {
    const response = await getAccounts(
      createApiContext(ACCOUNTS_URL, {
        cookies: { other_session: "active" },
        headers: VALID_FETCH_DEST_HEADERS,
      }),
    );

    expectNoStoreJsonHeaders(response);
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
  ])("derives endpoints from %s with CORS and no-store headers", async (origin, requestUrl) => {
    const response = await getConfig(createApiContext(requestUrl));

    expectNoStoreJsonHeaders(response);
    expect(response.headers.get("access-control-allow-origin")).toBe("*");
    expect(await response.json()).toEqual({
      accounts_endpoint: `${origin}/made/email-provider/accounts`,
      id_assertion_endpoint: `${origin}/made/email-provider/issuance`,
      login_url: `${origin}/made/email-provider/`,
    });
  });
});
