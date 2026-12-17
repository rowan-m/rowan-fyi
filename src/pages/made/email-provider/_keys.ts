import crypto from "node:crypto";
import type { JWK } from "jose";

// NOTE: this is a static demo for educational purposes only.
// In a real application, you should generate and manage your keys securely.
export const PROVIDER_SIGNING_ALGS = ["ML-DSA-44", "RS256", "ES256", "Ed25519"] as const;
export const PQC_PROVIDER_SIGNING_ALGS = ["ML-DSA-44"] as const;
export const CLASSICAL_PROVIDER_SIGNING_ALGS = ["RS256", "ES256", "Ed25519"] as const;
export type ProviderSigningAlg = (typeof PROVIDER_SIGNING_ALGS)[number];
export type AcceptedProviderSigningAlg = ProviderSigningAlg | "EdDSA";

export const ISSUER_ALGS_COOKIE = "evp_issuer_algs";
export const ISSUER_ALG_MODES = ["all", "pqc", "classical"] as const;
export type IssuerAlgMode = (typeof ISSUER_ALG_MODES)[number];

export function parseIssuerAlgMode(raw: string | undefined): IssuerAlgMode {
  if (raw === "pqc" || raw === "classical") {
    return raw;
  }
  return "all";
}

export function getSigningAlgsForMode(mode: IssuerAlgMode): readonly ProviderSigningAlg[] {
  switch (mode) {
    case "pqc":
      return PQC_PROVIDER_SIGNING_ALGS;
    case "classical":
      return CLASSICAL_PROVIDER_SIGNING_ALGS;
    case "all":
    default:
      return PROVIDER_SIGNING_ALGS;
  }
}

export const MLDSA44_PUBLIC_KEY_JWK = {
  kty: "AKP",
  alg: "ML-DSA-44",
  pub: "4fet0QcMQihONfkKeuEZSLdznvYPBQRmMsHLN9VY7wQodBCwKQOmWvZm6iYncbWy0yGMVs9Ug3nyPnf9mOpSGdBZxhnISpLSq6F7S4vHsXww1MkP0npgkCerAfp4sZ74QiB8UpXYJ1gUzfVSuPHg-ysljyShVHokgTR-xJ1zkCB-i_DaBRMS5oFD9PVPRxhgRDKMu4eCwkd8QN_Wd6syMwPWTKPeNadJQCNrg7zFJrsBXrKlP4kY_oTcz1RAzaOKwT44VtoDEWdP-gMJoP8Dyxpdui4s6f-5npEAiVq8udaOgmGv0tkH_0oX_zbswaKa-2noyyAltWOr9mi84HROoELu68UxiCjmhijykrGfjgq1sH-NGgRs3_SjMspV3zNJOB-3KvPKQv4GEN0yV_McLs2qqMed8suN_asXq4ooUA1KUMRMmAbdXFz_wrRl98r8nWaOZMKcHYjW2j28y1lXIcYKJZbTUqPbPMATaWmCC88ogi4DlS4S1LdEGfVhfCA2EL3LJVL9vD9_BzPnXix5c_tSvL_5UOfyjWgb0LwSJF08KgKyn_XJDV-i6MSqG3q56QHoJMcFilRQGrfwVR-YnhbiU2aNoX8m-gDJmQ-ByizfgnwivJaftE1_7vxzHVhXL7cTxMkAKkU8bcsG2dCqLsg0X7e79_JN9am-npkbmmxXFth6PN2ciQyyzqDw2mHQF5tTRd5V9CVlLT7IcfOqSZqwgZc45BKFCpxvxX2UCPfJ_PBxIhW5qBz3RgDIhALhSYSxJoMbkJwZvnany89iMeR0fZ41M4NJg1cKvhfZbaN3AmjR3jWu9NM8FoFnV7OKKw1pEn33eeDqsCOMCNvsnRKX3i1QN76QHnQl573tpaxVo4-J7k7kPbddwJX2HV6osOQafQQ_Wm5oFjkuwM8QeFXzJJzBWAPj9J2j_loC9VNP8yl9SuZC1JaPM0O3FvkbNlGMvyktHEpKW-4bUBwdfEyG-HPngmgef-Yzb2VD2vGjzninHPsLbgPwBffNQQX52XBpapfA9NvyAslecuwy7eAakBJpmfPQSG2l1tuze9HuNerQlnHnaBxKEGuOdge71ts-2e5vzjvEXoYZekp7s1e5oMW2KFXecSrOnEoye0_ePMsASxZzKp9QPF4tBzlK6xjERFqVvGV50U-9hvY0GjlhuE4CpTVj3nZ0e_0u7l9K_6jbL0F26RQPqVcij37cZP9SeaI22HlnFm8KowxNLTjrJO32XFYAT2A_-zzohyIh83amOIZ6R55B-jrR_2LgEpXtz411SZNQm2XHvFPezCmu3RxLB4nII4MjUAOdNeXFuc9Vxtba8y4tpD3RmzcXaGafWGF-Ih2l2GGCIXRyzuhHfFgtqAp5VTQFrGInq6AGs61KW8UQU8uJoQVpVPvRpmmx69NcHU9VucK5SM4SYSvp4M8ofnNgxdXqgXPVoygPDMBsDS5gVWwjEWx3MlCs_vZHTn-IDs5OfU6K-n2db7ETO-ccllMSqCXzpD-AFYrhjKPLPXVFK_PmULnoC90p24fMhIkbErYakmlv_fhmeQnktPSSib-g2FojFBkDEnRYc0FusDvgYXW3OkdIMIE0WLAFu_QqxyjPE3QmGqFbQe95Biq5NwFxznAKA79g_V931P7or3Fln-nO0it-bFaWTGzR1OB7jUHyxG3AMmv2FGwfEXevWMu1k4TcHXFzb1ZR-WHRn8vqgnqYLZ1-0a582-IegJ8jiqzKgkTeQyrDvA",
  kid: "demo-key-mldsa44-2026",
};

// Demo only: store private keys securely in production; shown inline here for simplicity.
export const MLDSA44_PRIVATE_KEY_JWK = {
  ...MLDSA44_PUBLIC_KEY_JWK,
  priv: "bW3rKlPZ_TfqdKjqpJTQwo0wOGhIptBhLCJ7NIeRlsM",
};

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

export const PUBLIC_JWKS: Array<JWK & { kid: string }> = [
  MLDSA44_PUBLIC_KEY_JWK,
  PUBLIC_KEY_JWK,
  ES256_PUBLIC_KEY_JWK,
  RS256_PUBLIC_KEY_JWK,
];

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
    case "ML-DSA-44":
      return {
        signingAlg: "ML-DSA-44",
        kid: MLDSA44_PUBLIC_KEY_JWK.kid,
        privateKeyJwk: MLDSA44_PRIVATE_KEY_JWK,
        publicKeyJwk: MLDSA44_PUBLIC_KEY_JWK,
      };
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
