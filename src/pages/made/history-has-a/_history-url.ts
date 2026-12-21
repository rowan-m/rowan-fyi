export const HISTORY_ACTIONS = [
  "pushState",
  "pushStateHash",
  "replaceState",
  "replaceStateHash",
  "assign",
  "assignHash",
  "replace",
  "replaceHash",
] as const;

export type HistoryAction = (typeof HISTORY_ACTIONS)[number];

export interface HistoryState {
  action: string;
  counter: number;
}

export function parseHistoryState(search: string, hash: string): HistoryState {
  const raw = search || hash.replace(/^#/, "");
  const params = new URLSearchParams(raw);
  const rawAction = params.get("action");
  const action = rawAction && (HISTORY_ACTIONS as readonly string[]).includes(rawAction) ? rawAction : "[none]";
  const parsedCounter = Number.parseInt(params.get("counter") ?? "", 10);
  const counter = Number.isFinite(parsedCounter) && parsedCounter >= 0 ? parsedCounter : 0;
  return { action, counter };
}

export function buildHistoryUrl(
  pathname: string,
  kind: "query" | "hash",
  action: HistoryAction,
  counter: number,
): string {
  const sep = kind === "hash" ? "#" : "?";
  return `${pathname}${sep}action=${action}&counter=${counter}`;
}
