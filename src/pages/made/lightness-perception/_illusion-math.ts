/**
 * Validates whether a given string is a valid 3-digit or 6-digit hex color.
 */
export function isValidHex(color: string): boolean {
  return /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(color.trim());
}

/**
 * Normalizes a valid 3-digit or 6-digit hex color to lowercase 6-digit `#rrggbb`
 * format (required by `<input type="color">`). Returns `null` if invalid.
 */
export function normalizeHex(color: string): string | null {
  const trimmed = color.trim();
  if (!isValidHex(trimmed)) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.length === 4) {
    return `#${lower[1]}${lower[1]}${lower[2]}${lower[2]}${lower[3]}${lower[3]}`;
  }
  return lower;
}
