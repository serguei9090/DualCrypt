import { KeyRound, Shield, Sliders } from "lucide-react";
import type React from "react";
import { useState } from "react";
import {
  type CryptoDefaults,
  type DefaultCipher,
  loadCryptoDefaults,
  MAX_QUORUM_VALUE,
  MIN_QUORUM_VALUE,
  saveCryptoDefaults,
} from "../../../lib/cryptoDefaultsStore";
import { FormField } from "../../ui/FormField";

interface CryptoDefaultsPanelProps {
  onDefaultsChange?: (defaults: CryptoDefaults) => void;
}

export const CryptoDefaultsPanel: React.FC<CryptoDefaultsPanelProps> = ({ onDefaultsChange }) => {
  const [defaults, setDefaults] = useState<CryptoDefaults>(() => loadCryptoDefaults());

  const updateDefaults = (patch: Partial<CryptoDefaults>) => {
    const saved = saveCryptoDefaults({
      ...defaults,
      ...patch,
    });
    setDefaults(saved);
    onDefaultsChange?.(saved);
  };

  const handleCipherChange = (cipher: DefaultCipher) => {
    updateDefaults({ defaultCipher: cipher });
  };

  const handleThresholdChange = (rawValue: string) => {
    const parsed = Number.parseInt(rawValue, 10);
    const nextK = Number.isNaN(parsed)
      ? MIN_QUORUM_VALUE
      : Math.max(MIN_QUORUM_VALUE, Math.min(defaults.defaultTotal, parsed));
    updateDefaults({ defaultThreshold: nextK });
  };

  const handleTotalChange = (rawValue: string) => {
    const parsed = Number.parseInt(rawValue, 10);
    const nextN = Number.isNaN(parsed)
      ? MIN_QUORUM_VALUE
      : Math.max(MIN_QUORUM_VALUE, Math.min(MAX_QUORUM_VALUE, parsed));
    const nextK = Math.min(defaults.defaultThreshold, nextN);
    updateDefaults({ defaultThreshold: nextK, defaultTotal: nextN });
  };

  return (
    <div className="space-y-6">
      <div className="border-b border-slate-800 pb-4">
        <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
          <Sliders className="h-5 w-5 text-cyan-400" aria-hidden="true" />
          <span>Cryptographic Defaults & Security Policies</span>
        </h3>
        <p className="text-xs text-slate-400 mt-1">
          Set baseline cryptographic primitives, quorum policies, and memory hygiene configurations.
          Changes are saved automatically for future sessions.
        </p>
      </div>

      <div className="space-y-4">
        {/* Cipher Suite Selection */}
        <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-5 space-y-3">
          <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
            Default Symmetric AEAD Cipher
          </h4>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <button
              type="button"
              aria-pressed={defaults.defaultCipher === "aes-256-gcm"}
              onClick={() => handleCipherChange("aes-256-gcm")}
              className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                defaults.defaultCipher === "aes-256-gcm"
                  ? "bg-slate-800/90 border-cyan-500 text-slate-100 shadow-md shadow-cyan-500/10"
                  : "bg-slate-900/40 border-slate-800 text-slate-400 hover:border-slate-700"
              }`}
            >
              <div className="text-xs font-bold text-cyan-400 mb-1">
                AES-256-GCM (Hardware Accelerated)
              </div>
              <p className="text-[11px] text-slate-400">
                AES-NI hardware accelerated on modern Intel/AMD/ARM CPUs. Highest throughput.
              </p>
            </button>

            <button
              type="button"
              aria-pressed={defaults.defaultCipher === "xchacha20-poly1305"}
              onClick={() => handleCipherChange("xchacha20-poly1305")}
              className={`p-3.5 rounded-xl border text-left transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                defaults.defaultCipher === "xchacha20-poly1305"
                  ? "bg-slate-800/90 border-cyan-500 text-slate-100 shadow-md shadow-cyan-500/10"
                  : "bg-slate-900/40 border-slate-800 text-slate-400 hover:border-slate-700"
              }`}
            >
              <div className="text-xs font-bold text-cyan-400 mb-1">
                XChaCha20-Poly1305 (Extended Nonce)
              </div>
              <p className="text-[11px] text-slate-400">
                192-bit extended nonce cipher. Immune to nonce collision attacks in high-volume
                pipelines.
              </p>
            </button>
          </div>
        </div>

        {/* Quorum Defaults */}
        <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-5 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="text-xs font-bold uppercase tracking-wider text-slate-300">
              Default Multi-Party Quorum Policy
            </h4>
            <span className="font-mono text-[11px] text-cyan-400 bg-cyan-950/50 border border-cyan-800/40 px-2 py-0.5 rounded-md">
              k={defaults.defaultThreshold} / n={defaults.defaultTotal}
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <FormField
              label="Default Required Threshold (k)"
              description={`Valid range: ${MIN_QUORUM_VALUE} to ${defaults.defaultTotal} (clamped to n)`}
            >
              <input
                type="number"
                min={MIN_QUORUM_VALUE}
                max={defaults.defaultTotal}
                value={defaults.defaultThreshold}
                onChange={(e) => handleThresholdChange(e.target.value)}
                className="w-full rounded-xl border border-slate-700/80 bg-slate-900 px-3.5 py-2 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none font-mono"
              />
            </FormField>

            <FormField
              label="Default Total Custodians (n)"
              description={`Valid range: ${MIN_QUORUM_VALUE} to ${MAX_QUORUM_VALUE} custodians`}
            >
              <input
                type="number"
                min={MIN_QUORUM_VALUE}
                max={MAX_QUORUM_VALUE}
                value={defaults.defaultTotal}
                onChange={(e) => handleTotalChange(e.target.value)}
                className="w-full rounded-xl border border-slate-700/80 bg-slate-900 px-3.5 py-2 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none font-mono"
              />
            </FormField>
          </div>
        </div>

        {/* Key Share Hygiene & Policy */}
        <div className="rounded-2xl border border-slate-800 bg-slate-950/60 p-5 space-y-3">
          <FormField
            label="Enforce PIN Protection for Key Shares"
            layout="between"
            labelIcon={<KeyRound className="h-4 w-4 text-cyan-400" aria-hidden="true" />}
            description="Prompt administrators for password/PIN encryption when generating and exporting .dkey files."
          >
            <input
              type="checkbox"
              checked={defaults.autoPinProtection}
              onChange={(e) => updateDefaults({ autoPinProtection: e.target.checked })}
              className="h-4 w-4 rounded border-slate-700 bg-slate-900 text-cyan-500 focus:ring-0 cursor-pointer accent-cyan-500"
            />
          </FormField>
        </div>

        {/* Memory Security & Zeroization Policy */}
        <div className="rounded-2xl border border-emerald-500/20 bg-emerald-950/10 p-4 flex items-start gap-3">
          <Shield className="h-5 w-5 text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="space-y-1 text-xs text-slate-300">
            <span className="font-bold text-emerald-400">Zero-Trust Memory Hygiene Guarantee</span>
            <p className="text-slate-400 leading-relaxed">
              All master keys, reconstructed secret shares, and intermediate cryptographic buffers
              implement <code className="text-emerald-300 font-mono">ZeroizeOnDrop</code> and are
              purged from physical RAM immediately upon job termination.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
};
