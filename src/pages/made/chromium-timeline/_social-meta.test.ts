import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import ChromiumTimelinePage from "./index.astro";

vi.mock("astro:content", () => ({
  getCollection: vi.fn(async () => []),
}));

const PAGE_URL = "https://rowan.fyi/made/chromium-timeline/";
const SITE_ORIGIN = "https://rowan.fyi";
const PREVIEW_PATH = fileURLToPath(new URL("./preview.jpg", import.meta.url));
const MIN_PREVIEW_BYTES = 40_000;
const MAX_PREVIEW_BYTES = 250_000;

function extractMetaContent(html: string, attrName: "property" | "name", key: string): string | null {
  const needle = `${attrName}="${key}"`;
  const tag = html
    .split("<meta")
    .find((part) => part.includes(needle))
    ?.split(">")[0];
  return tag?.split('content="')[1]?.split('"')[0] ?? null;
}

describe("Chromium 2026 social sharing card, favicons, and metadata", () => {
  it("provides a crisp 1200x630 JPEG preview under 250 KB and exact Dino favicons", async () => {
    const metadata = await sharp(PREVIEW_PATH).metadata();
    const { size } = fs.statSync("src/pages/made/chromium-timeline/preview.jpg");

    expect(metadata.format).toBe("jpeg");
    expect(metadata.width).toBe(1200);
    expect(metadata.height).toBe(630);
    expect(size).toBeGreaterThan(MIN_PREVIEW_BYTES);
    expect(size).toBeLessThan(MAX_PREVIEW_BYTES);

    const fav32 = await sharp("public/data/chromium-timeline/favicon-32.png").metadata();
    const apple = await sharp("public/data/chromium-timeline/apple-touch-icon.png").metadata();
    const svg = fs.readFileSync("public/data/chromium-timeline/favicon.svg", "utf8");
    expect(fav32.width).toBe(32);
    expect(fav32.height).toBe(32);
    expect(apple.width).toBe(180);
    expect(apple.height).toBe(180);
    expect(svg).toContain('viewBox="0 0 32 32"');
  });

  it("emits complete Open Graph, Twitter summary_large_image, light color-scheme, and favicon links", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: SITE_ORIGIN } });
    const html = await container.renderToString(ChromiumTimelinePage, {
      request: new Request(PAGE_URL),
      partial: false,
    });

    const ogImage = extractMetaContent(html, "property", "og:image");
    const ogAlt = extractMetaContent(html, "property", "og:image:alt");
    const twitterImage = extractMetaContent(html, "name", "twitter:image");
    const twitterAlt = extractMetaContent(html, "name", "twitter:image:alt");

    expect(extractMetaContent(html, "property", "og:title")).toBe("Chromium 2026: Year in Review");
    expect(extractMetaContent(html, "property", "og:url")).toBe(PAGE_URL);
    expect(extractMetaContent(html, "property", "og:site_name")).toBe("rowan.fyi");
    expect(extractMetaContent(html, "property", "og:image:width")).toBe("1200");
    expect(extractMetaContent(html, "property", "og:image:height")).toBe("630");
    expect(extractMetaContent(html, "property", "og:image:type")).toBe("image/jpeg");
    expect(ogImage?.startsWith(SITE_ORIGIN)).toBe(true);
    expect(new URL(ogImage ?? "").pathname.endsWith(".jpg")).toBe(true);
    expect(ogAlt).toContain("Chromium 2026");

    expect(extractMetaContent(html, "name", "twitter:card")).toBe("summary_large_image");
    expect(extractMetaContent(html, "name", "twitter:title")).toBe("Chromium 2026: Year in Review");
    expect(extractMetaContent(html, "name", "twitter:title")).not.toContain("—");
    expect(html).toContain("<noscript>");
    expect(twitterImage).toBe(ogImage);
    expect(twitterAlt).toBe(ogAlt);
    expect(extractMetaContent(html, "name", "color-scheme")).toBe("light");
    expect(extractMetaContent(html, "name", "theme-color")).toBe("#2a66ad");

    expect(html).toContain('rel="icon" type="image/svg+xml" href="/data/chromium-timeline/favicon.svg"');
    expect(html).toContain('rel="icon" type="image/png" sizes="32x32" href="/data/chromium-timeline/favicon-32.png"');
    expect(html).toContain(
      'rel="apple-touch-icon" sizes="180x180" href="/data/chromium-timeline/apple-touch-icon.png"',
    );
  });
});
