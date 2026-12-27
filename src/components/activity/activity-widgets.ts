import {
  ACTIVITY_PROFILE_URLS,
  formatRelativeTime,
  isSafeHttpsUrl,
  type ActivityPayload,
  type BlueskyActivity,
  type GitHubActivity,
  type LastFmActivity,
} from "@/utils/activity-types";

const SESSION_CACHE_KEY = "rowan-fyi-activity-v1";
const SESSION_CACHE_TTL_MS = 2 * 60 * 1000;
const ACTIVITY_ENDPOINT = "/api/activity.json";

function setTimeEl(card: HTMLElement, isoDate?: string, nowMs?: number): void {
  const timeEl = card.querySelector<HTMLTimeElement>("[data-activity-time]");
  if (!timeEl) return;

  if (!isoDate) {
    timeEl.textContent = "";
    timeEl.removeAttribute("datetime");
    return;
  }

  const label = formatRelativeTime(isoDate, nowMs);
  if (!label) {
    timeEl.textContent = "";
    timeEl.removeAttribute("datetime");
    return;
  }

  timeEl.dateTime = isoDate;
  timeEl.textContent = label;
}

function setLinkHref(card: HTMLElement, url: string, fallback: string): void {
  const linkEl = card.querySelector<HTMLAnchorElement>("[data-activity-link]");
  if (!linkEl) return;
  linkEl.href = isSafeHttpsUrl(url) ? url.trim() : fallback;
}

function renderLastFmCard(card: HTMLElement, data: LastFmActivity, nowMs?: number): void {
  const statusEl = card.querySelector<HTMLElement>("[data-activity-status]");
  const titleEl = card.querySelector<HTMLElement>("[data-activity-title]");
  const subtitleEl = card.querySelector<HTMLElement>("[data-activity-subtitle]");
  const detailEl = card.querySelector<HTMLElement>("[data-activity-detail]");
  const mediaEl = card.querySelector<HTMLElement>("[data-activity-media]");

  if (data.nowPlaying) {
    card.dataset.nowPlaying = "true";
  } else {
    delete card.dataset.nowPlaying;
  }

  if (statusEl) {
    statusEl.textContent = data.nowPlaying ? "Now playing" : "Last played";
  }
  setTimeEl(card, data.nowPlaying ? undefined : data.playedAt, nowMs);
  setLinkHref(card, data.url, ACTIVITY_PROFILE_URLS.lastfm);

  if (titleEl) titleEl.textContent = data.track;
  if (subtitleEl) subtitleEl.textContent = data.artist;

  if (detailEl) {
    if (data.album) {
      detailEl.textContent = data.album;
      detailEl.hidden = false;
    } else {
      detailEl.textContent = "";
      detailEl.hidden = true;
    }
  }

  if (mediaEl) {
    const placeholder = mediaEl.querySelector<HTMLElement>("[data-activity-placeholder]");
    const existingImg = mediaEl.querySelector<HTMLImageElement>("img");

    if (isSafeHttpsUrl(data.imageUrl)) {
      const img = existingImg ?? document.createElement("img");
      img.alt = "";
      img.width = 88;
      img.height = 88;
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.addEventListener(
        "error",
        () => {
          img.remove();
          if (placeholder) placeholder.hidden = false;
        },
        { once: true },
      );
      img.src = data.imageUrl.trim();
      if (!existingImg) mediaEl.append(img);
      if (placeholder) placeholder.hidden = true;
    } else {
      existingImg?.remove();
      if (placeholder) placeholder.hidden = false;
    }
  }
}

function renderBlueskyCard(card: HTMLElement, data: BlueskyActivity, nowMs?: number): void {
  const statusEl = card.querySelector<HTMLElement>("[data-activity-status]");
  const quoteEl = card.querySelector<HTMLElement>("[data-activity-quote]");
  const detailEl = card.querySelector<HTMLElement>("[data-activity-detail]");
  const mediaEl = card.querySelector<HTMLElement>("[data-activity-media]");

  if (statusEl) statusEl.textContent = `@${data.handle}`;
  setTimeEl(card, data.createdAt, nowMs);
  setLinkHref(card, data.url, ACTIVITY_PROFILE_URLS.bluesky);

  if (quoteEl) quoteEl.textContent = data.text;

  if (detailEl) {
    if (data.embedTitle) {
      detailEl.textContent = `→ ${data.embedTitle}`;
      detailEl.hidden = false;
      card.dataset.hasDetail = "true";
    } else {
      detailEl.textContent = "";
      detailEl.hidden = true;
      delete card.dataset.hasDetail;
    }
  }

  if (mediaEl) {
    if (isSafeHttpsUrl(data.imageUrl)) {
      const img = document.createElement("img");
      img.src = data.imageUrl.trim();
      img.alt = data.imageAlt ?? "";
      img.width = 88;
      img.height = 88;
      img.loading = "lazy";
      img.decoding = "async";
      img.referrerPolicy = "no-referrer";
      img.addEventListener(
        "error",
        () => {
          mediaEl.replaceChildren();
          mediaEl.hidden = true;
        },
        { once: true },
      );
      mediaEl.replaceChildren(img);
      mediaEl.hidden = false;
    } else {
      mediaEl.replaceChildren();
      mediaEl.hidden = true;
    }
  }
}

function renderGitHubCard(card: HTMLElement, data: GitHubActivity, nowMs?: number): void {
  const statusEl = card.querySelector<HTMLElement>("[data-activity-status]");
  const titleEl = card.querySelector<HTMLElement>("[data-activity-title]");
  const summaryEl = card.querySelector<HTMLElement>("[data-activity-summary]");
  const detailEl = card.querySelector<HTMLElement>("[data-activity-detail]");

  if (statusEl) statusEl.textContent = data.action;
  setTimeEl(card, data.createdAt, nowMs);
  setLinkHref(card, data.url, ACTIVITY_PROFILE_URLS.github);

  if (titleEl) titleEl.textContent = data.repo;
  if (summaryEl) summaryEl.textContent = data.summary;

  if (detailEl) {
    if (data.detail) {
      detailEl.textContent = data.detail;
      detailEl.hidden = false;
    } else {
      detailEl.textContent = "";
      detailEl.hidden = true;
    }
  }
}

export function applyActivityPayload(root: ParentNode, payload: ActivityPayload, nowMs?: number): void {
  const lastfmCard = root.querySelector<HTMLElement>('[data-activity-card="lastfm"]');
  if (lastfmCard && payload.lastfm) {
    renderLastFmCard(lastfmCard, payload.lastfm, nowMs);
  }

  const blueskyCard = root.querySelector<HTMLElement>('[data-activity-card="bluesky"]');
  if (blueskyCard && payload.bluesky) {
    renderBlueskyCard(blueskyCard, payload.bluesky, nowMs);
  }

  const githubCard = root.querySelector<HTMLElement>('[data-activity-card="github"]');
  if (githubCard && payload.github) {
    renderGitHubCard(githubCard, payload.github, nowMs);
  }
}

function readSessionCache(nowMs: number): ActivityPayload | null {
  try {
    const raw = window.sessionStorage.getItem(SESSION_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { savedAt?: unknown; payload?: unknown };
    if (typeof parsed.savedAt !== "number" || !parsed.payload || typeof parsed.payload !== "object") {
      return null;
    }
    if (nowMs - parsed.savedAt >= SESSION_CACHE_TTL_MS) {
      window.sessionStorage.removeItem(SESSION_CACHE_KEY);
      return null;
    }
    return parsed.payload as ActivityPayload;
  } catch {
    return null;
  }
}

function writeSessionCache(payload: ActivityPayload, nowMs: number): void {
  try {
    window.sessionStorage.setItem(SESSION_CACHE_KEY, JSON.stringify({ savedAt: nowMs, payload }));
  } catch {
    // Ignore storage quota/privacy mode errors.
  }
}

export async function hydrateActivityWidgets(
  root: ParentNode = document,
  fetchFn: typeof fetch = fetch,
): Promise<void> {
  if (!root.querySelector("[data-activity-card]")) return;

  const nowMs = Date.now();
  const cached = readSessionCache(nowMs);
  if (cached) {
    applyActivityPayload(root, cached, nowMs);
  }

  try {
    const response = await fetchFn(ACTIVITY_ENDPOINT, {
      headers: { Accept: "application/json" },
    });
    if (!response.ok) return;
    const payload = (await response.json()) as ActivityPayload;
    if (!payload || typeof payload !== "object") return;
    const updatedNow = Date.now();
    writeSessionCache(payload, updatedNow);
    applyActivityPayload(root, payload, updatedNow);
  } catch {
    // Keep static profile links or cached values if offline or endpoint fails.
  }
}
