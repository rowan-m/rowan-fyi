import { fetchAllComments, isSafeUrl, tokenizeBlueskyText, type Comment } from "./helpers";

const CACHE_KEY_PREFIX = "social-comments-v4-";
const CACHE_TTL = 5 * 60 * 1000;

const MASTODON_ALLOWED_TAGS = [
  "p",
  "br",
  "a",
  "span",
  "b",
  "i",
  "strong",
  "em",
  "u",
  "del",
  "blockquote",
  "code",
  "pre",
  "ul",
  "ol",
  "li",
];

const WIDGET_CSS = `
:host {
  display: block;
}

.loading {
  font-style: italic;
  color: var(--main-muted-fg, #666);
}

.error {
  color: light-dark(#b00020, #ff7b89);
}

a:focus-visible {
  outline: 2px solid var(--focus-ring, Highlight);
  outline-offset: 2px;
  border-radius: 0.1rem;
}

.comment {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  padding-top: 1.25rem;
  border-top: 1px solid var(--main-border, #a9b6c3);
}

.comment:first-child {
  border-top: 0;
}

.comment-header {
  display: flex;
  align-items: center;
  gap: 0.75rem;
}

.comment-avatar,
.comment-avatar-placeholder {
  width: 2.5rem;
  height: 2.5rem;
  border-radius: 50%;
  flex-shrink: 0;
  background-color: var(--sec-bg, #1c3345);
}

.comment-avatar {
  object-fit: cover;
}

.comment-avatar-placeholder {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  color: var(--sec-fg, #dbe4ee);
  font-weight: bold;
  font-size: 0.95rem;
}

.comment-author-info {
  display: flex;
  flex-direction: column;
  line-height: 1.2;
}

.comment-author-name {
  font-weight: bold;
  color: var(--main-fg, #333);
  text-decoration: none;
  font-size: 0.95rem;
}

.comment-author-handle {
  font-size: 0.8rem;
  color: var(--main-muted-fg, #666);
  text-decoration: none;
}

.comment-content {
  font-size: 1rem;
  line-height: 1.6;
  color: var(--main-fg, #333);
  word-break: break-word;
}

.comment-content p {
  margin-block: 0.5rem;
}

.comment-content a {
  color: var(--main-fg, #333);
  text-decoration: underline solid var(--main-accent-soft, #9e2a2b) max(1px, 0.08em);
  text-underline-offset: 0.2em;
}

.comment-content a:hover,
.comment-content a:focus-visible {
  color: var(--main-highlight, #1a354d);
  text-decoration-color: var(--main-accent, #9e2a2b);
}

.comment-meta {
  font-size: 0.75rem;
  color: var(--main-muted-fg, #666);
}

.comment-meta a {
  color: var(--main-muted-fg, #666);
  text-decoration: none;
}

.comment-replies {
  margin-left: 1rem;
  padding-left: 1rem;
  border-left: 1px solid var(--main-border, #a9b6c3);
  display: flex;
  flex-direction: column;
  gap: 1.25rem;
  margin-top: 0.75rem;
}

.comment-images {
  display: flex;
  flex-wrap: wrap;
  gap: 0.5rem;
  margin-top: 0.5rem;
}

.comment-images img {
  max-height: 20rem;
  max-width: 100%;
  height: auto;
  border: 1px solid var(--main-border, #a9b6c3);
}
`;

let sharedStyleSheet: CSSStyleSheet | null = null;

function getSharedStyleSheet(): CSSStyleSheet | null {
  if (typeof CSSStyleSheet === "undefined") return null;
  if (!sharedStyleSheet) {
    try {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(WIDGET_CSS);
      sharedStyleSheet = sheet;
    } catch {
      return null;
    }
  }
  return sharedStyleSheet;
}

function readCache(cacheKey: string): Comment[] | null {
  try {
    const raw = window.sessionStorage.getItem(cacheKey);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { timestamp?: unknown; comments?: unknown };
    if (typeof parsed?.timestamp !== "number" || !Array.isArray(parsed?.comments)) {
      return null;
    }
    if (Date.now() - parsed.timestamp >= CACHE_TTL) {
      window.sessionStorage.removeItem(cacheKey);
      return null;
    }
    return parsed.comments as Comment[];
  } catch {
    return null;
  }
}

function writeCache(cacheKey: string, comments: Comment[]): void {
  try {
    window.sessionStorage.setItem(cacheKey, JSON.stringify({ timestamp: Date.now(), comments }));
  } catch {
    // Ignore QuotaExceededError / SecurityError in restricted storage modes.
  }
}

type SetHtmlElement = Element & {
  setHTML?: (input: string, options?: { sanitizer?: { elements: string[]; attributes: string[] } }) => void;
};

function hardenAnchorAttributes(root: ParentNode): void {
  root.querySelectorAll("a").forEach((anchor) => {
    const href = anchor.getAttribute("href") ?? "";
    if (!isSafeUrl(href)) {
      anchor.removeAttribute("href");
      anchor.removeAttribute("target");
      anchor.removeAttribute("rel");
      return;
    }
    anchor.setAttribute("href", href.trim());
    anchor.setAttribute("target", "_blank");
    anchor.setAttribute("rel", "noopener noreferrer");
  });
}

let domPurifyPromise: Promise<typeof import("dompurify")> | null = null;

async function renderMastodonContent(container: HTMLElement, dirtyHtml: string): Promise<void> {
  const el = container as SetHtmlElement;
  if (typeof el.setHTML === "function") {
    el.setHTML(dirtyHtml, {
      sanitizer: {
        elements: MASTODON_ALLOWED_TAGS,
        attributes: ["href"],
      },
    });
    hardenAnchorAttributes(container);
    return;
  }

  domPurifyPromise ??= import("dompurify");
  const { default: DOMPurify } = await domPurifyPromise;
  const fragment = DOMPurify.sanitize(dirtyHtml, {
    ALLOWED_TAGS: MASTODON_ALLOWED_TAGS,
    ALLOWED_ATTR: ["href"],
    ALLOW_ARIA_ATTR: false,
    ALLOW_DATA_ATTR: false,
    KEEP_CONTENT: false,
    RETURN_DOM_FRAGMENT: true,
  });
  if (!fragment) {
    container.replaceChildren();
    return;
  }
  hardenAnchorAttributes(fragment);
  container.replaceChildren(fragment);
}

function renderBlueskyContent(container: HTMLElement, comment: Comment): void {
  const fragment = document.createDocumentFragment();
  for (const segment of tokenizeBlueskyText(comment.content, comment.facets)) {
    if (segment.type === "break") {
      fragment.append(document.createElement("br"));
    } else if (segment.type === "link") {
      const a = document.createElement("a");
      a.href = segment.href;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
      a.textContent = segment.text;
      fragment.append(a);
    } else {
      fragment.append(document.createTextNode(segment.text));
    }
  }
  container.replaceChildren(fragment);
}

function createLinkOrSpan(text: string, href: string, className: string): HTMLElement {
  if (isSafeUrl(href)) {
    const a = document.createElement("a");
    a.className = className;
    a.href = href.trim();
    a.target = "_blank";
    a.rel = "noopener noreferrer";
    a.textContent = text;
    return a;
  }
  const span = document.createElement("span");
  span.className = className;
  span.textContent = text;
  return span;
}

function createTimeElement(publishedAt: string): HTMLElement {
  const time = document.createElement("time");
  const parsed = new Date(publishedAt);
  if (!Number.isNaN(parsed.valueOf())) {
    time.dateTime = parsed.toISOString();
    time.textContent = parsed.toLocaleString();
  } else {
    time.textContent = publishedAt;
  }
  return time;
}

class SocialCommentsWidget extends HTMLElement {
  private readonly shadow: ShadowRoot;
  private readonly bodyEl: HTMLDivElement;
  private abortController: AbortController | null = null;

  constructor() {
    super();
    this.shadow = this.attachShadow({ mode: "open" });

    const sheet = getSharedStyleSheet();
    if (sheet && "adoptedStyleSheets" in this.shadow) {
      this.shadow.adoptedStyleSheets = [sheet];
    } else {
      const style = document.createElement("style");
      style.textContent = WIDGET_CSS;
      this.shadow.append(style);
    }

    this.bodyEl = document.createElement("div");
    this.shadow.append(this.bodyEl);
  }

  connectedCallback(): void {
    this.abortController?.abort();
    this.abortController = new AbortController();
    this.renderStatus("Loading comments from Bluesky and Mastodon...", "loading");
    void this.initComments(this.abortController.signal);
  }

  disconnectedCallback(): void {
    this.abortController?.abort();
    this.abortController = null;
  }

  private renderStatus(message: string, className: "loading" | "error" | ""): void {
    const p = document.createElement("p");
    if (className) p.className = className;
    if (className === "error") {
      p.setAttribute("role", "alert");
    } else {
      p.setAttribute("role", "status");
      p.setAttribute("aria-live", "polite");
    }
    p.textContent = message;
    this.bodyEl.replaceChildren(p);
  }

  private async buildCommentElement(comment: Comment): Promise<HTMLElement> {
    const article = document.createElement("article");
    article.className = "comment";
    article.id = `comment-${comment.id.replace(/[^a-zA-Z0-9]/g, "-")}`;

    const header = document.createElement("div");
    header.className = "comment-header";

    if (isSafeUrl(comment.authorAvatar)) {
      const avatar = document.createElement("img");
      avatar.className = "comment-avatar";
      avatar.src = comment.authorAvatar.trim();
      avatar.alt = "";
      avatar.width = 40;
      avatar.height = 40;
      avatar.loading = "lazy";
      avatar.decoding = "async";
      header.append(avatar);
    } else {
      const placeholder = document.createElement("span");
      placeholder.className = "comment-avatar-placeholder";
      placeholder.setAttribute("aria-hidden", "true");
      placeholder.textContent = (comment.authorName || comment.authorHandle || "?").trim().charAt(0).toUpperCase();
      header.append(placeholder);
    }

    const authorInfo = document.createElement("div");
    authorInfo.className = "comment-author-info";
    authorInfo.append(
      createLinkOrSpan(comment.authorName, comment.authorUrl, "comment-author-name"),
      createLinkOrSpan(`@${comment.authorHandle}`, comment.authorUrl, "comment-author-handle"),
    );
    header.append(authorInfo);
    article.append(header);

    const contentEl = document.createElement("div");
    contentEl.className = "comment-content";
    if (comment.source === "mastodon") {
      await renderMastodonContent(contentEl, comment.content);
    } else {
      renderBlueskyContent(contentEl, comment);
    }
    article.append(contentEl);

    const safeImages = (comment.images ?? []).filter((img) => isSafeUrl(img.url));
    if (safeImages.length > 0) {
      const imagesEl = document.createElement("div");
      imagesEl.className = "comment-images";
      for (const imgData of safeImages) {
        const img = document.createElement("img");
        img.src = imgData.url.trim();
        img.alt = imgData.alt || "";
        img.loading = "lazy";
        img.decoding = "async";
        imagesEl.append(img);
      }
      article.append(imagesEl);
    }

    const metaEl = document.createElement("div");
    metaEl.className = "comment-meta";
    const timeEl = createTimeElement(comment.publishedAt);
    if (isSafeUrl(comment.url)) {
      const link = document.createElement("a");
      link.href = comment.url.trim();
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(timeEl);
      metaEl.append(link);
    } else {
      metaEl.append(timeEl);
    }
    article.append(metaEl);

    if (comment.replies && comment.replies.length > 0) {
      const repliesEl = document.createElement("div");
      repliesEl.className = "comment-replies";
      const replyNodes = await Promise.all(comment.replies.map((reply) => this.buildCommentElement(reply)));
      repliesEl.append(...replyNodes);
      article.append(repliesEl);
    }

    return article;
  }

  private async renderComments(comments: Comment[]): Promise<void> {
    if (comments.length === 0) {
      this.renderStatus("No comments found yet. Be the first to share your thoughts!", "");
      return;
    }

    const container = document.createElement("div");
    container.id = "comments-container";
    const nodes = await Promise.all(comments.map((comment) => this.buildCommentElement(comment)));
    container.append(...nodes);
    this.bodyEl.replaceChildren(container);
  }

  private async initComments(signal: AbortSignal): Promise<void> {
    const canonicalUrl = this.getAttribute("canonical-url") ?? "";
    const locationUrl = this.getAttribute("location-url") ?? "";
    const bskyUrl = this.getAttribute("bsky-url") ?? "";
    const mastodonUrl = this.getAttribute("mastodon-url") ?? "";

    const cacheKey =
      CACHE_KEY_PREFIX +
      canonicalUrl.replace(/[^a-zA-Z0-9]/g, "-") +
      (locationUrl ? "-" + locationUrl.replace(/[^a-zA-Z0-9]/g, "-") : "");

    const cached = readCache(cacheKey);
    if (cached) {
      await this.renderComments(cached);
      return;
    }

    try {
      const comments = await fetchAllComments(canonicalUrl, locationUrl, bskyUrl, mastodonUrl, fetch, signal);
      if (signal.aborted) return;
      writeCache(cacheKey, comments);
      await this.renderComments(comments);
    } catch (error) {
      if (signal.aborted) return;
      console.error("Failed to fetch comments:", error);
      this.renderStatus("Failed to load comments. Please try again later.", "error");
    }
  }
}

if (typeof customElements !== "undefined" && !customElements.get("social-comments")) {
  customElements.define("social-comments", SocialCommentsWidget);
}
