export type CookieAttrKey =
  "prefix" | "name" | "value" | "secure" | "domain" | "path" | "httponly" | "samesite" | "maxage" | "expires";

export interface CookieAttrState {
  name: string;
  value: string;
  enabled: boolean;
}

export type CookieConfig = Record<CookieAttrKey, CookieAttrState>;

export const SEVEN_DAYS_MS = 604_800_000;

export function createDefaultCookieConfig(nowMs = Date.now()): CookieConfig {
  return {
    prefix: { name: "prefix", value: "__Host-", enabled: false },
    name: { name: "name", value: "ckname", enabled: true },
    value: { name: "value", value: "ckvalue", enabled: true },
    secure: { name: "Secure", value: "Secure", enabled: false },
    domain: { name: "Domain", value: "", enabled: false },
    path: { name: "Path", value: "/", enabled: false },
    httponly: { name: "HttpOnly", value: "HttpOnly", enabled: false },
    samesite: { name: "SameSite", value: "Lax", enabled: false },
    maxage: { name: "Max-Age", value: "604800", enabled: false },
    expires: { name: "Expires", value: new Date(nowMs + SEVEN_DAYS_MS).toUTCString(), enabled: false },
  };
}

export class CookieModel {
  config: CookieConfig;

  constructor(config?: CookieConfig, nowMs = Date.now()) {
    this.config = config ?? createDefaultCookieConfig(nowMs);
  }

  setAttr(key: CookieAttrKey, value: string): void {
    this.config[key].value = value;
    if (this.config[key].enabled) {
      this.validateEnabled(key);
    } else {
      this.validateDisabled(key);
    }
  }

  enableAttr(key: CookieAttrKey): void {
    this.config[key].enabled = true;
    this.validateEnabled(key);
  }

  disableAttr(key: CookieAttrKey): void {
    this.config[key].enabled = false;
    this.validateDisabled(key);
  }

  toggleAttr(key: CookieAttrKey): void {
    if (this.config[key].enabled) {
      this.disableAttr(key);
    } else {
      this.enableAttr(key);
    }
  }

  private validateEnabled(key: CookieAttrKey): void {
    switch (key) {
      case "prefix":
        if (this.config.prefix.value === "__Host-") {
          this.config.secure.value = "Secure";
          this.config.secure.enabled = true;
          this.config.path.value = "/";
          this.config.path.enabled = true;
          this.config.domain.enabled = false;
        } else if (this.config.prefix.value === "__Secure-") {
          this.config.secure.value = "Secure";
          this.config.secure.enabled = true;
        }
        break;
      case "samesite":
        if (this.config.samesite.value === "None") {
          this.config.secure.value = "Secure";
          this.config.secure.enabled = true;
        }
        break;
      case "path":
        if (this.config.path.value !== "/" && this.config.prefix.value === "__Host-") {
          this.config.prefix.enabled = false;
        }
        break;
      case "domain":
        if (this.config.prefix.value === "__Host-") {
          this.config.prefix.enabled = false;
        }
        break;
      default:
        break;
    }
  }

  private validateDisabled(key: CookieAttrKey): void {
    switch (key) {
      case "secure":
        this.config.prefix.enabled = false;
        if (this.config.samesite.value === "None") {
          this.config.samesite.enabled = false;
        }
        break;
      case "path":
        if (this.config.prefix.value === "__Host-") {
          this.config.prefix.enabled = false;
        }
        break;
      default:
        break;
    }
  }
}

export function isCookieAttrKey(value: string): value is CookieAttrKey {
  return ["prefix", "name", "value", "secure", "domain", "path", "httponly", "samesite", "maxage", "expires"].includes(
    value,
  );
}
