export const ACTIVITY_KINDS = ["lastfm", "bluesky", "github"] as const;

export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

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

export interface ActivityDataMap {
  lastfm: LastFmActivity;
  bluesky: BlueskyActivity;
  github: GitHubActivity;
}

export const ACTIVITY_HANDLES = {
  lastfm: "rowan_m",
  bluesky: "rowan.fyi",
  blueskyDid: "did:plc:7dtviror2bcs32dnngqsf7ay",
  github: "rowan-m",
} as const;

export const ACTIVITY_PROFILE_URLS: Readonly<Record<ActivityKind, string>> = {
  lastfm: `https://www.last.fm/user/${ACTIVITY_HANDLES.lastfm}`,
  bluesky: `https://bsky.app/profile/${ACTIVITY_HANDLES.bluesky}`,
  github: `https://github.com/${ACTIVITY_HANDLES.github}`,
};
