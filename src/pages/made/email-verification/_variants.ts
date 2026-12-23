import { ALLOWED_ASYMMETRIC_ALGS, PQC_ACCEPTED_ALGS_HEADER_VALUE, PQC_ALLOWED_ALGS } from "./_verifier";

export type EvpVerifierSlug =
  "classic" | "pqc" | "meta" | "meta-override" | "mldsa-only" | "classical" | "hidden-attr" | "fail-closed";

export type EvpDynamicVariantSlug = Exclude<EvpVerifierSlug, "classic" | "pqc">;

export interface EvpVerifierVariantConfig {
  slug: EvpVerifierSlug;
  href: string;
  navLabel: string;
  pageTitle: string;
  pageDescription: string;
  pubDate: string;
  heading: string;
  subtitle: string;
  browserMode: "classic" | "negotiation";
  nonceCookieName: string;
  allowedAlgs: readonly string[];
  acceptedAlgsHeaderValue?: string;
  /** Emits `<meta http-equiv="Email-Verification-Accepted-Alg-Values" content={...}>` in `<head>` when defined (including `""`). */
  acceptedAlgsMetaContent?: string;
  /** Uses boolean `<input hidden>` instead of `<input type="hidden">` to test WICG#57. */
  tokenInputMode: "type-hidden" | "hidden-attr";
  verifiesSummary: string;
  expectedOutcome: string;
  missingTokenMessage: string;
  errorLogPrefix: string;
  githubUrl: string;
}

const MLDSA_ONLY_ALGS = ["ML-DSA-44", "ML-DSA-65"] as const;
const CLASSICAL_NEGOTIATED_ALGS = ["RS256", "ES256", "Ed25519"] as const;
const CLASSICAL_ALLOWED_ALGS = [...CLASSICAL_NEGOTIATED_ALGS, "EdDSA"] as const;

const MLDSA_ONLY_VALUE = MLDSA_ONLY_ALGS.join(", ");
const CLASSICAL_VALUE = CLASSICAL_NEGOTIATED_ALGS.join(", ");

const NEGOTIATION_MISSING_TOKEN_MESSAGE =
  "No verification token was sent by the browser. Check the DevTools Issues panel for more information. Likely " +
  "causes: the email provider does not advertise a matching algorithm (for example, legacy EdDSA only on Chrome " +
  "162+), you typed the address instead of selecting it via Autofill, you are not signed in to the email " +
  "provider, or you submitted before issuance finished. A real site should fall back to alternatives here, e.g. " +
  "magic link or OTP in email.";

export const EVP_VERIFIER_VARIANTS: readonly EvpVerifierVariantConfig[] = [
  {
    slug: "classic",
    href: "/made/email-verification/",
    navLabel: "Classic (no header)",
    pageTitle: "Relying party - Email Verification Protocol (EVP) demo",
    pageDescription:
      "Demo of an Email Verification Protocol (EVP) Relying Party omitting the algorithm negotiation header",
    pubDate: "2026-06-18",
    heading: "Relying party - Email Verification demo",
    subtitle: "Omits the algorithm negotiation header and meta tag; verifies ML-DSA and classical tokens.",
    browserMode: "classic",
    nonceCookieName: "evp_rp_nonce",
    allowedAlgs: ALLOWED_ASYMMETRIC_ALGS,
    tokenInputMode: "type-hidden",
    verifiesSummary: "Verifies ML-DSA-44, ML-DSA-65, ML-DSA-87, and classical algorithms.",
    expectedOutcome:
      "Uses Chrome's default preference order (ML-DSA-44 first in Chrome 161+) and preserves legacy EdDSA fallback.",
    missingTokenMessage:
      "No verification token was sent by the browser. Check the DevTools Issues panel for more information. Likely " +
      "causes: you typed the address instead of selecting it via Autofill, you are not signed in to the email " +
      "provider, you submitted before the browser finished asking it, or the API is not active on this page. A real " +
      "site should fall back to alternatives here, e.g. magic link or OTP in email.",
    errorLogPrefix: "Verification error",
    githubUrl: "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/email-verification",
  },
  {
    slug: "pqc",
    href: "/made/email-verification/pqc/",
    navLabel: "HTTP header",
    pageTitle: "Post-quantum relying party (HTTP header) - Email Verification Protocol (EVP) demo",
    pageDescription:
      "Demo of an Email Verification Protocol (EVP) Relying Party advertising ML-DSA-44, ML-DSA-65, RS256, ES256, and Ed25519 via Email-Verification-Accepted-Alg-Values HTTP header",
    pubDate: "2026-12-17",
    heading: "Post-quantum relying party - Email Verification demo",
    subtitle: "Advertises ML-DSA and classical fallbacks via HTTP response header.",
    browserMode: "negotiation",
    nonceCookieName: "evp_rp_pqc_nonce",
    allowedAlgs: PQC_ALLOWED_ALGS,
    acceptedAlgsHeaderValue: PQC_ACCEPTED_ALGS_HEADER_VALUE,
    tokenInputMode: "type-hidden",
    verifiesSummary: "Verifies ML-DSA-44, ML-DSA-65, and classical fallbacks.",
    expectedOutcome:
      "Negotiates ML-DSA-44 with demo@rowan.fyi in Chrome 162+ and drops Chrome's legacy EdDSA fallback.",
    missingTokenMessage: NEGOTIATION_MISSING_TOKEN_MESSAGE,
    errorLogPrefix: "PQC verification error",
    githubUrl: "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/email-verification/pqc",
  },
  {
    slug: "meta",
    href: "/made/email-verification/meta/",
    navLabel: "<meta> tag",
    pageTitle: "Post-quantum relying party (<meta> tag) - Email Verification Protocol (EVP) demo",
    pageDescription:
      'Demo of an Email Verification Protocol (EVP) Relying Party advertising accepted algorithms via <meta http-equiv="Email-Verification-Accepted-Alg-Values"> in <head>',
    pubDate: "2026-12-23",
    heading: "Post-quantum relying party (<meta> tag) - Email Verification demo",
    subtitle: "Advertises ML-DSA and classical fallbacks via a <head> <meta http-equiv> tag (no HTTP header).",
    browserMode: "negotiation",
    nonceCookieName: "evp_rp_meta_nonce",
    allowedAlgs: PQC_ALLOWED_ALGS,
    acceptedAlgsMetaContent: PQC_ACCEPTED_ALGS_HEADER_VALUE,
    tokenInputMode: "type-hidden",
    verifiesSummary: "Verifies ML-DSA-44, ML-DSA-65, and classical fallbacks.",
    expectedOutcome:
      "Tests Chrome 162+ <head> <meta http-equiv> negotiation without an HTTP header; negotiates ML-DSA-44 with demo@rowan.fyi.",
    missingTokenMessage: NEGOTIATION_MISSING_TOKEN_MESSAGE,
    errorLogPrefix: "PQC meta verification error",
    githubUrl: "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/email-verification",
  },
  {
    slug: "meta-override",
    href: "/made/email-verification/meta-override/",
    navLabel: "<meta> override",
    pageTitle: "<meta> overrides HTTP header - Email Verification Protocol (EVP) demo",
    pageDescription:
      'Demo verifying that <meta http-equiv="Email-Verification-Accepted-Alg-Values"> in <head> overrides the HTTP response header in Chrome 162+',
    pubDate: "2026-12-23",
    heading: "<meta> overrides HTTP header - Email Verification demo",
    subtitle: "Sends a classical-only HTTP header overridden by an ML-DSA-only <head> <meta> tag.",
    browserMode: "negotiation",
    nonceCookieName: "evp_rp_meta_override_nonce",
    allowedAlgs: MLDSA_ONLY_ALGS,
    acceptedAlgsHeaderValue: CLASSICAL_VALUE,
    acceptedAlgsMetaContent: MLDSA_ONLY_VALUE,
    tokenInputMode: "type-hidden",
    verifiesSummary: "Server strictly enforces ML-DSA-44 or ML-DSA-65 only (rejects classical tokens).",
    expectedOutcome:
      "In Chrome 162+, the <meta> tag overrides the classical HTTP header and negotiates ML-DSA-44 with demo@rowan.fyi.",
    missingTokenMessage: NEGOTIATION_MISSING_TOKEN_MESSAGE,
    errorLogPrefix: "Meta override verification error",
    githubUrl: "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/email-verification",
  },
  {
    slug: "mldsa-only",
    href: "/made/email-verification/mldsa-only/",
    navLabel: "ML-DSA only",
    pageTitle: "ML-DSA only relying party - Email Verification Protocol (EVP) demo",
    pageDescription:
      "Demo of an Email Verification Protocol (EVP) Relying Party accepting only post-quantum ML-DSA-44 and ML-DSA-65 tokens",
    pubDate: "2026-12-23",
    heading: "ML-DSA only relying party - Email Verification demo",
    subtitle: "Accepts only ML-DSA-44 and ML-DSA-65 via HTTP header and server policy (no classical fallback).",
    browserMode: "negotiation",
    nonceCookieName: "evp_rp_mldsa_only_nonce",
    allowedAlgs: MLDSA_ONLY_ALGS,
    acceptedAlgsHeaderValue: MLDSA_ONLY_VALUE,
    tokenInputMode: "type-hidden",
    verifiesSummary: "Server strictly enforces ML-DSA-44 or ML-DSA-65 only.",
    expectedOutcome:
      "Succeeds with ML-DSA-44 against demo@rowan.fyi; classical-only providers return no token in Chrome 162+.",
    missingTokenMessage: NEGOTIATION_MISSING_TOKEN_MESSAGE,
    errorLogPrefix: "ML-DSA only verification error",
    githubUrl: "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/email-verification",
  },
  {
    slug: "classical",
    href: "/made/email-verification/classical/",
    navLabel: "Classical only",
    pageTitle: "Classical algorithms only relying party - Email Verification Protocol (EVP) demo",
    pageDescription:
      "Demo of an Email Verification Protocol (EVP) Relying Party requesting classical signing algorithms (RS256, ES256, Ed25519) via HTTP header",
    pubDate: "2026-12-23",
    heading: "Classical only relying party - Email Verification demo",
    subtitle: "Requests RS256, ES256, and Ed25519 via HTTP header, excluding ML-DSA.",
    browserMode: "negotiation",
    nonceCookieName: "evp_rp_classical_nonce",
    allowedAlgs: CLASSICAL_ALLOWED_ALGS,
    acceptedAlgsHeaderValue: CLASSICAL_VALUE,
    tokenInputMode: "type-hidden",
    verifiesSummary: "Server accepts RS256, ES256, Ed25519, and EdDSA only (rejects ML-DSA).",
    expectedOutcome:
      "In Chrome 162+, negotiates RS256 (highest-priority classical match) with demo@rowan.fyi despite ML-DSA support.",
    missingTokenMessage: NEGOTIATION_MISSING_TOKEN_MESSAGE,
    errorLogPrefix: "Classical verification error",
    githubUrl: "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/email-verification",
  },
  {
    slug: "hidden-attr",
    href: "/made/email-verification/hidden-attr/",
    navLabel: "hidden attribute",
    pageTitle: "Boolean hidden attribute - Email Verification Protocol (EVP) demo",
    pageDescription: 'Demo testing an EVP token input using the HTML boolean hidden attribute instead of type="hidden"',
    pubDate: "2026-12-23",
    heading: "Boolean hidden attribute - Email Verification demo",
    subtitle: 'Uses <input hidden autocomplete="email-verification-token"> instead of type="hidden".',
    browserMode: "negotiation",
    nonceCookieName: "evp_rp_hidden_attr_nonce",
    allowedAlgs: PQC_ALLOWED_ALGS,
    acceptedAlgsHeaderValue: PQC_ACCEPTED_ALGS_HEADER_VALUE,
    tokenInputMode: "hidden-attr",
    verifiesSummary: "Verifies ML-DSA-44, ML-DSA-65, and classical fallbacks.",
    expectedOutcome:
      "Verifies Chrome populates a hidden-attribute token field (WICG#57) and negotiates ML-DSA-44 with demo@rowan.fyi.",
    missingTokenMessage: NEGOTIATION_MISSING_TOKEN_MESSAGE,
    errorLogPrefix: "Hidden attribute verification error",
    githubUrl: "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/email-verification",
  },
  {
    slug: "fail-closed",
    href: "/made/email-verification/fail-closed/",
    navLabel: "Fail closed",
    pageTitle: "Fail-closed empty <meta> - Email Verification Protocol (EVP) demo",
    pageDescription:
      'Demo verifying that an empty <meta http-equiv="Email-Verification-Accepted-Alg-Values" content=""> fails closed in Chrome 162+ instead of falling back to the HTTP header',
    pubDate: "2026-12-23",
    heading: "Fail-closed empty <meta> - Email Verification demo",
    subtitle: "Sends a valid HTTP header overridden by an empty <head> <meta> tag to test fail-closed behavior.",
    browserMode: "negotiation",
    nonceCookieName: "evp_rp_fail_closed_nonce",
    allowedAlgs: PQC_ALLOWED_ALGS,
    acceptedAlgsHeaderValue: PQC_ACCEPTED_ALGS_HEADER_VALUE,
    acceptedAlgsMetaContent: "",
    tokenInputMode: "type-hidden",
    verifiesSummary: "Expected to receive no token in Chrome 162+.",
    expectedOutcome:
      "In Chrome 162+, the empty <meta> overrides the valid HTTP header, fails closed without contacting the issuer, and logs an unsupported signing algorithm issue in DevTools Issues.",
    missingTokenMessage:
      "No verification token was sent by the browser — this is the expected fail-closed result on Chrome 162+ " +
      'because the empty <meta http-equiv="Email-Verification-Accepted-Alg-Values" content=""> tag overrides the ' +
      "HTTP header and disables verification. Check DevTools Issues for the logged warning.",
    errorLogPrefix: "Fail-closed verification error",
    githubUrl: "https://github.com/rowan-m/rowan-fyi/tree/main/src/pages/made/email-verification",
  },
];

export const EVP_VARIANT_BY_SLUG: ReadonlyMap<string, EvpVerifierVariantConfig> = new Map(
  EVP_VERIFIER_VARIANTS.map((variant) => [variant.slug, variant]),
);

export const EVP_NAV_LINKS: ReadonlyArray<{ slug: string; href: string; label: string }> = [
  ...EVP_VERIFIER_VARIANTS.map(({ slug, href, navLabel }) => ({ slug, href, label: navLabel })),
  { slug: "address", href: "/made/email-verification/address/", label: "Multi-field form" },
];

export function getEvpVariant(slug: EvpVerifierSlug): EvpVerifierVariantConfig {
  const variant = EVP_VARIANT_BY_SLUG.get(slug);
  if (!variant) {
    throw new Error(`Unknown EVP verifier variant: ${slug}`);
  }
  return variant;
}

export function getDynamicEvpVariant(slug: string | undefined): EvpVerifierVariantConfig | null {
  if (!slug || slug === "classic" || slug === "pqc") {
    return null;
  }
  return EVP_VARIANT_BY_SLUG.get(slug) ?? null;
}
