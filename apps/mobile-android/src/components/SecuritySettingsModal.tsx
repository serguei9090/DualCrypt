import { AlertCircle, CheckCircle2, Fingerprint, Hash, Key, Timer } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import {
  AUTO_LOCK_TIMEOUT_OPTIONS,
  type AutoLockPolicy,
  type AutoLockTimeoutMs,
} from "../lib/autoLockPolicy";
import { type BiometricAvailability, getBiometricAvailability } from "../lib/biometricAuth";
import {
  type AuthConfig,
  disableVaultBiometrics,
  enableVaultBiometrics,
  rekeyEncryptedVault,
  type VaultKeyItem,
} from "../lib/vaultStorage";
import { AccessibleDialog } from "./AccessibleDialog";
import { isValidMasterPin, sanitizePinInput } from "./BiometricGate";

export interface SecuritySettingsModalProps {
  open: boolean;
  theme: "dark" | "light";
  authConfig: AuthConfig;
  sessionKey: CryptoKey | null;
  autoLockPolicy: AutoLockPolicy;
  onClose: () => void;
  onAutoLockPolicyChange: (policy: AutoLockPolicy) => void;
  onAuthConfigUpdated: (config: AuthConfig) => void;
  onVaultRekeyed: (result: {
    newConfig: AuthConfig;
    newSessionKey: CryptoKey;
    newSalt: Uint8Array;
    keys: VaultKeyItem[];
  }) => void;
}

export const SecuritySettingsModal: React.FC<SecuritySettingsModalProps> = ({
  open,
  theme,
  authConfig,
  sessionKey,
  autoLockPolicy,
  onClose,
  onAutoLockPolicyChange,
  onAuthConfigUpdated,
  onVaultRekeyed,
}) => {
  const [biometricAvailability, setBiometricAvailability] = useState<BiometricAvailability | null>(
    null,
  );
  const [showBiometricPinPrompt, setShowBiometricPinPrompt] = useState(false);
  const [biometricPin, setBiometricPin] = useState("");
  const [isUpdatingBiometrics, setIsUpdatingBiometrics] = useState(false);
  const [biometricError, setBiometricError] = useState<string | null>(null);
  const [biometricSuccess, setBiometricSuccess] = useState<string | null>(null);

  const [showPinDrawer, setShowPinDrawer] = useState(false);
  const [currentPin, setCurrentPin] = useState("");
  const [newPin, setNewPin] = useState("");
  const [confirmNewPin, setConfirmNewPin] = useState("");
  const [isRotatingPin, setIsRotatingPin] = useState(false);
  const [pinError, setPinError] = useState<string | null>(null);
  const [pinSuccess, setPinSuccess] = useState<string | null>(null);

  const isBusy = isUpdatingBiometrics || isRotatingPin;

  useEffect(() => {
    if (!open) {
      setShowBiometricPinPrompt(false);
      setBiometricPin("");
      setBiometricError(null);
      setBiometricSuccess(null);
      setShowPinDrawer(false);
      setCurrentPin("");
      setNewPin("");
      setConfirmNewPin("");
      setPinError(null);
      setPinSuccess(null);
      return;
    }

    let active = true;
    getBiometricAvailability().then((avail) => {
      if (active) {
        setBiometricAvailability(avail);
      }
    });
    return () => {
      active = false;
    };
  }, [open]);

  const hardwareAvailable = biometricAvailability?.available === true;
  const biometricSwitchDisabled = isBusy || (!authConfig.useBiometrics && !hardwareAvailable);

  const handleToggleLockOnBackground = () => {
    onAutoLockPolicyChange({
      ...autoLockPolicy,
      lockOnBackground: !autoLockPolicy.lockOnBackground,
    });
  };

  const handleSelectTimeout = (inactivityTimeoutMs: AutoLockTimeoutMs) => {
    onAutoLockPolicyChange({
      ...autoLockPolicy,
      inactivityTimeoutMs,
    });
  };

  const handleBiometricSwitchClick = async () => {
    if (biometricSwitchDisabled) return;
    setBiometricError(null);
    setBiometricSuccess(null);

    if (authConfig.useBiometrics) {
      setIsUpdatingBiometrics(true);
      try {
        const updatedConfig = await disableVaultBiometrics({ currentConfig: authConfig });
        onAuthConfigUpdated(updatedConfig);
        setShowBiometricPinPrompt(false);
        setBiometricPin("");
        setBiometricSuccess("Hardware biometric unlock disabled. Master PIN remains active.");
      } catch (err) {
        setBiometricError(
          err instanceof Error ? err.message : "Failed to disable hardware biometrics.",
        );
      } finally {
        setIsUpdatingBiometrics(false);
      }
      return;
    }

    // Enabling biometrics requires verifying the current Master PIN first
    setShowBiometricPinPrompt((prev) => !prev);
    setBiometricPin("");
  };

  const handleEnableBiometricsSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBiometricError(null);
    setBiometricSuccess(null);

    if (!isValidMasterPin(biometricPin)) {
      setBiometricError("Enter your 4 to 8 digit current Master PIN.");
      return;
    }

    setIsUpdatingBiometrics(true);
    try {
      const updatedConfig = await enableVaultBiometrics({
        currentPin: biometricPin,
        currentConfig: authConfig,
      });
      onAuthConfigUpdated(updatedConfig);
      setBiometricPin("");
      setShowBiometricPinPrompt(false);
      setBiometricSuccess("Vault key bound to Android Hardware Keystore.");
    } catch (err) {
      setBiometricError(err instanceof Error ? err.message : "Unable to bind hardware biometrics.");
    } finally {
      setIsUpdatingBiometrics(false);
    }
  };

  const handlePinRotationSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPinError(null);
    setPinSuccess(null);

    if (!sessionKey) {
      setPinError("Active vault session is required to rotate the Master PIN.");
      return;
    }
    if (!isValidMasterPin(currentPin)) {
      setPinError("Current Master PIN must be 4 to 8 numeric digits.");
      return;
    }
    if (!isValidMasterPin(newPin)) {
      setPinError("New Master PIN must be 4 to 8 numeric digits.");
      return;
    }
    if (newPin !== confirmNewPin) {
      setPinError("New PIN confirmation does not match.");
      return;
    }

    setIsRotatingPin(true);
    try {
      const result = await rekeyEncryptedVault({
        currentPin,
        newPin,
        currentConfig: authConfig,
        currentSessionKey: sessionKey,
      });
      onVaultRekeyed(result);
      setCurrentPin("");
      setNewPin("");
      setConfirmNewPin("");
      setShowPinDrawer(false);
      setPinSuccess("Master PIN updated and all stored keys re-encrypted.");
    } catch (err) {
      setPinError(err instanceof Error ? err.message : "Failed to rotate Master PIN.");
    } finally {
      setIsRotatingPin(false);
    }
  };

  const isDark = theme === "dark";

  const cardClass = isDark ? "bg-slate-900/80 border-slate-800/90" : "bg-slate-50 border-slate-200";
  const inputClass = isDark
    ? "bg-[#080b13] border-slate-800 text-white placeholder:text-slate-500 focus:border-cyan-500"
    : "bg-white border-slate-300 text-slate-900 placeholder:text-slate-400 focus:border-cyan-600";

  return (
    <AccessibleDialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen && !isBusy) {
          onClose();
        }
      }}
      title="Security Settings"
      description="Enclave Session & Credentials"
      closeLabel="Close Security Settings"
      showCloseButton={!isBusy}
      closeOnOverlayClick={!isBusy}
      contentClassName={`max-w-sm max-h-[90vh] flex flex-col overflow-hidden p-0 ${
        isDark
          ? "bg-[#0e131f] border-slate-800 text-slate-100"
          : "bg-white border-slate-200 text-slate-900"
      }`}
      headerClassName={`px-4 pt-4 pb-3 ${isDark ? "border-slate-800/80" : "border-slate-200"}`}
      titleClassName={`text-lg font-bold font-sans tracking-tight ${
        isDark ? "text-white" : "text-slate-900"
      }`}
      descriptionClassName={`text-[11px] font-mono mt-0.5 ${
        isDark ? "text-slate-400" : "text-slate-500"
      }`}
      closeButtonClassName={
        isDark ? "text-slate-400 hover:text-white" : "text-slate-500 hover:text-slate-900"
      }
    >
      {/* Modal Body */}
      <div className="p-4 flex flex-col gap-3.5 overflow-y-auto flex-1">
        {/* Section 1: Auto-Lock Policy */}
        <section className={`rounded-xl border p-3.5 flex flex-col gap-3 ${cardClass}`}>
          <div className="flex items-center justify-between">
            <span
              className={`font-mono text-[11px] font-semibold uppercase tracking-wider ${
                isDark ? "text-cyan-400" : "text-cyan-700"
              }`}
            >
              Auto-Lock Policy
            </span>
            <Timer
              className={`w-4 h-4 ${isDark ? "text-cyan-400" : "text-cyan-600"}`}
              aria-hidden="true"
            />
          </div>

          <div className="flex items-center justify-between gap-3 min-h-[36px]">
            <span className={`text-xs font-medium ${isDark ? "text-slate-200" : "text-slate-800"}`}>
              Lock immediately on background
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={autoLockPolicy.lockOnBackground}
              aria-label="Lock immediately on background"
              onClick={handleToggleLockOnBackground}
              className={`relative w-11 h-6 rounded-full transition-colors duration-150 shrink-0 cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                autoLockPolicy.lockOnBackground
                  ? "bg-cyan-500"
                  : isDark
                    ? "bg-slate-700"
                    : "bg-slate-300"
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform duration-150 ${
                  autoLockPolicy.lockOnBackground
                    ? "translate-x-5 bg-[#070B12]"
                    : isDark
                      ? "translate-x-0 bg-slate-300"
                      : "translate-x-0 bg-white shadow-sm"
                }`}
              />
            </button>
          </div>

          <fieldset
            className={`grid grid-cols-4 gap-1 p-1 rounded-xl border ${
              isDark ? "bg-[#080b13] border-slate-800/90" : "bg-slate-200/70 border-slate-300/70"
            }`}
          >
            <legend className="sr-only">Inactivity timeout</legend>
            {AUTO_LOCK_TIMEOUT_OPTIONS.map((option) => {
              const selected = autoLockPolicy.inactivityTimeoutMs === option.value;
              return (
                <button
                  key={option.label}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => handleSelectTimeout(option.value)}
                  className={`h-8 rounded-lg font-mono text-xs transition-all duration-150 cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                    selected
                      ? "bg-cyan-500 text-[#070B12] font-bold shadow-sm"
                      : isDark
                        ? "text-slate-400 hover:text-slate-200"
                        : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {option.label}
                </button>
              );
            })}
          </fieldset>
        </section>

        {/* Section 2: Hardware Biometrics */}
        <section className={`rounded-xl border p-3.5 flex flex-col gap-2.5 ${cardClass}`}>
          <div className="flex items-center justify-between">
            <span
              className={`font-mono text-[11px] font-semibold uppercase tracking-wider ${
                isDark ? "text-cyan-400" : "text-cyan-700"
              }`}
            >
              Hardware Biometrics
            </span>
            <Fingerprint
              className={`w-4 h-4 ${isDark ? "text-emerald-400" : "text-emerald-600"}`}
              aria-hidden="true"
            />
          </div>

          <div className="flex items-center justify-between gap-3 min-h-[36px]">
            <span className={`text-xs font-medium ${isDark ? "text-slate-200" : "text-slate-800"}`}>
              Android Hardware Keystore Unlock
            </span>
            <button
              type="button"
              role="switch"
              aria-checked={authConfig.useBiometrics}
              aria-label="Android Hardware Keystore Unlock"
              disabled={biometricSwitchDisabled}
              onClick={handleBiometricSwitchClick}
              className={`relative w-11 h-6 rounded-full transition-colors duration-150 shrink-0 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                biometricSwitchDisabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer"
              } ${
                authConfig.useBiometrics ? "bg-cyan-500" : isDark ? "bg-slate-700" : "bg-slate-300"
              }`}
            >
              <span
                className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full transition-transform duration-150 ${
                  authConfig.useBiometrics
                    ? "translate-x-5 bg-[#070B12]"
                    : isDark
                      ? "translate-x-0 bg-slate-300"
                      : "translate-x-0 bg-white shadow-sm"
                }`}
              />
            </button>
          </div>

          <p
            className={`text-[11px] leading-relaxed ${isDark ? "text-slate-400" : "text-slate-600"}`}
          >
            {hardwareAvailable
              ? "Fingerprint or face unlock bound to device keystore"
              : biometricAvailability?.reason ||
                "Android Hardware Keystore biometrics unavailable on this runtime."}
          </p>

          {showBiometricPinPrompt && !authConfig.useBiometrics && (
            <form
              onSubmit={handleEnableBiometricsSubmit}
              className={`pt-2.5 border-t space-y-2.5 ${
                isDark ? "border-slate-800" : "border-slate-200"
              }`}
            >
              <div className="space-y-1">
                <label
                  htmlFor="biometric-enable-pin"
                  className={`block text-[11px] font-semibold ${
                    isDark ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Verify Current Master PIN
                </label>
                <input
                  id="biometric-enable-pin"
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  maxLength={8}
                  value={biometricPin}
                  onChange={(e) => setBiometricPin(sanitizePinInput(e.target.value))}
                  placeholder="4-8 digit Master PIN"
                  className={`w-full h-10 px-3 rounded-xl border font-mono text-xs focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${inputClass}`}
                />
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={isUpdatingBiometrics}
                  onClick={() => {
                    setShowBiometricPinPrompt(false);
                    setBiometricPin("");
                    setBiometricError(null);
                  }}
                  className={`flex-1 py-2 rounded-xl text-xs font-semibold border cursor-pointer disabled:opacity-50 ${
                    isDark
                      ? "bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800"
                      : "bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isUpdatingBiometrics}
                  className="flex-1 py-2 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-[#070B12] cursor-pointer disabled:opacity-50"
                >
                  {isUpdatingBiometrics ? "Binding..." : "Verify & Enable"}
                </button>
              </div>
            </form>
          )}

          {biometricError && (
            <div
              role="alert"
              className={`p-2.5 rounded-lg border text-[11px] font-mono flex items-start gap-2 ${
                isDark
                  ? "bg-rose-950/30 border-rose-500/30 text-rose-300"
                  : "bg-rose-50 border-rose-200 text-rose-800"
              }`}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{biometricError}</span>
            </div>
          )}

          {biometricSuccess && (
            <output
              className={`p-2.5 rounded-lg border text-[11px] font-mono flex items-start gap-2 ${
                isDark
                  ? "bg-emerald-950/30 border-emerald-500/30 text-emerald-300"
                  : "bg-emerald-50 border-emerald-200 text-emerald-800"
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{biometricSuccess}</span>
            </output>
          )}
        </section>

        {/* Section 3: Change Master PIN */}
        <section className={`rounded-xl border p-3.5 flex flex-col gap-2.5 ${cardClass}`}>
          <div className="flex items-center justify-between">
            <span
              className={`font-mono text-[11px] font-semibold uppercase tracking-wider ${
                isDark ? "text-cyan-400" : "text-cyan-700"
              }`}
            >
              Change Master PIN
            </span>
            <Hash
              className={`w-4 h-4 ${isDark ? "text-slate-400" : "text-slate-500"}`}
              aria-hidden="true"
            />
          </div>

          <button
            type="button"
            disabled={isBusy}
            aria-expanded={showPinDrawer}
            onClick={() => {
              setShowPinDrawer((prev) => !prev);
              setPinError(null);
              setPinSuccess(null);
            }}
            className={`w-full h-11 rounded-xl border text-xs font-semibold flex items-center justify-center gap-2 transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
              isDark
                ? "bg-[#080b13] border-slate-700/80 text-slate-100 hover:bg-slate-800"
                : "bg-white border-slate-300 text-slate-800 hover:bg-slate-100 shadow-sm"
            }`}
          >
            <Key
              className={`w-4 h-4 ${isDark ? "text-cyan-400" : "text-cyan-600"}`}
              aria-hidden="true"
            />
            <span>Update Master PIN</span>
          </button>

          {showPinDrawer && (
            <form
              onSubmit={handlePinRotationSubmit}
              className={`pt-2.5 border-t flex flex-col gap-2.5 ${
                isDark ? "border-slate-800" : "border-slate-200"
              }`}
            >
              <p
                className={`font-mono text-[10px] leading-relaxed ${
                  isDark ? "text-emerald-400" : "text-emerald-700"
                }`}
              >
                Keys remain encrypted in enclave during PIN rotation.
              </p>

              <div className="space-y-1">
                <label
                  htmlFor="settings-current-pin"
                  className={`block text-[11px] font-semibold ${
                    isDark ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Current Master PIN
                </label>
                <input
                  id="settings-current-pin"
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  maxLength={8}
                  required
                  value={currentPin}
                  onChange={(e) => setCurrentPin(sanitizePinInput(e.target.value))}
                  placeholder="Current 4-8 digit PIN"
                  className={`w-full h-10 px-3 rounded-xl border font-mono text-xs focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${inputClass}`}
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="settings-new-pin"
                  className={`block text-[11px] font-semibold ${
                    isDark ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  New Master PIN
                </label>
                <input
                  id="settings-new-pin"
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  maxLength={8}
                  required
                  value={newPin}
                  onChange={(e) => setNewPin(sanitizePinInput(e.target.value))}
                  placeholder="New 4-8 digit PIN"
                  className={`w-full h-10 px-3 rounded-xl border font-mono text-xs focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${inputClass}`}
                />
              </div>

              <div className="space-y-1">
                <label
                  htmlFor="settings-confirm-new-pin"
                  className={`block text-[11px] font-semibold ${
                    isDark ? "text-slate-300" : "text-slate-700"
                  }`}
                >
                  Confirm New Master PIN
                </label>
                <input
                  id="settings-confirm-new-pin"
                  type="password"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  autoComplete="off"
                  maxLength={8}
                  required
                  value={confirmNewPin}
                  onChange={(e) => setConfirmNewPin(sanitizePinInput(e.target.value))}
                  placeholder="Confirm new PIN"
                  className={`w-full h-10 px-3 rounded-xl border font-mono text-xs focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${inputClass}`}
                />
              </div>

              <div className="flex items-center gap-2 pt-0.5">
                <button
                  type="button"
                  disabled={isRotatingPin}
                  onClick={() => {
                    setShowPinDrawer(false);
                    setCurrentPin("");
                    setNewPin("");
                    setConfirmNewPin("");
                    setPinError(null);
                  }}
                  className={`flex-1 py-2.5 rounded-xl text-xs font-semibold border cursor-pointer disabled:opacity-50 ${
                    isDark
                      ? "bg-slate-900 border-slate-700 text-slate-300 hover:bg-slate-800"
                      : "bg-slate-100 border-slate-300 text-slate-700 hover:bg-slate-200"
                  }`}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isRotatingPin}
                  className="flex-1 py-2.5 rounded-xl text-xs font-bold bg-cyan-500 hover:bg-cyan-400 text-[#070B12] cursor-pointer disabled:opacity-50"
                >
                  {isRotatingPin ? "Re-keying Vault..." : "Save New PIN"}
                </button>
              </div>
            </form>
          )}

          {pinError && (
            <div
              role="alert"
              className={`p-2.5 rounded-lg border text-[11px] font-mono flex items-start gap-2 ${
                isDark
                  ? "bg-rose-950/30 border-rose-500/30 text-rose-300"
                  : "bg-rose-50 border-rose-200 text-rose-800"
              }`}
            >
              <AlertCircle className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{pinError}</span>
            </div>
          )}

          {pinSuccess && (
            <output
              className={`p-2.5 rounded-lg border text-[11px] font-mono flex items-start gap-2 ${
                isDark
                  ? "bg-emerald-950/30 border-emerald-500/30 text-emerald-300"
                  : "bg-emerald-50 border-emerald-200 text-emerald-800"
              }`}
            >
              <CheckCircle2 className="w-3.5 h-3.5 shrink-0 mt-0.5" aria-hidden="true" />
              <span>{pinSuccess}</span>
            </output>
          )}
        </section>
      </div>

      {/* Modal Footer */}
      <div
        className={`p-4 pt-3 border-t shrink-0 ${isDark ? "border-slate-800/80" : "border-slate-200"}`}
      >
        <button
          type="button"
          disabled={isBusy}
          onClick={onClose}
          className="w-full h-11 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-[#070B12] font-bold text-sm transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
        >
          Done
        </button>
      </div>
    </AccessibleDialog>
  );
};
