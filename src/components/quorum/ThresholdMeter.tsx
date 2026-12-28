import { Lock, Unlock } from "lucide-react";
import type React from "react";
import { cn } from "../../lib/utils";

interface ThresholdMeterProps {
  requiredK: number;
  totalN: number;
  providedCount: number;
  isUnlocked: boolean;
  mode?: "encrypt_setup" | "decrypt_unlock";
}

export const ThresholdMeter: React.FC<ThresholdMeterProps> = ({
  requiredK,
  totalN,
  providedCount,
  isUnlocked,
  mode = "decrypt_unlock",
}) => {
  const isEncryptSetup = mode === "encrypt_setup";
  const targetCount = isEncryptSetup ? totalN : requiredK;
  const isComplete = isEncryptSetup ? totalN > 0 && providedCount >= totalN : isUnlocked;
  const remainingCount = Math.max(0, targetCount - providedCount);
  const progressPct = targetCount > 0 ? Math.min(100, (providedCount / targetCount) * 100) : 0;

  return (
    <section
      aria-label={isEncryptSetup ? "Custodian Setup Progress" : "Cryptographic Quorum Status"}
      className="relative overflow-hidden rounded-2xl border border-slate-800 bg-slate-900/80 p-5 backdrop-blur-md"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
        <div className="flex items-center gap-3 min-w-0">
          <div
            className={cn(
              "flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border transition-all duration-500",
              isComplete
                ? "border-emerald-500/50 bg-emerald-500/10 text-emerald-400 shadow-[0_0_20px_rgba(16,185,129,0.3)]"
                : "border-cyan-500/40 bg-cyan-500/10 text-cyan-400",
            )}
          >
            {!isEncryptSetup && isComplete ? (
              <Unlock className="h-6 w-6 animate-pulse" />
            ) : (
              <Lock className="h-6 w-6" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="text-sm font-bold text-slate-100">
                {isEncryptSetup
                  ? "Custodian Setup Progress"
                  : isComplete
                    ? "Quorum Threshold Satisfied"
                    : "Quorum Threshold Required"}
              </h3>
              <span
                className={cn(
                  "font-mono text-xs px-2 py-0.5 rounded-full border font-semibold whitespace-nowrap",
                  isComplete
                    ? "bg-emerald-500/15 text-emerald-300 border-emerald-500/30"
                    : "bg-cyan-500/15 text-cyan-300 border-cyan-500/30",
                )}
              >
                {isEncryptSetup
                  ? `${providedCount} / ${totalN} Ready`
                  : `${providedCount} / ${requiredK} Verified`}
              </span>
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Requires {requiredK} of {totalN} custodian keys to unlock
            </p>
          </div>
        </div>

        <div className="text-right shrink-0">
          <span className="font-mono text-xs text-slate-500 whitespace-nowrap">
            Total Custodians: {totalN}
          </span>
        </div>
      </div>

      {/* Progress Bar Container with ARIA semantics */}
      <div
        role="progressbar"
        aria-valuenow={providedCount}
        aria-valuemin={0}
        aria-valuemax={targetCount}
        aria-label={
          isEncryptSetup
            ? "Custodian setup readiness progress"
            : "Quorum unlock verification progress"
        }
        className="relative h-3 w-full overflow-hidden rounded-full bg-slate-950 border border-slate-800 p-0.5"
      >
        <div
          className={cn(
            "h-full rounded-full transition-all duration-500 ease-out",
            isComplete
              ? "bg-gradient-to-r from-emerald-500 to-teal-400 shadow-[0_0_15px_rgba(16,185,129,0.5)]"
              : "bg-gradient-to-r from-cyan-600 to-teal-500 shadow-[0_0_15px_rgba(6,182,212,0.5)]",
          )}
          style={{ width: `${progressPct}%` }}
        />
      </div>

      {/* Threshold Pin Markers */}
      <div
        className="mt-2 flex justify-between text-[11px] font-mono text-slate-500"
        aria-live="polite"
      >
        <span>0 Custodians</span>
        <span className={cn("font-semibold", isComplete ? "text-emerald-400" : "text-cyan-400")}>
          {isEncryptSetup
            ? isComplete
              ? "All Custodians Configured"
              : `${remainingCount} ${remainingCount === 1 ? "Custodian" : "Custodians"} Remaining`
            : isComplete
              ? "✔ Master Key Reconstructible"
              : `Requires ${requiredK} Keys to Unlock`}
        </span>
        <span>{totalN} Custodians</span>
      </div>
    </section>
  );
};
