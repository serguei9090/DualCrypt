import { beforeEach, describe, expect, it } from "bun:test";
import { isValidMasterPin, sanitizePinInput } from "../src/components/BiometricGate";
import {
  AUTO_LOCK_POLICY_STORAGE_KEY,
  DEFAULT_AUTO_LOCK_POLICY,
  loadAutoLockPolicy,
  saveAutoLockPolicy,
} from "../src/lib/autoLockPolicy";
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
  disableVaultBiometrics,
  enableVaultBiometrics,
  loadAuthConfig,
  loadEncryptedVaultKeys,
  rekeyEncryptedVault,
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

describe("Auto-lock policy persistence and validation", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it("returns default policy (lockOnBackground=true, 2m) when unset or malformed", () => {
    expect(loadAutoLockPolicy()).toEqual(DEFAULT_AUTO_LOCK_POLICY);

    localStorage.setItem(AUTO_LOCK_POLICY_STORAGE_KEY, "{not-valid-json");
    expect(loadAutoLockPolicy()).toEqual(DEFAULT_AUTO_LOCK_POLICY);

    localStorage.setItem(
      AUTO_LOCK_POLICY_STORAGE_KEY,
      JSON.stringify({ lockOnBackground: "yes", inactivityTimeoutMs: 999999 }),
    );
    expect(loadAutoLockPolicy()).toEqual(DEFAULT_AUTO_LOCK_POLICY);
  });

  it("persists and reloads valid auto-lock policy options", () => {
    saveAutoLockPolicy({ lockOnBackground: false, inactivityTimeoutMs: 300_000 });
    expect(loadAutoLockPolicy()).toEqual({ lockOnBackground: false, inactivityTimeoutMs: 300_000 });

    saveAutoLockPolicy({ lockOnBackground: true, inactivityTimeoutMs: 0 });
    expect(loadAutoLockPolicy()).toEqual({ lockOnBackground: true, inactivityTimeoutMs: 0 });
  });
});

describe("Atomic vault re-keying and biometric toggles", () => {
  beforeEach(() => {
    localStorage.clear();
  });

  async function seedVault(pin: string, useBiometrics = false) {
    const salt = generateRandomBytes(32);
    const vaultKey = await deriveVaultKey(pin, salt);
    const pinVerifier = await createPinVerifier(pin, salt);
    const config: AuthConfig = {
      isConfigured: true,
      saltBase64: uint8ArrayToBase64(salt),
      pinVerifier,
      useBiometrics,
      ...(useBiometrics ? { biometricWrappedKeyBase64: "b2xkLXdyYXBwZWQta2V5" } : {}),
    };
    saveAuthConfig(config);

    await saveEncryptedVaultKey(
      {
        fileName: "payroll-2026.denc",
        custodianId: 1,
        custodianLabel: "Alice",
        authType: "keyfile",
        shareDataJson: '{"x":1,"y":"secret"}',
      },
      vaultKey,
      salt,
    );

    return { salt, vaultKey, config };
  }

  it("rotates Master PIN atomically with fresh salt, preserves keys, and re-wraps biometrics", async () => {
    const { vaultKey: oldKey, config: oldConfig } = await seedVault("123456", true);

    let wrappedRawKeyInput = "";
    const result = await rekeyEncryptedVault({
      currentPin: "123456",
      newPin: "654321",
      currentConfig: oldConfig,
      currentSessionKey: oldKey,
      wrapBiometrics: async (rawKeyBase64) => {
        wrappedRawKeyInput = rawKeyBase64;
        return { success: true, wrappedKeyBase64: "bmV3LXdyYXBwZWQta2V5" };
      },
    });

    expect(wrappedRawKeyInput.length).toBeGreaterThan(0);
    expect(result.newConfig.saltBase64).not.toBe(oldConfig.saltBase64);
    expect(result.newConfig.pinVerifier).not.toBe(oldConfig.pinVerifier);
    expect(result.newConfig.biometricWrappedKeyBase64).toBe("bmV3LXdyYXBwZWQta2V5");
    expect(result.keys).toHaveLength(1);
    expect(result.keys[0].fileName).toBe("payroll-2026.denc");

    // Stored config matches returned config and new PIN unlocks the vault
    const persistedConfig = loadAuthConfig();
    expect(persistedConfig).toEqual(result.newConfig);
    const derivedNewKey = await deriveVaultKey(
      "654321",
      base64ToUint8Array(persistedConfig.saltBase64),
    );
    const reloadedKeys = await loadEncryptedVaultKeys(derivedNewKey);
    expect(reloadedKeys).toHaveLength(1);
    expect(reloadedKeys[0].fileName).toBe("payroll-2026.denc");

    // Old key can no longer decrypt the re-encrypted vault
    await expect(loadEncryptedVaultKeys(oldKey)).rejects.toThrow();
  });

  it("rejects wrong current PIN without modifying stored vault or config", async () => {
    const { vaultKey: oldKey, config: oldConfig } = await seedVault("123456", false);
    const beforeEnvelope = localStorage.getItem("dualcrypt_mobile_vault_encrypted_v2");

    await expect(
      rekeyEncryptedVault({
        currentPin: "000000",
        newPin: "654321",
        currentConfig: oldConfig,
        currentSessionKey: oldKey,
      }),
    ).rejects.toThrow("Current Master PIN is incorrect.");

    expect(loadAuthConfig()).toEqual(oldConfig);
    expect(localStorage.getItem("dualcrypt_mobile_vault_encrypted_v2")).toBe(beforeEnvelope);
    const stillReadable = await loadEncryptedVaultKeys(oldKey);
    expect(stillReadable).toHaveLength(1);
  });

  it("preserves previous encrypted envelope and config if biometric re-wrap fails", async () => {
    const { vaultKey: oldKey, config: oldConfig } = await seedVault("123456", true);
    const beforeEnvelope = localStorage.getItem("dualcrypt_mobile_vault_encrypted_v2");

    await expect(
      rekeyEncryptedVault({
        currentPin: "123456",
        newPin: "654321",
        currentConfig: oldConfig,
        currentSessionKey: oldKey,
        wrapBiometrics: async () => ({
          success: false,
          code: "USER_CANCELLED",
          error: "Biometric prompt cancelled",
        }),
      }),
    ).rejects.toThrow("Biometric prompt cancelled");

    expect(loadAuthConfig()).toEqual(oldConfig);
    expect(localStorage.getItem("dualcrypt_mobile_vault_encrypted_v2")).toBe(beforeEnvelope);
    const stillReadable = await loadEncryptedVaultKeys(oldKey);
    expect(stillReadable).toHaveLength(1);
  });

  it("enables and disables hardware biometrics with current PIN verification", async () => {
    const { config } = await seedVault("246810", false);

    await expect(
      enableVaultBiometrics({
        currentPin: "999999",
        currentConfig: config,
        wrapBiometrics: async () => ({ success: true, wrappedKeyBase64: "d3JhcA==" }),
      }),
    ).rejects.toThrow("Current Master PIN is incorrect.");

    const enabled = await enableVaultBiometrics({
      currentPin: "246810",
      currentConfig: config,
      wrapBiometrics: async () => ({ success: true, wrappedKeyBase64: "d3JhcHBlZA==" }),
    });
    expect(enabled.useBiometrics).toBe(true);
    expect(enabled.biometricWrappedKeyBase64).toBe("d3JhcHBlZA==");
    expect(loadAuthConfig().useBiometrics).toBe(true);

    let cleared = false;
    const disabled = await disableVaultBiometrics({
      currentConfig: enabled,
      clearBiometrics: async () => {
        cleared = true;
      },
    });
    expect(cleared).toBe(true);
    expect(disabled.useBiometrics).toBe(false);
    expect(disabled.biometricWrappedKeyBase64).toBeUndefined();
    expect(loadAuthConfig().useBiometrics).toBe(false);
    expect(loadAuthConfig().biometricWrappedKeyBase64).toBeUndefined();
  });
});
