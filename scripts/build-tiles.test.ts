import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import CarTileReader from "@dasl/tile-car-reader";
import {
  buildTile,
  guessContentType,
  parseAtTileUri,
  sanitizeTileHtml,
  validateTileHtml,
  validateTileManifest,
} from "./build-tiles.ts";

async function readStream(stream: NodeJS.ReadableStream): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

describe("Web Tile builder", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  test("sanitizeTileHtml uses a strict head-tag allowlist and strips twitter:* and og:* tags", () => {
    const input = [
      '<!DOCTYPE html><html lang="en"><head>',
      '<meta charset="utf-8">',
      '<meta name="viewport" content="width=device-width, initial-scale=1">',
      '<meta name="color-scheme" content="dark">',
      '<meta name="referrer" content="strict-origin-when-cross-origin">',
      '<link rel="canonical" href="https://rowan.fyi/made/bouncy-dvd-logo/">',
      '<link rel="me" href="https://bsky.app/profile/rowan.fyi">',
      '<link rel="site.standard.publication" href="at://did:plc:abc/site.standard.publication/123">',
      '<meta name="fediverse:creator" content="@rowan_m@mastodon.social">',
      '<link rel="author" href="https://rowan.fyi">',
      '<link rel="sitemap" href="/sitemap-index.xml">',
      '<link rel="alternate" type="application/rss+xml" href="https://rowan.fyi/rss.xml">',
      '<link rel="webmention" href="https://webmention.io/rowan.fyi/webmention">',
      "<title>Bouncing DVD logo</title>",
      '<meta name="description" content="Classic DVD logo">',
      '<meta property="og:url" content="https://rowan.fyi/made/bouncy-dvd-logo/">',
      '<meta property="article:published_time" content="2022-08-20">',
      '<meta name="image" property="og:image" content="https://rowan.fyi/_astro/preview.png">',
      '<meta name="twitter:card" content="summary_large_image">',
      '<meta name="twitter:title" content="Bouncing DVD logo">',
      '<meta name="twitter:description" content="Classic DVD logo">',
      '<meta name="twitter:image" content="https://rowan.fyi/_astro/preview.CHkAEJIe.png">',
      '<link rel="icon" href="data:image/svg+xml,&lt;svg/&gt;">',
      '<link rel="icon" href="https://rowan.fyi/favicon.ico">',
      "</head><body><style>body{background:#000}</style><main>DVD</main></body></html>",
    ].join("");

    const output = sanitizeTileHtml(input);

    expect(output).toContain('<meta charset="utf-8">');
    expect(output).toContain('<meta name="color-scheme" content="dark">');
    expect(output).toContain("<title>Bouncing DVD logo</title>");
    expect(output).toContain('<meta name="description" content="Classic DVD logo">');
    expect(output).toContain('<link rel="icon" href="data:image/svg+xml,&lt;svg/&gt;">');
    expect(output).not.toContain("rowan.fyi");
    expect(output).not.toContain("og:image");
    expect(output).not.toContain("twitter:");
    expect(output).not.toContain("_astro");
    expect(output).not.toContain("site.standard.publication");
    expect(validateTileHtml(output)).toEqual([]);
  });

  test("validateTileHtml rejects missing title/charset, protocol-relative URLs, unquoted attrs, srcset, and CSS @import", () => {
    expect(validateTileHtml("<p>no head</p>")).toHaveLength(2);

    const externalHtml = [
      '<!doctype html><meta charset="utf-8"><title>Bad</title>',
      '<script src="//cdn.example.com/app.js"></script>',
      '<img src=https://evil.example/a.png srcset="//cdn.example.com/2x.png 2x">',
      '<img src="/_astro/logo.png">',
      '<div style="background:url(https://cdn.example.com/inline.png)"></div>',
      '<style>@import "https://cdn.example.com/theme.css";</style>',
    ].join("");

    const errors = validateTileHtml(externalHtml);
    expect(errors.length).toBeGreaterThanOrEqual(6);
  });

  test("validateTileManifest verifies required fields, UTF-8 byte limits, path traversal, and resource presence", () => {
    const ok = validateTileManifest(
      {
        name: "Bouncing DVD Logo",
        description: "Test",
        icons: [{ src: "/icon.png" }],
        screenshots: [{ src: "/banner.png" }],
      },
      new Set(["/", "/icon.png", "/banner.png"]),
    );
    expect(ok).toEqual([]);

    const bad = validateTileManifest(
      {
        name: "",
        description: "a".repeat(301),
        icons: [{ src: "icon.png" }, { src: "/../escape.png" }],
        screenshots: [{ src: "/missing.png" }],
      },
      new Set(["/"]),
    );
    expect(bad).toHaveLength(5);

    const hugeBytes = validateTileManifest(
      {
        name: "👨‍👩‍👧‍👦".repeat(60),
      },
      new Set(["/"]),
    );
    expect(hugeBytes.some((e) => e.includes("UTF-8 bytes"))).toBe(true);
  });

  test("guessContentType returns expected MIME types", () => {
    expect(guessContentType("index.html")).toBe("text/html; charset=utf-8");
    expect(guessContentType("icon.png")).toBe("image/png");
    expect(guessContentType("unknown.bin")).toBe("application/octet-stream");
  });

  test("parseAtTileUri extracts repo, collection, and rkey for valid tile URIs", () => {
    expect(parseAtTileUri("at://did:plc:7dtviror2bcs32dnngqsf7ay/ing.dasl.masl/3n3mgrsktnsig")).toEqual({
      repo: "did:plc:7dtviror2bcs32dnngqsf7ay",
      collection: "ing.dasl.masl",
      rkey: "3n3mgrsktnsig",
    });
    expect(parseAtTileUri("at://rowan.fyi/ing.dasl.masl/abc123")).toEqual({
      repo: "rowan.fyi",
      collection: "ing.dasl.masl",
      rkey: "abc123",
    });
    expect(parseAtTileUri("https://appmosphe.re/@rowan.fyi/3n3mgrsktnsig")).toBeNull();
    expect(parseAtTileUri("at://rowan.fyi/app.bsky.feed.post/123")).toBeNull();
  });

  test("buildTile produces a valid directory, strips AT metadata from MASL, and writes a verifiable .tile CAR", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "rowan-fyi-tile-test-"));
    tempDirs.push(tmp);

    const sourceProjectDir = path.join(tmp, "src");
    const builtProjectDir = path.join(tmp, "built");
    const tilesOutRoot = path.join(tmp, "out");
    await mkdir(path.join(sourceProjectDir, "_tile"), { recursive: true });
    await mkdir(builtProjectDir, { recursive: true });

    await writeFile(
      path.join(sourceProjectDir, "_tile.json"),
      JSON.stringify({
        at: {
          uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/ing.dasl.masl/3n3mgrsktnsig",
          shortId: "@rowan.fyi/3n3mgrsktnsig",
        },
        name: "Test Tile",
        description: "Verifies CAR packaging",
        sizing: { width: 560, height: 350 },
        icons: [{ src: "/icon.png", sizes: "64x64" }],
        screenshots: [{ src: "/banner.png", sizes: "160x90" }],
      }),
    );

    const sampleSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#ff00ff"/></svg>';
    await writeFile(path.join(sourceProjectDir, "_tile", "icon.svg"), sampleSvg);
    await writeFile(path.join(sourceProjectDir, "_tile", "banner.svg"), sampleSvg);

    await writeFile(
      path.join(builtProjectDir, "index.html"),
      '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><link rel="canonical" href="https://rowan.fyi/made/test/"><meta name="twitter:image" content="https://rowan.fyi/_astro/preview.png"><title>Test Tile</title></head><body><main>Hello</main></body></html>',
    );

    const result = await buildTile({
      slug: "test-tile",
      sourceProjectDir,
      builtProjectDir,
      tilesOutRoot,
    });

    expect(result.resourceCount).toBe(3);
    expect(result.at).toEqual({
      uri: "at://did:plc:7dtviror2bcs32dnngqsf7ay/ing.dasl.masl/3n3mgrsktnsig",
      shortId: "@rowan.fyi/3n3mgrsktnsig",
      rkey: "3n3mgrsktnsig",
      url: "https://appmosphe.re/@rowan.fyi/3n3mgrsktnsig",
    });

    const emittedManifest = JSON.parse(await readFile(path.join(result.tileDir, "manifest.json"), "utf-8"));
    expect(emittedManifest).not.toHaveProperty("at");

    const reader = new CarTileReader(result.carPath);
    try {
      await reader.open();
      expect(reader.meta.name).toBe("Test Tile");
      expect(reader.meta.sizing).toEqual({ width: 560, height: 350 });
      expect(reader.meta).not.toHaveProperty("at");

      const root = reader.resolvePath("/");
      expect(root.ok).toBe(true);
      if (root.ok) {
        expect(root.headers["content-type"]).toBe("text/html; charset=utf-8");
        const html = (await readStream(root.createReadStream())).toString("utf-8");
        expect(html).toContain("<title>Test Tile</title>");
        expect(html).not.toContain("canonical");
        expect(html).not.toContain("twitter:image");
      }

      const icon = reader.resolvePath("/icon.png");
      expect(icon.ok).toBe(true);
      if (icon.ok) {
        expect(icon.headers["content-type"]).toBe("image/png");
        const png = await readStream(icon.createReadStream());
        expect(png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      }

      const banner = reader.resolvePath("/banner.png");
      expect(banner.ok).toBe(true);
      if (banner.ok) {
        expect(banner.headers["content-type"]).toBe("image/png");
        const png = await readStream(banner.createReadStream());
        expect(png.subarray(0, 4)).toEqual(Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      }

      const missing = reader.resolvePath("/nope");
      expect(missing.ok).toBe(false);
    } finally {
      reader.close();
    }
  });

  test("buildTile rejects invalid at.uri values and path traversal icons", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "rowan-fyi-tile-test-"));
    tempDirs.push(tmp);

    const sourceProjectDir = path.join(tmp, "src");
    const builtProjectDir = path.join(tmp, "built");
    const tilesOutRoot = path.join(tmp, "out");
    await mkdir(sourceProjectDir, { recursive: true });
    await mkdir(builtProjectDir, { recursive: true });

    await writeFile(
      path.join(sourceProjectDir, "_tile.json"),
      JSON.stringify({
        at: { uri: "https://not-an-at-uri.example" },
        name: "Bad URI Tile",
      }),
    );
    await writeFile(
      path.join(builtProjectDir, "index.html"),
      '<!DOCTYPE html><meta charset="utf-8"><title>Bad</title>',
    );

    await expect(
      buildTile({
        slug: "bad-uri",
        sourceProjectDir,
        builtProjectDir,
        tilesOutRoot,
      }),
    ).rejects.toThrow("Invalid 'at.uri'");

    await writeFile(
      path.join(sourceProjectDir, "_tile.json"),
      JSON.stringify({
        name: "Traversal Tile",
        icons: [{ src: "/../outside.png" }],
      }),
    );

    await expect(
      buildTile({
        slug: "traversal",
        sourceProjectDir,
        builtProjectDir,
        tilesOutRoot,
      }),
    ).rejects.toThrow("must not contain '..'");
  });
});
