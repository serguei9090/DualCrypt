import { Capacitor, registerPlugin } from "@capacitor/core";

/**
 * Capacitor Android Hardware Keystore + BiometricPrompt Bridge
 *
 * Replaces the legacy Tauri-only biometric stub with native Android Keystore
 * key wrapping/unwrapping bound to strong per-use biometric authentication.
 *
 * Strict Security Guardrail:
 * - ZERO simulation / ZERO auto-unlock mocks.
 * - Unwrapped vault key material is never persisted to localStorage or unencrypted preferences.
 */

export type BiometricAvailabilityStatus =
  | "available"
  | "none_enrolled"
  | "unavailable"
  | "unsupported_runtime";

export interface BiometricAvailability {
  available: boolean;
  hardwareBacked: boolean;
  status: BiometricAvailabilityStatus;
  reason?: string;
}

export type BiometricErrorCode = "USER_CANCELLED" | "KEY_INVALIDATED" | "UNAVAILABLE" | "ERROR";

export interface BiometricWrapResult {
  success: boolean;
  wrappedKeyBase64?: string;
  error?: string;
  code?: BiometricErrorCode;
}

export interface BiometricUnwrapResult {
  success: boolean;
  rawKeyBase64?: string;
  error?: string;
  code?: BiometricErrorCode;
}

interface BiometricKeystorePlugin {
  isAvailable(): Promise<BiometricAvailability>;
  authenticate(options: { title?: string; subtitle?: string }): Promise<{ success: boolean }>;
  wrapVaultKey(options: {
    rawKeyBase64: string;
    title?: string;
    subtitle?: string;
  }): Promise<{ wrappedKeyBase64: string }>;
  unwrapVaultKey(options: {
    wrappedKeyBase64: string;
    title?: string;
    subtitle?: string;
  }): Promise<{ rawKeyBase64: string }>;
  clearKey(): Promise<void>;
}

const BiometricKeystore = registerPlugin<BiometricKeystorePlugin>("BiometricKeystore");

export function isAndroidCapacitorRuntime(): boolean {
  return Capacitor.isNativePlatform() && Capacitor.getPlatform() === "android";
}

function classifyPluginError(err: unknown): { code: BiometricErrorCode; message: string } {
  const errObj = err as { code?: string; message?: string } | undefined;
  const rawCode = typeof errObj?.code === "string" ? errObj.code.toUpperCase() : "";
  const message =
    typeof errObj?.message === "string" && errObj.message.trim().length > 0
      ? errObj.message
      : "Hardware biometric operation failed. Please use your Master PIN.";

  if (rawCode === "KEY_INVALIDATED") {
    return { code: "KEY_INVALIDATED", message };
  }
  if (rawCode === "USER_CANCELLED") {
    return { code: "USER_CANCELLED", message };
  }
  if (rawCode === "UNAVAILABLE") {
    return { code: "UNAVAILABLE", message };
  }
  return { code: "ERROR", message };
}

export async function getBiometricAvailability(): Promise<BiometricAvailability> {
  if (!isAndroidCapacitorRuntime()) {
    return {
      available: false,
      hardwareBacked: false,
      status: "unsupported_runtime",
      reason:
        "Android Hardware Keystore biometrics require the native Android app. Unlock with your Master PIN in browser preview.",
    };
  }

  try {
    return await BiometricKeystore.isAvailable();
  } catch (err) {
    const classified = classifyPluginError(err);
    return {
      available: false,
      hardwareBacked: false,
      status: "unavailable",
      reason: classified.message,
    };
  }
}

export async function isBiometricHardwareAvailable(): Promise<boolean> {
  const availability = await getBiometricAvailability();
  return availability.available;
}

export async function wrapVaultKeyWithBiometrics(
  rawKeyBase64: string,
  subtitle = "Authenticate to bind your vault key to Android Hardware Keystore",
): Promise<BiometricWrapResult> {
  if (!isAndroidCapacitorRuntime()) {
    return {
      success: false,
      code: "UNAVAILABLE",
      error: "Android Hardware Keystore is unavailable in browser runtime.",
    };
  }

  try {
    const { wrappedKeyBase64 } = await BiometricKeystore.wrapVaultKey({
      rawKeyBase64,
      title: "Bind Hardware Biometrics",
      subtitle,
    });
    return { success: true, wrappedKeyBase64 };
  } catch (err) {
    const classified = classifyPluginError(err);
    return {
      success: false,
      code: classified.code,
      error: classified.message,
    };
  }
}

export async function unwrapVaultKeyWithBiometrics(
  wrappedKeyBase64: string,
  subtitle = "Authenticate to unlock DualCrypt Vault",
): Promise<BiometricUnwrapResult> {
  if (!isAndroidCapacitorRuntime()) {
    return {
      success: false,
      code: "UNAVAILABLE",
      error: "Android Hardware Keystore is unavailable in browser runtime. Enter your Master PIN.",
    };
  }

  try {
    const { rawKeyBase64 } = await BiometricKeystore.unwrapVaultKey({
      wrappedKeyBase64,
      title: "Unlock DualCrypt Vault",
      subtitle,
    });
    return { success: true, rawKeyBase64 };
  } catch (err) {
    const classified = classifyPluginError(err);
    return {
      success: false,
      code: classified.code,
      error: classified.message,
    };
  }
}

export async function authenticateWithBiometrics(
  reason = "Authenticate to access DualCrypt Key Vault",
): Promise<{ success: boolean; error?: string; code?: BiometricErrorCode }> {
  if (!isAndroidCapacitorRuntime()) {
    return {
      success: false,
      code: "UNAVAILABLE",
      error: "Biometric hardware unavailable in browser runtime. Please enter your Master PIN.",
    };
  }

  try {
    await BiometricKeystore.authenticate({
      title: "DualCrypt Authenticator",
      subtitle: reason,
    });
    return { success: true };
  } catch (err) {
    const classified = classifyPluginError(err);
    return {
      success: false,
      code: classified.code,
      error: classified.message,
    };
  }
}

export async function clearBiometricKeystoreKey(): Promise<void> {
  if (!isAndroidCapacitorRuntime()) {
    return;
  }

  try {
    await BiometricKeystore.clearKey();
  } catch {
    // Best-effort cleanup during factory reset
  }
}
