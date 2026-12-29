import { AlertTriangle, ChevronDown, ChevronUp, RotateCcw, X } from "lucide-react";
import type React from "react";
import { useState } from "react";
import type { MappedError } from "../../lib/errorMapper";

interface ErrorRecoveryBannerProps {
  rawError: string;
  mappedError?: MappedError;
  onResetCredentials?: () => void;
  onDismiss: () => void;
}

export const ErrorRecoveryBanner: React.FC<ErrorRecoveryBannerProps> = ({
  rawError,
  mappedError,
  onResetCredentials,
  onDismiss,
}) => {
  const [showTechnicalDetails, setShowTechnicalDetails] = useState(false);

  const title = mappedError?.title || "Cryptographic Operation Failed";
  const message = mappedError?.message || rawError;
  const guidance = mappedError?.guidance;

  return (
    <div
      role="alert"
      className="rounded-2xl border border-rose-500/50 bg-rose-950/35 p-4 text-rose-100 shadow-[0_0_25px_rgba(244,63,94,0.12)] backdrop-blur-md space-y-3"
    >
      <div className="flex items-start gap-3">
        <div className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-rose-500/40 bg-rose-500/15 text-rose-400">
          <AlertTriangle className="h-4 w-4" />
        </div>

        <div className="flex-1 min-w-0 space-y-1">
          <h3 className="text-sm font-semibold text-rose-200">{title}</h3>
          <p className="text-xs text-rose-100/90 leading-relaxed">{message}</p>
          {guidance && <p className="text-xs text-rose-200/80 leading-relaxed">{guidance}</p>}
        </div>

        <button
          type="button"
          aria-label="Dismiss error banner"
          onClick={onDismiss}
          className="rounded-lg p-1 text-rose-300 hover:bg-rose-500/20 hover:text-rose-100 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:outline-none"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 pl-11">
        <button
          type="button"
          aria-expanded={showTechnicalDetails}
          onClick={() => setShowTechnicalDetails((prev) => !prev)}
          className="inline-flex items-center gap-1.5 text-[11px] font-medium text-rose-300 hover:text-rose-100 transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-rose-400 focus-visible:outline-none rounded px-1.5 py-0.5"
        >
          {showTechnicalDetails ? (
            <ChevronUp className="h-3.5 w-3.5" />
          ) : (
            <ChevronDown className="h-3.5 w-3.5" />
          )}
          <span>{showTechnicalDetails ? "Hide Technical Details" : "Technical Details"}</span>
        </button>

        <div className="flex items-center gap-2">
          {onResetCredentials && (
            <button
              type="button"
              onClick={onResetCredentials}
              className="inline-flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-500/15 hover:bg-rose-500/25 px-3 py-1.5 text-xs font-semibold text-rose-100 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:outline-none"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Reset All Credentials</span>
            </button>
          )}
          <button
            type="button"
            onClick={onDismiss}
            className="rounded-lg border border-slate-700/80 bg-slate-900/80 hover:bg-slate-800 px-3 py-1.5 text-xs font-medium text-slate-200 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:outline-none"
          >
            Dismiss
          </button>
        </div>
      </div>

      {showTechnicalDetails && (
        <div className="ml-11 rounded-xl border border-rose-500/30 bg-slate-950/80 px-3 py-2 font-mono text-[11px] text-rose-300 break-words">
          {rawError}
        </div>
      )}
    </div>
  );
};
