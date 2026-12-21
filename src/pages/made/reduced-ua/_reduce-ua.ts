const UNIFIED_PLATFORM = new Map<string, string>([
  ["Lin", "Linux; Android 10; K"],
  ["Win", "Windows NT 10.0; Win64; x64"],
  ["Mac", "Macintosh; Intel Mac OS X 10_15_7"],
  ["X11; C", "X11; CrOS x86_64 14541.0.0"],
  ["X11; L", "X11; Linux x86_64"],
]);

const CHROME_UA_REGEX =
  /^Mozilla\/5\.0 \((?<fullplatform>(?<platform>Lin|Win|Mac|X11; C|X11; L)[^)]*)\) AppleWebKit\/537\.36 \(KHTML, like Gecko\) Chrome\/(?<major>\d+)\.(?<minor>[\d.]+)(?<mobile> Mobile)? Safari\/537\.36$/;

export interface ParsedChromeUa {
  fullPlatform: string;
  reducedPlatform: string;
  major: string;
  minor: string;
  mobile: string;
}

export interface ReducedUaResult {
  didReduce: "Yes" | "No";
  oldUA: string;
  newUA: string;
}

export function parseChromeUserAgent(userAgent: string | null): ParsedChromeUa | null {
  if (!userAgent) {
    return null;
  }

  const matched = CHROME_UA_REGEX.exec(userAgent);
  const groups = matched?.groups;
  if (!groups) {
    return null;
  }

  const reducedPlatform = UNIFIED_PLATFORM.get(groups.platform);
  if (!reducedPlatform || !groups.major || !groups.minor || !groups.fullplatform) {
    return null;
  }

  return {
    fullPlatform: groups.fullplatform,
    reducedPlatform,
    major: groups.major,
    minor: groups.minor,
    mobile: groups.mobile ?? "",
  };
}

export function reduceUserAgent(userAgent: string | null): ReducedUaResult {
  const oldUA = userAgent ?? "";
  const parsed = parseChromeUserAgent(oldUA);

  if (parsed) {
    const newUA = `Mozilla/5.0 (${parsed.reducedPlatform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${parsed.major}.0.0.0${parsed.mobile} Safari/537.36`;
    return {
      didReduce: "Yes",
      oldUA,
      newUA,
    };
  }

  return {
    didReduce: "No",
    oldUA,
    newUA: oldUA,
  };
}

export const REDUCED_UA_JS_SNIPPET = `const chromeUAs =
  /^Mozilla\\/5\\.0 \\((?<platform>Lin|Win|Mac|X11; C|X11; L)[^)]*\\) AppleWebKit\\/537\\.36 \\(KHTML, like Gecko\\) Chrome\\/(?<major>\\d+)\\.[\\d.]+(?<mobile> Mobile)? Safari\\/537\\.36$/;
const matched = chromeUAs.exec(navigator.userAgent);

if (matched?.groups) {
  const unifiedPlatform = {
    Lin: "Linux; Android 10; K",
    Win: "Windows NT 10.0; Win64; x64",
    Mac: "Macintosh; Intel Mac OS X 10_15_7",
    "X11; C": "X11; CrOS x86_64 14541.0.0",
    "X11; L": "X11; Linux x86_64",
  };
  const reducedUA =
    \`Mozilla/5.0 (\${unifiedPlatform[matched.groups.platform]}) \` +
    \`AppleWebKit/537.36 (KHTML, like Gecko) \` +
    \`Chrome/\${matched.groups.major}.0.0.0\${matched.groups.mobile ?? ""} Safari/537.36\`;

  Object.defineProperty(navigator, "userAgent", {
    value: reducedUA,
    writable: false,
    configurable: true,
  });
}`;
