import {
  AlertTriangle,
  Check,
  Copy,
  ExternalLink,
  Heart,
  HelpCircle,
  Info,
  Lock,
  Mail,
  Moon,
  RotateCcw,
  Settings,
  Shield,
  Smartphone,
  Sparkles,
  Sun,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useState } from "react";
import { AccessibleDialog } from "./components/AccessibleDialog";
import { BiometricGate } from "./components/BiometricGate";
import { DecryptScanner } from "./components/DecryptScanner";
import { EnrollScanner } from "./components/EnrollScanner";
import { ResetVaultModal } from "./components/ResetVaultModal";
import { SecuritySettingsModal } from "./components/SecuritySettingsModal";
import { VaultView } from "./components/VaultView";
import { type AutoLockPolicy, loadAutoLockPolicy, saveAutoLockPolicy } from "./lib/autoLockPolicy";
import { clearBiometricKeystoreKey } from "./lib/biometricAuth";
import { useSessionAutoLock } from "./lib/useSessionAutoLock";
import {
  type AuthConfig,
  loadAuthConfig,
  loadEncryptedVaultKeys,
  type VaultKeyItem,
  wipeVaultStorage,
} from "./lib/vaultStorage";

type MobileScreen = "vault" | "enroll_scanner" | "decrypt_scanner";
export type MobileTheme = "dark" | "light";

export const App: React.FC = () => {
  const [theme, setTheme] = useState<MobileTheme>(() => {
    return (localStorage.getItem("dualcrypt_mobile_theme") as MobileTheme) || "dark";
  });
  const [authConfig, setAuthConfig] = useState<AuthConfig>(loadAuthConfig());
  const [isUnlocked, setIsUnlocked] = useState(false);
  const [sessionKey, setSessionKey] = useState<CryptoKey | null>(null);
  const [salt, setSalt] = useState<Uint8Array | null>(null);
  const [showAirGapInfo, setShowAirGapInfo] = useState(false);
  const [modalTab, setModalTab] = useState<"about" | "airgap">("about");
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [activeScreen, setActiveScreen] = useState<MobileScreen>("vault");
  const [keys, setKeys] = useState<VaultKeyItem[]>([]);
  const [vaultDecryptionError, setVaultDecryptionError] = useState<string | null>(null);
  const [showRecoveryResetModal, setShowRecoveryResetModal] = useState(false);
  const [showSecuritySettings, setShowSecuritySettings] = useState(false);
  const [autoLockPolicy, setAutoLockPolicy] = useState<AutoLockPolicy>(() => loadAutoLockPolicy());

  useEffect(() => {
    localStorage.setItem("dualcrypt_mobile_theme", theme);
    if (theme === "dark") {
      document.documentElement.classList.add("dark");
    } else {
      document.documentElement.classList.remove("dark");
    }
  }, [theme]);

  const handleUnlocked = async (vaultKey: CryptoKey, saltBytes: Uint8Array) => {
    setVaultDecryptionError(null);
    try {
      const decryptedKeys = await loadEncryptedVaultKeys(vaultKey);
      setSessionKey(vaultKey);
      setSalt(saltBytes);
      setKeys(decryptedKeys);
      setIsUnlocked(true);
    } catch (err) {
      console.error("Failed to load encrypted keys:", err);
      setSessionKey(null);
      setSalt(null);
      setKeys([]);
      setIsUnlocked(false);
      setVaultDecryptionError(
        err instanceof Error
          ? err.message
          : "Unable to decrypt stored vault keys. Ciphertext may be corrupted or encrypted with a different key.",
      );
    }
  };

  const handleLock = useCallback(() => {
    setSessionKey(null);
    setSalt(null);
    setKeys([]);
    setIsUnlocked(false);
    setVaultDecryptionError(null);
    setShowSecuritySettings(false);
    setActiveScreen("vault");
  }, []);

  useSessionAutoLock({
    isUnlocked,
    policy: autoLockPolicy,
    onLock: handleLock,
  });

  const handleAutoLockPolicyChange = useCallback((nextPolicy: AutoLockPolicy) => {
    setAutoLockPolicy(nextPolicy);
    saveAutoLockPolicy(nextPolicy);
  }, []);

  const handleVaultRekeyed = useCallback(
    (result: {
      newConfig: AuthConfig;
      newSessionKey: CryptoKey;
      newSalt: Uint8Array;
      keys: VaultKeyItem[];
    }) => {
      setAuthConfig(result.newConfig);
      setSessionKey(result.newSessionKey);
      setSalt(result.newSalt);
      setKeys(result.keys);
    },
    [],
  );

  const handleVaultReset = useCallback(async () => {
    await clearBiometricKeystoreKey();
    wipeVaultStorage();
    setSessionKey(null);
    setSalt(null);
    setKeys([]);
    setIsUnlocked(false);
    setVaultDecryptionError(null);
    setShowRecoveryResetModal(false);
    setActiveScreen("vault");
    setAuthConfig(loadAuthConfig());
  }, []);

  const refreshKeys = useCallback(async () => {
    if (sessionKey) {
      try {
        const updated = await loadEncryptedVaultKeys(sessionKey);
        setKeys(updated);
        setVaultDecryptionError(null);
      } catch (err) {
        console.error("Failed to refresh keys:", err);
        setSessionKey(null);
        setSalt(null);
        setKeys([]);
        setIsUnlocked(false);
        setVaultDecryptionError(
          err instanceof Error ? err.message : "Vault decryption failed while loading stored keys.",
        );
      }
    }
  }, [sessionKey]);

  const toggleTheme = () => {
    setTheme((prev) => (prev === "dark" ? "light" : "dark"));
  };

  return (
    <div
      className={`min-h-screen flex flex-col p-4 max-w-md mx-auto justify-between transition-colors duration-200 ${
        theme === "dark" ? "bg-[#080b13] text-slate-100" : "bg-slate-100 text-slate-900"
      }`}
    >
      <div className="w-full space-y-4">
        {/* Top Mobile Header */}
        <header
          className={`w-full flex flex-wrap items-center justify-between gap-2 py-2.5 px-3 rounded-2xl border backdrop-blur-md transition-colors ${
            theme === "dark"
              ? "border-slate-800/80 bg-slate-950/70"
              : "border-slate-300/80 bg-white/80 shadow-sm"
          }`}
        >
          <div className="flex items-center gap-2.5 min-w-[min(100%,10rem)] flex-1">
            <div
              className={`p-2 rounded-xl border shrink-0 ${
                theme === "dark"
                  ? "bg-cyan-500/10 border-cyan-500/30 text-cyan-400 shadow-[0_0_15px_rgba(6,182,212,0.2)]"
                  : "bg-cyan-600/10 border-cyan-600/30 text-cyan-600 shadow-sm"
              }`}
            >
              <Smartphone className="w-4 h-4" />
            </div>
            <div className="min-w-0 flex-1 break-words">
              <div
                className={`font-mono text-xs font-bold tracking-wider ${
                  theme === "dark" ? "text-white" : "text-slate-900"
                }`}
              >
                DUALCRYPT AUTHENTICATOR
              </div>
              <div
                className={`text-[10px] font-mono ${
                  theme === "dark" ? "text-slate-400" : "text-slate-500"
                }`}
              >
                Android Air-Gapped Enclave
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {/* Help / Air-Gap Isolation Info */}
            <button
              type="button"
              onClick={() => setShowAirGapInfo(true)}
              className={`p-1.5 rounded-xl border transition-colors cursor-pointer select-none focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                theme === "dark"
                  ? "bg-slate-900 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700"
                  : "bg-slate-200 border-slate-300 text-slate-600 hover:text-slate-900"
              }`}
              title="Air-Gap Security & Architecture Info"
            >
              <HelpCircle className="w-3.5 h-3.5" />
            </button>

            {/* Theme Switcher */}
            <button
              type="button"
              onClick={toggleTheme}
              className={`p-1.5 rounded-xl border transition-colors cursor-pointer select-none focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                theme === "dark"
                  ? "bg-slate-900 border-slate-800 text-amber-400 hover:text-amber-300"
                  : "bg-slate-200 border-slate-300 text-slate-700 hover:text-slate-950"
              }`}
              title={theme === "dark" ? "Switch to Light Theme" : "Switch to Dark Theme"}
            >
              {theme === "dark" ? (
                <Sun className="w-3.5 h-3.5" />
              ) : (
                <Moon className="w-3.5 h-3.5" />
              )}
            </button>

            {isUnlocked && (
              <>
                <button
                  type="button"
                  onClick={() => setShowSecuritySettings(true)}
                  aria-label="Security Settings"
                  className={`p-1.5 rounded-xl border transition-colors cursor-pointer select-none focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                    showSecuritySettings
                      ? theme === "dark"
                        ? "bg-cyan-500/15 border-cyan-400 text-cyan-300 ring-2 ring-cyan-500/30"
                        : "bg-cyan-50 border-cyan-500 text-cyan-700 ring-2 ring-cyan-500/20"
                      : theme === "dark"
                        ? "bg-slate-900 border-slate-800 text-slate-400 hover:text-white hover:border-slate-700"
                        : "bg-slate-200 border-slate-300 text-slate-600 hover:text-slate-900"
                  }`}
                  title="Security Settings"
                >
                  <Settings className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={handleLock}
                  aria-label="Lock Authenticator"
                  className={`p-1.5 rounded-xl border transition-colors cursor-pointer select-none focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                    theme === "dark"
                      ? "bg-slate-900 border-slate-800 text-slate-400 hover:text-white"
                      : "bg-slate-200 border-slate-300 text-slate-600 hover:text-slate-900"
                  }`}
                  title="Lock Authenticator"
                >
                  <Lock className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </>
            )}
          </div>
        </header>

        {/* About & Air-Gap Security Modal */}
        <AccessibleDialog
          open={showAirGapInfo}
          onOpenChange={(open) => {
            if (!open) setShowAirGapInfo(false);
          }}
          title="DualCrypt Authenticator"
          description="v0.5.5 • Air-Gapped Enclave"
          headerIcon={
            <div className="p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 shrink-0">
              <Info className="w-4 h-4" />
            </div>
          }
          contentClassName={`max-w-sm max-h-[90vh] flex flex-col overflow-hidden p-5 ${
            theme === "dark"
              ? "bg-slate-950 border-slate-800 text-white"
              : "bg-white border-slate-200 text-slate-900"
          }`}
          headerClassName={theme === "dark" ? "border-slate-800" : "border-slate-200"}
          closeButtonClassName={
            theme === "dark"
              ? "text-slate-400 hover:text-white"
              : "text-slate-500 hover:text-slate-900"
          }
        >
          {/* Tab Navigation */}
          <div className="flex flex-wrap gap-1 rounded-xl bg-slate-900/80 p-1 border border-slate-800 mt-3 shrink-0">
            <button
              type="button"
              onClick={() => setModalTab("about")}
              className={`flex-1 min-w-[min(100%,8rem)] py-1.5 px-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                modalTab === "about"
                  ? "bg-cyan-500/20 text-cyan-400 border border-cyan-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              About & Support
            </button>
            <button
              type="button"
              onClick={() => setModalTab("airgap")}
              className={`flex-1 min-w-[min(100%,8rem)] py-1.5 px-2 text-xs font-semibold rounded-lg transition-all cursor-pointer ${
                modalTab === "airgap"
                  ? "bg-cyan-500/20 text-cyan-400 border border-cyan-500/30"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              Air-Gap Specs
            </button>
          </div>

          {/* Scrollable Tab Content */}
          <div className="my-3 space-y-3 text-xs overflow-y-auto pr-1 flex-1 min-h-0 break-words">
            {modalTab === "about" ? (
              <>
                {/* Thank you note */}
                <div className="p-3 rounded-xl bg-cyan-950/30 border border-cyan-500/30 space-y-1.5">
                  <div className="font-bold text-cyan-400 flex items-center gap-1.5 text-xs">
                    <Heart className="w-3.5 h-3.5 fill-cyan-400/20" />
                    <span>Thank you for using DualCrypt!</span>
                    <Sparkles className="w-3.5 h-3.5 text-amber-400" />
                  </div>
                  <p className="text-[11px] text-slate-300 leading-relaxed">
                    We appreciate your trust in our threshold encryption architecture for
                    zero-network multi-party authorization.
                  </p>
                </div>

                {/* App Resume / Overview */}
                <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 space-y-1.5">
                  <div className="font-bold text-slate-200 flex items-center gap-1.5">
                    <Shield className="w-3.5 h-3.5 text-cyan-400" />
                    <span>About DualCrypt Enclave</span>
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    An air-gapped Android companion providing biometric hardware key custody,
                    Shamir&apos;s Secret Sharing threshold participation, and NIST FIPS 203/204
                    quantum-safe optical signers.
                  </p>
                </div>

                {/* Feedback & Bug Reporting */}
                <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 space-y-2">
                  <div className="font-bold text-slate-200 text-xs">
                    Feature Requests & Bug Reports
                  </div>
                  <p className="text-[11px] text-slate-400 leading-relaxed">
                    Have ideas or issues? Submit a pull request on GitHub or send an email to:
                  </p>

                  <div className="flex items-center gap-1.5 pt-1">
                    <a
                      href="mailto:serguei@aiopsforge.com?subject=DualCrypt%20Mobile%20Feedback"
                      className="flex-1 inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-cyan-500 hover:bg-cyan-400 text-black font-bold text-[11px] transition-all cursor-pointer"
                    >
                      <Mail className="w-3 h-3" />
                      <span>Email Serguei</span>
                    </a>

                    <button
                      type="button"
                      onClick={() => {
                        navigator.clipboard.writeText("serguei@aiopsforge.com");
                        setCopiedEmail(true);
                        setTimeout(() => setCopiedEmail(false), 2000);
                      }}
                      className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 border border-slate-700 transition-all cursor-pointer"
                      title="Copy email"
                    >
                      {copiedEmail ? (
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>

                  <a
                    href="https://github.com/serguei9090/DualCrypt"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="w-full inline-flex items-center justify-center gap-1.5 py-1.5 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-cyan-400 font-semibold text-[11px] border border-slate-700 transition-all cursor-pointer"
                  >
                    <span>GitHub Issues & PRs</span>
                    <ExternalLink className="w-3 h-3" />
                  </a>
                </div>
              </>
            ) : (
              <>
                <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 space-y-1">
                  <div className="font-bold text-emerald-400 flex items-center gap-1.5">
                    <span>📡 Zero Network Permissions</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    This mobile authenticator requires no Wi-Fi, Bluetooth, or cellular connection.
                    No telemetry or network sockets exist.
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 space-y-1">
                  <div className="font-bold text-cyan-400 flex items-center gap-1.5">
                    <span>📷 Optical Camera-to-Screen Handshake</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    All cryptographic challenges and signed authorizations pass exclusively via
                    high-speed animated QR code streams.
                  </p>
                </div>

                <div className="p-3 rounded-xl bg-slate-900/60 border border-slate-800 space-y-1">
                  <div className="font-bold text-purple-400 flex items-center gap-1.5">
                    <span>🔐 Zero-Knowledge Encrypted Storage</span>
                  </div>
                  <p className="text-[11px] text-slate-400">
                    Keys are encrypted at rest with AES-256-GCM derived via PBKDF2 (100,000 rounds)
                    from your Master PIN.
                  </p>
                </div>
              </>
            )}
          </div>

          {/* Close Button */}
          <button
            type="button"
            onClick={() => setShowAirGapInfo(false)}
            className="w-full py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-black font-bold text-xs cursor-pointer shadow-lg transition-all focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none shrink-0"
          >
            Close
          </button>
        </AccessibleDialog>

        {/* Security Settings Modal */}
        {isUnlocked && (
          <SecuritySettingsModal
            open={showSecuritySettings}
            theme={theme}
            authConfig={authConfig}
            sessionKey={sessionKey}
            autoLockPolicy={autoLockPolicy}
            onClose={() => setShowSecuritySettings(false)}
            onAutoLockPolicyChange={handleAutoLockPolicyChange}
            onAuthConfigUpdated={(updatedConfig) => setAuthConfig(updatedConfig)}
            onVaultRekeyed={handleVaultRekeyed}
          />
        )}

        {/* Content Container */}
        <main className="w-full py-1">
          {!isUnlocked ? (
            vaultDecryptionError ? (
              <div
                role="alert"
                className="w-full max-w-sm mx-auto py-8 space-y-5 text-center animate-in fade-in"
              >
                <div
                  className={`w-16 h-16 rounded-2xl border flex items-center justify-center mx-auto ${
                    theme === "dark"
                      ? "bg-rose-500/10 border-rose-500/30 text-rose-400 shadow-[0_0_28px_rgba(244,63,94,0.18)]"
                      : "bg-rose-50 border-rose-300 text-rose-600 shadow-sm"
                  }`}
                >
                  <AlertTriangle className="w-7 h-7" />
                </div>

                <div className="space-y-1.5">
                  <h1
                    className={`text-lg font-bold ${
                      theme === "dark" ? "text-white" : "text-slate-900"
                    }`}
                  >
                    Vault Decryption Failed
                  </h1>
                  <p
                    className={`text-xs max-w-xs mx-auto leading-relaxed ${
                      theme === "dark" ? "text-slate-400" : "text-slate-600"
                    }`}
                  >
                    Vault entry was blocked to protect your stored shares from an empty or corrupted
                    state.
                  </p>
                </div>

                <div
                  className={`p-3.5 rounded-xl border text-left font-mono text-[11px] leading-relaxed break-words ${
                    theme === "dark"
                      ? "bg-rose-950/20 border-rose-500/30 text-rose-300"
                      : "bg-rose-50 border-rose-200 text-rose-800"
                  }`}
                >
                  {vaultDecryptionError}
                </div>

                <div className="space-y-2.5 pt-1">
                  <button
                    type="button"
                    onClick={() => setVaultDecryptionError(null)}
                    className="w-full py-3 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-[#070B12] font-bold text-sm shadow-[0_0_20px_rgba(6,182,212,0.28)] transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
                  >
                    Retry Unlock
                  </button>
                  <button
                    type="button"
                    onClick={() => setShowRecoveryResetModal(true)}
                    className={`w-full inline-flex items-center justify-center gap-1.5 py-2.5 rounded-xl border text-xs font-semibold transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none ${
                      theme === "dark"
                        ? "bg-rose-950/25 hover:bg-rose-950/45 border-rose-500/40 text-rose-300"
                        : "bg-rose-50 hover:bg-rose-100 border-rose-300 text-rose-700"
                    }`}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Reset Vault</span>
                  </button>
                </div>

                <ResetVaultModal
                  isOpen={showRecoveryResetModal}
                  theme={theme}
                  onClose={() => setShowRecoveryResetModal(false)}
                  onConfirmReset={handleVaultReset}
                />
              </div>
            ) : (
              <BiometricGate
                config={authConfig}
                theme={theme}
                onConfigured={(newCfg) => setAuthConfig(newCfg)}
                onUnlocked={handleUnlocked}
                onVaultReset={handleVaultReset}
              />
            )
          ) : (
            <>
              {activeScreen === "vault" && (
                <VaultView
                  keys={keys}
                  sessionKey={sessionKey}
                  salt={salt}
                  theme={theme}
                  onKeysChanged={refreshKeys}
                  onOpenEnrollScanner={() => setActiveScreen("enroll_scanner")}
                  onOpenDecryptScanner={() => setActiveScreen("decrypt_scanner")}
                />
              )}

              {activeScreen === "enroll_scanner" && (
                <EnrollScanner
                  sessionKey={sessionKey}
                  salt={salt}
                  theme={theme}
                  onBack={() => setActiveScreen("vault")}
                  onEnrolledSuccess={() => {
                    refreshKeys();
                    setActiveScreen("vault");
                  }}
                />
              )}

              {activeScreen === "decrypt_scanner" && (
                <DecryptScanner keys={keys} theme={theme} onBack={() => setActiveScreen("vault")} />
              )}
            </>
          )}
        </main>
      </div>

      {/* Persistent Footer */}
      <footer
        className={`w-full text-center py-3 border-t text-[10px] font-mono transition-colors ${
          theme === "dark"
            ? "border-slate-800/80 text-slate-500"
            : "border-slate-200 text-slate-400"
        }`}
      >
        NIST FIPS 203 & 204 • Optical Air-Gap • Hardware Protected
      </footer>
    </div>
  );
};
