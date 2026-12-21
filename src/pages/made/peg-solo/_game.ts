export type CellType = 0 | 1 | 2;

export const CELL_BOARD: CellType = 0;
export const CELL_HOLE: CellType = 1;
export const CELL_PEG: CellType = 2;

export const DEFAULT_BOARD: readonly (readonly CellType[])[] = [
  [0, 0, 2, 2, 2, 0, 0],
  [0, 0, 2, 2, 2, 0, 0],
  [2, 2, 2, 2, 2, 2, 2],
  [2, 2, 2, 1, 2, 2, 2],
  [2, 2, 2, 2, 2, 2, 2],
  [0, 0, 2, 2, 2, 0, 0],
  [0, 0, 2, 2, 2, 0, 0],
];

export const DIRECTIONS: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

export const KEY_DIRS: Readonly<Record<string, readonly [number, number]>> = {
  ArrowRight: [1, 0],
  ArrowLeft: [-1, 0],
  ArrowDown: [0, 1],
  ArrowUp: [0, -1],
};

/**
 * Formats an elapsed duration in milliseconds as MM:SS.
 */
export function formatElapsedMs(elapsedMs: number): string {
  const safeMs = Math.max(0, elapsedMs);
  const seconds = Math.floor(safeMs / 1000);
  const minutes = Math.floor(seconds / 60);
  return `${minutes.toString().padStart(2, "0")}:${(seconds % 60).toString().padStart(2, "0")}`;
}

/**
 * Tracks pauseable elapsed time so undoing after game-over does not count idle dialog time.
 */
export class PauseableTimer {
  private accumulatedMs = 0;
  private startedAt: number | null = null;

  start(now = Date.now()): void {
    if (this.startedAt === null) {
      this.startedAt = now;
    }
  }

  pause(now = Date.now()): number {
    if (this.startedAt !== null) {
      this.accumulatedMs += Math.max(0, now - this.startedAt);
      this.startedAt = null;
    }
    return this.accumulatedMs;
  }

  reset(): void {
    this.accumulatedMs = 0;
    this.startedAt = null;
  }

  getElapsedMs(now = Date.now()): number {
    if (this.startedAt === null) {
      return this.accumulatedMs;
    }
    return this.accumulatedMs + Math.max(0, now - this.startedAt);
  }
}

export function buildShareText(shareHeader: string, boardText: string, isWin: boolean): string {
  const cta = isWin ? "Can you beat my time?" : "Can you do better?";
  return `${shareHeader}\n\n${boardText}\n\n${cta}\nhttps://rowan.fyi/made/peg-solo/`;
}
