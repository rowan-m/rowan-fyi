import { describe, expect, test } from "vitest";
import { applyActivityPayload } from "./activity-widgets";
import type { ActivityPayload } from "@/utils/activity-types";

class FakeElement {
  textContent = "";
  href = "";
  dateTime = "";
  hidden = false;
  dataset: Record<string, string> = {};
  attributes = new Map<string, string>();
  children = new Map<string, FakeElement>();

  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }

  removeAttribute(name: string): void {
    this.attributes.delete(name);
  }

  querySelector<T>(selector: string): T | null {
    return (this.children.get(selector) as unknown as T | undefined) ?? null;
  }

  replaceChildren(): void {
    // No-op in minimal unit test fake.
  }
}

function makeCard(selectors: string[]): FakeElement {
  const card = new FakeElement();
  for (const sel of selectors) {
    card.children.set(sel, new FakeElement());
  }
  return card;
}

describe("applyActivityPayload", () => {
  test("hydrates Last.fm, Bluesky, and GitHub cards safely without innerHTML", () => {
    const lastfmCard = makeCard([
      "[data-activity-status]",
      "[data-activity-time]",
      "[data-activity-link]",
      "[data-activity-title]",
      "[data-activity-subtitle]",
      "[data-activity-detail]",
    ]);
    const blueskyCard = makeCard([
      "[data-activity-status]",
      "[data-activity-time]",
      "[data-activity-link]",
      "[data-activity-quote]",
      "[data-activity-detail]",
    ]);
    const githubCard = makeCard([
      "[data-activity-status]",
      "[data-activity-time]",
      "[data-activity-link]",
      "[data-activity-title]",
      "[data-activity-summary]",
      "[data-activity-detail]",
    ]);

    const root = new FakeElement();
    root.children.set('[data-activity-card="lastfm"]', lastfmCard);
    root.children.set('[data-activity-card="bluesky"]', blueskyCard);
    root.children.set('[data-activity-card="github"]', githubCard);

    const payload: ActivityPayload = {
      lastfm: {
        track: "Discipline",
        artist: "Nine Inch Nails",
        album: "The Slip",
        url: "https://www.last.fm/music/Nine+Inch+Nails/_/Discipline",
        nowPlaying: true,
      },
      bluesky: {
        text: "Polishing rowan.fyi",
        url: "https://bsky.app/profile/rowan.fyi/post/abc123",
        createdAt: "2026-12-27T16:00:00.000Z",
        handle: "rowan.fyi",
        embedTitle: "rowan.fyi",
      },
      github: {
        action: "Merged PR",
        repo: "google/recaptcha",
        summary: "ci: add PHP 8.6 to test matrix",
        detail: "#676 · main",
        url: "https://github.com/google/recaptcha/pull/676",
        createdAt: "2026-12-27T14:30:00.000Z",
      },
      fetchedAt: "2026-12-27T18:00:00.000Z",
    };

    const nowMs = Date.parse("2026-12-27T18:00:00.000Z");
    applyActivityPayload(root as unknown as ParentNode, payload, nowMs);

    expect(lastfmCard.dataset.nowPlaying).toBe("true");
    expect(lastfmCard.children.get("[data-activity-status]")?.textContent).toBe("Now playing");
    expect(lastfmCard.children.get("[data-activity-title]")?.textContent).toBe("Discipline");
    expect(lastfmCard.children.get("[data-activity-subtitle]")?.textContent).toBe("Nine Inch Nails");
    expect(lastfmCard.children.get("[data-activity-detail]")?.textContent).toBe("The Slip");
    expect(lastfmCard.children.get("[data-activity-link]")?.href).toBe(
      "https://www.last.fm/music/Nine+Inch+Nails/_/Discipline",
    );

    expect(blueskyCard.dataset.hasDetail).toBe("true");
    expect(blueskyCard.children.get("[data-activity-quote]")?.textContent).toBe("Polishing rowan.fyi");
    expect(blueskyCard.children.get("[data-activity-detail]")?.textContent).toBe("→ rowan.fyi");
    expect(blueskyCard.children.get("[data-activity-time]")?.textContent).toBe("2h ago");

    expect(githubCard.children.get("[data-activity-status]")?.textContent).toBe("Merged PR");
    expect(githubCard.children.get("[data-activity-title]")?.textContent).toBe("google/recaptcha");
    expect(githubCard.children.get("[data-activity-summary]")?.textContent).toBe("ci: add PHP 8.6 to test matrix");
    expect(githubCard.children.get("[data-activity-detail]")?.textContent).toBe("#676 · main");
    expect(githubCard.children.get("[data-activity-time]")?.textContent).toBe("3h ago");
  });
});
