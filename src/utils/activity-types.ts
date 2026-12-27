export type ActivityKind = "lastfm" | "bluesky" | "github";

export interface LastFmActivity {
  track: string;
  artist: string;
  album?: string;
  url: string;
  imageUrl?: string;
  nowPlaying: boolean;
  playedAt?: string;
}

export interface BlueskyActivity {
  text: string;
  url: string;
  createdAt: string;
  handle: string;
  imageUrl?: string;
  imageAlt?: string;
  embedTitle?: string;
}

export interface GitHubActivity {
  action: string;
  repo: string;
  summary: string;
  detail?: string;
  url: string;
  createdAt: string;
}

export interface ActivityPayload {
  lastfm: LastFmActivity | null;
  bluesky: BlueskyActivity | null;
  github: GitHubActivity | null;
  fetchedAt: string;
}

export const ACTIVITY_PROFILE_URLS: Readonly<Record<ActivityKind, string>> = {
  lastfm: "https://www.last.fm/user/rowan_m",
  bluesky: "https://bsky.app/profile/rowan.fyi",
  github: "https://github.com/rowan-m",
};

/**
 * Validates that a value is a well-formed `https:` URL string.
 */
export function isSafeHttpsUrl(raw: unknown): raw is string {
  if (typeof raw !== "string") return false;
  const trimmed = raw.trim();
  if (!trimmed) return false;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Formats an ISO timestamp into a concise relative string (e.g. "12m ago", "4h ago", "3d ago")
 * or a short en-GB calendar date for older entries.
 */
export function formatRelativeTime(isoDate: string, nowMs = Date.now()): string {
  const parsed = Date.parse(isoDate);
  if (Number.isNaN(parsed)) return "";

  const diffSeconds = Math.floor((nowMs - parsed) / 1000);
  if (diffSeconds < 60) return "just now";

  const diffMinutes = Math.floor(diffSeconds / 60);
  if (diffMinutes < 60) return `${diffMinutes}m ago`;

  const diffHours = Math.floor(diffMinutes / 60);
  if (diffHours < 24) return `${diffHours}h ago`;

  const diffDays = Math.floor(diffHours / 24);
  if (diffDays < 7) return `${diffDays}d ago`;

  const date = new Date(parsed);
  const nowYear = new Date(nowMs).getUTCFullYear();
  const sameYear = date.getUTCFullYear() === nowYear;

  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(date);
}
