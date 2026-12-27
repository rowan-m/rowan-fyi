export type UnknownRecord = Record<string, unknown>;

const MAX_FUTURE_SKEW_SECONDS = 5 * 60;

const relativeTimeFormat = new Intl.RelativeTimeFormat("en-GB", {
  style: "narrow",
  numeric: "auto",
});

const shortDateSameYear = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  timeZone: "UTC",
});

const shortDateWithYear = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

export function asRecord(value: unknown): UnknownRecord | null {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as UnknownRecord) : null;
}

export function asNonEmptyString(value: unknown, maxLength?: number): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  if (maxLength !== undefined && trimmed.length > maxLength) {
    return trimmed.slice(0, maxLength);
  }
  return trimmed;
}

export function asPositiveInt(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value) && value > 0 ? value : undefined;
}

export function asValidIsoDate(value: unknown): string | undefined {
  const str = asNonEmptyString(value, 64);
  if (!str) return undefined;
  const parsed = Date.parse(str);
  return Number.isNaN(parsed) ? undefined : new Date(parsed).toISOString();
}

export interface AllowedUrlOptions {
  upgradeHttp?: boolean;
}

/**
 * Validates and canonicalizes an external URL against an explicit HTTPS hostname allowlist,
 * rejecting credentials (`user:pass@`), non-default ports, and unexpected schemes or hosts.
 */
export function sanitizeAllowedHttpsUrl(
  raw: unknown,
  allowedHosts: ReadonlySet<string>,
  options: AllowedUrlOptions = {},
): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 2048) return undefined;

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return undefined;
  }

  if (parsed.protocol === "http:" && options.upgradeHttp) {
    parsed.protocol = "https:";
  }

  if (parsed.protocol !== "https:") return undefined;
  if (parsed.username !== "" || parsed.password !== "" || parsed.port !== "") return undefined;
  if (!allowedHosts.has(parsed.hostname.toLowerCase())) return undefined;

  return parsed.href;
}

/**
 * Formats an ISO timestamp using `Intl.RelativeTimeFormat` for recent events
 * and a concise en-GB calendar date for entries older than a week or far in the future.
 */
export function formatRelativeTime(isoDate: string, nowMs = Date.now()): string {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return "";

  const diffSeconds = Math.floor((nowMs - parsed) / 1000);

  if (diffSeconds >= -MAX_FUTURE_SKEW_SECONDS && diffSeconds < 60) {
    return "just now";
  }

  if (diffSeconds >= 60) {
    const diffMinutes = Math.floor(diffSeconds / 60);
    if (diffMinutes < 60) return relativeTimeFormat.format(-diffMinutes, "minute");

    const diffHours = Math.floor(diffMinutes / 60);
    if (diffHours < 24) return relativeTimeFormat.format(-diffHours, "hour");

    const diffDays = Math.floor(diffHours / 24);
    if (diffDays < 7) return relativeTimeFormat.format(-diffDays, "day");
  }

  const date = new Date(parsed);
  const sameYear = date.getUTCFullYear() === new Date(nowMs).getUTCFullYear();
  return (sameYear ? shortDateSameYear : shortDateWithYear).format(date);
}
