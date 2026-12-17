export const NEGOTIATION_HEADER_NAME = "Email-Verification-Accepted-Alg-Values";

export const NEGOTIATION_MODES = ["none", "header", "meta"] as const;
export type NegotiationMode = (typeof NEGOTIATION_MODES)[number];

export const NEGOTIATION_ALLOWED_ALGS = ["ML-DSA-44", "ML-DSA-65", "ML-DSA-87", "RS256", "ES256", "Ed25519"] as const;

export type NegotiationAlg = (typeof NEGOTIATION_ALLOWED_ALGS)[number];

const ALLOWED_ALG_SET = new Set<string>(NEGOTIATION_ALLOWED_ALGS);

export const DEFAULT_NEGOTIATION_ALGS = "ML-DSA-44, ML-DSA-65";

export interface NegotiationPreset {
  value: string;
  label: string;
}

export const NEGOTIATION_PRESETS: readonly NegotiationPreset[] = [
  { value: "ML-DSA-44, ML-DSA-65", label: "ML-DSA-44, ML-DSA-65 (recommended PQC)" },
  { value: "ML-DSA-44", label: "ML-DSA-44 (post-quantum only)" },
  { value: "RS256, ES256, Ed25519", label: "RS256, ES256, Ed25519 (classical only)" },
  { value: "", label: "Empty (test fail-closed)" },
];

export interface NegotiationConfig {
  mode: NegotiationMode;
  /** Sanitized RFC 8941 Structured Field List token string (or empty string for fail-closed). Null when mode is "none". */
  value: string | null;
  /** Sanitized value used to preselect the UI preset control. */
  selectedAlgsValue: string;
}

/**
 * Strictly allowlists RFC 9864 algorithm tokens for `Email-Verification-Accepted-Alg-Values`
 * so untrusted query parameters can never inject HTTP headers or HTML markup.
 */
export function sanitizeNegotiationAlgs(raw: string | null): string {
  if (raw === null) {
    return DEFAULT_NEGOTIATION_ALGS;
  }
  const trimmed = raw.trim();
  if (trimmed === "" || trimmed === "empty") {
    return "";
  }
  const seen = new Set<string>();
  const valid: string[] = [];
  for (const part of trimmed.split(",")) {
    const token = part.trim();
    if (ALLOWED_ALG_SET.has(token) && !seen.has(token)) {
      seen.add(token);
      valid.push(token);
    }
  }
  return valid.join(", ");
}

/**
 * Parses and strictly allowlists `?alg_mode=none|header|meta&algs=...` query parameters.
 */
export function parseNegotiationConfig(searchParams: URLSearchParams): NegotiationConfig {
  const rawMode = searchParams.get("alg_mode");
  const mode: NegotiationMode = rawMode === "header" || rawMode === "meta" ? rawMode : "none";
  const hasAlgsParam = searchParams.has("algs");
  const sanitizedAlgs = sanitizeNegotiationAlgs(hasAlgsParam ? searchParams.get("algs") : null);

  if (mode === "none") {
    return {
      mode: "none",
      value: null,
      selectedAlgsValue: sanitizedAlgs,
    };
  }

  return {
    mode,
    value: sanitizedAlgs,
    selectedAlgsValue: sanitizedAlgs,
  };
}
