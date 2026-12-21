export type Theme = [name: string, live: string, dead: string, clean: string];

export const GRID_SIZE = 25;

export const DEFAULT_THEMES: readonly Theme[] = [
  ["Full Circle Remix", "🔴", "⭕", "⚪"],
  ["Vintage edition", "⚫", "⚪", "⚪"],
  ["COVID-19 DLC", "🤮", "😷", "😳"],
  ["Release the Kraken!", "🐙", "🌀", "🟦"],
  ["It's about sending a message", "🔥", "▪️", "💵"],
  ["Heart-breaker edition", "❤️", "💔", "🖤"],
];

const graphemeSegmenter =
  typeof Intl !== "undefined" && typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;

/**
 * Extracts the first user-perceived grapheme cluster (preserving emoji ZWJ sequences
 * and variation selectors) safely from nullable strings.
 */
export function firstGrapheme(input: string | null | undefined, fallback = ""): string {
  if (!input) return fallback;
  if (graphemeSegmenter) {
    const first = graphemeSegmenter.segment(input)[Symbol.iterator]().next();
    return first.done ? fallback : first.value.segment;
  }
  return [...input][0] ?? fallback;
}

/**
 * Parses a custom theme from URL query parameters safely without crashing on partial params.
 */
export function parseThemeFromParams(params: URLSearchParams, fallback: Theme = DEFAULT_THEMES[0]): Theme | null {
  const title = params.get("t");
  if (!title) return null;
  return [
    title,
    firstGrapheme(params.get("l"), fallback[1]),
    firstGrapheme(params.get("d"), fallback[2]),
    firstGrapheme(params.get("c"), fallback[3]),
  ];
}

export function createGrid(width = GRID_SIZE, height = GRID_SIZE): boolean[][] {
  return Array.from({ length: width }, () => Array.from({ length: height }, () => false));
}

export function countNeighbours(x: number, y: number, grid: boolean[][]): number {
  const width = grid.length;
  const height = grid[0]?.length ?? 0;
  let neighbours = 0;

  for (let nx = -1; nx <= 1; nx++) {
    const compareX = (x + nx + width) % width;
    for (let ny = -1; ny <= 1; ny++) {
      if (nx === 0 && ny === 0) continue;
      const compareY = (y + ny + height) % height;
      if (grid[compareX]?.[compareY]) {
        neighbours++;
      }
    }
  }

  return neighbours;
}

export function stepWorld(oldWorld: boolean[][], touched: boolean[][]): boolean[][] {
  const width = oldWorld.length;
  const height = oldWorld[0]?.length ?? 0;
  const nextWorld = createGrid(width, height);

  for (let x = 0; x < width; x++) {
    for (let y = 0; y < height; y++) {
      const alive = oldWorld[x][y];
      if (alive) {
        touched[x][y] = true;
      }
      const neighbours = countNeighbours(x, y, oldWorld);
      if ((alive && (neighbours === 2 || neighbours === 3)) || (!alive && neighbours === 3)) {
        nextWorld[x][y] = true;
      }
    }
  }

  return nextWorld;
}
