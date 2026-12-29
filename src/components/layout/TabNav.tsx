import { History, KeyRound, Lock, Unlock } from "lucide-react";
import type React from "react";
import { isAuditHistoryEnabled } from "../../lib/historyStore";
import { cn } from "../../lib/utils";
import { Tab, TabList } from "../ui/Tabs";

export type ActiveTab = "encrypt" | "decrypt" | "keytools" | "history" | "settings";

interface TabNavProps {
  activeTab: ActiveTab;
  unsavedEncryptSharesCount?: number;
  disabled?: boolean;
}

export const TabNav: React.FC<TabNavProps> = ({
  activeTab,
  unsavedEncryptSharesCount = 0,
  disabled = false,
}) => {
  const showHistoryTab = isAuditHistoryEnabled();

  return (
    <nav
      aria-label="Primary navigation"
      className="border-b border-slate-800 bg-slate-950/40 px-6 overflow-x-auto"
    >
      <TabList ariaLabel="Primary workspaces" className="flex">
        <Tab
          value="encrypt"
          disabled={disabled}
          title={
            disabled
              ? "Wait for active cryptographic job to finish before switching tabs"
              : undefined
          }
          className={cn(
            "flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
            disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
            activeTab === "encrypt"
              ? "border-cyan-400 text-cyan-300 bg-cyan-500/5 shadow-[0_2px_10px_rgba(6,182,212,0.15)]"
              : "border-transparent text-slate-400 hover:text-slate-200",
          )}
        >
          <Lock className="h-4 w-4" aria-hidden="true" />
          <span>Encrypt & Split</span>
          {unsavedEncryptSharesCount > 0 && (
            <span
              data-testid="unsaved-shares-badge"
              className="ml-1 px-2 py-0.5 text-[11px] font-semibold rounded-full bg-amber-500/15 text-amber-300 border border-amber-500/40 leading-none"
            >
              {unsavedEncryptSharesCount} unsaved
            </span>
          )}
        </Tab>

        <Tab
          value="decrypt"
          disabled={disabled}
          title={
            disabled
              ? "Wait for active cryptographic job to finish before switching tabs"
              : undefined
          }
          className={cn(
            "flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
            disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
            activeTab === "decrypt"
              ? "border-emerald-400 text-emerald-300 bg-emerald-500/5 shadow-[0_2px_10px_rgba(16,185,129,0.15)]"
              : "border-transparent text-slate-400 hover:text-slate-200",
          )}
        >
          <Unlock className="h-4 w-4" aria-hidden="true" />
          <span>Quorum Unlock & Decrypt</span>
        </Tab>

        <Tab
          value="keytools"
          disabled={disabled}
          title={
            disabled
              ? "Wait for active cryptographic job to finish before switching tabs"
              : undefined
          }
          className={cn(
            "flex items-center gap-2 border-b-2 px-5 py-3 text-sm font-medium transition-all whitespace-nowrap focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
            disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
            activeTab === "keytools"
              ? "border-amber-400 text-amber-300 bg-amber-500/5"
              : "border-transparent text-slate-400 hover:text-slate-200",
          )}
        >
          <KeyRound className="h-4 w-4" aria-hidden="true" />
          <span>Key Escrow & Shares</span>
        </Tab>

        {showHistoryTab && (
          <Tab
            value="history"
            disabled={disabled}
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
            <History className="h-4 w-4" aria-hidden="true" />
            <span>Activity & Audit History</span>
          </Tab>
        )}
      </TabList>
    </nav>
  );
};
