import { loadBlueskyGraph } from "./_bsky";
import { isAbortError } from "./_concurrency";
import { loadMastodonGraph } from "./_mastodon";
import { buildGraphData, EventTimeline, InteractionNetwork } from "./_timeline";
import type { GraphLoadResult, NetworkNode } from "./_types";
import { isSafeHttpUrl, parsePostUrl } from "./_url";
import { Visualizer, WebGLUnavailableError } from "./_visualizer";

const SPEED_OPTIONS = [1, 2, 0.5] as const;

function formatTimestamp(ms: number): string {
  const d = new Date(ms);
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  const hours = String(d.getHours()).padStart(2, "0");
  const minutes = String(d.getMinutes()).padStart(2, "0");
  return `${year}-${month}-${day} ${hours}:${minutes}`;
}

function getRequiredElement<T extends HTMLElement>(id: string): T {
  const el = document.getElementById(id);
  if (!el) {
    throw new Error(`Missing required DOM element: #${id}`);
  }
  return el as T;
}

/**
 * Coordinates URL input, bidirectional Bluesky/Mastodon loading,
 * timeline playback, post inspection, and 3D graph visualization.
 */
export class AppController {
  private readonly urlForm: HTMLFormElement;
  private readonly urlInput: HTMLInputElement;
  private readonly loadBtn: HTMLButtonElement;
  private readonly playbackBar: HTMLElement;
  private readonly playbackControls: HTMLElement;
  private readonly legendBar: HTMLElement;
  private readonly playPauseBtn: HTMLButtonElement;
  private readonly tourBtn: HTMLButtonElement;
  private readonly resetViewBtn: HTMLButtonElement;
  private readonly speedBtn: HTMLButtonElement;
  private readonly timeSlider: HTMLInputElement;
  private readonly timeText: HTMLElement;
  private readonly statusMessage: HTMLElement;
  private readonly loadingSpinner: HTMLElement;
  private readonly initialStatus: HTMLElement;
  private readonly initialMessage: HTMLElement;

  private readonly inspector: HTMLElement;
  private readonly inspectorBadge: HTMLElement;
  private readonly inspectorAuthor: HTMLElement;
  private readonly inspectorHandle: HTMLElement;
  private readonly inspectorTime: HTMLElement;
  private readonly inspectorText: HTMLElement;
  private readonly inspectorMetrics: HTMLElement;
  private readonly inspectorLink: HTMLAnchorElement;
  private readonly inspectorCloseBtn: HTMLButtonElement;

  private readonly statReplies: HTMLElement;
  private readonly statQuotes: HTMLElement;
  private readonly statLikes: HTMLElement;
  private readonly statReposts: HTMLElement;

  private readonly visualizer: Visualizer | null = null;
  private readonly prefersReducedMotion: boolean;

  private timeline = new EventTimeline();
  private network = new InteractionNetwork();
  private activeAbortController: AbortController | null = null;

  private isPlaying = false;
  private playbackRafId: number | null = null;
  private currentStep = 0;
  private lastAppliedStep = -1;
  private visibleNodeIds = new Set<string>();
  private liveCounts = { replies: 0, quotes: 0, likes: 0, reposts: 0 };
  private playbackStartTime = 0;
  private speedIndex = 0;

  constructor() {
    this.urlForm = getRequiredElement<HTMLFormElement>("url-form");
    this.urlInput = getRequiredElement<HTMLInputElement>("post-url");
    this.loadBtn = getRequiredElement<HTMLButtonElement>("load-btn");
    this.playbackBar = getRequiredElement<HTMLElement>("playback-bar");
    this.playbackControls = getRequiredElement<HTMLElement>("playback-controls");
    this.legendBar = getRequiredElement<HTMLElement>("legend-bar");
    this.playPauseBtn = getRequiredElement<HTMLButtonElement>("play-pause-btn");
    this.tourBtn = getRequiredElement<HTMLButtonElement>("tour-btn");
    this.resetViewBtn = getRequiredElement<HTMLButtonElement>("reset-view-btn");
    this.speedBtn = getRequiredElement<HTMLButtonElement>("speed-btn");
    this.timeSlider = getRequiredElement<HTMLInputElement>("time-slider");
    this.timeText = getRequiredElement<HTMLElement>("time-text");
    this.statusMessage = getRequiredElement<HTMLElement>("status-message");
    this.loadingSpinner = getRequiredElement<HTMLElement>("loading-spinner");
    this.initialStatus = getRequiredElement<HTMLElement>("initial-status");
    this.initialMessage = getRequiredElement<HTMLElement>("initial-message");

    this.inspector = getRequiredElement<HTMLElement>("post-inspector");
    this.inspectorBadge = getRequiredElement<HTMLElement>("inspector-badge");
    this.inspectorAuthor = getRequiredElement<HTMLElement>("inspector-author");
    this.inspectorHandle = getRequiredElement<HTMLElement>("inspector-handle");
    this.inspectorTime = getRequiredElement<HTMLElement>("inspector-time");
    this.inspectorText = getRequiredElement<HTMLElement>("inspector-text");
    this.inspectorMetrics = getRequiredElement<HTMLElement>("inspector-metrics");
    this.inspectorLink = getRequiredElement<HTMLAnchorElement>("inspector-link");
    this.inspectorCloseBtn = getRequiredElement<HTMLButtonElement>("inspector-close-btn");

    this.statReplies = getRequiredElement<HTMLElement>("stat-replies");
    this.statQuotes = getRequiredElement<HTMLElement>("stat-quotes");
    this.statLikes = getRequiredElement<HTMLElement>("stat-likes");
    this.statReposts = getRequiredElement<HTMLElement>("stat-reposts");

    this.prefersReducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

    try {
      const container = getRequiredElement<HTMLElement>("canvas-container");
      this.visualizer = new Visualizer(container);
      this.visualizer.onTourChange = (enabled) => this.updateTourBtn(enabled);
      this.visualizer.onNodeSelect = (nodeId) => this.inspectNode(nodeId);
      this.visualizer.start();
    } catch (err) {
      if (err instanceof WebGLUnavailableError) {
        this.setStatus(err.message, false, true);
        this.initialMessage.textContent = err.message;
        this.loadBtn.disabled = true;
      } else {
        throw err;
      }
    }

    this.setupEventListeners();
    this.updateTourBtn(false);
    this.updateSpeedBtn();
    this.checkUrlParams();
  }

  private setupEventListeners(): void {
    this.urlForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (this.activeAbortController) {
        this.cancelActiveLoad();
      } else {
        void this.loadFromInput();
      }
    });

    for (const btn of document.querySelectorAll<HTMLButtonElement>("[data-example-url]")) {
      btn.addEventListener("click", () => {
        const exampleUrl = btn.dataset.exampleUrl;
        if (!exampleUrl) return;
        this.urlInput.value = exampleUrl;
        void this.loadFromInput();
      });
    }

    this.playPauseBtn.addEventListener("click", () => this.togglePlayback());
    this.tourBtn.addEventListener("click", () => this.toggleTour());
    this.resetViewBtn.addEventListener("click", () => this.visualizer?.resetView());
    this.speedBtn.addEventListener("click", () => this.cycleSpeed());
    this.timeSlider.addEventListener("input", () => this.seek(Number.parseFloat(this.timeSlider.value)));
    this.inspectorCloseBtn.addEventListener("click", () => this.inspectNode(null));

    window.addEventListener("keydown", (e) => this.handleKeydown(e));
  }

  private handleKeydown(e: KeyboardEvent): void {
    const activeTag = document.activeElement?.tagName;
    if (activeTag === "INPUT" || activeTag === "TEXTAREA") return;

    if (e.key === "Escape" && !this.inspector.classList.contains("hidden")) {
      this.inspectNode(null);
      return;
    }

    if (this.timeline.events.length === 0) return;

    if (e.code === "Space") {
      e.preventDefault();
      this.togglePlayback();
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      this.stepBy(-1);
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      this.stepBy(1);
    }
  }

  private checkUrlParams(): void {
    const params = new URLSearchParams(window.location.search);
    const url = params.get("url");
    if (url) {
      this.urlInput.value = url;
      this.initialStatus.classList.add("hidden");
      void this.load(url);
    }
  }

  private async loadFromInput(): Promise<void> {
    const rawUrl = this.urlInput.value.trim();
    if (!rawUrl) return;
    this.urlInput.value = rawUrl;
    const params = new URLSearchParams(window.location.search);
    params.set("url", rawUrl);
    window.history.replaceState({}, "", `${window.location.pathname}?${params.toString()}`);
    await this.load(rawUrl);
  }

  private cancelActiveLoad(): void {
    if (!this.activeAbortController) return;
    this.activeAbortController.abort();
    this.activeAbortController = null;
    this.setLoadingButtonState(false);
    this.setStatus("Load cancelled", false);
  }

  private setLoadingButtonState(isLoading: boolean): void {
    this.loadBtn.textContent = isLoading ? " Cancel" : " Visualize";
    const icon = document.createElement("span");
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = isLoading ? "✕" : "🌐";
    this.loadBtn.prepend(icon);
  }

  private stopPlayback(): void {
    this.isPlaying = false;
    if (this.playbackRafId !== null) {
      cancelAnimationFrame(this.playbackRafId);
      this.playbackRafId = null;
    }
    this.updatePlayPauseBtn();
  }

  async load(urlStr: string): Promise<void> {
    if (!this.visualizer) return;

    this.initialStatus.classList.add("hidden");

    const parsed = parsePostUrl(urlStr);
    if (!parsed) {
      this.setStatus("Please enter a valid Bluesky or Mastodon post URL", false, true);
      return;
    }

    this.activeAbortController?.abort();
    const controller = new AbortController();
    this.activeAbortController = controller;
    const { signal } = controller;

    this.stopPlayback();
    this.inspectNode(null);
    this.playbackControls.classList.add("hidden");
    this.legendBar.classList.add("hidden");
    this.visualizer.clear();
    this.timeline = new EventTimeline();
    this.network = new InteractionNetwork();
    this.currentStep = 0;
    this.lastAppliedStep = -1;
    this.visibleNodeIds.clear();
    this.liveCounts = { replies: 0, quotes: 0, likes: 0, reposts: 0 };
    document.title = "LinkAge";

    this.setLoadingButtonState(true);

    try {
      const onProgress = (msg: string) => {
        if (!signal.aborted) {
          this.setStatus(msg, true);
        }
      };

      const result: GraphLoadResult =
        parsed.platform === "mastodon"
          ? await loadMastodonGraph(parsed, { signal, onProgress })
          : await loadBlueskyGraph(parsed, { signal, onProgress });

      if (signal.aborted) return;

      this.processData(result);

      const rootNode = this.network.nodes.get(result.rootUri);
      const rootHandle = rootNode?.data.author.handle;
      const prefix = result.walkedBackwards && rootHandle ? `Explored backwards to root @${rootHandle} · ` : "";
      this.setStatus(
        `${prefix}Ready (${this.network.nodes.size} posts) · Drag to orbit · Shift/right-drag or WASD to pan · Scroll to zoom`,
        false,
      );
    } catch (err) {
      if (isAbortError(err) || signal.aborted) {
        return;
      }
      const message = err instanceof Error ? err.message : "Error loading post data";
      this.setStatus(message, false, true);
    } finally {
      if (this.activeAbortController === controller) {
        this.activeAbortController = null;
        this.setLoadingButtonState(false);
      }
    }
  }

  private processData(result: GraphLoadResult): void {
    const { timeline, network, stats } = buildGraphData(result);
    this.timeline = timeline;
    this.network = network;

    this.playbackControls.classList.remove("hidden");
    this.legendBar.classList.remove("hidden");
    this.initialStatus.classList.add("hidden");

    const rootPost = network.nodes.get(result.rootUri)?.data;
    if (rootPost?.author.handle) {
      document.title = `LinkAge - @${rootPost.author.handle}`;
    }

    this.lastAppliedStep = -1;
    this.visibleNodeIds.clear();
    this.liveCounts = { replies: 0, quotes: 0, likes: 0, reposts: 0 };

    const totalSteps = Math.max(0, this.timeline.events.length - 1);
    if (this.prefersReducedMotion || totalSteps === 0) {
      this.currentStep = totalSteps;
      this.visualize();
      this.updateUI();
      this.stopPlayback();
      this.visualizer?.stopAutoTour();
    } else {
      this.currentStep = 0;
      this.visualize();
      this.updateUI();
      this.visualizer?.startAutoTour();
      this.startPlayback();
    }

    // Ensure slider max/disabled reflect exact event count even if stats are zero
    this.timeSlider.disabled = stats.totalPosts <= 1 && totalSteps === 0;
  }

  private getPlaybackDurationMs(): number {
    const baseMs = Math.min(30000, Math.max(6000, this.timeline.events.length * 120));
    const speed = SPEED_OPTIONS[this.speedIndex] ?? 1;
    return baseMs / speed;
  }

  private cycleSpeed(): void {
    const prevDuration = this.getPlaybackDurationMs();
    const now = Date.now();
    const prevProgress = prevDuration > 0 ? Math.min(1, (now - this.playbackStartTime) / prevDuration) : 0;

    this.speedIndex = (this.speedIndex + 1) % SPEED_OPTIONS.length;
    this.updateSpeedBtn();

    if (this.isPlaying) {
      const nextDuration = this.getPlaybackDurationMs();
      this.playbackStartTime = now - prevProgress * nextDuration;
    }
  }

  private updateSpeedBtn(): void {
    const speed = SPEED_OPTIONS[this.speedIndex] ?? 1;
    this.speedBtn.textContent = `${speed}×`;
  }

  private setStatus(msg: string, isLoading = false, isError = false): void {
    this.statusMessage.textContent = msg;
    this.statusMessage.classList.toggle("status-error", isError);
    this.playbackBar.classList.remove("hidden");
    if (isLoading) {
      this.loadingSpinner.classList.remove("hidden");
    } else {
      this.loadingSpinner.classList.add("hidden");
    }
  }

  private updatePlayPauseBtn(): void {
    this.playPauseBtn.textContent = this.isPlaying ? " Pause" : " Play";
    const emojiSpan = document.createElement("span");
    emojiSpan.setAttribute("aria-hidden", "true");
    emojiSpan.textContent = this.isPlaying ? "⏸️" : "▶️";
    this.playPauseBtn.prepend(emojiSpan);
  }

  private toggleTour(): void {
    if (!this.visualizer) return;
    if (this.visualizer.autoTour) {
      this.visualizer.stopAutoTour();
    } else {
      this.visualizer.startAutoTour();
    }
  }

  private updateTourBtn(enabled: boolean): void {
    this.tourBtn.setAttribute("aria-pressed", String(enabled));
    this.tourBtn.classList.toggle("active-toggle", enabled);
    this.tourBtn.textContent = " Auto Tour";
    const emojiSpan = document.createElement("span");
    emojiSpan.setAttribute("aria-hidden", "true");
    emojiSpan.textContent = "🔄";
    this.tourBtn.prepend(emojiSpan);
  }

  private startPlayback(): void {
    const totalSteps = this.timeline.events.length - 1;
    if (totalSteps <= 0) {
      this.stopPlayback();
      return;
    }
    if (this.currentStep >= totalSteps) {
      this.currentStep = 0;
      this.visualize();
      this.updateUI();
    }
    this.isPlaying = true;
    const duration = this.getPlaybackDurationMs();
    const currentProgress = this.currentStep / totalSteps;
    this.playbackStartTime = Date.now() - currentProgress * duration;
    this.updatePlayPauseBtn();
    this.schedulePlayFrame();
  }

  private schedulePlayFrame(): void {
    if (this.playbackRafId !== null) {
      cancelAnimationFrame(this.playbackRafId);
    }
    this.playbackRafId = requestAnimationFrame(() => this.playFrame());
  }

  togglePlayback(): void {
    if (this.isPlaying) {
      this.stopPlayback();
    } else {
      this.startPlayback();
    }
  }

  private playFrame(): void {
    this.playbackRafId = null;
    if (!this.isPlaying) return;

    const totalSteps = this.timeline.events.length - 1;
    if (totalSteps <= 0) {
      this.stopPlayback();
      return;
    }

    const duration = this.getPlaybackDurationMs();
    const elapsed = Date.now() - this.playbackStartTime;
    const targetStep = Math.floor((elapsed / duration) * totalSteps);

    if (targetStep > this.currentStep) {
      const startStep = this.currentStep;
      const endStep = Math.min(targetStep, totalSteps);
      for (let step = startStep + 1; step <= endStep; step++) {
        this.currentStep = step;
        const event = this.timeline.events.at(step);
        if (event && (event.type === "like" || event.type === "repost") && event.parentId) {
          this.visualizer?.spawnInteractionParticle(event.parentId, event.type, this.prefersReducedMotion);
        }
      }
      this.visualize();
      this.updateUI();
    }

    if (this.currentStep >= totalSteps) {
      this.stopPlayback();
      return;
    }

    this.schedulePlayFrame();
  }

  private stepBy(deltaSteps: number): void {
    const totalSteps = Math.max(0, this.timeline.events.length - 1);
    if (totalSteps === 0) return;
    this.stopPlayback();
    this.currentStep = Math.min(totalSteps, Math.max(0, this.currentStep + deltaSteps));
    this.visualize();
    this.updateUI();
  }

  seek(percent: number): void {
    const totalSteps = Math.max(0, this.timeline.events.length - 1);
    const clampedPercent = Number.isNaN(percent) ? 0 : Math.min(1000, Math.max(0, percent));
    this.currentStep = Math.floor((clampedPercent / 1000) * totalSteps);
    if (this.isPlaying) {
      const duration = this.getPlaybackDurationMs();
      const progress = totalSteps > 0 ? this.currentStep / totalSteps : 0;
      this.playbackStartTime = Date.now() - progress * duration;
    }
    this.visualize();
    this.updateUI();
  }

  private applyEventAt(index: number): void {
    const event = this.timeline.events.at(index);
    if (!event) return;

    if (event.type === "like" || event.type === "repost") {
      if (event.parentId) {
        const node = this.network.nodes.get(event.parentId);
        if (node) {
          if (event.type === "like") {
            node.metrics.likes++;
          } else {
            node.metrics.reposts++;
          }
        }
      }
      if (event.type === "like") this.liveCounts.likes++;
      else this.liveCounts.reposts++;
      return;
    }

    this.visibleNodeIds.add(event.id);
    if (event.type === "reply") this.liveCounts.replies++;
    else if (event.type === "quote") this.liveCounts.quotes++;
  }

  private visualize(): void {
    const events = this.timeline.events;
    if (events.length === 0) return;

    if (this.currentStep < this.lastAppliedStep || this.lastAppliedStep < 0) {
      for (const n of this.network.nodes.values()) {
        n.metrics.likes = 0;
        n.metrics.reposts = 0;
      }
      this.visibleNodeIds.clear();
      this.liveCounts = { replies: 0, quotes: 0, likes: 0, reposts: 0 };
      for (let i = 0; i <= this.currentStep; i++) {
        this.applyEventAt(i);
      }
    } else if (this.currentStep > this.lastAppliedStep) {
      for (let i = this.lastAppliedStep + 1; i <= this.currentStep; i++) {
        this.applyEventAt(i);
      }
    }

    this.lastAppliedStep = this.currentStep;
    this.visualizer?.update(this.network, new Set(this.visibleNodeIds));
  }

  private updateUI(): void {
    const total = this.timeline.events.length;
    if (total <= 1) {
      this.timeSlider.value = "1000";
      this.timeSlider.disabled = true;
    } else {
      this.timeSlider.disabled = false;
      this.timeSlider.value = String((this.currentStep / (total - 1)) * 1000);
    }

    const event = this.timeline.events.at(this.currentStep);
    if (event) {
      this.timeText.textContent = formatTimestamp(event.time);
    }

    this.statReplies.textContent = String(this.liveCounts.replies);
    this.statQuotes.textContent = String(this.liveCounts.quotes);
    this.statLikes.textContent = String(this.liveCounts.likes);
    this.statReposts.textContent = String(this.liveCounts.reposts);
  }

  private inspectNode(nodeId: string | null): void {
    this.visualizer?.setInspectedNode(nodeId);
    if (!nodeId) {
      this.inspector.classList.add("hidden");
      return;
    }

    const node: NetworkNode | undefined = this.network.nodes.get(nodeId);
    if (!node) {
      this.inspector.classList.add("hidden");
      return;
    }

    const post = node.data;
    let badgeText = "Reply";
    if (node.type === "root") {
      badgeText = node.isSelected ? "Root post" : "Root post (explored backwards)";
    } else if (node.isSelected) {
      badgeText = "Starting post";
    } else if (node.type === "quote") {
      badgeText = "Quote";
    }

    this.inspectorBadge.textContent = badgeText;
    this.inspectorBadge.dataset.nodeType = node.isSelected && node.type !== "root" ? "selected" : node.type;
    this.inspectorAuthor.textContent = post.author.displayName;
    this.inspectorHandle.textContent = `@${post.author.handle}`;
    this.inspectorTime.textContent = formatTimestamp(node.time);
    this.inspectorText.textContent = post.text || "(No text content)";
    this.inspectorMetrics.textContent = `❤️ ${post.likeCount} · ♻️ ${post.repostCount} · 💬 ${post.replyCount}`;

    if (isSafeHttpUrl(post.webUrl)) {
      this.inspectorLink.href = post.webUrl;
      this.inspectorLink.textContent = post.platform === "bluesky" ? "Open on Bluesky ↗" : "Open on Mastodon ↗";
      this.inspectorLink.classList.remove("hidden");
    } else {
      this.inspectorLink.classList.add("hidden");
    }

    this.inspector.classList.remove("hidden");
  }
}

/**
 * Initializes the LinkAge application controller on the page.
 */
export function initLinkAge(): AppController {
  return new AppController();
}
