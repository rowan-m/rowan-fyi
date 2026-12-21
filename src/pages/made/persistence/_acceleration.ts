import type { AccelVector } from "./_watch-model";

interface DeviceOrientationConstructorWithPermission {
  requestPermission?: () => Promise<"granted" | "denied">;
}

export class Acceleration {
  private readonly startButt: HTMLButtonElement | null;
  private readonly onUpdate: (accel: AccelVector) => void;
  private updated = Date.now();
  private readonly smoothing = 800;
  private sensorDirection = 1;
  x = 0;
  y = 9.8;
  z = 0;

  constructor(startButt: HTMLButtonElement | null, onUpdate: (accel: AccelVector) => void) {
    this.startButt = startButt;
    this.onUpdate = onUpdate;
  }

  start(): void {
    if (typeof window === "undefined" || !("DeviceOrientationEvent" in window)) {
      return;
    }

    const orientationCtor = window.DeviceOrientationEvent as unknown as DeviceOrientationConstructorWithPermission;
    if (typeof orientationCtor.requestPermission === "function") {
      if (this.startButt) {
        this.startButt.addEventListener("click", this.request);
        this.startButt.style.display = "block";
      }
    } else {
      window.addEventListener("deviceorientation", this.handle);
    }
  }

  private request = (): void => {
    const orientationCtor = window.DeviceOrientationEvent as unknown as DeviceOrientationConstructorWithPermission;
    orientationCtor
      .requestPermission?.()
      .then((response) => {
        if (response === "granted") {
          if (this.startButt) {
            this.startButt.style.display = "none";
          }
          this.sensorDirection = -1;
          window.addEventListener("deviceorientation", this.handle);
        }
      })
      .catch(() => {
        // Permission request dismissed or denied
      });
  };

  handle = (e: Pick<DeviceOrientationEvent, "alpha" | "beta" | "gamma">): void => {
    if (e.gamma == null || e.beta == null) {
      return;
    }

    const now = Date.now();
    const elapsedTime = Math.min(Math.max(now - this.updated, 0), 250);
    const alpha = e.alpha ?? 0;

    this.x += (elapsedTime * (e.gamma * this.sensorDirection - this.x)) / this.smoothing;
    this.y += (elapsedTime * (e.beta * this.sensorDirection - this.y)) / this.smoothing;
    this.z += (elapsedTime * (alpha * this.sensorDirection - this.z)) / this.smoothing;
    this.updated = now;

    this.onUpdate({ x: this.x, y: this.y, z: this.z });
  };
}
