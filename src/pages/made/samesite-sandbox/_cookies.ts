export const ALLOWED_SANDBOX_COOKIE_NAMES: ReadonlySet<string> = new Set([
  "ck00",
  "ck01",
  "ck02",
  "ck03",
  "ck04",
  "ck05",
]);

export const SAMESITE_SANDBOX_COOKIES = [
  "ck03=vl03; Path=/made/samesite-sandbox/; SameSite=InvalidValue",
  "ck00=vl00; Path=/made/samesite-sandbox/",
  "ck01=vl01; Path=/made/samesite-sandbox/; Secure; SameSite=None",
  "ck02=vl02; Path=/made/samesite-sandbox/; SameSite=None",
  "ck04=vl04; Path=/made/samesite-sandbox/; SameSite=Lax",
  "ck05=vl05; Path=/made/samesite-sandbox/; SameSite=Strict",
] as const;

export function parseCookieHeader(cookieHeader: string | null): Record<string, string> {
  if (!cookieHeader) {
    return {};
  }

  const entries: [string, string][] = [];
  for (const part of cookieHeader.split(";")) {
    const eqIdx = part.indexOf("=");
    if (eqIdx === -1) {
      continue;
    }
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        entries.push([key, decodeURIComponent(rawVal)]);
      } catch {
        entries.push([key, rawVal]);
      }
    }
  }

  return Object.fromEntries(entries);
}

export function filterSandboxCookies(cookies: Record<string, string>): Record<string, string> {
  const filtered: [string, string][] = [];
  for (const [name, value] of Object.entries(cookies)) {
    if (ALLOWED_SANDBOX_COOKIE_NAMES.has(name)) {
      filtered.push([name, value]);
    }
  }
  return Object.fromEntries(filtered);
}
