import {
  ACTIVITY_KINDS,
  ACTIVITY_PROFILE_URLS,
  type ActivityDataMap,
  type ActivityKind,
  type BlueskyActivity,
  type GitHubActivity,
  type LastFmActivity,
} from "@/utils/activity-types";
import {
  isBackoffActive,
  readActivityCache,
  writeActivityBackoff,
  writeActivityCache,
  type StorageLike,
} from "./cache";
import { fetchActivity } from "./fetch";
import { formatRelativeTime, sanitizeAllowedHttpsUrl } from "./format";
import { ALLOWED_IMAGE_HOSTS, ALLOWED_LINK_HOSTS } from "./parsers";

const VALID_KINDS: ReadonlySet<string> = new Set(ACTIVITY_KINDS);

function isActivityKind(value: string | null): value is ActivityKind {
  return value !== null && VALID_KINDS.has(value);
}

function setTimeEl(root: ParentNode, isoDate?: string, nowMs?: number): void {
  const timeEl = root.querySelector<HTMLTimeElement>("[data-activity-time]");
  if (!timeEl) return;

  const label = isoDate ? formatRelativeTime(isoDate, nowMs) : "";
  if (!label || !isoDate) {
    timeEl.textContent = "";
    timeEl.removeAttribute("datetime");
    timeEl.hidden = true;
    return;
  }

  timeEl.dateTime = isoDate;
  timeEl.textContent = label;
  timeEl.hidden = false;
}

function setLinkHref(root: ParentNode, kind: ActivityKind, url: string): void {
  const linkEl = root.querySelector<HTMLAnchorElement>("[data-activity-link]");
  if (!linkEl) return;
  linkEl.href = sanitizeAllowedHttpsUrl(url, ALLOWED_LINK_HOSTS[kind]) ?? ACTIVITY_PROFILE_URLS[kind];
}

function toggleState(internals: ElementInternals | null, stateName: string, active: boolean): void {
  if (!internals?.states) return;
  try {
    if (active) {
      internals.states.add(stateName);
    } else {
      internals.states.delete(stateName);
    }
  } catch {
    // Ignore pre-Chrome 125 CustomStateSet SyntaxError on unprefixed state names.
  }
}

function setBodyBusy(host: ParentNode, busy: boolean): void {
  const body = host.querySelector<HTMLElement>("[data-activity-body]");
  if (!body) return;
  if (busy) {
    body.setAttribute("aria-busy", "true");
    body.inert = true;
  } else {
    body.removeAttribute("aria-busy");
    body.inert = false;
  }
}

interface ImageOptions {
  src: string;
  alt: string;
  lazy: boolean;
  onLoad?: (img: HTMLImageElement) => void;
  onError?: (img: HTMLImageElement) => void;
}

function createActivityImage(options: ImageOptions): HTMLImageElement {
  const img = document.createElement("img");
  img.alt = options.alt;
  img.width = 88;
  img.height = 88;
  img.decoding = "async";
  img.referrerPolicy = "no-referrer";
  if (options.lazy) {
    img.loading = "lazy";
  } else if ("fetchPriority" in img) {
    img.fetchPriority = "low";
  }
  if (options.onLoad) {
    img.addEventListener("load", () => options.onLoad?.(img), { once: true });
  }
  if (options.onError) {
    img.addEventListener("error", () => options.onError?.(img), { once: true });
  }
  // Always assign src last so referrerPolicy, loading/priority, and listeners are active first.
  img.src = options.src;
  return img;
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
  setLinkHref(host, "lastfm", data.url);

  if (titleEl) titleEl.textContent = data.track;
  if (subtitleEl) subtitleEl.textContent = data.artist;

  if (detailEl) {
    detailEl.textContent = data.album ?? "";
    detailEl.hidden = !data.album;
  }

  if (!mediaEl) return;

  const placeholder = mediaEl.querySelector<HTMLElement>("[data-activity-placeholder]");
  const existingImg = mediaEl.querySelector<HTMLImageElement>("img");
  const safeImageUrl = sanitizeAllowedHttpsUrl(data.imageUrl, ALLOWED_IMAGE_HOSTS.lastfm);

  if (!safeImageUrl) {
    existingImg?.remove();
    if (placeholder) placeholder.hidden = false;
    return;
  }

  if (existingImg && existingImg.src === safeImageUrl && existingImg.complete && existingImg.naturalWidth > 0) {
    if (placeholder) placeholder.hidden = true;
    return;
  }

  existingImg?.remove();
  if (placeholder) placeholder.hidden = false;

  const img = createActivityImage({
    src: safeImageUrl,
    alt: "",
    lazy: false,
    onLoad: (loadedImg) => {
      if (loadedImg.parentElement !== mediaEl) return;
      if (placeholder) placeholder.hidden = true;
    },
    onError: (failedImg) => {
      if (failedImg.parentElement !== mediaEl) return;
      failedImg.remove();
      if (placeholder) placeholder.hidden = false;
    },
  });
  mediaEl.append(img);
}

function renderBluesky(
  host: HTMLElement,
  data: BlueskyActivity,
  internals: ElementInternals | null,
  nowMs?: number,
): void {
  const titleEl = host.querySelector<HTMLElement>("[data-activity-title]");
  const quoteEl = host.querySelector<HTMLElement>("[data-activity-quote]");
  const detailEl = host.querySelector<HTMLElement>("[data-activity-detail]");
  const mediaEl = host.querySelector<HTMLElement>("[data-activity-media]");

  if (titleEl) titleEl.textContent = `@${data.handle}`;
  setTimeEl(host, data.createdAt, nowMs);
  setLinkHref(host, "bluesky", data.url);

  if (quoteEl) quoteEl.textContent = data.text;

  const hasDetail = Boolean(data.embedTitle);
  toggleState(internals, "has-detail", hasDetail);
  if (detailEl) {
    detailEl.textContent = data.embedTitle ? `→ ${data.embedTitle}` : "";
    detailEl.hidden = !hasDetail;
  }

  if (!mediaEl) return;

  const safeImageUrl = sanitizeAllowedHttpsUrl(data.imageUrl, ALLOWED_IMAGE_HOSTS.bluesky);
  if (!safeImageUrl) {
    mediaEl.replaceChildren();
    mediaEl.hidden = true;
    return;
  }

  const alt = data.imageAlt && data.imageAlt !== data.text ? data.imageAlt : "";
  const img = createActivityImage({
    src: safeImageUrl,
    alt,
    lazy: true,
    onError: (failedImg) => {
      if (failedImg.parentElement !== mediaEl) return;
      mediaEl.replaceChildren();
      mediaEl.hidden = true;
    },
  });
  mediaEl.replaceChildren(img);
  mediaEl.hidden = false;
}

function renderGitHub(
  host: HTMLElement,
  data: GitHubActivity,
  _internals: ElementInternals | null,
  nowMs?: number,
): void {
  const statusEl = host.querySelector<HTMLElement>("[data-activity-status]");
  const titleEl = host.querySelector<HTMLElement>("[data-activity-title]");
  const summaryEl = host.querySelector<HTMLElement>("[data-activity-summary]");
  const detailEl = host.querySelector<HTMLElement>("[data-activity-detail]");

  if (statusEl) statusEl.textContent = data.action;
  setTimeEl(host, data.createdAt, nowMs);
  setLinkHref(host, "github", data.url);

  if (titleEl) titleEl.textContent = data.repo;
  if (summaryEl) summaryEl.textContent = data.summary;

  if (detailEl) {
    detailEl.textContent = data.detail ?? "";
    detailEl.hidden = !data.detail;
  }
}

type ActivityRendererMap = {
  [K in ActivityKind]: (
    host: HTMLElement,
    data: ActivityDataMap[K],
    internals: ElementInternals | null,
    nowMs?: number,
  ) => void;
};

const ACTIVITY_RENDERERS: ActivityRendererMap = {
  lastfm: renderLastFm,
  bluesky: renderBluesky,
  github: renderGitHub,
};

export function renderActivityCard<K extends ActivityKind>(
  host: HTMLElement,
  kind: K,
  data: ActivityDataMap[K],
  internals: ElementInternals | null = null,
  nowMs?: number,
): void {
  ACTIVITY_RENDERERS[kind](host, data, internals, nowMs);
}

export interface ActivityCardDeps {
  fetchFn?: typeof fetch;
  storage?: StorageLike;
  now?: () => number;
}

/**
 * Factory producing the `<activity-card>` Custom Element class with injectable
 * dependencies for unit testing in Node environments.
 */
export function createActivityCardClass(Base: typeof HTMLElement, deps: ActivityCardDeps = {}): typeof HTMLElement {
  const fetchFn = deps.fetchFn ?? fetch;
  const now = deps.now ?? Date.now;

  return class ActivityCardElement extends Base {
    static readonly observedAttributes = ["kind"];

    readonly #internals: ElementInternals | null;
    #connected = false;
    #abortController: AbortController | null = null;
    #onPageShow: ((event: PageTransitionEvent) => void) | null = null;
    #onPrerenderChange: (() => void) | null = null;

    constructor() {
      super();
      this.#internals = typeof this.attachInternals === "function" ? this.attachInternals() : null;
    }

    get kind(): string {
      return this.getAttribute("kind") ?? "";
    }

    set kind(value: string) {
      if (value) {
        this.setAttribute("kind", value);
      } else {
        this.removeAttribute("kind");
      }
    }

    connectedCallback(): void {
      this.#connected = true;

      if (!this.#onPageShow && typeof window !== "undefined") {
        this.#onPageShow = (event: PageTransitionEvent) => {
          if (event.persisted) {
            this.#sync();
          }
        };
        window.addEventListener("pageshow", this.#onPageShow);
      }

      this.#sync();
    }

    connectedMoveCallback(): void {
      // Preserve live state across Node.moveBefore() relocations.
    }

    attributeChangedCallback(name: string, oldValue: string | null, newValue: string | null): void {
      // Guard on #connected (not isConnected) because upgrade invokes attributeChangedCallback
      // before connectedCallback while isConnected is already true.
      if (name !== "kind" || oldValue === newValue || !this.#connected) return;
      toggleState(this.#internals, "now-playing", false);
      toggleState(this.#internals, "has-detail", false);
      this.#sync();
    }

    disconnectedCallback(): void {
      this.#connected = false;
      this.#abortPending();
      setBodyBusy(this, false);
      if (this.#onPageShow && typeof window !== "undefined") {
        window.removeEventListener("pageshow", this.#onPageShow);
        this.#onPageShow = null;
      }
      if (this.#onPrerenderChange && typeof document !== "undefined") {
        document.removeEventListener("prerenderingchange", this.#onPrerenderChange);
        this.#onPrerenderChange = null;
      }
    }

    #abortPending(): void {
      if (this.#abortController) {
        this.#abortController.abort();
        this.#abortController = null;
      }
    }

    #sync(): void {
      this.#abortPending();

      if (typeof document !== "undefined" && (document as Document & { prerendering?: boolean }).prerendering) {
        if (!this.#onPrerenderChange) {
          this.#onPrerenderChange = () => {
            this.#onPrerenderChange = null;
            if (this.#connected) this.#sync();
          };
          document.addEventListener("prerenderingchange", this.#onPrerenderChange, { once: true });
        }
        return;
      }

      if (!this.querySelector("article")) {
        queueMicrotask(() => {
          if (this.#connected && this.isConnected && this.querySelector("article")) {
            this.#sync();
          }
        });
        return;
      }

      const kindAttr = this.getAttribute("kind");
      if (!isActivityKind(kindAttr)) {
        setBodyBusy(this, false);
        return;
      }

      this.#syncForKind(kindAttr);
    }

    #syncForKind<K extends ActivityKind>(kind: K): void {
      const nowMs = now();
      const cached = readActivityCache(kind, deps.storage, nowMs);

      if (cached) {
        setBodyBusy(this, false);
        let rendered = false;
        try {
          renderActivityCard(this, kind, cached.data, this.#internals, nowMs);
          rendered = true;
        } catch {
          // Fall through to live fetch if rendering cached state throws unexpectedly.
        }
        if (rendered) {
          if (cached.status === "fresh" || cached.backoffActive) {
            return;
          }
          // Stale cache displayed immediately; refresh quietly in background without skeleton flash.
          void this.#loadLive(kind, false);
          return;
        }
      }

      if (isBackoffActive(kind, deps.storage, nowMs)) {
        setBodyBusy(this, false);
        return;
      }

      void this.#loadLive(kind, true);
    }

    async #loadLive<K extends ActivityKind>(kind: K, showSkeleton: boolean): Promise<void> {
      const controller = new AbortController();
      this.#abortController = controller;

      if (showSkeleton) {
        setBodyBusy(this, true);
      }

      try {
        const result = await fetchActivity(kind, fetchFn, controller.signal);
        if (controller.signal.aborted || this.#abortController !== controller) return;

        const nowMs = now();
        if (result.status === "ok") {
          writeActivityCache(kind, result.data, deps.storage, nowMs);
          renderActivityCard(this, kind, result.data, this.#internals, nowMs);
        } else if (result.status === "rate-limited") {
          writeActivityBackoff(kind, result.retryAfterMs, deps.storage, nowMs);
        }
      } catch {
        // Fall back quietly to static profile link card or stale cached data.
      } finally {
        if (this.#abortController === controller) {
          this.#abortController = null;
          setBodyBusy(this, false);
        }
      }
    }
  };
}

export function registerActivityCard(): void {
  if (typeof customElements === "undefined" || typeof HTMLElement === "undefined") return;
  if (customElements.get("activity-card")) return;
  customElements.define("activity-card", createActivityCardClass(HTMLElement));
}
