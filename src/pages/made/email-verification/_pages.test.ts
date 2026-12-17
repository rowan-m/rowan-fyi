import { describe, expect, it, vi } from "vitest";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import EmailVerificationPage from "./index.astro";
import AddressVerificationPage from "./address/index.astro";
import EmailProviderPage from "../email-provider/index.astro";

vi.mock("astro:content", () => ({
  getCollection: vi.fn(async () => []),
}));

const SUBMITTED_EMAIL = "alice@example.com";
const DEMO_NAME = "Demo User";
const DEMO_STREET = "123 Example Street";
const BASE_URL = "https://rowan.fyi/made/email-verification/";
const ADDRESS_URL = "https://rowan.fyi/made/email-verification/address/";
const PROVIDER_URL = "https://rowan.fyi/made/email-provider/";
const TEST_SITE = "https://rowan.fyi";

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

function buildPostRequest(url: string, fields: Record<string, string>): Request {
  const body = new URLSearchParams(fields);
  return new Request(url, {
    method: "POST",
    body,
  });
}

describe("EVP relying party form pages", () => {
  it("keeps the email input blank after POST without a token on /made/email-verification/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const html = await container.renderToString(EmailVerificationPage, {
      request: buildPostRequest(BASE_URL, { email: SUBMITTED_EMAIL }),
      partial: false,
    });

    expect(html).toContain("No verification token was sent by the browser.");
    const emailInput = extractInputTagById(html, "email");
    expect(emailInput).not.toContain(SUBMITTED_EMAIL);
    expect(emailInput).not.toContain("value=");
  });

  it("keeps the email input blank after POST with an invalid token on /made/email-verification/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const html = await container.renderToString(EmailVerificationPage, {
      request: buildPostRequest(BASE_URL, { email: SUBMITTED_EMAIL, token: "invalid-token" }),
      partial: false,
    });

    expect(html).toContain("Verification steps");
    const emailInput = extractInputTagById(html, "email");
    expect(emailInput).not.toContain(SUBMITTED_EMAIL);
    expect(emailInput).not.toContain("value=");
  });

  it("keeps the email input blank while keeping summary and name after POST without a token on /made/email-verification/address/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const html = await container.renderToString(AddressVerificationPage, {
      request: buildPostRequest(ADDRESS_URL, {
        name: DEMO_NAME,
        "street-address": DEMO_STREET,
        email: SUBMITTED_EMAIL,
      }),
      partial: false,
    });

    expect(html).toContain("Form submitted without a verification token");
    expect(html).toContain(SUBMITTED_EMAIL);
    const nameInput = extractInputTagById(html, "name");
    expect(nameInput).toContain(`value="${DEMO_NAME}"`);
    const emailInput = extractInputTagById(html, "email");
    expect(emailInput).not.toContain(SUBMITTED_EMAIL);
    expect(emailInput).not.toContain("value=");
  });

  it("keeps the email input blank after POST with an invalid token on /made/email-verification/address/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const html = await container.renderToString(AddressVerificationPage, {
      request: buildPostRequest(ADDRESS_URL, {
        name: DEMO_NAME,
        "street-address": DEMO_STREET,
        email: SUBMITTED_EMAIL,
        token: "invalid-token",
      }),
      partial: false,
    });

    expect(html).toContain("Token verification failed.");
    const emailInput = extractInputTagById(html, "email");
    expect(emailInput).not.toContain(SUBMITTED_EMAIL);
    expect(emailInput).not.toContain("value=");
  });

  it("links only to the primary relying party demo on /made/email-provider/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const html = await container.renderToString(EmailProviderPage, {
      request: new Request(PROVIDER_URL),
      partial: false,
    });

    expect(html).toContain("<strong>Relying party:</strong>");
    expect(html).toContain('<a href="/made/email-verification/">Try the demo</a>');
    expect(html).not.toContain("/made/email-verification/address/");
  });

  it("moves the multi-field test form link into the Docs & specs box on /made/email-verification/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const html = await container.renderToString(EmailVerificationPage, {
      request: new Request(BASE_URL),
      partial: false,
    });

    expect(html).not.toContain("Multi-field form:");
    const docsStart = html.indexOf("<strong>Docs &amp; specs:</strong>");
    expect(docsStart).toBeGreaterThan(-1);
    const docsEnd = html.indexOf("</div>", docsStart);
    const docsBox = html.slice(docsStart, docsEnd);
    expect(docsBox).toContain('<a href="/made/email-verification/address/">Multi-field test form</a>');
  });

  it("omits Email-Verification-Accepted-Alg-Values header and meta tag by default", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const response = await container.renderToResponse(EmailVerificationPage, {
      request: new Request(BASE_URL),
      partial: false,
    });
    const html = await response.text();

    expect(response.headers.get("Email-Verification-Accepted-Alg-Values")).toBeNull();
    expect(html).not.toContain('http-equiv="Email-Verification-Accepted-Alg-Values"');
    expect(html).toContain("Omitted (no header or meta tag sent");
  });

  it("emits sanitized Email-Verification-Accepted-Alg-Values HTTP header when alg_mode=header", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const response = await container.renderToResponse(EmailVerificationPage, {
      request: new Request(`${BASE_URL}?alg_mode=header&algs=ML-DSA-44,ML-DSA-65`),
      partial: false,
    });
    const html = await response.text();

    expect(response.headers.get("Email-Verification-Accepted-Alg-Values")).toBe("ML-DSA-44, ML-DSA-65");
    expect(html).not.toContain('http-equiv="Email-Verification-Accepted-Alg-Values"');
    expect(html).toContain("Email-Verification-Accepted-Alg-Values: ML-DSA-44, ML-DSA-65");
  });

  it("emits empty fail-closed HTTP header when alg_mode=header&algs=", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const response = await container.renderToResponse(EmailVerificationPage, {
      request: new Request(`${BASE_URL}?alg_mode=header&algs=`),
      partial: false,
    });

    expect(response.headers.get("Email-Verification-Accepted-Alg-Values")).toBe("");
  });

  it("emits <meta http-equiv> before <main> (in <head>) when alg_mode=meta and sanitizes untrusted algs", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const response = await container.renderToResponse(EmailVerificationPage, {
      request: new Request(`${BASE_URL}?alg_mode=meta&algs=ML-DSA-44,ML-DSA-65`),
      partial: false,
    });
    const html = await response.text();

    expect(response.headers.get("Email-Verification-Accepted-Alg-Values")).toBeNull();
    const metaTag = '<meta http-equiv="Email-Verification-Accepted-Alg-Values" content="ML-DSA-44, ML-DSA-65">';
    const metaIndex = html.indexOf(metaTag);
    const mainIndex = html.indexOf("<main>");
    expect(metaIndex).toBeGreaterThan(-1);
    expect(mainIndex).toBeGreaterThan(metaIndex);

    // XSS / injection payload is strictly stripped to empty fail-closed content
    const xssRes = await container.renderToResponse(EmailVerificationPage, {
      request: new Request(`${BASE_URL}?alg_mode=meta&algs=${encodeURIComponent('"><script>alert(1)</script>')}`),
      partial: false,
    });
    const xssHtml = await xssRes.text();
    expect(xssHtml).toMatch(/<meta http-equiv="Email-Verification-Accepted-Alg-Values" content(?:="")?>/);
    expect(xssHtml).not.toContain("<script>alert(1)</script>");
  });

  it("renders advertised ML-DSA-44 algorithms and handles issuer algorithm mode POST & Cookie on /made/email-provider/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const defaultHtml = await container.renderToString(EmailProviderPage, {
      request: new Request(PROVIDER_URL),
      partial: false,
    });

    expect(defaultHtml).toContain("ML-DSA-44");
    expect(defaultHtml).toContain("All (default)");
    expect(defaultHtml).toContain("Post-quantum only");
    expect(defaultHtml).toContain("Classical only");

    const classicalRes = await container.renderToResponse(EmailProviderPage, {
      request: buildPostRequest(PROVIDER_URL, { action: "set-algs", mode: "classical" }),
      partial: false,
    });
    const classicalHtml = await classicalRes.text();
    expect(classicalHtml).toContain("[&quot;RS256&quot;,&quot;ES256&quot;,&quot;Ed25519&quot;]");

    const cookieHtml = await container.renderToString(EmailProviderPage, {
      request: new Request(PROVIDER_URL, {
        headers: { cookie: "evp_issuer_algs=pqc" },
      }),
      partial: false,
    });
    expect(cookieHtml).toContain("[&quot;ML-DSA-44&quot;]");
  });
});
