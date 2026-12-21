export const UACH_HINTS = [
  "Sec-CH-UA",
  "Sec-CH-UA-Mobile",
  "Sec-CH-UA-Full-Version",
  "Sec-CH-UA-Full-Version-List",
  "Sec-CH-UA-Platform",
  "Sec-CH-UA-Platform-Version",
  "Sec-CH-UA-Arch",
  "Sec-CH-UA-Wow64",
  "Sec-CH-UA-Bitness",
  "Sec-CH-UA-Model",
  "CH-Save-Data",
  "Save-Data",
] as const;

const ALLOWED_UACH_HINTS: ReadonlySet<string> = new Set(UACH_HINTS);

export interface AcceptChBuildResult {
  acceptCh: string | null;
  displayHeader: string;
}

export function buildAcceptChHeader(
  searchParams: URLSearchParams,
  initialHints: readonly string[] = [],
): AcceptChBuildResult {
  if (searchParams.get("noheader") === "noheader") {
    return {
      acceptCh: null,
      displayHeader: "[not set]",
    };
  }

  const rawCh = searchParams.getAll("uach");
  const acceptCh = new Set<string>(initialHints);

  for (const uach of rawCh) {
    if (ALLOWED_UACH_HINTS.has(uach)) {
      acceptCh.add(uach);
    }
  }

  const mergedTokens = [...acceptCh].join(", ");
  return {
    acceptCh: mergedTokens,
    displayHeader: `Accept-CH: ${mergedTokens}`,
  };
}

export interface NavigatorUADataLike {
  brands: readonly { brand: string; version: string }[];
  mobile: boolean;
  platform: string;
  getHighEntropyValues(hints: readonly string[]): Promise<Record<string, unknown>>;
}

const UNSUPPORTED_MESSAGE = "Not supported in this browser (navigator.userAgentData is unavailable).";

export function populateUserAgentData(highEntropyHints: readonly string[]): void {
  const userAgentEl = document.querySelector<HTMLElement>(".user-agent");
  if (userAgentEl) {
    userAgentEl.textContent = navigator.userAgent;
  }

  const brandsEl = document.querySelector<HTMLElement>(".brands");
  const platformEl = document.querySelector<HTMLElement>(".platform");
  const mobileEl = document.querySelector<HTMLElement>(".mobile");
  const highEntropyEl = document.querySelector<HTMLElement>(".high-entropy");

  const uaData = (navigator as Navigator & { userAgentData?: NavigatorUADataLike }).userAgentData;
  if (!uaData) {
    if (brandsEl) brandsEl.textContent = UNSUPPORTED_MESSAGE;
    if (platformEl) platformEl.textContent = UNSUPPORTED_MESSAGE;
    if (mobileEl) mobileEl.textContent = UNSUPPORTED_MESSAGE;
    if (highEntropyEl) highEntropyEl.textContent = UNSUPPORTED_MESSAGE;
    return;
  }

  if (brandsEl) {
    brandsEl.textContent = JSON.stringify(uaData.brands, null, "  ");
  }
  if (platformEl) {
    platformEl.textContent = uaData.platform;
  }
  if (mobileEl) {
    mobileEl.textContent = uaData.mobile ? "true" : "false";
  }

  if (highEntropyEl) {
    uaData
      .getHighEntropyValues(highEntropyHints)
      .then((ua) => {
        highEntropyEl.textContent = JSON.stringify(ua, null, "  ");
      })
      .catch(() => {
        highEntropyEl.textContent = "Unable to retrieve high-entropy values.";
      });
  }
}
