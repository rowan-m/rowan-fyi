const CHROME_UA_PATTERN =
  /^Mozilla\/5\.0 \([^)]+\) AppleWebKit\/[\d.]+ \(KHTML, like Gecko\) C(?:hrome|riOS)\/(?<major>\d+)\.[\d.]+(?: Mobile(?:\/[A-Z0-9]+)?)? Safari\/[\d.]+$/;

export interface ChromeHundredResult {
  isChrome: boolean;
  isHundredOrMore: boolean;
  major: number | null;
}

export function checkChromeHundred(userAgent: string): ChromeHundredResult {
  const matched = CHROME_UA_PATTERN.exec(userAgent);
  const rawMajor = matched?.groups?.major;
  if (!rawMajor) {
    return { isChrome: false, isHundredOrMore: false, major: null };
  }
  const major = Number.parseInt(rawMajor, 10);
  return {
    isChrome: true,
    isHundredOrMore: major >= 100,
    major,
  };
}
