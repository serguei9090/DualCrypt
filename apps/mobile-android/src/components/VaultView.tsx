import {
  AlertTriangle,
  Atom,
  ChevronRight,
  FileKey,
  KeyRound,
  Plus,
  Search,
  SearchX,
  Shield,
  Trash2,
  Unlock,
  X,
} from "lucide-react";
import type React from "react";
import { useState } from "react";
import { deleteEncryptedVaultKey, type VaultKeyItem } from "../lib/vaultStorage";
import { AccessibleDialog } from "./AccessibleDialog";

interface VaultViewProps {
  keys: VaultKeyItem[];
  sessionKey: CryptoKey | null;
  salt: Uint8Array | null;
  theme: "dark" | "light";
  onKeysChanged: () => void;
  onOpenEnrollScanner: () => void;
  onOpenDecryptScanner: () => void;
}

export const VaultView: React.FC<VaultViewProps> = ({
  keys,
  sessionKey,
  salt,
  theme,
  onKeysChanged,
  onOpenEnrollScanner,
  onOpenDecryptScanner,
}) => {
  const [searchTerm, setSearchTerm] = useState("");
  const [selectedKey, setSelectedKey] = useState<VaultKeyItem | null>(null);
  const [keyPendingDelete, setKeyPendingDelete] = useState<VaultKeyItem | null>(null);
  const [isDeletingKey, setIsDeletingKey] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const requestDeleteKey = (keyItem: VaultKeyItem, e?: React.MouseEvent) => {
    e?.stopPropagation();
    if (!sessionKey || !salt) return;
    setDeleteError(null);
    if (selectedKey) {
      setSelectedKey(null);
    }
    setKeyPendingDelete(keyItem);
  };

  const confirmDeleteKey = async () => {
    if (!keyPendingDelete || !sessionKey || !salt) return;
    setIsDeletingKey(true);
    setDeleteError(null);
    try {
      await deleteEncryptedVaultKey(keyPendingDelete.id, sessionKey, salt);
      setKeyPendingDelete(null);
      onKeysChanged();
    } catch (err) {
      setDeleteError(
        err instanceof Error ? err.message : "Failed to delete custodian key from enclave.",
      );
    } finally {
      setIsDeletingKey(false);
    }
  };

  const trimmedSearch = searchTerm.trim();
  const filteredKeys = keys.filter(
    (k) =>
      k.fileName.toLowerCase().includes(searchTerm.toLowerCase()) ||
      k.custodianLabel.toLowerCase().includes(searchTerm.toLowerCase()),
  );

  return (
    <div className="w-full space-y-4 animate-in fade-in">
      {/* Top Primary Actions (Sleek Glassmorphic Action Cards) */}
      <div className="grid grid-cols-2 gap-3">
        <button
          type="button"
          onClick={onOpenEnrollScanner}
          className={`flex flex-col items-center justify-center p-3.5 rounded-2xl border transition-all cursor-pointer text-center group focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
            theme === "dark"
              ? "bg-gradient-to-b from-cyan-950/40 to-slate-950/70 hover:from-cyan-900/50 hover:to-slate-900 border-cyan-500/40 text-cyan-300 shadow-[0_0_20px_rgba(6,182,212,0.15)]"
              : "bg-gradient-to-b from-cyan-50 to-white hover:from-cyan-100 hover:to-white border-cyan-300 text-cyan-800 shadow-sm"
          }`}
        >
          <div
            className={`p-2.5 rounded-xl border mb-2 transition-transform group-hover:scale-110 ${
              theme === "dark"
                ? "bg-cyan-500/20 border-cyan-400/40 text-cyan-400"
                : "bg-cyan-600/10 border-cyan-600/30 text-cyan-700"
            }`}
          >
            <Plus className="w-5 h-5" />
          </div>
          <span className="text-xs font-bold tracking-tight">Scan & Add Key</span>
          <span
            className={`text-[10px] font-mono mt-0.5 ${
              theme === "dark" ? "text-slate-400" : "text-slate-500"
            }`}
          >
            From Encrypt Screen
          </span>
        </button>

        <button
          type="button"
          onClick={onOpenDecryptScanner}
          className={`flex flex-col items-center justify-center p-3.5 rounded-2xl border transition-all cursor-pointer text-center group focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
            theme === "dark"
              ? "bg-gradient-to-b from-emerald-950/40 to-slate-950/70 hover:from-emerald-900/50 hover:to-slate-900 border-emerald-500/40 text-emerald-300 shadow-[0_0_20px_rgba(16,185,129,0.15)]"
              : "bg-gradient-to-b from-emerald-50 to-white hover:from-emerald-100 hover:to-white border-emerald-300 text-emerald-800 shadow-sm"
          }`}
        >
          <div
            className={`p-2.5 rounded-xl border mb-2 transition-transform group-hover:scale-110 ${
              theme === "dark"
                ? "bg-emerald-500/20 border-emerald-400/40 text-emerald-400"
                : "bg-emerald-600/10 border-emerald-600/30 text-emerald-700"
            }`}
          >
            <Unlock className="w-5 h-5" />
          </div>
          <span className="text-xs font-bold tracking-tight">Authorize Decrypt</span>
          <span
            className={`text-[10px] font-mono mt-0.5 ${
              theme === "dark" ? "text-slate-400" : "text-slate-500"
            }`}
          >
            Auto-Match & Unlock
          </span>
        </button>
      </div>

      {/* Vault Header & Search */}
      <div className="space-y-2 pt-1">
        <div className="flex items-center justify-between">
          <div
            className={`flex items-center gap-1.5 text-xs font-bold ${
              theme === "dark" ? "text-slate-200" : "text-slate-800"
            }`}
          >
            <KeyRound className="w-4 h-4 text-cyan-400" />
            <span>Stored Custodian Keys ({keys.length})</span>
          </div>
          <span
            className={`text-[10px] font-mono px-2 py-0.5 rounded-full border ${
              theme === "dark"
                ? "text-emerald-400 bg-emerald-950/50 border-emerald-800/40"
                : "text-emerald-700 bg-emerald-50 border-emerald-200"
            }`}
          >
            Hardware Enclave
          </span>
        </div>

        <div className="relative">
          <Search
            className={`absolute left-3 top-1/2 -translate-y-1/2 w-3.5 h-3.5 pointer-events-none ${
              theme === "dark" ? "text-slate-500" : "text-slate-400"
            }`}
            aria-hidden="true"
          />
          <input
            type="text"
            aria-label="Search custodian keys"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Search keys by filename or role..."
            className={`w-full pl-9 pr-9 py-2.5 rounded-xl border text-xs transition-all focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
              theme === "dark"
                ? "border-slate-800 bg-slate-950 text-white placeholder-slate-500 focus:border-cyan-500"
                : "border-slate-300 bg-white text-slate-900 placeholder-slate-400 focus:border-cyan-600 shadow-sm"
            }`}
          />
          {searchTerm.length > 0 && (
            <button
              type="button"
              onClick={() => setSearchTerm("")}
              aria-label="Clear search"
              className={`absolute right-2 top-1/2 -translate-y-1/2 p-1 rounded-lg transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                theme === "dark"
                  ? "text-slate-400 hover:text-white hover:bg-slate-800"
                  : "text-slate-500 hover:text-slate-900 hover:bg-slate-100"
              }`}
            >
              <X className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      {/* Keys List */}
      <div className="space-y-2.5 max-h-[55vh] overflow-y-auto pr-0.5">
        {keys.length === 0 ? (
          <div
            className={`rounded-2xl border border-dashed p-8 text-center space-y-2 ${
              theme === "dark"
                ? "border-slate-800 bg-slate-950/30 text-slate-400"
                : "border-slate-300 bg-white text-slate-600"
            }`}
          >
            <FileKey
              className={`w-8 h-8 mx-auto ${theme === "dark" ? "text-slate-600" : "text-slate-400"}`}
              aria-hidden="true"
            />
            <div className="text-xs font-semibold">No Keys in Offline Vault</div>
            <p
              className={`text-[11px] max-w-xs mx-auto ${
                theme === "dark" ? "text-slate-500" : "text-slate-500"
              }`}
            >
              When encrypting on desktop, click <strong>📲 Scan to Phone (QR)</strong> and scan it
              with the <strong>Scan & Add Key</strong> button above.
            </p>
          </div>
        ) : filteredKeys.length === 0 ? (
          <div
            className={`rounded-2xl border border-dashed p-6 text-center space-y-3 ${
              theme === "dark"
                ? "border-slate-800 bg-slate-950/40 text-slate-300"
                : "border-slate-300 bg-white text-slate-700"
            }`}
          >
            <div
              className={`w-11 h-11 rounded-full border mx-auto flex items-center justify-center ${
                theme === "dark"
                  ? "bg-slate-900 border-slate-800 text-slate-400"
                  : "bg-slate-100 border-slate-200 text-slate-500"
              }`}
            >
              <SearchX className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <div
                className={`text-xs font-semibold ${
                  theme === "dark" ? "text-white" : "text-slate-900"
                }`}
              >
                No matching keys
              </div>
              <p
                className={`text-[11px] max-w-xs mx-auto break-words ${
                  theme === "dark" ? "text-slate-400" : "text-slate-600"
                }`}
              >
                {trimmedSearch
                  ? `No matching keys for "${trimmedSearch}".`
                  : "No keys match your current search filter."}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSearchTerm("")}
              className="inline-flex items-center justify-center px-4 py-2 rounded-xl bg-cyan-500 hover:bg-cyan-400 text-[#070B12] font-bold text-xs shadow-sm transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
            >
              Clear Search
            </button>
          </div>
        ) : (
          filteredKeys.map((keyItem) => (
            <div
              key={keyItem.id}
              className={`rounded-2xl border p-3.5 space-y-2.5 transition-all relative overflow-hidden ${
                theme === "dark"
                  ? "border-slate-800/90 bg-slate-900/70 hover:border-slate-700 hover:bg-slate-900"
                  : "border-slate-200 bg-white hover:border-cyan-300 hover:shadow-md"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <button
                  type="button"
                  onClick={() => setSelectedKey(keyItem)}
                  className="flex items-start gap-2.5 min-w-0 flex-1 text-left cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none rounded-xl p-1 -m-1"
                >
                  <div
                    className={`p-2 rounded-xl border shrink-0 mt-0.5 ${
                      keyItem.authType === "pqc"
                        ? theme === "dark"
                          ? "bg-purple-950/50 border-purple-500/30 text-purple-400"
                          : "bg-purple-50 border-purple-200 text-purple-700"
                        : theme === "dark"
                          ? "bg-cyan-950/50 border-cyan-500/30 text-cyan-400"
                          : "bg-cyan-50 border-cyan-200 text-cyan-700"
                    }`}
                  >
                    {keyItem.authType === "pqc" ? (
                      <Atom className="w-4 h-4" />
                    ) : (
                      <FileKey className="w-4 h-4" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1">
                    <div
                      className={`text-xs font-bold truncate font-mono ${
                        theme === "dark" ? "text-white" : "text-slate-900"
                      }`}
                    >
                      {keyItem.fileName}
                    </div>
                    <div
                      className={`text-[11px] font-medium truncate ${
                        theme === "dark" ? "text-slate-300" : "text-slate-600"
                      }`}
                    >
                      Custodian {keyItem.custodianId}: {keyItem.custodianLabel}
                    </div>
                  </div>
                  <ChevronRight
                    className={`w-4 h-4 mt-2 shrink-0 ${
                      theme === "dark" ? "text-slate-600" : "text-slate-300"
                    }`}
                  />
                </button>

                <button
                  type="button"
                  onClick={(e) => requestDeleteKey(keyItem, e)}
                  aria-label={`Delete key for ${keyItem.fileName}`}
                  className={`p-1.5 rounded-lg transition-colors cursor-pointer shrink-0 focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none ${
                    theme === "dark"
                      ? "text-slate-500 hover:text-rose-400 hover:bg-rose-950/30"
                      : "text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                  }`}
                  title="Delete key"
                >
                  <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                </button>
              </div>

              <div
                className={`flex items-center justify-between border-t pt-2 text-[10px] font-mono ${
                  theme === "dark"
                    ? "border-slate-800/80 text-slate-500"
                    : "border-slate-100 text-slate-400"
                }`}
              >
                <span
                  className={`px-2 py-0.5 rounded-md font-semibold border ${
                    keyItem.authType === "pqc"
                      ? theme === "dark"
                        ? "bg-purple-950/60 text-purple-300 border-purple-800/40"
                        : "bg-purple-50 text-purple-700 border-purple-200"
                      : theme === "dark"
                        ? "bg-cyan-950/60 text-cyan-300 border-cyan-800/40"
                        : "bg-cyan-50 text-cyan-700 border-cyan-200"
                  }`}
                >
                  {keyItem.authType === "pqc" ? "⚛️ ML-KEM-768 PQC" : "🔑 SSS Key Share"}
                </span>
                <span>Enrolled: {new Date(keyItem.enrolledAt).toLocaleDateString()}</span>
              </div>
            </div>
          ))
        )}
      </div>

      {/* Key Detail Sheet / Modal */}
      <AccessibleDialog
        open={Boolean(selectedKey)}
        onOpenChange={(open) => {
          if (!open) setSelectedKey(null);
        }}
        title="Key Enclave Details"
        description="Offline Hardware Enclave"
        headerIcon={
          <div className="p-2 rounded-xl bg-cyan-500/10 border border-cyan-500/30 text-cyan-400 shrink-0">
            <Shield className="w-4 h-4" />
          </div>
        }
        contentClassName={`max-w-sm space-y-4 p-5 ${
          theme === "dark"
            ? "bg-slate-950 border-slate-800 text-white"
            : "bg-white border-slate-200 text-slate-900"
        }`}
        headerClassName={`items-start ${theme === "dark" ? "border-slate-800" : "border-slate-200"}`}
        descriptionClassName="text-[10px] text-slate-500"
        closeButtonClassName={
          theme === "dark"
            ? "text-slate-400 hover:text-white"
            : "text-slate-500 hover:text-slate-900"
        }
      >
        {selectedKey && (
          <>
            <div className="space-y-2.5 text-xs">
              <div>
                <div className="text-[10px] font-mono text-slate-500 uppercase">
                  Target Container
                </div>
                <div className="font-mono font-bold text-sm text-cyan-400">
                  {selectedKey.fileName}
                </div>
              </div>

              <div>
                <div className="text-[10px] font-mono text-slate-500 uppercase">Custodian Role</div>
                <div
                  className={`font-semibold ${
                    theme === "dark" ? "text-slate-200" : "text-slate-800"
                  }`}
                >
                  Slot #{selectedKey.custodianId} — {selectedKey.custodianLabel}
                </div>
              </div>

              <div>
                <div className="text-[10px] font-mono text-slate-500 uppercase">
                  Cryptographic Standard
                </div>
                <div
                  className={`font-mono text-xs ${
                    theme === "dark" ? "text-purple-400" : "text-purple-700"
                  }`}
                >
                  {selectedKey.authType === "pqc"
                    ? "NIST FIPS 203 ML-KEM-768 (Kyber)"
                    : "Shamir Secret Sharing GF(256)"}
                </div>
              </div>

              <div>
                <div className="text-[10px] font-mono text-slate-500 uppercase">
                  Enrolled Timestamp
                </div>
                <div
                  className={`font-mono text-xs ${
                    theme === "dark" ? "text-slate-400" : "text-slate-600"
                  }`}
                >
                  {new Date(selectedKey.enrolledAt).toLocaleString()}
                </div>
              </div>
            </div>

            <div
              className={`space-y-2 pt-2 border-t ${
                theme === "dark" ? "border-slate-800" : "border-slate-200"
              }`}
            >
              <button
                type="button"
                onClick={() => {
                  setSelectedKey(null);
                  onOpenDecryptScanner();
                }}
                className="w-full flex items-center justify-center gap-2 py-3 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-black font-bold text-xs shadow-lg transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-emerald-400 focus-visible:outline-none"
              >
                <Unlock className="w-4 h-4" aria-hidden="true" />
                <span>Ready to Authorize Decryption</span>
              </button>

              <button
                type="button"
                onClick={() => requestDeleteKey(selectedKey)}
                className={`w-full py-2 text-center text-xs font-semibold cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none rounded-lg ${
                  theme === "dark"
                    ? "text-rose-400 hover:text-rose-300"
                    : "text-rose-600 hover:text-rose-700"
                }`}
              >
                Delete Key from Enclave
              </button>
            </div>
          </>
        )}
      </AccessibleDialog>

      {/* Delete Key Confirmation Modal */}
      <AccessibleDialog
        open={Boolean(keyPendingDelete)}
        onOpenChange={(open) => {
          if (!open && !isDeletingKey) {
            setKeyPendingDelete(null);
            setDeleteError(null);
          }
        }}
        title="Delete Custodian Key?"
        description="Remove key share from offline enclave"
        closeLabel="Cancel key deletion"
        showCloseButton={!isDeletingKey}
        closeOnOverlayClick={!isDeletingKey}
        headerIcon={
          <div
            className={`p-2 rounded-xl border shrink-0 ${
              theme === "dark"
                ? "bg-rose-500/15 border-rose-500/30 text-rose-400"
                : "bg-rose-50 border-rose-300 text-rose-600"
            }`}
          >
            <AlertTriangle className="w-4 h-4" aria-hidden="true" />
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
            ? "text-slate-400 hover:text-white"
            : "text-slate-500 hover:text-slate-900"
        }
      >
        {keyPendingDelete && (
          <div className="space-y-3 text-xs">
            <div
              className={`p-3 rounded-xl border space-y-1.5 ${
                theme === "dark"
                  ? "bg-rose-950/25 border-rose-500/30 text-rose-100"
                  : "bg-rose-50 border-rose-200 text-rose-900"
              }`}
            >
              <div className="font-mono font-bold text-xs break-all">
                {keyPendingDelete.fileName}
              </div>
              <div
                className={`text-[11px] font-medium ${
                  theme === "dark" ? "text-rose-200/90" : "text-rose-800"
                }`}
              >
                Slot #{keyPendingDelete.custodianId} — {keyPendingDelete.custodianLabel}
              </div>
            </div>

            <p
              className={`text-[11px] leading-relaxed ${
                theme === "dark" ? "text-slate-300" : "text-slate-600"
              }`}
            >
              This permanently removes this custodian share from your offline authenticator. You
              will need to re-enroll from DualCrypt Desktop if you need it again.
            </p>

            {deleteError && (
              <p
                role="alert"
                className={`text-[11px] font-mono ${
                  theme === "dark" ? "text-rose-400" : "text-rose-700"
                }`}
              >
                {deleteError}
              </p>
            )}

            <div className="flex items-center gap-2 pt-1">
              <button
                type="button"
                disabled={isDeletingKey}
                onClick={() => {
                  setKeyPendingDelete(null);
                  setDeleteError(null);
                }}
                className={`flex-1 py-2.5 px-3 rounded-xl text-xs font-semibold border transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                  theme === "dark"
                    ? "bg-slate-900 hover:bg-slate-800 border-slate-700 text-slate-300"
                    : "bg-slate-100 hover:bg-slate-200 border-slate-300 text-slate-700"
                }`}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={isDeletingKey}
                onClick={confirmDeleteKey}
                className="flex-1 inline-flex items-center justify-center gap-1.5 py-2.5 px-3 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
              >
                <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                <span>{isDeletingKey ? "Deleting..." : "Delete Key"}</span>
              </button>
            </div>
          </div>
        )}
      </AccessibleDialog>
    </div>
  );
};
