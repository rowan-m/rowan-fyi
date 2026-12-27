import { describe, expect, test } from "vitest";
import { renderActivityCard } from "./activity-card";
import type { BlueskyActivity, GitHubActivity, LastFmActivity } from "@/utils/activity";

class FakeElement {
  textContent = "";
  href = "";
  dateTime = "";
  hidden = false;
  attributes = new Map<string, string>();
  children = new Map<string, FakeElement>();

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

describe("renderActivityCard", () => {
  test("updates Last.fm, Bluesky, and GitHub cards and ElementInternals states in place", () => {
    const nowMs = Date.parse("2026-12-27T18:00:00.000Z");

    const lastfmStates = new Set<string>();
    const lastfmCard = makeCard([
      "[data-activity-status]",
      "[data-activity-time]",
      "[data-activity-link]",
      "[data-activity-title]",
      "[data-activity-subtitle]",
      "[data-activity-detail]",
    ]);
    const lastfmData: LastFmActivity = {
      track: "Discipline",
      artist: "Nine Inch Nails",
      album: "The Slip",
      url: "https://www.last.fm/music/Nine+Inch+Nails/_/Discipline",
      nowPlaying: true,
    };

    renderActivityCard(
      lastfmCard as unknown as HTMLElement,
      "lastfm",
      lastfmData,
      { states: lastfmStates } as unknown as ElementInternals,
      nowMs,
    );

    expect(lastfmStates.has("now-playing")).toBe(true);
    expect(lastfmCard.children.get("[data-activity-status]")?.textContent).toBe("Now playing");
    expect(lastfmCard.children.get("[data-activity-title]")?.textContent).toBe("Discipline");
    expect(lastfmCard.children.get("[data-activity-subtitle]")?.textContent).toBe("Nine Inch Nails");
    expect(lastfmCard.children.get("[data-activity-detail]")?.textContent).toBe("The Slip");

    const blueskyStates = new Set<string>();
    const blueskyCard = makeCard([
      "[data-activity-status]",
      "[data-activity-time]",
      "[data-activity-link]",
      "[data-activity-quote]",
      "[data-activity-detail]",
    ]);
    const blueskyData: BlueskyActivity = {
      text: "Polishing rowan.fyi",
      url: "https://bsky.app/profile/rowan.fyi/post/abc123",
      createdAt: "2026-12-27T16:00:00.000Z",
      handle: "rowan.fyi",
      embedTitle: "rowan.fyi",
    };

    renderActivityCard(
      blueskyCard as unknown as HTMLElement,
      "bluesky",
      blueskyData,
      { states: blueskyStates } as unknown as ElementInternals,
      nowMs,
    );

    expect(blueskyStates.has("has-detail")).toBe(true);
    expect(blueskyCard.children.get("[data-activity-quote]")?.textContent).toBe("Polishing rowan.fyi");
    expect(blueskyCard.children.get("[data-activity-detail]")?.textContent).toBe("→ rowan.fyi");
    expect(blueskyCard.children.get("[data-activity-time]")?.textContent).toBe("2 hr ago");

    const githubCard = makeCard([
      "[data-activity-status]",
      "[data-activity-time]",
      "[data-activity-link]",
      "[data-activity-title]",
      "[data-activity-summary]",
      "[data-activity-detail]",
    ]);
    const githubData: GitHubActivity = {
      action: "Merged PR",
      repo: "google/recaptcha",
      summary: "ci: add PHP 8.6 to test matrix",
      detail: "#676 · main",
      url: "https://github.com/google/recaptcha/pull/676",
      createdAt: "2026-12-27T14:30:00.000Z",
    };

    renderActivityCard(githubCard as unknown as HTMLElement, "github", githubData, null, nowMs);

    expect(githubCard.children.get("[data-activity-status]")?.textContent).toBe("Merged PR");
    expect(githubCard.children.get("[data-activity-title]")?.textContent).toBe("google/recaptcha");
    expect(githubCard.children.get("[data-activity-summary]")?.textContent).toBe("ci: add PHP 8.6 to test matrix");
    expect(githubCard.children.get("[data-activity-detail]")?.textContent).toBe("#676 · main");
    expect(githubCard.children.get("[data-activity-time]")?.textContent).toBe("3 hr ago");
  });
});
