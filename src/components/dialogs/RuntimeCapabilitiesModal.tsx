import { CheckCircle2, Lock, Terminal } from "lucide-react";
import type React from "react";
import { AccessibleDialog } from "./AccessibleDialog";

export interface RuntimeCapabilitiesModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

const BROWSER_WASM_FEATURES = [
  "Local Argon2id",
  "XChaCha20-Poly1305",
  "ML-KEM-768",
  "ML-DSA-65",
] as const;

const DESKTOP_APP_FEATURES = ["OS Memory Locking", "SMTP Share Relay", "Local LAN Server"] as const;

export const RuntimeCapabilitiesModal: React.FC<RuntimeCapabilitiesModalProps> = ({
  open,
  onOpenChange,
}) => {
  return (
    <AccessibleDialog
      open={open}
      onOpenChange={onOpenChange}
      title="Browser WebAssembly vs. Desktop App"
      srDescription="Comparison of cryptographic modules active in Browser WebAssembly mode and native OS features requiring the DualCrypt Desktop App."
      closeLabel="Close modal"
      headerIcon={
        <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-cyan-500/30 bg-cyan-500/10 text-cyan-400">
          <Terminal className="h-4 w-4" aria-hidden="true" />
        </div>
      }
      contentClassName="max-w-2xl bg-slate-900/95 border-slate-800 space-y-5"
      titleClassName="text-base font-semibold tracking-tight text-slate-100"
      headerClassName="pb-4 border-slate-800/80"
    >
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
        {/* Column 1: Active in Browser (WASM) */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-mono text-xs font-semibold text-cyan-300">
              Active in Browser (WASM)
            </h4>
            <span className="rounded-md border border-cyan-500/30 bg-cyan-950/50 px-2 py-0.5 font-mono text-[11px] font-medium text-cyan-300 whitespace-nowrap">
              {BROWSER_WASM_FEATURES.length} Modules
            </span>
          </div>
          <ul className="space-y-2.5 pt-1">
            {BROWSER_WASM_FEATURES.map((feature) => (
              <li key={feature} className="flex items-center gap-2.5 text-sm text-slate-200">
                <CheckCircle2 className="h-4 w-4 text-cyan-400 shrink-0" aria-hidden="true" />
                <span>{feature}</span>
              </li>
            ))}
          </ul>
        </div>

        {/* Column 2: Requires Desktop App */}
        <div className="rounded-xl border border-slate-800 bg-slate-950/80 p-4 space-y-3">
          <div className="flex items-center justify-between gap-2">
            <h4 className="font-mono text-xs font-semibold text-slate-300">Requires Desktop App</h4>
            <span className="rounded-md border border-slate-700 bg-slate-800/80 px-2 py-0.5 font-mono text-[11px] font-medium text-slate-300 whitespace-nowrap">
              Native OS
            </span>
          </div>
          <ul className="space-y-2.5 pt-1">
            {DESKTOP_APP_FEATURES.map((feature) => (
              <li key={feature} className="flex items-center gap-2.5 text-sm text-slate-400">
                <Lock className="h-4 w-4 text-slate-400 shrink-0" aria-hidden="true" />
                <span>{feature}</span>
              </li>
            ))}
          </ul>
        </div>
      </div>

      <div className="flex justify-end pt-1">
        <button
          type="button"
          onClick={() => onOpenChange(false)}
          className="rounded-lg border border-slate-700 bg-slate-950/80 hover:bg-slate-800 px-4 py-2 font-mono text-xs font-medium text-slate-200 hover:text-white transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
        >
          Close
        </button>
      </div>
    </AccessibleDialog>
  );
};
