import { loadBlueskyGraph } from "./_bsky";
import { isAbortError } from "./_concurrency";
import { loadMastodonGraph } from "./_mastodon";
import { buildGraphData, EventTimeline, InteractionNetwork } from "./_timeline";
import type { GraphLoadResult, NetworkNode } from "./_types";
import { getUrlHostname, isSafeHttpUrl, parsePostUrl } from "./_url";
import type { Visualizer } from "./_visualizer";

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

function getRequiredChild<T extends HTMLElement>(parent: HTMLElement, selector: string): T {
  const el = parent.querySelector<T>(selector);
  if (!el) {
    throw new Error(`Missing required child element "${selector}" inside #${parent.id}`);
  }
  return el;
}

interface DomRefs {
  canvasContainer: HTMLElement;
  urlForm: HTMLFormElement;
  urlInput: HTMLInputElement;
  loadBtn: HTMLButtonElement;
  loadBtnIcon: HTMLElement;
  loadBtnLabel: HTMLElement;
  exampleButtons: HTMLButtonElement[];
  playbackControls: HTMLElement;
  legendBar: HTMLElement;
  playPauseBtn: HTMLButtonElement;
  playPauseIcon: HTMLElement;
  playPauseLabel: HTMLElement;
  tourBtn: HTMLButtonElement;
  resetViewBtn: HTMLButtonElement;
  speedBtn: HTMLButtonElement;
  timeSlider: HTMLInputElement;
  timeText: HTMLElement;
  statusMessage: HTMLElement;
  loadingSpinner: HTMLElement;
  initialStatus: HTMLElement;
  inspector: HTMLElement;
  inspectorBadge: HTMLElement;
  inspectorAuthor: HTMLElement;
  inspectorHandle: HTMLElement;
  inspectorTime: HTMLElement;
  inspectorText: HTMLElement;
  inspectorMetrics: HTMLElement;
  inspectorLink: HTMLAnchorElement;
  inspectorCloseBtn: HTMLButtonElement;
  statReplies: HTMLElement;
  statQuotes: HTMLElement;
  statLikes: HTMLElement;
  statReposts: HTMLElement;
}

function getDomRefs(): DomRefs {
  const loadBtn = getRequiredElement<HTMLButtonElement>("load-btn");
  const playPauseBtn = getRequiredElement<HTMLButtonElement>("play-pause-btn");

  return {
    canvasContainer: getRequiredElement<HTMLElement>("canvas-container"),
    urlForm: getRequiredElement<HTMLFormElement>("url-form"),
    urlInput: getRequiredElement<HTMLInputElement>("post-url"),
    loadBtn,
    loadBtnIcon: getRequiredChild<HTMLElement>(loadBtn, ".icon"),
    loadBtnLabel: getRequiredChild<HTMLElement>(loadBtn, ".label"),
    exampleButtons: Array.from(document.querySelectorAll<HTMLButtonElement>("[data-example-url]")),
    playbackControls: getRequiredElement<HTMLElement>("playback-controls"),
    legendBar: getRequiredElement<HTMLElement>("legend-bar"),
    playPauseBtn,
    playPauseIcon: getRequiredChild<HTMLElement>(playPauseBtn, ".icon"),
    playPauseLabel: getRequiredChild<HTMLElement>(playPauseBtn, ".label"),
    tourBtn: getRequiredElement<HTMLButtonElement>("tour-btn"),
    resetViewBtn: getRequiredElement<HTMLButtonElement>("reset-view-btn"),
    speedBtn: getRequiredElement<HTMLButtonElement>("speed-btn"),
    timeSlider: getRequiredElement<HTMLInputElement>("time-slider"),
    timeText: getRequiredElement<HTMLElement>("time-text"),
    statusMessage: getRequiredElement<HTMLElement>("status-message"),
    loadingSpinner: getRequiredElement<HTMLElement>("loading-spinner"),
    initialStatus: getRequiredElement<HTMLElement>("initial-status"),
    inspector: getRequiredElement<HTMLElement>("post-inspector"),
    inspectorBadge: getRequiredElement<HTMLElement>("inspector-badge"),
    inspectorAuthor: getRequiredElement<HTMLElement>("inspector-author"),
    inspectorHandle: getRequiredElement<HTMLElement>("inspector-handle"),
    inspectorTime: getRequiredElement<HTMLElement>("inspector-time"),
    inspectorText: getRequiredElement<HTMLElement>("inspector-text"),
    inspectorMetrics: getRequiredElement<HTMLElement>("inspector-metrics"),
    inspectorLink: getRequiredElement<HTMLAnchorElement>("inspector-link"),
    inspectorCloseBtn: getRequiredElement<HTMLButtonElement>("inspector-close-btn"),
    statReplies: getRequiredElement<HTMLElement>("stat-replies"),
    statQuotes: getRequiredElement<HTMLElement>("stat-quotes"),
    statLikes: getRequiredElement<HTMLElement>("stat-likes"),
    statReposts: getRequiredElement<HTMLElement>("stat-reposts"),
  };
}

function isInteractiveTarget(target: EventTarget | null): boolean {
  const el = (target instanceof Element ? target : document.activeElement) as HTMLElement | null;
  if (!el) return false;
  const tag = el.tagName;
  return (
    tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || tag === "BUTTON" || tag === "A" || el.isContentEditable
  );
}

/**
 * Coordinates URL input, bidirectional Bluesky/Mastodon loading,
 * lazy 3D visualizer initialization, timeline playback, and post inspection.
 */
class AppController {
  private readonly dom: DomRefs;
  private readonly reducedMotionQuery: MediaQueryList;
  private prefersReducedMotion: boolean;

  private visualizer: Visualizer | null = null;
  private visualizerPromise: Promise<Visualizer | null> | null = null;
  private webglUnavailableMessage: string | null = null;

  private timeline = new EventTimeline();
  private network = new InteractionNetwork();
  private activeAbortController: AbortController | null = null;

  private isPlaying = false;
  private playbackRafId: number | null = null;
  private currentStep = 0;
  private lastAppliedStep = -1;
  private readonly visibleNodeIds = new Set<string>();
  private liveCounts = { replies: 0, quotes: 0, likes: 0, reposts: 0 };
  private playbackStartTime = 0;
  private speedIndex = 0;
  private previouslyFocusedElement: HTMLElement | null = null;
  private disposed = false;

  private readonly boundKeydownHandler: (e: KeyboardEvent) => void;
  private readonly boundPagehideHandler: () => void;
  private readonly boundReducedMotionChange: (e: MediaQueryListEvent) => void;

  constructor() {
    this.dom = getDomRefs();
    this.reducedMotionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    this.prefersReducedMotion = this.reducedMotionQuery.matches;

    this.boundKeydownHandler = (e) => this.handleKeydown(e);
    this.boundPagehideHandler = () => this.dispose();
    this.boundReducedMotionChange = (e) => {
      this.prefersReducedMotion = e.matches;
      if (this.prefersReducedMotion) {
        this.visualizer?.stopAutoTour();
      }
    };

    this.setupEventListeners();
    this.updateTourBtn(false);
    this.updateSpeedBtn();
    this.checkUrlParams();
  }

  private setupEventListeners(): void {
    this.dom.urlForm.addEventListener("submit", (e) => {
      e.preventDefault();
      if (this.activeAbortController) {
        this.cancelActiveLoad();
      } else {
        void this.loadFromInput();
      }
    });

    // When loading, #load-btn switches to type="button" so Cancel bypasses HTML5 URL validation
    this.dom.loadBtn.addEventListener("click", () => {
      if (this.activeAbortController) {
        this.cancelActiveLoad();
      }
    });

    for (const btn of this.dom.exampleButtons) {
      btn.addEventListener("click", () => {
        const exampleUrl = btn.dataset.exampleUrl;
        if (!exampleUrl) return;
        this.dom.urlInput.value = exampleUrl;
        void this.loadFromInput();
      });
    }

    this.dom.playPauseBtn.addEventListener("click", () => this.togglePlayback());
    this.dom.tourBtn.addEventListener("click", () => this.toggleTour());
    this.dom.resetViewBtn.addEventListener("click", () => this.visualizer?.resetView());
    this.dom.speedBtn.addEventListener("click", () => this.cycleSpeed());
    this.dom.timeSlider.addEventListener("input", () => this.seek(this.dom.timeSlider.valueAsNumber));
    this.dom.inspectorCloseBtn.addEventListener("click", () => this.inspectNode(null));

    window.addEventListener("keydown", this.boundKeydownHandler);
    window.addEventListener("pagehide", this.boundPagehideHandler);
    this.reducedMotionQuery.addEventListener("change", this.boundReducedMotionChange);
  }

  private async ensureVisualizer(): Promise<Visualizer | null> {
    if (this.disposed) return null;
    if (this.visualizer) return this.visualizer;
    if (this.webglUnavailableMessage !== null) return null;
    if (this.visualizerPromise) return this.visualizerPromise;

    this.visualizerPromise = (async () => {
      try {
        const probe = document.createElement("canvas");
        const gl = probe.getContext("webgl2") ?? probe.getContext("webgl");
        if (!gl) {
          this.handleWebGLUnavailable("WebGL is unavailable in this browser or device.");
          return null;
        }
        const { Visualizer: VisualizerCtor, WebGLUnavailableError } = await import("./_visualizer");
        if (this.disposed) return null;
        try {
          const instance = new VisualizerCtor(this.dom.canvasContainer);
          instance.onTourChange = (enabled) => this.updateTourBtn(enabled);
          instance.onNodeSelect = (nodeId) => this.inspectNode(nodeId);
          instance.onContextStatusChange = (lost) => {
            if (lost) {
              this.setStatus("WebGL graphics context lost — waiting for browser recovery…", false, true);
            } else {
              this.setStatus("WebGL graphics context restored.", false, false);
            }
          };
          this.visualizer = instance;
          return instance;
        } catch (err) {
          if (err instanceof WebGLUnavailableError) {
            this.handleWebGLUnavailable(err.message);
            return null;
          }
          throw err;
        }
      } finally {
        this.visualizerPromise = null;
      }
    })();

    return this.visualizerPromise;
  }

  private handleWebGLUnavailable(message: string): void {
    this.webglUnavailableMessage = message;
    this.dom.initialStatus.classList.add("hidden");
    this.setStatus(message, false, true);
    this.dom.loadBtn.disabled = true;
    for (const btn of this.dom.exampleButtons) {
      btn.disabled = true;
    }
  }

  private handleKeydown(e: KeyboardEvent): void {
    const activeTag = document.activeElement?.tagName;

    if (e.key === "Escape" && !this.dom.inspector.classList.contains("hidden")) {
      if (activeTag !== "INPUT" && activeTag !== "TEXTAREA") {
        e.preventDefault();
        this.inspectNode(null);
      }
      return;
    }

    if (isInteractiveTarget(e.target) || this.timeline.events.length === 0) {
      return;
    }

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
      this.dom.urlInput.value = url;
      this.dom.initialStatus.classList.add("hidden");
      void this.load(url);
    }
  }

  private async loadFromInput(): Promise<void> {
    const rawUrl = this.dom.urlInput.value.trim();
    if (!rawUrl) return;
    this.dom.urlInput.value = rawUrl;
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
    this.dom.loadBtn.type = isLoading ? "button" : "submit";
    this.dom.loadBtnIcon.textContent = isLoading ? "✕" : "🌐";
    this.dom.loadBtnLabel.textContent = isLoading ? "Cancel" : "Visualize";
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
    if (this.disposed || this.webglUnavailableMessage !== null) return;

    this.dom.initialStatus.classList.add("hidden");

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
    this.dom.playbackControls.classList.add("hidden");
    this.dom.legendBar.classList.add("hidden");
    this.visualizer?.clear();
    this.timeline = new EventTimeline();
    this.network = new InteractionNetwork();
    this.currentStep = 0;
    this.lastAppliedStep = -1;
    this.visibleNodeIds.clear();
    this.liveCounts = { replies: 0, quotes: 0, likes: 0, reposts: 0 };
    document.title = "LinkAge";

    this.setLoadingButtonState(true);

    try {
      this.setStatus("Initializing 3D renderer…", true);
      const visualizer = await this.ensureVisualizer();
      if (signal.aborted || !visualizer) return;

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
    const { timeline, network } = buildGraphData(result);
    this.timeline = timeline;
    this.network = network;

    this.dom.playbackControls.classList.remove("hidden");
    this.dom.legendBar.classList.remove("hidden");
    this.dom.initialStatus.classList.add("hidden");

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
  }

  private getPlaybackDurationMs(): number {
    const baseMs = Math.min(30000, Math.max(6000, this.timeline.events.length * 120));
    const speed = SPEED_OPTIONS[this.speedIndex] ?? 1;
    return baseMs / speed;
  }

  private cycleSpeed(): void {
    const prevDuration = this.getPlaybackDurationMs();
    const now = performance.now();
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
    this.dom.speedBtn.textContent = `${speed}×`;
    this.dom.speedBtn.setAttribute("aria-label", `Playback speed: ${speed}×`);
  }

  private setStatus(msg: string, isLoading = false, isError = false): void {
    this.dom.statusMessage.textContent = msg;
    this.dom.statusMessage.classList.toggle("status-error", isError);
    this.dom.loadingSpinner.classList.toggle("hidden", !isLoading);
  }

  private updatePlayPauseBtn(): void {
    this.dom.playPauseIcon.textContent = this.isPlaying ? "⏸️" : "▶️";
    this.dom.playPauseLabel.textContent = this.isPlaying ? "Pause" : "Play";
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
    this.dom.tourBtn.setAttribute("aria-pressed", String(enabled));
    this.dom.tourBtn.classList.toggle("active-toggle", enabled);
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
    this.playbackStartTime = performance.now() - currentProgress * duration;
    this.updatePlayPauseBtn();
    this.schedulePlayFrame();
  }

  private schedulePlayFrame(): void {
    if (this.playbackRafId !== null) {
      cancelAnimationFrame(this.playbackRafId);
    }
    this.playbackRafId = requestAnimationFrame((now) => this.playFrame(now));
  }

  togglePlayback(): void {
    if (this.isPlaying) {
      this.stopPlayback();
    } else {
      this.startPlayback();
    }
  }

  private playFrame(now: number): void {
    this.playbackRafId = null;
    if (!this.isPlaying) return;

    const totalSteps = this.timeline.events.length - 1;
    if (totalSteps <= 0) {
      this.stopPlayback();
      return;
    }

    const duration = this.getPlaybackDurationMs();
    const elapsed = now - this.playbackStartTime;
    const targetStep = Math.floor((elapsed / duration) * totalSteps);

    if (targetStep > this.currentStep) {
      const startStep = this.currentStep;
      const endStep = Math.min(targetStep, totalSteps);
      this.currentStep = endStep;
      // Reveal newly visible nodes before spawning interaction particles so early particles are never dropped
      this.visualize();
      for (let step = startStep + 1; step <= endStep; step++) {
        const event = this.timeline.events.at(step);
        if (event && (event.type === "like" || event.type === "repost") && event.parentId) {
          this.visualizer?.spawnInteractionParticle(event.parentId, event.type, this.prefersReducedMotion);
        }
      }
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

  seek(step: number): void {
    const totalSteps = Math.max(0, this.timeline.events.length - 1);
    const clampedStep = Number.isNaN(step) ? 0 : Math.min(totalSteps, Math.max(0, Math.round(step)));
    this.currentStep = clampedStep;
    if (this.isPlaying) {
      const duration = this.getPlaybackDurationMs();
      const progress = totalSteps > 0 ? this.currentStep / totalSteps : 0;
      this.playbackStartTime = performance.now() - progress * duration;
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
    this.visualizer?.update(this.network, this.visibleNodeIds);
  }

  private updateUI(): void {
    const total = this.timeline.events.length;
    const maxStep = Math.max(0, total - 1);
    this.dom.timeSlider.max = String(maxStep);
    if (total <= 1) {
      this.dom.timeSlider.value = "0";
      this.dom.timeSlider.disabled = true;
    } else {
      this.dom.timeSlider.disabled = false;
      this.dom.timeSlider.value = String(this.currentStep);
    }

    const event = this.timeline.events.at(this.currentStep);
    if (event) {
      const formatted = formatTimestamp(event.time);
      this.dom.timeText.textContent = formatted;
      this.dom.timeSlider.setAttribute("aria-valuetext", `${formatted} (event ${this.currentStep + 1} of ${total})`);
    } else {
      this.dom.timeSlider.removeAttribute("aria-valuetext");
    }

    this.dom.statReplies.textContent = String(this.liveCounts.replies);
    this.dom.statQuotes.textContent = String(this.liveCounts.quotes);
    this.dom.statLikes.textContent = String(this.liveCounts.likes);
    this.dom.statReposts.textContent = String(this.liveCounts.reposts);
  }

  private restoreFocusAfterInspectorClose(): void {
    const activeEl = document.activeElement;
    const focusWasInside = activeEl instanceof Node && this.dom.inspector.contains(activeEl);
    const previous = this.previouslyFocusedElement;
    this.previouslyFocusedElement = null;

    if (!focusWasInside) return;
    if (previous?.isConnected) {
      previous.focus({ preventScroll: true });
    } else {
      this.visualizer?.focusCanvas();
    }
  }

  private inspectNode(nodeId: string | null): void {
    this.visualizer?.setInspectedNode(nodeId);
    const wasHidden = this.dom.inspector.classList.contains("hidden");

    if (!nodeId) {
      if (!wasHidden) {
        this.dom.inspector.classList.add("hidden");
        this.restoreFocusAfterInspectorClose();
      }
      return;
    }

    const node: NetworkNode | undefined = this.network.nodes.get(nodeId);
    if (!node) {
      if (!wasHidden) {
        this.dom.inspector.classList.add("hidden");
        this.restoreFocusAfterInspectorClose();
      }
      return;
    }

    if (wasHidden && document.activeElement instanceof HTMLElement) {
      this.previouslyFocusedElement = document.activeElement;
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

    this.dom.inspectorBadge.textContent = badgeText;
    this.dom.inspectorBadge.dataset.nodeType = node.isSelected && node.type !== "root" ? "selected" : node.type;
    this.dom.inspectorAuthor.textContent = post.author.displayName;
    this.dom.inspectorHandle.textContent = `@${post.author.handle}`;
    this.dom.inspectorTime.textContent = formatTimestamp(node.time);
    this.dom.inspectorText.textContent = post.text || "(No text content)";
    this.dom.inspectorMetrics.textContent = `❤️ ${post.likeCount} · ♻️ ${post.repostCount} · 💬 ${post.replyCount}`;

    const hostname = getUrlHostname(post.webUrl);
    if (isSafeHttpUrl(post.webUrl) && hostname) {
      this.dom.inspectorLink.href = post.webUrl;
      this.dom.inspectorLink.textContent = `Open on ${hostname} ↗`;
      this.dom.inspectorLink.classList.remove("hidden");
    } else {
      this.dom.inspectorLink.classList.add("hidden");
    }

    this.dom.inspector.classList.remove("hidden");
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.activeAbortController?.abort();
    this.activeAbortController = null;
    this.stopPlayback();
    window.removeEventListener("keydown", this.boundKeydownHandler);
    window.removeEventListener("pagehide", this.boundPagehideHandler);
    this.reducedMotionQuery.removeEventListener("change", this.boundReducedMotionChange);
    this.visualizer?.dispose();
    this.visualizer = null;
  }
}

/**
 * Initializes the LinkAge application controller on the page.
 */
export function initLinkAge(): AppController {
  return new AppController();
}
