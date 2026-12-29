import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import {
  CRYPTO_DEFAULTS_STORAGE_KEY,
  clampQuorumBounds,
  FALLBACK_CRYPTO_DEFAULTS,
  loadCryptoDefaults,
  MAX_QUORUM_VALUE,
  MIN_QUORUM_VALUE,
  sanitizeCryptoDefaults,
  saveCryptoDefaults,
} from "./cryptoDefaultsStore";

class MemoryStorage implements Storage {
  private store = new Map<string, string>();

  get length(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
  }

  getItem(key: string): string | null {
    return this.store.has(key) ? (this.store.get(key) ?? null) : null;
  }

  key(index: number): string | null {
    return Array.from(this.store.keys())[index] ?? null;
  }

  removeItem(key: string): void {
    this.store.delete(key);
  }

  setItem(key: string, value: string): void {
    this.store.set(key, String(value));
  }
}

const originalLocalStorage = globalThis.localStorage;

beforeEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: new MemoryStorage(),
    configurable: true,
    writable: true,
  });
});

afterEach(() => {
  Object.defineProperty(globalThis, "localStorage", {
    value: originalLocalStorage,
    configurable: true,
    writable: true,
  });
});

describe("cryptoDefaultsStore", () => {
  it("returns safe fallback defaults when storage is empty", () => {
    expect(loadCryptoDefaults()).toEqual(FALLBACK_CRYPTO_DEFAULTS);
  });

  it("persists and reloads valid crypto defaults including xchacha20-poly1305 and custom quorum", () => {
    const saved = saveCryptoDefaults({
      defaultCipher: "xchacha20-poly1305",
      defaultThreshold: 3,
      defaultTotal: 4,
      autoPinProtection: false,
    });

    expect(saved).toEqual({
      defaultCipher: "xchacha20-poly1305",
      defaultThreshold: 3,
      defaultTotal: 4,
      autoPinProtection: false,
    });

    const raw = localStorage.getItem(CRYPTO_DEFAULTS_STORAGE_KEY);
    expect(raw).not.toBeNull();
    expect(loadCryptoDefaults()).toEqual(saved);
  });

  it("supports single-passphrase 1-of-1 configuration", () => {
    const saved = saveCryptoDefaults({
      defaultCipher: "aes-256-gcm",
      defaultThreshold: 1,
      defaultTotal: 1,
      autoPinProtection: true,
    });

    expect(saved.defaultThreshold).toBe(1);
    expect(saved.defaultTotal).toBe(1);
    expect(loadCryptoDefaults()).toEqual(saved);
  });

  it("falls back to safe defaults on malformed JSON", () => {
    localStorage.setItem(CRYPTO_DEFAULTS_STORAGE_KEY, "{not-valid-json");
    expect(loadCryptoDefaults()).toEqual(FALLBACK_CRYPTO_DEFAULTS);
  });

  it("clamps k > n, k < 1, and n > 10 and rejects unknown cipher IDs", () => {
    localStorage.setItem(
      CRYPTO_DEFAULTS_STORAGE_KEY,
      JSON.stringify({
        defaultCipher: "blowfish-cbc",
        defaultThreshold: 9,
        defaultTotal: 4,
        autoPinProtection: "yes",
      }),
    );

    expect(loadCryptoDefaults()).toEqual({
      defaultCipher: "aes-256-gcm",
      defaultThreshold: 4,
      defaultTotal: 4,
      autoPinProtection: true,
    });

    expect(
      sanitizeCryptoDefaults({
        defaultCipher: "xchacha20-poly1305",
        defaultThreshold: 0,
        defaultTotal: 25,
        autoPinProtection: false,
      }),
    ).toEqual({
      defaultCipher: "xchacha20-poly1305",
      defaultThreshold: MIN_QUORUM_VALUE,
      defaultTotal: MAX_QUORUM_VALUE,
      autoPinProtection: false,
    });
  });

  it("handles localStorage access errors gracefully without throwing", () => {
    Object.defineProperty(globalThis, "localStorage", {
      get() {
        throw new Error("SecurityError: storage blocked");
      },
      configurable: true,
    });

    expect(loadCryptoDefaults()).toEqual(FALLBACK_CRYPTO_DEFAULTS);
    expect(
      saveCryptoDefaults({
        defaultCipher: "xchacha20-poly1305",
        defaultThreshold: 3,
        defaultTotal: 5,
      }),
    ).toEqual({
      defaultCipher: "xchacha20-poly1305",
      defaultThreshold: 3,
      defaultTotal: 5,
      autoPinProtection: true,
    });
  });

  it("clamps non-finite and fractional quorum bounds safely", () => {
    expect(clampQuorumBounds(Number.NaN, Number.POSITIVE_INFINITY)).toEqual({ k: 2, n: 2 });
    expect(clampQuorumBounds(3.9, 4.7)).toEqual({ k: 3, n: 4 });
    expect(clampQuorumBounds(-5, 0)).toEqual({ k: 1, n: 1 });
    expect(clampQuorumBounds(12, 15)).toEqual({ k: 10, n: 10 });
  });
});
