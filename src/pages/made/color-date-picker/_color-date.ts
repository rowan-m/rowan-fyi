export const START_YEAR = 1900;
export const END_YEAR = 2100;

const START_DATE = new Date(`${START_YEAR}-01-01T00:00:00Z`);
const END_DATE = new Date(`${END_YEAR}-12-31T23:59:59Z`);
const MS_PER_DAY = 1000 * 60 * 60 * 24;
const TOTAL_DAYS = Math.floor((END_DATE.getTime() - START_DATE.getTime()) / MS_PER_DAY);

export function decodeHexToDate(hex: string): Date {
  const hexAsInt = Number.parseInt(hex.substring(1), 16);
  const safeInt = Number.isFinite(hexAsInt) ? Math.abs(hexAsInt) : 0;
  const dayOffset = safeInt % TOTAL_DAYS;

  // Start epoch at Jan 1, 1900 and add the calculated offset.
  const date = new Date(START_DATE.getTime());
  date.setUTCDate(date.getUTCDate() + dayOffset);
  return date;
}

export function encodeDateToHex(date: Date): string | null {
  const year = date.getUTCFullYear();
  if (year < START_YEAR || year > END_YEAR) {
    return null;
  }

  const dayOffset = Math.floor((date.getTime() - START_DATE.getTime()) / MS_PER_DAY);
  const hexString = dayOffset.toString(16).padStart(6, "0");
  return `#${hexString}`;
}
