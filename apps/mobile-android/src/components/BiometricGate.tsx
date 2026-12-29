import { AlertCircle, Fingerprint, Lock, RotateCcw, Shield } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import {
  type BiometricAvailability,
  getBiometricAvailability,
  unwrapVaultKeyWithBiometrics,
  wrapVaultKeyWithBiometrics,
} from "../lib/biometricAuth";
import {
  base64ToUint8Array,
  createPinVerifier,
  deriveVaultKeyBytes,
  generateRandomBytes,
  importVaultKey,
  uint8ArrayToBase64,
} from "../lib/cryptoVault";
import { type AuthConfig, saveAuthConfig } from "../lib/vaultStorage";
import { ResetVaultModal } from "./ResetVaultModal";
import { AlertBanner } from "./ui/AlertBanner";

export function sanitizePinInput(value: string): string {
  return value.replace(/\D/g, "").slice(0, 8);
}

export function isValidMasterPin(pin: string): boolean {
  return /^\d{4,8}$/.test(pin);
}

interface BiometricGateProps {
  config: AuthConfig;
  theme: "dark" | "light";
  onUnlocked: (sessionKey: CryptoKey, salt: Uint8Array) => Promise<void> | void;
  onConfigured: (newConfig: AuthConfig) => void;
  onVaultReset: () => Promise<void> | void;
}

export const BiometricGate: React.FC<BiometricGateProps> = ({
  config,
  theme,
  onUnlocked,
  onConfigured,
  onVaultReset,
}) => {
  // First-time setup state
  const [setupPin, setSetupPin] = useState("");
  const [confirmPin, setConfirmPin] = useState("");
  const [enableBiometrics, setEnableBiometrics] = useState(true);
  const [setupError, setSetupError] = useState<string | null>(null);
  const [isProcessing, setIsProcessing] = useState(false);

  // Unlock state
  const [unlockPin, setUnlockPin] = useState("");
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [isPrompting, setIsPrompting] = useState(false);
  const [biometricAvailability, setBiometricAvailability] = useState<BiometricAvailability | null>(
    null,
  );
  const [biometricInvalidated, setBiometricInvalidated] = useState(false);
  const [showResetModal, setShowResetModal] = useState(false);

  useEffect(() => {
    let active = true;
    getBiometricAvailability().then((avail) => {
      if (!active) return;
      setBiometricAvailability(avail);
      if (!avail.available) {
        setEnableBiometrics(false);
      }
    });
    return () => {
      active = false;
    };
  }, []);

  const hardwareAvailable = biometricAvailability?.available === true;
  const needsBiometricRewrap =
    hardwareAvailable &&
    (biometricInvalidated || (config.useBiometrics && !config.biometricWrappedKeyBase64));
  const canUseBiometricUnlock =
    config.useBiometrics &&
    Boolean(config.biometricWrappedKeyBase64) &&
    hardwareAvailable &&
    !biometricInvalidated;

  const handleSetupSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidMasterPin(setupPin)) {
      setSetupError("Master PIN must be 4 to 8 numeric digits.");
      return;
    }
    if (setupPin !== confirmPin) {
      setSetupError("PIN confirmation does not match.");
      return;
    }

    setIsProcessing(true);
    setSetupError(null);

    let rawKeyBytes: Uint8Array | null = null;
    try {
      const salt = generateRandomBytes(32);
      rawKeyBytes = await deriveVaultKeyBytes(setupPin, salt);
      const vaultKey = await importVaultKey(rawKeyBytes);
      const pinVerifier = await createPinVerifier(setupPin, salt);

      let useBiometrics = false;
      let biometricWrappedKeyBase64: string | undefined;

      if (enableBiometrics && hardwareAvailable) {
        const wrapResult = await wrapVaultKeyWithBiometrics(
          uint8ArrayToBase64(rawKeyBytes),
          "Authenticate to bind your vault key to Android Hardware Keystore",
        );

        if (!wrapResult.success || !wrapResult.wrappedKeyBase64) {
          setSetupError(
            wrapResult.error ||
              "Biometric key binding was not completed. Confirm biometrics or uncheck Enable Biometrics to continue with Master PIN only.",
          );
          return;
        }

        useBiometrics = true;
        biometricWrappedKeyBase64 = wrapResult.wrappedKeyBase64;
      }

      const newConfig: AuthConfig = {
        isConfigured: true,
        saltBase64: uint8ArrayToBase64(salt),
        pinVerifier,
        useBiometrics,
        ...(biometricWrappedKeyBase64 ? { biometricWrappedKeyBase64 } : {}),
      };

      saveAuthConfig(newConfig);
      onConfigured(newConfig);
      setSetupPin("");
      setConfirmPin("");
      await onUnlocked(vaultKey, salt);
    } catch (err) {
      setSetupError(`Failed to initialize cryptographic vault: ${String(err)}`);
    } finally {
      if (rawKeyBytes) {
        rawKeyBytes.fill(0);
      }
      setIsProcessing(false);
    }
  };

  const handleBiometricAuth = async () => {
    if (!config.biometricWrappedKeyBase64) {
      setUnlockError("No hardware-wrapped key found. Enter your Master PIN to unlock.");
      return;
    }

    setIsPrompting(true);
    setUnlockError(null);

    let rawKeyBytes: Uint8Array | null = null;
    try {
      const result = await unwrapVaultKeyWithBiometrics(
        config.biometricWrappedKeyBase64,
        "Authenticate to unlock DualCrypt Vault",
      );

      if (result.success && result.rawKeyBase64) {
        rawKeyBytes = base64ToUint8Array(result.rawKeyBase64);
        const vaultKey = await importVaultKey(rawKeyBytes);
        const salt = base64ToUint8Array(config.saltBase64);
        await onUnlocked(vaultKey, salt);
        return;
      }

      if (result.code === "KEY_INVALIDATED") {
        setBiometricInvalidated(true);
        setUnlockError(
          result.error ||
            "Biometric credentials changed on this device. Enter your Master PIN to unlock and automatically re-bind hardware biometrics.",
        );
        return;
      }

      if (result.error) {
        setUnlockError(result.error);
      }
    } catch (err) {
      setUnlockError(`Biometric unlock failed: ${String(err)}`);
    } finally {
      if (rawKeyBytes) {
        rawKeyBytes.fill(0);
      }
      setIsPrompting(false);
    }
  };

  const handlePinUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isValidMasterPin(unlockPin)) {
      setUnlockError("Master PIN must be 4 to 8 numeric digits.");
      return;
    }

    setIsProcessing(true);
    setUnlockError(null);

    let rawKeyBytes: Uint8Array | null = null;
    try {
      const salt = base64ToUint8Array(config.saltBase64);
      const candidateVerifier = await createPinVerifier(unlockPin, salt);

      if (candidateVerifier !== config.pinVerifier) {
        setUnlockError("Incorrect Master PIN. Key derivation rejected.");
        return;
      }

      rawKeyBytes = await deriveVaultKeyBytes(unlockPin, salt);
      const vaultKey = await importVaultKey(rawKeyBytes);

      if (needsBiometricRewrap) {
        const rewrapResult = await wrapVaultKeyWithBiometrics(
          uint8ArrayToBase64(rawKeyBytes),
          "Re-bind your vault key to Android Hardware Keystore",
        );

        if (rewrapResult.success && rewrapResult.wrappedKeyBase64) {
          const updatedConfig: AuthConfig = {
            ...config,
            useBiometrics: true,
            biometricWrappedKeyBase64: rewrapResult.wrappedKeyBase64,
          };
          saveAuthConfig(updatedConfig);
          onConfigured(updatedConfig);
          setBiometricInvalidated(false);
        }
      }

      setUnlockPin("");
      await onUnlocked(vaultKey, salt);
    } catch (err) {
      setUnlockError(`Unlock error: ${String(err)}`);
    } finally {
      if (rawKeyBytes) {
        rawKeyBytes.fill(0);
      }
      setIsProcessing(false);
    }
  };

  const handleConfirmVaultReset = async () => {
    setShowResetModal(false);
    setUnlockPin("");
    setUnlockError(null);
    setBiometricInvalidated(false);
    await onVaultReset();
  };

  if (!config.isConfigured) {
    return (
      <div className="w-full max-w-sm mx-auto space-y-6 py-6 animate-in fade-in">
        <div className="text-center space-y-2">
          <div
            className={`w-16 h-16 rounded-2xl border flex items-center justify-center mx-auto ${
              theme === "dark"
                ? "bg-cyan-500/10 border-cyan-500/30 text-cyan-400 shadow-[0_0_25px_rgba(6,182,212,0.2)]"
                : "bg-cyan-50 border-cyan-300 text-cyan-600 shadow-sm"
            }`}
          >
            <Shield className="w-8 h-8" />
          </div>
          <h2 className={`text-lg font-bold ${theme === "dark" ? "text-white" : "text-slate-900"}`}>
            Setup Authenticator Security
          </h2>
          <p
            className={`text-xs max-w-xs mx-auto ${
              theme === "dark" ? "text-slate-400" : "text-slate-500"
            }`}
          >
            Configure your Master PIN and biometric hardware protection to secure offline key
            shares.
          </p>
        </div>

        <form onSubmit={handleSetupSubmit} className="space-y-4">
          <div className="space-y-1">
            <label
              htmlFor="setup-pin"
              className={`text-xs font-semibold ${
                theme === "dark" ? "text-slate-300" : "text-slate-700"
              }`}
            >
              Create 4-8 Digit Master PIN
            </label>
            <input
              id="setup-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              maxLength={8}
              required
              value={setupPin}
              onChange={(e) => setSetupPin(sanitizePinInput(e.target.value))}
              placeholder="••••"
              className={`w-full text-center tracking-widest font-mono text-base rounded-xl border px-3 py-2.5 transition-all focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                theme === "dark"
                  ? "border-slate-800 bg-slate-950 text-white placeholder-slate-600 focus:border-cyan-500"
                  : "border-slate-300 bg-white text-slate-900 focus:border-cyan-600 shadow-sm"
              }`}
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="confirm-pin"
              className={`text-xs font-semibold ${
                theme === "dark" ? "text-slate-300" : "text-slate-700"
              }`}
            >
              Confirm Master PIN
            </label>
            <input
              id="confirm-pin"
              type="password"
              inputMode="numeric"
              pattern="[0-9]*"
              autoComplete="off"
              maxLength={8}
              required
              value={confirmPin}
              onChange={(e) => setConfirmPin(sanitizePinInput(e.target.value))}
              placeholder="••••"
              className={`w-full text-center tracking-widest font-mono text-base rounded-xl border px-3 py-2.5 transition-all focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                theme === "dark"
                  ? "border-slate-800 bg-slate-950 text-white placeholder-slate-600 focus:border-cyan-500"
                  : "border-slate-300 bg-white text-slate-900 focus:border-cyan-600 shadow-sm"
              }`}
            />
          </div>

          <label
            className={`flex items-center gap-2.5 p-3 rounded-xl border ${
              hardwareAvailable ? "cursor-pointer" : "opacity-75 cursor-not-allowed"
            } ${
              theme === "dark"
                ? "bg-slate-900 border-slate-800 text-slate-200"
                : "bg-white border-slate-200 text-slate-800 shadow-sm"
            }`}
          >
            <input
              type="checkbox"
              checked={enableBiometrics && hardwareAvailable}
              disabled={!hardwareAvailable}
              onChange={(e) => setEnableBiometrics(e.target.checked)}
              className="h-4 w-4 rounded accent-cyan-500 cursor-pointer disabled:cursor-not-allowed"
            />
            <div className="text-left">
              <span className="text-xs font-semibold flex items-center gap-1.5">
                <Fingerprint className="w-4 h-4 text-cyan-500" />
                <span>Enable Biometrics (Fingerprint / Face)</span>
              </span>
              <span
                className={`text-[10px] block mt-0.5 ${
                  theme === "dark" ? "text-slate-400" : "text-slate-500"
                }`}
              >
                {hardwareAvailable
                  ? "Wrap vault key in Android Hardware Keystore for instant biometric unlock."
                  : biometricAvailability?.reason ||
                    "Android Hardware Keystore biometrics unavailable on this runtime — Master PIN will be used."}
              </span>
            </div>
          </label>

          {setupError && (
            <AlertBanner as="p" className="text-xs text-rose-400 font-mono text-center">
              {setupError}
            </AlertBanner>
          )}

          <button
            type="submit"
            disabled={isProcessing}
            className="w-full py-3 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black font-bold text-sm shadow-[0_0_20px_rgba(6,182,212,0.3)] transition-all cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
          >
            {isProcessing
              ? "Deriving Master Key (PBKDF2)..."
              : "Save Security Profile & Enter Vault"}
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="w-full max-w-sm mx-auto flex flex-col items-center py-8 text-center animate-in fade-in">
      {/* Centered Cyan Lock Icon Badge */}
      <div
        className={`w-16 h-16 rounded-2xl border flex items-center justify-center mb-6 ${
          theme === "dark"
            ? "bg-[#0E1525] border-cyan-500/30 text-cyan-400 shadow-[0_0_32px_rgba(6,182,212,0.16),inset_0_0_12px_rgba(6,182,212,0.08)]"
            : "bg-white border-cyan-300 text-cyan-600 shadow-md"
        }`}
      >
        <Lock className="w-7 h-7" />
      </div>

      {/* Lock Screen Heading & Subtitle */}
      <h2
        className={`text-[21px] font-bold tracking-tight ${
          theme === "dark" ? "text-white" : "text-slate-900"
        }`}
      >
        DualCrypt Authenticator Locked
      </h2>
      <p
        className={`text-[13px] mt-1.5 mb-7 max-w-xs ${
          theme === "dark" ? "text-slate-400" : "text-slate-500"
        }`}
      >
        Authenticate to access your offline custodian keys.
      </p>

      {/* Biometric Unlock Section */}
      {canUseBiometricUnlock ? (
        <section className="w-full" aria-label="Biometric unlock">
          <button
            type="button"
            onClick={handleBiometricAuth}
            disabled={isPrompting || isProcessing}
            className="w-full min-h-12 py-2.5 px-3 rounded-xl bg-cyan-500 hover:bg-cyan-400 active:scale-[0.99] text-[#070B12] font-semibold text-[15px] flex items-center justify-center gap-2.5 shadow-[0_0_24px_rgba(6,182,212,0.28)] transition-all cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
          >
            <Fingerprint className="w-5 h-5" />
            <span>
              {isPrompting ? "Verifying Platform Biometric..." : "Touch Fingerprint / Face Unlock"}
            </span>
          </button>
          <p
            className={`text-[11.5px] text-center mt-3 tracking-wide ${
              theme === "dark" ? "text-slate-400/90" : "text-slate-500"
            }`}
          >
            Android Hardware Keystore bound · Instant vault decryption
          </p>
        </section>
      ) : (
        <section className="w-full" aria-label="Biometric status">
          <div
            className={`w-full rounded-xl border px-3.5 py-2.5 text-left text-[11.5px] leading-relaxed ${
              biometricInvalidated
                ? theme === "dark"
                  ? "bg-amber-950/25 border-amber-500/35 text-amber-200"
                  : "bg-amber-50 border-amber-300 text-amber-900"
                : theme === "dark"
                  ? "bg-slate-900/70 border-slate-800 text-slate-400"
                  : "bg-slate-50 border-slate-200 text-slate-600"
            }`}
          >
            {biometricInvalidated
              ? "Hardware biometrics were invalidated after device security changes. Enter your Master PIN below to unlock and automatically re-bind biometrics."
              : config.useBiometrics && !config.biometricWrappedKeyBase64 && hardwareAvailable
                ? "Enter your Master PIN once to bind your vault key to Android Hardware Keystore."
                : biometricAvailability?.reason ||
                  "Biometric hardware unlock is unavailable on this runtime. Enter your Master PIN below."}
          </div>
        </section>
      )}

      {/* Divider: OR MASTER PIN */}
      <div className="w-full flex items-center gap-3 my-6" aria-hidden="true">
        <div className={`flex-1 h-px ${theme === "dark" ? "bg-slate-800/90" : "bg-slate-300"}`} />
        <span
          className={`font-mono text-[10.5px] font-medium tracking-[0.18em] uppercase ${
            theme === "dark" ? "text-slate-500" : "text-slate-400"
          }`}
        >
          OR MASTER PIN
        </span>
        <div className={`flex-1 h-px ${theme === "dark" ? "bg-slate-800/90" : "bg-slate-300"}`} />
      </div>

      {/* Master PIN Input & Unlock Row */}
      <section className="w-full" aria-label="Master PIN unlock">
        <form onSubmit={handlePinUnlock} className="w-full flex flex-wrap items-center gap-2.5">
          <input
            aria-label="4-8 Digit Numeric PIN"
            type="password"
            inputMode="numeric"
            pattern="[0-9]*"
            autoComplete="off"
            maxLength={8}
            value={unlockPin}
            onChange={(e) => setUnlockPin(sanitizePinInput(e.target.value))}
            placeholder="4-8 Digit Numeric PIN"
            className={`flex-1 min-w-0 min-h-11 py-2 rounded-xl border px-4 text-center text-sm font-mono tracking-[0.25em] placeholder:font-sans placeholder:tracking-normal outline-none transition-colors focus-visible:ring-2 focus-visible:ring-cyan-500 ${
              theme === "dark"
                ? "bg-[#0B111E] border-slate-800 text-white placeholder:text-slate-500 focus:border-cyan-500/60"
                : "bg-white border-slate-300 text-slate-900 placeholder:text-slate-400 focus:border-cyan-600 shadow-sm"
            }`}
          />
          <button
            type="submit"
            disabled={isProcessing || isPrompting}
            className={`min-h-11 py-2 px-5 rounded-xl border font-medium text-sm transition-colors shrink-0 cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
              theme === "dark"
                ? "bg-[#161F33] hover:bg-slate-800 border-slate-700/70 text-slate-200"
                : "bg-slate-800 hover:bg-slate-900 border-slate-800 text-white"
            }`}
          >
            {isProcessing ? "Verifying..." : "Unlock"}
          </button>
        </form>

        {unlockError && (
          <AlertBanner className="mt-3 p-3 rounded-xl border border-rose-500/30 bg-rose-950/20 text-rose-400 text-xs flex items-start gap-2 text-left">
            <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
            <p className="font-mono text-[11px]">{unlockError}</p>
          </AlertBanner>
        )}

        {/* Reset Vault Text Button */}
        <div className="w-full flex justify-center mt-5">
          <button
            type="button"
            onClick={() => setShowResetModal(true)}
            className={`inline-flex items-center gap-1.5 text-xs transition-colors py-1 px-2 rounded-lg cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
              theme === "dark"
                ? "text-slate-400 hover:text-slate-200"
                : "text-slate-500 hover:text-slate-800"
            }`}
          >
            <RotateCcw className="w-3.5 h-3.5 text-slate-500" />
            <span>Forgot Master PIN? Reset Vault</span>
          </button>
        </div>
      </section>

      <ResetVaultModal
        isOpen={showResetModal}
        theme={theme}
        onClose={() => setShowResetModal(false)}
        onConfirmReset={handleConfirmVaultReset}
      />
    </div>
  );
};
