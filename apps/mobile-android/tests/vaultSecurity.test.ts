import { beforeEach, describe, expect, it } from "bun:test";
import { isValidMasterPin, sanitizePinInput } from "../src/components/BiometricGate";
import {
  getBiometricAvailability,
  isAndroidCapacitorRuntime,
  unwrapVaultKeyWithBiometrics,
  wrapVaultKeyWithBiometrics,
} from "../src/lib/biometricAuth";
import {
  base64ToUint8Array,
  createPinVerifier,
  decryptVaultData,
  deriveVaultKey,
  deriveVaultKeyBytes,
  encryptVaultData,
  generateRandomBytes,
  importVaultKey,
  uint8ArrayToBase64,
} from "../src/lib/cryptoVault";
import {
  type AuthConfig,
  loadAuthConfig,
  loadEncryptedVaultKeys,
  saveAuthConfig,
  saveEncryptedVaultKey,
  wipeVaultStorage,
} from "../src/lib/vaultStorage";

// Lightweight in-memory localStorage mock for Bun test runtime
const store = new Map<string, string>();
const mockLocalStorage: Storage = {
  get length() {
    return store.size;
  },
  clear() {
    store.clear();
  },
  getItem(key: string) {
    return store.has(key) ? (store.get(key) ?? null) : null;
  },
  key(index: number) {
    return Array.from(store.keys())[index] ?? null;
  },
  removeItem(key: string) {
    store.delete(key);
  },
  setItem(key: string, value: string) {
    store.set(key, String(value));
  },
};

Object.defineProperty(globalThis, "localStorage", {
  value: mockLocalStorage,
  configurable: true,
});

describe("Master PIN sanitization and validation", () => {
  it("strips non-digit characters and limits length to 8 digits", () => {
    expect(sanitizePinInput("12a3b4!@#")).toBe("1234");
    expect(sanitizePinInput("abcdef")).toBe("");
    expect(sanitizePinInput("123456789012")).toBe("12345678");
    expect(sanitizePinInput(" 09-87 ")).toBe("0987");
  });

  it("validates 4 to 8 numeric digits strictly", () => {
    expect(isValidMasterPin("123")).toBe(false);
    expect(isValidMasterPin("1234")).toBe(true);
    expect(isValidMasterPin("12345678")).toBe(true);
    expect(isValidMasterPin("123456789")).toBe(false);
    expect(isValidMasterPin("12ab")).toBe(false);
    expect(isValidMasterPin("")).toBe(false);
  });
});

describe("Cryptographic vault key derivation & wrapping parity", () => {
  it("produces identical AES-256-GCM keys via deriveVaultKey and deriveVaultKeyBytes + importVaultKey", async () => {
    const salt = generateRandomBytes(32);
    const pin = "482910";

    const directKey = await deriveVaultKey(pin, salt);
    const rawBytes = await deriveVaultKeyBytes(pin, salt);
    const rawBase64 = uint8ArrayToBase64(rawBytes);
    rawBytes.fill(0);

    const decoded = base64ToUint8Array(rawBase64);
    const importedKey = await importVaultKey(decoded);
    decoded.fill(0);

    const payload = { custodian: "Alice", share: "secret-share-1" };
    const encrypted = await encryptVaultData(payload, directKey, salt);
    const decrypted = await decryptVaultData<typeof payload>(encrypted, importedKey);

    expect(decrypted).toEqual(payload);
    expect(importedKey.extractable).toBe(false);
  });

  it("rejects corrupted ciphertext and mismatched keys", async () => {
    const salt = generateRandomBytes(32);
    const rightKey = await deriveVaultKey("123456", salt);
    const wrongKey = await deriveVaultKey("654321", salt);

    const envelope = await encryptVaultData([{ id: "k1" }], rightKey, salt);

    await expect(decryptVaultData(envelope, wrongKey)).rejects.toThrow();

    const tamperedEnvelope = {
      ...envelope,
      ciphertextBase64: `AAAA${envelope.ciphertextBase64.slice(4)}`,
    };
    await expect(decryptVaultData(tamperedEnvelope, rightKey)).rejects.toThrow();
  });
});

describe("Vault storage persistence, error propagation, and factory reset", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("persists biometricWrappedKeyBase64 and wipes all storage on wipeVaultStorage()", async () => {
    const salt = generateRandomBytes(32);
    const vaultKey = await deriveVaultKey("2468", salt);
    const pinVerifier = await createPinVerifier("2468", salt);

    const config: AuthConfig = {
      isConfigured: true,
      saltBase64: uint8ArrayToBase64(salt),
      pinVerifier,
      useBiometrics: true,
      biometricWrappedKeyBase64: "d3JhcHBlZC1rZXktY2lwaGVydGV4dA==",
    };
    saveAuthConfig(config);

    await saveEncryptedVaultKey(
      {
        fileName: "treasury.denc",
        custodianId: 1,
        custodianLabel: "Alice",
        authType: "keyfile",
        shareDataJson: '{"x":1}',
      },
      vaultKey,
      salt,
    );

    const loadedConfig = loadAuthConfig();
    expect(loadedConfig.biometricWrappedKeyBase64).toBe("d3JhcHBlZC1rZXktY2lwaGVydGV4dA==");

    const loadedKeys = await loadEncryptedVaultKeys(vaultKey);
    expect(loadedKeys).toHaveLength(1);
    expect(loadedKeys[0].fileName).toBe("treasury.denc");

    wipeVaultStorage();

    const resetConfig = loadAuthConfig();
    expect(resetConfig.isConfigured).toBe(false);
    expect(resetConfig.biometricWrappedKeyBase64).toBeUndefined();
    expect(await loadEncryptedVaultKeys(vaultKey)).toEqual([]);
  });

  it("throws when stored vault ciphertext is corrupted instead of returning empty list", async () => {
    const salt = generateRandomBytes(32);
    const vaultKey = await deriveVaultKey("9999", salt);

    localStorage.setItem(
      "dualcrypt_mobile_vault_encrypted_v2",
      JSON.stringify({
        version: 2,
        saltBase64: uint8ArrayToBase64(salt),
        ivBase64: uint8ArrayToBase64(generateRandomBytes(12)),
        ciphertextBase64: "Y29ycnVwdGVkLWNpcGhlcnRleHQ=",
        updatedAt: new Date().toISOString(),
      }),
    );

    await expect(loadEncryptedVaultKeys(vaultKey)).rejects.toThrow(
      "Unable to decrypt vault keys with provided credentials.",
    );
  });
});

describe("Capacitor Android biometric bridge fallback on non-native runtimes", () => {
  it("reports unsupported_runtime and disables wrapping/unwrapping cleanly", async () => {
    expect(isAndroidCapacitorRuntime()).toBe(false);

    const availability = await getBiometricAvailability();
    expect(availability.available).toBe(false);
    expect(availability.status).toBe("unsupported_runtime");
    expect(availability.reason).toContain("Master PIN");

    const wrapResult = await wrapVaultKeyWithBiometrics("dGVzdA==");
    expect(wrapResult.success).toBe(false);
    expect(wrapResult.code).toBe("UNAVAILABLE");

    const unwrapResult = await unwrapVaultKeyWithBiometrics("dGVzdA==");
    expect(unwrapResult.success).toBe(false);
    expect(unwrapResult.code).toBe("UNAVAILABLE");
  });
});
