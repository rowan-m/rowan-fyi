import { LitElement, html, css, nothing, type TemplateResult } from "lit";
import { customElement, property, state } from "lit/decorators.js";
import { unsafeHTML } from "lit/directives/unsafe-html.js";
import DOMPurify from "dompurify";
import { fetchAllComments, isSafeUrl, linkifyBlueskyHtml, type BlueskyFacet, type Comment } from "./helpers";

const CACHE_KEY_PREFIX = "social-comments-v3-";
const CACHE_TTL = 5 * 60 * 1000; // 5 minutes

@customElement("social-comments")
export class SocialCommentsWidget extends LitElement {
  @property({ type: String, attribute: "canonical-url" }) canonicalUrl = "";
  @property({ type: String, attribute: "location-url" }) locationUrl = "";
  @property({ type: String, attribute: "bsky-url" }) bskyUrl = "";
  @property({ type: String, attribute: "mastodon-url" }) mastodonUrl = "";

  @state() private comments: Comment[] = [];
  @state() private loading = true;
  @state() private error = "";

  static readonly styles = css`
    :host {
      display: block;
    }

    .loading {
      font-style: italic;
      color: var(--main-muted-fg, #666);
    }

    .error {
      color: #c00000;
    }

    .comment {
      display: flex;
      flex-direction: column;
      gap: 0.5rem;
      padding-top: 1.5rem;
    }

    .comment-header {
      display: flex;
      align-items: center;
      gap: 0.75rem;
    }

    .comment-avatar {
      width: 2.5rem;
      height: 2.5rem;
      border-radius: 50%;
      object-fit: cover;
      background-color: var(--sec-bg, #eee);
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
      color: var(--main-accent, #0056b3);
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
      border-left: 1px solid var(--sec-border, #ddd);
      display: flex;
      flex-direction: column;
      gap: 1.5rem;
      margin-top: 1rem;
    }

    .comment-images {
      display: flex;
      flex-wrap: wrap;
      gap: 0.5rem;
      margin-top: 0.5rem;
    }

    .comment-images img {
      max-height: 20rem;
      border-radius: 8px;
    }
  `;

  async connectedCallback() {
    super.connectedCallback();
    await this.initComments();
  }

  private async initComments() {
    const cacheKey =
      CACHE_KEY_PREFIX +
      this.canonicalUrl.replace(/[^a-zA-Z0-9]/g, "-") +
      (this.locationUrl ? "-" + this.locationUrl.replace(/[^a-zA-Z0-9]/g, "-") : "");
    const cachedData = localStorage.getItem(cacheKey);

    if (cachedData) {
      try {
        const { timestamp, comments } = JSON.parse(cachedData);
        if (Date.now() - timestamp < CACHE_TTL) {
          this.comments = comments;
          this.loading = false;
          return;
        }
      } catch (e) {
        // ignore corrupted cache
        console.warn("Ignored corrupted cache", e);
      }
    }

    try {
      this.comments = await fetchAllComments(this.canonicalUrl, this.locationUrl, this.bskyUrl, this.mastodonUrl);
      localStorage.setItem(
        cacheKey,
        JSON.stringify({
          timestamp: Date.now(),
          comments: this.comments,
        }),
      );
    } catch (error) {
      console.error("Failed to fetch comments:", error);
      this.error = "Failed to load comments. Please try again later.";
    } finally {
      this.loading = false;
    }
  }

  // --- Rendering logic ---

  private sanitizeMastodonHtml(htmlStr: string): string {
    return DOMPurify.sanitize(htmlStr, {
      ALLOWED_TAGS: [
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
      ],
      ALLOWED_ATTR: ["href", "class", "target", "rel"],
    });
  }

  private renderBlueskyHtml(text: string, facets?: BlueskyFacet[]): string {
    return linkifyBlueskyHtml(text, facets, (dirty) =>
      DOMPurify.sanitize(dirty, {
        ALLOWED_TAGS: ["a", "br"],
        ALLOWED_ATTR: ["href", "target", "rel"],
      }),
    );
  }

  renderComment(comment: Comment): TemplateResult {
    const avatar = isSafeUrl(comment.authorAvatar) ? comment.authorAvatar : "";
    const authorUrl = isSafeUrl(comment.authorUrl) ? comment.authorUrl : "#";
    const commentUrl = isSafeUrl(comment.url) ? comment.url : "#";
    const date = new Date(comment.publishedAt).toLocaleString();

    const contentHtml =
      comment.source === "mastodon"
        ? this.sanitizeMastodonHtml(comment.content)
        : this.renderBlueskyHtml(comment.content, comment.facets);

    return html`
      <article class="comment" id="comment-${comment.id.replace(/[^a-zA-Z0-9]/g, "-")}">
        <div class="comment-header">
          <img class="comment-avatar" src="${avatar}" alt="${comment.authorName}" loading="lazy" />
          <div class="comment-author-info">
            <a class="comment-author-name" href="${authorUrl}">${comment.authorName}</a>
            <a class="comment-author-handle" href="${authorUrl}">@${comment.authorHandle}</a>
          </div>
        </div>
        <div class="comment-content">${unsafeHTML(contentHtml)}</div>

        ${
          comment.images && comment.images.length > 0
            ? html`
                <div class="comment-images">
                  ${comment.images.map(
                    (img) => html`
                      ${
                        isSafeUrl(img.url)
                          ? html`<img src="${img.url}" alt="${img.alt || ""}" loading="lazy" />`
                          : nothing
                      }
                    `,
                  )}
                </div>
              `
            : nothing
        }

        <div class="comment-meta">
          <a href="${commentUrl}" target="_blank" rel="noopener">${date}</a>
        </div>

        ${
          comment.replies && comment.replies.length > 0
            ? html` <div class="comment-replies">${comment.replies.map((reply) => this.renderComment(reply))}</div> `
            : nothing
        }
      </article>
    `;
  }

  render() {
    if (this.loading) {
      return html`<p class="loading">Loading comments from Bluesky and Mastodon...</p>`;
    }

    if (this.error) {
      return html`<p class="error">${this.error}</p>`;
    }

    if (this.comments.length === 0) {
      return html`<p>No comments found yet. Be the first to share your thoughts!</p>`;
    }

    return html` <div id="comments-container">${this.comments.map((comment) => this.renderComment(comment))}</div> `;
  }
}
