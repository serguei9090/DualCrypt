import type { AirGapEnrollmentKey } from "../../../../packages/shared-airgap/src/index";
import {
  type BiometricWrapResult,
  clearBiometricKeystoreKey,
  wrapVaultKeyWithBiometrics,
} from "./biometricAuth";
import {
  base64ToUint8Array,
  createPinVerifier,
  decryptVaultData,
  deriveVaultKeyBytes,
  type EncryptedVaultEnvelope,
  encryptVaultData,
  generateRandomBytes,
  importVaultKey,
  uint8ArrayToBase64,
} from "./cryptoVault";

export interface VaultKeyItem {
  id: string;
  fileName: string;
  custodianId: number;
  custodianLabel: string;
  authType: string;
  shareDataJson?: string;
  pqcPrivateKeyBase64?: string;
  passphrase?: string;
  saltBase64?: string;
  enrolledAt: string;
}

const VAULT_CONFIG_KEY = "dualcrypt_mobile_auth_config_v2";
const VAULT_ENCRYPTED_STORAGE_KEY = "dualcrypt_mobile_vault_encrypted_v2";
const LEGACY_VAULT_STORAGE_KEY = "dualcrypt_mobile_vault_v1";
const LEGACY_CONFIG_KEY = "dualcrypt_mobile_auth_config_v1";

export interface AuthConfig {
  isConfigured: boolean;
  saltBase64: string;
  pinVerifier: string;
  useBiometrics: boolean;
  biometricWrappedKeyBase64?: string;
}

export function loadAuthConfig(): AuthConfig {
  try {
    const raw = localStorage.getItem(VAULT_CONFIG_KEY);
    if (raw) return JSON.parse(raw);

    // Check for legacy v1 config
    const legacyRaw = localStorage.getItem(LEGACY_CONFIG_KEY);
    if (legacyRaw) {
      const parsedLegacy = JSON.parse(legacyRaw);
      if (parsedLegacy.isConfigured) {
        return {
          isConfigured: false, // Force re-setup or PIN validation to encrypt with v2
          saltBase64: "",
          pinVerifier: "",
          useBiometrics: parsedLegacy.useBiometrics ?? false,
        };
      }
    }

    return { isConfigured: false, saltBase64: "", pinVerifier: "", useBiometrics: false };
  } catch {
    return { isConfigured: false, saltBase64: "", pinVerifier: "", useBiometrics: false };
  }
}

export function saveAuthConfig(config: AuthConfig): void {
  localStorage.setItem(VAULT_CONFIG_KEY, JSON.stringify(config));
}

/**
 * Loads and decrypts all vault keys using the active session CryptoKey.
 * Also seamlessly migrates legacy unencrypted v1 keys into the encrypted envelope.
 */
export async function loadEncryptedVaultKeys(vaultKey: CryptoKey): Promise<VaultKeyItem[]> {
  try {
    const raw = localStorage.getItem(VAULT_ENCRYPTED_STORAGE_KEY);
    if (!raw) {
      // Check if legacy unencrypted keys exist to migrate
      const legacyRaw = localStorage.getItem(LEGACY_VAULT_STORAGE_KEY);
      if (legacyRaw) {
        try {
          const legacyKeys: VaultKeyItem[] = JSON.parse(legacyRaw);
          if (Array.isArray(legacyKeys) && legacyKeys.length > 0) {
            // Encrypt and save under v2
            const config = loadAuthConfig();
            const salt = config.saltBase64
              ? base64ToUint8Array(config.saltBase64)
              : generateRandomBytes(32);
            await saveEncryptedVaultKeysArray(legacyKeys, vaultKey, salt);
            localStorage.removeItem(LEGACY_VAULT_STORAGE_KEY);
            return legacyKeys;
          }
        } catch {
          // ignore corrupted legacy data
        }
      }
      return [];
    }

    const envelope: EncryptedVaultEnvelope = JSON.parse(raw);
    const keys = await decryptVaultData<VaultKeyItem[]>(envelope, vaultKey);
    return Array.isArray(keys) ? keys : [];
  } catch (err) {
    console.error("Failed to decrypt vault keys at rest:", err);
    throw new Error("Unable to decrypt vault keys with provided credentials.");
  }
}

/**
 * Encrypts and writes the complete key array to authenticated persistent storage.
 */
async function saveEncryptedVaultKeysArray(
  keys: VaultKeyItem[],
  vaultKey: CryptoKey,
  salt: Uint8Array,
): Promise<void> {
  const envelope = await encryptVaultData(keys, vaultKey, salt);
  localStorage.setItem(VAULT_ENCRYPTED_STORAGE_KEY, JSON.stringify(envelope));
}

/**
 * Adds an enrolled key into the encrypted vault container at rest.
 */
export async function saveEncryptedVaultKey(
  enrollment: AirGapEnrollmentKey,
  vaultKey: CryptoKey,
  salt: Uint8Array,
): Promise<VaultKeyItem> {
  const currentKeys = await loadEncryptedVaultKeys(vaultKey);
  const newItem: VaultKeyItem = {
    id: `key_${Date.now()}_${Math.random().toString(36).substring(2, 7)}`,
    fileName: enrollment.fileName,
    custodianId: enrollment.custodianId,
    custodianLabel: enrollment.custodianLabel,
    authType: enrollment.authType,
    shareDataJson: enrollment.shareDataJson,
    pqcPrivateKeyBase64: enrollment.pqcPrivateKeyBase64,
    passphrase: enrollment.passphrase,
    saltBase64: enrollment.saltBase64,
    enrolledAt: new Date().toISOString(),
  };

  const updated = [newItem, ...currentKeys];
  await saveEncryptedVaultKeysArray(updated, vaultKey, salt);
  return newItem;
}

/**
 * Deletes a key from the encrypted vault container at rest.
 */
export async function deleteEncryptedVaultKey(
  id: string,
  vaultKey: CryptoKey,
  salt: Uint8Array,
): Promise<void> {
  const currentKeys = await loadEncryptedVaultKeys(vaultKey);
  const updated = currentKeys.filter((k) => k.id !== id);
  await saveEncryptedVaultKeysArray(updated, vaultKey, salt);
}

/**
 * Wipes the entire encrypted storage (for vault factory reset).
 */
export function wipeVaultStorage(): void {
  localStorage.removeItem(VAULT_ENCRYPTED_STORAGE_KEY);
  localStorage.removeItem(VAULT_CONFIG_KEY);
  localStorage.removeItem(LEGACY_VAULT_STORAGE_KEY);
  localStorage.removeItem(LEGACY_CONFIG_KEY);
}

export interface RekeyVaultParams {
  currentPin: string;
  newPin: string;
  currentConfig: AuthConfig;
  currentSessionKey: CryptoKey;
  wrapBiometrics?: (rawKeyBase64: string, subtitle?: string) => Promise<BiometricWrapResult>;
}

export interface RekeyVaultResult {
  newConfig: AuthConfig;
  newSessionKey: CryptoKey;
  newSalt: Uint8Array;
  keys: VaultKeyItem[];
}

const PIN_PATTERN = /^\d{4,8}$/;

/**
 * Atomically rotates the Master PIN and re-encrypts all active vault keys under
 * a fresh 32-byte salt and newly derived AES-256-GCM key.
 * Preserves the previous encrypted envelope and AuthConfig if any step fails,
 * and always zeroes raw derived key buffers in `finally`.
 */
export async function rekeyEncryptedVault({
  currentPin,
  newPin,
  currentConfig,
  currentSessionKey,
  wrapBiometrics = wrapVaultKeyWithBiometrics,
}: RekeyVaultParams): Promise<RekeyVaultResult> {
  if (!PIN_PATTERN.test(currentPin)) {
    throw new Error("Current Master PIN must be 4 to 8 numeric digits.");
  }
  if (!PIN_PATTERN.test(newPin)) {
    throw new Error("New Master PIN must be 4 to 8 numeric digits.");
  }
  if (!currentConfig.isConfigured || !currentConfig.saltBase64 || !currentConfig.pinVerifier) {
    throw new Error("Vault security profile is not configured.");
  }

  const currentSalt = base64ToUint8Array(currentConfig.saltBase64);
  const candidateVerifier = await createPinVerifier(currentPin, currentSalt);
  if (candidateVerifier !== currentConfig.pinVerifier) {
    throw new Error("Current Master PIN is incorrect.");
  }

  const activeKeys = await loadEncryptedVaultKeys(currentSessionKey);
  const newSalt = generateRandomBytes(32);

  let newRawKeyBytes: Uint8Array | null = null;
  try {
    newRawKeyBytes = await deriveVaultKeyBytes(newPin, newSalt);
    const newSessionKey = await importVaultKey(newRawKeyBytes);
    const newPinVerifier = await createPinVerifier(newPin, newSalt);

    let biometricWrappedKeyBase64: string | undefined;
    if (currentConfig.useBiometrics) {
      const wrapResult = await wrapBiometrics(
        uint8ArrayToBase64(newRawKeyBytes),
        "Authenticate to re-bind your rotated vault key to Android Hardware Keystore",
      );
      if (!wrapResult.success || !wrapResult.wrappedKeyBase64) {
        throw new Error(
          wrapResult.error ||
            "Biometric hardware re-binding was not completed. Master PIN was not changed.",
        );
      }
      biometricWrappedKeyBase64 = wrapResult.wrappedKeyBase64;
    }

    const newEnvelope = await encryptVaultData(activeKeys, newSessionKey, newSalt);
    const serializedEnvelope = JSON.stringify(newEnvelope);
    const newConfig: AuthConfig = {
      isConfigured: true,
      saltBase64: uint8ArrayToBase64(newSalt),
      pinVerifier: newPinVerifier,
      useBiometrics: currentConfig.useBiometrics,
      ...(biometricWrappedKeyBase64 ? { biometricWrappedKeyBase64 } : {}),
    };

    const previousEnvelopeRaw = localStorage.getItem(VAULT_ENCRYPTED_STORAGE_KEY);
    localStorage.setItem(VAULT_ENCRYPTED_STORAGE_KEY, serializedEnvelope);
    try {
      saveAuthConfig(newConfig);
    } catch (err) {
      if (previousEnvelopeRaw === null) {
        localStorage.removeItem(VAULT_ENCRYPTED_STORAGE_KEY);
      } else {
        localStorage.setItem(VAULT_ENCRYPTED_STORAGE_KEY, previousEnvelopeRaw);
      }
      throw err;
    }

    return {
      newConfig,
      newSessionKey,
      newSalt,
      keys: activeKeys,
    };
  } finally {
    if (newRawKeyBytes) {
      newRawKeyBytes.fill(0);
    }
  }
}

export interface EnableBiometricsParams {
  currentPin: string;
  currentConfig: AuthConfig;
  wrapBiometrics?: (rawKeyBase64: string, subtitle?: string) => Promise<BiometricWrapResult>;
}

/**
 * Verifies the current Master PIN, derives the vault key bytes transiently, wraps them
 * in Android Hardware Keystore, zeroes the raw buffer, and persists updated AuthConfig.
 */
export async function enableVaultBiometrics({
  currentPin,
  currentConfig,
  wrapBiometrics = wrapVaultKeyWithBiometrics,
}: EnableBiometricsParams): Promise<AuthConfig> {
  if (!PIN_PATTERN.test(currentPin)) {
    throw new Error("Current Master PIN must be 4 to 8 numeric digits.");
  }
  if (!currentConfig.isConfigured || !currentConfig.saltBase64 || !currentConfig.pinVerifier) {
    throw new Error("Vault security profile is not configured.");
  }

  const salt = base64ToUint8Array(currentConfig.saltBase64);
  const candidateVerifier = await createPinVerifier(currentPin, salt);
  if (candidateVerifier !== currentConfig.pinVerifier) {
    throw new Error("Current Master PIN is incorrect.");
  }

  let rawKeyBytes: Uint8Array | null = null;
  try {
    rawKeyBytes = await deriveVaultKeyBytes(currentPin, salt);
    const wrapResult = await wrapBiometrics(
      uint8ArrayToBase64(rawKeyBytes),
      "Authenticate to bind your vault key to Android Hardware Keystore",
    );
    if (!wrapResult.success || !wrapResult.wrappedKeyBase64) {
      throw new Error(
        wrapResult.error || "Biometric hardware binding was not completed. Please try again.",
      );
    }

    const updatedConfig: AuthConfig = {
      ...currentConfig,
      useBiometrics: true,
      biometricWrappedKeyBase64: wrapResult.wrappedKeyBase64,
    };
    saveAuthConfig(updatedConfig);
    return updatedConfig;
  } finally {
    if (rawKeyBytes) {
      rawKeyBytes.fill(0);
    }
  }
}

export interface DisableBiometricsParams {
  currentConfig: AuthConfig;
  clearBiometrics?: () => Promise<void>;
}

/**
 * Clears the Android Hardware Keystore binding and removes the wrapped key from AuthConfig.
 */
export async function disableVaultBiometrics({
  currentConfig,
  clearBiometrics = clearBiometricKeystoreKey,
}: DisableBiometricsParams): Promise<AuthConfig> {
  await clearBiometrics();
  const { biometricWrappedKeyBase64: _removed, ...rest } = currentConfig;
  const updatedConfig: AuthConfig = {
    ...rest,
    useBiometrics: false,
  };
  saveAuthConfig(updatedConfig);
  return updatedConfig;
}
