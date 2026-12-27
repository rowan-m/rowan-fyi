import { afterEach, describe, expect, test, vi } from "vitest";
import { createActivityCardClass, renderActivityCard } from "./activity-card";
import { ACTIVITY_CACHE_TTL_MS, writeActivityCache } from "./cache";
import type { BlueskyActivity, GitHubActivity, LastFmActivity } from "@/utils/activity-types";

class StubElement {
  readonly tagName: string;
  textContent = "";
  href = "";
  dateTime = "";
  hidden = false;
  inert = false;
  alt = "";
  width = 0;
  height = 0;
  loading = "";
  decoding = "";
  referrerPolicy = "";
  fetchPriority = "";
  complete = false;
  naturalWidth = 0;
  isConnected = true;
  parentElement: StubElement | null = null;
  childrenList: StubElement[] = [];
  readonly attributes = new Map<string, string>();
  readonly selectorMap = new Map<string, StubElement>();
  readonly listeners = new Map<string, Array<() => void>>();
  readonly propSetOrder: string[] = [];
  private _src = "";

  constructor(tagName = "DIV") {
    this.tagName = tagName;
  }

  get src(): string {
    return this._src;
  }

  set src(val: string) {
    this.propSetOrder.push(`src:${val}`);
    this._src = val;
  }

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  getAttribute(name: string): string | null {
    return this.attributes.get(name) ?? null;
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  querySelector<T>(selector: string): T | null {
    if (selector === "img") {
      const found = this.childrenList.find((c) => c.tagName === "IMG");
      return (found as unknown as T) ?? null;
    }
    return (this.selectorMap.get(selector) as unknown as T | undefined) ?? null;
  }

  append(...nodes: StubElement[]): void {
    for (const node of nodes) {
      node.parentElement = this;
      this.childrenList.push(node);
    }
  }

  replaceChildren(...nodes: StubElement[]): void {
    for (const child of this.childrenList) {
      child.parentElement = null;
    }
    this.childrenList = [];
    this.append(...nodes);
  }

  remove(): void {
    if (!this.parentElement) return;
    this.parentElement.childrenList = this.parentElement.childrenList.filter((c) => c !== this);
    this.parentElement = null;
  }

  addEventListener(event: string, cb: () => void): void {
    this.propSetOrder.push(`listener:${event}`);
    const list = this.listeners.get(event) ?? [];
    list.push(cb);
    this.listeners.set(event, list);
  }

  dispatch(event: string): void {
    const list = [...(this.listeners.get(event) ?? [])];
    this.listeners.delete(event);
    for (const cb of list) cb();
  }
}

class MemoryStorage {
  readonly store = new Map<string, string>();
  getItem(key: string): string | null {
    return this.store.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.store.set(key, value);
  }
  removeItem(key: string): void {
    this.store.delete(key);
  }
}

function buildCardTree(
  kind: "lastfm" | "bluesky" | "github",
  host: StubElement,
): {
  article: StubElement;
  body: StubElement;
  media?: StubElement;
  placeholder?: StubElement;
} {
  const article = new StubElement("ARTICLE");
  const body = new StubElement("DIV");
  host.selectorMap.set("article", article);
  host.selectorMap.set("[data-activity-body]", body);

  for (const sel of [
    "[data-activity-status]",
    "[data-activity-time]",
    "[data-activity-link]",
    "[data-activity-title]",
    "[data-activity-subtitle]",
    "[data-activity-summary]",
    "[data-activity-quote]",
    "[data-activity-detail]",
  ]) {
    host.selectorMap.set(sel, new StubElement());
  }

  let media: StubElement | undefined;
  let placeholder: StubElement | undefined;
  if (kind === "lastfm" || kind === "bluesky") {
    media = new StubElement("DIV");
    if (kind === "lastfm") {
      placeholder = new StubElement("DIV");
      media.selectorMap.set("[data-activity-placeholder]", placeholder);
    }
    host.selectorMap.set("[data-activity-media]", media);
  }

  return { article, body, media, placeholder };
}

function stubDocumentCreateElement(): () => void {
  const originalDocument = globalThis.document;
  (globalThis as unknown as { document: unknown }).document = {
    createElement: (tag: string) => new StubElement(tag.toUpperCase()),
  };
  return () => {
    (globalThis as unknown as { document: unknown }).document = originalDocument;
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("renderActivityCard", () => {
  test("renders Last.fm artwork safely, sets listeners before src, hides placeholder on load, and ignores stale image errors", () => {
    const restoreDoc = stubDocumentCreateElement();
    try {
      const host = new StubElement("ACTIVITY-CARD");
      const { media, placeholder } = buildCardTree("lastfm", host);
      const states = new Set<string>();
      const internals = { states } as unknown as ElementInternals;

      const trackA: LastFmActivity = {
        track: "Discipline",
        artist: "Nine Inch Nails",
        album: "The Slip",
        url: "https://www.last.fm/music/Nine+Inch+Nails/_/Discipline",
        imageUrl: "https://lastfm.freetls.fastly.net/i/u/300x300/a.jpg",
        nowPlaying: true,
      };

      renderActivityCard(host as unknown as HTMLElement, "lastfm", trackA, internals);
      expect(states.has("now-playing")).toBe(true);
      expect(host.selectorMap.get("[data-activity-time]")?.hidden).toBe(true);
      expect(host.selectorMap.get("[data-activity-link]")?.href).toBe(trackA.url);

      const imgA = media!.childrenList[0];
      expect(imgA).toBeDefined();
      expect(imgA.referrerPolicy).toBe("no-referrer");
      expect(imgA.fetchPriority).toBe("low");
      // Listeners must be attached before src is set.
      expect(imgA.propSetOrder.indexOf("listener:error")).toBeLessThan(
        imgA.propSetOrder.indexOf(`src:${trackA.imageUrl}`),
      );
      // Placeholder stays visible until load completes.
      expect(placeholder!.hidden).toBe(false);
      imgA.dispatch("load");
      expect(placeholder!.hidden).toBe(true);

      // Render track B replacing imgA; firing stale error on detached imgA must not affect imgB.
      const trackB: LastFmActivity = {
        ...trackA,
        track: "Echoplex",
        imageUrl: "https://lastfm.freetls.fastly.net/i/u/300x300/b.jpg",
        nowPlaying: false,
        playedAt: "2026-12-27T16:00:00.000Z",
      };
      renderActivityCard(
        host as unknown as HTMLElement,
        "lastfm",
        trackB,
        internals,
        Date.parse("2026-12-27T18:00:00.000Z"),
      );
      expect(states.has("now-playing")).toBe(false);
      expect(host.selectorMap.get("[data-activity-time]")?.hidden).toBe(false);
      expect(host.selectorMap.get("[data-activity-time]")?.textContent).toBe("2 hr ago");

      const imgB = media!.childrenList[0];
      imgB.dispatch("load");
      expect(placeholder!.hidden).toBe(true);

      imgA.dispatch("error");
      expect(media!.childrenList).toEqual([imgB]);
      expect(placeholder!.hidden).toBe(true);

      // Firing error on active imgB removes it and restores placeholder.
      imgB.dispatch("error");
      expect(media!.childrenList).toHaveLength(0);
      expect(placeholder!.hidden).toBe(false);
    } finally {
      restoreDoc();
    }
  });

  test("renders Bluesky photo with attributes before src, avoids duplicate alt, and survives pre-Chrome 125 CustomStateSet SyntaxError", () => {
    const restoreDoc = stubDocumentCreateElement();
    try {
      const host = new StubElement("ACTIVITY-CARD");
      const { media } = buildCardTree("bluesky", host);
      const throwingInternals = {
        states: {
          add: () => {
            throw new DOMException("Invalid state", "SyntaxError");
          },
          delete: () => {
            throw new DOMException("Invalid state", "SyntaxError");
          },
        },
      } as unknown as ElementInternals;

      const data: BlueskyActivity = {
        text: "Ocean waves",
        url: "https://bsky.app/profile/rowan.fyi/post/abc123",
        createdAt: "2026-12-27T16:00:00.000Z",
        handle: "rowan.fyi",
        imageUrl: "https://cdn.bsky.app/img/feed_thumbnail/a.jpg",
        imageAlt: "Ocean waves",
        embedTitle: "rowan.fyi",
      };

      expect(() =>
        renderActivityCard(
          host as unknown as HTMLElement,
          "bluesky",
          data,
          throwingInternals,
          Date.parse("2026-12-27T18:00:00.000Z"),
        ),
      ).not.toThrow();

      expect(host.selectorMap.get("[data-activity-title]")?.textContent).toBe("@rowan.fyi");
      expect(host.selectorMap.get("[data-activity-quote]")?.textContent).toBe("Ocean waves");
      expect(host.selectorMap.get("[data-activity-detail]")?.textContent).toBe("→ rowan.fyi");

      const img = media!.childrenList[0];
      expect(img.alt).toBe("");
      expect(img.loading).toBe("lazy");
      expect(img.referrerPolicy).toBe("no-referrer");
      expect(img.propSetOrder.indexOf("listener:error")).toBeLessThan(img.propSetOrder.indexOf(`src:${data.imageUrl}`));
      expect(media!.hidden).toBe(false);

      img.dispatch("error");
      expect(media!.hidden).toBe(true);
    } finally {
      restoreDoc();
    }
  });

  test("rejects disallowed host URLs during GitHub render and falls back to profile URL", () => {
    const host = new StubElement("ACTIVITY-CARD");
    buildCardTree("github", host);
    const bad: GitHubActivity = {
      action: "Merged PR",
      repo: "google/recaptcha",
      summary: "fix",
      url: "https://evil.example/phish",
      createdAt: "2026-12-27T14:30:00.000Z",
    };
    renderActivityCard(host as unknown as HTMLElement, "github", bad, null, Date.parse("2026-12-27T18:00:00.000Z"));
    expect(host.selectorMap.get("[data-activity-link]")?.href).toBe("https://github.com/rowan-m");
  });
});

describe("ActivityCardElement lifecycle", () => {
  test("clears aria-busy and inert on disconnect/abort and does not stay stuck when reconnecting with warm cache", async () => {
    const storage = new MemoryStorage();
    const nowMs = Date.parse("2026-12-27T18:00:00.000Z");
    let capturedSignal: AbortSignal | undefined;

    const pendingFetch = vi.fn(
      (_input: string | URL | Request, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          capturedSignal = init?.signal ?? undefined;
          capturedSignal?.addEventListener("abort", () => reject(capturedSignal?.reason), { once: true });
        }),
    ) as unknown as typeof fetch;

    const Base = StubElement as unknown as typeof HTMLElement;
    const ElementClass = createActivityCardClass(Base, { fetchFn: pendingFetch, storage, now: () => nowMs });
    const el = new ElementClass() as unknown as StubElement & {
      connectedCallback: () => void;
      disconnectedCallback: () => void;
    };

    el.setAttribute("kind", "github");
    const { body } = buildCardTree("github", el);

    el.connectedCallback();
    expect(body.getAttribute("aria-busy")).toBe("true");
    expect(body.inert).toBe(true);
    expect(pendingFetch).toHaveBeenCalledTimes(1);

    // Disconnect mid-fetch: must abort signal and clear aria-busy + inert immediately.
    el.disconnectedCallback();
    expect(capturedSignal?.aborted).toBe(true);
    expect(body.getAttribute("aria-busy")).toBeNull();
    expect(body.inert).toBe(false);

    // Populate warm cache and reconnect: renders synchronously without refetching or setting aria-busy.
    writeActivityCache(
      "github",
      {
        action: "Published release",
        repo: "google/recaptcha",
        summary: "2.4.1",
        url: "https://github.com/google/recaptcha/releases/tag/2.4.1",
        createdAt: "2026-12-27T17:50:00.000Z",
      },
      storage,
      nowMs,
    );

    el.connectedCallback();
    expect(pendingFetch).toHaveBeenCalledTimes(1);
    expect(body.getAttribute("aria-busy")).toBeNull();
    expect(body.inert).toBe(false);
    expect(el.selectorMap.get("[data-activity-summary]")?.textContent).toBe("2.4.1");
  });

  test("serves stale cache immediately without skeleton flash while refreshing in background", async () => {
    const storage = new MemoryStorage();
    const nowMs = Date.parse("2026-12-27T18:00:00.000Z");

    writeActivityCache(
      "github",
      {
        action: "Published release",
        repo: "google/recaptcha",
        summary: "2.4.0",
        url: "https://github.com/google/recaptcha/releases/tag/2.4.0",
        createdAt: "2026-12-27T17:00:00.000Z",
      },
      storage,
      nowMs - ACTIVITY_CACHE_TTL_MS - 1000,
    );

    const refreshFetch = vi.fn(
      async () =>
        new Response(
          JSON.stringify([
            {
              id: "rel-241",
              type: "ReleaseEvent",
              repo: { name: "google/recaptcha" },
              created_at: "2026-12-27T17:55:00Z",
              payload: {
                release: {
                  tag_name: "2.4.1",
                  name: "2.4.1",
                  html_url: "https://github.com/google/recaptcha/releases/tag/2.4.1",
                },
              },
            },
          ]),
          { status: 200 },
        ),
    ) as unknown as typeof fetch;

    const Base = StubElement as unknown as typeof HTMLElement;
    const ElementClass = createActivityCardClass(Base, { fetchFn: refreshFetch, storage, now: () => nowMs });
    const el = new ElementClass() as unknown as StubElement & { connectedCallback: () => void };
    el.setAttribute("kind", "github");
    const { body } = buildCardTree("github", el);

    el.connectedCallback();
    // Stale entry shown immediately without aria-busy skeleton flash.
    expect(body.getAttribute("aria-busy")).toBeNull();
    expect(el.selectorMap.get("[data-activity-summary]")?.textContent).toBe("2.4.0");

    await vi.waitFor(() => {
      expect(el.selectorMap.get("[data-activity-summary]")?.textContent).toBe("2.4.1");
    });
  });

  test("records rate-limit backoff on 403 and suppresses immediate re-fetch on reconnect", async () => {
    const storage = new MemoryStorage();
    const nowMs = Date.parse("2026-12-27T18:00:00.000Z");
    const rateLimitedFetch = vi.fn(
      async () => new Response("rate limit", { status: 403, headers: { "retry-after": "300" } }),
    ) as unknown as typeof fetch;

    const Base = StubElement as unknown as typeof HTMLElement;
    const ElementClass = createActivityCardClass(Base, { fetchFn: rateLimitedFetch, storage, now: () => nowMs });
    const el = new ElementClass() as unknown as StubElement & {
      connectedCallback: () => void;
      disconnectedCallback: () => void;
    };
    el.setAttribute("kind", "github");
    const { body } = buildCardTree("github", el);

    el.connectedCallback();
    await vi.waitFor(() => {
      expect(body.getAttribute("aria-busy")).toBeNull();
    });
    expect(rateLimitedFetch).toHaveBeenCalledTimes(1);

    el.disconnectedCallback();
    el.connectedCallback();
    expect(rateLimitedFetch).toHaveBeenCalledTimes(1);
    expect(body.getAttribute("aria-busy")).toBeNull();
  });

  test("does not duplicate fetch when upgrade runs attributeChangedCallback before connectedCallback", async () => {
    const storage = new MemoryStorage();
    const nowMs = Date.parse("2026-12-27T18:00:00.000Z");
    const fetchFn = vi.fn(async () => new Response("[]", { status: 200 })) as unknown as typeof fetch;

    const Base = StubElement as unknown as typeof HTMLElement;
    const ElementClass = createActivityCardClass(Base, { fetchFn, storage, now: () => nowMs });
    const el = new ElementClass() as unknown as StubElement & {
      attributeChangedCallback: (name: string, oldVal: string | null, newVal: string | null) => void;
      connectedCallback: () => void;
    };

    el.isConnected = true;
    el.setAttribute("kind", "github");
    const { body } = buildCardTree("github", el);

    // Simulate HTML Custom Element upgrade order: attributeChangedCallback runs before connectedCallback.
    el.attributeChangedCallback("kind", null, "github");
    expect(fetchFn).toHaveBeenCalledTimes(0);

    el.connectedCallback();
    await vi.waitFor(() => {
      expect(body.getAttribute("aria-busy")).toBeNull();
    });
    expect(fetchFn).toHaveBeenCalledTimes(1);

    // Subsequent dynamic kind mutation while connected triggers a fresh fetch.
    el.setAttribute("kind", "lastfm");
    el.attributeChangedCallback("kind", "github", "lastfm");
    await vi.waitFor(() => {
      expect(body.getAttribute("aria-busy")).toBeNull();
    });
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });
});
