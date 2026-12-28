import { ChevronDown, Minus, Plus, Shield, Sliders, Zap } from "lucide-react";
import type React from "react";
import { useState } from "react";
import { MAX_QUORUM_VALUE, MIN_QUORUM_VALUE } from "../../hooks/useQuorumState";
import { cn } from "../../lib/utils";

interface QuorumConfiguratorProps {
  thresholdK: number;
  totalN: number;
  cipher: string;
  onThresholdChange: (k: number, n: number) => void;
  onCipherChange: (cipher: string) => void;
  compact?: boolean;
}

export const QuorumConfigurator: React.FC<QuorumConfiguratorProps> = ({
  thresholdK,
  totalN,
  cipher,
  onThresholdChange,
  onCipherChange,
  compact = false,
}) => {
  const presets = [
    { name: "Strict Dual-Control (2-of-2)", k: 2, n: 2, desc: "Both parties must co-sign" },
    {
      name: "Dual-Control + Escrow (2-of-3)",
      k: 2,
      n: 3,
      desc: "Any 2 of 3 custodians can unlock",
    },
    { name: "Executive Committee (3-of-5)", k: 3, n: 5, desc: "Any 3 of 5 trustees can unlock" },
  ];

  const isCustomQuorum = !presets.some((p) => p.k === thresholdK && p.n === totalN);
  const [showCustomSteppers, setShowCustomSteppers] = useState(isCustomQuorum);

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

  const steppersVisible = !compact || showCustomSteppers || isCustomQuorum;

  return (
    <div
      className={cn(
        "rounded-xl border border-slate-800 bg-slate-900/70 backdrop-blur-md",
        compact ? "p-4 space-y-3" : "rounded-2xl p-5 space-y-4",
      )}
    >
      <div className="flex items-center justify-between border-b border-slate-800/80 pb-2.5">
        <div className="flex items-center gap-2 text-slate-100 font-semibold text-sm">
          <Sliders className="h-4 w-4 text-cyan-400" />
          <span>Quorum Policy &amp; Encryption Cipher</span>
        </div>
        {compact && (
          <button
            type="button"
            aria-expanded={steppersVisible}
            onClick={() => setShowCustomSteppers((prev) => !prev)}
            className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-400 hover:text-cyan-300 transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none rounded px-1.5 py-0.5"
          >
            <span>
              Custom ({thresholdK}/{totalN})
            </span>
            <ChevronDown
              className={cn(
                "h-3.5 w-3.5 transition-transform duration-200",
                steppersVisible && "rotate-180",
              )}
            />
          </button>
        )}
      </div>

      {/* Preset Pills */}
      <div
        className={cn(compact ? "flex flex-col gap-2" : "grid grid-cols-1 sm:grid-cols-3 gap-2.5")}
      >
        {presets.map((p) => {
          const isSelected = thresholdK === p.k && totalN === p.n;
          return (
            <button
              type="button"
              key={p.name}
              aria-pressed={isSelected}
              onClick={() => onThresholdChange(p.k, p.n)}
              className={cn(
                "w-full rounded-lg border text-left transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
                compact ? "px-3.5 py-2" : "rounded-xl p-3",
                isSelected
                  ? "border-cyan-500/60 bg-cyan-950/30 text-slate-100 shadow-[0_0_12px_rgba(6,182,212,0.12)]"
                  : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200",
              )}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="font-semibold text-xs text-slate-200">{p.name}</span>
                <span className="font-mono text-xs text-cyan-400 font-semibold shrink-0">
                  {p.k}/{p.n}
                </span>
              </div>
              <p className="text-[11px] text-slate-400 mt-0.5">{p.desc}</p>
            </button>
          );
        })}
      </div>

      {/* Custom Numeric Steppers (collapsible in compact mode) */}
      {steppersVisible && (
        <div className="rounded-xl bg-slate-950/70 border border-slate-800/80 p-3 space-y-2">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            {/* Stepper 1: Required Threshold (k) */}
            <div className="flex items-center justify-between sm:justify-start gap-2">
              <span className="text-xs font-medium text-slate-300" id="stepper-k-label">
                Required Keys (k)
              </span>
              <div className="inline-flex items-center rounded-lg bg-slate-900 border border-slate-700/80 overflow-hidden">
                <button
                  type="button"
                  aria-label="Decrease Required Threshold"
                  disabled={thresholdK <= MIN_QUORUM_VALUE}
                  onClick={() => handleAdjustK(-1)}
                  className="px-2 py-1 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <output
                  aria-labelledby="stepper-k-label"
                  className="px-2 py-0.5 text-xs font-mono font-semibold text-cyan-400 border-x border-slate-800 min-w-[2rem] text-center"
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
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>

            {/* Stepper 2: Total Custodians (n) */}
            <div className="flex items-center justify-between sm:justify-start gap-2">
              <span className="text-xs font-medium text-slate-300" id="stepper-n-label">
                Total Custodians (n)
              </span>
              <div className="inline-flex items-center rounded-lg bg-slate-900 border border-slate-700/80 overflow-hidden">
                <button
                  type="button"
                  aria-label="Decrease Total Custodians"
                  disabled={totalN <= MIN_QUORUM_VALUE}
                  onClick={() => handleAdjustN(-1)}
                  className="px-2 py-1 text-slate-400 hover:text-white hover:bg-slate-800 transition-colors disabled:opacity-30 disabled:cursor-not-allowed cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                >
                  <Minus className="h-3 w-3" />
                </button>
                <output
                  aria-labelledby="stepper-n-label"
                  className="px-2 py-0.5 text-xs font-mono font-semibold text-cyan-400 border-x border-slate-800 min-w-[2rem] text-center"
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
                  <Plus className="h-3 w-3" />
                </button>
              </div>
            </div>
          </div>

          <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
            <span>
              Active Policy: {thresholdK} of {totalN} custodians required
            </span>
            <span>
              {MIN_QUORUM_VALUE} to {MAX_QUORUM_VALUE} range
            </span>
          </div>
        </div>
      )}

      {/* Cipher Selector */}
      <div className="pt-2.5 border-t border-slate-800/80">
        {!compact && (
          <div className="text-xs font-medium text-slate-300 mb-1.5">Encryption Cipher</div>
        )}
        <div className="grid grid-cols-2 gap-2">
          <button
            type="button"
            aria-pressed={cipher === "aes-256-gcm"}
            onClick={() => onCipherChange("aes-256-gcm")}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg border py-2 px-3 text-xs font-mono transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
              cipher === "aes-256-gcm"
                ? "border-cyan-500/60 bg-cyan-950/35 text-cyan-300 font-semibold shadow-[0_0_10px_rgba(6,182,212,0.1)]"
                : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200",
            )}
          >
            <Zap className="h-3.5 w-3.5" /> AES-256-GCM
          </button>
          <button
            type="button"
            aria-pressed={cipher === "xchacha20-poly1305"}
            onClick={() => onCipherChange("xchacha20-poly1305")}
            className={cn(
              "flex items-center justify-center gap-1.5 rounded-lg border py-2 px-3 text-xs font-mono transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
              cipher === "xchacha20-poly1305"
                ? "border-cyan-500/60 bg-cyan-950/35 text-cyan-300 font-semibold shadow-[0_0_10px_rgba(6,182,212,0.1)]"
                : "border-slate-800 bg-slate-950/60 text-slate-400 hover:border-slate-700 hover:text-slate-200",
            )}
          >
            <Shield className="h-3.5 w-3.5" /> XChaCha20-Poly
          </button>
        </div>
      </div>
    </div>
  );
};
