import { describe, expect, it, vi } from "vitest";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import EmailVerificationPage from "./index.astro";
import PqcEmailVerificationPage from "./pqc/index.astro";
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
    expect(html).toContain("DevTools Issues panel");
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

  it("omits Email-Verification-Accepted-Alg-Values header and meta on /made/email-verification/ and links to PQC demo", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const response = await container.renderToResponse(EmailVerificationPage, {
      request: new Request(BASE_URL),
      partial: false,
    });
    const html = await response.text();

    expect(response.headers.get("Email-Verification-Accepted-Alg-Values")).toBeNull();
    expect(html).not.toContain('http-equiv="Email-Verification-Accepted-Alg-Values"');
    expect(html).toContain('<a href="/made/email-verification/pqc/">Post-quantum (ML-DSA) demo</a>');
    expect(html).toContain('<a href="/made/email-provider/"');
    expect(html.indexOf("<strong>Algorithms:</strong>")).toBeGreaterThan(html.indexOf("</form>"));

    const missingNonceHtml = await container.renderToString(EmailVerificationPage, {
      request: buildPostRequest(BASE_URL, { email: SUBMITTED_EMAIL, token: FAKE_STRUCTURALLY_VALID_TOKEN }),
      partial: false,
    });
    expect(missingNonceHtml).toContain("evp_rp_nonce");

    expect(html).not.toContain("Multi-field form:");
    const docsStart = html.indexOf("<strong>Docs &amp; specs:</strong>");
    expect(docsStart).toBeGreaterThan(-1);
    const docsEnd = html.indexOf("</div>", docsStart);
    const docsBox = html.slice(docsStart, docsEnd);
    expect(docsBox).toContain('<a href="/made/email-verification/address/">Multi-field test form</a>');
  });

  it("emits Email-Verification-Accepted-Alg-Values with ML-DSA and classical fallbacks on /made/email-verification/pqc/ and cross-links", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const response = await container.renderToResponse(PqcEmailVerificationPage, {
      request: new Request(PQC_URL),
      partial: false,
    });
    const html = await response.text();

    expect(response.headers.get("Email-Verification-Accepted-Alg-Values")).toBe(
      "ML-DSA-44, ML-DSA-65, RS256, ES256, Ed25519",
    );
    expect(html).not.toContain('http-equiv="Email-Verification-Accepted-Alg-Values"');
    expect(html).toContain("Email-Verification-Accepted-Alg-Values: ML-DSA-44, ML-DSA-65, RS256, ES256, Ed25519");
    expect(html).toContain('<a href="/made/email-verification/">Classic relying party demo</a>');
    expect(html).toContain('<a href="/made/email-provider/"');
    expect(html).toContain('<a href="/made/email-verification/address/">Multi-field test form</a>');

    const missingNonceHtml = await container.renderToString(PqcEmailVerificationPage, {
      request: buildPostRequest(PQC_URL, { email: SUBMITTED_EMAIL, token: FAKE_STRUCTURALLY_VALID_TOKEN }),
      partial: false,
    });
    expect(missingNonceHtml).toContain("evp_rp_pqc_nonce");
  });

  it("lists ML-DSA-44, ML-DSA-65, and classical algs and links to both relying party demos on /made/email-provider/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const html = await container.renderToString(EmailProviderPage, {
      request: new Request(PROVIDER_URL),
      partial: false,
    });

    expect(html).toContain("ML-DSA-44");
    expect(html).toContain("ML-DSA-65");
    expect(html).toContain("RS256");
    expect(html).toContain("ES256");
    expect(html).toContain("Ed25519");
    expect(html).toContain('<a href="/made/email-verification/">Classic demo (no header)</a>');
    expect(html).toContain('<a href="/made/email-verification/pqc/">');
    expect(html).not.toContain("/made/email-verification/address/");
  });

  it("links to both classic and PQC demos from /made/email-verification/address/", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: TEST_SITE } });
    const html = await container.renderToString(AddressVerificationPage, {
      request: new Request(ADDRESS_URL),
      partial: false,
    });

    expect(html).toContain('<a href="/made/email-verification/">classic relying party demo</a>');
    expect(html).toContain('<a href="/made/email-verification/pqc/">post-quantum (ML-DSA) relying party demo</a>');
  });
});
