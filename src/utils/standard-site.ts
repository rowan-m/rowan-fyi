import crypto from "node:crypto";

export const STANDARD_SITE_DID = "did:plc:7dtviror2bcs32dnngqsf7ay";
export const STANDARD_SITE_SITE_URL = "https://rowan.fyi";
export const STANDARD_SITE_PUBLICATION_RKEY = "3movtspgcjo23";
export const STANDARD_SITE_PUBLICATION_URI = `at://${STANDARD_SITE_DID}/site.standard.publication/${STANDARD_SITE_PUBLICATION_RKEY}`;

const B32_SORTABLE = "234567abcdefghijklmnopqrstuvwxyz";
const TID_REGEX = /^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/;
const MICROS_PER_SECOND = 1_000_000n;
const MAX_TID_MICROS = (1n << 53n) - 1n;

export function isValidTid(value: string): boolean {
  return TID_REGEX.test(value);
}

/**
 * Computes a deterministic, chronologically sortable ATProto TID (13-character
 * base32-sortable identifier with bit 63 = 0) from a post slug and publication date.
 *
 * Uses the post's UTC publication timestamp in microseconds plus a deterministic
 * sub-second microsecond offset and 10-bit clock ID derived from SHA-256 of the
 * canonical post path, so posts remain sorted by pubDate without colliding.
 */
export function computeDeterministicTid(slug: string, pubDate: Date): string {
  const timeMs = pubDate.getTime();
  if (!Number.isFinite(timeMs) || timeMs < 0) {
    throw new RangeError(`Invalid pubDate for post "${slug}": ${String(pubDate)}`);
  }

  const digest = crypto.createHash("sha256").update(`/posts/${slug}/`, "utf8").digest();
  const subSecMicros = BigInt(digest.readUInt32BE(0) >>> 12) % MICROS_PER_SECOND;
  const clockId = BigInt(digest.readUInt16BE(4) & 0x3ff);
  const timestampMicros = BigInt(Math.trunc(timeMs)) * 1000n + subSecMicros;

  if (timestampMicros > MAX_TID_MICROS) {
    throw new RangeError(`pubDate out of ATProto TID range for post "${slug}": ${pubDate.toISOString()}`);
  }

  const tidValue = (timestampMicros << 10n) | clockId;
  let tid = "";
  for (let shift = 60n; shift >= 0n; shift -= 5n) {
    const idx = Number((tidValue >> shift) & 0x1fn);
    tid += B32_SORTABLE.charAt(idx);
  }

  return tid;
}

export function resolveStandardSiteDocRkey(slug: string, pubDate: Date, explicitRkey?: string): string {
  if (explicitRkey) {
    if (!isValidTid(explicitRkey)) {
      throw new Error(`Invalid standardSiteDoc TID "${explicitRkey}" for post "${slug}"`);
    }
    return explicitRkey;
  }
  return computeDeterministicTid(slug, pubDate);
}

export function getStandardSiteDocumentUri(slug: string, pubDate: Date, explicitRkey?: string): string {
  const rkey = resolveStandardSiteDocRkey(slug, pubDate, explicitRkey);
  return `at://${STANDARD_SITE_DID}/site.standard.document/${rkey}`;
}
