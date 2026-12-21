import { describe, expect, it } from "vitest";
import { checkChromeHundred } from "./_chrome-version";

describe("is-chrome-100-yet UA matcher", () => {
  it("matches Desktop and Android Chrome 100+", () => {
    const desktop =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36";
    expect(checkChromeHundred(desktop)).toEqual({ isChrome: true, isHundredOrMore: true, major: 130 });

    const mobile =
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/99.0.4844.51 Mobile Safari/537.36";
    expect(checkChromeHundred(mobile)).toEqual({ isChrome: true, isHundredOrMore: false, major: 99 });
  });

  it("matches iOS Chrome (CriOS) across arbitrary Mobile build tokens", () => {
    const iosLegacy =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 15_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/100.0.4896.77 Mobile/15E148 Safari/604.1";
    expect(checkChromeHundred(iosLegacy)).toEqual({ isChrome: true, isHundredOrMore: true, major: 100 });

    const iosNewer =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0.6778.103 Mobile/22C152 Safari/604.1";
    expect(checkChromeHundred(iosNewer)).toEqual({ isChrome: true, isHundredOrMore: true, major: 131 });
  });

  it("rejects non-Chrome UAs", () => {
    const firefox = "Mozilla/5.0 (X11; Linux x86_64; rv:130.0) Gecko/20100101 Firefox/130.0";
    expect(checkChromeHundred(firefox)).toEqual({ isChrome: false, isHundredOrMore: false, major: null });
  });
});
