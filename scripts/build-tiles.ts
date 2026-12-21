import { copyFile, mkdir, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sharp from "sharp";
import TileWriter from "@dasl/tile-writer";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const GRAPHEME_SEGMENTER = new Intl.Segmenter("en", { granularity: "grapheme" });
const ALLOWED_META_NAMES = new Set(["viewport", "description", "color-scheme", "theme-color", "text-scale"]);
const MAX_NAME_GRAPHEMES = 100;
const MAX_NAME_BYTES = 1000;
const MAX_DESC_GRAPHEMES = 300;
const MAX_DESC_BYTES = 3000;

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

type WriterManifest = ConstructorParameters<typeof TileWriter>[0];

export interface TileImageRef {
  src: string;
  sizes?: string;
  purpose?: string;
  label?: string;
}

export interface TileManifest {
  name: string;
  short_name?: string;
  description?: string;
  background_color?: string;
  theme_color?: string;
  categories?: string[];
  icons?: TileImageRef[];
  screenshots?: TileImageRef[];
  sizing?: Record<string, number | string>;
  resources?: Record<string, Record<string, string>>;
}

interface TilePublishInfo {
  uri: string;
  shortId?: string;
}

type TileConfig = TileManifest & { at?: TilePublishInfo };

export interface BuildTileResult {
  slug: string;
  tileDir: string;
  carPath: string;
  resourceCount: number;
  at?: { uri: string; shortId?: string; rkey: string; url: string };
}

export function parseAtTileUri(uri: string): { repo: string; collection: string; rkey: string } | null {
  const match = /^at:\/\/([^/\s]+)\/(ing\.dasl\.masl)\/([^/\s]+)$/.exec(uri.trim());
  if (!match) return null;
  return { repo: match[1], collection: match[2], rkey: match[3] };
}

export function guessContentType(filePath: string): string {
  return MIME_TYPES.get(path.extname(filePath).toLowerCase()) ?? "application/octet-stream";
}

function countGraphemes(value: string): number {
  return [...GRAPHEME_SEGMENTER.segment(value)].length;
}

function readAttribute(tag: string, attrName: string): string | undefined {
  const lowerAttr = attrName.toLowerCase();
  const attrPattern = /\b([a-z0-9:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
  for (const match of tag.matchAll(attrPattern)) {
    if (match[1].toLowerCase() === lowerAttr) {
      return match[2] ?? match[3] ?? match[4];
    }
  }
  return undefined;
}

function isDisallowedTileUrl(raw: string): boolean {
  const lower = raw.trim().toLowerCase();
  return (
    lower.startsWith("http://") ||
    lower.startsWith("https://") ||
    lower.startsWith("//") ||
    lower.startsWith("/_astro/")
  );
}

function containsDisallowedCssUrl(css: string): boolean {
  for (const match of css.matchAll(/url\(\s*(?:"([^"]*)"|'([^']*)'|([^)\s]+))\s*\)/gi)) {
    const candidate = match[1] ?? match[2] ?? match[3] ?? "";
    if (isDisallowedTileUrl(candidate)) return true;
  }
  for (const match of css.matchAll(/@import\s+(?:"([^"]*)"|'([^']*)')/gi)) {
    const candidate = match[1] ?? match[2] ?? "";
    if (isDisallowedTileUrl(candidate)) return true;
  }
  return false;
}

/**
 * Strips site-specific `<link>` and `<meta>` tags using a strict allowlist so
 * only self-contained tile metadata remains (preventing `twitter:*`, `og:*`,
 * canonical, feed, or future site metadata from leaking into Web Tiles).
 */
export function sanitizeTileHtml(html: string): string {
  const cleanLinks = html.replace(/<link\b[^>]*>/gi, (tag) => {
    const rel = readAttribute(tag, "rel")?.toLowerCase().trim() ?? "";
    const tokens = rel.split(/\s+/).filter(Boolean);
    const isIcon = tokens.includes("icon");
    if (!isIcon) return "";
    const href = readAttribute(tag, "href") ?? "";
    return isDisallowedTileUrl(href) ? "" : tag;
  });

  return cleanLinks.replace(/<meta\b[^>]*>/gi, (tag) => {
    if (readAttribute(tag, "charset") !== undefined) {
      return tag;
    }
    if (readAttribute(tag, "property") !== undefined) {
      return "";
    }
    const name = readAttribute(tag, "name")?.toLowerCase().trim();
    if (!name || !ALLOWED_META_NAMES.has(name)) {
      return "";
    }
    const content = readAttribute(tag, "content") ?? "";
    return isDisallowedTileUrl(content) ? "" : tag;
  });
}

function validateSrcsetUrls(tagName: string, srcset: string, errors: string[]): void {
  for (const candidate of srcset.split(",")) {
    const urlPart = candidate.trim().split(/\s+/)[0];
    if (urlPart && isDisallowedTileUrl(urlPart)) {
      errors.push(`Disallowed URL in <${tagName} srcset>: "${urlPart}"`);
    }
  }
}

function getCheckedAttributesForTag(tagName: string): string[] {
  if (tagName === "link") return ["href"];
  if (tagName === "object") return ["data"];
  if (tagName === "video") return ["src", "poster"];
  return ["src"];
}

function validateSubresourceTags(html: string, errors: string[]): void {
  const subresourceTagPattern = /<(script|img|link|iframe|source|audio|video|object)\b[^>]*>/gi;
  for (const match of html.matchAll(subresourceTagPattern)) {
    const tag = match[0];
    const tagName = match[1].toLowerCase();

    for (const attrName of getCheckedAttributesForTag(tagName)) {
      const value = readAttribute(tag, attrName)?.trim();
      if (value && isDisallowedTileUrl(value)) {
        errors.push(`Disallowed URL in tile: <${tagName} ${attrName}="${value}">`);
      }
    }

    if (tagName === "img" || tagName === "source") {
      const srcset = readAttribute(tag, "srcset");
      if (srcset) {
        validateSrcsetUrls(tagName, srcset, errors);
      }
    }
  }
}

export function validateTileHtml(html: string): string[] {
  const errors: string[] = [];

  if (!/<meta\b[^>]*\bcharset=/i.test(html)) {
    errors.push("Tile HTML must declare a <meta charset>.");
  }

  if (!/<title>[^<]+<\/title>/i.test(html)) {
    errors.push("Tile HTML must declare a non-empty <title>.");
  }

  for (const match of html.matchAll(/<meta\b[^>]*>/gi)) {
    const content = readAttribute(match[0], "content")?.trim();
    if (content && isDisallowedTileUrl(content)) {
      errors.push(`Disallowed external or Astro URL in <meta content="${content}">`);
    }
  }

  validateSubresourceTags(html, errors);

  for (const match of html.matchAll(/<[a-z0-9-]+\b[^>]*\bstyle\s*=\s*(?:"([^"]*)"|'([^']*)')[^>]*>/gi)) {
    const inlineStyle = match[1] ?? match[2] ?? "";
    if (containsDisallowedCssUrl(inlineStyle)) {
      errors.push("Disallowed external or Astro URL in inline style attribute.");
    }
  }

  for (const match of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi)) {
    if (containsDisallowedCssUrl(match[1])) {
      errors.push("External or Astro CSS url()/@import disallowed in tile <style>.");
    }
  }

  return errors;
}

function hasPathTraversal(tilePath: string): boolean {
  return tilePath.split("/").some((segment) => segment === "..");
}

function validateManifestMetadata(manifest: TileManifest): string[] {
  const errors: string[] = [];

  if (!manifest.name || typeof manifest.name !== "string" || !manifest.name.trim()) {
    errors.push("Tile manifest requires a non-empty 'name'.");
  } else {
    if (countGraphemes(manifest.name) > MAX_NAME_GRAPHEMES) {
      errors.push(`Tile manifest 'name' must be at most ${MAX_NAME_GRAPHEMES} graphemes.`);
    }
    if (Buffer.byteLength(manifest.name, "utf8") > MAX_NAME_BYTES) {
      errors.push(`Tile manifest 'name' must be at most ${MAX_NAME_BYTES} UTF-8 bytes.`);
    }
  }

  if (manifest.description) {
    if (countGraphemes(manifest.description) > MAX_DESC_GRAPHEMES) {
      errors.push(`Tile manifest 'description' must be at most ${MAX_DESC_GRAPHEMES} graphemes.`);
    }
    if (Buffer.byteLength(manifest.description, "utf8") > MAX_DESC_BYTES) {
      errors.push(`Tile manifest 'description' must be at most ${MAX_DESC_BYTES} UTF-8 bytes.`);
    }
  }

  return errors;
}

export function validateTileManifest(manifest: TileManifest, availablePaths: Set<string>): string[] {
  const errors = validateManifestMetadata(manifest);

  const checkMediaRefs = (refs: TileImageRef[] | undefined, label: string) => {
    if (!refs) return;
    for (const ref of refs) {
      if (!ref.src || !ref.src.startsWith("/")) {
        errors.push(`Tile ${label} src must start with '/': ${String(ref.src)}`);
      } else if (hasPathTraversal(ref.src)) {
        errors.push(`Tile ${label} src must not contain '..': ${ref.src}`);
      } else if (!availablePaths.has(ref.src)) {
        errors.push(`Tile ${label} '${ref.src}' is missing from tile resources.`);
      }
    }
  };

  checkMediaRefs(manifest.icons, "icon");
  checkMediaRefs(manifest.screenshots, "screenshot");

  return errors;
}

function parseDimensions(sizes: string | undefined): { width: number; height: number } | null {
  if (!sizes) return null;
  const match = /^(\d+)x(\d+)$/i.exec(sizes.trim());
  if (!match) return null;
  return { width: Number(match[1]), height: Number(match[2]) };
}

function assertContainedPath(rootDir: string, relPath: string): string {
  const resolvedRoot = path.resolve(rootDir);
  const resolvedTarget = path.resolve(resolvedRoot, relPath);
  if (resolvedTarget !== resolvedRoot && !resolvedTarget.startsWith(resolvedRoot + path.sep)) {
    throw new Error(`Tile asset path escapes root directory: ${relPath}`);
  }
  return resolvedTarget;
}

async function fileExists(targetPath: string): Promise<boolean> {
  try {
    await stat(targetPath);
    return true;
  } catch {
    return false;
  }
}

async function collectFiles(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)))
    .toSorted();
}

async function materializeTileAssets(
  sourceProjectDir: string,
  tileOutDir: string,
  manifest: TileManifest,
): Promise<void> {
  const tileAssetDir = path.join(sourceProjectDir, "_tile");
  const hasTileAssetDir = await fileExists(tileAssetDir);

  const requestedImages = [...(manifest.icons ?? []), ...(manifest.screenshots ?? [])];
  const rasterizedSvgRelPaths = new Set<string>();

  for (const ref of requestedImages) {
    if (!ref.src?.startsWith("/") || !ref.src.toLowerCase().endsWith(".png")) continue;
    if (hasPathTraversal(ref.src)) {
      throw new Error(`Tile image src must not contain '..': ${ref.src}`);
    }

    const relPng = ref.src.slice(1);
    const outPng = assertContainedPath(tileOutDir, relPng);
    const directPng = assertContainedPath(tileAssetDir, relPng);
    const svgRel = relPng.replace(/\.png$/i, ".svg");
    const svgSource = assertContainedPath(tileAssetDir, svgRel);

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
    const dest = assertContainedPath(tileOutDir, relPath);
    await mkdir(path.dirname(dest), { recursive: true });
    await copyFile(assertContainedPath(tileAssetDir, relPath), dest);
  }
}

export async function buildTile({
  slug,
  sourceProjectDir,
  builtProjectDir,
  tilesOutRoot,
}: {
  slug: string;
  sourceProjectDir: string;
  builtProjectDir: string;
  tilesOutRoot: string;
}): Promise<BuildTileResult> {
  const manifestPath = path.join(sourceProjectDir, "_tile.json");
  const rawConfig = JSON.parse(await readFile(manifestPath, "utf-8")) as TileConfig;
  const { at: rawAt, ...manifest } = rawConfig;

  let publishedAt: BuildTileResult["at"];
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

  const metaErrors = validateManifestMetadata(manifest);
  if (metaErrors.length > 0) {
    throw new Error(`Invalid tile manifest for '${slug}':\n- ${metaErrors.join("\n- ")}`);
  }

  const builtIndexPath = path.join(builtProjectDir, "index.html");
  if (!(await fileExists(builtIndexPath))) {
    throw new Error(
      `Missing prerendered page at ${builtIndexPath}. Run 'npm run build' before running 'npm run build:tiles'.`,
    );
  }

  const rawHtml = await readFile(builtIndexPath, "utf-8");
  const cleanHtml = sanitizeTileHtml(rawHtml);
  const htmlErrors = validateTileHtml(cleanHtml);
  if (htmlErrors.length > 0) {
    throw new Error(`Invalid tile HTML for '${slug}':\n- ${htmlErrors.join("\n- ")}`);
  }

  const tileDir = assertContainedPath(tilesOutRoot, slug);
  await rm(tileDir, { recursive: true, force: true });
  await mkdir(tileDir, { recursive: true });

  try {
    await writeFile(path.join(tileDir, "index.html"), cleanHtml, "utf-8");
    await materializeTileAssets(sourceProjectDir, tileDir, manifest);
    await writeFile(path.join(tileDir, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`, "utf-8");

    const tileFiles = await collectFiles(tileDir);
    const resourceFiles = new Map<string, string>();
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

    const writer = new TileWriter(writerManifest as unknown as WriterManifest);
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
  } catch (err) {
    await rm(tileDir, { recursive: true, force: true });
    throw err;
  }
}

export async function buildAllTiles({
  madeSourceDir = path.join(REPO_ROOT, "src", "pages", "made"),
  builtMadeDir = path.join(REPO_ROOT, "dist", "client", "made"),
  tilesOutRoot = path.join(REPO_ROOT, "dist", "tiles"),
}: {
  madeSourceDir?: string;
  builtMadeDir?: string;
  tilesOutRoot?: string;
} = {}): Promise<BuildTileResult[]> {
  const entries = await readdir(madeSourceDir, { withFileTypes: true });
  const results: BuildTileResult[] = [];

  for (const entry of entries.toSorted((a, b) => a.name.localeCompare(b.name))) {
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

async function runCli(): Promise<void> {
  const results = await buildAllTiles();
  if (results.length === 0) {
    console.log("No _tile.json manifests found under src/pages/made/.");
    return;
  }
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

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
