import fs from "node:fs";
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
  const needle = `${attrName}="${key}"`;
  const tag = html
    .split("<meta")
    .find((part) => part.includes(needle))
    ?.split(">")[0];
  return tag?.split('content="')[1]?.split('"')[0] ?? null;
}

describe("Atoll social sharing card and metadata", () => {
  it("provides a crisp 1200x630 JPEG preview under 250 KB for universal link unfurling", async () => {
    const metadata = await sharp(PREVIEW_PATH).metadata();
    const { size } = fs.statSync("src/pages/made/atoll/preview.jpg");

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
    expect(html).toContain('rel="manifest" href="/made/atoll/manifest.json"');
    expect(extractMetaContent(html, "name", "viewport")).toBe(
      "width=device-width, initial-scale=1, viewport-fit=cover",
    );
    expect(extractMetaContent(html, "name", "theme-color")).toBe("#021026");
    expect(extractMetaContent(html, "name", "mobile-web-app-capable")).toBe("yes");
    expect(extractMetaContent(html, "name", "apple-mobile-web-app-status-bar-style")).toBe("black-translucent");
    expect(extractMetaContent(html, "name", "apple-mobile-web-app-title")).toBe("Atoll");
    expect(html).toContain('id="theme-toggle-btn"');
    expect(html).toContain('id="results-receipt"');
    expect(html).toContain('id="receipt-copy-btn"');
    expect(html).toContain('id="receipt-share-btn"');
    expect(html).toContain(':root[data-theme="cdrom"]');
    expect(html).toContain("--sp-lagoon:");
    expect(html).toContain("No. —");
    expect(html).not.toContain("No. 14");
    expect(html).not.toContain('id="boat-carrier"');
    expect(html).toContain('id="player-boat"');
    expect(html).toContain('aria-rowcount="7"');
    expect(html).toContain('aria-rowindex="1"');
    expect(html).toContain('aria-colindex="1"');
    expect(html).not.toContain("data:image/svg+xml");
    expect(html.match(/class="reef-tile"/g)).toHaveLength(37);
  });

  it("serves a valid installable web app manifest with separate any/maskable icons, launch_handler, and wide/narrow screenshots", async () => {
    const { GET } = await import("./manifest.json");
    const response = await GET({} as Parameters<typeof GET>[0]);
    expect(response.headers.get("Content-Type")).toContain("application/manifest+json");
    const rawManifest = await response.text();
    expect(rawManifest).not.toContain("\n");
    const manifest = JSON.parse(rawManifest) as {
      id: string;
      name: string;
      start_url: string;
      scope: string;
      display: string;
      launch_handler: { client_mode: string };
      icons: { sizes: string; type: string; src: string; purpose: string }[];
      screenshots: { sizes: string; type: string; src: string; form_factor: string }[];
    };
    expect(manifest).toMatchObject({
      id: "/made/atoll/",
      name: "Atoll",
      start_url: "/made/atoll/",
      scope: "/made/atoll/",
      display: "standalone",
      launch_handler: { client_mode: "focus-existing" },
    });
    for (const purpose of ["any", "maskable"]) {
      for (const sizes of ["192x192", "512x512"]) {
        expect(
          manifest.icons.some((i) => i.sizes === sizes && i.type === "image/png" && i.purpose === purpose && i.src),
        ).toBe(true);
      }
    }
    for (const formFactor of ["wide", "narrow"]) {
      expect(manifest.screenshots.some((s) => s.form_factor === formFactor && s.type === "image/jpeg" && s.src)).toBe(
        true,
      );
    }
  });
});
