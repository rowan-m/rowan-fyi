// @ts-check
import crypto from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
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

/**
 * @typedef {object} AtProtoBlobRef
 * @property {"blob"} $type
 * @property {{ $link: string }} ref
 * @property {string} mimeType
 * @property {number} size
 */

/**
 * @typedef {object} StrongRef
 * @property {string} uri
 * @property {string} cid
 */

/**
 * @typedef {object} PreparedBlob
 * @property {Buffer} buffer
 * @property {string} mimeType
 * @property {string} cid
 * @property {number} size
 */

/**
 * @typedef {object} PostFrontmatter
 * @property {string} title
 * @property {string} description
 * @property {Date} pubDate
 * @property {string} [image]
 * @property {string} [imageAlt]
 * @property {string} [location]
 * @property {string[]} [tags]
 * @property {string} [blueskyUrl]
 * @property {string} [mastodonUrl]
 * @property {string} [standardSiteDoc]
 */

/**
 * @typedef {object} LoadedPost
 * @property {string} slug
 * @property {string} rkey
 * @property {string} dirPath
 * @property {string} [imagePath]
 * @property {PostFrontmatter} data
 * @property {string} body
 */

/**
 * @typedef {object} SyncAction
 * @property {"publication" | "document"} kind
 * @property {string} label
 * @property {string} collection
 * @property {string} rkey
 * @property {"create" | "update" | "unchanged"} status
 * @property {string} [uri]
 */

/**
 * @typedef {object} SyncOptions
 * @property {string} [repoRoot]
 * @property {boolean} [write]
 * @property {boolean} [force]
 * @property {string} [postSlug]
 * @property {boolean} [publicationOnly]
 * @property {boolean} [skipPublication]
 * @property {string} [handle]
 * @property {string} [appPassword]
 * @property {string} [pdsUrl]
 * @property {typeof fetch} [fetchFn]
 * @property {(message: string) => void} [log]
 */

/**
 * Encodes bytes into RFC 4648 lowercase base32 without padding.
 *
 * @param {Uint8Array} bytes
 * @returns {string}
 */
function encodeBase32Lower(bytes) {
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

/**
 * Computes the exact ATProto raw CIDv1 (`b` + base32lower of `0x01 0x55 0x12 0x20` + SHA-256)
 * for a blob buffer so unchanged blobs can be detected locally before uploading.
 *
 * @param {Buffer | Uint8Array} buffer
 * @returns {string}
 */
export function computeRawCidV1(buffer) {
  const hash = crypto.createHash("sha256").update(buffer).digest();
  const cidBytes = Buffer.concat([Buffer.from([0x01, 0x55, 0x12, 0x20]), hash]);
  return `b${encodeBase32Lower(cidBytes)}`;
}

/**
 * Parses a YAML scalar string (handles double-quoted, single-quoted, and bare scalars).
 *
 * @param {string} raw
 * @returns {string}
 */
function parseYamlScalar(raw) {
  const trimmed = raw.trim();
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    try {
      return String(JSON.parse(trimmed));
    } catch {
      return trimmed.slice(1, -1);
    }
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return trimmed.slice(1, -1).replaceAll("''", "'");
  }
  return trimmed;
}

/**
 * Parses a YAML flow sequence like `["ai", "llm"]` or `[a, b]`.
 *
 * @param {string} raw
 * @returns {string[]}
 */
function parseYamlInlineArray(raw) {
  const trimmed = raw.trim();
  if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
    return [];
  }
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) {
      return parsed.map((item) => String(item));
    }
  } catch {
    // Fall back to comma-split for unquoted or single-quoted YAML items
  }
  return inner
    .split(",")
    .map((item) => parseYamlScalar(item))
    .filter(Boolean);
}

/**
 * Parses Markdown YAML frontmatter and returns `{ data, body }`.
 *
 * @param {string} markdown
 * @param {string} [sourceLabel]
 * @returns {{ data: PostFrontmatter; body: string }}
 */
export function parseFrontmatter(markdown, sourceLabel = "post") {
  const normalized = markdown.replaceAll("\r\n", "\n");
  const match = /^---\n([\s\S]*?)\n---\n?([\s\S]*)$/.exec(normalized);
  if (!match) {
    throw new Error(`Missing YAML frontmatter in ${sourceLabel}`);
  }

  const rawFrontmatter = match[1];
  const body = match[2];
  /** @type {Record<string, string | string[]>} */
  const fields = {};
  const lines = rawFrontmatter.split("\n");

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim() || line.trim().startsWith("#")) continue;

    const keyMatch = /^([A-Za-z0-9_]+):(?:\s*(.*))?$/.exec(line);
    if (!keyMatch) continue;

    const key = keyMatch[1];
    const valuePart = (keyMatch[2] ?? "").trim();

    if (valuePart === "") {
      /** @type {string[]} */
      const items = [];
      while (i + 1 < lines.length) {
        const listMatch = /^\s+-\s+(.*)$/.exec(lines[i + 1]);
        if (!listMatch) break;
        items.push(parseYamlScalar(listMatch[1]));
        i++;
      }
      if (items.length > 0) {
        fields[key] = items;
      }
    } else if (valuePart.startsWith("[") && valuePart.endsWith("]")) {
      fields[key] = parseYamlInlineArray(valuePart);
    } else {
      fields[key] = parseYamlScalar(valuePart);
    }
  }

  const title = typeof fields.title === "string" ? fields.title : "";
  const description = typeof fields.description === "string" ? fields.description : "";
  const rawPubDate = typeof fields.pubDate === "string" ? fields.pubDate : "";

  if (!title || !description || !rawPubDate) {
    throw new Error(`Post ${sourceLabel} is missing required frontmatter (title, description, or pubDate)`);
  }

  const pubDate = new Date(rawPubDate);
  if (Number.isNaN(pubDate.getTime())) {
    throw new Error(`Post ${sourceLabel} has invalid pubDate: ${rawPubDate}`);
  }

  /** @type {PostFrontmatter} */
  const data = {
    title,
    description,
    pubDate,
    ...(typeof fields.image === "string" ? { image: fields.image } : {}),
    ...(typeof fields.imageAlt === "string" ? { imageAlt: fields.imageAlt } : {}),
    ...(typeof fields.location === "string" ? { location: fields.location } : {}),
    ...(Array.isArray(fields.tags) && fields.tags.length > 0 ? { tags: fields.tags } : {}),
    ...(typeof fields.blueskyUrl === "string" ? { blueskyUrl: fields.blueskyUrl } : {}),
    ...(typeof fields.mastodonUrl === "string" ? { mastodonUrl: fields.mastodonUrl } : {}),
    ...(typeof fields.standardSiteDoc === "string" ? { standardSiteDoc: fields.standardSiteDoc } : {}),
  };

  return { data, body };
}

/**
 * Strips Markdown and HTML formatting to produce plain text for `site.standard.document.textContent`
 * (used by Bluesky to compute estimated reading time and by indexers for search).
 *
 * @param {string} markdown
 * @returns {string}
 */
export function markdownToPlainText(markdown) {
  return markdown
    .replaceAll("\r\n", "\n")
    .replace(/^```[^\n]*\n[\s\S]*?^```$/gm, " ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/<[^>]+>/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^>\s?/gm, "")
    .replace(/^[-*+]\s+/gm, "")
    .replace(/^\d+\.\s+/gm, "")
    .replace(/[*_~]{1,3}([^*_~]+)[*_~]{1,3}/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

/**
 * Parses a Bluesky web post URL (`https://bsky.app/profile/<handle-or-did>/post/<rkey>`)
 * or AT-URI (`at://<did>/app.bsky.feed.post/<rkey>`).
 *
 * @param {string} url
 * @returns {{ handleOrDid: string; rkey: string } | null}
 */
export function parseBlueskyPostUrl(url) {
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

/**
 * Builds an ATProto blob reference object from a prepared local blob.
 *
 * @param {PreparedBlob} prepared
 * @returns {AtProtoBlobRef}
 */
export function toBlobRef(prepared) {
  return {
    $type: "blob",
    ref: { $link: prepared.cid },
    mimeType: prepared.mimeType,
    size: prepared.size,
  };
}

/**
 * Builds the `site.standard.publication` record payload.
 *
 * @param {AtProtoBlobRef} [iconBlob]
 * @returns {Record<string, unknown>}
 */
export function buildPublicationRecord(iconBlob) {
  return {
    $type: PUBLICATION_COLLECTION,
    ...PUBLICATION_METADATA,
    ...(iconBlob ? { icon: iconBlob } : {}),
  };
}

/**
 * Builds the `site.standard.document` record payload for a blog post.
 *
 * @param {LoadedPost} post
 * @param {{ coverImage?: AtProtoBlobRef; bskyPostRef?: StrongRef }} [extras]
 * @returns {Record<string, unknown>}
 */
export function buildDocumentRecord(post, extras = {}) {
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

/**
 * Canonicalizes a JSON-compatible value with sorted object keys for deterministic comparison.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function canonicalize(value) {
  if (Array.isArray(value)) {
    return value.map(canonicalize);
  }
  if (value && typeof value === "object") {
    /** @type {Record<string, unknown>} */
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      const entry = /** @type {Record<string, unknown>} */ (value)[key];
      if (entry !== undefined) {
        sorted[key] = canonicalize(entry);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Returns true if two ATProto record objects have identical canonical JSON representations.
 *
 * @param {unknown} a
 * @param {unknown} b
 * @returns {boolean}
 */
export function recordsEqual(a, b) {
  return JSON.stringify(canonicalize(a)) === JSON.stringify(canonicalize(b));
}

/**
 * Checks whether an existing blob field on a PDS record already matches a prepared local blob.
 *
 * @param {unknown} existingBlob
 * @param {PreparedBlob} prepared
 * @returns {existingBlob is AtProtoBlobRef}
 */
function blobMatches(existingBlob, prepared) {
  if (!existingBlob || typeof existingBlob !== "object") return false;
  const candidate = /** @type {Partial<AtProtoBlobRef>} */ (existingBlob);
  return (
    candidate.ref?.$link === prepared.cid &&
    candidate.mimeType === prepared.mimeType &&
    candidate.size === prepared.size
  );
}

/**
 * Rasterizes the maskable publication SVG icon to a 512x512 PNG for ATProto `site.standard.publication.icon`.
 *
 * @param {string} svgPath
 * @returns {Promise<PreparedBlob>}
 */
export async function preparePublicationIcon(svgPath) {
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

/**
 * Resizes and JPEG-compresses a post's cover image to stay under ATProto's 1 MB blob limit.
 *
 * @param {string} imagePath
 * @returns {Promise<PreparedBlob>}
 */
export async function prepareCoverImage(imagePath) {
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

/**
 * Loads all blog posts from `src/content/posts/<slug>/index.md`, sorted oldest-first by pubDate.
 *
 * @param {string} [repoRoot]
 * @returns {Promise<LoadedPost[]>}
 */
export async function loadPosts(repoRoot = REPO_ROOT) {
  const postsRoot = path.join(repoRoot, "src", "content", "posts");
  const entries = await readdir(postsRoot, { withFileTypes: true });
  /** @type {LoadedPost[]} */
  const posts = [];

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

  return posts.sort((a, b) => {
    const diff = a.data.pubDate.getTime() - b.data.pubDate.getTime();
    return diff !== 0 ? diff : a.slug.localeCompare(b.slug);
  });
}

/**
 * Resolves the PDS endpoint for a DID from `plc.directory`.
 *
 * @param {string} did
 * @param {typeof fetch} fetchFn
 * @returns {Promise<string>}
 */
export async function resolvePdsEndpoint(did, fetchFn = fetch) {
  const res = await fetchFn(`${PLC_DIRECTORY_URL}/${encodeURIComponent(did)}`);
  if (!res.ok) {
    throw new Error(`Failed to resolve DID document for ${did}: HTTP ${res.status}`);
  }
  const doc = /** @type {{ service?: Array<{ id?: string; serviceEndpoint?: string }> }} */ (await res.json());
  const pds = doc.service?.find((s) => s.id === "#atproto_pds")?.serviceEndpoint;
  if (!pds) {
    throw new Error(`No #atproto_pds service endpoint found in DID document for ${did}`);
  }
  return pds.replace(/\/$/, "");
}

/**
 * Fetches an existing ATProto record, returning `null` if not found (HTTP 400/404).
 *
 * @param {string} pdsUrl
 * @param {string} repo
 * @param {string} collection
 * @param {string} rkey
 * @param {typeof fetch} fetchFn
 * @returns {Promise<{ uri: string; cid: string; value: Record<string, unknown> } | null>}
 */
async function getExistingRecord(pdsUrl, repo, collection, rkey, fetchFn) {
  const url = `${pdsUrl}/xrpc/com.atproto.repo.getRecord?repo=${encodeURIComponent(repo)}&collection=${encodeURIComponent(collection)}&rkey=${encodeURIComponent(rkey)}`;
  const res = await fetchFn(url);
  if (res.status === 400 || res.status === 404) {
    return null;
  }
  if (!res.ok) {
    throw new Error(`Failed to fetch ${collection}/${rkey}: HTTP ${res.status}`);
  }
  return /** @type {{ uri: string; cid: string; value: Record<string, unknown> }} */ (await res.json());
}

/**
 * Resolves a Bluesky post URL to a `com.atproto.repo.strongRef` (`{ uri, cid }`).
 *
 * @param {string} blueskyUrl
 * @param {string} pdsUrl
 * @param {typeof fetch} fetchFn
 * @returns {Promise<StrongRef | null>}
 */
export async function resolveBskyPostRef(blueskyUrl, pdsUrl, fetchFn = fetch) {
  const parsed = parseBlueskyPostUrl(blueskyUrl);
  if (!parsed) return null;

  let did = parsed.handleOrDid;
  if (!did.startsWith("did:")) {
    if (did === "rowan.fyi") {
      did = STANDARD_SITE_DID;
    } else {
      const resolveRes = await fetchFn(
        `${BSKY_PUBLIC_API}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(did)}`,
      );
      if (!resolveRes.ok) return null;
      const resolved = /** @type {{ did?: string }} */ (await resolveRes.json());
      if (!resolved.did) return null;
      did = resolved.did;
    }
  }

  const host = did === STANDARD_SITE_DID ? pdsUrl : BSKY_PUBLIC_API;
  const record = await getExistingRecord(host, did, "app.bsky.feed.post", parsed.rkey, fetchFn);
  if (!record?.uri || !record?.cid) return null;
  return { uri: record.uri, cid: record.cid };
}

/**
 * Creates an authenticated ATProto session via `com.atproto.server.createSession`.
 *
 * @param {string} pdsUrl
 * @param {string} identifier
 * @param {string} password
 * @param {typeof fetch} fetchFn
 * @returns {Promise<{ accessJwt: string; did: string; handle: string }>}
 */
async function createSession(pdsUrl, identifier, password, fetchFn) {
  const res = await fetchFn(`${pdsUrl}/xrpc/com.atproto.server.createSession`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ identifier, password }),
  });
  if (!res.ok) {
    const detail = await res.text();
    throw new Error(`ATProto authentication failed (HTTP ${res.status}): ${detail}`);
  }
  const session = /** @type {{ accessJwt: string; did: string; handle: string }} */ (await res.json());
  if (session.did !== STANDARD_SITE_DID) {
    throw new Error(`Authenticated DID (${session.did}) does not match expected repo DID (${STANDARD_SITE_DID})`);
  }
  return session;
}

/**
 * Uploads a blob to the PDS and returns its blob reference.
 *
 * @param {string} pdsUrl
 * @param {string} accessJwt
 * @param {PreparedBlob} prepared
 * @param {typeof fetch} fetchFn
 * @returns {Promise<AtProtoBlobRef>}
 */
async function uploadBlob(pdsUrl, accessJwt, prepared, fetchFn) {
  const res = await fetchFn(`${pdsUrl}/xrpc/com.atproto.repo.uploadBlob`, {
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
  const data = /** @type {{ blob: AtProtoBlobRef }} */ (await res.json());
  return data.blob;
}

/**
 * Upserts a record via `com.atproto.repo.putRecord`.
 *
 * @param {string} pdsUrl
 * @param {string} accessJwt
 * @param {string} repo
 * @param {string} collection
 * @param {string} rkey
 * @param {Record<string, unknown>} record
 * @param {typeof fetch} fetchFn
 * @returns {Promise<{ uri: string; cid: string }>}
 */
async function putRecord(pdsUrl, accessJwt, repo, collection, rkey, record, fetchFn) {
  const res = await fetchFn(`${pdsUrl}/xrpc/com.atproto.repo.putRecord`, {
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
  return /** @type {{ uri: string; cid: string }} */ (await res.json());
}

/**
 * Resolves a blob ref for a record: reuses an identical existing blob, returns a local ref in dry-run,
 * or uploads via `uploadBlob` when writing.
 *
 * @param {unknown} existingBlob
 * @param {PreparedBlob} prepared
 * @param {boolean} write
 * @param {string} pdsUrl
 * @param {string | undefined} accessJwt
 * @param {typeof fetch} fetchFn
 * @returns {Promise<AtProtoBlobRef>}
 */
async function resolveBlobForRecord(existingBlob, prepared, write, pdsUrl, accessJwt, fetchFn) {
  if (blobMatches(existingBlob, prepared)) {
    return existingBlob;
  }
  if (!write || !accessJwt) {
    return toBlobRef(prepared);
  }
  return uploadBlob(pdsUrl, accessJwt, prepared, fetchFn);
}

/**
 * Synchronizes `site.standard.publication` and `site.standard.document` records to the PDS.
 * Dry-run by default (`write: false`).
 *
 * @param {SyncOptions} [options]
 * @returns {Promise<SyncAction[]>}
 */
export async function syncStandardSite(options = {}) {
  const repoRoot = options.repoRoot ?? REPO_ROOT;
  const write = options.write ?? false;
  const force = options.force ?? false;
  const fetchFn = options.fetchFn ?? fetch;
  const log = options.log ?? console.log;

  const pdsUrl = (options.pdsUrl ?? (await resolvePdsEndpoint(STANDARD_SITE_DID, fetchFn))).replace(/\/$/, "");
  log(`PDS: ${pdsUrl} (${write ? "WRITE mode" : "DRY RUN"})`);

  /** @type {string | undefined} */
  let accessJwt;
  if (write) {
    const handle = options.handle || "rowan.fyi";
    const password = options.appPassword;
    if (!password) {
      throw new Error("ATPROTO_APP_PASSWORD is required when running with --write");
    }
    const session = await createSession(pdsUrl, handle, password, fetchFn);
    accessJwt = session.accessJwt;
    log(`Authenticated as ${session.handle} (${session.did})`);
  }

  /** @type {SyncAction[]} */
  const actions = [];

  if (!options.skipPublication) {
    const existingPub = await getExistingRecord(
      pdsUrl,
      STANDARD_SITE_DID,
      PUBLICATION_COLLECTION,
      STANDARD_SITE_PUBLICATION_RKEY,
      fetchFn,
    );
    const iconSvgPath = path.join(repoRoot, "public", "img", "icon-maskable.svg");
    const preparedIcon = await preparePublicationIcon(iconSvgPath);
    const candidateRecord = buildPublicationRecord(
      blobMatches(existingPub?.value?.icon, preparedIcon) ? existingPub?.value?.icon : toBlobRef(preparedIcon),
    );

    const status = !existingPub
      ? "create"
      : force || !recordsEqual(existingPub.value, candidateRecord)
        ? "update"
        : "unchanged";

    let uri = existingPub?.uri ?? STANDARD_SITE_PUBLICATION_URI;
    if (write && accessJwt && status !== "unchanged") {
      const iconBlob = await resolveBlobForRecord(
        existingPub?.value?.icon,
        preparedIcon,
        true,
        pdsUrl,
        accessJwt,
        fetchFn,
      );
      const finalRecord = buildPublicationRecord(iconBlob);
      const putRes = await putRecord(
        pdsUrl,
        accessJwt,
        STANDARD_SITE_DID,
        PUBLICATION_COLLECTION,
        STANDARD_SITE_PUBLICATION_RKEY,
        finalRecord,
        fetchFn,
      );
      uri = putRes.uri;
    }

    log(`  [${status.padEnd(9)}] publication ${STANDARD_SITE_PUBLICATION_RKEY} -> ${uri}`);
    actions.push({
      kind: "publication",
      label: "publication",
      collection: PUBLICATION_COLLECTION,
      rkey: STANDARD_SITE_PUBLICATION_RKEY,
      status,
      uri,
    });
  }

  if (!options.publicationOnly) {
    const allPosts = await loadPosts(repoRoot);
    const targetPosts = options.postSlug ? allPosts.filter((p) => p.slug === options.postSlug) : allPosts;
    if (options.postSlug && targetPosts.length === 0) {
      throw new Error(`Post not found: ${options.postSlug}`);
    }

    for (const post of targetPosts) {
      const existingDoc = await getExistingRecord(pdsUrl, STANDARD_SITE_DID, DOCUMENT_COLLECTION, post.rkey, fetchFn);
      const preparedCover = post.imagePath ? await prepareCoverImage(post.imagePath) : undefined;

      /** @type {StrongRef | undefined} */
      let bskyPostRef;
      if (post.data.blueskyUrl) {
        try {
          const resolved = await resolveBskyPostRef(post.data.blueskyUrl, pdsUrl, fetchFn);
          if (resolved) {
            bskyPostRef = resolved;
          }
        } catch (err) {
          log(`  [warn     ] failed to resolve blueskyUrl for ${post.slug}: ${String(err)}`);
        }
      }

      const candidateCover = preparedCover
        ? blobMatches(existingDoc?.value?.coverImage, preparedCover)
          ? existingDoc?.value?.coverImage
          : toBlobRef(preparedCover)
        : undefined;

      const candidateRecord = buildDocumentRecord(post, {
        ...(candidateCover ? { coverImage: candidateCover } : {}),
        ...(bskyPostRef ? { bskyPostRef } : {}),
      });

      const status = !existingDoc
        ? "create"
        : force || !recordsEqual(existingDoc.value, candidateRecord)
          ? "update"
          : "unchanged";

      let uri = existingDoc?.uri ?? `at://${STANDARD_SITE_DID}/${DOCUMENT_COLLECTION}/${post.rkey}`;
      if (write && accessJwt && status !== "unchanged") {
        const coverBlob = preparedCover
          ? await resolveBlobForRecord(existingDoc?.value?.coverImage, preparedCover, true, pdsUrl, accessJwt, fetchFn)
          : undefined;
        const finalRecord = buildDocumentRecord(post, {
          ...(coverBlob ? { coverImage: coverBlob } : {}),
          ...(bskyPostRef ? { bskyPostRef } : {}),
        });
        const putRes = await putRecord(
          pdsUrl,
          accessJwt,
          STANDARD_SITE_DID,
          DOCUMENT_COLLECTION,
          post.rkey,
          finalRecord,
          fetchFn,
        );
        uri = putRes.uri;
      }

      log(`  [${status.padEnd(9)}] /posts/${post.slug}/ (${post.rkey}) -> ${uri}`);
      actions.push({
        kind: "document",
        label: post.slug,
        collection: DOCUMENT_COLLECTION,
        rkey: post.rkey,
        status,
        uri,
      });
    }
  }

  if (!write) {
    const pending = actions.filter((a) => a.status !== "unchanged").length;
    log(
      pending > 0
        ? `\nDry run complete (${pending} record${pending === 1 ? "" : "s"} to create/update). Re-run with --write to publish.`
        : "\nDry run complete (all records up to date).",
    );
  }

  return actions;
}

/**
 * Parses CLI flags for `sync-standard-site.mjs`.
 *
 * @param {string[]} argv
 * @returns {{
 *   help: boolean;
 *   write: boolean;
 *   force: boolean;
 *   publicationOnly: boolean;
 *   skipPublication: boolean;
 *   postSlug?: string;
 * }}
 */
export function parseCliArgs(argv) {
  /** @type {{ help: boolean; write: boolean; force: boolean; publicationOnly: boolean; skipPublication: boolean; postSlug?: string }} */
  const parsed = {
    help: false,
    write: false,
    force: false,
    publicationOnly: false,
    skipPublication: false,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--help" || arg === "-h") {
      parsed.help = true;
    } else if (arg === "--write") {
      parsed.write = true;
    } else if (arg === "--force") {
      parsed.force = true;
    } else if (arg === "--publication-only") {
      parsed.publicationOnly = true;
    } else if (arg === "--skip-publication") {
      parsed.skipPublication = true;
    } else if (arg === "--post") {
      const slug = argv[i + 1];
      if (!slug || slug.startsWith("-")) {
        throw new Error("--post requires a post slug argument");
      }
      parsed.postSlug = slug;
      i++;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  return parsed;
}

async function runCli() {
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
  runCli().catch((err) => {
    console.error(err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
