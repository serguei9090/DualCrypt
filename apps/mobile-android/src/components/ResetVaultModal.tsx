import { AlertTriangle, RotateCcw, ShieldAlert, X } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";

interface ResetVaultModalProps {
  isOpen: boolean;
  theme: "dark" | "light";
  onClose: () => void;
  onConfirmReset: () => Promise<void> | void;
}

export const ResetVaultModal: React.FC<ResetVaultModalProps> = ({
  isOpen,
  theme,
  onClose,
  onConfirmReset,
}) => {
  const [step, setStep] = useState<1 | 2>(1);
  const [isResetting, setIsResetting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setStep(1);
      setIsResetting(false);
    }
  }, [isOpen]);

  if (!isOpen) return null;

  const handleFinalConfirm = async () => {
    setIsResetting(true);
    try {
      await onConfirmReset();
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/80 backdrop-blur-sm animate-in fade-in"
      role="dialog"
      aria-modal="true"
      aria-labelledby="reset-vault-title"
    >
      <div
        className={`w-full max-w-sm rounded-2xl border p-5 shadow-2xl space-y-4 text-left ${
          theme === "dark"
            ? "bg-slate-950 border-rose-500/40 text-white"
            : "bg-white border-rose-300 text-slate-900"
        }`}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-rose-500/15 border border-rose-500/30 text-rose-400 shrink-0">
              {step === 1 ? (
                <AlertTriangle className="w-5 h-5" />
              ) : (
                <ShieldAlert className="w-5 h-5" />
              )}
            </div>
            <div>
              <h3 id="reset-vault-title" className="text-sm font-bold">
                {step === 1 ? "Reset DualCrypt Vault?" : "Final Confirmation: Erase Vault"}
              </h3>
              <p className="text-[11px] font-mono text-rose-400">Step {step} of 2</p>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            disabled={isResetting}
            aria-label="Close reset dialog"
            className="p-1 rounded-lg text-slate-400 hover:text-slate-200 cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {step === 1 ? (
          <div className="space-y-3 text-xs">
            <div
              className={`p-3 rounded-xl border space-y-1.5 ${
                theme === "dark"
                  ? "bg-rose-950/25 border-rose-500/30 text-rose-200"
                  : "bg-rose-50 border-rose-200 text-rose-900"
              }`}
            >
              <p className="font-semibold">All locally stored custodian shares will be erased.</p>
              <p
                className={`text-[11px] leading-relaxed ${
                  theme === "dark" ? "text-rose-200/80" : "text-rose-800"
                }`}
              >
                Resetting clears your encrypted key vault, Master PIN profile, and Android Hardware
                Keystore binding. You will need to re-enroll your custodian key shares via QR code
                from DualCrypt Desktop.
              </p>
            </div>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-semibold border transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                  theme === "dark"
                    ? "bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300"
                    : "bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700"
                }`}
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={() => setStep(2)}
                className="flex-1 py-2.5 px-3 rounded-xl text-xs font-bold bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/50 text-rose-300 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
              >
                Continue to Reset
              </button>
            </div>
          </div>
        ) : (
          <div className="space-y-3 text-xs">
            <p
              className={`leading-relaxed ${
                theme === "dark" ? "text-slate-300" : "text-slate-700"
              }`}
            >
              This action is permanent and cannot be undone. Confirm factory reset to wipe local
              vault storage and return to first-time security setup.
            </p>

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                onClick={() => setStep(1)}
                disabled={isResetting}
                className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                  theme === "dark"
                    ? "bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300"
                    : "bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700"
                }`}
              >
                Back
              </button>
              <button
                type="button"
                onClick={handleFinalConfirm}
                disabled={isResetting}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-500 text-white transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>{isResetting ? "Wiping Vault..." : "Erase & Reset Vault"}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
};
