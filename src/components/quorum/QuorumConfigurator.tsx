import { Minus, Plus, Settings, Shield, Sliders, Zap } from "lucide-react";
import type React from "react";
import { MAX_QUORUM_VALUE, MIN_QUORUM_VALUE } from "../../hooks/useQuorumState";
import { cn } from "../../lib/utils";

interface QuorumConfiguratorProps {
  thresholdK: number;
  totalN: number;
  cipher: string;
  isUsingSavedDefaults?: boolean;
  onThresholdChange: (k: number, n: number) => void;
  onCipherChange: (cipher: string) => void;
  onOpenDefaultsSettings?: () => void;
}

export const QuorumConfigurator: React.FC<QuorumConfiguratorProps> = ({
  thresholdK,
  totalN,
  cipher,
  isUsingSavedDefaults = false,
  onThresholdChange,
  onCipherChange,
  onOpenDefaultsSettings,
}) => {
  const presets = [
    { name: "Single-Passphrase (1-of-1)", k: 1, n: 1, desc: "Single key quick encryption" },
    { name: "Strict Dual-Control (2-of-2)", k: 2, n: 2, desc: "Both parties must co-sign" },
    {
      name: "Dual-Control + Escrow (2-of-3)",
      k: 2,
      n: 3,
      desc: "Any 2 of 3 custodians can unlock",
    },
    { name: "Executive Committee (3-of-5)", k: 3, n: 5, desc: "Any 3 of 5 trustees can unlock" },
  ];

  const handleAdjustK = (delta: number) => {
    const nextK = Math.max(MIN_QUORUM_VALUE, Math.min(MAX_QUORUM_VALUE, thresholdK + delta));
    const nextN = Math.max(totalN, nextK);
    onThresholdChange(nextK, nextN);
  };

  const handleAdjustN = (delta: number) => {
    const nextN = Math.max(MIN_QUORUM_VALUE, Math.min(MAX_QUORUM_VALUE, totalN + delta));
    const nextK = Math.min(thresholdK, nextN);
    onThresholdChange(nextK, nextN);
  };

  return (
    <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-5 backdrop-blur-md space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-800/80 pb-3">
        <div className="flex items-center gap-2 text-slate-100 font-semibold text-sm">
          <Sliders className="h-4 w-4 text-cyan-400" aria-hidden="true" />
          <span>Quorum Policy & AEAD Cipher Configuration</span>
        </div>

        {onOpenDefaultsSettings && (
          <button
            type="button"
            onClick={onOpenDefaultsSettings}
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none rounded-md px-1.5 py-0.5"
          >
            <span>
              {isUsingSavedDefaults ? "Loaded from saved defaults" : "Edit saved defaults"}
            </span>
            <Settings className="h-3.5 w-3.5 text-slate-500" aria-hidden="true" />
          </button>
        )}
      </div>

      {/* Preset Pills */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
        {presets.map((p) => {
          const isSelected = thresholdK === p.k && totalN === p.n;
          return (
            <button
              type="button"
              key={p.name}
              aria-pressed={isSelected}
              onClick={() => onThresholdChange(p.k, p.n)}
              className={cn(
                "rounded-xl border p-3.5 text-left transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
                isSelected
                  ? "border-cyan-500/50 bg-cyan-500/10 text-slate-100 shadow-[0_0_15px_rgba(6,182,212,0.15)]"
                  : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-xs text-slate-200">{p.name}</span>
                <span className="font-mono text-[11px] text-cyan-400 font-bold shrink-0">
                  {p.k}/{p.n}
                </span>
              </div>
              <p className="text-[11px] text-slate-500 mt-1">{p.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Cipher Selector & Custom Numeric Steppers */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-2 border-t border-slate-800/60 items-stretch">
        <div className="flex flex-col justify-between gap-2.5">
          <div className="text-xs font-medium text-slate-300">Symmetric AEAD Cipher Engine</div>
          <div className="grid grid-cols-2 gap-2.5">
            <button
              type="button"
              aria-pressed={cipher === "aes-256-gcm"}
              onClick={() => onCipherChange("aes-256-gcm")}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-xl border py-2.5 px-3 text-xs font-mono transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
                cipher === "aes-256-gcm"
                  ? "border-cyan-500/60 bg-cyan-500/10 text-cyan-300 font-bold shadow-[0_0_14px_rgba(6,182,212,0.15)]"
                  : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200 hover:border-slate-700",
              )}
            >
              <Zap className="h-3.5 w-3.5" aria-hidden="true" /> AES-256-GCM
            </button>
            <button
              type="button"
              aria-pressed={cipher === "xchacha20-poly1305"}
              onClick={() => onCipherChange("xchacha20-poly1305")}
              className={cn(
                "flex items-center justify-center gap-1.5 rounded-xl border py-2.5 px-3 text-xs font-mono transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
                cipher === "xchacha20-poly1305"
                  ? "border-cyan-500/60 bg-cyan-500/10 text-cyan-300 font-bold shadow-[0_0_14px_rgba(6,182,212,0.15)]"
                  : "border-slate-800 bg-slate-950 text-slate-400 hover:text-slate-200 hover:border-slate-700",
              )}
            >
              <Shield className="h-3.5 w-3.5" aria-hidden="true" /> XChaCha20-Poly
            </button>
          </div>
        </div>

        <div className="rounded-xl bg-slate-950/70 border border-slate-800/80 p-3.5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pb-3 border-b border-slate-800/80">
            {/* Stepper 1: Required Threshold (k) */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-300" id="stepper-k-label">
                Required Threshold (k)
              </span>
              <div className="inline-flex items-center rounded-lg bg-slate-900 border border-slate-700/80 overflow-hidden shrink-0">
                <button
                  type="button"
                  aria-label="Decrease Required Threshold"
                  disabled={thresholdK <= MIN_QUORUM_VALUE}
                  onClick={() => handleAdjustK(-1)}
                  className="px-2 py-1 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                >
                  <Minus className="h-3 w-3" aria-hidden="true" />
                </button>
                <output
                  aria-labelledby="stepper-k-label"
                  className="px-2.5 py-1 text-xs font-mono font-semibold text-cyan-300 border-x border-slate-800 min-w-[2rem] text-center"
                >
                  {thresholdK}
                </output>
                <button
                  type="button"
                  aria-label="Increase Required Threshold"
                  disabled={thresholdK >= MAX_QUORUM_VALUE}
                  onClick={() => handleAdjustK(1)}
                  className="px-2 py-1 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            </div>

            {/* Stepper 2: Total Custodians (n) */}
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-slate-300" id="stepper-n-label">
                Total Custodians (n)
              </span>
              <div className="inline-flex items-center rounded-lg bg-slate-900 border border-slate-700/80 overflow-hidden shrink-0">
                <button
                  type="button"
                  aria-label="Decrease Total Custodians"
                  disabled={totalN <= MIN_QUORUM_VALUE}
                  onClick={() => handleAdjustN(-1)}
                  className="px-2 py-1 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                >
                  <Minus className="h-3 w-3" aria-hidden="true" />
                </button>
                <output
                  aria-labelledby="stepper-n-label"
                  className="px-2.5 py-1 text-xs font-mono font-semibold text-cyan-300 border-x border-slate-800 min-w-[2rem] text-center"
                >
                  {totalN}
                </output>
                <button
                  type="button"
                  aria-label="Increase Total Custodians"
                  disabled={totalN >= MAX_QUORUM_VALUE}
                  onClick={() => handleAdjustN(1)}
                  className="px-2 py-1 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                >
                  <Plus className="h-3 w-3" aria-hidden="true" />
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-semibold text-slate-200">Active Policy Summary</div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                GF(256) Shamir Secret Sharing over {totalN} polynomial{" "}
                {totalN === 1 ? "evaluation" : "evaluations"}
              </div>
            </div>
            <span className="shrink-0 px-2.5 py-1 rounded-lg bg-slate-900 border border-slate-700/80 font-mono text-xs font-medium text-cyan-300">
              k={thresholdK} / n={totalN}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
