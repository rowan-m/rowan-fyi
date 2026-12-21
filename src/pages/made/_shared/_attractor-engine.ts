export type ScalarAttractorMode = "dejong" | "animated" | "scratch";
export type VectorAttractorMode = "strangely" | "strangely-slow";
export type AttractorMode = ScalarAttractorMode | VectorAttractorMode;

export interface ScalarAttractorParams {
  a: number;
  b: number;
  c: number;
  d: number;
  hueOffset: number;
  xOff: number;
  yOff: number;
  zoom: number;
}

export function formatDownloadTimestamp(date: Date = new Date()): string {
  return date.toISOString().replaceAll(/\D/g, "").slice(0, 14);
}

export function parseFiniteNumber(raw: string | null, fallback: number): number {
  if (raw === null || raw.trim() === "") {
    return fallback;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export function parseScalarUrlParams(search: string, defaults: ScalarAttractorParams): ScalarAttractorParams {
  const params = new URLSearchParams(search);
  return {
    a: parseFiniteNumber(params.get("a"), defaults.a),
    b: parseFiniteNumber(params.get("b"), defaults.b),
    c: parseFiniteNumber(params.get("c"), defaults.c),
    d: parseFiniteNumber(params.get("d"), defaults.d),
    hueOffset: parseFiniteNumber(params.get("ho"), defaults.hueOffset),
    xOff: parseFiniteNumber(params.get("x"), defaults.xOff),
    yOff: parseFiniteNumber(params.get("y"), defaults.yOff),
    zoom: parseFiniteNumber(params.get("z"), defaults.zoom),
  };
}

export function computeSafeScale(
  width: number,
  height: number,
  maxRadius: number,
  zoom: number,
  multiplier: number,
): number {
  const safeSpan = Math.max(0.25, (maxRadius - zoom) * multiplier);
  return Math.min(width, height) / safeSpan;
}

export function stepDeJong(
  x0: number,
  y0: number,
  a: number,
  b: number,
  c: number,
  d: number,
): { x: number; y: number; dist: number } {
  const x = Math.sin(a * y0) - c * Math.cos(b * x0);
  const y = Math.sin(c * x0) + d * Math.cos(d * y0);
  return { x, y, dist: Math.hypot(x0 - x, y0 - y) };
}

export function stepSymmetric(
  x0: number,
  y0: number,
  a: number,
  b: number,
  c: number,
  d: number,
): { x: number; y: number; dist: number } {
  const x = Math.sin(a * y0) + c * Math.cos(a * x0) + d * Math.cos(x0);
  const y = Math.sin(b * x0) + d * Math.cos(b * y0) + c * Math.cos(y0);
  return { x, y, dist: Math.hypot(x0 - x, y0 - y) };
}

function downloadCanvasPng(canvas: HTMLCanvasElement, prefix: string): void {
  canvas.toBlob((blob) => {
    if (!blob) return;
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${prefix}-${formatDownloadTimestamp()}.png`;
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, "image/png");
}

interface ScalarControls {
  a: HTMLInputElement | null;
  b: HTMLInputElement | null;
  c: HTMLInputElement | null;
  d: HTMLInputElement | null;
  xOff: HTMLInputElement | null;
  yOff: HTMLInputElement | null;
  zoom: HTMLInputElement | null;
}

function getScalarDefaults(mode: ScalarAttractorMode): ScalarAttractorParams {
  if (mode === "dejong") {
    return { a: -0.88, b: 1.13, c: -1.56, d: 1.3, hueOffset: 0, xOff: 0, yOff: 0, zoom: 0 };
  }
  return { a: 1.15, b: 1.77, c: -1.6, d: -0.31, hueOffset: 0, xOff: 0, yOff: 0, zoom: 0 };
}

function stepScalarMode(
  mode: ScalarAttractorMode,
  x0: number,
  y0: number,
  state: ScalarAttractorParams,
  anim: { a: number; b: number; c: number; d: number },
): { x: number; y: number; dist: number } {
  if (mode === "dejong") {
    return stepDeJong(x0, y0, state.a, state.b, state.c, state.d);
  }
  if (mode === "animated") {
    return stepSymmetric(x0, y0, anim.a, anim.b, anim.c, anim.d);
  }
  return stepSymmetric(x0, y0, state.a, state.b, state.c, state.d);
}

function createRafController(
  onFrame: () => void,
  isPlaying: () => boolean,
): { schedule: () => void; tick: () => void } {
  let rafId = 0;

  const tick = (): void => {
    rafId = 0;
    if (!isPlaying() || document.hidden) {
      return;
    }
    onFrame();
    rafId = window.requestAnimationFrame(tick);
  };

  const schedule = (): void => {
    window.cancelAnimationFrame(rafId);
    rafId = 0;
    if (isPlaying() && !document.hidden) {
      rafId = window.requestAnimationFrame(tick);
    }
  };

  return { schedule, tick };
}

function initScalarAttractor(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  mode: ScalarAttractorMode,
): void {
  const state: ScalarAttractorParams = parseScalarUrlParams(window.location.search, getScalarDefaults(mode));
  const controls: ScalarControls = {
    a: document.querySelector<HTMLInputElement>('input[name="a"]'),
    b: document.querySelector<HTMLInputElement>('input[name="b"]'),
    c: document.querySelector<HTMLInputElement>('input[name="c"]'),
    d: document.querySelector<HTMLInputElement>('input[name="d"]'),
    xOff: document.querySelector<HTMLInputElement>('input[name="xOff"]'),
    yOff: document.querySelector<HTMLInputElement>('input[name="yOff"]'),
    zoom: document.querySelector<HTMLInputElement>('input[name="zoom"]'),
  };
  const iterationDisp = document.querySelector<HTMLElement>(".iterations");
  const toggleBtn = document.querySelector<HTMLButtonElement>(".toggle-pp");
  const shuffleBtn = document.querySelector<HTMLButtonElement>(".shuffle");
  const saveBtn = document.querySelector<HTMLButtonElement>(".saveimage");

  let w = 0;
  let h = 0;
  let scale = 1;
  let maxRadius = 1;
  let maxDist = 1;
  let p0 = { x: 0, y: 0 };
  let p1 = { x: 0, y: 0 };
  let iterations = 0;
  let distFactor = 0;
  const anim = { a: 0, b: 0, c: 0, d: 0, delta: 0 };

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let playing = !reducedMotion;

  const updateBounds = (): void => {
    maxRadius =
      mode === "dejong"
        ? Math.max(1 + Math.abs(state.c), 1 + Math.abs(state.d))
        : 1 + Math.abs(state.c) + Math.abs(state.d);
    maxDist = Math.max(0.001, Math.hypot(maxRadius * 2, maxRadius * 2));
  };

  const syncInputs = (): void => {
    if (controls.a) controls.a.value = String(state.a);
    if (controls.b) controls.b.value = String(state.b);
    if (controls.c) controls.c.value = String(state.c);
    if (controls.d) controls.d.value = String(state.d);
    if (controls.xOff) controls.xOff.value = String(state.xOff);
    if (controls.yOff) controls.yOff.value = String(state.yOff);
    if (controls.zoom) controls.zoom.value = String(state.zoom);
  };

  const syncHistory = (): void => {
    const query = `?a=${state.a}&b=${state.b}&c=${state.c}&d=${state.d}&ho=${state.hueOffset}&x=${state.xOff}&y=${state.yOff}&z=${state.zoom}`;
    window.history.replaceState(null, "", query);
  };

  const updateToggleUi = (): void => {
    if (!toggleBtn) return;
    toggleBtn.textContent = playing ? "⏸️" : "▶️";
    toggleBtn.setAttribute("aria-label", playing ? "Pause rendering" : "Play rendering");
  };

  const resetCanvas = (): void => {
    const rect = canvas.getBoundingClientRect();
    w = Math.max(1, rect.width);
    h = Math.max(1, rect.height);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);

    scale = computeSafeScale(w, h, maxRadius, state.zoom, mode === "animated" ? 3 : 2.1);
    p0 = { x: 0, y: 0 };
    p1 = { x: 0, y: 0 };
    iterations = 0;
    distFactor = 0;
    anim.delta = 0;
    anim.a = Math.sin(state.a) * 2.5;
    anim.b = Math.sin(state.b) * 2.5;
    anim.c = Math.sin(state.c) * 2.5;
    anim.d = Math.sin(state.d) * 2.5;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.globalAlpha = 1;
    ctx.shadowBlur = 0;
    ctx.fillStyle = mode === "animated" ? "hsl(0deg, 0%, 20%)" : "#222";
    ctx.fillRect(0, 0, w, h);

    if (mode === "scratch") {
      ctx.shadowColor = "hsl(0, 80%, 60%)";
      ctx.shadowBlur = 5;
    }

    ctx.translate(Math.floor(w / 2 + state.xOff), Math.floor(h / 2 + state.yOff));
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = 0.3;
  };

  const drawPoint = (): void => {
    const step = stepScalarMode(mode, p0.x, p0.y, state, anim);

    p0 = { x: p1.x, y: p1.y };
    p1 = { x: step.x, y: step.y };
    iterations += 1;

    const nextFactor = step.dist / maxDist;
    distFactor += (nextFactor - distFactor) * 0.8;
    const hueShift = mode === "animated" ? anim.delta * 100 : 0;
    const hue = (distFactor * 720 + state.hueOffset + hueShift) % 360;
    const color = `hsl(${hue}deg, 100%, 30%)`;
    ctx.fillStyle = color;

    if (mode === "animated") {
      ctx.beginPath();
      ctx.arc(p1.x * scale, p1.y * scale, 1, 0, Math.PI * 2);
      ctx.fill();
    } else if (mode === "scratch") {
      ctx.shadowColor = color;
      ctx.fillRect(p1.x * scale, p1.y * scale, 0.25, 0.25);
    } else {
      ctx.fillRect(p1.x * scale, p1.y * scale, 0.6, 0.6);
    }
  };

  const advanceAnimated = (): void => {
    anim.delta += 0.001;
    anim.a = Math.sin(state.a + anim.delta) * 2.5;
    anim.b = Math.sin(state.b + anim.delta) * 2.5;
    anim.c = Math.sin(state.c + anim.delta) * 2.5;
    anim.d = Math.sin(state.d + anim.delta) * 2.5;

    ctx.globalCompositeOperation = "multiply";
    ctx.globalAlpha = 0.01;
    ctx.fillStyle = "hsl(0deg, 0%, 10%)";
    ctx.fillRect(-Math.floor(w / 2 + state.xOff), -Math.floor(h / 2 + state.yOff), w, h);
    ctx.globalCompositeOperation = "screen";
    ctx.globalAlpha = 0.3;
  };

  const budgetMs = mode === "scratch" ? 4 : 8;

  const renderBurst = (ms: number): void => {
    const start = performance.now();
    while (performance.now() - start < ms) {
      drawPoint();
    }
    if (iterationDisp) {
      iterationDisp.textContent = String(iterations);
    }
  };

  const loop = createRafController(
    () => {
      renderBurst(budgetMs);
      if (mode === "animated") {
        advanceAnimated();
      }
    },
    () => playing,
  );
  const scheduleLoop = loop.schedule;

  const handleControlChange = (e: Event): void => {
    const target = e.target as HTMLInputElement;
    const val = parseFiniteNumber(target.value, 0);
    switch (target.name) {
      case "a":
        state.a = val;
        break;
      case "b":
        state.b = val;
        break;
      case "c":
        state.c = val;
        break;
      case "d":
        state.d = val;
        break;
      case "xOff":
        state.xOff = val;
        break;
      case "yOff":
        state.yOff = val;
        break;
      case "zoom":
        state.zoom = val;
        break;
    }
    updateBounds();
    syncHistory();
    resetCanvas();
    if (!playing) renderBurst(24);
  };

  updateBounds();
  syncInputs();
  syncHistory();
  resetCanvas();
  updateToggleUi();

  for (const input of Object.values(controls)) {
    input?.addEventListener("change", handleControlChange);
  }

  window.addEventListener(
    "resize",
    () => {
      resetCanvas();
      if (!playing) renderBurst(24);
    },
    { passive: true },
  );

  saveBtn?.addEventListener("click", () => downloadCanvasPng(canvas, "strange-attraction"));
  toggleBtn?.addEventListener("click", () => {
    playing = !playing;
    updateToggleUi();
    scheduleLoop();
  });
  shuffleBtn?.addEventListener("click", () => {
    state.a = Number((Math.random() * 5 - 2.5).toFixed(2));
    state.b = Number((Math.random() * 5 - 2.5).toFixed(2));
    state.c = Number((Math.random() * 5 - 2.5).toFixed(2));
    state.d = Number((Math.random() * 5 - 2.5).toFixed(2));
    state.xOff = 0;
    state.yOff = 0;
    state.zoom = 0;
    updateBounds();
    syncInputs();
    syncHistory();
    resetCanvas();
    if (!playing) renderBurst(24);
  });
  document.addEventListener("visibilitychange", scheduleLoop);

  if (playing) {
    scheduleLoop();
  } else {
    renderBurst(32);
  }
}

function initVectorAttractor(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  mode: VectorAttractorMode,
): void {
  const isSlow = mode === "strangely-slow";
  const maxRadius = 6;
  const hueScale = 360 / maxRadius;
  const as = [0, 0, 0, 0, 0, 0];
  const fs = [0, 0, 0, 0, 0, 0];
  const a = [0, 0, 0, 0, 0, 0];
  const f = [0, 0, 0, 0, 0, 0];

  const urlParams = new URLSearchParams(window.location.search);
  let hueOffset = parseFiniteNumber(urlParams.get("ho"), 0);
  let varOffset = 0;
  let w = 0;
  let h = 0;
  let scale = 1;
  let x = 0;
  let y = 0;

  const toggleBtn = document.querySelector<HTMLButtonElement>(".toggle-pp");
  const shuffleBtn = document.querySelector<HTMLButtonElement>(".shuffle");
  const saveBtn = document.querySelector<HTMLButtonElement>(".saveimage");

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  let playing = !reducedMotion;

  const updateToggleUi = (): void => {
    if (!toggleBtn) return;
    toggleBtn.textContent = playing ? "⏸️" : "▶️";
    toggleBtn.setAttribute("aria-label", playing ? "Pause animation" : "Play animation");
  };

  const resetCanvas = (): void => {
    const rect = canvas.getBoundingClientRect();
    w = Math.max(1, rect.width);
    h = Math.max(1, rect.height);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(w * dpr);
    canvas.height = Math.floor(h * dpr);
    scale = computeSafeScale(w, h, maxRadius, 0, 2.1);
    x = 0;
    y = 0;

    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.globalCompositeOperation = "source-over";
    ctx.fillStyle = "hsla(0, 0%, 10%, 1.0)";
    ctx.fillRect(0, 0, w, h);
    ctx.translate(Math.floor(w / 2), Math.floor(h / 2));
  };

  const stepAndDraw = (): void => {
    const nx = isSlow
      ? Math.sin(f[0] * y) + Math.cos(f[0] * x) * a[0]
      : a[0] * Math.cos(x * f[0]) + a[1] * Math.sin(y * f[1]);
    const ny = isSlow
      ? Math.sin(f[1] * x) + Math.cos(f[1] * y) * a[1]
      : a[3] * Math.sin(x * f[3]) + a[4] * Math.cos(y * f[4]);

    const dx = x - nx;
    const dy = y - ny;
    const hue = (Math.hypot(dx, dy) * hueScale + hueOffset) % 360;
    const ang = Math.atan2(dx, dy);
    const dotSize = isSlow ? Math.abs(0.2 * ang) : Math.abs(ang);
    x = nx;
    y = ny;

    ctx.fillStyle = `hsla(${hue}, 30%, 60%, 1.0)`;
    ctx.beginPath();
    ctx.arc(x * scale, y * scale, dotSize, 0, Math.PI * 2);
    ctx.fill();
  };

  const updateCoefficients = (): void => {
    const amp = isSlow ? 3.2 : 3;
    for (let i = 0; i < a.length; i++) {
      a[i] = amp * Math.sin(as[i] + varOffset);
      f[i] = Math.cos(fs[i] + varOffset);
    }
  };

  const renderFrame = (budgetMs: number): void => {
    updateCoefficients();

    if (isSlow) {
      ctx.globalCompositeOperation = "darken";
      ctx.fillStyle = "hsla(0, 0%, 0%, 0.019)";
      ctx.fillRect(-Math.floor(w / 2), -Math.floor(h / 2), w, h);
      ctx.globalCompositeOperation = "source-over";
    } else {
      ctx.fillStyle = "hsla(0, 0%, 9%, 0.02)";
      ctx.fillRect(-Math.floor(w / 2), -Math.floor(h / 2), w, h);
    }

    const start = performance.now();
    while (performance.now() - start < budgetMs) {
      stepAndDraw();
    }

    varOffset += isSlow ? 0.0001 : 0.002;
    if (!isSlow) {
      hueOffset += 0.8;
    }
  };

  const loop = createRafController(
    () => renderFrame(12),
    () => playing,
  );
  const scheduleLoop = loop.schedule;

  const shuffle = (): void => {
    const aRange = isSlow ? 11 : 2 * Math.PI;
    const fRange = isSlow ? 12 : 2 * Math.PI;
    for (let i = 0; i < as.length; i++) {
      as[i] = aRange * Math.random();
      fs[i] = fRange * Math.random();
    }
    varOffset = 0;
    resetCanvas();
    if (!playing) renderFrame(20);
  };

  window.addEventListener(
    "resize",
    () => {
      resetCanvas();
      if (!playing) renderFrame(20);
    },
    { passive: true },
  );

  saveBtn?.addEventListener("click", () => downloadCanvasPng(canvas, mode));
  toggleBtn?.addEventListener("click", () => {
    playing = !playing;
    updateToggleUi();
    scheduleLoop();
  });
  shuffleBtn?.addEventListener("click", shuffle);
  document.addEventListener("visibilitychange", scheduleLoop);

  updateToggleUi();
  shuffle();
  if (playing) {
    scheduleLoop();
  }
}

export function mountAttractor(canvas: HTMLCanvasElement, mode: AttractorMode): void {
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  if (mode === "strangely" || mode === "strangely-slow") {
    initVectorAttractor(canvas, ctx, mode);
  } else {
    initScalarAttractor(canvas, ctx, mode);
  }
}
