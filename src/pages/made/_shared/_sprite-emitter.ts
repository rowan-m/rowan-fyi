export interface SpriteParticle {
  x: number;
  y: number;
  dx: number;
  dy: number;
  life: number;
  bounce: number;
  lowRatio: number;
  spriteKey: string;
}

export interface WorldBounds {
  width: number;
  height: number;
}

export type SpriteKeySelector = (particle: SpriteParticle, bounds: WorldBounds) => string;

export function computeSpriteSize(width: number, height: number): number {
  return Math.max(16, (width * 0.2 + height * 0.3) * 0.1);
}

export function createSpriteParticle(
  x: number,
  y: number,
  defaultKey: string,
  rng: () => number = Math.random,
): SpriteParticle {
  return {
    x,
    y,
    dx: rng() * 100 - 50,
    dy: rng() * -100 - 200,
    life: rng() * 20 + 20,
    bounce: -0.7 - rng() * 0.2,
    lowRatio: 0.8 + rng() * 0.1,
    spriteKey: defaultKey,
  };
}

export function stepSpriteParticles(
  particles: SpriteParticle[],
  deltaFrames: number,
  bounds: WorldBounds,
  spriteSize: number,
  selectKey?: SpriteKeySelector,
): void {
  const dt = deltaFrames / 10;
  const maxX = Math.max(0, bounds.width - spriteSize);
  const maxY = Math.max(0, bounds.height - spriteSize);

  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.dy += 9.8 * deltaFrames;
    p.x += p.dx * dt;
    p.y += p.dy * dt;

    if (selectKey) {
      p.spriteKey = selectKey(p, bounds);
    }

    if (p.x < 0) {
      p.dx *= p.bounce;
      p.x = 0;
    } else if (p.x > maxX) {
      p.dx *= p.bounce;
      p.x = maxX;
    }

    if (p.y < 0) {
      p.dy *= p.bounce;
      p.y = 0;
    } else if (p.y > maxY) {
      p.dy *= p.bounce;
      p.y = maxY;
    }

    p.life -= dt;
    if (p.life <= 0) {
      particles.splice(i, 1);
    }
  }
}

export interface SpriteEmitterOptions {
  canvas: HTMLCanvasElement;
  sprites: Record<string, string>;
  defaultKey: string;
  selectKey?: SpriteKeySelector;
  maxParticles?: number;
}

function loadImages(entries: Record<string, string>): Promise<Map<string, HTMLImageElement>> {
  const map = new Map<string, HTMLImageElement>();
  const tasks = Object.entries(entries).map(
    ([key, src]) =>
      new Promise<void>((resolve) => {
        const img = new Image();
        img.onload = () => {
          map.set(key, img);
          resolve();
        };
        img.onerror = () => resolve();
        img.src = src;
      }),
  );
  return Promise.all(tasks).then(() => map);
}

export function mountSpriteEmitter(options: SpriteEmitterOptions): void {
  const { canvas, sprites, defaultKey, selectKey, maxParticles = 500 } = options;
  const ctx = canvas.getContext("2d");
  if (!ctx) return;

  const particles: SpriteParticle[] = [];
  const bounds: WorldBounds = { width: 512, height: 512 };
  let spriteSize = 48;
  let loaded = new Map<string, HTMLImageElement>();
  let rafId = 0;
  let lastTimestamp = 0;
  let activePointerId: number | null = null;
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  const resize = (): void => {
    const rect = canvas.getBoundingClientRect();
    bounds.width = Math.max(1, rect.width);
    bounds.height = Math.max(1, rect.height);
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.floor(bounds.width * dpr);
    canvas.height = Math.floor(bounds.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    spriteSize = computeSpriteSize(bounds.width, bounds.height);
    render();
  };

  const render = (): void => {
    ctx.clearRect(0, 0, bounds.width, bounds.height);
    for (const p of particles) {
      const img = loaded.get(p.spriteKey);
      if (img) {
        ctx.drawImage(img, p.x, p.y, spriteSize, spriteSize);
      }
    }
  };

  const tick = (now: number): void => {
    rafId = 0;
    if (document.hidden || particles.length === 0) {
      lastTimestamp = 0;
      render();
      return;
    }

    const elapsedMs = lastTimestamp > 0 ? Math.min(50, now - lastTimestamp) : 16.67;
    lastTimestamp = now;
    const speedFactor = reducedMotion ? 0.35 : 1;
    const deltaFrames = (elapsedMs / 16.667) * speedFactor;

    stepSpriteParticles(particles, deltaFrames, bounds, spriteSize, selectKey);
    render();

    if (particles.length > 0 && !document.hidden) {
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const ensureRunning = (): void => {
    if (rafId === 0 && particles.length > 0 && !document.hidden) {
      lastTimestamp = 0;
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const spawnAtEvent = (e: PointerEvent): void => {
    const rect = canvas.getBoundingClientRect();
    const x = e.clientX - rect.left - spriteSize / 2;
    const y = e.clientY - rect.top - spriteSize / 2;
    if (particles.length >= maxParticles) {
      particles.shift();
    }
    particles.push(createSpriteParticle(x, y, defaultKey));
    ensureRunning();
  };

  const onPointerDown = (e: PointerEvent): void => {
    activePointerId = e.pointerId;
    try {
      canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic PointerEvents without an active browser pointer ID.
    }
    spawnAtEvent(e);
  };

  const onPointerMove = (e: PointerEvent): void => {
    if (activePointerId === e.pointerId) {
      spawnAtEvent(e);
    }
  };

  const onPointerUp = (e: PointerEvent): void => {
    if (activePointerId === e.pointerId) {
      if (canvas.hasPointerCapture(e.pointerId)) {
        canvas.releasePointerCapture(e.pointerId);
      }
      activePointerId = null;
    }
  };

  resize();
  window.addEventListener("resize", resize, { passive: true });
  document.addEventListener("visibilitychange", () => {
    if (document.hidden) {
      window.cancelAnimationFrame(rafId);
      rafId = 0;
      lastTimestamp = 0;
    } else {
      ensureRunning();
    }
  });

  void loadImages(sprites).then((imgs) => {
    loaded = imgs;
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
  });
}
