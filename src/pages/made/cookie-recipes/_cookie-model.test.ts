import { describe, expect, test } from "vitest";
import { CookieModel, SEVEN_DAYS_MS } from "./_cookie-model";

describe("cookie-recipes CookieModel", () => {
  test("initializes Expires to 7 days after now (matching Max-Age=604800)", () => {
    const fixedNow = Date.UTC(2026, 0, 1, 0, 0, 0);
    const model = new CookieModel(undefined, fixedNow);
    expect(Date.parse(model.config.expires.value) - fixedNow).toBe(SEVEN_DAYS_MS);
  });

  test("enforces __Host- prefix constraints", () => {
    const model = new CookieModel();
    model.enableAttr("domain");
    model.setAttr("prefix", "__Host-");
    model.enableAttr("prefix");

    expect(model.config.secure.enabled).toBe(true);
    expect(model.config.path.enabled).toBe(true);
    expect(model.config.path.value).toBe("/");
    expect(model.config.domain.enabled).toBe(false);

    model.setAttr("path", "/admin");
    expect(model.config.prefix.enabled).toBe(false);
  });

  test("enforces Secure when SameSite=None and disables SameSite=None when Secure is removed", () => {
    const model = new CookieModel();
    model.setAttr("samesite", "None");
    model.enableAttr("samesite");
    expect(model.config.secure.enabled).toBe(true);

    model.disableAttr("secure");
    expect(model.config.samesite.enabled).toBe(false);
    expect(model.config.prefix.enabled).toBe(false);
  });
});
