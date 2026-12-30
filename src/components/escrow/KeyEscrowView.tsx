import { open, save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Atom,
  Check,
  CheckCircle2,
  Copy,
  Download,
  FileCheck,
  KeyRound,
  Lock,
  Mail,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  Upload,
} from "lucide-react";
import type React from "react";
import { useEffect, useState } from "react";
import { isCryptoRuntimeReady, useRuntimeCapabilities } from "../../lib/capabilities";
import {
  generateMlDsaKeypair,
  generatePqcKeypair,
  isTauriEnvironment,
  loadSmtpConfig,
  type PqcKeypair,
  parseKeyFile,
  type SmtpConfig,
  saveKeyFile,
  sendCustodianKeyEmail,
} from "../../lib/tauri";
import { cn } from "../../lib/utils";
import { AccessibleDialog } from "../dialogs/AccessibleDialog";
import { AlertBanner } from "../ui/AlertBanner";
import { useAnnounce } from "../ui/LiveAnnouncer";
import { StatusMessage } from "../ui/StatusMessage";

export const KeyEscrowView: React.FC = () => {
  const capabilities = useRuntimeCapabilities();
  const isCryptoReady = isCryptoRuntimeReady(capabilities);
  const announce = useAnnounce();

  // 1. Keypair Generator State
  const [keyAlgo, setKeyAlgo] = useState<"ml-kem" | "ml-dsa">("ml-kem");
  const [label, setLabel] = useState("Custodian 1 - Primary");
  const [enablePin, setEnablePin] = useState(false);
  const [pinCode, setPinCode] = useState("");
  const [isGenerating, setIsGenerating] = useState(false);
  const [generateError, setGenerateError] = useState<string | null>(null);
  const [generatedKeypair, setGeneratedKeypair] = useState<PqcKeypair | null>(null);
  const [activePinForGenerated, setActivePinForGenerated] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // 2. Key File Inspector State
  const [inspectedFileName, setInspectedFileName] = useState<string | null>(null);
  const [inspectedFilePath, setInspectedFilePath] = useState<string | null>(null);
  const [inspectedFileContent, setInspectedFileContent] = useState<string | null>(null);
  const [isInspecting, setIsInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [inspectorResult, setInspectorResult] = useState<{
    fileType: "dkey" | "pqc" | "pqc_pub" | "dsa" | "dsa_pub" | "unknown";
    custodianId?: number;
    label?: string;
    algorithm?: string;
    isPinProtected?: boolean;
    rawPayload?: unknown;
  } | null>(null);
  const [testPin, setTestPin] = useState("");
  const [testPinStatus, setTestPinStatus] = useState<"idle" | "success" | "fail">("idle");
  const [testPinMessage, setTestPinMessage] = useState<string | null>(null);

  // 3. Email Modal State
  const [emailModalOpen, setEmailModalOpen] = useState(false);
  const [recipientEmail, setRecipientEmail] = useState("");
  const [customNote, setCustomNote] = useState("");
  const [smtpConfig, setSmtpConfig] = useState<SmtpConfig | null>(null);
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [emailSuccessMsg, setEmailSuccessMsg] = useState<string | null>(null);
  const [emailError, setEmailError] = useState<string | null>(null);

  useEffect(() => {
    if (!capabilities.supportsSmtp) return;
    loadSmtpConfig().then((cfg) => {
      if (cfg) setSmtpConfig(cfg);
    });
  }, [capabilities.supportsSmtp]);

  const handleCopyText = (text: string, keyId: string) => {
    navigator.clipboard.writeText(text);
    setCopiedKey(keyId);
    announce("Public key copied to clipboard.");
    setTimeout(() => setCopiedKey(null), 2000);
  };

  // Generate Standalone Keypair (ML-KEM or ML-DSA)
  const handleGenerateKeypair = async () => {
    if (!isCryptoReady) return;
    setIsGenerating(true);
    setGenerateError(null);
    try {
      const kp = keyAlgo === "ml-dsa" ? await generateMlDsaKeypair() : await generatePqcKeypair();
      setGeneratedKeypair(kp);
      setActivePinForGenerated(enablePin && pinCode.trim() ? pinCode.trim() : null);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("Keypair generation failed:", err);
      setGenerateError(`Failed to generate keypair: ${message}`);
    } finally {
      setIsGenerating(false);
    }
  };

  // Save Public Key (.pqc.pub or .dsa.pub)
  const handleSavePublicKey = async () => {
    if (!generatedKeypair) return;
    const sanitized = label.trim().replace(/\s+/g, "_") || "custodian";
    const ext = keyAlgo === "ml-dsa" ? "dsa.pub" : "pqc.pub";
    const defaultFilename = `${sanitized}.${ext}`;

    if (isTauriEnvironment()) {
      const path = await save({
        defaultPath: defaultFilename,
        filters: [{ name: "Public Key Certificate", extensions: [ext, "pub", "json"] }],
      });
      if (path) {
        await saveKeyFile(
          path,
          undefined,
          undefined,
          generatedKeypair.public_key_base64,
          undefined,
          1,
          label,
        );
      }
    } else {
      const payload = {
        algorithm: keyAlgo === "ml-dsa" ? "NIST-FIPS-204-ML-DSA-65" : "NIST-FIPS-203-ML-KEM-768",
        type: "public_key",
        label,
        public_key_base64: generatedKeypair.public_key_base64,
      };
      const dataStr = `data:text/json;charset=utf-8,${encodeURIComponent(
        JSON.stringify(payload, null, 2),
      )}`;
      const anchor = document.createElement("a");
      anchor.setAttribute("href", dataStr);
      anchor.setAttribute("download", defaultFilename);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
    }
  };

  // Save Private Key (.pqc or .dsa)
  const handleSavePrivateKey = async () => {
    if (!generatedKeypair) return;
    const sanitized = label.trim().replace(/\s+/g, "_") || "custodian";
    const ext = keyAlgo === "ml-dsa" ? "dsa" : "pqc";
    const defaultFilename = `${sanitized}.${ext}`;

    if (isTauriEnvironment()) {
      const path = await save({
        defaultPath: defaultFilename,
        filters: [{ name: "Private Secret Key", extensions: [ext, "key", "json"] }],
      });
      if (path) {
        await saveKeyFile(
          path,
          undefined,
          activePinForGenerated || undefined,
          generatedKeypair.public_key_base64,
          generatedKeypair.private_key_base64,
          1,
          label,
        );
      }
    } else {
      const { createWebKeyFileContent } = await import("../../lib/webCrypto");
      const algorithm =
        keyAlgo === "ml-dsa" ? "NIST-FIPS-204-ML-DSA-65" : "NIST-FIPS-203-ML-KEM-768";
      const serializedJson = await createWebKeyFileContent({
        pqcPublicKeyBase64: generatedKeypair.public_key_base64,
        pqcPrivateKeyBase64: generatedKeypair.private_key_base64,
        custodianId: 1,
        label,
        algorithm,
        pin: activePinForGenerated || undefined,
      });
      const blob = new Blob([serializedJson], { type: "application/json;charset=utf-8" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.setAttribute("href", url);
      anchor.setAttribute("download", defaultFilename);
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10000);
    }
  };

  // Shared keyfile inspection helper for both Desktop and Browser
  const inspectKeyFilePayload = async (filePathOrName: string, fileContent?: string) => {
    setIsInspecting(true);
    setInspectError(null);
    try {
      try {
        const res = await parseKeyFile(filePathOrName, undefined, fileContent);
        if (res.is_pqc) {
          const isDsa = res.algorithm?.includes("ML-DSA") || filePathOrName.endsWith(".dsa");
          setInspectorResult({
            fileType: isDsa ? "dsa" : "pqc",
            custodianId: res.custodian_id,
            label: res.label,
            algorithm:
              res.algorithm || (isDsa ? "NIST FIPS 204 ML-DSA-65" : "NIST FIPS 203 ML-KEM-768"),
            isPinProtected: res.is_pin_protected,
            rawPayload: res,
          });
          return;
        }
        if (res.share || res.is_pin_protected) {
          setInspectorResult({
            fileType: "dkey",
            custodianId: res.custodian_id,
            algorithm: res.algorithm || "Shamir GF(256) + AES-256-GCM",
            isPinProtected: res.is_pin_protected,
            rawPayload: res,
          });
          return;
        }
      } catch (parseErr) {
        // Fall through to check if it's a shareable public key JSON (.pqc.pub / .dsa.pub)
        let rawText = fileContent;
        if (!rawText && isTauriEnvironment()) {
          const { readTextFile } = await import("@tauri-apps/plugin-fs");
          rawText = await readTextFile(filePathOrName);
        }
        if (rawText) {
          try {
            const parsed = JSON.parse(rawText);
            if (parsed.type === "public_key" || parsed.public_key_base64) {
              const isDsa =
                (typeof parsed.algorithm === "string" && parsed.algorithm.includes("ML-DSA")) ||
                filePathOrName.endsWith(".dsa.pub");
              setInspectorResult({
                fileType: isDsa ? "dsa_pub" : "pqc_pub",
                label: parsed.label || "Custodian Public Key",
                algorithm:
                  parsed.algorithm ||
                  (isDsa ? "NIST FIPS 204 ML-DSA-65" : "NIST FIPS 203 ML-KEM-768"),
                isPinProtected: false,
                rawPayload: parsed,
              });
              return;
            }
          } catch {
            // Not JSON public key; surface original parse error
          }
        }
        throw parseErr;
      }
    } catch (err) {
      console.error("Inspector error:", err);
      setInspectError(`Unable to inspect key file: ${String(err)}`);
    } finally {
      setIsInspecting(false);
    }
  };

  // Inspect Key File
  const handlePickInspectFile = async () => {
    setInspectorResult(null);
    setInspectError(null);
    setTestPin("");
    setTestPinStatus("idle");
    setTestPinMessage(null);

    if (isTauriEnvironment()) {
      const selected = await open({
        multiple: false,
        filters: [
          {
            name: "DualCrypt Key Token Files",
            extensions: ["dkey", "pqc", "dsa", "pub", "json", "key"],
          },
        ],
      });
      if (selected && typeof selected === "string") {
        const fname = selected.split(/[\\/]/).pop() || selected;
        setInspectedFileName(fname);
        setInspectedFilePath(selected);
        setInspectedFileContent(null);
        await inspectKeyFilePayload(selected);
      }
    } else {
      const input = document.createElement("input");
      input.type = "file";
      input.accept = ".dkey,.pqc,.dsa,.pub,.json,.key";
      input.onchange = async (e) => {
        const file = (e.target as HTMLInputElement).files?.[0];
        if (!file) return;
        setInspectedFileName(file.name);
        setInspectedFilePath(file.name);
        const text = await file.text();
        setInspectedFileContent(text);
        await inspectKeyFilePayload(file.name, text);
      };
      input.click();
    }
  };

  // Test PIN unlock inside inspector
  const handleTestPinUnlock = async () => {
    if (!inspectedFilePath || !testPin) return;
    setTestPinStatus("idle");
    setTestPinMessage(null);

    try {
      const res = await parseKeyFile(inspectedFilePath, testPin, inspectedFileContent || undefined);
      if (res.share || res.pqc_private_key_base64) {
        setTestPinStatus("success");
        setTestPinMessage("✓ PIN Verified! Key material successfully decrypted in memory.");
      } else {
        setTestPinStatus("fail");
        setTestPinMessage("✕ Invalid PIN. Authentication tag verification failed.");
      }
    } catch (err) {
      setTestPinStatus("fail");
      setTestPinMessage(`✕ Unlock failed: ${String(err)}`);
    }
  };

  // Send Public Key via Email
  const handleSendEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!generatedKeypair || !recipientEmail) return;

    if (!smtpConfig) {
      setEmailError(
        "SMTP server is not configured. Please open the Settings tab to configure SMTP.",
      );
      return;
    }

    setIsSendingEmail(true);
    setEmailError(null);

    try {
      const pubFilename = `${label.replace(/\s+/g, "_")}.pqc.pub`;
      const pubPayload = JSON.stringify(
        {
          algorithm: "NIST-FIPS-203-ML-KEM-768",
          type: "public_key",
          label,
          public_key_base64: generatedKeypair.public_key_base64,
        },
        null,
        2,
      );

      const res = await sendCustodianKeyEmail({
        config: smtpConfig,
        recipient_email: recipientEmail,
        custodian_label: label,
        share_filename: pubFilename,
        share_content: pubPayload,
        is_pin_protected: false,
        custom_note:
          customNote ||
          "Here is my NIST FIPS 203 ML-KEM-768 Post-Quantum Public Key for future file encryptions.",
      });

      setEmailSuccessMsg(res);
    } catch (err) {
      setEmailError(`Failed to send email: ${String(err)}`);
    } finally {
      setIsSendingEmail(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="rounded-2xl border border-amber-500/30 bg-slate-900/60 p-6 backdrop-blur-md space-y-2">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-400">
            <Atom className="h-6 w-6 text-purple-400" />
          </div>
          <div>
            <h3 className="text-base font-bold text-slate-100 flex items-center gap-2">
              <span>Enterprise Key Escrow & Post-Quantum Vault</span>
              <span className="inline-flex items-center gap-1 rounded-full bg-purple-950/80 border border-purple-500/30 px-2 py-0.5 text-[10px] font-mono text-purple-300">
                <Sparkles className="h-2.5 w-2.5 text-purple-400" />
                FIPS 203
              </span>
            </h3>
            <p className="text-xs text-slate-400">
              Generate standalone quantum-safe keypairs, distribute shareable public keys (
              <code className="font-mono text-slate-300">.pqc.pub</code>), and verify key tokens
              offline.
            </p>
          </div>
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* 1. STANDALONE POST-QUANTUM KEYPAIR GENERATOR */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4 backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <Sparkles className="h-4 w-4 text-purple-400" />
              <h4 className="text-sm font-bold text-slate-100">
                1.{" "}
                {keyAlgo === "ml-dsa"
                  ? "Post-Quantum Digital Signing Keypair"
                  : "Post-Quantum Keypair Generator"}
              </h4>
            </div>
            <span className="text-[10px] font-mono text-purple-400 bg-purple-950/60 border border-purple-800/40 px-2 py-0.5 rounded-md">
              {keyAlgo === "ml-dsa" ? "NIST FIPS 204 ML-DSA-65" : "NIST FIPS 203 ML-KEM-768"}
            </span>
          </div>

          {/* Algorithm Mode Switcher */}
          <div className="grid grid-cols-2 gap-2 p-1 rounded-xl bg-slate-950 border border-slate-800">
            <button
              type="button"
              onClick={() => {
                setKeyAlgo("ml-kem");
                setGeneratedKeypair(null);
                setGenerateError(null);
              }}
              className={cn(
                "py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer focus-visible:ring-1 focus-visible:ring-purple-500 focus-visible:outline-none",
                keyAlgo === "ml-kem"
                  ? "bg-purple-600 text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200",
              )}
            >
              <Atom className="h-3.5 w-3.5" />
              <span>ML-KEM-768 (Encryption)</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setKeyAlgo("ml-dsa");
                setGeneratedKeypair(null);
                setGenerateError(null);
              }}
              className={cn(
                "py-1.5 px-3 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer focus-visible:ring-1 focus-visible:ring-indigo-500 focus-visible:outline-none",
                keyAlgo === "ml-dsa"
                  ? "bg-indigo-600 text-white shadow-sm"
                  : "text-slate-400 hover:text-slate-200",
              )}
            >
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>ML-DSA-65 (Signing)</span>
            </button>
          </div>

          <p className="text-xs text-slate-400">
            {keyAlgo === "ml-dsa"
              ? "Generate an authorized NIST FIPS 204 digital signature keypair. Keep your Private Signing Key secret and distribute the Public Certificate (.dsa.pub) for anti-tamper container verification."
              : "Generate an asymmetric keypair in advance. Keep your Private Key secret and distribute your Public Key (.pqc.pub) to anyone who needs to encrypt files for you."}
          </p>

          <div className="space-y-3">
            <div className="space-y-1">
              <label htmlFor="pqc-custodian-label" className="text-xs font-semibold text-slate-300">
                {keyAlgo === "ml-dsa"
                  ? "Author / Officer Identity Label"
                  : "Custodian Identity / Label"}
              </label>
              <input
                id="pqc-custodian-label"
                type="text"
                value={label}
                onChange={(e) => setLabel(e.target.value)}
                placeholder="e.g. Alice - Chief Financial Officer"
                className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-purple-500 focus-visible:ring-1 focus-visible:ring-purple-500 focus-visible:outline-none"
              />
            </div>

            {/* Optional PIN Protection */}
            <div className="rounded-xl border border-slate-800 bg-slate-950/60 p-3 space-y-2">
              <label className="flex items-center justify-between cursor-pointer">
                <span className="text-xs font-medium text-slate-300 flex items-center gap-1.5">
                  <KeyRound className="h-3.5 w-3.5 text-amber-400" />
                  <span>Protect Private Key with PIN</span>
                </span>
                <input
                  type="checkbox"
                  checked={enablePin}
                  onChange={(e) => setEnablePin(e.target.checked)}
                  className="h-4 w-4 rounded accent-purple-600 cursor-pointer"
                />
              </label>

              {enablePin && (
                <div className="pt-1">
                  <input
                    type="password"
                    autoComplete="new-password"
                    data-lpignore="true"
                    value={pinCode}
                    onChange={(e) => setPinCode(e.target.value)}
                    placeholder="Set 4-12 digit PIN or passphrase..."
                    className="w-full rounded-lg border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 font-mono focus:border-amber-500 focus-visible:ring-1 focus-visible:ring-amber-500 focus-visible:outline-none"
                  />
                  <p className="text-[10px] text-slate-500 mt-1">
                    Protects the private key file with Argon2id + AES-256-GCM.
                  </p>
                </div>
              )}
            </div>

            {/* Generate Action Button */}
            <button
              type="button"
              disabled={isGenerating || !label.trim() || !isCryptoReady}
              onClick={handleGenerateKeypair}
              className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-purple-700 to-indigo-700 hover:from-purple-600 hover:to-indigo-600 py-3 text-xs font-bold text-white shadow-[0_0_20px_rgba(147,51,234,0.25)] transition-all disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer focus-visible:ring-2 focus-visible:ring-purple-500 focus-visible:outline-none"
            >
              <RefreshCw
                className={cn(
                  "h-3.5 w-3.5",
                  (isGenerating || (!isCryptoReady && capabilities.wasmStatus === "loading")) &&
                    "animate-spin",
                )}
              />
              <span>
                {isGenerating
                  ? "Generating Keypair..."
                  : !isCryptoReady && capabilities.wasmStatus === "loading"
                    ? "Initializing WebAssembly Core..."
                    : !isCryptoReady && capabilities.wasmStatus === "error"
                      ? "WebAssembly Core Unavailable — Retry Above"
                      : keyAlgo === "ml-dsa"
                        ? "Generate New ML-DSA-65 Signing Keypair"
                        : "Generate New ML-KEM-768 Keypair"}
              </span>
            </button>

            {generateError && (
              <div
                role="alert"
                className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-3 py-2.5 text-xs text-rose-200 flex items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                  <span className="font-mono break-words">{generateError}</span>
                </div>
                <button
                  type="button"
                  onClick={() => setGenerateError(null)}
                  className="text-rose-400 hover:text-rose-200 underline font-semibold shrink-0 cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
            )}
          </div>

          {/* Keypair Results Card */}
          {generatedKeypair && (
            <div className="rounded-xl border border-purple-500/40 bg-purple-950/20 p-4 space-y-3 animate-in fade-in">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-purple-300 flex items-center gap-1.5">
                  <CheckCircle2 className="h-4 w-4 text-emerald-400" />
                  <span>Keypair Ready: {label}</span>
                </span>
                {activePinForGenerated && (
                  <span className="text-[10px] font-mono text-amber-300 bg-amber-950/60 border border-amber-800/40 px-2 py-0.5 rounded-full flex items-center gap-1">
                    <Lock className="h-2.5 w-2.5" /> PIN Protected
                  </span>
                )}
              </div>

              {/* Public Key Preview */}
              <div className="space-y-1">
                <div className="flex items-center justify-between text-[10px] uppercase font-mono text-slate-400">
                  <span>Public Key (Shareable)</span>
                  <span className="text-purple-400">1184 Bytes</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-950 border border-purple-900/60 font-mono text-[11px] text-slate-300 break-all max-h-16 overflow-y-auto">
                  {generatedKeypair.public_key_base64}
                </div>
              </div>

              {/* Download & Copy Action Buttons */}
              <div className="grid grid-cols-2 gap-2 pt-1">
                {/* Public Key (.pqc.pub or .dsa.pub) */}
                <button
                  type="button"
                  onClick={handleSavePublicKey}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-purple-500/50 bg-purple-900/40 hover:bg-purple-800/60 py-2 text-xs font-semibold text-purple-200 hover:text-white transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-purple-500 focus-visible:outline-none"
                  title={
                    keyAlgo === "ml-dsa"
                      ? "Save NIST FIPS 204 ML-DSA-65 public certificate"
                      : "Save NIST FIPS 203 ML-KEM-768 shareable public key"
                  }
                >
                  <Download className="h-3.5 w-3.5 text-purple-400" />
                  <span>Public Key ({keyAlgo === "ml-dsa" ? ".dsa.pub" : ".pqc.pub"})</span>
                </button>

                {/* Private Key (.pqc or .dsa) */}
                <button
                  type="button"
                  onClick={handleSavePrivateKey}
                  className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-purple-600 hover:bg-purple-500 py-2 text-xs font-bold text-white transition-colors shadow-sm cursor-pointer focus-visible:ring-1 focus-visible:ring-purple-500 focus-visible:outline-none"
                  title="Save secret private key (keep confidential)"
                >
                  <Download className="h-3.5 w-3.5" />
                  <span>Private Key ({keyAlgo === "ml-dsa" ? ".dsa" : ".pqc"})</span>
                </button>

                {/* Copy Public Key */}
                <button
                  type="button"
                  onClick={() => handleCopyText(generatedKeypair.public_key_base64, "pub-key")}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-700 bg-slate-800 hover:bg-slate-700 py-1.5 text-xs text-slate-300 hover:text-white transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-purple-500 focus-visible:outline-none"
                >
                  {copiedKey === "pub-key" ? (
                    <Check className="h-3.5 w-3.5 text-emerald-400" />
                  ) : (
                    <Copy className="h-3.5 w-3.5 text-purple-400" />
                  )}
                  <span>{copiedKey === "pub-key" ? "Copied" : "Copy Public Key"}</span>
                </button>

                {/* Email Public Key */}
                <button
                  type="button"
                  disabled={!capabilities.supportsSmtp}
                  onClick={() => {
                    if (!capabilities.supportsSmtp) return;
                    setRecipientEmail("");
                    setEmailSuccessMsg(null);
                    setEmailError(null);
                    setEmailModalOpen(true);
                  }}
                  className={cn(
                    "relative inline-flex items-center justify-center gap-1.5 rounded-lg border py-1.5 text-xs transition-colors focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none",
                    capabilities.supportsSmtp
                      ? "border-teal-600/40 bg-teal-950/40 hover:bg-teal-900/60 text-teal-300 hover:text-white cursor-pointer"
                      : "border-slate-800 bg-slate-900/60 text-slate-500 cursor-not-allowed opacity-60",
                  )}
                  title={
                    !capabilities.supportsSmtp
                      ? "Desktop App Required: Direct SMTP email dispatch is unavailable in browser mode"
                      : !smtpConfig
                        ? "SMTP server is not configured in Settings"
                        : "Send public key via email"
                  }
                >
                  <Mail className="h-3.5 w-3.5 text-teal-400" />
                  <span>
                    {capabilities.supportsSmtp
                      ? "Email Public Key"
                      : "Email (Desktop App Required)"}
                  </span>
                  {capabilities.supportsSmtp && !smtpConfig && (
                    <span className="absolute -top-1 -right-1 flex h-2.5 w-2.5">
                      <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-rose-400 opacity-75" />
                      <span className="relative inline-flex rounded-full h-2.5 w-2.5 bg-rose-500 border border-slate-900" />
                    </span>
                  )}
                </button>
              </div>
            </div>
          )}
        </div>

        {/* 2. KEY FILE INSPECTOR & OFFLINE VERIFIER */}
        <div className="rounded-2xl border border-slate-800 bg-slate-900/70 p-5 space-y-4 backdrop-blur-md">
          <div className="flex items-center justify-between border-b border-slate-800 pb-3">
            <div className="flex items-center gap-2">
              <FileCheck className="h-4 w-4 text-cyan-400" />
              <h4 className="text-sm font-bold text-slate-100">
                2. Key Token Inspector & PIN Verifier
              </h4>
            </div>
            <span className="text-[10px] font-mono text-cyan-400 bg-cyan-950/60 border border-cyan-800/40 px-2 py-0.5 rounded-md">
              Offline Verification
            </span>
          </div>

          <p className="text-xs text-slate-400">
            Inspect any <code className="font-mono text-slate-300">.dkey</code>,{" "}
            <code className="font-mono text-slate-300">.pqc</code>, or{" "}
            <code className="font-mono text-slate-300">.pqc.pub</code> file to view its metadata and
            test its PIN protection without initiating a decryption process.
          </p>

          <button
            type="button"
            disabled={isInspecting}
            onClick={handlePickInspectFile}
            className="w-full flex items-center justify-center gap-2 rounded-xl border border-dashed border-slate-700 bg-slate-950/60 py-4 text-xs text-slate-300 hover:border-cyan-500 hover:text-cyan-300 transition-colors disabled:opacity-50 cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
          >
            <Upload className={cn("h-4 w-4 text-cyan-400", isInspecting && "animate-spin")} />
            <span>
              {isInspecting
                ? "Inspecting Key File..."
                : inspectedFileName
                  ? `Selected: ${inspectedFileName}`
                  : "Select Key File (.dkey, .pqc, .pub) to Inspect"}
            </span>
          </button>

          {inspectError && (
            <AlertBanner className="rounded-xl border border-rose-500/30 bg-rose-950/30 p-3 text-xs text-rose-300 font-mono">
              {inspectError}
            </AlertBanner>
          )}

          {/* Inspector Details */}
          {inspectorResult && (
            <div className="rounded-xl border border-slate-800 bg-slate-950 p-4 space-y-3">
              <div className="flex items-center justify-between border-b border-slate-800 pb-2">
                <span className="text-xs font-semibold text-slate-200">{inspectedFileName}</span>
                <span
                  className={cn(
                    "text-[10px] font-mono px-2 py-0.5 rounded-full border",
                    inspectorResult.fileType === "pqc"
                      ? "bg-purple-950/80 text-purple-300 border-purple-700/50"
                      : inspectorResult.fileType === "pqc_pub"
                        ? "bg-teal-950/80 text-teal-300 border-teal-700/50"
                        : "bg-cyan-950/80 text-cyan-300 border-cyan-700/50",
                  )}
                >
                  {inspectorResult.fileType === "pqc"
                    ? "⚛️ Post-Quantum Private Key"
                    : inspectorResult.fileType === "pqc_pub"
                      ? "🌐 Post-Quantum Public Key"
                      : "📄 Shamir Secret Share"}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2 text-xs">
                <div>
                  <span className="text-slate-500 text-[11px]">Algorithm:</span>
                  <div className="font-mono text-slate-200 text-[11px]">
                    {inspectorResult.algorithm || "N/A"}
                  </div>
                </div>
                <div>
                  <span className="text-slate-500 text-[11px]">Security Status:</span>
                  <div className="font-mono text-[11px]">
                    {inspectorResult.isPinProtected ? (
                      <span className="text-amber-400 font-semibold flex items-center gap-1">
                        <Lock className="h-3 w-3" /> PIN-Protected
                      </span>
                    ) : (
                      <span className="text-emerald-400 flex items-center gap-1">
                        <ShieldCheck className="h-3 w-3" /> Plain Payload
                      </span>
                    )}
                  </div>
                </div>
              </div>

              {/* In-Memory PIN Test */}
              {inspectorResult.isPinProtected && (
                <div className="pt-2 border-t border-slate-800 space-y-2">
                  <span className="text-[11px] font-semibold text-slate-300">
                    Test Unlock PIN in Memory:
                  </span>
                  <div className="flex gap-2">
                    <input
                      type="password"
                      autoComplete="new-password"
                      data-lpignore="true"
                      value={testPin}
                      onChange={(e) => setTestPin(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && handleTestPinUnlock()}
                      placeholder="Enter PIN to test..."
                      className="flex-1 rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs text-slate-200 font-mono focus:border-amber-500 focus-visible:ring-1 focus-visible:ring-amber-500 focus-visible:outline-none"
                    />
                    <button
                      type="button"
                      onClick={handleTestPinUnlock}
                      className="rounded-xl bg-amber-600 hover:bg-amber-500 px-3 py-1.5 text-xs font-bold text-white transition-colors cursor-pointer"
                    >
                      Test
                    </button>
                  </div>

                  {testPinMessage &&
                    (testPinStatus === "success" ? (
                      <StatusMessage as="p" className="text-[11px] font-mono text-emerald-400">
                        {testPinMessage}
                      </StatusMessage>
                    ) : (
                      <AlertBanner as="p" className="text-[11px] font-mono text-rose-400">
                        {testPinMessage}
                      </AlertBanner>
                    ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Direct Email Modal for Public Key */}
      <AccessibleDialog
        open={Boolean(emailModalOpen && generatedKeypair)}
        onOpenChange={(open) => {
          if (!open) setEmailModalOpen(false);
        }}
        title={`Email Public Key: ${label}`}
        srDescription="Send the shareable post-quantum public key directly via email."
        headerIcon={<Mail className="h-5 w-5 text-teal-400 shrink-0" />}
        overlayClassName="bg-black/70 backdrop-blur-sm"
        contentClassName="max-w-md border-slate-700 bg-slate-900 space-y-4"
        titleClassName="text-sm font-bold text-slate-100"
        closeButtonClassName="text-slate-400 hover:text-slate-200"
      >
        {generatedKeypair &&
          (emailSuccessMsg ? (
            <div className="space-y-4 text-center py-4">
              <CheckCircle2 className="h-10 w-10 text-emerald-400 mx-auto" />
              <StatusMessage as="p" className="text-xs text-emerald-300 font-mono">
                {emailSuccessMsg}
              </StatusMessage>
              <button
                type="button"
                onClick={() => setEmailModalOpen(false)}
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
                      your email host, port, and credentials in the Settings tab before sending
                      keys.
                    </p>
                  </div>
                </div>
              )}

              {emailError && (
                <AlertBanner className="p-3 rounded-xl border border-rose-500/30 bg-rose-950/40 text-xs text-rose-300 font-mono">
                  {emailError}
                </AlertBanner>
              )}

              <div className="space-y-1">
                <label
                  htmlFor="email-recipient-input"
                  className="text-xs font-semibold text-slate-300"
                >
                  Recipient / Admin Email Address
                </label>
                <input
                  id="email-recipient-input"
                  type="email"
                  required
                  value={recipientEmail}
                  onChange={(e) => setRecipientEmail(e.target.value)}
                  placeholder="security@company.com"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none font-mono"
                />
              </div>

              <div className="space-y-1">
                <label htmlFor="email-note-input" className="text-xs font-semibold text-slate-300">
                  Instructions / Message (Optional)
                </label>
                <textarea
                  id="email-note-input"
                  rows={2}
                  value={customNote}
                  onChange={(e) => setCustomNote(e.target.value)}
                  placeholder="e.g. Please use this public key when encrypting confidential archives for my slot."
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3 py-2 text-xs text-slate-200 focus:border-teal-500 focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none"
                />
              </div>

              <div className="p-2.5 rounded-xl bg-slate-950 border border-slate-800 text-[11px] text-slate-400 space-y-1 font-mono">
                <div>
                  Attachment:{" "}
                  <span className="text-teal-400">{label.replace(/\s+/g, "_")}.pqc.pub</span>
                </div>
                <div>Security: Shareable Public Key (Safe for email transmission)</div>
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setEmailModalOpen(false)}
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
                  <span>{isSendingEmail ? "Sending..." : "Send Public Key"}</span>
                </button>
              </div>
            </form>
          ))}
      </AccessibleDialog>

      {/* 3. Theoretical & Security Guarantees */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-2">
        <div className="bg-slate-950/70 p-4 rounded-xl border border-slate-800 space-y-2">
          <h4 className="text-xs font-semibold text-slate-200">Zero Trust Guarantee</h4>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Any party with fewer than k shares has zero mathematical knowledge of the key, even
            against quantum adversaries.
          </p>
        </div>
        <div className="bg-slate-950/70 p-4 rounded-xl border border-slate-800 space-y-2">
          <h4 className="text-xs font-semibold text-slate-200">Memory Hygiene</h4>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Reconstructed keys and shares are automatically wiped from memory as soon as they are no
            longer needed after stream initiation.
          </p>
        </div>
        <div className="bg-slate-950/70 p-4 rounded-xl border border-slate-800 space-y-2">
          <h4 className="text-xs font-semibold text-slate-200">Tamper Evident</h4>
          <p className="text-[11px] text-slate-400 leading-relaxed">
            Authenticated chunk-by-chunk encryption verifies every data block so any tampering,
            corruption, or reordering is immediately detected.
          </p>
        </div>
      </div>
    </div>
  );
};
