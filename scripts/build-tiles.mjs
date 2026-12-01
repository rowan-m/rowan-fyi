// @ts-check
import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import TileWriter from "@dasl/tile-writer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const STRIPPED_LINK_RELS = new Set([
  "alternate",
  "author",
  "canonical",
  "dns-prefetch",
  "manifest",
  "me",
  "preconnect",
  "site.standard.publication",
  "sitemap",
  "webmention",
]);

const STRIPPED_META_NAMES = new Set(["fediverse:creator", "image"]);

const MIME_TYPES = new Map([
  [".css", "text/css; charset=utf-8"],
  [".gif", "image/gif"],
  [".html", "text/html; charset=utf-8"],
  [".ico", "image/x-icon"],
  [".jpeg", "image/jpeg"],
  [".jpg", "image/jpeg"],
  [".js", "text/javascript; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".mjs", "text/javascript; charset=utf-8"],
  [".mp3", "audio/mpeg"],
  [".mp4", "video/mp4"],
  [".png", "image/png"],
  [".svg", "image/svg+xml"],
  [".txt", "text/plain; charset=utf-8"],
  [".wasm", "application/wasm"],
  [".webm", "video/webm"],
  [".webp", "image/webp"],
  [".woff", "font/woff"],
  [".woff2", "font/woff2"],
]);

/**
 * @typedef {object} TileImageRef
 * @property {string} src
 * @property {string} [sizes]
 * @property {string} [purpose]
 * @property {string} [label]
 */

/**
 * @typedef {object} TileManifest
 * @property {string} name
 * @property {string} [short_name]
 * @property {string} [description]
 * @property {string} [background_color]
 * @property {string} [theme_color]
 * @property {string[]} [categories]
 * @property {TileImageRef[]} [icons]
 * @property {TileImageRef[]} [screenshots]
 * @property {Record<string, number | string>} [sizing]
 * @property {Record<string, Record<string, string>>} [resources]
 */

/**
 * @typedef {object} TilePublishInfo
 * @property {string} uri
 * @property {string} [shortId]
 */

/**
 * @typedef {TileManifest & { at?: TilePublishInfo }} TileConfig
 */

/**
 * Parses an AT Protocol Web Tile URI (`at://<repo>/ing.dasl.masl/<rkey>`).
 *
 * @param {string} uri
 * @returns {{ repo: string; collection: string; rkey: string } | null}
 */
export function parseAtTileUri(uri) {
  const match = /^at:\/\/([^/\s]+)\/(ing\.dasl\.masl)\/([^/\s]+)$/.exec(uri.trim());
  if (!match) return null;
  return { repo: match[1], collection: match[2], rkey: match[3] };
}

/**
 * Guesses an HTTP content-type header value from a file path.
 *
 * @param {string} filePath
 * @returns {string}
 */
export function guessContentType(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME_TYPES.get(ext) ?? "application/octet-stream";
}

/**
 * Counts user-perceived graphemes in a string (used for AT lexicon bounds).
 *
 * @param {string} value
 * @returns {number}
 */
function countGraphemes(value) {
  const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });
  return [...segmenter.segment(value)].length;
}

/**
 * Extracts a quoted HTML attribute value from a single opening tag string.
 *
 * @param {string} tag
 * @param {string} attrName
 * @returns {string | undefined}
 */
function readAttribute(tag, attrName) {
  const lowerAttr = attrName.toLowerCase();
  const attrPattern = /\b([a-z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;
  for (const match of tag.matchAll(attrPattern)) {
    if (match[1].toLowerCase() === lowerAttr) {
      return match[2] ?? match[3];
    }
  }
  return undefined;
}

/**
 * Strips site-specific metadata tags (canonical, social rel=me, OpenGraph,
 * feeds, webmention, Standard.site links, resource hints) from prerendered
 * Astro HTML so the resulting tile document is clean and self-contained.
 *
 * @param {string} html
 * @returns {string}
 */
export function sanitizeTileHtml(html) {
  const withoutSiteLinks = html.replace(/<link\b[^>]*>/gi, (tag) => {
    const rel = readAttribute(tag, "rel");
    if (!rel) return tag;
    const tokens = rel.toLowerCase().trim().split(/\s+/);
    return tokens.some((token) => STRIPPED_LINK_RELS.has(token)) ? "" : tag;
  });

  return withoutSiteLinks.replace(/<meta\b[^>]*>/gi, (tag) => {
    const prop = readAttribute(tag, "property")?.toLowerCase();
    if (prop && (prop.startsWith("og:") || prop.startsWith("article:"))) {
      return "";
    }
    const name = readAttribute(tag, "name")?.toLowerCase();
    if (name && STRIPPED_META_NAMES.has(name)) {
      return "";
    }
    return tag;
  });
}

/**
 * Verifies that sanitized tile HTML declares charset + title and does not
 * reference external network subresources or site-only Astro asset paths.
 *
 * @param {string} html
 * @returns {string[]} List of validation errors (empty when valid).
 */
export function validateTileHtml(html) {
  /** @type {string[]} */
  const errors = [];

  if (!/<meta\b[^>]*\bcharset=/i.test(html)) {
    errors.push("Tile HTML must declare a <meta charset>.");
  }

  if (!/<title>[^<]+<\/title>/i.test(html)) {
    errors.push("Tile HTML must declare a non-empty <title>.");
  }

  const subresourceTagPattern = /<(script|img|link|iframe|source|audio|video)\b[^>]*>/gi;
  for (const match of html.matchAll(subresourceTagPattern)) {
    const tag = match[0];
    const tagName = match[1].toLowerCase();
    const attrName = tagName === "link" ? "href" : "src";
    const value = readAttribute(tag, attrName)?.trim();
    if (!value) continue;

    if (/^https?:\/\//i.test(value)) {
      errors.push(`External subresource URL disallowed in tile: <${tagName} ${attrName}="${value}">`);
    } else if (value.startsWith("/_astro/")) {
      errors.push(`Site-specific Astro asset path disallowed in tile: <${tagName} ${attrName}="${value}">`);
    }
  }

  const styleBlockPattern = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  for (const match of html.matchAll(styleBlockPattern)) {
    const css = match[1];
    if (/url\(\s*["']?https?:\/\//i.test(css)) {
      errors.push("External CSS url() disallowed in tile <style>.");
    }
  }

  return errors;
}

/**
 * Validates tile manifest fields and ensures every declared icon/screenshot
 * resolves to a file present in the tile output directory.
 *
 * @param {TileManifest} manifest
 * @param {Set<string>} availablePaths
 * @returns {string[]}
 */
export function validateTileManifest(manifest, availablePaths) {
  /** @type {string[]} */
  const errors = [];

  if (!manifest.name || typeof manifest.name !== "string" || !manifest.name.trim()) {
    errors.push("Tile manifest requires a non-empty 'name'.");
  } else if (countGraphemes(manifest.name) > 100) {
    errors.push("Tile manifest 'name' must be at most 100 graphemes.");
  }

  if (manifest.description && countGraphemes(manifest.description) > 300) {
    errors.push("Tile manifest 'description' must be at most 300 graphemes.");
  }

  const checkMediaRefs = (/** @type {TileImageRef[] | undefined} */ refs, /** @type {string} */ label) => {
    if (!refs) return;
    for (const ref of refs) {
      if (!ref.src || !ref.src.startsWith("/")) {
        errors.push(`Tile ${label} src must start with '/': ${String(ref.src)}`);
      } else if (!availablePaths.has(ref.src)) {
        errors.push(`Tile ${label} '${ref.src}' is missing from tile resources.`);
      }
    }
  };

  checkMediaRefs(manifest.icons, "icon");
  checkMediaRefs(manifest.screenshots, "screenshot");

  return errors;
}

/**
 * Parses a "WxH" size string (e.g. "512x512") into numeric dimensions.
 *
 * @param {string | undefined} sizes
 * @returns {{ width: number; height: number } | null}
 */
function parseDimensions(sizes) {
  if (!sizes) return null;
  const match = /^(\d+)x(\d+)$/i.exec(sizes.trim());
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

/**
 * Returns true if a file exists on disk.
 *
 * @param {string} targetPath
 * @returns {Promise<boolean>}
 */
async function fileExists(targetPath) {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

/**
 * Recursively collects relative file paths under a root directory.
 *
 * @param {string} dir
 * @param {string} [baseDir]
 * @returns {Promise<string[]>}
 */
async function collectFiles(dir, baseDir = dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  /** @type {string[]} */
  const files = [];

  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFiles(fullPath, baseDir)));
    } else if (entry.isFile()) {
      files.push(path.relative(baseDir, fullPath));
    }
  }

  return files.sort();
}

/**
 * Copies companion assets from `_tile/` and rasterizes `_tile/<name>.svg`
 * sources when the manifest requests `/<name>.png`.
 *
 * @param {string} sourceProjectDir
 * @param {string} tileOutDir
 * @param {TileManifest} manifest
 */
async function materializeTileAssets(sourceProjectDir, tileOutDir, manifest) {
  const tileAssetDir = path.join(sourceProjectDir, "_tile");
  const hasTileAssetDir = await fileExists(tileAssetDir);

  const requestedImages = [...(manifest.icons ?? []), ...(manifest.screenshots ?? [])];
  /** @type {Set<string>} */
  const rasterizedSvgRelPaths = new Set();

  for (const ref of requestedImages) {
    if (!ref.src?.startsWith("/") || !ref.src.toLowerCase().endsWith(".png")) continue;
    const relPng = ref.src.slice(1);
    const outPng = path.join(tileOutDir, relPng);
    const directPng = path.join(tileAssetDir, relPng);
    const svgRel = relPng.replace(/\.png$/i, ".svg");
    const svgSource = path.join(tileAssetDir, svgRel);

    if (hasTileAssetDir && (await fileExists(directPng))) {
      continue;
    }

    if (hasTileAssetDir && (await fileExists(svgSource))) {
      await mkdir(path.dirname(outPng), { recursive: true });
      const dims = parseDimensions(ref.sizes);
      let pipeline = sharp(svgSource);
      if (dims) {
        pipeline = pipeline.resize(dims.width, dims.height);
      }
      await pipeline.png().toFile(outPng);
      rasterizedSvgRelPaths.add(svgRel);
      continue;
    }

    if (relPng === "banner.png") {
      const fallbackPreview = path.join(sourceProjectDir, "preview.png");
      if (await fileExists(fallbackPreview)) {
        await mkdir(path.dirname(outPng), { recursive: true });
        const dims = parseDimensions(ref.sizes) ?? { width: 1280, height: 720 };
        await sharp(fallbackPreview).resize(dims.width, dims.height, { fit: "cover" }).png().toFile(outPng);
      }
    }
  }

  if (!hasTileAssetDir) return;

  const assetFiles = await collectFiles(tileAssetDir);
  for (const relPath of assetFiles) {
    const normalized = relPath.split(path.sep).join("/");
    if (rasterizedSvgRelPaths.has(normalized)) continue;
    const dest = path.join(tileOutDir, relPath);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(path.join(tileAssetDir, relPath), dest);
  }
}

/**
 * Builds a single Web Tile directory and `.tile` CAR archive for a `/made/<slug>/` project.
 *
 * @param {object} options
 * @param {string} options.slug
 * @param {string} options.sourceProjectDir
 * @param {string} options.builtProjectDir
 * @param {string} options.tilesOutRoot
 * @returns {Promise<{
 *   slug: string;
 *   tileDir: string;
 *   carPath: string;
 *   resourceCount: number;
 *   at?: { uri: string; shortId?: string; rkey: string; url: string };
 * }>}
 */
export async function buildTile({ slug, sourceProjectDir, builtProjectDir, tilesOutRoot }) {
  const manifestPath = path.join(sourceProjectDir, "_tile.json");
  /** @type {TileConfig} */
  const rawConfig = JSON.parse(await readFile(manifestPath, "utf-8"));
  const { at: rawAt, ...manifest } = rawConfig;

  /** @type {{ uri: string; shortId?: string; rkey: string; url: string } | undefined} */
  let publishedAt;
  if (rawAt !== undefined) {
    const parsed = typeof rawAt.uri === "string" ? parseAtTileUri(rawAt.uri) : null;
    if (!parsed) {
      throw new Error(`Invalid 'at.uri' in ${manifestPath}: expected 'at://<did-or-handle>/ing.dasl.masl/<rkey>'.`);
    }
    const shortId = typeof rawAt.shortId === "string" && rawAt.shortId.trim() ? rawAt.shortId.trim() : undefined;
    const urlPath = shortId ?? `${parsed.repo}/${parsed.rkey}`;
    publishedAt = {
      uri: rawAt.uri.trim(),
      ...(shortId ? { shortId } : {}),
      rkey: parsed.rkey,
      url: `https://appmosphe.re/${urlPath}`,
    };
  }

  const builtIndexPath = path.join(builtProjectDir, "index.html");
  if (!(await fileExists(builtIndexPath))) {
    throw new Error(
      `Missing prerendered page at ${builtIndexPath}. Run 'npm run build' before running 'npm run build:tiles'.`,
    );
  }

  const tileDir = path.join(tilesOutRoot, slug);
  await rm(tileDir, { recursive: true, force: true });
  await mkdir(tileDir, { recursive: true });

  const rawHtml = await readFile(builtIndexPath, "utf-8");
  const cleanHtml = sanitizeTileHtml(rawHtml);
  const htmlErrors = validateTileHtml(cleanHtml);
  if (htmlErrors.length > 0) {
    throw new Error(`Invalid tile HTML for '${slug}':\n- ${htmlErrors.join("\n- ")}`);
  }

  await writeFile(path.join(tileDir, "index.html"), cleanHtml, "utf-8");
  await materializeTileAssets(sourceProjectDir, tileDir, manifest);
  await writeFile(path.join(tileDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");

  const tileFiles = await collectFiles(tileDir);
  /** @type {Map<string, string>} */
  const resourceFiles = new Map();
  for (const relPath of tileFiles) {
    const normalized = relPath.split(path.sep).join("/");
    if (normalized === "manifest.json") continue;
    const tilePath = normalized === "index.html" ? "/" : `/${normalized}`;
    resourceFiles.set(tilePath, path.join(tileDir, relPath));
  }

  const manifestErrors = validateTileManifest(manifest, new Set(resourceFiles.keys()));
  if (manifestErrors.length > 0) {
    throw new Error(`Invalid tile manifest for '${slug}':\n- ${manifestErrors.join("\n- ")}`);
  }

  const writerManifest = structuredClone(manifest);
  const customHeaders = new Map(Object.entries(manifest.resources ?? {}));
  delete writerManifest.resources;

  const writer = new TileWriter(/** @type {any} */ (writerManifest));
  for (const [tilePath, diskPath] of resourceFiles.entries()) {
    const overrides = customHeaders.get(tilePath) ?? {};
    const contentType = overrides["content-type"] ?? guessContentType(diskPath);
    writer.addResource(tilePath, { ...overrides, "content-type": contentType }, { path: diskPath });
  }

  const carPath = path.join(tilesOutRoot, `${slug}.tile`);
  await writer.write(carPath);

  return {
    slug,
    tileDir,
    carPath,
    resourceCount: resourceFiles.size,
    ...(publishedAt ? { at: publishedAt } : {}),
  };
}

/**
 * Discovers every `/made/<slug>/` project with a `_tile.json` and builds its
 * Web Tile directory and `.tile` CAR archive into `dist/tiles/`.
 *
 * @param {object} [options]
 * @param {string} [options.madeSourceDir]
 * @param {string} [options.builtMadeDir]
 * @param {string} [options.tilesOutRoot]
 */
export async function buildAllTiles({
  madeSourceDir = path.join(REPO_ROOT, "src", "pages", "made"),
  builtMadeDir = path.join(REPO_ROOT, "dist", "client", "made"),
  tilesOutRoot = path.join(REPO_ROOT, "dist", "tiles"),
} = {}) {
  const entries = await readdir(madeSourceDir, { withFileTypes: true });
  const results = [];

  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    if (!entry.isDirectory()) continue;
    const sourceProjectDir = path.join(madeSourceDir, entry.name);
    if (!(await fileExists(path.join(sourceProjectDir, "_tile.json")))) continue;

    const result = await buildTile({
      slug: entry.name,
      sourceProjectDir,
      builtProjectDir: path.join(builtMadeDir, entry.name),
      tilesOutRoot,
    });
    results.push(result);
  }

  return results;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const results = await buildAllTiles();
  if (results.length === 0) {
    console.log("No _tile.json manifests found under src/pages/made/.");
  } else {
    for (const r of results) {
      const relDir = path.relative(REPO_ROOT, r.tileDir);
      const relCar = path.relative(REPO_ROOT, r.carPath);
      console.log(`Built tile '${r.slug}' (${r.resourceCount} resources): ${relDir}/ and ${relCar}`);
      if (r.at) {
        console.log(`  AT URI: ${r.at.uri} (rkey: ${r.at.rkey})`);
        console.log(`  Live:   ${r.at.url}`);
      }
    }
  }
}
