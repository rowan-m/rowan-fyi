import { createWatchHands, TWO_PI, Watch, type AccelVector, type WatchRenderer, type WatchTheme } from "./_watch-model";

type WorkerMessage =
  | { cmd: "start"; canvas: OffscreenCanvas; scale: number; theme: WatchTheme; reducedMotion: boolean }
  | { cmd: "accel"; accel: AccelVector }
  | { cmd: "theme"; theme: WatchTheme }
  | { cmd: "resize"; scale: number }
  | { cmd: "visibility"; hidden: boolean }
  | { cmd: "reducedMotion"; reduced: boolean };

class OffscreenCanvasRenderer implements WatchRenderer {
  private readonly hourAngleStep = TWO_PI / 12;
  private theme: WatchTheme;
  private readonly canvas: OffscreenCanvas;
  private readonly ctx: OffscreenCanvasRenderingContext2D;
  private readonly hmCanvas: OffscreenCanvas;
  private readonly hmCtx: OffscreenCanvasRenderingContext2D;
  private scale = 1;
  private nums: OffscreenCanvas[] = [];

  constructor(canvas: OffscreenCanvas, scale: number, theme: WatchTheme) {
    const ctx = canvas.getContext("2d");
    const hmCanvas = new OffscreenCanvas(canvas.width, canvas.height);
    const hmCtx = hmCanvas.getContext("2d");
    if (!ctx || !hmCtx) {
      throw new Error("OffscreenCanvas 2D context unavailable");
    }

    this.theme = theme;
    this.canvas = canvas;
    this.ctx = ctx;
    this.hmCanvas = hmCanvas;
    this.hmCtx = hmCtx;
    this.resize(scale);
  }

  resize(scale: number): void {
    this.scale = Math.max(0.25, scale);
    const dim = Math.max(1, Math.round(1000 * this.scale));
    this.canvas.width = dim;
    this.canvas.height = dim;
    this.hmCanvas.width = dim;
    this.hmCanvas.height = dim;

    this.ctx.setTransform(this.scale, 0, 0, this.scale, 0, 0);
    this.hmCtx.setTransform(this.scale, 0, 0, this.scale, 0, 0);

    this.initCtx();
    this.initHmCtx();
    this.initNumbers();
  }

  private initCtx(): void {
    this.ctx.lineJoin = "round";
    this.ctx.lineCap = "round";
    this.ctx.lineWidth = 20;

    if (this.theme === "night") {
      this.ctx.fillStyle = "hsl(156, 90%, 55%)";
      this.ctx.strokeStyle = "hsl(156, 90%, 35%)";
      this.ctx.shadowColor = "hsla(156, 90%, 50%, 0.8)";
      this.ctx.shadowBlur = 40;
    } else {
      this.ctx.fillStyle = "#e99";
      this.ctx.strokeStyle = "#e66";
      this.ctx.shadowColor = "transparent";
      this.ctx.shadowBlur = 0;
    }
  }

  private initHmCtx(): void {
    this.hmCtx.lineJoin = "round";
    this.hmCtx.lineCap = "round";
    this.hmCtx.lineWidth = 20;
    this.hmCtx.imageSmoothingEnabled = false;

    if (this.theme === "night") {
      this.hmCtx.strokeStyle = "hsl(156, 90%, 35%)";
      this.hmCtx.fillStyle = "hsl(156, 90%, 75%)";
      this.hmCtx.shadowColor = "hsla(156, 90%, 50%, 0.8)";
      this.hmCtx.shadowBlur = 40;
    } else {
      this.hmCtx.strokeStyle = "#666";
      this.hmCtx.fillStyle = "#999";
      this.hmCtx.shadowColor = "transparent";
      this.hmCtx.shadowBlur = 0;
    }
  }

  private initNumbers(): void {
    this.nums = [];
    const tileDim = Math.max(1, Math.round(200 * this.scale));

    for (let i = 1; i <= 12; i++) {
      const num = new OffscreenCanvas(tileDim, tileDim);
      const ntx = num.getContext("2d");
      if (!ntx) continue;

      ntx.scale(this.scale, this.scale);
      ntx.textAlign = "center";
      ntx.textBaseline = "middle";
      ntx.font = "bold 100px serif";
      ntx.imageSmoothingEnabled = false;

      if (this.theme === "night") {
        ntx.fillStyle = "hsl(156, 90%, 60%)";
        ntx.shadowColor = "hsla(156, 100%, 90%, 1)";
        ntx.shadowBlur = 10;
      } else {
        ntx.fillStyle = "#333";
        ntx.shadowColor = "transparent";
        ntx.shadowBlur = 0;
      }

      ntx.fillText(String(i), 100, 100);
      this.nums.push(num);
    }
  }

  setTheme(theme: WatchTheme): void {
    this.theme = theme;
    this.initCtx();
    this.initHmCtx();
    this.initNumbers();
  }

  render(watch: Watch, hourAngle: number, minuteAngle: number, secondAngle: number): void {
    this.ctx.clearRect(0, 0, 1000, 1000);
    this.hmCtx.clearRect(0, 0, 1000, 1000);

    this.drawNumbers(watch);
    this.drawHand(secondAngle, watch.hands.second.genPath(), this.ctx);
    this.drawHand(hourAngle, watch.hands.hour.genPath(), this.hmCtx);
    this.drawHand(minuteAngle, watch.hands.minute.genPath(), this.hmCtx);
    this.ctx.drawImage(this.hmCanvas, 0, 0, 1000, 1000);
  }

  private drawHand(angle: number, path: string, ctx: OffscreenCanvasRenderingContext2D): void {
    ctx.save();
    ctx.translate(500, 500);
    ctx.rotate(angle);
    ctx.translate(-500, -500);

    const p = new Path2D(path);
    ctx.stroke(p);
    ctx.fill(p);

    ctx.restore();
  }

  private drawNumbers(watch: Watch): void {
    const angle = Math.atan2(watch.accel.x, watch.accel.y);
    this.ctx.save();

    for (let i = 1; i <= 12; i++) {
      this.ctx.translate(500, 500);
      this.ctx.rotate(this.hourAngleStep);
      this.ctx.translate(0, -400);
      this.ctx.rotate(i * -this.hourAngleStep - angle);
      const tile = this.nums[i - 1];
      if (tile) {
        this.ctx.drawImage(tile, -100, -100, 200, 200);
      }
      this.ctx.rotate(i * this.hourAngleStep + angle);
      this.ctx.translate(-500, -100);
    }

    this.ctx.restore();
  }
}

const hands = createWatchHands();
let watch: Watch | null = null;
let renderer: OffscreenCanvasRenderer | null = null;

self.onmessage = (e: MessageEvent<WorkerMessage>): void => {
  const msg = e.data;
  switch (msg.cmd) {
    case "start":
      renderer = new OffscreenCanvasRenderer(msg.canvas, msg.scale, msg.theme);
      watch = new Watch(hands, renderer);
      watch.setReducedMotion(msg.reducedMotion);
      watch.start();
      break;
    case "accel":
      watch?.setAccel(msg.accel);
      break;
    case "theme":
      renderer?.setTheme(msg.theme);
      watch?.renderNow();
      break;
    case "resize":
      renderer?.resize(msg.scale);
      watch?.renderNow();
      break;
    case "visibility":
      watch?.setHidden(msg.hidden);
      break;
    case "reducedMotion":
      watch?.setReducedMotion(msg.reduced);
      break;
  }
};
