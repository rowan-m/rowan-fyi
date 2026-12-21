import crypto from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { parseFrontmatter as parseAstroFrontmatter } from "@astrojs/markdown-remark";
import sharp from "sharp";
import {
  STANDARD_SITE_DID,
  STANDARD_SITE_PUBLICATION_RKEY,
  STANDARD_SITE_PUBLICATION_URI,
  STANDARD_SITE_SITE_URL,
  resolveStandardSiteDocRkey,
} from "../src/utils/standard-site.ts";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, "..");

const PUBLICATION_COLLECTION = "site.standard.publication";
const DOCUMENT_COLLECTION = "site.standard.document";
const BSKY_PUBLIC_API = "https://public.api.bsky.app";
const PLC_DIRECTORY_URL = "https://plc.directory";
const MAX_BLOB_BYTES = 950_000;
const FETCH_TIMEOUT_MS = 15_000;
const MAX_RETRIES = 2;
const PREP_CONCURRENCY = 4;
const RFC4648_LOWER = "abcdefghijklmnopqrstuvwxyz234567";

const PUBLICATION_METADATA = {
  url: STANDARD_SITE_SITE_URL,
  name: "It's Rowan, fyi",
  description:
    "Various personal posts from Rowan Merewood ranging over visualisation, graphics, mathematics, optical illusions, and arguably art.",
  preferences: {
    showInDiscover: true,
  },
  basicTheme: {
    $type: "site.standard.theme.basic",
    background: { $type: "site.standard.theme.color#rgb", r: 4, g: 14, b: 21 },
    foreground: { $type: "site.standard.theme.color#rgb", r: 158, g: 171, b: 189 },
    accent: { $type: "site.standard.theme.color#rgb", r: 143, g: 61, b: 61 },
    accentForeground: { $type: "site.standard.theme.color#rgb", r: 240, g: 242, b: 245 },
  },
};

export interface AtProtoBlobRef {
  $type: "blob";
  ref: { $link: string };
  mimeType: string;
  size: number;
}

export interface StrongRef {
  uri: string;
  cid: string;
}

export interface PreparedBlob {
  buffer: Buffer;
  mimeType: string;
  cid: string;
  size: number;
}

export interface PostFrontmatter {
  title: string;
  description: string;
  pubDate: Date;
  image?: string;
  imageAlt?: string;
  location?: string;
  tags?: string[];
  blueskyUrl?: string;
  mastodonUrl?: string;
  standardSiteDoc?: string;
}

export interface LoadedPost {
  slug: string;
  rkey: string;
  dirPath: string;
  imagePath?: string;
  data: PostFrontmatter;
  body: string;
}

export interface SyncAction {
  kind: "publication" | "document";
  label: string;
  collection: string;
  rkey: string;
  status: "create" | "update" | "unchanged";
  uri?: string;
}

export interface SyncOptions {
  repoRoot?: string;
  write?: boolean;
  force?: boolean;
  postSlug?: string;
  publicationOnly?: boolean;
  skipPublication?: boolean;
  handle?: string;
  appPassword?: string;
  pdsUrl?: string;
  fetchFn?: typeof fetch;
  log?: (message: string) => void;
}

interface Session {
  accessJwt: string;
  refreshJwt?: string;
  did: string;
  handle: string;
}

interface ExistingRecord {
  uri: string;
  cid: string;
  value: Record<string, unknown>;
}

function encodeBase32Lower(bytes: Uint8Array): string {
  let bits = 0;
  let value = 0;
  let out = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += RFC4648_LOWER.charAt((value >>> (bits - 5)) & 0x1f);
      bits -= 5;
    }
  }
  if (bits > 0) {
    out += RFC4648_LOWER.charAt((value << (5 - bits)) & 0x1f);
  }
  return out;
}

export function computeRawCidV1(buffer: Buffer | Uint8Array): string {
  const hash = crypto.createHash("sha256").update(buffer).digest();
  const cidBytes = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), hash]);
  return `b${encodeBase32Lower(cidBytes)}`;
}

function assertHttpsUrl(rawUrl: string, label: string): string {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid ${label}: ${rawUrl}`);
  }
  if (parsed.protocol !== "https:") {
    throw new Error(`${label} must use https: protocol (received ${parsed.protocol})`);
  }
  return parsed.toString().replace(/\/$/, "");
}

function readOptionalString(fields: Map<string, unknown>, key: string): string | undefined {
  const value = fields.get(key);
  return typeof value === "string" && value.trim() ? value : undefined;
}

export function parseFrontmatter(markdown: string, sourceLabel = "post"): { data: PostFrontmatter; body: string } {
  const normalized = markdown.replaceAll("\r\n", "\n");
  if (!normalized.startsWith("---\n")) {
    throw new Error(`Missing YAML frontmatter in ${sourceLabel}`);
  }

  const parsed = parseAstroFrontmatter(normalized, { frontmatter: "remove" });
  const fm = new Map<string, unknown>(Object.entries(parsed.frontmatter));
  const title = readOptionalString(fm, "title");
  const description = readOptionalString(fm, "description");
  const rawPubDate = fm.get("pubDate");

  if (!title || !description || !rawPubDate) {
    throw new Error(`Post ${sourceLabel} is missing required frontmatter (title, description, or pubDate)`);
  }

  const pubDate = rawPubDate instanceof Date ? rawPubDate : new Date(String(rawPubDate));
  if (Number.isNaN(pubDate.getTime())) {
    throw new Error(`Post ${sourceLabel} has invalid pubDate: ${String(rawPubDate)}`);
  }

  const rawTags = fm.get("tags");
  const tags = Array.isArray(rawTags) ? rawTags.map((item) => String(item)).filter(Boolean) : undefined;
  const image = readOptionalString(fm, "image");
  const imageAlt = readOptionalString(fm, "imageAlt");
  const location = readOptionalString(fm, "location");
  const blueskyUrl = readOptionalString(fm, "blueskyUrl");
  const mastodonUrl = readOptionalString(fm, "mastodonUrl");
  const standardSiteDoc = readOptionalString(fm, "standardSiteDoc");

  return {
    data: {
      title,
      description,
      pubDate,
      ...(image ? { image } : {}),
      ...(imageAlt ? { imageAlt } : {}),
      ...(location ? { location } : {}),
      ...(tags && tags.length > 0 ? { tags } : {}),
      ...(blueskyUrl ? { blueskyUrl } : {}),
      ...(mastodonUrl ? { mastodonUrl } : {}),
      ...(standardSiteDoc ? { standardSiteDoc } : {}),
    },
    body: parsed.content,
  };
}

function stripFencedCodeBlocks(text: string): string {
  const lines = text.split("\n");
  const kept: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (line.trimStart().startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (!inFence) {
      kept.push(line);
    }
  }
  return kept.join("\n");
}

function findBalancedParenEnd(text: string, openIdx: number): number {
  let depth = 0;
  for (let i = openIdx; i < text.length; i++) {
    const ch = text.charAt(i);
    if (ch === "(") depth++;
    else if (ch === ")") {
      depth--;
      if (depth === 0) return i;
    } else if (ch === "\n") {
      return -1;
    }
  }
  return -1;
}

function stripMarkdownLinksAndImages(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const isImage = text.charAt(i) === "!" && text.charAt(i + 1) === "[";
    const isLink = text.charAt(i) === "[";
    if (isImage || isLink) {
      const labelStart = isImage ? i + 2 : i + 1;
      const closeBracket = text.indexOf("]", labelStart);
      if (closeBracket !== -1 && text.charAt(closeBracket + 1) === "(") {
        const closeParen = findBalancedParenEnd(text, closeBracket + 1);
        if (closeParen !== -1) {
          out += text.slice(labelStart, closeBracket);
          i = closeParen + 1;
          continue;
        }
      }
    }
    out += text.charAt(i);
    i++;
  }
  return out;
}

function stripHtmlKeepingAutolinks(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    if (text.charAt(i) === "<") {
      const closeIdx = text.indexOf(">", i + 1);
      if (closeIdx !== -1) {
        const inner = text.slice(i + 1, closeIdx);
        if (/^https?:\/\/\S+$/i.test(inner)) {
          out += inner;
          i = closeIdx + 1;
          continue;
        }
        if (/^\/?[a-zA-Z!]/.test(inner)) {
          out += " ";
          i = closeIdx + 1;
          continue;
        }
      }
    }
    out += text.charAt(i);
    i++;
  }
  return out;
}

function isWordChar(ch: string): boolean {
  return /[A-Za-z0-9]/.test(ch);
}

function tryUnwrapInlineCode(text: string, i: number): { content: string; nextIndex: number } | null {
  const end = text.indexOf("`", i + 1);
  if (end === -1 || text.slice(i + 1, end).includes("\n")) return null;
  return { content: text.slice(i + 1, end), nextIndex: end + 1 };
}

function tryUnwrapEmphasis(text: string, i: number, ch: string): { content: string; nextIndex: number } | null {
  let run = 1;
  while (run < 3 && text.charAt(i + run) === ch) run++;
  const prev = i > 0 ? text.charAt(i - 1) : "";
  const next = text.charAt(i + run);
  if ((ch === "_" && isWordChar(prev)) || !next || /\s/.test(next)) return null;

  const delimiter = ch.repeat(run);
  const closeIdx = text.indexOf(delimiter, i + run);
  if (closeIdx === -1 || text.slice(i + run, closeIdx).includes("\n")) return null;
  if (ch === "_" && isWordChar(text.charAt(closeIdx + run))) return null;

  return {
    content: unwrapEmphasisDelimiters(text.slice(i + run, closeIdx)),
    nextIndex: closeIdx + run,
  };
}

function unwrapEmphasisDelimiters(text: string): string {
  let out = "";
  let i = 0;
  while (i < text.length) {
    const ch = text.charAt(i);
    let match: { content: string; nextIndex: number } | null = null;
    if (ch === "`") {
      match = tryUnwrapInlineCode(text, i);
    } else if (ch === "*" || ch === "_" || ch === "~") {
      match = tryUnwrapEmphasis(text, i, ch);
    }
    if (match) {
      out += match.content;
      i = match.nextIndex;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function stripBlockPrefix(line: string): string {
  let s = line;
  if (/^#{1,6}[ \t]+/.test(s)) {
    s = s.replace(/^#{1,6}[ \t]+/, "");
  }
  if (s.startsWith("> ")) {
    s = s.slice(2);
  } else if (s.startsWith(">")) {
    s = s.slice(1);
  }
  if (/^[-*+][ \t]+/.test(s)) {
    s = s.replace(/^[-*+][ \t]+/, "");
  } else if (/^\d+\.[ \t]+/.test(s)) {
    s = s.replace(/^\d+\.[ \t]+/, "");
  }
  return s.trimEnd();
}

/**
 * Converts Markdown + inline HTML to clean plain text in linear time (zero ReDoS),
 * preserving autolinks (`<https://...>`), `snake_case` identifiers, and balanced-paren URLs.
 */
export function markdownToPlainText(markdown: string): string {
  const withoutFences = stripFencedCodeBlocks(markdown.replaceAll("\r\n", "\n"));
  const withoutLinks = stripMarkdownLinksAndImages(withoutFences);
  const withoutHtml = stripHtmlKeepingAutolinks(withoutLinks);
  const lines = withoutHtml.split("\n").map((line) => unwrapEmphasisDelimiters(stripBlockPrefix(line)).trim());
  return lines
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function parseBlueskyPostUrl(url: string): { handleOrDid: string; rkey: string } | null {
  const trimmed = url.trim();
  const atMatch = /^at:\/\/([^/\s]+)\/app\.bsky\.feed\.post\/([^/\s]+)$/.exec(trimmed);
  if (atMatch) {
    return { handleOrDid: atMatch[1], rkey: atMatch[2] };
  }
  try {
    const parsed = new URL(trimmed);
    const segments = parsed.pathname.split("/").filter(Boolean);
    if (
      (parsed.hostname === "bsky.app" || parsed.hostname.endsWith(".bsky.app")) &&
      segments.length >= 4 &&
      segments[0] === "profile" &&
      segments[2] === "post"
    ) {
      return { handleOrDid: segments[1], rkey: segments[3] };
    }
  } catch {
    return null;
  }
  return null;
}

export function toBlobRef(prepared: PreparedBlob): AtProtoBlobRef {
  return {
    $type: "blob",
    ref: { $link: prepared.cid },
    mimeType: prepared.mimeType,
    size: prepared.size,
  };
}

export function buildPublicationRecord(iconBlob?: AtProtoBlobRef): Record<string, unknown> {
  return {
    $type: PUBLICATION_COLLECTION,
    ...PUBLICATION_METADATA,
    ...(iconBlob ? { icon: iconBlob } : {}),
  };
}

export function buildDocumentRecord(
  post: LoadedPost,
  extras: { coverImage?: AtProtoBlobRef; bskyPostRef?: StrongRef } = {},
): Record<string, unknown> {
  const textContent = markdownToPlainText(post.body);
  return {
    $type: DOCUMENT_COLLECTION,
    site: STANDARD_SITE_PUBLICATION_URI,
    path: `/posts/${post.slug}/`,
    title: post.data.title,
    description: post.data.description,
    publishedAt: post.data.pubDate.toISOString(),
    ...(textContent ? { textContent } : {}),
    ...(post.data.tags && post.data.tags.length > 0 ? { tags: post.data.tags } : {}),
    ...(extras.coverImage ? { coverImage: extras.coverImage } : {}),
    ...(extras.bskyPostRef ? { bskyPostRef: extras.bskyPostRef } : {}),
  };
}

export function recordsEqual(a: unknown, b: unknown): boolean {
  return isDeepStrictEqual(a, b);
}

function blobMatches(existingBlob: unknown, prepared: PreparedBlob): existingBlob is AtProtoBlobRef {
  if (!existingBlob || typeof existingBlob !== "object") return false;
  const candidate = existingBlob as Partial<AtProtoBlobRef>;
  return (
    candidate.ref?.$link === prepared.cid &&
    candidate.mimeType === prepared.mimeType &&
    candidate.size === prepared.size
  );
}

export async function preparePublicationIcon(svgPath: string): Promise<PreparedBlob> {
  const svgBuffer = await readFile(svgPath);
  const buffer = await sharp(svgBuffer).resize(512, 512).png({ compressionLevel: 9 }).toBuffer();
  if (buffer.length > MAX_BLOB_BYTES) {
    throw new Error(`Publication icon exceeds ${MAX_BLOB_BYTES} bytes (${buffer.length})`);
  }
  return {
    buffer,
    mimeType: "image/png",
    cid: computeRawCidV1(buffer),
    size: buffer.length,
  };
}

export async function prepareCoverImage(imagePath: string): Promise<PreparedBlob> {
  const input = await readFile(imagePath);
  for (const quality of [85, 75, 65, 55, 45]) {
    const buffer = await sharp(input)
      .resize({ width: 1200, withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: true })
      .toBuffer();
    if (buffer.length <= MAX_BLOB_BYTES) {
      return {
        buffer,
        mimeType: "image/jpeg",
        cid: computeRawCidV1(buffer),
        size: buffer.length,
      };
    }
  }
  throw new Error(`Unable to compress cover image under ${MAX_BLOB_BYTES} bytes: ${imagePath}`);
}

export async function loadPosts(repoRoot = REPO_ROOT): Promise<LoadedPost[]> {
  const postsRoot = path.join(repoRoot, "src", "content", "posts");
  const entries = await readdir(postsRoot, { withFileTypes: true });
  const posts: LoadedPost[] = [];

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const slug = entry.name;
    const dirPath = path.join(postsRoot, slug);
    const mdPath = path.join(dirPath, "index.md");
    const raw = await readFile(mdPath, "utf8");
    const { data, body } = parseFrontmatter(raw, mdPath);
    const rkey = resolveStandardSiteDocRkey(slug, data.pubDate, data.standardSiteDoc);
    const imagePath = data.image ? path.join(dirPath, data.image) : undefined;
    posts.push({ slug, rkey, dirPath, imagePath, data, body });
  }

  return posts.toSorted((a, b) => {
    const diff = a.data.pubDate.getTime() - b.data.pubDate.getTime();
    return diff !== 0 ? diff : a.slug.localeCompare(b.slug);
  });
}

async function fetchWithTimeoutAndRetry(fetchFn: typeof fetch, url: string, init: RequestInit = {}): Promise<Response> {
  let lastError: unknown;
  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    try {
      const res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
      if ((res.status === 429 || res.status >= 500) && attempt < MAX_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
      return res;
    } catch (err) {
      lastError = err;
      if (attempt < MAX_RETRIES) {
        await new Promise((resolve) => setTimeout(resolve, 250 * (attempt + 1)));
        continue;
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

export async function resolvePdsEndpoint(did: string, fetchFn: typeof fetch = fetch): Promise<string> {
  const res = await fetchWithTimeoutAndRetry(fetchFn, `${PLC_DIRECTORY_URL}/${encodeURIComponent(did)}`);
  if (!res.ok) {
    throw new Error(`Failed to resolve DID document for ${did}: HTTP ${res.status}`);
  }
  const doc = (await res.json()) as { service?: Array<{ id?: string; serviceEndpoint?: string }> };
  const pds = doc.service?.find((s) => s.id === "#atproto_pds")?.serviceEndpoint;
  if (!pds) {
    throw new Error(`No #atproto_pds service endpoint found in DID document for ${did}`);
  }
  return assertHttpsUrl(pds, "PDS endpoint");
}

async function getExistingRecord(
  pdsUrl: string,
  repo: string,
  collection: string,
  rkey: string,
  fetchFn: typeof fetch,
): Promise<ExistingRecord | null> {
  const url = `${pdsUrl}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(repo)}&collection=${encodeURIComponent(collection)}&rkey=${encodeURIComponent(rkey)}`;
  const res = await fetchWithTimeoutAndRetry(fetchFn, url);
  if (res.status === 404) {
    return null;
  }
  if (res.status === 400) {
    const body = (await res.json().catch(() => null)) as { error?: string } | null;
    if (body?.error === "RecordNotFound") {
      return null;
    }
    throw new Error(`Failed to fetch ${collection}/${rkey}: HTTP 400 (${body?.error ?? "BadRequest"})`);
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${collection}/${rkey}: HTTP ${res.status}`);
  }
  return (await res.json()) as ExistingRecord;
}

export async function resolveBskyPostRef(
  blueskyUrl: string,
  pdsUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<StrongRef | null> {
  const parsed = parseBlueskyPostUrl(blueskyUrl);
  if (!parsed) return null;

  let did = parsed.handleOrDid;
  if (!did.startsWith("did:")) {
    if (did === "rowan.fyi") {
      did = STANDARD_SITE_DID;
    } else {
      const resolveRes = await fetchWithTimeoutAndRetry(
        fetchFn,
        `${BSKY_PUBLIC_API}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(did)}`,
      );
      if (!resolveRes.ok) return null;
      const resolved = (await resolveRes.json()) as { did?: string };
      if (!resolved.did) return null;
      did = resolved.did;
    }
  }

  const host = did === STANDARD_SITE_DID ? pdsUrl : BSKY_PUBLIC_API;
  const record = await getExistingRecord(host, did, "app.bsky.feed.post", parsed.rkey, fetchFn);
  if (!record?.uri || !record?.cid) return null;
  return { uri: record.uri, cid: record.cid };
}

async function createSession(
  pdsUrl: string,
  identifier: string,
  password: string,
  fetchFn: typeof fetch,
): Promise<Session> {
  const res = await fetchWithTimeoutAndRetry(fetchFn, `${pdsUrl}/xrpc/com.atproto.server.createSession`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier, password }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`ATProto authentication failed (HTTP ${res.status}): ${detail}`);
  }
  const session = (await res.json()) as Session;
  if (session.did !== STANDARD_SITE_DID) {
    throw new Error(`Authenticated DID (${session.did}) does not match expected repo DID (${STANDARD_SITE_DID})`);
  }
  return session;
}

async function deleteSession(pdsUrl: string, session: Session, fetchFn: typeof fetch): Promise<void> {
  const token = session.refreshJwt ?? session.accessJwt;
  try {
    await fetchWithTimeoutAndRetry(fetchFn, `${pdsUrl}/xrpc/com.atproto.server.deleteSession`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch {
    // Best-effort session cleanup on exit.
  }
}

async function uploadBlob(
  pdsUrl: string,
  accessJwt: string,
  prepared: PreparedBlob,
  fetchFn: typeof fetch,
): Promise<AtProtoBlobRef> {
  const res = await fetchWithTimeoutAndRetry(fetchFn, `${pdsUrl}/xrpc/com.atproto.repo.uploadBlob`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessJwt}`,
      "Content-Type": prepared.mimeType,
    },
    body: new Uint8Array(prepared.buffer),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`Blob upload failed (HTTP ${res.status}): ${detail}`);
  }
  const data = (await res.json()) as { blob: AtProtoBlobRef };
  return data.blob;
}

async function putRecord(
  pdsUrl: string,
  accessJwt: string,
  repo: string,
  collection: string,
  rkey: string,
  record: Record<string, unknown>,
  fetchFn: typeof fetch,
): Promise<{ uri: string; cid: string }> {
  const res = await fetchWithTimeoutAndRetry(fetchFn, `${pdsUrl}/xrpc/com.atproto.repo.putRecord`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${accessJwt}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ repo, collection, rkey, record }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`putRecord failed for ${collection}/${rkey} (HTTP ${res.status}): ${detail}`);
  }
  return (await res.json()) as { uri: string; cid: string };
}

function determineStatus(
  existing: ExistingRecord | null,
  candidateRecord: Record<string, unknown>,
  force: boolean,
): SyncAction["status"] {
  if (!existing) return "create";
  if (force || !recordsEqual(existing.value, candidateRecord)) return "update";
  return "unchanged";
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  worker: (item: T) => Promise<R>,
): Promise<R[]> {
  const queue = items.map((item, index) => ({ item, index }));
  const resultMap = new Map<number, R>();

  async function runWorker(): Promise<void> {
    while (queue.length > 0) {
      const next = queue.shift();
      if (!next) return;
      resultMap.set(next.index, await worker(next.item));
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => runWorker());
  await Promise.all(workers);
  return items.map((_, index) => resultMap.get(index) as R);
}

interface SyncRecordInput {
  kind: SyncAction["kind"];
  label: string;
  logTarget: string;
  collection: string;
  rkey: string;
  defaultUri: string;
  existing: ExistingRecord | null;
  preparedBlob?: PreparedBlob;
  blobField: "icon" | "coverImage";
  baseRecord: Record<string, unknown>;
  write: boolean;
  force: boolean;
  pdsUrl: string;
  ensureSession: () => Promise<Session>;
  fetchFn: typeof fetch;
  log: (message: string) => void;
}

async function syncRecord(input: SyncRecordInput): Promise<SyncAction> {
  const existingBlob = input.existing?.value[input.blobField];
  let candidateBlob: AtProtoBlobRef | undefined;
  if (input.preparedBlob) {
    candidateBlob = blobMatches(existingBlob, input.preparedBlob) ? existingBlob : toBlobRef(input.preparedBlob);
  }

  const candidateRecord = candidateBlob ? { ...input.baseRecord, [input.blobField]: candidateBlob } : input.baseRecord;
  const status = determineStatus(input.existing, candidateRecord, input.force);
  let uri = input.existing?.uri ?? input.defaultUri;

  if (input.write && status !== "unchanged") {
    const session = await input.ensureSession();
    let finalBlob = candidateBlob;
    if (input.preparedBlob && !blobMatches(existingBlob, input.preparedBlob)) {
      finalBlob = await uploadBlob(input.pdsUrl, session.accessJwt, input.preparedBlob, input.fetchFn);
    }
    const finalRecord = finalBlob ? { ...input.baseRecord, [input.blobField]: finalBlob } : input.baseRecord;
    const putRes = await putRecord(
      input.pdsUrl,
      session.accessJwt,
      STANDARD_SITE_DID,
      input.collection,
      input.rkey,
      finalRecord,
      input.fetchFn,
    );
    uri = putRes.uri;
  }

  input.log(`  [${status.padEnd(9)}] ${input.logTarget} -> ${uri}`);
  return {
    kind: input.kind,
    label: input.label,
    collection: input.collection,
    rkey: input.rkey,
    status,
    uri,
  };
}

export async function syncStandardSite(options: SyncOptions = {}): Promise<SyncAction[]> {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const write = options.write ?? false;
  const force = options.force ?? false;
  const fetchFn = options.fetchFn ?? fetch;
  const log = options.log ?? console.log;

  const pdsUrl = options.pdsUrl
    ? assertHttpsUrl(options.pdsUrl, "ATPROTO_PDS_URL")
    : await resolvePdsEndpoint(STANDARD_SITE_DID, fetchFn);
  log(`PDS: ${pdsUrl} (${write ? "WRITE mode" : "DRY RUN"})`);

  if (write && !options.appPassword) {
    throw new Error("ATPROTO_APP_PASSWORD is required when running with --write");
  }

  let activeSession: Session | null = null;
  const ensureSession = async (): Promise<Session> => {
    if (activeSession) return activeSession;
    const handle = options.handle || "rowan.fyi";
    const password = options.appPassword ?? "";
    activeSession = await createSession(pdsUrl, handle, password, fetchFn);
    log(`Authenticated as ${activeSession.handle} (${activeSession.did})`);
    return activeSession;
  };

  const actions: SyncAction[] = [];

  try {
    if (!options.skipPublication) {
      const [existingPub, preparedIcon] = await Promise.all([
        getExistingRecord(pdsUrl, STANDARD_SITE_DID, PUBLICATION_COLLECTION, STANDARD_SITE_PUBLICATION_RKEY, fetchFn),
        preparePublicationIcon(path.join(repoRoot, "public", "img", "icon-maskable.svg")),
      ]);

      actions.push(
        await syncRecord({
          kind: "publication",
          label: "publication",
          logTarget: `publication ${STANDARD_SITE_PUBLICATION_RKEY}`,
          collection: PUBLICATION_COLLECTION,
          rkey: STANDARD_SITE_PUBLICATION_RKEY,
          defaultUri: STANDARD_SITE_PUBLICATION_URI,
          existing: existingPub,
          preparedBlob: preparedIcon,
          blobField: "icon",
          baseRecord: buildPublicationRecord(),
          write,
          force,
          pdsUrl,
          ensureSession,
          fetchFn,
          log,
        }),
      );
    }

    if (!options.publicationOnly) {
      const allPosts = await loadPosts(repoRoot);
      const targetPosts = options.postSlug ? allPosts.filter((p) => p.slug === options.postSlug) : allPosts;
      if (options.postSlug && targetPosts.length === 0) {
        throw new Error(`Post not found: ${options.postSlug}`);
      }

      const preparedPosts = await mapWithConcurrency(targetPosts, PREP_CONCURRENCY, async (post) => {
        const [existingDoc, preparedCover, bskyPostRef] = await Promise.all([
          getExistingRecord(pdsUrl, STANDARD_SITE_DID, DOCUMENT_COLLECTION, post.rkey, fetchFn),
          post.imagePath ? prepareCoverImage(post.imagePath) : Promise.resolve(undefined),
          post.data.blueskyUrl
            ? resolveBskyPostRef(post.data.blueskyUrl, pdsUrl, fetchFn).catch((err: unknown) => {
                log(`  [warn     ] failed to resolve blueskyUrl for ${post.slug}: ${String(err)}`);
                return null;
              })
            : Promise.resolve(null),
        ]);
        const baseRecord = buildDocumentRecord(post, bskyPostRef ? { bskyPostRef } : {});
        return { post, existingDoc, preparedCover, baseRecord };
      });

      for (const { post, existingDoc, preparedCover, baseRecord } of preparedPosts) {
        actions.push(
          await syncRecord({
            kind: "document",
            label: post.slug,
            logTarget: `/posts/${post.slug}/ (${post.rkey})`,
            collection: DOCUMENT_COLLECTION,
            rkey: post.rkey,
            defaultUri: `at://${STANDARD_SITE_DID}/${DOCUMENT_COLLECTION}/${post.rkey}`,
            existing: existingDoc,
            preparedBlob: preparedCover,
            blobField: "coverImage",
            baseRecord,
            write,
            force,
            pdsUrl,
            ensureSession,
            fetchFn,
            log,
          }),
        );
      }
    }
  } finally {
    if (activeSession) {
      await deleteSession(pdsUrl, activeSession, fetchFn);
    }
  }

  if (!write) {
    const pending = actions.filter((a) => a.status !== "unchanged").length;
    const suffix = pending === 1 ? "" : "s";
    const summary =
      pending > 0
        ? `\nDry run complete (${pending} record${suffix} to create/update). Re-run with --write to publish.`
        : "\nDry run complete (all records up to date).";
    log(summary);
  }

  return actions;
}

export function parseCliArgs(argv: string[]): {
  help: boolean;
  write: boolean;
  force: boolean;
  publicationOnly: boolean;
  skipPublication: boolean;
  postSlug?: string;
} {
  let values: {
    help?: boolean;
    write?: boolean;
    force?: boolean;
    "publication-only"?: boolean;
    "skip-publication"?: boolean;
    post?: string;
  };
  let positionals: string[];

  try {
    const parsed = parseArgs({
      args: argv,
      strict: true,
      allowPositionals: true,
      options: {
        help: { type: "boolean", short: "h", default: false },
        write: { type: "boolean", default: false },
        force: { type: "boolean", default: false },
        "publication-only": { type: "boolean", default: false },
        "skip-publication": { type: "boolean", default: false },
        post: { type: "string" },
      },
    });
    values = parsed.values;
    positionals = parsed.positionals;
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (msg.includes("--post")) {
      throw new Error("--post requires a post slug argument", { cause: err });
    }
    throw new Error(`Unknown argument: ${msg}`, { cause: err });
  }

  if (positionals.length > 0) {
    throw new Error(`Unknown argument: ${positionals[0]}`);
  }
  if (values.post !== undefined && (!values.post.trim() || values.post.startsWith("-"))) {
    throw new Error("--post requires a post slug argument");
  }

  return {
    help: Boolean(values.help),
    write: Boolean(values.write),
    force: Boolean(values.force),
    publicationOnly: Boolean(values["publication-only"]),
    skipPublication: Boolean(values["skip-publication"]),
    ...(values.post ? { postSlug: values.post } : {}),
  };
}

async function runCli(): Promise<void> {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    console.log(`Usage: npm run standard-site:sync -- [options]

Syncs site.standard.publication and site.standard.document records to ATProto.
Dry-run by default (reads live PDS records without writing).

Options:
  --write              Authenticate and publish create/update changes to the PDS
  --force              Re-publish records even when unchanged
  --post <slug>        Sync only a single blog post slug
  --publication-only   Sync only the site.standard.publication record
  --skip-publication   Skip the site.standard.publication record
  -h, --help           Show this help message

Environment variables:
  ATPROTO_HANDLE        Account handle or DID (default: rowan.fyi)
  ATPROTO_APP_PASSWORD  Bluesky app password (required for --write)
  ATPROTO_PDS_URL       Optional PDS URL override (auto-resolved via plc.directory)`);
    return;
  }

  await syncStandardSite({
    write: args.write,
    force: args.force,
    postSlug: args.postSlug,
    publicationOnly: args.publicationOnly,
    skipPublication: args.skipPublication,
    handle: process.env.ATPROTO_HANDLE,
    appPassword: process.env.ATPROTO_APP_PASSWORD,
    pdsUrl: process.env.ATPROTO_PDS_URL,
  });
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli().catch((err: unknown) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
