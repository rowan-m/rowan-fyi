export interface UserAgentBrand {
  brand: string;
  version: string;
}

export interface UserAgentDataLike {
  brands?: readonly UserAgentBrand[];
}

export type EvpDemoVariant = "classic" | "pqc" | "negotiation";

export interface BrowserSupportResult {
  browserLabel: string;
  supportLabel: string;
  supportClass: "ua-supported" | "ua-partial" | "ua-unsupported";
}

function parseChromeMajorVersion(userAgentData: UserAgentDataLike | undefined, userAgent: string): number | null {
  const brands = userAgentData?.brands;
  if (Array.isArray(brands) && brands.length > 0) {
    const isEdgeOrOpera = brands.some(
      ({ brand }) => brand === "Microsoft Edge" || brand === "Opera" || brand === "Opera GX",
    );
    if (isEdgeOrOpera) {
      return null;
    }
    const chromeBrand =
      brands.find(({ brand }) => brand === "Google Chrome") ?? brands.find(({ brand }) => brand === "Chromium");
    if (chromeBrand) {
      const parsed = Number.parseInt(chromeBrand.version, 10);
      return Number.isFinite(parsed) ? parsed : null;
    }
    return null;
  }

  if (/Edg|OPR/i.test(userAgent)) {
    return null;
  }
  const match = /Chrome\/(\d+)/i.exec(userAgent);
  if (!match) {
    return null;
  }
  const parsed = Number.parseInt(match[1], 10);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * Evaluates Chrome EVP feature support using `navigator.userAgentData?.brands` first
 * with a `navigator.userAgent` fallback, enforcing Chrome 162+ on the PQC header-negotiation
 * demo and Chrome 150+ on the classic / multi-field demos.
 */
export function detectChromeEvpSupport(
  userAgentData: UserAgentDataLike | undefined,
  userAgent: string,
  variant: EvpDemoVariant = "classic",
): BrowserSupportResult {
  const version = parseChromeMajorVersion(userAgentData, userAgent);
  if (version === null) {
    return {
      browserLabel: "an unsupported browser",
      supportLabel: "not supported",
      supportClass: "ua-unsupported",
    };
  }

  const browserLabel = `Chrome ${version}`;
  if (variant === "pqc" || variant === "negotiation") {
    if (version >= 162) {
      return { browserLabel, supportLabel: "supported", supportClass: "ua-supported" };
    }
    if (version === 161) {
      return {
        browserLabel,
        supportLabel: "partial (ML-DSA supported; Chrome 162+ needed for algorithm negotiation)",
        supportClass: "ua-partial",
      };
    }
    if (version >= 150) {
      return {
        browserLabel,
        supportLabel: "partial (classic EVP only; Chrome 161+ needed for ML-DSA, 162+ for algorithm negotiation)",
        supportClass: "ua-partial",
      };
    }
    return { browserLabel, supportLabel: "not supported", supportClass: "ua-unsupported" };
  }

  if (version >= 150) {
    return { browserLabel, supportLabel: "supported", supportClass: "ua-supported" };
  }
  return { browserLabel, supportLabel: "not supported", supportClass: "ua-unsupported" };
}

export function initEvpDemoClient(): void {
  const form = document.querySelector<HTMLFormElement>("form[data-evp-form]");
  const submitBtn = document.getElementById("submit-btn");

  if (form && submitBtn) {
    form.addEventListener("submit", () => {
      submitBtn.setAttribute("disabled", "true");
    });
    // Restoring from the back/forward cache replays the disabled button, so undo it.
    window.addEventListener("pageshow", () => submitBtn.removeAttribute("disabled"));
  }

  const statusEl = document.getElementById("ua-status");
  if (!statusEl) {
    return;
  }

  const rawVariant = statusEl.dataset.evpVariant;
  const variant: EvpDemoVariant = rawVariant === "pqc" || rawVariant === "negotiation" ? rawVariant : "classic";
  const nav = navigator as Navigator & { userAgentData?: UserAgentDataLike };
  const result = detectChromeEvpSupport(nav.userAgentData, navigator.userAgent, variant);

  statusEl.textContent = ` You're on ${result.browserLabel}: `;
  const strong = document.createElement("strong");
  strong.textContent = result.supportLabel;
  strong.className = result.supportClass;
  statusEl.append(strong, ".");
}
