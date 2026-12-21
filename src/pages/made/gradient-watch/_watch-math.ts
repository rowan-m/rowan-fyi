export interface WatchHands {
  hourPosition: number;
  minutePosition: number;
}

export function computeWatchHands(hour: number, minute: number): WatchHands {
  const safeHour = Number.isFinite(hour) ? hour : 0;
  const safeMinute = Number.isFinite(minute) ? minute : 0;
  const minutePosition = ((safeMinute % 60) + 60) % 60;
  const hourPosition = (((safeHour % 12) + 12) % 12) + minutePosition / 60;
  return { hourPosition, minutePosition };
}

export function parseTimeValue(raw: string): { hour: number; minute: number } | null {
  const match = /^(\d{1,2}):(\d{2})/.exec(raw.trim());
  if (!match) return null;
  const hour = Number.parseInt(match[1], 10);
  const minute = Number.parseInt(match[2], 10);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return null;
  return { hour, minute };
}
