export const DEFAULT_AD_PATH = "/made/heavy-ads/adserver-empty/";
export const PROXY_AD_PATH = "/made/heavy-ads/adserver-proxy/";
export const REPORT_BEACON_PATH = "/made/heavy-ads/";

export const ALLOWED_AD_PATHS: ReadonlySet<string> = new Set([
  DEFAULT_AD_PATH,
  "/made/heavy-ads/adserver-cpu/",
  "/made/heavy-ads/adserver-network/",
]);

export function resolveProxySiteUrl(rawSite: string | null): string | null {
  if (!rawSite) {
    return null;
  }

  try {
    const parsed = new URL(rawSite);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function resolveAdIframeSrc(search: string, loadedAt: number): string {
  const urlParams = new URLSearchParams(search);
  const requestedAd = urlParams.get("ad");
  if (requestedAd && ALLOWED_AD_PATHS.has(requestedAd)) {
    return `${requestedAd}?n=${loadedAt}`;
  }

  const safeSite = resolveProxySiteUrl(urlParams.get("site"));
  if (safeSite) {
    return `${PROXY_AD_PATH}?site=${encodeURIComponent(safeSite)}`;
  }

  return DEFAULT_AD_PATH;
}

interface InterventionReport {
  type?: string;
  url?: string;
  body?: unknown;
  toJSON?: () => unknown;
}

interface ReportingObserverInstance {
  observe(): void;
  takeRecords(): InterventionReport[];
}

interface ReportingObserverCtor {
  new (
    callback: (reports: InterventionReport[]) => void,
    options?: { buffered?: boolean; types?: string[] },
  ): ReportingObserverInstance;
}

export function sendInterventionReports(reports: readonly InterventionReport[]): void {
  for (const report of reports) {
    const serialized = JSON.stringify(report, null, 2);
    // Process the reports for your own logging; this demo sends the JSON to the parent for display
    window.parent.postMessage(serialized, window.location.origin);
    // Only use a beacon request to send reports, not a fetch or equivalent.
    // You can look at the Network Trace to see what appears in this beacon request.
    navigator.sendBeacon(REPORT_BEACON_PATH, new Blob([JSON.stringify(report)], { type: "application/json" }));
  }
}

export function setupInterventionReporting(): void {
  const ObserverCtor = (globalThis as { ReportingObserver?: ReportingObserverCtor }).ReportingObserver;
  if (typeof ObserverCtor !== "function") {
    return;
  }

  const observer = new ObserverCtor(
    (reports) => {
      sendInterventionReports(reports);
    },
    { buffered: true },
  );
  observer.observe();

  window.addEventListener("pagehide", () => {
    const reports = observer.takeRecords();
    sendInterventionReports(reports);
  });
}

/**
 * Pure-JS CPU-intensive mixing hash used by the Heavy CPU Ad demo (zero external CDN scripts).
 */
export function computeCpuBurnHash(input: string, rounds = 64): string {
  let h0 = 0x6a09e667;
  let h1 = 0xbb67ae85;
  let h2 = 0x3c6ef372;
  let h3 = 0xa54ff53a;

  for (let r = 0; r < rounds; r++) {
    for (let i = 0; i < input.length; i++) {
      const code = input.charCodeAt(i);
      h0 = Math.imul(h0 ^ code, 0x01000193) >>> 0;
      h1 = Math.imul(h1 ^ ((h0 >>> 13) | (h0 << 19)), 0x85ebca6b) >>> 0;
      h2 = Math.imul(h2 ^ ((h1 >>> 15) | (h1 << 17)), 0xc2b2ae35) >>> 0;
      h3 = (h3 + h0 + h1 + h2 + r) >>> 0;
    }
    h0 = (h0 ^ (h3 >>> 16)) >>> 0;
    h1 = (h1 ^ (h0 >>> 11)) >>> 0;
    h2 = (h2 ^ (h1 >>> 7)) >>> 0;
    h3 = (h3 ^ (h2 >>> 19)) >>> 0;
  }

  return [h0, h1, h2, h3].map((word) => word.toString(16).padStart(8, "0")).join("");
}
