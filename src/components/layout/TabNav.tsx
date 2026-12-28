import { History, KeyRound, Lock, Unlock } from "lucide-react";
import type React from "react";
import { isAuditHistoryEnabled } from "../../lib/historyStore";
import { cn } from "../../lib/utils";

export type ActiveTab = "encrypt" | "decrypt" | "keytools" | "history" | "settings";

interface TabNavProps {
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  unsavedEncryptSharesCount?: number;
  hasActiveEncryptSession?: boolean;
  hasActiveDecryptSession?: boolean;
  disabled?: boolean;
}

export const TabNav: React.FC<TabNavProps> = ({
  activeTab,
  onTabChange,
  unsavedEncryptSharesCount = 0,
  hasActiveEncryptSession = false,
  hasActiveDecryptSession = false,
  disabled = false,
}) => {
  const showHistoryTab = isAuditHistoryEnabled();

  return (
    <div className="flex border-b border-slate-800 bg-slate-950/40 px-6 overflow-x-auto">
      <button
        type="button"
        disabled={disabled}
        onClick={() => onTabChange("encrypt")}
        title={
          disabled ? "Wait for active cryptographic job to finish before switching tabs" : undefined
        }
        className={cn(
          "flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
          disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
          activeTab === "encrypt"
            ? "border-cyan-400 text-cyan-300 bg-cyan-500/5 shadow-[0_2px_10px_rgba(6,182,212,0.15)]"
            : "border-transparent text-slate-400 hover:text-slate-200",
        )}
      >
        <Lock className="h-4 w-4" />
        <span>Encrypt & Split</span>
        {hasActiveEncryptSession && unsavedEncryptSharesCount === 0 && (
          <span
            data-testid="encrypt-session-dot"
            className="w-1.5 h-1.5 rounded-full bg-cyan-400 shadow-[0_0_6px_rgba(34,211,238,0.9)]"
            title="Encrypt session active"
          />
        )}
        {unsavedEncryptSharesCount > 0 && (
          <span
            data-testid="unsaved-shares-badge"
            className="ml-1 px-2 py-0.5 text-[11px] font-semibold rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40 leading-none"
          >
            {unsavedEncryptSharesCount} unsaved
          </span>
        )}
      </button>

      <button
        type="button"
        disabled={disabled}
        onClick={() => onTabChange("decrypt")}
        title={
          disabled ? "Wait for active cryptographic job to finish before switching tabs" : undefined
        }
        className={cn(
          "flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
          disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
          activeTab === "decrypt"
            ? "border-emerald-400 text-emerald-300 bg-emerald-500/5 shadow-[0_2px_10px_rgba(16,185,129,0.15)]"
            : "border-transparent text-slate-400 hover:text-slate-200",
        )}
      >
        <Unlock className="h-4 w-4" />
        <span>Quorum Unlock & Decrypt</span>
        {hasActiveDecryptSession && (
          <span
            data-testid="decrypt-session-dot"
            className="w-1.5 h-1.5 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.9)]"
            title="Decrypt session active"
          />
        )}
      </button>

      <button
        type="button"
        disabled={disabled}
        onClick={() => onTabChange("keytools")}
        title={
          disabled ? "Wait for active cryptographic job to finish before switching tabs" : undefined
        }
        className={cn(
          "flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
          disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
          activeTab === "keytools"
            ? "border-amber-400 text-amber-300 bg-amber-500/5"
            : "border-transparent text-slate-400 hover:text-slate-200",
        )}
      >
        <KeyRound className="h-4 w-4" />
        <span>Key Escrow & Shares</span>
      </button>

      {showHistoryTab && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => onTabChange("history")}
          title={
            disabled
              ? "Wait for active cryptographic job to finish before switching tabs"
              : undefined
          }
          className={cn(
            "flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
            disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
            activeTab === "history"
              ? "border-orange-400 text-orange-300 bg-orange-500/5 shadow-[0_2px_10px_rgba(249,115,22,0.15)]"
              : "border-transparent text-slate-400 hover:text-slate-200",
          )}
        >
          <History className="h-4 w-4" />
          <span>Activity & Audit History</span>
        </button>
      )}
    </div>
  );
};
