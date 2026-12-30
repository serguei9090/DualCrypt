import { AlertTriangle, Cpu, Lock, Settings, Shield, ShieldAlert } from "lucide-react";
import type React from "react";
import { useRuntimeCapabilities } from "../../lib/capabilities";
import { cn } from "../../lib/utils";
import type { ActiveTab } from "./TabNav";

interface HeaderProps {
  activeTab?: ActiveTab;
  onTabChange?: (tab: ActiveTab) => void;
  disabled?: boolean;
}

export const Header: React.FC<HeaderProps> = ({ activeTab, onTabChange, disabled = false }) => {
  const capabilities = useRuntimeCapabilities();
  return (
    <header className="border-b border-slate-800/80 bg-slate-950/60 backdrop-blur-md px-4 sm:px-6 py-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-400 shadow-[0_0_20px_rgba(6,182,212,0.25)]">
            <Shield className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="text-xl font-semibold tracking-tight text-slate-100">
                Dual<span className="text-cyan-400">Crypt</span>
              </h1>
              <span className="rounded-full border border-cyan-500/30 bg-cyan-950/50 px-2 py-0.5 font-mono text-[10px] font-semibold text-cyan-300">
                v0.5.5
              </span>
            </div>
            <p className="text-xs text-slate-400">
              Zero-Trust Dual-Custody & Threshold Cryptographic Engine
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
          {capabilities.isDesktop ? (
            <>
              <div className="hidden sm:flex items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/50 px-3 py-1.5 font-mono text-xs text-slate-400">
                <Cpu className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                <span>Rust GF(256) Core</span>
              </div>

              <div className="flex items-center gap-1.5 rounded-lg border border-emerald-500/20 bg-emerald-500/10 px-3 py-1.5 font-mono text-xs text-emerald-400">
                <Lock className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Memory Locked</span>
              </div>
            </>
          ) : (
            <>
              {capabilities.wasmStatus === "error" ? (
                <div
                  className="flex items-center gap-1.5 rounded-lg border border-rose-500/40 bg-rose-950/40 px-2.5 sm:px-3 py-1 sm:py-1.5 font-mono text-[11px] sm:text-xs text-rose-300 whitespace-nowrap"
                  title={
                    capabilities.wasmError || "WebAssembly cryptographic engine failed to load"
                  }
                >
                  <AlertTriangle
                    className="h-3.5 w-3.5 text-rose-400 shrink-0"
                    aria-hidden="true"
                  />
                  <span>WASM Core Unavailable</span>
                </div>
              ) : (
                <div
                  className="flex items-center gap-1.5 rounded-lg border border-cyan-500/40 bg-cyan-950/40 px-2.5 sm:px-3 py-1 sm:py-1.5 font-mono text-[11px] sm:text-xs text-cyan-300 whitespace-nowrap"
                  title="Local Rust WebAssembly engine (Argon2id, XChaCha20-Poly1305, ML-KEM-768, ML-DSA-65)"
                >
                  <Cpu className="h-3.5 w-3.5 text-cyan-400 shrink-0" aria-hidden="true" />
                  <span>
                    {capabilities.wasmLoaded ? "WASM Rust Core" : "WASM Rust Core (Loading...)"}
                  </span>
                </div>
              )}

              <div
                className="flex items-center gap-1.5 rounded-lg border border-amber-500/35 bg-amber-950/20 px-2.5 sm:px-3 py-1 sm:py-1.5 font-mono text-[11px] sm:text-xs text-amber-300/90 whitespace-nowrap"
                title="Browser Sandbox (No OS Lock): OS memory locking, SMTP relay, and local server require the Desktop App"
              >
                <ShieldAlert
                  className="h-3.5 w-3.5 text-amber-400/90 shrink-0"
                  aria-hidden="true"
                />
                <span>Browser Sandbox</span>
              </div>
            </>
          )}

          {onTabChange && (
            <button
              type="button"
              disabled={disabled}
              aria-label="Settings, SMTP & Defaults"
              onClick={() => onTabChange("settings")}
              className={cn(
                "flex items-center justify-center p-2 rounded-lg border transition-all",
                disabled ? "opacity-50 cursor-not-allowed" : "cursor-pointer",
                activeTab === "settings"
                  ? "border-purple-500/50 bg-purple-500/20 text-purple-300 shadow-[0_0_15px_rgba(168,85,247,0.35)]"
                  : "border-slate-800 bg-slate-900/60 text-slate-400 hover:text-slate-200 hover:border-slate-700 hover:bg-slate-800",
              )}
              title={
                disabled
                  ? "Wait for active cryptographic job to finish before opening Settings"
                  : "Settings, SMTP & Defaults"
              }
            >
              <Settings
                aria-hidden="true"
                className={cn(
                  "h-4 w-4 transition-transform duration-300",
                  !disabled && "hover:rotate-45",
                  activeTab === "settings" && "text-purple-300",
                )}
              />
            </button>
          )}
        </div>
      </div>
    </header>
  );
};
