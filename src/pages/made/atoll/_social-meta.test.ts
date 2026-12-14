import { fileURLToPath } from "node:url";
import { experimental_AstroContainer as AstroContainer } from "astro/container";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import AtollPage from "./index.astro";

vi.mock("astro:content", () => ({
  getCollection: vi.fn(async () => []),
}));

const ATOLL_PAGE_URL = "https://rowan.fyi/made/atoll/";
const SITE_ORIGIN = "https://rowan.fyi";
const PREVIEW_PATH = fileURLToPath(new URL("./preview.jpg", import.meta.url));
const MIN_PREVIEW_BYTES = 40_000;
const MAX_PREVIEW_BYTES = 250_000;

function extractMetaContent(html: string, attrName: "property" | "name", key: string): string | null {
  const targetAttr = `${attrName}="${key}"`;
  let cursor = html.indexOf(targetAttr);
  while (cursor !== -1) {
    const tagStart = html.lastIndexOf("<meta", cursor);
    const tagEnd = html.indexOf(">", cursor);
    if (tagStart !== -1 && tagEnd !== -1) {
      const tag = html.slice(tagStart, tagEnd + 1);
      const contentPrefix = 'content="';
      const contentStart = tag.indexOf(contentPrefix);
      if (contentStart !== -1) {
        const valueStart = contentStart + contentPrefix.length;
        const valueEnd = tag.indexOf('"', valueStart);
        if (valueEnd !== -1) {
          return tag.slice(valueStart, valueEnd);
        }
      }
    }
    cursor = html.indexOf(targetAttr, cursor + targetAttr.length);
  }
  return null;
}

describe("Atoll social sharing card and metadata", () => {
  it("provides a crisp 1200x630 JPEG preview under 250 KB for universal link unfurling", async () => {
    const image = sharp(PREVIEW_PATH);
    const metadata = await image.metadata();
    const { size } = await image.toBuffer({ resolveWithObject: false }).then((buf) => ({ size: buf.byteLength }));

    expect(metadata.format).toBe("jpeg");
    expect(metadata.width).toBe(1200);
    expect(metadata.height).toBe(630);
    expect(size).toBeGreaterThan(MIN_PREVIEW_BYTES);
    expect(size).toBeLessThan(MAX_PREVIEW_BYTES);
  });

  it("emits complete Open Graph and Twitter summary_large_image metadata in the rendered head", async () => {
    const container = await AstroContainer.create({ astroConfig: { site: SITE_ORIGIN } });
    const html = await container.renderToString(AtollPage, {
      request: new Request(ATOLL_PAGE_URL),
      partial: false,
    });

    const ogImage = extractMetaContent(html, "property", "og:image");
    const ogAlt = extractMetaContent(html, "property", "og:image:alt");
    const twitterImage = extractMetaContent(html, "name", "twitter:image");
    const twitterAlt = extractMetaContent(html, "name", "twitter:image:alt");

    expect(extractMetaContent(html, "property", "og:title")).toBe("Atoll");
    expect(extractMetaContent(html, "property", "og:url")).toBe(ATOLL_PAGE_URL);
    expect(extractMetaContent(html, "property", "og:site_name")).toBe("rowan.fyi");
    expect(extractMetaContent(html, "property", "og:image:width")).toBe("1200");
    expect(extractMetaContent(html, "property", "og:image:height")).toBe("630");
    expect(extractMetaContent(html, "property", "og:image:type")).toBe("image/jpeg");

    expect(ogImage).not.toBeNull();
    expect(ogImage?.startsWith(SITE_ORIGIN)).toBe(true);
    expect(new URL(ogImage ?? "").pathname.endsWith(".jpg")).toBe(true);
    expect(ogAlt).toContain("Atoll daily hexagonal lagoon puzzle");

    expect(extractMetaContent(html, "name", "twitter:card")).toBe("summary_large_image");
    expect(extractMetaContent(html, "name", "twitter:title")).toBe("Atoll — Daily Hexagonal Lagoon Puzzle");
    expect(twitterImage).toBe(ogImage);
    expect(twitterAlt).toBe(ogAlt);
    expect(html.match(/class="reef-tile"/g)).toHaveLength(37);
  });
});
