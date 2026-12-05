import crypto from "node:crypto";
import type { JWK } from "jose";

// NOTE: this is a static demo for educational purposes only.
// In a real application, you should generate and manage your keys securely.
export const PROVIDER_SIGNING_ALGS = ["Ed25519", "ES256", "RS256"] as const;
export type ProviderSigningAlg = (typeof PROVIDER_SIGNING_ALGS)[number];
export type AcceptedProviderSigningAlg = ProviderSigningAlg | "EdDSA";

export const PUBLIC_KEY_JWK = {
  kty: "OKP",
  crv: "Ed25519",
  x: "bovaHIXvLOKA9ZKRpZfovzLmG-HbUFD1ec-GOjldpRs",
  kid: "demo-key-2026",
};

// Demo only: store private keys securely in production; shown inline here for simplicity.
export const PRIVATE_KEY_JWK = {
  ...PUBLIC_KEY_JWK,
  d: "3cEjEXWv4ott4mGhyoOKLWVH_hsw7g_bYpX8whgedMQ",
};

export const ES256_PUBLIC_KEY_JWK = {
  kty: "EC",
  crv: "P-256",
  alg: "ES256",
  x: "PnuPy3HLpe3fyGoHT_1cTDxRDWKuSpDT5Eedgdwox14",
  y: "3PGe7Wviij-GmGAV9nmJfr-zM7yqP25UAxgOPzsg29Q",
  kid: "demo-key-es256-2026",
};

// Demo only: store private keys securely in production; shown inline here for simplicity.
export const ES256_PRIVATE_KEY_JWK = {
  ...ES256_PUBLIC_KEY_JWK,
  d: "BIi8pvjU_enWndpluP4l1nM4JFdLrr9eU0EvQ3-zRLg",
};

export const RS256_PUBLIC_KEY_JWK = {
  kty: "RSA",
  alg: "RS256",
  n: "lmYsW6BCFg65OFakE0BaAAw2gDdA4v3n1Kzev_nJ4TC-21sI7YaPfm0Ljc0LQfMUiCj1PpPxHaCI33EWZosaxPjz-a_Pf1MamwdtR8J-70LHL8VyCC4bmcKS1i0MD3LAA1fvyTNnurlquAlOCf9zzCoPefU07sR4Bven_azxiiG2GVGQ-kZsc-IhU6eaMp0Ls0ake_R6m3S2zcj_rJL0FFFO6pzQBmqYdLpX0iVnF_RWifrBzqm6m2ICXVtdei9-aXA_os7L7y3Y3qW0ysna91Vvd8-Mtf5xz5EIvY-XclxNPmBcdbrPNlnr9bvdSkzRZlGO2mdSivJ29fDlN5b7-w",
  e: "AQAB",
  kid: "demo-key-rs256-2026",
};

// Demo only: store private keys securely in production; shown inline here for simplicity.
export const RS256_PRIVATE_KEY_JWK = {
  ...RS256_PUBLIC_KEY_JWK,
  d: "MZwDPrf2hJMXuoMtvOHprgFZSuKu5xEMkwTwts9crYioM-_r2nmbxH6QpJYBhB_74kvsVVd0Xarx6w5A7tMsodNimrZI0f1mFcQV4mk_-IkE7feJfTRES2w4hig2xbO6rX-oqyvnJ9r4XjtHgBnApxQqpbZh3u50jwvK4GzXAZJKm2zHewQdp_2wF03axKlt14pxrXrNv2JOumLRB1rBfWyoJMYXzCAYG95d39hYDLDIAYBWSYtYPy_JGGsS2-a69zrLoGmfTAh_m5CuMlrIcSTqf6YI2COBF9qobQ6CkelZLP0GcUD6j3q3zI29n1Wgz0KjwWaqWHxAnWqkEytwVQ",
  p: "ysfIQ0Dq2fFfT0gNl9PjyBRcMq7AXa61Vyb1SR0DyBiM25K6_zo6kYfA2BapItaWm-9GcyHKWVMdao389ZuiKr8vBQXG7J4qEFplPiAS-NBNwNICk7GaJT_NeMUHvcqUwJCiC85aZLK4xaJZTPyHeLqUSS-IBB6Qwts9dcrPhR8",
  q: "vd8L913nnGKOeOijUoSp-EZWl2PKOQY1L1zRe1v7nPrrPreVHk77D031AgMwDRT0KKasO8C08JjQC0mSrJcbTiKcSSi-JVgEFulek0b_NNwR-LDLurgKZtjefolWqvZZEO9Y3oJIHK5yos1pv_ZKBnsiJnTrfrnk3HwBdsf88aU",
  dp: "N_9nrDrXIAxp14j8R_s5od0NgOmFMdm3NjQJ9IDQtIcjDte8UBMSbXHhrUrEtlwwByvSdqTULkqniu9e9axe4hMdtvNbdahP0WhFIRzWYGOVtTPJhmO7P6IY6crvUlgJMAxA06XOjJRWNi2ZH4t1Fb_ghz1bAFg4fbbxh__Twt0",
  dq: "mxLO3SwO_ITqRAoNSlob0DDyjBbulQBi89nlJdGMgTvWYpTh760mE-vhzdD4r9aLS6BFT1Am99J3KKDgcKHBpWFTL9Vc53cpb-UOX08_JNcQvoL3AftKU5GQttxIsr0dJV22wZS6fOJlsl3-ns_yybRLwgkARbJiH0oQkAjqqBk",
  qi: "TrCGuOqpY1wo6lJ9C3t-nZ_GRpxWRV2ZA_YGsoivOH9hXQlQhb8MA4VNQKMOZ3JfKiSagKX__rF-JkgurDi0Stm1OLLrvYWjq66HIJq6opyPA6AmiNAT39Aqe7gWAS3ExY9gtrYZdIIZ07fvp7afLq0jQMmizQJi5SZiLWueqXQ",
};

export const PUBLIC_JWKS: Array<JWK & { kid: string }> = [PUBLIC_KEY_JWK, ES256_PUBLIC_KEY_JWK, RS256_PUBLIC_KEY_JWK];

export function shuffleSigningAlgorithms(
  algs: readonly ProviderSigningAlg[] = PROVIDER_SIGNING_ALGS,
): ProviderSigningAlg[] {
  const remaining = [...algs];
  const shuffled: ProviderSigningAlg[] = [];
  while (remaining.length > 0) {
    const [picked] = remaining.splice(crypto.randomInt(remaining.length), 1);
    shuffled.push(picked);
  }
  return shuffled;
}

export function pickRandomSigningAlgorithm(
  algs: readonly ProviderSigningAlg[] = PROVIDER_SIGNING_ALGS,
): ProviderSigningAlg {
  return algs.at(crypto.randomInt(algs.length)) ?? "Ed25519";
}

export interface SigningKeySelection {
  signingAlg: AcceptedProviderSigningAlg;
  kid: string;
  privateKeyJwk: JWK;
  publicKeyJwk: JWK;
}

export function getSigningKeyForAlgorithm(requestedAlg?: string): SigningKeySelection {
  const resolvedAlg = requestedAlg ?? pickRandomSigningAlgorithm();
  switch (resolvedAlg) {
    case "Ed25519":
      return {
        signingAlg: "Ed25519",
        kid: PUBLIC_KEY_JWK.kid,
        privateKeyJwk: PRIVATE_KEY_JWK,
        publicKeyJwk: PUBLIC_KEY_JWK,
      };
    case "EdDSA":
      return {
        signingAlg: "EdDSA",
        kid: PUBLIC_KEY_JWK.kid,
        privateKeyJwk: PRIVATE_KEY_JWK,
        publicKeyJwk: PUBLIC_KEY_JWK,
      };
    case "ES256":
      return {
        signingAlg: "ES256",
        kid: ES256_PUBLIC_KEY_JWK.kid,
        privateKeyJwk: ES256_PRIVATE_KEY_JWK,
        publicKeyJwk: ES256_PUBLIC_KEY_JWK,
      };
    case "RS256":
      return {
        signingAlg: "RS256",
        kid: RS256_PUBLIC_KEY_JWK.kid,
        privateKeyJwk: RS256_PRIVATE_KEY_JWK,
        publicKeyJwk: RS256_PUBLIC_KEY_JWK,
      };
    default:
      return getSigningKeyForAlgorithm(pickRandomSigningAlgorithm());
  }
}
