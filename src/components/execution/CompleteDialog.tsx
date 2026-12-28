import { save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  ArrowRight,
  Atom,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileKey,
  FolderArchive,
  KeyRound,
  Mail,
  Send,
  ShieldCheck,
  Smartphone,
} from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { useRuntimeCapabilities } from "../../lib/capabilities";
import {
  isTauriEnvironment,
  loadSmtpConfig,
  type SmtpConfig,
  saveAllKeyFilesZip,
  saveKeyFile,
  sendCustodianKeyEmail,
} from "../../lib/tauri";
import { cn, formatBytes } from "../../lib/utils";
import type { ExportedShare } from "../../types/container";
import { AccessibleDialog } from "../dialogs/AccessibleDialog";

interface CompleteDialogProps {
  title: string;
  message: string;
  bytesProcessed: number;
  exportedShares?: ExportedShare[];
  containerFilename?: string;
  containerBytes?: Uint8Array;
  isDecryption?: boolean;
  decryptedBytes?: Uint8Array;
  decryptedFilename?: string;
  savedStatus?: Record<number, string>;
  onShareExported?: (custodianId: number, statusLabel: string) => void;
  zipSavedPath?: string | null;
  onZipSaved?: (path: string, shareIds: number[]) => void;
  onOpenSettings?: () => void;
  onDone: () => void;
  onEnrollPhone?: (share: ExportedShare) => void;
}

export const CompleteDialog: React.FC<CompleteDialogProps> = ({
  title,
  message,
  bytesProcessed,
  exportedShares = [],
  containerFilename,
  containerBytes,
  isDecryption = false,
  decryptedBytes,
  decryptedFilename,
  savedStatus: controlledSavedStatus,
  onShareExported,
  zipSavedPath: controlledZipSavedPath,
  onZipSaved,
  onOpenSettings,
  onDone,
  onEnrollPhone,
}) => {
  const capabilities = useRuntimeCapabilities();
  const [internalSavedStatus, setInternalSavedStatus] = useState<Record<number, string>>({});
  const [internalZipSavedPath, setInternalZipSavedPath] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [containerDownloaded, setContainerDownloaded] = useState(false);
  const [confirmBackup, setConfirmBackup] = useState(false);

  const savedStatus = controlledSavedStatus ?? internalSavedStatus;
  const zipSavedPath =
    controlledZipSavedPath !== undefined ? controlledZipSavedPath : internalZipSavedPath;

  const unexportedCount = isDecryption
    ? 0
    : exportedShares.filter((s) => !savedStatus[s.custodian_id]).length;

  const markShareExported = (custodianId: number, statusLabel: string) => {
    if (onShareExported) {
      onShareExported(custodianId, statusLabel);
    } else {
      setInternalSavedStatus((prev) => ({
        ...prev,
        [custodianId]: statusLabel,
      }));
    }
  };

  const markZipSaved = (fname: string) => {
    const shareIds = exportedShares.map((s) => s.custodian_id);
    if (onZipSaved) {
      onZipSaved(fname, shareIds);
    } else {
      setInternalZipSavedPath(fname);
      setInternalSavedStatus((prev) => {
        const next = { ...prev };
        for (const id of shareIds) {
          if (!next[id]) {
            next[id] = `Included in ${fname}`;
          }
        }
        return next;
      });
    }
  };

  const handleEnrollPhone = (share: ExportedShare) => {
    markShareExported(share.custodian_id, "Enrolled via QR");
    onEnrollPhone?.(share);
  };

  // PIN protection per share
  const [sharePins, setSharePins] = useState<Record<number, string>>({});

  // Email modal state
  const [emailModalShare, setEmailModalShare] = useState<ExportedShare | null>(null);
  const [recipientEmail, setRecipientEmail] = useState("");
  const [customNote, setCustomNote] = useState("");
  const [smtpConfig, setSmtpConfig] = useState<SmtpConfig | null>(null);
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [emailSuccessMsg, setEmailSuccessMsg] = useState<string | null>(null);

  const handleDownloadContainer = () => {
    if (!containerBytes) return;
    const blob = new Blob([containerBytes as unknown as BlobPart], {
      type: "application/octet-stream",
    });
    const fname = containerFilename || "encrypted_file.denc";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setContainerDownloaded(true);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const handleDownloadDecrypted = () => {
    if (!decryptedBytes) return;
    const blob = new Blob([decryptedBytes as unknown as BlobPart], {
      type: "application/octet-stream",
    });
    const fname = decryptedFilename || "restored_file.bin";
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = fname;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setContainerDownloaded(true);
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  useEffect(() => {
    if (!capabilities.supportsSmtp) return;
    let active = true;
    loadSmtpConfig()
      .then((cfg) => {
        if (active) setSmtpConfig(cfg);
      })
      .catch(() => {
        if (active) setSmtpConfig(null);
      });
    return () => {
      active = false;
    };
  }, [capabilities.supportsSmtp]);

  const handleCopyText = (text: string, keyId: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(keyId);
    setTimeout(() => setCopiedKey(null), 2000);
  };

  const handleSaveShare = async (share: ExportedShare) => {
    setSaveError(null);
    try {
      const pin = sharePins[share.custodian_id]?.trim() || undefined;
      const sanitizedLabel = share.label.replace(/\s+/g, "_");
      const isPqc = share.auth_type === "pqc" || !!share.pqc_private_key_base64;

      if (isTauriEnvironment()) {
        const defaultFilename = isPqc
          ? `custodian_${share.custodian_id}_${sanitizedLabel}.pqc`
          : `custodian_${share.custodian_id}_${sanitizedLabel}.dkey`;

        const filterName = isPqc ? "Post-Quantum Key File" : "DualCrypt Key Share";
        const extensions = isPqc ? ["pqc", "json"] : ["dkey", "json"];

        const path = await save({
          defaultPath: defaultFilename,
          filters: [{ name: filterName, extensions }],
        });

        if (path) {
          if (isPqc) {
            await saveKeyFile(
              path,
              undefined,
              pin,
              share.pqc_public_key_base64,
              share.pqc_private_key_base64,
              share.custodian_id,
              share.label,
            );
          } else {
            await saveKeyFile(path, share.share, pin);
          }

          const fname = path.split(/[\\/]/).pop() || path;
          markShareExported(share.custodian_id, `${fname}${pin ? " (PIN Protected)" : ""}`);
        }
      } else {
        const defaultFilename = isPqc
          ? `custodian_${share.custodian_id}_${sanitizedLabel}.pqc`
          : `custodian_${share.custodian_id}_${sanitizedLabel}.dkey`;

        const { createWebKeyFileContent } = await import("../../lib/webCrypto");
        const serializedJson = await createWebKeyFileContent(
          isPqc
            ? {
                pqcPublicKeyBase64: share.pqc_public_key_base64,
                pqcPrivateKeyBase64: share.pqc_private_key_base64,
                custodianId: share.custodian_id,
                label: share.label,
                algorithm: "NIST-FIPS-203-ML-KEM-768",
                pin,
              }
            : {
                share: share.share,
                custodianId: share.custodian_id,
                label: share.label,
                pin,
              },
        );

        const blob = new Blob([serializedJson], { type: "application/json;charset=utf-8" });
        const url = URL.createObjectURL(blob);
        const downloadAnchor = document.createElement("a");
        downloadAnchor.setAttribute("href", url);
        downloadAnchor.setAttribute("download", defaultFilename);
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        downloadAnchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        markShareExported(share.custodian_id, `${defaultFilename}${pin ? " (PIN Protected)" : ""}`);
      }
    } catch (err) {
      console.error("Save error:", err);
      setSaveError(`Failed to save key file: ${String(err)}`);
    }
  };

  const handleSavePublicKey = async (share: ExportedShare) => {
    if (!share.pqc_public_key_base64) return;
    setSaveError(null);
    try {
      const sanitizedLabel = share.label.replace(/\s+/g, "_");
      const defaultFilename = `custodian_${share.custodian_id}_${sanitizedLabel}.pqc.pub`;

      if (isTauriEnvironment()) {
        const path = await save({
          defaultPath: defaultFilename,
          filters: [{ name: "Post-Quantum Public Key", extensions: ["pqc.pub", "pub", "json"] }],
        });
        if (path) {
          await saveKeyFile(
            path,
            undefined,
            undefined,
            share.pqc_public_key_base64,
            undefined,
            share.custodian_id,
            share.label,
          );
        }
      } else {
        const payloadObj = {
          algorithm: "NIST-FIPS-203-ML-KEM-768",
          type: "public_key",
          custodian_id: share.custodian_id,
          label: share.label,
          public_key_base64: share.pqc_public_key_base64,
        };
        const dataStr = `data:text/json;charset=utf-8,${encodeURIComponent(
          JSON.stringify(payloadObj, null, 2),
        )}`;
        const downloadAnchor = document.createElement("a");
        downloadAnchor.setAttribute("href", dataStr);
        downloadAnchor.setAttribute("download", defaultFilename);
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        downloadAnchor.remove();
      }
    } catch (err) {
      console.error("Save public key error:", err);
      setSaveError(`Failed to save public key: ${String(err)}`);
    }
  };

  const handleBulkSaveZip = async () => {
    if (exportedShares.length === 0) return;
    setSaveError(null);

    try {
      if (isTauriEnvironment()) {
        const path = await save({
          defaultPath: "all_custodian_keys.zip",
          filters: [{ name: "ZIP Archive", extensions: ["zip"] }],
        });
        if (path) {
          await saveAllKeyFilesZip(path, exportedShares, sharePins);
          const fname = path.split(/[\\/]/).pop() || path;
          markZipSaved(fname);
        }
      } else {
        const { createWebKeyFilesZip } = await import("../../lib/webCrypto");
        const zipBytes = await createWebKeyFilesZip(exportedShares, sharePins);
        const blob = new Blob([zipBytes as unknown as BlobPart], { type: "application/zip" });
        const url = URL.createObjectURL(blob);
        const downloadAnchor = document.createElement("a");
        downloadAnchor.setAttribute("href", url);
        downloadAnchor.setAttribute("download", "all_custodian_keys.zip");
        document.body.appendChild(downloadAnchor);
        downloadAnchor.click();
        downloadAnchor.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        markZipSaved("all_custodian_keys.zip");
      }
    } catch (err) {
      console.error("Bulk save error:", err);
      setSaveError(`Failed to save zip archive: ${String(err)}`);
    }
  };

  const handleOpenEmailModal = (share: ExportedShare) => {
    setEmailModalShare(share);
    setRecipientEmail("");
    setCustomNote("");
    setEmailSuccessMsg(null);
    loadSmtpConfig()
      .then((cfg) => setSmtpConfig(cfg))
      .catch(() => setSmtpConfig(null));
  };

  const handleSendEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailModalShare || !recipientEmail) return;

    if (!smtpConfig) {
      setSaveError("SMTP server is not configured. Please configure SMTP in the Settings tab.");
      return;
    }

    setIsSendingEmail(true);
    setSaveError(null);

    try {
      const pin = sharePins[emailModalShare.custodian_id]?.trim() || undefined;
      const isPqc = emailModalShare.auth_type === "pqc" || !!emailModalShare.pqc_private_key_base64;
      const ext = isPqc ? "pqc" : "dkey";
      const shareFilename = `custodian_${emailModalShare.custodian_id}_${emailModalShare.label.replace(/\s+/g, "_")}.${ext}`;

      const shareContent = isPqc
        ? JSON.stringify(
            {
              algorithm: "NIST-FIPS-203-ML-KEM-768",
              custodian_id: emailModalShare.custodian_id,
              label: emailModalShare.label,
              public_key_base64: emailModalShare.pqc_public_key_base64,
              private_key_base64: emailModalShare.pqc_private_key_base64,
            },
            null,
            2,
          )
        : JSON.stringify(emailModalShare.share, null, 2);

      const res = await sendCustodianKeyEmail({
        config: smtpConfig,
        recipient_email: recipientEmail,
        custodian_label: emailModalShare.label,
        share_filename: shareFilename,
        share_content: shareContent,
        is_pin_protected: !!pin,
        pin_code: pin,
        custom_note: customNote,
      });

      setEmailSuccessMsg(res);
      markShareExported(emailModalShare.custodian_id, `Emailed to ${recipientEmail}`);
    } catch (err) {
      setSaveError(`Failed to send email: ${String(err)}`);
    } finally {
      setIsSendingEmail(false);
    }
  };

  return (
    <div className="rounded-2xl border border-emerald-500/40 bg-slate-950/95 p-6 shadow-2xl backdrop-blur-xl space-y-5">
      {/* Header */}
      <div className="flex items-center gap-3 border-b border-slate-800 pb-4">
        <div className="flex h-11 w-11 items-center justify-center rounded-xl border border-emerald-500/40 bg-emerald-500/10 text-emerald-400">
          <CheckCircle2 className="h-6 w-6" />
        </div>
        <div>
          <h3 className="text-base font-bold text-slate-100">{title}</h3>
          <p className="text-xs text-slate-400">{message}</p>
        </div>
      </div>

      {/* Unsaved Custodian Shares Guard Banner */}
      {!isDecryption && exportedShares.length > 0 && unexportedCount > 0 && (
        <div
          role="alert"
          data-testid="unsaved-shares-banner"
          className="w-full rounded-xl bg-amber-950/30 border border-amber-600/40 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
        >
          <div className="flex items-center gap-3">
            <AlertTriangle className="h-5 w-5 text-amber-400 shrink-0" />
            <p className="text-xs sm:text-sm text-amber-200/95">
              {unexportedCount} of {exportedShares.length} custodian{" "}
              {exportedShares.length === 1 ? "share" : "shares"}{" "}
              {unexportedCount === 1 ? "is" : "are"} not exported yet. You can open Settings to
              configure SMTP and return here without losing keys.
            </p>
          </div>
          {onOpenSettings && (
            <button
              type="button"
              onClick={onOpenSettings}
              className="shrink-0 px-3 py-1.5 rounded-lg border border-amber-500/50 text-amber-300 hover:bg-amber-500/15 hover:text-amber-200 text-xs font-semibold transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-amber-500 focus-visible:outline-none"
            >
              Open Settings
            </button>
          )}
        </div>
      )}

      {saveError && (
        <div className="rounded-xl border border-rose-500/30 bg-rose-950/40 p-3 text-xs text-rose-300 font-mono">
          {saveError}
        </div>
      )}

      {/* Primary Encrypted Container / Decrypted File Action Card */}
      {!isDecryption && (
        <div className="rounded-xl border border-cyan-500/50 bg-gradient-to-r from-cyan-950/60 to-slate-900/80 p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-[0_0_25px_rgba(6,182,212,0.15)]">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-cyan-500/20 text-cyan-400 border border-cyan-500/40 shrink-0">
              <Download className="h-6 w-6" />
            </div>
            <div>
              <div className="text-xs font-bold text-slate-100 font-mono flex items-center gap-2">
                <span>{containerFilename || "encrypted_payload.denc"}</span>
                <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-cyan-950 border border-cyan-500/40 text-cyan-300">
                  .DENC CONTAINER
                </span>
              </div>
              <p className="text-[11px] text-cyan-200/80 mt-0.5">
                {isTauriEnvironment()
                  ? "Encrypted container file written to disk."
                  : containerDownloaded
                    ? "✓ Encrypted container downloaded to your browser."
                    : "Encrypted container generated and ready for download."}
              </p>
            </div>
          </div>
          {(!isTauriEnvironment() || containerBytes) && (
            <button
              type="button"
              onClick={handleDownloadContainer}
              className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-600 to-teal-600 hover:from-cyan-500 hover:to-teal-500 text-white font-bold text-xs px-4 py-2.5 shadow-lg shadow-cyan-900/40 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none shrink-0"
            >
              <Download className="h-4 w-4" />
              <span>Download Encrypted .denc File</span>
            </button>
          )}
        </div>
      )}

      {isDecryption &&
        (() => {
          const isFolderArchive =
            decryptedFilename?.toLowerCase().endsWith(".tar") ||
            message.toLowerCase().includes("folder") ||
            message.toLowerCase().includes("directory");
          return (
            <div className="rounded-xl border border-emerald-500/50 bg-gradient-to-r from-emerald-950/60 to-slate-900/80 p-4 flex flex-col sm:flex-row items-center justify-between gap-3 shadow-[0_0_25px_rgba(16,185,129,0.15)]">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/40 shrink-0">
                  {isFolderArchive ? (
                    <FolderArchive className="h-6 w-6" />
                  ) : (
                    <Download className="h-6 w-6" />
                  )}
                </div>
                <div>
                  <div className="text-xs font-bold text-slate-100 font-mono flex items-center gap-2">
                    <span>{decryptedFilename || "restored_file"}</span>
                    <span className="text-[10px] font-mono px-2 py-0.5 rounded-full bg-emerald-950 border border-emerald-500/40 text-emerald-300">
                      {isFolderArchive ? "📁 RESTORED DIRECTORY" : "AUTHENTICATED PLAINTEXT"}
                    </span>
                  </div>
                  <p className="text-[11px] text-emerald-200/80 mt-0.5">
                    {isTauriEnvironment()
                      ? isFolderArchive
                        ? message.replace(
                            /^Directory hierarchy and nested files restored safely to /i,
                            "Extracted to: ",
                          )
                        : "Restored plaintext file written to disk."
                      : containerDownloaded
                        ? isFolderArchive
                          ? "✓ Restored folder archive downloaded to your browser."
                          : "✓ Restored plaintext downloaded to your browser."
                        : isFolderArchive
                          ? "Folder archive payload restored and ready for download."
                          : "Plaintext payload restored and ready for download."}
                  </p>
                </div>
              </div>
              {!isTauriEnvironment() && (
                <button
                  type="button"
                  onClick={handleDownloadDecrypted}
                  className="w-full sm:w-auto inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 text-white font-bold text-xs px-4 py-2.5 shadow-lg shadow-emerald-900/40 transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none shrink-0"
                >
                  <Download className="h-4 w-4" />
                  <span>
                    {isFolderArchive
                      ? "Download Restored Directory Archive (.tar)"
                      : "Download Restored File"}
                  </span>
                </button>
              )}
            </div>
          );
        })()}

      {/* Verified Payload Size Card */}
      <div className="bg-slate-900/60 rounded-xl p-4 border border-slate-800 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5 text-emerald-400" />
          <span className="text-xs text-slate-300 font-medium">Verified Payload Size:</span>
        </div>
        <span className="font-mono text-sm font-bold text-emerald-400">
          {formatBytes(bytesProcessed)}
        </span>
      </div>

      {/* Exported Shares Section */}
      {exportedShares.length > 0 && (
        <div className="space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-semibold text-slate-200 uppercase tracking-wider">
                Exported Custodian Key Shares & Tokens ({exportedShares.length} Slots)
              </h4>
              <p className="text-[11px] text-slate-400">
                Download key files, copy public/private keys, or email directly. Optional PIN
                protection encrypts key material.
              </p>
            </div>

            {/* Bulk Save Zip Button */}
            <button
              type="button"
              onClick={handleBulkSaveZip}
              className={cn(
                "inline-flex items-center gap-2 rounded-xl border px-4 py-2 text-xs font-bold transition-all shadow-lg cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
                zipSavedPath
                  ? "border-emerald-500/40 bg-emerald-500/20 text-emerald-300 shadow-[0_0_15px_rgba(16,185,129,0.2)]"
                  : "border-cyan-500/50 bg-gradient-to-r from-cyan-600 to-teal-600 hover:from-cyan-500 hover:to-teal-500 text-white shadow-[0_0_15px_rgba(6,182,212,0.2)]",
              )}
            >
              {zipSavedPath ? (
                <>
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  <span>ZIP Saved: {zipSavedPath}</span>
                </>
              ) : (
                <>
                  <FolderArchive className="h-4 w-4" />
                  <span>Save All in ZIP (.zip)</span>
                </>
              )}
            </button>
          </div>

          <div className="space-y-2 pt-1">
            {exportedShares.map((s) => {
              const isSaved = !!savedStatus[s.custodian_id];
              const savedName = savedStatus[s.custodian_id];
              const currentPin = sharePins[s.custodian_id] || "";
              const isPqc = s.auth_type === "pqc" || !!s.pqc_private_key_base64;

              return (
                <div
                  key={s.custodian_id}
                  className="flex flex-col lg:flex-row lg:items-center justify-between bg-slate-900/90 border border-slate-800 p-3.5 rounded-xl hover:border-slate-700 transition-colors gap-3"
                >
                  <div className="flex items-center gap-3">
                    <span
                      className={cn(
                        "font-mono text-xs px-2.5 py-1 rounded-lg border font-bold",
                        isPqc
                          ? "bg-purple-950/60 text-purple-400 border-purple-800/60"
                          : "bg-slate-800 text-cyan-400 border-slate-700",
                      )}
                    >
                      P{s.custodian_id}
                    </span>
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-slate-100 font-medium">{s.label}</span>
                        {isPqc ? (
                          <span className="inline-flex items-center gap-1 rounded-full bg-purple-950/80 border border-purple-500/30 px-2 py-0.5 text-[9px] font-mono text-purple-300">
                            <Atom className="h-2.5 w-2.5 text-purple-400" />
                            ML-KEM-768
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 rounded-full bg-cyan-950/80 border border-cyan-500/30 px-2 py-0.5 text-[9px] font-mono text-cyan-300">
                            <FileKey className="h-2.5 w-2.5 text-cyan-400" />
                            SSS Share
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-slate-500 font-mono">
                        {isSaved
                          ? `✓ ${savedName}`
                          : isPqc
                            ? "Quantum-safe keypair generated & share encapsulated"
                            : "Secret share ready for export"}
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    {/* Optional PIN Input */}
                    <div className="flex items-center gap-1 bg-slate-950 border border-slate-700 px-2 py-1 rounded-lg">
                      <KeyRound className="h-3 w-3 text-amber-400" />
                      <input
                        type="text"
                        value={currentPin}
                        onChange={(e) =>
                          setSharePins({ ...sharePins, [s.custodian_id]: e.target.value })
                        }
                        placeholder="PIN (Optional)"
                        className="w-24 bg-transparent text-[11px] text-slate-200 focus:outline-none font-mono"
                      />
                    </div>

                    {/* Copy Public Key for PQC */}
                    {isPqc && s.pqc_public_key_base64 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(s.pqc_public_key_base64 || "", `pub-${s.custodian_id}`)
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-800 hover:bg-purple-700 text-slate-300 hover:text-white px-2 py-1.5 text-xs font-semibold border border-slate-700 hover:border-purple-500 transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-purple-500 focus-visible:outline-none"
                        title="Copy NIST FIPS 203 ML-KEM-768 Public Key Base64"
                      >
                        {copiedKey === `pub-${s.custodian_id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-purple-400" />
                        )}
                        <span>
                          {copiedKey === `pub-${s.custodian_id}` ? "Copied" : "Copy Public Key"}
                        </span>
                      </button>
                    )}

                    {/* Copy Private Key for PQC */}
                    {isPqc && s.pqc_private_key_base64 && (
                      <button
                        type="button"
                        onClick={() =>
                          handleCopyText(s.pqc_private_key_base64 || "", `priv-${s.custodian_id}`)
                        }
                        className="inline-flex items-center gap-1 rounded-lg bg-slate-800 hover:bg-purple-700 text-slate-300 hover:text-white px-2 py-1.5 text-xs font-semibold border border-slate-700 hover:border-purple-500 transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-purple-500 focus-visible:outline-none"
                        title="Copy NIST FIPS 203 ML-KEM-768 Private Key Base64"
                      >
                        {copiedKey === `priv-${s.custodian_id}` ? (
                          <Check className="h-3.5 w-3.5 text-emerald-400" />
                        ) : (
                          <Copy className="h-3.5 w-3.5 text-purple-300" />
                        )}
                        <span>
                          {copiedKey === `priv-${s.custodian_id}` ? "Copied" : "Copy Private Key"}
                        </span>
                      </button>
                    )}

                    {/* Save .pqc.pub Public Key Button */}
                    {isPqc && s.pqc_public_key_base64 && (
                      <button
                        type="button"
                        onClick={() => handleSavePublicKey(s)}
                        className="inline-flex items-center gap-1.5 rounded-lg bg-slate-800 hover:bg-purple-900/80 text-purple-300 hover:text-white px-2.5 py-1.5 text-xs font-semibold border border-purple-900/60 hover:border-purple-500 transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-purple-500 focus-visible:outline-none"
                        title="Download shareable .pqc.pub public key"
                      >
                        <Download className="h-3.5 w-3.5 text-purple-400" />
                        <span>Public Key (.pqc.pub)</span>
                      </button>
                    )}

                    {/* Email Share Button */}
                    <button
                      type="button"
                      disabled={!capabilities.supportsSmtp}
                      onClick={() => capabilities.supportsSmtp && handleOpenEmailModal(s)}
                      className={cn(
                        "relative inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-xs font-semibold border transition-all focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none",
                        capabilities.supportsSmtp
                          ? "bg-slate-800 hover:bg-teal-600 text-slate-300 hover:text-white border-slate-700 hover:border-teal-500 cursor-pointer"
                          : "bg-slate-900/60 text-slate-500 border-slate-800 cursor-not-allowed opacity-60",
                      )}
                      title={
                        !capabilities.supportsSmtp
                          ? "Desktop App Required: Direct SMTP email dispatch is unavailable in browser mode"
                          : !smtpConfig
                            ? "SMTP server is not configured in Settings"
                            : "Send directly to custodian via email"
                      }
                    >
                      <Mail className="h-3.5 w-3.5" />
                      <span>{capabilities.supportsSmtp ? "Email" : "Email (Desktop)"}</span>
                      {capabilities.supportsSmtp && !smtpConfig && (
                        <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                          <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                          <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-500 border border-slate-900" />
                        </span>
                      )}
                    </button>

                    {/* Save Key File / Private Key Button */}
                    <button
                      type="button"
                      onClick={() => handleSaveShare(s)}
                      className={cn(
                        "inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none",
                        isSaved
                          ? "border border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                          : isPqc
                            ? "bg-purple-900/80 hover:bg-purple-600 text-purple-200 hover:text-white border border-purple-700 hover:border-purple-400"
                            : "bg-slate-800 hover:bg-cyan-600 text-slate-200 hover:text-white border border-slate-700 hover:border-cyan-500",
                      )}
                    >
                      <Download className="h-3.5 w-3.5" />
                      <span>
                        {isSaved ? "Saved" : isPqc ? "Private Key (.pqc)" : "Key Share (.dkey)"}
                      </span>
                    </button>

                    {/* Scan to Phone (Android Authenticator) Button */}
                    {onEnrollPhone && (
                      <button
                        type="button"
                        onClick={() => handleEnrollPhone(s)}
                        className="inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold bg-cyan-950/40 hover:bg-cyan-900/60 text-cyan-300 hover:text-cyan-200 border border-cyan-500/30 hover:border-cyan-400 transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                        title="Display QR code for the Android Authenticator App to scan and store"
                      >
                        <Smartphone className="h-3.5 w-3.5 text-cyan-400" />
                        <span>📲 Scan to Phone (QR)</span>
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Direct Email Modal */}
      <AccessibleDialog
        open={Boolean(emailModalShare)}
        onOpenChange={(open) => {
          if (!open) setEmailModalShare(null);
        }}
        title={emailModalShare ? `Email Key Token: ${emailModalShare.label}` : "Email Key Token"}
        srDescription="Send the custodian key token directly via email."
        headerIcon={<Mail className="h-5 w-5 text-teal-400 shrink-0" />}
        overlayClassName="bg-black/70 backdrop-blur-sm"
        contentClassName="max-w-md border-slate-700 bg-slate-900 space-y-4"
        titleClassName="text-sm font-bold text-slate-100"
        closeButtonClassName="text-slate-400 hover:text-slate-200"
      >
        {emailModalShare &&
          (emailSuccessMsg ? (
            <div className="space-y-4 text-center py-4">
              <CheckCircle2 className="h-10 w-10 text-emerald-400 mx-auto" />
              <p className="text-xs text-emerald-300 font-mono">{emailSuccessMsg}</p>
              <button
                type="button"
                onClick={() => setEmailModalShare(null)}
                className="rounded-xl bg-slate-800 hover:bg-slate-700 px-4 py-2 text-xs font-bold text-slate-200 cursor-pointer"
              >
                Close
              </button>
            </div>
          ) : (
            <form onSubmit={handleSendEmail} className="space-y-3.5">
              {!smtpConfig && (
                <div className="p-3.5 rounded-xl border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200 flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold text-rose-300">
                      SMTP Email Server Not Configured
                    </div>
                    <p className="text-[11px] text-slate-300 mt-0.5">
                      The outbound SMTP email server has not been configured yet. Please configure
                      your email server credentials in the Settings tab before sending keys.
                    </p>
                  </div>
                </div>
              )}

              <div className="space-y-1">
                <label
                  htmlFor="custodian-email-input"
                  className="text-xs font-semibold text-slate-300"
                >
                  Custodian Email Address
                </label>
                <input
                  id="custodian-email-input"
                  type="email"
                  required
                  value={recipientEmail}
                  onChange={(e) => setRecipientEmail(e.target.value)}
                  placeholder="custodian@company.com"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none font-mono"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="admin-note-input" className="text-xs font-semibold text-slate-300">
                  Admin Instructions / Custom Note (Optional)
                </label>
                <textarea
                  id="admin-note-input"
                  rows={2}
                  value={customNote}
                  onChange={(e) => setCustomNote(e.target.value)}
                  placeholder="e.g. Please save this key file to your secure encrypted USB drive."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none"
                />
              </div>

              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-slate-400 space-y-1 font-mono">
                <div>
                  Attachment:{" "}
                  <span className="text-teal-400">
                    custodian_{emailModalShare.custodian_id}.
                    {emailModalShare.auth_type === "pqc" || emailModalShare.pqc_private_key_base64
                      ? "pqc"
                      : "dkey"}
                  </span>
                </div>
                <div>
                  PIN Security:{" "}
                  <span
                    className={
                      sharePins[emailModalShare.custodian_id]
                        ? "text-emerald-400"
                        : "text-amber-400"
                    }
                  >
                    {sharePins[emailModalShare.custodian_id]
                      ? `Active (PIN: ${sharePins[emailModalShare.custodian_id]})`
                      : "Unencrypted"}
                  </span>
                </div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEmailModalShare(null)}
                  className="flex-1 rounded-xl border border-slate-700 bg-slate-800 py-2.5 text-xs font-bold text-slate-300 hover:bg-slate-700 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isSendingEmail || !smtpConfig}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 py-2.5 text-xs font-bold text-white transition-all disabled:opacity-40 cursor-pointer"
                >
                  <Send className="h-3.5 w-3.5" />
                  <span>{isSendingEmail ? "Sending..." : "Send Email"}</span>
                </button>
              </div>
            ) : (
              <form onSubmit={handleSendEmail} className="space-y-3.5">
                {!smtpConfig && (
                  <div className="p-3.5 rounded-xl border border-rose-500/40 bg-rose-950/30 text-xs text-rose-200 flex items-start gap-2.5">
                    <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0 mt-0.5" />
                    <div className="space-y-2">
                      <div>
                        <div className="font-semibold text-rose-300">
                          SMTP Email Server Not Configured
                        </div>
                        <p className="text-[11px] text-slate-300 mt-0.5">
                          The outbound SMTP email server has not been configured yet. Configure your
                          email server credentials in Settings and return here without losing keys.
                        </p>
                      </div>
                      {onOpenSettings && (
                        <button
                          type="button"
                          onClick={() => {
                            setEmailModalShare(null);
                            onOpenSettings();
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-500/50 bg-amber-950/40 text-amber-300 hover:bg-amber-500/15 hover:text-amber-200 text-xs font-semibold transition-colors cursor-pointer"
                        >
                          Open Settings
                        </button>
                      )}
                    </div>
                  </div>
                )}

                <div className="space-y-1">
                  <label
                    htmlFor="custodian-email-input"
                    className="text-xs font-semibold text-slate-300"
                  >
                    Custodian Email Address
                  </label>
                  <input
                    id="custodian-email-input"
                    type="email"
                    required
                    value={recipientEmail}
                    onChange={(e) => setRecipientEmail(e.target.value)}
                    placeholder="custodian@company.com"
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none font-mono"
                  />
                </div>

                <div className="space-y-1">
                  <label
                    htmlFor="admin-note-input"
                    className="text-xs font-semibold text-slate-300"
                  >
                    Admin Instructions / Custom Note (Optional)
                  </label>
                  <textarea
                    id="admin-note-input"
                    rows={2}
                    value={customNote}
                    onChange={(e) => setCustomNote(e.target.value)}
                    placeholder="e.g. Please save this key file to your secure encrypted USB drive."
                    className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none"
                  />
                </div>

                <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-slate-400 space-y-1 font-mono">
                  <div>
                    Attachment:{" "}
                    <span className="text-teal-400">
                      custodian_{emailModalShare.custodian_id}.
                      {emailModalShare.auth_type === "pqc" || emailModalShare.pqc_private_key_base64
                        ? "pqc"
                        : "dkey"}
                    </span>
                  </div>
                  <div>
                    PIN Security:{" "}
                    <span
                      className={
                        sharePins[emailModalShare.custodian_id]
                          ? "text-emerald-400"
                          : "text-amber-400"
                      }
                    >
                      {sharePins[emailModalShare.custodian_id]
                        ? `Active (PIN: ${sharePins[emailModalShare.custodian_id]})`
                        : "Unencrypted"}
                    </span>
                  </div>
                </div>

                <div className="flex gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setEmailModalShare(null)}
                    className="flex-1 rounded-xl border border-slate-700 bg-slate-800 py-2.5 text-xs font-bold text-slate-300 hover:bg-slate-700 cursor-pointer"
                  >
                    Cancel
                  </button>
                  <button
                    type="submit"
                    disabled={isSendingEmail || !smtpConfig}
                    className="flex-1 inline-flex items-center justify-center gap-1.5 rounded-xl bg-teal-600 hover:bg-teal-500 py-2.5 text-xs font-bold text-white transition-all disabled:opacity-40 cursor-pointer"
                  >
                    <Send className="h-3.5 w-3.5" />
                    <span>{isSendingEmail ? "Sending..." : "Send Email"}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Start New Job Footer with Unsaved Key Backup Guard */}
      <div className="pt-4 border-t border-slate-800/80 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        {unexportedCount > 0 ? (
          <label
            htmlFor="confirm-shares-exported"
            className="inline-flex items-center gap-2.5 cursor-pointer select-none"
          >
            <input
              id="confirm-shares-exported"
              type="checkbox"
              checked={confirmBackup}
              onChange={(e) => setConfirmBackup(e.target.checked)}
              className="w-4 h-4 rounded bg-slate-900 border-slate-600 accent-emerald-500 cursor-pointer focus-visible:ring-2 focus-visible:ring-emerald-500/40"
            />
            <span className="text-xs sm:text-sm text-slate-300">
              I have exported or emailed all custodian shares
            </span>
          </label>
        ) : !isDecryption && exportedShares.length > 0 ? (
          <div className="inline-flex items-center gap-2 text-xs sm:text-sm text-emerald-300 font-medium">
            <CheckCircle2 className="h-4 w-4 text-emerald-400 shrink-0" />
            <span>
              All {exportedShares.length} custodian{" "}
              {exportedShares.length === 1 ? "share" : "shares"} exported
            </span>
          </div>
        ) : (
          <div />
        )}

        <button
          type="button"
          disabled={unexportedCount > 0 && !confirmBackup}
          onClick={onDone}
          className={cn(
            "inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-all focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none",
            unexportedCount > 0 && !confirmBackup
              ? "bg-slate-800/70 text-slate-500 border border-slate-700/60 cursor-not-allowed"
              : "bg-emerald-600 hover:bg-emerald-500 text-white border border-emerald-500/60 shadow-lg shadow-emerald-950/50 cursor-pointer",
          )}
        >
          <span>Start New Job</span>
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>
    </div>
  );
};
