export const TWO_PI = 2 * Math.PI;

export const KNOB_FAVICON_URL =
  "data:image/svg+xml,<svg xmlns=%22http://www.w3.org/2000/svg%22 viewBox=%220 0 100 100%22><text y=%22.9em%22 font-size=%2290%22>🎛️</text></svg>";

export function normalizeAngle(angle: number, signed = false): number {
  if (!Number.isFinite(angle)) {
    return 0;
  }
  if (signed) {
    return angle - TWO_PI * Math.floor((angle + Math.PI) / TWO_PI);
  }
  return ((angle % TWO_PI) + TWO_PI) % TWO_PI;
}

export function parseFiniteAttr(raw: string | null): number | null {
  if (raw === null || raw.trim() === "") {
    return null;
  }
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

export function parseScaleAttr(raw: string | null, radians = false): number {
  const parsed = parseFiniteAttr(raw);
  if (parsed !== null && parsed > 0) {
    return parsed;
  }
  return radians ? TWO_PI : 1;
}

export function valueToKnobState(value: number, scale: number, signed = false): { angle: number; rotations: number } {
  const safeScale = Number.isFinite(scale) && scale > 0 ? scale : 1;
  const safeValue = Number.isFinite(value) ? value : 0;
  const rawAngle = (TWO_PI / safeScale) * safeValue;
  const angle = normalizeAngle(rawAngle, signed);
  const rotations = Math.floor(safeValue / safeScale);
  return { angle, rotations };
}

export interface RotationStepInput {
  initialAngle: number;
  initialTouchAngle: number;
  currentTouchAngle: number;
  previousAttemptedAngle: number;
  attemptedRotations: number;
  scale: number;
  min: number | null;
  max: number | null;
  signed: boolean;
}

export interface RotationStepResult {
  angle: number;
  rotations: number;
  value: number;
  attemptedAngle: number;
  attemptedRotations: number;
  inBounds: boolean;
}

const QUARTER_TURN = Math.PI / 2;
const THREE_QUARTER_TURN = (3 * Math.PI) / 2;

export function computeNextKnobState(input: RotationStepInput): RotationStepResult {
  const safeScale = Number.isFinite(input.scale) && input.scale > 0 ? input.scale : 1;
  const rawAttempted = input.initialAngle - input.initialTouchAngle + input.currentTouchAngle;
  const attemptedAngle = normalizeAngle(rawAttempted, input.signed);

  let attemptedRotations = input.attemptedRotations;
  if (!input.signed && input.min !== null && input.max !== null) {
    if (attemptedAngle < QUARTER_TURN && input.previousAttemptedAngle > THREE_QUARTER_TURN) {
      attemptedRotations += 1;
    } else if (input.previousAttemptedAngle < QUARTER_TURN && attemptedAngle > THREE_QUARTER_TURN) {
      attemptedRotations -= 1;
    }
  }

  const attemptedValue = input.signed
    ? (attemptedAngle / TWO_PI) * safeScale
    : (attemptedAngle / TWO_PI) * safeScale + safeScale * attemptedRotations;

  const aboveMin = input.min === null || attemptedValue >= input.min;
  const belowMax = input.max === null || attemptedValue <= input.max;
  const inBounds = aboveMin && belowMax;

  return {
    angle: attemptedAngle,
    rotations: attemptedRotations,
    value: attemptedValue,
    attemptedAngle,
    attemptedRotations,
    inBounds,
  };
}

const KNOB_STYLES = `
  :host {
    display: inline-block;
    -webkit-touch-callout: none;
    user-select: none;
    touch-action: none;
    cursor: pointer;
  }
  :host([readonly]) {
    cursor: default;
  }
  #container {
    display: block;
    --angle: 0rad;
    transform: rotate(var(--angle));
    will-change: transform;
  }
  :host([no-will-change]) #container {
    will-change: auto;
  }
`;

const BaseHTMLElement: typeof HTMLElement =
  typeof HTMLElement === "undefined" ? (class {} as unknown as typeof HTMLElement) : HTMLElement;

export class InputKnobElement extends BaseHTMLElement {
  private readonly container: HTMLDivElement;
  private currentAngle = 0;
  private rotations = 0;
  private centerX = 0;
  private centerY = 0;
  private initialAngle = 0;
  private initialTouchAngle = 0;
  private attemptedAngle = 0;
  private attemptedRotations = 0;
  private activePointerId: number | null = null;

  static get observedAttributes(): string[] {
    return ["value", "scale", "min", "max", "radians", "signed"];
  }

  constructor() {
    super();
    const shadow = this.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = KNOB_STYLES;
    const container = document.createElement("div");
    container.id = "container";
    container.setAttribute("part", "container rotator");
    container.appendChild(document.createElement("slot"));
    shadow.append(style, container);
    this.container = container;
  }

  get value(): number {
    return parseFiniteAttr(this.getAttribute("value")) ?? 0;
  }

  set value(next: number | string) {
    const parsed = typeof next === "number" ? next : Number.parseFloat(next);
    this.setAttribute("value", String(Number.isFinite(parsed) ? parsed : 0));
  }

  get scale(): number {
    return parseScaleAttr(this.getAttribute("scale"), this.hasAttribute("radians"));
  }

  set scale(next: number | string) {
    const parsed = typeof next === "number" ? next : Number.parseFloat(next);
    if (Number.isFinite(parsed) && parsed > 0) {
      this.setAttribute("scale", String(parsed));
    } else {
      this.removeAttribute("scale");
    }
  }

  get min(): number | null {
    return parseFiniteAttr(this.getAttribute("min"));
  }

  set min(next: number | string | null) {
    if (next === null) {
      this.removeAttribute("min");
      return;
    }
    const parsed = typeof next === "number" ? next : Number.parseFloat(next);
    if (Number.isFinite(parsed)) {
      this.setAttribute("min", String(parsed));
    } else {
      this.removeAttribute("min");
    }
  }

  get max(): number | null {
    return parseFiniteAttr(this.getAttribute("max"));
  }

  set max(next: number | string | null) {
    if (next === null) {
      this.removeAttribute("max");
      return;
    }
    const parsed = typeof next === "number" ? next : Number.parseFloat(next);
    if (Number.isFinite(parsed)) {
      this.setAttribute("max", String(parsed));
    } else {
      this.removeAttribute("max");
    }
  }

  get angle(): number {
    return this.currentAngle;
  }

  connectedCallback(): void {
    this.syncFromAttributes();
    this.addEventListener("pointerdown", this.onPointerDown);
  }

  disconnectedCallback(): void {
    this.removeEventListener("pointerdown", this.onPointerDown);
    this.stopPointerTracking();
  }

  attributeChangedCallback(): void {
    this.syncFromAttributes();
  }

  private syncFromAttributes(): void {
    const state = valueToKnobState(this.value, this.scale, this.hasAttribute("signed"));
    this.currentAngle = state.angle;
    this.rotations = state.rotations;
    this.drawState();
  }

  private drawState(): void {
    this.container.style.setProperty("--angle", `${this.currentAngle}rad`);
  }

  private readonly suppressContextMenu = (e: Event): void => {
    e.preventDefault();
  };

  private readonly onPointerDown = (e: PointerEvent): void => {
    if (this.hasAttribute("readonly")) {
      return;
    }
    e.preventDefault();

    const rect = this.getBoundingClientRect();
    this.centerX = rect.left + rect.width / 2;
    this.centerY = rect.top + rect.height / 2;
    this.initialAngle = this.currentAngle;
    this.attemptedAngle = this.currentAngle;
    this.attemptedRotations = this.rotations;
    this.initialTouchAngle = Math.atan2(e.clientY - this.centerY, e.clientX - this.centerX);

    this.activePointerId = e.pointerId;
    this.setPointerCapture(e.pointerId);
    this.addEventListener("contextmenu", this.suppressContextMenu);
    this.addEventListener("pointermove", this.onPointerMove);
    this.addEventListener("pointerup", this.onPointerEnd);
    this.addEventListener("pointercancel", this.onPointerEnd);

    this.dispatchEvent(new Event("knob-move-start", { bubbles: true }));
  };

  private readonly onPointerMove = (e: PointerEvent): void => {
    e.preventDefault();
    const currentTouchAngle = Math.atan2(e.clientY - this.centerY, e.clientX - this.centerX);
    const step = computeNextKnobState({
      initialAngle: this.initialAngle,
      initialTouchAngle: this.initialTouchAngle,
      currentTouchAngle,
      previousAttemptedAngle: this.attemptedAngle,
      attemptedRotations: this.attemptedRotations,
      scale: this.scale,
      min: this.min,
      max: this.max,
      signed: this.hasAttribute("signed"),
    });

    this.attemptedAngle = step.attemptedAngle;
    this.attemptedRotations = step.attemptedRotations;

    if (step.inBounds) {
      this.currentAngle = step.angle;
      this.rotations = step.rotations;
      this.value = step.value;
    }

    this.dispatchEvent(new Event("knob-move-change", { bubbles: true }));
  };

  private readonly onPointerEnd = (e: PointerEvent): void => {
    e.preventDefault();
    this.stopPointerTracking();
    this.dispatchEvent(new Event("knob-move-end", { bubbles: true }));
  };

  private stopPointerTracking(): void {
    if (this.activePointerId !== null && this.hasPointerCapture(this.activePointerId)) {
      this.releasePointerCapture(this.activePointerId);
    }
    this.activePointerId = null;
    this.removeEventListener("contextmenu", this.suppressContextMenu);
    this.removeEventListener("pointermove", this.onPointerMove);
    this.removeEventListener("pointerup", this.onPointerEnd);
    this.removeEventListener("pointercancel", this.onPointerEnd);
  }
}

export function registerInputKnob(tagName = "input-knob"): void {
  if (typeof customElements !== "undefined" && !customElements.get(tagName)) {
    customElements.define(tagName, InputKnobElement);
  }
}
