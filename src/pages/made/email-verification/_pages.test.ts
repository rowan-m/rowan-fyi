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
});
