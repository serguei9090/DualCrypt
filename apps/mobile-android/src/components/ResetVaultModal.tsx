import { AlertTriangle, RotateCcw, ShieldAlert } from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { AccessibleDialog } from "./AccessibleDialog";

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

  const handleFinalConfirm = async () => {
    setIsResetting(true);
    try {
      await onConfirmReset();
    } finally {
      setIsResetting(false);
    }
  };

  return (
    <AccessibleDialog
      open={isOpen}
      onOpenChange={(open) => {
        if (!open && !isResetting) {
          onClose();
        }
      }}
      title={step === 1 ? "Reset DualCrypt Vault?" : "Final Confirmation: Erase Vault"}
      description={`Step ${step} of 2`}
      closeLabel="Close reset dialog"
      showCloseButton={!isResetting}
      closeOnOverlayClick={!isResetting}
      headerIcon={
        <div
          className={`p-2 rounded-xl border shrink-0 ${
            theme === "dark"
              ? "bg-rose-500/15 border-rose-500/30 text-rose-400"
              : "bg-rose-50 border-rose-300 text-rose-600"
          }`}
        >
          {step === 1 ? (
            <AlertTriangle className="w-5 h-5" aria-hidden="true" />
          ) : (
            <ShieldAlert className="w-5 h-5" aria-hidden="true" />
          )}
        </div>
      }
      contentClassName={`max-w-sm space-y-4 p-5 text-left ${
        theme === "dark"
          ? "bg-slate-950 border-rose-500/40 text-white"
          : "bg-white border-rose-300 text-slate-900"
      }`}
      headerClassName={`items-start ${theme === "dark" ? "border-slate-800" : "border-slate-200"}`}
      titleClassName="text-sm font-bold font-sans"
      descriptionClassName={`text-[11px] font-mono ${
        theme === "dark" ? "text-rose-400" : "text-rose-700"
      }`}
      closeButtonClassName={
        theme === "dark"
          ? "text-slate-400 hover:text-slate-200"
          : "text-slate-500 hover:text-slate-900"
      }
    >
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
              className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-bold border transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none ${
                theme === "dark"
                  ? "bg-rose-500/20 hover:bg-rose-500/30 border-rose-500/50 text-rose-200"
                  : "bg-rose-600 hover:bg-rose-700 border-rose-700 text-white"
              }`}
            >
              Continue to Reset
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 text-xs">
          <p
            className={`leading-relaxed ${theme === "dark" ? "text-slate-300" : "text-slate-700"}`}
          >
            This action is permanent and cannot be undone. Confirm factory reset to wipe local vault
            storage and return to first-time security setup.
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
              className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              <span>{isResetting ? "Wiping Vault..." : "Erase & Reset Vault"}</span>
            </button>
          </div>
        </div>
      )}
    </AccessibleDialog>
  );
};
