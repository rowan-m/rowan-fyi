import {
  ACTIVITY_PROFILE_URLS,
  fetchActivity,
  formatRelativeTime,
  isSafeHttpsUrl,
  readActivityCache,
  writeActivityCache,
  type ActivityData,
  type ActivityKind,
  type BlueskyActivity,
  type GitHubActivity,
  type LastFmActivity,
} from "@/utils/activity";

const VALID_KINDS = new Set<ActivityKind>(["lastfm", "bluesky", "github"]);

function isActivityKind(value: string | null): value is ActivityKind {
  return value !== null && VALID_KINDS.has(value as ActivityKind);
}

function setTimeEl(root: ParentNode, isoDate?: string, nowMs?: number): void {
  const timeEl = root.querySelector<HTMLTimeElement>("[data-activity-time]");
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

function setLinkHref(root: ParentNode, url: string, fallback: string): void {
  const linkEl = root.querySelector<HTMLAnchorElement>("[data-activity-link]");
  if (!linkEl) return;
  linkEl.href = isSafeHttpsUrl(url) ? url.trim() : fallback;
}

function toggleState(internals: ElementInternals | null, stateName: string, active: boolean): void {
  if (!internals?.states) return;
  if (active) {
    internals.states.add(stateName);
  } else {
    internals.states.delete(stateName);
  }
}

export function renderActivityCard(
  host: HTMLElement,
  kind: ActivityKind,
  data: ActivityData,
  internals: ElementInternals | null = null,
  nowMs?: number,
): void {
  if (kind === "lastfm") {
    renderLastFm(host, data as LastFmActivity, internals, nowMs);
    return;
  }
  if (kind === "bluesky") {
    renderBluesky(host, data as BlueskyActivity, internals, nowMs);
    return;
  }
  renderGitHub(host, data as GitHubActivity, nowMs);
}

function renderLastFm(
  host: HTMLElement,
  data: LastFmActivity,
  internals: ElementInternals | null,
  nowMs?: number,
): void {
  const statusEl = host.querySelector<HTMLElement>("[data-activity-status]");
  const titleEl = host.querySelector<HTMLElement>("[data-activity-title]");
  const subtitleEl = host.querySelector<HTMLElement>("[data-activity-subtitle]");
  const detailEl = host.querySelector<HTMLElement>("[data-activity-detail]");
  const mediaEl = host.querySelector<HTMLElement>("[data-activity-media]");

  toggleState(internals, "now-playing", data.nowPlaying);

  if (statusEl) {
    statusEl.textContent = data.nowPlaying ? "Now playing" : "Last played";
  }
  setTimeEl(host, data.nowPlaying ? undefined : data.playedAt, nowMs);
  setLinkHref(host, data.url, ACTIVITY_PROFILE_URLS.lastfm);

  if (titleEl) titleEl.textContent = data.track;
  if (subtitleEl) subtitleEl.textContent = data.artist;

  if (detailEl) {
    detailEl.textContent = data.album ?? "";
    detailEl.hidden = !data.album;
  }

  if (!mediaEl) return;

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

function renderBluesky(
  host: HTMLElement,
  data: BlueskyActivity,
  internals: ElementInternals | null,
  nowMs?: number,
): void {
  const statusEl = host.querySelector<HTMLElement>("[data-activity-status]");
  const quoteEl = host.querySelector<HTMLElement>("[data-activity-quote]");
  const detailEl = host.querySelector<HTMLElement>("[data-activity-detail]");
  const mediaEl = host.querySelector<HTMLElement>("[data-activity-media]");

  if (statusEl) statusEl.textContent = `@${data.handle}`;
  setTimeEl(host, data.createdAt, nowMs);
  setLinkHref(host, data.url, ACTIVITY_PROFILE_URLS.bluesky);

  if (quoteEl) quoteEl.textContent = data.text;

  const hasDetail = Boolean(data.embedTitle);
  toggleState(internals, "has-detail", hasDetail);
  if (detailEl) {
    detailEl.textContent = data.embedTitle ? `→ ${data.embedTitle}` : "";
    detailEl.hidden = !hasDetail;
  }

  if (!mediaEl) return;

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

function renderGitHub(host: HTMLElement, data: GitHubActivity, nowMs?: number): void {
  const statusEl = host.querySelector<HTMLElement>("[data-activity-status]");
  const titleEl = host.querySelector<HTMLElement>("[data-activity-title]");
  const summaryEl = host.querySelector<HTMLElement>("[data-activity-summary]");
  const detailEl = host.querySelector<HTMLElement>("[data-activity-detail]");

  if (statusEl) statusEl.textContent = data.action;
  setTimeEl(host, data.createdAt, nowMs);
  setLinkHref(host, data.url, ACTIVITY_PROFILE_URLS.github);

  if (titleEl) titleEl.textContent = data.repo;
  if (summaryEl) summaryEl.textContent = data.summary;

  if (detailEl) {
    detailEl.textContent = data.detail ?? "";
    detailEl.hidden = !data.detail;
  }
}

export function registerActivityCard(): void {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined") return;
  if (customElements.get("activity-card")) return;

  class ActivityCardElement extends HTMLElement {
    readonly #internals: ElementInternals | null;
    #abortController: AbortController | null = null;

    constructor() {
      super();
      this.#internals = typeof this.attachInternals === "function" ? this.attachInternals() : null;
    }

    connectedCallback(): void {
      const kind = this.getAttribute("kind");
      if (!isActivityKind(kind)) return;

      this.#abortController?.abort();
      const controller = new AbortController();
      this.#abortController = controller;

      const cached = readActivityCache(kind);
      if (cached) {
        renderActivityCard(this, kind, cached, this.#internals);
        return;
      }

      void this.#loadLive(kind, controller.signal);
    }

    disconnectedCallback(): void {
      this.#abortController?.abort();
      this.#abortController = null;
    }

    async #loadLive(kind: ActivityKind, signal: AbortSignal): Promise<void> {
      const article = this.querySelector<HTMLElement>("article");
      article?.setAttribute("aria-busy", "true");

      try {
        const fresh = await fetchActivity(kind, fetch, signal);
        if (signal.aborted || !fresh) return;
        writeActivityCache(kind, fresh);
        renderActivityCard(this, kind, fresh, this.#internals);
      } catch {
        // Fall back quietly to static profile link card.
      } finally {
        if (!signal.aborted) {
          article?.removeAttribute("aria-busy");
        }
      }
    }
  }

  customElements.define("activity-card", ActivityCardElement);
}
