/**
 * EVP Issuer Signing Keys & Public JWKS Management
 *
 * Supported signing algorithms (5 issuer key pairs + EdDSA interop on Ed25519):
 *   - ML-DSA-44 (kty: "AKP")   — Post-quantum lattice signature (NIST FIPS 204)
 *   - ML-DSA-65 (kty: "AKP")   — Post-quantum lattice signature (NIST FIPS 204)
 *   - Ed25519   (kty: "OKP")   — Edwards-curve signature (also serves legacy "EdDSA")
 *   - ES256     (kty: "EC")    — ECDSA using P-256 and SHA-256
 *   - RS256     (kty: "RSA")   — RSASSA-PKCS1-v1_5 using SHA-256
 *
 * Production key injection (Google Cloud Secret Manager -> Cloud Run):
 *   Private keys are NEVER committed to source control. In production, set the
 *   `EVP_SIGNING_KEYS_JSON` environment variable (mounted from GCP Secret Manager)
 *   to a JSON object mapping each of the 5 algorithms to its private JWK with `kid`:
 *
 *   {
 *     "ML-DSA-44": { "kty": "AKP", "alg": "ML-DSA-44", "kid": "...", "pub": "...", "priv": "..." },
 *     "ML-DSA-65": { "kty": "AKP", "alg": "ML-DSA-65", "kid": "...", "pub": "...", "priv": "..." },
 *     "Ed25519":   { "kty": "OKP", "crv": "Ed25519", "kid": "...", "x": "...", "d": "..." },
 *     "ES256":     { "kty": "EC",  "crv": "P-256", "alg": "ES256", "kid": "...", "x": "...", "y": "...", "d": "..." },
 *     "RS256":     { "kty": "RSA", "alg": "RS256", "kid": "...", "n": "...", "e": "...", "d": "...", "p": "...", "q": "...", "dp": "...", "dq": "...", "qi": "..." }
 *   }
 *
 * Local development & unit tests:
 *   When `EVP_SIGNING_KEYS_JSON` is unset, all 5 key pairs are generated ephemerally
 *   in memory on first use via Node 24's `node:crypto.generateKeyPairSync`.
 *   Public JWKs are derived by stripping all private parameters (`d`, `p`, `q`, `dp`,
 *   `dq`, `qi`, `oth`, `priv`, `k`), and imported WebCrypto `CryptoKey` handles are
 *   cached lazily at module scope so signing requests avoid per-request `importJWK`.
 *
 * Rotating keys into Secret Manager:
 *   Call `generateSigningKeysJson()` (or run a Node 24 one-liner exporting the 5 JWKs)
 *   and upload the JSON payload as a new GCP Secret Manager version.
 */

import crypto from "node:crypto";
import { importJWK, type JWK } from "jose";

export const PROVIDER_SIGNING_ALGS = ["ML-DSA-44", "ML-DSA-65", "RS256", "ES256", "Ed25519"] as const;
export type ProviderSigningAlg = (typeof PROVIDER_SIGNING_ALGS)[number];
export type AcceptedProviderSigningAlg = ProviderSigningAlg | "EdDSA";

export type PublicJwk = JWK & { kid: string };

interface KeySlotEntry {
  privateKeyJwk: JWK & { kid: string };
  publicKeyJwk: PublicJwk;
}

interface KeyRing {
  slots: ReadonlyMap<ProviderSigningAlg, KeySlotEntry>;
  publicJwks: readonly PublicJwk[];
  publicJwksJson: string;
  cryptoKeys: Map<AcceptedProviderSigningAlg, Promise<CryptoKey>>;
}

const KEY_SLOT_BY_ALG: ReadonlyMap<string, ProviderSigningAlg> = new Map<
  AcceptedProviderSigningAlg,
  ProviderSigningAlg
>([
  ["ML-DSA-44", "ML-DSA-44"],
  ["ML-DSA-65", "ML-DSA-65"],
  ["Ed25519", "Ed25519"],
  ["EdDSA", "Ed25519"],
  ["ES256", "ES256"],
  ["RS256", "RS256"],
]);

const DEFAULT_EPHEMERAL_KIDS: ReadonlyMap<ProviderSigningAlg, string> = new Map([
  ["ML-DSA-44", "demo-key-mldsa44-2026"],
  ["ML-DSA-65", "demo-key-mldsa65-2026"],
  ["Ed25519", "demo-key-2026"],
  ["ES256", "demo-key-es256-2026"],
  ["RS256", "demo-key-rs256-2026"],
]);

const JWKS_ORDER: readonly ProviderSigningAlg[] = ["ML-DSA-44", "ML-DSA-65", "Ed25519", "ES256", "RS256"];

let cachedKeyRing: KeyRing | null = null;

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function assertFields(rawMap: ReadonlyMap<string, unknown>, alg: ProviderSigningAlg, fields: readonly string[]): void {
  for (const field of fields) {
    if (!isNonEmptyString(rawMap.get(field))) {
      throw new Error(`EVP_SIGNING_KEYS_JSON["${alg}"] is missing required string field "${field}".`);
    }
  }
}

function validateAndExtractSlot(alg: ProviderSigningAlg, raw: unknown): KeySlotEntry {
  if (!isPlainRecord(raw)) {
    throw new Error(`EVP_SIGNING_KEYS_JSON["${alg}"] must be a JWK object.`);
  }
  const rawMap = new Map(Object.entries(raw));
  assertFields(rawMap, alg, ["kid", "kty"]);
  const kid = rawMap.get("kid") as string;

  switch (alg) {
    case "ML-DSA-44":
    case "ML-DSA-65": {
      if (rawMap.get("kty") !== "AKP" || rawMap.get("alg") !== alg) {
        throw new Error(`EVP_SIGNING_KEYS_JSON["${alg}"] must have kty="AKP" and alg="${alg}".`);
      }
      assertFields(rawMap, alg, ["pub", "priv"]);
      const publicKeyJwk: PublicJwk = { kty: "AKP", alg, pub: rawMap.get("pub") as string, kid };
      const privateKeyJwk = { ...publicKeyJwk, priv: rawMap.get("priv") as string };
      return { privateKeyJwk, publicKeyJwk };
    }
    case "Ed25519": {
      if (rawMap.get("kty") !== "OKP" || rawMap.get("crv") !== "Ed25519") {
        throw new Error(`EVP_SIGNING_KEYS_JSON["Ed25519"] must have kty="OKP" and crv="Ed25519".`);
      }
      assertFields(rawMap, alg, ["x", "d"]);
      // Intentionally omit `alg` on the Ed25519 public JWK so verifiers accept both "Ed25519" and legacy "EdDSA".
      const publicKeyJwk: PublicJwk = { kty: "OKP", crv: "Ed25519", x: rawMap.get("x") as string, kid };
      const privateKeyJwk = { ...publicKeyJwk, d: rawMap.get("d") as string };
      return { privateKeyJwk, publicKeyJwk };
    }
    case "ES256": {
      const algVal = rawMap.get("alg");
      if (rawMap.get("kty") !== "EC" || rawMap.get("crv") !== "P-256" || (algVal !== undefined && algVal !== "ES256")) {
        throw new Error(`EVP_SIGNING_KEYS_JSON["ES256"] must have kty="EC" and crv="P-256".`);
      }
      assertFields(rawMap, alg, ["x", "y", "d"]);
      const publicKeyJwk: PublicJwk = {
        kty: "EC",
        crv: "P-256",
        alg: "ES256",
        x: rawMap.get("x") as string,
        y: rawMap.get("y") as string,
        kid,
      };
      const privateKeyJwk = { ...publicKeyJwk, d: rawMap.get("d") as string };
      return { privateKeyJwk, publicKeyJwk };
    }
    case "RS256": {
      const algVal = rawMap.get("alg");
      if (rawMap.get("kty") !== "RSA" || (algVal !== undefined && algVal !== "RS256")) {
        throw new Error(`EVP_SIGNING_KEYS_JSON["RS256"] must have kty="RSA".`);
      }
      assertFields(rawMap, alg, ["n", "e", "d", "p", "q", "dp", "dq", "qi"]);
      const publicKeyJwk: PublicJwk = {
        kty: "RSA",
        alg: "RS256",
        n: rawMap.get("n") as string,
        e: rawMap.get("e") as string,
        kid,
      };
      const privateKeyJwk = {
        ...publicKeyJwk,
        d: rawMap.get("d") as string,
        p: rawMap.get("p") as string,
        q: rawMap.get("q") as string,
        dp: rawMap.get("dp") as string,
        dq: rawMap.get("dq") as string,
        qi: rawMap.get("qi") as string,
      };
      return { privateKeyJwk, publicKeyJwk };
    }
  }
}

function generateEphemeralSlot(alg: ProviderSigningAlg, kid: string): KeySlotEntry {
  let privateKeyObj: crypto.KeyObject;
  switch (alg) {
    case "ML-DSA-44":
      privateKeyObj = crypto.generateKeyPairSync("ml-dsa-44").privateKey;
      break;
    case "ML-DSA-65":
      privateKeyObj = crypto.generateKeyPairSync("ml-dsa-65").privateKey;
      break;
    case "Ed25519":
      privateKeyObj = crypto.generateKeyPairSync("ed25519").privateKey;
      break;
    case "ES256":
      privateKeyObj = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
      break;
    case "RS256":
      privateKeyObj = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
      break;
  }

  const exported = privateKeyObj.export({ format: "jwk" }) as Record<string, unknown>;
  const rawWithMeta: Record<string, unknown> = { ...exported, kid };
  if (alg === "ES256" || alg === "RS256") {
    rawWithMeta.alg = alg;
  }
  return validateAndExtractSlot(alg, rawWithMeta);
}

function buildKeyRing(slots: Map<ProviderSigningAlg, KeySlotEntry>): KeyRing {
  const publicJwks: PublicJwk[] = [];
  for (const alg of JWKS_ORDER) {
    const slot = slots.get(alg);
    if (!slot) {
      throw new Error(`Missing signing key slot for algorithm "${alg}".`);
    }
    publicJwks.push(slot.publicKeyJwk);
  }
  return {
    slots,
    publicJwks,
    publicJwksJson: JSON.stringify({ keys: publicJwks }),
    cryptoKeys: new Map(),
  };
}

function loadKeyRingFromEnv(rawJson: string): KeyRing {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch (err) {
    throw new Error("EVP_SIGNING_KEYS_JSON is not valid JSON.", { cause: err });
  }
  if (!isPlainRecord(parsed)) {
    throw new Error("EVP_SIGNING_KEYS_JSON must be a JSON object keyed by algorithm name.");
  }

  const parsedMap = new Map(Object.entries(parsed));
  const slots = new Map<ProviderSigningAlg, KeySlotEntry>();
  for (const alg of JWKS_ORDER) {
    if (!parsedMap.has(alg)) {
      throw new Error(`EVP_SIGNING_KEYS_JSON is missing required algorithm "${alg}".`);
    }
    slots.set(alg, validateAndExtractSlot(alg, parsedMap.get(alg)));
  }
  return buildKeyRing(slots);
}

function generateEphemeralKeyRing(): KeyRing {
  const slots = new Map<ProviderSigningAlg, KeySlotEntry>();
  for (const alg of JWKS_ORDER) {
    const kid = DEFAULT_EPHEMERAL_KIDS.get(alg) ?? `demo-key-${alg.toLowerCase()}`;
    slots.set(alg, generateEphemeralSlot(alg, kid));
  }
  return buildKeyRing(slots);
}

function getKeyRing(): KeyRing {
  if (cachedKeyRing) {
    return cachedKeyRing;
  }
  const envJson = process.env.EVP_SIGNING_KEYS_JSON?.trim();
  cachedKeyRing = envJson ? loadKeyRingFromEnv(envJson) : generateEphemeralKeyRing();
  return cachedKeyRing;
}

/**
 * Generates a fresh 5-algorithm private key bundle formatted for `EVP_SIGNING_KEYS_JSON`
 * (suitable for direct upload to GCP Secret Manager).
 */
export function generateSigningKeysJson(kidSuffix = new Date().toISOString().slice(0, 10)): string {
  const entries = JWKS_ORDER.map((alg) => {
    const slug = alg.toLowerCase().replaceAll(/[^a-z0-9]/g, "");
    const slot = generateEphemeralSlot(alg, `evp-${slug}-${kidSuffix}`);
    return [alg, slot.privateKeyJwk] as const;
  });
  return JSON.stringify(Object.fromEntries(entries), null, 2);
}

/**
 * Clears the lazily-cached key ring and imported CryptoKeys (for unit tests toggling env vars).
 */
export function resetSigningKeyCache(): void {
  cachedKeyRing = null;
}

export function getPublicJwks(): readonly PublicJwk[] {
  return getKeyRing().publicJwks;
}

export function getPublicJwksJson(): string {
  return getKeyRing().publicJwksJson;
}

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

/**
 * Deterministically maps a validated browser holder JWK to the matching provider signing
 * algorithm so omitted `alg` in `Signature-Key` always pairs with the holder key type.
 */
export function resolveSigningAlgorithmForBrowserJwk(browserJwk: JWK): AcceptedProviderSigningAlg {
  if (typeof browserJwk.alg === "string" && KEY_SLOT_BY_ALG.has(browserJwk.alg)) {
    return browserJwk.alg as AcceptedProviderSigningAlg;
  }
  switch (browserJwk.kty) {
    case "OKP":
      return "Ed25519";
    case "EC":
      return "ES256";
    case "RSA":
      return "RS256";
    case "AKP":
      throw new Error(`Unsupported AKP signing algorithm: ${String(browserJwk.alg)}`);
    default:
      throw new Error(`Unsupported browser key type: ${String(browserJwk.kty)}`);
  }
}

export interface SigningKeyHandle {
  signingAlg: AcceptedProviderSigningAlg;
  kid: string;
  privateKey: CryptoKey;
}

async function importCachedCryptoKey(ring: KeyRing, signingAlg: AcceptedProviderSigningAlg): Promise<CryptoKey> {
  const existing = ring.cryptoKeys.get(signingAlg);
  if (existing) {
    return existing;
  }

  const slotKey = KEY_SLOT_BY_ALG.get(signingAlg);
  const slot = slotKey ? ring.slots.get(slotKey) : undefined;
  if (!slot) {
    throw new Error(`Unsupported provider signing algorithm: ${signingAlg}`);
  }

  const promise = importJWK({ ...slot.privateKeyJwk, alg: signingAlg }, signingAlg).then((imported) => {
    if (imported instanceof Uint8Array) {
      throw new Error(`Expected asymmetric CryptoKey for ${signingAlg}`);
    }
    return imported;
  });

  ring.cryptoKeys.set(signingAlg, promise);
  promise.catch(() => {
    ring.cryptoKeys.delete(signingAlg);
  });
  return promise;
}

export async function getSigningKeyForAlgorithm(signingAlg: AcceptedProviderSigningAlg): Promise<SigningKeyHandle> {
  const ring = getKeyRing();
  const slotKey = KEY_SLOT_BY_ALG.get(signingAlg);
  const slot = slotKey ? ring.slots.get(slotKey) : undefined;
  if (!slot) {
    throw new Error(`Unsupported provider signing algorithm: ${signingAlg}`);
  }
  const privateKey = await importCachedCryptoKey(ring, signingAlg);
  return {
    signingAlg,
    kid: slot.publicKeyJwk.kid,
    privateKey,
  };
}

export async function getSigningKeyForBrowserJwk(browserJwk: JWK): Promise<SigningKeyHandle> {
  const signingAlg = resolveSigningAlgorithmForBrowserJwk(browserJwk);
  return getSigningKeyForAlgorithm(signingAlg);
}
