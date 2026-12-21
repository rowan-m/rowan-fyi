import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import sharp from "sharp";
import { afterEach, describe, expect, test, vi } from "vitest";
import {
  STANDARD_SITE_DID,
  STANDARD_SITE_PUBLICATION_RKEY,
  STANDARD_SITE_PUBLICATION_URI,
} from "../src/utils/standard-site";
import {
  buildDocumentRecord,
  buildPublicationRecord,
  computeRawCidV1,
  loadPosts,
  markdownToPlainText,
  parseBlueskyPostUrl,
  parseCliArgs,
  parseFrontmatter,
  prepareCoverImage,
  preparePublicationIcon,
  recordsEqual,
  syncStandardSite,
  toBlobRef,
} from "./sync-standard-site.mjs";

function resolveUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("Standard.site sync script", () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  test("computeRawCidV1 reproduces the known ATProto CID for public/img/icon-maskable.svg", async () => {
    const svg = await import("node:fs/promises").then((fs) => fs.readFile("public/img/icon-maskable.svg"));
    expect(computeRawCidV1(svg)).toBe("bafkreidwrhjm4x54ywjggo2szokdppheepz6tzeet5xqyingyzq2u7qm3q");
  });

  test("parseFrontmatter supports quoted strings, block lists, inline arrays, and optional fields", () => {
    const blockMd = [
      "---",
      'title: "Building Atoll"',
      'description: "Trying to build a daily game."',
      "pubDate: 2026-12-21",
      "blueskyUrl: https://bsky.app/profile/rowan.fyi/post/3n56hj24hqs25",
      "tags:",
      "  - games",
      "  - web",
      "---",
      "",
      "Hello **world**!",
    ].join("\n");

    const parsedBlock = parseFrontmatter(blockMd);
    expect(parsedBlock.data.title).toBe("Building Atoll");
    expect(parsedBlock.data.pubDate.toISOString()).toBe("2026-12-21T00:00:00.000Z");
    expect(parsedBlock.data.tags).toEqual(["games", "web"]);
    expect(parsedBlock.data.blueskyUrl).toBe("https://bsky.app/profile/rowan.fyi/post/3n56hj24hqs25");
    expect(parsedBlock.body.trim()).toBe("Hello **world**!");

    const inlineMd = [
      "---",
      "title: Inline tags",
      "description: Testing inline array",
      "pubDate: 2025-04-01",
      'tags: ["ai", "tools"]',
      "standardSiteDoc: 3movvj4v5nz2e",
      "---",
      "Body",
    ].join("\n");

    const parsedInline = parseFrontmatter(inlineMd);
    expect(parsedInline.data.tags).toEqual(["ai", "tools"]);
    expect(parsedInline.data.standardSiteDoc).toBe("3movvj4v5nz2e");
  });

  test("markdownToPlainText strips code fences, HTML, images, links, and formatting", () => {
    const md = [
      "## Heading",
      "",
      "Check [Atoll](/made/atoll/) and _italic_ **bold** `code`.",
      "",
      "![Screenshot](img.png)",
      "",
      "<marquee><h2>LCD</h2></marquee>",
      "",
      "```js",
      "const x = 1;",
      "```",
    ].join("\n");

    const plain = markdownToPlainText(md);
    expect(plain).toContain("Heading");
    expect(plain).toContain("Check Atoll and italic bold code.");
    expect(plain).toContain("Screenshot");
    expect(plain).toContain("LCD");
    expect(plain).not.toContain("```");
    expect(plain).not.toContain("<marquee>");
    expect(plain).not.toContain("/made/atoll/");
  });

  test("parseBlueskyPostUrl parses web URLs and AT-URIs", () => {
    expect(parseBlueskyPostUrl("https://bsky.app/profile/rowan.fyi/post/3n56hj24hqs25")).toEqual({
      handleOrDid: "rowan.fyi",
      rkey: "3n56hj24hqs25",
    });
    expect(parseBlueskyPostUrl(`at://${STANDARD_SITE_DID}/app.bsky.feed.post/3abc123`)).toEqual({
      handleOrDid: STANDARD_SITE_DID,
      rkey: "3abc123",
    });
    expect(parseBlueskyPostUrl("https://example.com/not-bsky")).toBeNull();
  });

  test("loadPosts loads all repository posts with unique valid TIDs and preserves modern-noise override", async () => {
    const posts = await loadPosts();
    expect(posts.length).toBeGreaterThanOrEqual(11);
    const rkeys = new Set(posts.map((p) => p.rkey));
    expect(rkeys.size).toBe(posts.length);

    const modernNoise = posts.find((p) => p.slug === "modern-noise");
    expect(modernNoise?.rkey).toBe("3movvj4v5nz2e");
  });

  test("preparePublicationIcon rasterizes icon-maskable.svg to a 512x512 PNG under 950KB", async () => {
    const icon = await preparePublicationIcon("public/img/icon-maskable.svg");
    expect(icon.mimeType).toBe("image/png");
    expect(icon.size).toBeLessThan(950_000);
    const meta = await sharp(icon.buffer).metadata();
    expect(meta.width).toBe(512);
    expect(meta.height).toBe(512);
  });

  test("prepareCoverImage compresses large images under 950KB JPEG", async () => {
    const cover = await prepareCoverImage("src/content/posts/fractious/fractious.png");
    expect(cover.mimeType).toBe("image/jpeg");
    expect(cover.size).toBeLessThan(950_000);
    const meta = await sharp(cover.buffer).metadata();
    expect((meta.width ?? 0) <= 1200).toBe(true);
  });

  test("parseCliArgs parses supported flags and rejects invalid ones", () => {
    expect(parseCliArgs(["--write", "--force", "--post", "building-atoll"])).toEqual({
      help: false,
      write: true,
      force: true,
      publicationOnly: false,
      skipPublication: false,
      postSlug: "building-atoll",
    });
    expect(() => parseCliArgs(["--post"])).toThrow(/--post requires/);
    expect(() => parseCliArgs(["--bogus"])).toThrow(/Unknown argument/);
  });

  test("syncStandardSite performs dry-run, writes new records, and skips unchanged records + blobs on re-run", async () => {
    const repoDir = await mkdtemp(path.join(os.tmpdir(), "standard-site-test-"));
    tempDirs.push(repoDir);

    await mkdir(path.join(repoDir, "public", "img"), { recursive: true });
    await mkdir(path.join(repoDir, "src", "content", "posts", "demo-post"), { recursive: true });

    const svgIcon = `<svg xmlns="http://www.w3.org/2000/svg" width="60" height="60" viewBox="0 0 60 60"><rect width="60" height="60" fill="#0d2a3f"/></svg>`;
    await writeFile(path.join(repoDir, "public", "img", "icon-maskable.svg"), svgIcon);

    const pngCover = await sharp({
      create: { width: 400, height: 240, channels: 3, background: { r: 20, g: 80, b: 120 } },
    })
      .png()
      .toBuffer();
    await writeFile(path.join(repoDir, "src", "content", "posts", "demo-post", "cover.png"), pngCover);

    await writeFile(
      path.join(repoDir, "src", "content", "posts", "demo-post", "index.md"),
      [
        "---",
        'title: "Demo Post"',
        'description: "Testing standard.site sync"',
        "pubDate: 2026-12-21",
        "image: cover.png",
        "blueskyUrl: https://bsky.app/profile/rowan.fyi/post/3n56hj24hqs25",
        'tags: ["web", "atproto"]',
        "---",
        "",
        "Hello from **Demo Post**.",
      ].join("\n"),
    );

    const pdsRecords = new Map<string, { uri: string; cid: string; value: Record<string, unknown> }>();
    const bskyPostKey = `app.bsky.feed.post/3n56hj24hqs25`;
    pdsRecords.set(bskyPostKey, {
      uri: `at://${STANDARD_SITE_DID}/app.bsky.feed.post/3n56hj24hqs25`,
      cid: "bafyreitestpostcid123",
      value: { $type: "app.bsky.feed.post", text: "Announcing Demo Post" },
    });

    let uploadCalls = 0;
    let putCalls = 0;

    const mockFetch = vi.fn(async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(resolveUrl(input));

      if (url.hostname === "plc.directory") {
        return new Response(
          JSON.stringify({ service: [{ id: "#atproto_pds", serviceEndpoint: "https://pds.example" }] }),
          { status: 200 },
        );
      }

      if (url.pathname === "/xrpc/com.atproto.server.createSession") {
        return new Response(JSON.stringify({ accessJwt: "jwt-123", did: STANDARD_SITE_DID, handle: "rowan.fyi" }), {
          status: 200,
        });
      }

      if (url.pathname === "/xrpc/com.atproto.repo.getRecord") {
        const collection = url.searchParams.get("collection") ?? "";
        const rkey = url.searchParams.get("rkey") ?? "";
        const found = pdsRecords.get(`${collection}/${rkey}`);
        if (!found) {
          return new Response(JSON.stringify({ error: "RecordNotFound" }), { status: 400 });
        }
        return new Response(JSON.stringify(found), { status: 200 });
      }

      if (url.pathname === "/xrpc/com.atproto.repo.uploadBlob") {
        uploadCalls++;
        const raw = init?.body instanceof Uint8Array ? Buffer.from(init.body) : Buffer.from([]);
        const mimeType = new Headers(init?.headers).get("content-type") ?? "application/octet-stream";
        const blob = toBlobRef({
          buffer: raw,
          mimeType,
          cid: computeRawCidV1(raw),
          size: raw.length,
        });
        return new Response(JSON.stringify({ blob }), { status: 200 });
      }

      if (url.pathname === "/xrpc/com.atproto.repo.putRecord") {
        putCalls++;
        const payload = JSON.parse(String(init?.body)) as {
          repo: string;
          collection: string;
          rkey: string;
          record: Record<string, unknown>;
        };
        const uri = `at://${payload.repo}/${payload.collection}/${payload.rkey}`;
        const cid = `bafyput${putCalls}`;
        pdsRecords.set(`${payload.collection}/${payload.rkey}`, { uri, cid, value: payload.record });
        return new Response(JSON.stringify({ uri, cid }), { status: 200 });
      }

      return new Response("Not Found", { status: 404 });
    }) as unknown as typeof fetch;

    const logs: string[] = [];

    // 1. Dry run: reports create for both publication & document, makes zero writes
    const dryActions = await syncStandardSite({
      repoRoot: repoDir,
      write: false,
      fetchFn: mockFetch,
      log: (m) => logs.push(m),
    });
    expect(dryActions.map((a) => `${a.kind}:${a.status}`)).toEqual(["publication:create", "document:create"]);
    expect(uploadCalls).toBe(0);
    expect(putCalls).toBe(0);

    // 2. Write run: uploads icon + cover blobs and writes both records
    const writeActions = await syncStandardSite({
      repoRoot: repoDir,
      write: true,
      handle: "rowan.fyi",
      appPassword: "test-password",
      fetchFn: mockFetch,
      log: (m) => logs.push(m),
    });
    expect(writeActions.map((a) => `${a.kind}:${a.status}`)).toEqual(["publication:create", "document:create"]);
    expect(uploadCalls).toBe(2);
    expect(putCalls).toBe(2);

    const savedPub = pdsRecords.get(`site.standard.publication/${STANDARD_SITE_PUBLICATION_RKEY}`)?.value;
    expect(savedPub?.url).toBe("https://rowan.fyi");
    expect((savedPub?.basicTheme as { accentForeground?: { r: number } })?.accentForeground?.r).toBe(240);

    const docRkey = writeActions[1].rkey;
    const savedDoc = pdsRecords.get(`site.standard.document/${docRkey}`)?.value;
    expect(savedDoc?.site).toBe(STANDARD_SITE_PUBLICATION_URI);
    expect(savedDoc?.path).toBe("/posts/demo-post/");
    expect(savedDoc?.textContent).toBe("Hello from Demo Post.");
    expect(savedDoc?.bskyPostRef).toEqual({
      uri: `at://${STANDARD_SITE_DID}/app.bsky.feed.post/3n56hj24hqs25`,
      cid: "bafyreitestpostcid123",
    });

    // 3. Second write run: both records unchanged -> zero blob uploads, zero putRecord calls
    const rerunActions = await syncStandardSite({
      repoRoot: repoDir,
      write: true,
      handle: "rowan.fyi",
      appPassword: "test-password",
      fetchFn: mockFetch,
      log: (m) => logs.push(m),
    });
    expect(rerunActions.map((a) => `${a.kind}:${a.status}`)).toEqual(["publication:unchanged", "document:unchanged"]);
    expect(uploadCalls).toBe(2);
    expect(putCalls).toBe(2);

    // Verify helper exports behave deterministically
    expect(recordsEqual(buildPublicationRecord(), buildPublicationRecord())).toBe(true);
    const loaded = await loadPosts(repoDir);
    expect(buildDocumentRecord(loaded[0]).path).toBe("/posts/demo-post/");
  });
});
