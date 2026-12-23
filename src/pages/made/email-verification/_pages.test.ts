import { describe, expect, it, vi } from "vitest";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import EmailVerificationPage from "./index.astro";
import PqcEmailVerificationPage from "./pqc/index.astro";
import VariantEmailVerificationPage from "./[variant]/index.astro";
import AddressVerificationPage from "./address/index.astro";
import EmailProviderPage from "../email-provider/index.astro";

vi.mock("astro:content", () => ({
  getCollection: vi.fn(async () => []),
}));

const SUBMITTED_EMAIL = "alice@example.com";
const DEMO_NAME = "Demo User";
const DEMO_STREET = "123 Example Street";
const BASE_URL = "https://rowan.fyi/made/email-verification/";
const PQC_URL = "https://rowan.fyi/made/email-verification/pqc/";
const ADDRESS_URL = "https://rowan.fyi/made/email-verification/address/";
const PROVIDER_URL = "https://rowan.fyi/made/email-provider/";
const TEST_SITE = "https://rowan.fyi";
const FAKE_STRUCTURALLY_VALID_TOKEN =
  [
    Buffer.from(JSON.stringify({ typ: "evt+jwt", alg: "ML-DSA-44" })).toString("base64url"),
    Buffer.from(JSON.stringify({ iss: "https://rowan.fyi", email: SUBMITTED_EMAIL, email_verified: true })).toString(
      "base64url",
    ),
    "c2ln",
  ].join(".") +
  "~" +
  [
    Buffer.from(JSON.stringify({ typ: "kb+jwt", alg: "ML-DSA-44" })).toString("base64url"),
    Buffer.from(JSON.stringify({ aud: TEST_SITE })).toString("base64url"),
    "c2ln",
  ].join(".");

function extractInputTagById(html: string, id: string): string {
  const idIndex = html.indexOf(`id="${id}"`);
  if (idIndex === -1) {
    throw new Error(`Could not find input element with id="${id}"`);
  }
  const tagStart = html.lastIndexOf("<input", idIndex);
  const tagEnd = html.indexOf(">", idIndex);
  if (tagStart === -1 || tagEnd === -1) {
    throw new Error(`Could not isolate <input> tag for id="${id}"`);
  }
  return html.slice(tagStart, tagEnd + 1);
}

function buildPostRequest(url: string, fields: Record<string, string>, headers?: HeadersInit): Request {
  const body = new URLSearchParams(fields);
  return new Request(url, {
    method: "POST",
    headers,
    body,
  });
}

function getAstroSetCookies(response: Response): string[] {
  const cookies = Reflect.get(response, Symbol.for("astro.cookies")) as
    { headers?: () => Iterable<string> } | undefined;
  return cookies?.headers ? [...cookies.headers()] : [];
}

describe("EVP relying party & provider SSR pages", () => {
  it("keeps the email input blank after POST without or with an invalid token on /made/email-verification/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });

    const missingHtml = await container.renderToString(EmailVerificationPage, {
      request: buildPostRequest(BASE_URL, { email: SUBMITTED_EMAIL }),
      partial: false,
    });
    expect(missingHtml).toContain("No verification token was sent by the browser.");
    expect(missingHtml).toContain("DevTools Issues panel");
    const emailInput = extractInputTagById(missingHtml, "email");
    expect(emailInput).not.toContain(SUBMITTED_EMAIL);
    expect(emailInput).not.toContain("value=");
    expect(emailInput).toContain('autocorrect="off"');

    const invalidHtml = await container.renderToString(EmailVerificationPage, {
      request: buildPostRequest(BASE_URL, { email: SUBMITTED_EMAIL, token: "invalid-token" }),
      partial: false,
    });
    expect(invalidHtml).toContain("Verification steps");
    expect(invalidHtml).toContain('<pre class="trace-json"><code>');
    expect(extractInputTagById(invalidHtml, "email")).not.toContain("value=");
  });

  it("keeps the email input blank after POST without or with an invalid token on /made/email-verification/pqc/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });

    const missingHtml = await container.renderToString(PqcEmailVerificationPage, {
      request: buildPostRequest(PQC_URL, { email: SUBMITTED_EMAIL }),
      partial: false,
    });
    expect(missingHtml).toContain("No verification token was sent by the browser.");
    expect(missingHtml).toContain("DevTools Issues panel");
    expect(extractInputTagById(missingHtml, "email")).not.toContain("value=");

    const invalidHtml = await container.renderToString(PqcEmailVerificationPage, {
      request: buildPostRequest(PQC_URL, { email: SUBMITTED_EMAIL, token: "invalid-token" }),
      partial: false,
    });
    expect(invalidHtml).toContain("Verification steps");
    expect(extractInputTagById(invalidHtml, "email")).not.toContain("value=");
  });

  it("handles multi-field address form with separate evp_rp_address_nonce, full failure trace, and street-address textarea", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });

    const noTokenHtml = await container.renderToString(AddressVerificationPage, {
      request: buildPostRequest(ADDRESS_URL, {
        name: DEMO_NAME,
        "street-address": DEMO_STREET,
        email: SUBMITTED_EMAIL,
      }),
      partial: false,
    });
    expect(noTokenHtml).toContain("Form submitted without a verification token");
    expect(noTokenHtml).toContain(SUBMITTED_EMAIL);
    expect(extractInputTagById(noTokenHtml, "name")).toContain(`value="${DEMO_NAME}"`);
    expect(noTokenHtml).toContain("<textarea");
    expect(noTokenHtml).toContain('autocomplete="street-address"');
    expect(noTokenHtml).toContain(DEMO_STREET);
    expect(extractInputTagById(noTokenHtml, "email")).not.toContain("value=");

    // Invalid token renders full EvpTraceList on failure
    const invalidTokenHtml = await container.renderToString(AddressVerificationPage, {
      request: buildPostRequest(ADDRESS_URL, {
        name: DEMO_NAME,
        "street-address": DEMO_STREET,
        email: SUBMITTED_EMAIL,
        token: "invalid-token",
      }),
      partial: false,
    });
    expect(invalidTokenHtml).toContain("Token verification failed.");
    expect(invalidTokenHtml).toContain("Verification steps");
    expect(extractInputTagById(invalidTokenHtml, "email")).not.toContain("value=");

    // Uses dedicated evp_rp_address_nonce cookie (does not collide with evp_rp_nonce)
    const missingNonceHtml = await container.renderToString(AddressVerificationPage, {
      request: buildPostRequest(ADDRESS_URL, {
        name: DEMO_NAME,
        "street-address": DEMO_STREET,
        email: SUBMITTED_EMAIL,
        token: FAKE_STRUCTURALLY_VALID_TOKEN,
      }),
      partial: false,
    });
    expect(missingNonceHtml).toContain("evp_rp_address_nonce");
    expect(missingNonceHtml).not.toContain("'evp_rp_nonce'");
  });

  it("emits Cache-Control: no-store, avoids duplicate og:title tags, and preserves cross-links across all 4 pages", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });

    const classicRes = await container.renderToResponse(EmailVerificationPage, {
      request: new Request(BASE_URL),
      partial: false,
    });
    const classicHtml = await classicRes.text();
    expect(classicRes.headers.get("cache-control")).toBe("no-store");
    expect(classicRes.headers.get("Email-Verification-Accepted-Alg-Values")).toBeNull();
    expect(classicHtml).not.toContain('http-equiv="Email-Verification-Accepted-Alg-Values"');
    expect(classicHtml.match(/property="og:title"/g)).toHaveLength(1);
    expect(classicHtml).not.toContain("[...]");
    expect(classicHtml).toContain("Verifies ML-DSA-44, ML-DSA-65, ML-DSA-87, and classical algorithms.");
    expect(classicHtml).toContain('<a href="/made/email-verification/pqc/">HTTP header</a>');
    expect(classicHtml).toContain('<a href="/made/email-verification/meta/">&lt;meta&gt; tag</a>');
    expect(classicHtml).toContain('<a href="/made/email-provider/"');
    expect(classicHtml.indexOf("<strong>Active configuration:</strong>")).toBeGreaterThan(
      classicHtml.indexOf("</form>"),
    );
    const docsStart = classicHtml.indexOf("<strong>Docs &amp; specs:</strong>");
    expect(docsStart).toBeGreaterThan(-1);
    expect(classicHtml.slice(docsStart, classicHtml.indexOf("</div>", docsStart))).toContain(
      '<a href="/made/email-verification/address/">Multi-field test form</a>',
    );

    const missingClassicNonceHtml = await container.renderToString(EmailVerificationPage, {
      request: buildPostRequest(BASE_URL, { email: SUBMITTED_EMAIL, token: FAKE_STRUCTURALLY_VALID_TOKEN }),
      partial: false,
    });
    expect(missingClassicNonceHtml).toContain("evp_rp_nonce");

    const pqcRes = await container.renderToResponse(PqcEmailVerificationPage, {
      request: new Request(PQC_URL),
      partial: false,
    });
    const pqcHtml = await pqcRes.text();
    expect(pqcRes.headers.get("cache-control")).toBe("no-store");
    expect(pqcRes.headers.get("Email-Verification-Accepted-Alg-Values")).toBe(
      "ML-DSA-44, ML-DSA-65, RS256, ES256, Ed25519",
    );
    expect(pqcHtml).not.toContain('http-equiv="Email-Verification-Accepted-Alg-Values"');
    expect(pqcHtml.match(/property="og:title"/g)).toHaveLength(1);
    expect(pqcHtml).toContain("Email-Verification-Accepted-Alg-Values: ML-DSA-44, ML-DSA-65, RS256, ES256, Ed25519");
    expect(pqcHtml).toContain('<a href="/made/email-verification/">Classic (no header)</a>');
    expect(pqcHtml).toContain('<a href="/made/email-verification/address/">Multi-field test form</a>');

    const missingPqcNonceHtml = await container.renderToString(PqcEmailVerificationPage, {
      request: buildPostRequest(PQC_URL, { email: SUBMITTED_EMAIL, token: FAKE_STRUCTURALLY_VALID_TOKEN }),
      partial: false,
    });
    expect(missingPqcNonceHtml).toContain("evp_rp_pqc_nonce");

    const addressRes = await container.renderToResponse(AddressVerificationPage, {
      request: new Request(ADDRESS_URL),
      partial: false,
    });
    const addressHtml = await addressRes.text();
    expect(addressRes.headers.get("cache-control")).toBe("no-store");
    expect(addressHtml.match(/property="og:title"/g)).toHaveLength(1);
    expect(addressHtml).toContain('<a href="/made/email-verification/">classic relying party demo</a>');
    expect(addressHtml).toContain(
      '<a href="/made/email-verification/pqc/">post-quantum (ML-DSA) relying party demo</a>',
    );
    const addressCookies = getAstroSetCookies(addressRes).join("; ");
    expect(addressCookies).toContain("evp_rp_address_nonce=");
    expect(addressCookies).toContain("Path=/made/email-verification/address/");

    const providerRes = await container.renderToResponse(EmailProviderPage, {
      request: new Request(PROVIDER_URL),
      partial: false,
    });
    const providerHtml = await providerRes.text();
    expect(providerRes.headers.get("cache-control")).toBe("no-store");
    expect(providerHtml.match(/property="og:title"/g)).toHaveLength(1);
    expect(providerHtml).toContain("ML-DSA-44");
    expect(providerHtml).toContain("ML-DSA-65");
    expect(providerHtml).toContain("RS256");
    expect(providerHtml).toContain("ES256");
    expect(providerHtml).toContain("Ed25519");
    expect(providerHtml).toContain('<a href="/made/email-verification/">Classic demo (no header)</a>');
    expect(providerHtml).toContain('<a href="/made/email-verification/pqc/">');
    expect(providerHtml).toContain('<a href="/made/email-verification/meta/">');
    expect(providerHtml).not.toContain("/made/email-verification/address/");
    expect(providerHtml).toContain('rel="noopener noreferrer"');
  });

  it("renders all dynamic EVP test variants with exact header, <head> <meta>, input markup, and nonce cookies", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });

    const cases = [
      {
        slug: "meta",
        expectedHeader: null,
        expectedMeta:
          '<meta http-equiv="Email-Verification-Accepted-Alg-Values" content="ML-DSA-44, ML-DSA-65, RS256, ES256, Ed25519">',
        expectedCookie: "evp_rp_meta_nonce=",
        expectBooleanHidden: false,
      },
      {
        slug: "meta-override",
        expectedHeader: "RS256, ES256, Ed25519",
        expectedMeta: '<meta http-equiv="Email-Verification-Accepted-Alg-Values" content="ML-DSA-44, ML-DSA-65">',
        expectedCookie: "evp_rp_meta_override_nonce=",
        expectBooleanHidden: false,
      },
      {
        slug: "mldsa-only",
        expectedHeader: "ML-DSA-44, ML-DSA-65",
        expectedMeta: null,
        expectedCookie: "evp_rp_mldsa_only_nonce=",
        expectBooleanHidden: false,
      },
      {
        slug: "classical",
        expectedHeader: "RS256, ES256, Ed25519",
        expectedMeta: null,
        expectedCookie: "evp_rp_classical_nonce=",
        expectBooleanHidden: false,
      },
      {
        slug: "hidden-attr",
        expectedHeader: "ML-DSA-44, ML-DSA-65, RS256, ES256, Ed25519",
        expectedMeta: null,
        expectedCookie: "evp_rp_hidden_attr_nonce=",
        expectBooleanHidden: true,
      },
      {
        slug: "fail-closed",
        expectedHeader: "ML-DSA-44, ML-DSA-65, RS256, ES256, Ed25519",
        expectedMeta: '<meta http-equiv="Email-Verification-Accepted-Alg-Values" content>',
        expectedCookie: "evp_rp_fail_closed_nonce=",
        expectBooleanHidden: false,
      },
    ] as const;

    for (const tc of cases) {
      const url = `${TEST_SITE}/made/email-verification/${tc.slug}/`;
      const res = await container.renderToResponse(VariantEmailVerificationPage, {
        request: new Request(url),
        params: { variant: tc.slug },
        partial: false,
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("Email-Verification-Accepted-Alg-Values")).toBe(tc.expectedHeader);

      const cookies = getAstroSetCookies(res).join("; ");
      expect(cookies).toContain(tc.expectedCookie);
      expect(cookies).toContain(`Path=/made/email-verification/${tc.slug}/`);

      const html = await res.text();
      const headEnd = html.indexOf("</head>");
      expect(headEnd).toBeGreaterThan(-1);
      const headHtml = html.slice(0, headEnd);

      if (tc.expectedMeta === null) {
        expect(headHtml).not.toContain('http-equiv="Email-Verification-Accepted-Alg-Values"');
      } else {
        expect(headHtml).toContain(tc.expectedMeta);
      }

      if (tc.expectBooleanHidden) {
        expect(html).toContain('type="text" hidden name="token"');
        expect(html).not.toContain('type="hidden" name="token"');
      } else {
        expect(html).toContain('type="hidden" name="token"');
      }

      expect(html).toContain(`href="/made/email-verification/${tc.slug}/" aria-current="page"`);
    }

    // Fail-closed POST with no token shows informational expected-behavior banner
    const failClosedPost = await container.renderToString(VariantEmailVerificationPage, {
      request: buildPostRequest(`${TEST_SITE}/made/email-verification/fail-closed/`, { email: SUBMITTED_EMAIL }),
      params: { variant: "fail-closed" },
      partial: false,
    });
    expect(failClosedPost).toContain("No token attached (expected fail-closed behavior).");

    // Unknown or non-dynamic slugs return 404 cleanly
    for (const unknownSlug of ["nonexistent", "classic", "pqc"]) {
      const notFoundRes = await container.renderToResponse(VariantEmailVerificationPage, {
        request: new Request(`${TEST_SITE}/made/email-verification/${unknownSlug}/`),
        params: { variant: unknownSlug },
        partial: false,
      });
      expect(notFoundRes.status).toBe(404);
    }
  });

  it("returns 400 cleanly on non-form POSTs and enforces Origin fallback CSRF + matching cookie delete on email-provider", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });

    const jsonPostVerifier = await container.renderToResponse(EmailVerificationPage, {
      request: new Request(BASE_URL, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email: SUBMITTED_EMAIL }),
      }),
      partial: false,
    });
    expect(jsonPostVerifier.status).toBe(400);

    const jsonPostProvider = await container.renderToResponse(EmailProviderPage, {
      request: new Request(PROVIDER_URL, {
        method: "POST",
        headers: { "content-type": "application/json", "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ action: "login" }),
      }),
      partial: false,
    });
    expect(jsonPostProvider.status).toBe(400);

    // Cross-origin Origin header when Sec-Fetch-Site is absent -> 403
    const crossOriginPost = await container.renderToResponse(EmailProviderPage, {
      request: buildPostRequest(PROVIDER_URL, { action: "login" }, { origin: "https://evil.example" }),
      partial: false,
    });
    expect(crossOriginPost.status).toBe(403);

    // Logout sets deletion Set-Cookie with matching SameSite=None; Secure; HttpOnly
    const logoutRes = await container.renderToResponse(EmailProviderPage, {
      request: buildPostRequest(PROVIDER_URL, { action: "logout" }, { "sec-fetch-site": "same-origin" }),
      partial: false,
    });
    expect(logoutRes.status).toBe(200);
    expect(logoutRes.headers.get("set-login")).toBe("logged-out");
    const setCookie = getAstroSetCookies(logoutRes).join("; ");
    expect(setCookie).toContain("__session=");
    expect(setCookie.toLowerCase()).toContain("samesite=none");
    expect(setCookie.toLowerCase()).toContain("secure");
    expect(setCookie.toLowerCase()).toContain("httponly");
  });
});
