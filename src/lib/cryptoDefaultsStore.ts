export type DefaultCipher = "aes-256-gcm" | "xchacha20-poly1305";

export interface CryptoDefaults {
  defaultCipher: DefaultCipher;
  defaultThreshold: number;
  defaultTotal: number;
  autoPinProtection: boolean;
}

export const CRYPTO_DEFAULTS_STORAGE_KEY = "dualcrypt_crypto_defaults_v1";
export const MIN_QUORUM_VALUE = 1;
export const MAX_QUORUM_VALUE = 10;

export const FALLBACK_CRYPTO_DEFAULTS: CryptoDefaults = {
  defaultCipher: "aes-256-gcm",
  defaultThreshold: 2,
  defaultTotal: 2,
  autoPinProtection: true,
};

export function isValidDefaultCipher(value: unknown): value is DefaultCipher {
  return value === "aes-256-gcm" || value === "xchacha20-poly1305";
}

export function clampQuorumBounds(k: unknown, n: unknown): { k: number; n: number } {
  const rawN =
    typeof n === "number" && Number.isFinite(n)
      ? Math.floor(n)
      : FALLBACK_CRYPTO_DEFAULTS.defaultTotal;
  const clampedN = Math.max(MIN_QUORUM_VALUE, Math.min(MAX_QUORUM_VALUE, rawN));

  const rawK =
    typeof k === "number" && Number.isFinite(k)
      ? Math.floor(k)
      : FALLBACK_CRYPTO_DEFAULTS.defaultThreshold;
  const clampedK = Math.max(MIN_QUORUM_VALUE, Math.min(clampedN, rawK));

  return { k: clampedK, n: clampedN };
}

export function sanitizeCryptoDefaults(input: unknown): CryptoDefaults {
  if (!input || typeof input !== "object") {
    return { ...FALLBACK_CRYPTO_DEFAULTS };
  }

  const record = input as Record<string, unknown>;
  const defaultCipher: DefaultCipher = isValidDefaultCipher(record.defaultCipher)
    ? record.defaultCipher
    : FALLBACK_CRYPTO_DEFAULTS.defaultCipher;

  const { k: defaultThreshold, n: defaultTotal } = clampQuorumBounds(
    record.defaultThreshold,
    record.defaultTotal,
  );

  const autoPinProtection =
    typeof record.autoPinProtection === "boolean"
      ? record.autoPinProtection
      : FALLBACK_CRYPTO_DEFAULTS.autoPinProtection;

  return {
    defaultCipher,
    defaultThreshold,
    defaultTotal,
    autoPinProtection,
  };
}

export function loadCryptoDefaults(): CryptoDefaults {
  try {
    if (typeof localStorage === "undefined") {
      return { ...FALLBACK_CRYPTO_DEFAULTS };
    }
    const raw = localStorage.getItem(CRYPTO_DEFAULTS_STORAGE_KEY);
    if (!raw) {
      return { ...FALLBACK_CRYPTO_DEFAULTS };
    }
    const parsed: unknown = JSON.parse(raw);
    return sanitizeCryptoDefaults(parsed);
  } catch (err) {
    console.error("Failed to load crypto defaults:", err);
    return { ...FALLBACK_CRYPTO_DEFAULTS };
  }
}

export function saveCryptoDefaults(defaults: Partial<CryptoDefaults>): CryptoDefaults {
  const current = loadCryptoDefaults();
  const sanitized = sanitizeCryptoDefaults({
    ...current,
    ...defaults,
  });

  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(CRYPTO_DEFAULTS_STORAGE_KEY, JSON.stringify(sanitized));
    }
  } catch (err) {
    console.error("Failed to save crypto defaults:", err);
  }

  return sanitized;
}
