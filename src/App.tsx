import { open, save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Building2,
  ChevronDown,
  FileText,
  Lock,
  RefreshCw,
  ShieldCheck,
  Tag,
  Unlock,
} from "lucide-react";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { AirGapDesktopModal } from "./components/airgap/AirGapDesktopModal";
import { EnrollmentQrModal } from "./components/airgap/EnrollmentQrModal";
import {
  type CollisionAction,
  CollisionResolutionModal,
} from "./components/dialogs/CollisionResolutionModal";
import { FileDropzone } from "./components/dropzone/FileDropzone";
import { FileMetadataCard } from "./components/dropzone/FileMetadataCard";
import { KeyEscrowView } from "./components/escrow/KeyEscrowView";
import { CompleteDialog } from "./components/execution/CompleteDialog";
import { LiveCryptoProgress } from "./components/execution/LiveCryptoProgress";
import { AuditHistoryView } from "./components/history/AuditHistoryView";
import { Header } from "./components/layout/Header";
import { type ActiveTab, TabNav } from "./components/layout/TabNav";
import { CustodianGrid } from "./components/quorum/CustodianGrid";
import { QuorumConfigurator } from "./components/quorum/QuorumConfigurator";
import { ThresholdMeter } from "./components/quorum/ThresholdMeter";
import {
  type PausedSessionInfo,
  type SettingsSection,
  SettingsTab,
} from "./components/settings/SettingsTab";
import { useCryptoJob } from "./hooks/useCryptoJob";
import { useQuorumState } from "./hooks/useQuorumState";
import { useRuntimeCapabilities } from "./lib/capabilities";
import { logAuditEvent } from "./lib/historyStore";
import {
  checkPathCollision,
  executeDecryption,
  executeEncryption,
  generateMlDsaKeypair,
  getLaunchFile,
  inspectDencFile,
  isTauriEnvironment,
} from "./lib/tauri";
import { cn, formatBytes } from "./lib/utils";
import type {
  AuthType,
  ContainerHeaderInfo,
  CustodianDescriptorInfo,
  ExportedShare,
} from "./types/container";

interface CompletionData {
  title: string;
  message: string;
  bytes: number;
  shares?: ExportedShare[];
  containerFilename?: string;
  containerBytes?: Uint8Array;
  isDecryption?: boolean;
  decryptedBytes?: Uint8Array;
  decryptedFilename?: string;
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ActiveTab>("encrypt");
  const [lastWorkflowTab, setLastWorkflowTab] = useState<"encrypt" | "decrypt">("encrypt");
  const [settingsSection, setSettingsSection] = useState<SettingsSection>("smtp");
  const [advancedOptionsOpen, setAdvancedOptionsOpen] = useState(false);

  // Encrypt Tab Workflow State
  const [encryptFilePath, setEncryptFilePath] = useState<string | null>(null);
  const [encryptFileName, setEncryptFileName] = useState<string | null>(null);
  const [encryptFileSize, setEncryptFileSize] = useState<number | null>(null);
  const [encryptRawFile, setEncryptRawFile] = useState<File | null>(null);
  const [encryptCompletionData, setEncryptCompletionData] = useState<CompletionData | null>(null);
  const [encryptSavedStatus, setEncryptSavedStatus] = useState<Record<number, string>>({});
  const [encryptZipSavedPath, setEncryptZipSavedPath] = useState<string | null>(null);
  const [enrollmentQrShare, setEnrollmentQrShare] = useState<ExportedShare | null>(null);

  // Author Digital Signature State (NIST FIPS 204 ML-DSA-65)
  const [enableAuthorSignature, setEnableAuthorSignature] = useState(false);
  const [authorLabel, setAuthorLabel] = useState("Chief Security Officer (CSO)");
  const [authorSigningKeyBase64, setAuthorSigningKeyBase64] = useState("");
  const [isGeneratingAuthorKey, setIsGeneratingAuthorKey] = useState(false);

  // Container Governance & Manifest State
  const [enableManifest, setEnableManifest] = useState(false);
  const [manifestClassification, setManifestClassification] = useState("CONFIDENTIAL");
  const [manifestPurpose, setManifestPurpose] = useState("");
  const [manifestOrganization, setManifestOrganization] = useState("");

  // Decrypt Tab Workflow State
  const [decryptFilePath, setDecryptFilePath] = useState<string | null>(null);
  const [decryptFileName, setDecryptFileName] = useState<string | null>(null);
  const [decryptFileSize, setDecryptFileSize] = useState<number | null>(null);
  const [decryptRawFile, setDecryptRawFile] = useState<File | null>(null);
  const [containerMetadata, setContainerMetadata] = useState<ContainerHeaderInfo | null>(null);
  const [decryptCompletionData, setDecryptCompletionData] = useState<CompletionData | null>(null);
  const [airGapModalCustodian, setAirGapModalCustodian] = useState<CustodianDescriptorInfo | null>(
    null,
  );

  // Collision Resolution State (Decrypt mode)
  const [collisionState, setCollisionState] = useState<{
    isOpen: boolean;
    targetPath: string;
    suggestedPath: string;
    isDirectory: boolean;
    pendingParams?: {
      isDirectoryPayload: boolean;
      baseFolderName: string;
    };
  }>({
    isOpen: false,
    targetPath: "",
    suggestedPath: "",
    isDirectory: false,
  });

  // Runtime Capabilities
  const capabilities = useRuntimeCapabilities();

  // Eagerly initialize Rust WASM Web Worker in browser mode
  useEffect(() => {
    if (!capabilities.isDesktop) {
      import("./lib/webCrypto").then(({ initWebCryptoRuntime }) => {
        initWebCryptoRuntime().catch(() => {
          // Error state is recorded in runtime capabilities registry
        });
      });
    }
  }, [capabilities.isDesktop]);

  // Independent Quorum States per workflow tab
  const encryptQuorum = useQuorumState(2, 2);
  const decryptQuorum = useQuorumState(2, 2);

  // Job Streaming
  const job = useCryptoJob();
  const [activeJobTab, setActiveJobTab] = useState<"encrypt" | "decrypt" | null>(null);
  const [errorTab, setErrorTab] = useState<"encrypt" | "decrypt" | null>(null);
  const launchCheckedRef = useRef(false);

  const handleGenerateAuthorKey = async () => {
    setIsGeneratingAuthorKey(true);
    try {
      const kp = await generateMlDsaKeypair();
      setAuthorSigningKeyBase64(kp.private_key_base64);
    } catch (err) {
      console.error("Failed to generate author signing key:", err);
    } finally {
      setIsGeneratingAuthorKey(false);
    }
  };

  // Handle File Selection in Encrypt Mode
  const handleEncryptFileSelected = (path: string, name: string, size?: number, fileObj?: File) => {
    setEncryptFilePath(path);
    setEncryptFileName(name);
    setEncryptFileSize(size || null);
    setEncryptRawFile(fileObj || null);
    setEncryptCompletionData(null);
    setEncryptSavedStatus({});
    setEncryptZipSavedPath(null);
    if (errorTab === "encrypt") {
      job.setError(null);
      setErrorTab(null);
    }
  };

  // Handle File Selection in Decrypt Mode
  const handleDecryptFileSelected = useCallback(
    async (path: string, name: string, size?: number, fileObj?: File) => {
      setDecryptFilePath(path);
      setDecryptFileName(name);
      setDecryptFileSize(size || null);
      setDecryptRawFile(fileObj || null);
      setDecryptCompletionData(null);
      job.setError(null);
      setErrorTab(null);

      try {
        let fileBytes: Uint8Array | undefined;
        if (fileObj) {
          fileBytes = new Uint8Array(await fileObj.arrayBuffer());
        }
        const meta = await inspectDencFile(path, fileBytes);
        setContainerMetadata(meta);
        decryptQuorum.setFromHeaderCustodians(
          meta.threshold_k,
          meta.total_n,
          meta.cipher,
          meta.custodians.map((c) => ({
            custodian_id: c.custodian_id,
            label: c.label,
            auth_type: c.auth_type as AuthType,
            timelock_not_before_utc: c.timelock_not_before_utc,
          })),
        );
      } catch (err) {
        setErrorTab("decrypt");
        job.setError(`Failed to parse .denc header: ${String(err)}`);
      }
    },
    [job, decryptQuorum],
  );

  // Detect CLI file double-click from Windows Explorer file associations
  useEffect(() => {
    if (launchCheckedRef.current) return;
    launchCheckedRef.current = true;

    const checkLaunchArgs = async () => {
      const launchPath = await getLaunchFile();
      if (launchPath) {
        setActiveTab("decrypt");
        const name = launchPath.split(/[\\/]/).pop() || launchPath;
        handleDecryptFileSelected(launchPath, name);
      }
    };
    checkLaunchArgs();
  }, [handleDecryptFileSelected]);

  // Execute Encryption
  const handleStartEncryption = async () => {
    if (!encryptFilePath || !encryptFileName) return;

    let outputPath = `${encryptFilePath}.denc`;
    if (isTauriEnvironment()) {
      const selected = await save({
        defaultPath: `${encryptFileName}.denc`,
        filters: [{ name: "DualCrypt Encrypted Container", extensions: ["denc"] }],
      });
      if (!selected) return;
      outputPath = selected;
    }

    try {
      setActiveJobTab("encrypt");
      setErrorTab(null);
      job.startJob("encrypt-job");

      const timelocksMap: Record<number, number> = {};
      for (const c of encryptQuorum.custodians) {
        if (c.timelockNotBeforeUtc && c.timelockNotBeforeUtc > Math.floor(Date.now() / 1000)) {
          timelocksMap[c.custodianId] = c.timelockNotBeforeUtc;
        }
      }
      const hasTimelocks = Object.keys(timelocksMap).length > 0;

      let fileBytes: Uint8Array | undefined;
      if (!isTauriEnvironment() && encryptRawFile) {
        fileBytes = new Uint8Array(await encryptRawFile.arrayBuffer());
      }

      const res = await executeEncryption(
        {
          input_path: encryptFilePath,
          output_path: outputPath,
          cipher: encryptQuorum.cipher,
          threshold_k: encryptQuorum.thresholdK,
          total_n: encryptQuorum.totalN,
          custodians: encryptQuorum.custodians.map((c) => ({
            custodian_id: c.custodianId,
            label: c.label,
            auth_type: c.authType === "pqc" ? "postquantum" : c.authType,
            passphrase: c.passphrase,
            public_key_base64: c.publicKeyBase64,
          })),
          author_signing_key_base64:
            enableAuthorSignature && authorSigningKeyBase64.trim()
              ? authorSigningKeyBase64.trim()
              : undefined,
          author_label:
            enableAuthorSignature && authorLabel.trim() ? authorLabel.trim() : undefined,
          manifest:
            enableManifest || hasTimelocks
              ? {
                  classification: manifestClassification,
                  purpose: manifestPurpose.trim() || undefined,
                  organization: manifestOrganization.trim() || undefined,
                  created_at_utc: Math.floor(Date.now() / 1000),
                  original_filename: encryptFileName,
                  custodian_timelocks: hasTimelocks ? timelocksMap : undefined,
                }
              : undefined,
          file_bytes: fileBytes,
        },
        job.updateProgress,
      );

      job.finishJob();
      setActiveJobTab(null);

      const containerName = `${encryptFileName}.denc`;

      // In browser mode, auto-download .denc container
      if (!isTauriEnvironment() && res.encrypted_bytes) {
        const blob = new Blob([res.encrypted_bytes as unknown as BlobPart], {
          type: "application/octet-stream",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = containerName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }

      setEncryptSavedStatus({});
      setEncryptZipSavedPath(null);
      setEncryptCompletionData({
        title: "Encryption & Quorum Split Completed",
        message: isTauriEnvironment()
          ? `Successfully encrypted to ${outputPath.split(/[\\/]/).pop()}`
          : `Successfully encrypted and downloaded ${containerName}`,
        bytes: res.bytes_encrypted,
        shares: res.exported_shares,
        containerFilename: containerName,
        containerBytes: res.encrypted_bytes,
        isDecryption: false,
      });

      logAuditEvent({
        action: "encrypt",
        filename: encryptFileName,
        fileSizeFormatted: formatBytes(encryptFileSize || res.bytes_encrypted),
        rawSizeBytes: res.bytes_encrypted,
        custodianCount: encryptQuorum.totalN,
        thresholdK: encryptQuorum.thresholdK,
        cipherSuite: encryptQuorum.cipher,
        classification: enableManifest ? manifestClassification : undefined,
        authorSigned: enableAuthorSignature && !!authorSigningKeyBase64.trim(),
        authorLabel: enableAuthorSignature ? authorLabel : undefined,
        status: "completed",
      });
    } catch (err) {
      setActiveJobTab(null);
      setErrorTab("encrypt");
      job.failJob(String(err));
    }
  };

  // Execute Decryption Pipeline
  const runDecryptionExecution = async (
    targetOutputPath: string,
    isDirectoryPayload: boolean,
    baseFolderName: string,
  ) => {
    if (!decryptFilePath || !decryptFileName) return;

    try {
      setActiveJobTab("decrypt");
      setErrorTab(null);
      job.startJob("decrypt-job");

      let fileBytes: Uint8Array | undefined;
      if (!isTauriEnvironment() && decryptRawFile) {
        fileBytes = new Uint8Array(await decryptRawFile.arrayBuffer());
      }

      const res = await executeDecryption(
        {
          input_path: decryptFilePath,
          output_path: targetOutputPath,
          credentials: decryptQuorum.custodians.map((c) => ({
            custodian_id: c.custodianId,
            passphrase: c.passphrase,
            share_data_json: c.shareDataJson,
            pqc_private_key_base64: c.pqcPrivateKeyBase64,
          })),
          file_bytes: fileBytes,
        },
        job.updateProgress,
      );

      job.finishJob();
      setActiveJobTab(null);

      const { isTarArchiveWeb } = await import("./lib/webCrypto");
      const isDirectoryDecrypted =
        isDirectoryPayload || (res.decrypted_bytes ? isTarArchiveWeb(res.decrypted_bytes) : false);

      let restoredName = baseFolderName;
      if (
        !isTauriEnvironment() &&
        isDirectoryDecrypted &&
        !restoredName.toLowerCase().endsWith(".tar")
      ) {
        restoredName = `${restoredName}.tar`;
      }

      // In browser mode, auto-download restored file
      if (!isTauriEnvironment() && res.decrypted_bytes) {
        const blob = new Blob([res.decrypted_bytes as unknown as BlobPart], {
          type: isDirectoryDecrypted ? "application/x-tar" : "application/octet-stream",
        });
        const url = URL.createObjectURL(blob);
        const a = document.createElement("a");
        a.href = url;
        a.download = restoredName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
      }

      setDecryptCompletionData({
        title: isDirectoryDecrypted
          ? "Quorum Attained & Folder Hierarchy Restored"
          : "Quorum Attained & Decryption Succeeded",
        message: isTauriEnvironment()
          ? isDirectoryDecrypted
            ? `Directory hierarchy and nested files restored safely to ${targetOutputPath}`
            : `Plaintext file restored safely to ${targetOutputPath.split(/[\\/]/).pop()}`
          : isDirectoryDecrypted
            ? `Directory archive restored and downloaded as ${restoredName}`
            : `Plaintext file restored and downloaded as ${restoredName}`,
        bytes: res.bytes_decrypted,
        isDecryption: true,
        decryptedBytes: res.decrypted_bytes,
        decryptedFilename: restoredName,
      });

      logAuditEvent({
        action: "decrypt",
        filename: decryptFileName,
        fileSizeFormatted: formatBytes(res.bytes_decrypted),
        rawSizeBytes: res.bytes_decrypted,
        custodianCount: decryptQuorum.totalN,
        thresholdK: decryptQuorum.thresholdK,
        cipherSuite: decryptQuorum.cipher,
        classification: containerMetadata?.manifest?.classification,
        authorSigned: !!containerMetadata?.signature_block,
        authorLabel: containerMetadata?.signature_block?.author_label,
        status: "completed",
      });
    } catch (err) {
      setActiveJobTab(null);
      setErrorTab("decrypt");
      job.failJob(String(err));
    }
  };

  // Execute Decryption Entrypoint (with collision detection)
  const handleStartDecryption = async () => {
    if (!decryptFilePath || !decryptFileName) return;

    const isDirectoryPayload = !!containerMetadata?.manifest?.is_directory;
    const baseFolderName =
      containerMetadata?.manifest?.original_filename || decryptFileName.replace(/\.denc$/i, "");

    let outputPath = decryptFilePath.replace(/\.denc$/i, ".decrypted");
    if (outputPath === decryptFilePath) outputPath = `${decryptFilePath}.out`;

    if (isTauriEnvironment()) {
      if (isDirectoryPayload) {
        const selected = await open({
          directory: true,
          multiple: false,
          title: `Select Destination Folder to Extract ${baseFolderName}`,
        });
        if (!selected || typeof selected !== "string") return;

        const lastComponent = selected.split(/[\\/]/).pop() || "";
        if (lastComponent.toLowerCase() !== baseFolderName.toLowerCase()) {
          const sep = selected.includes("/") ? "/" : "\\";
          outputPath = `${selected}${sep}${baseFolderName}`;
        } else {
          outputPath = selected;
        }
      } else {
        const defaultName = decryptFileName.replace(/\.denc$/i, "");
        const selected = await save({
          defaultPath: defaultName,
        });
        if (!selected) return;
        outputPath = selected;
      }

      // Check for path collision
      const collision = await checkPathCollision(outputPath);
      if (collision.exists) {
        setCollisionState({
          isOpen: true,
          targetPath: outputPath,
          suggestedPath: collision.suggested_path,
          isDirectory: isDirectoryPayload,
          pendingParams: {
            isDirectoryPayload,
            baseFolderName,
          },
        });
        return;
      }
    }

    await runDecryptionExecution(outputPath, isDirectoryPayload, baseFolderName);
  };

  const handleCollisionAction = async (action: CollisionAction) => {
    const { targetPath, suggestedPath, pendingParams } = collisionState;
    setCollisionState((prev) => ({ ...prev, isOpen: false }));

    if (action === "cancel") return;
    if (action === "choose_different") {
      handleStartDecryption();
      return;
    }

    const finalPath = action === "overwrite" ? targetPath : suggestedPath;
    if (pendingParams) {
      await runDecryptionExecution(
        finalPath,
        pendingParams.isDirectoryPayload,
        pendingParams.baseFolderName,
      );
    }
  };

  const handleTabChange = (tab: ActiveTab) => {
    if (job.isRunning) return;
    if (tab === "encrypt" || tab === "decrypt") {
      setLastWorkflowTab(tab);
    }
    setActiveTab(tab);
  };

  const handleOpenSettings = (section: SettingsSection = "smtp") => {
    if (job.isRunning) return;
    setSettingsSection(section);
    setActiveTab("settings");
  };

  const handleMarkEncryptShareExported = (custodianId: number, statusLabel: string) => {
    setEncryptSavedStatus((prev) => ({
      ...prev,
      [custodianId]: statusLabel,
    }));
  };

  const handleEncryptZipSaved = (path: string, shareIds: number[]) => {
    setEncryptZipSavedPath(path);
    setEncryptSavedStatus((prev) => {
      const next = { ...prev };
      for (const id of shareIds) {
        if (!next[id]) {
          next[id] = `Included in ${path}`;
        }
      }
      return next;
    });
  };

  const handleResetEncrypt = () => {
    if (encryptCompletionData?.containerBytes) {
      encryptCompletionData.containerBytes.fill(0);
    }
    setEncryptFilePath(null);
    setEncryptFileName(null);
    setEncryptFileSize(null);
    setEncryptRawFile(null);
    setEncryptCompletionData(null);
    setEncryptSavedStatus({});
    setEncryptZipSavedPath(null);
    setEnrollmentQrShare(null);
    setEnableAuthorSignature(false);
    setAuthorSigningKeyBase64("");
    setEnableManifest(false);
    setManifestPurpose("");
    setManifestOrganization("");
    setAdvancedOptionsOpen(false);
    encryptQuorum.resetVerification();
    if (errorTab === "encrypt") {
      job.setError(null);
      setErrorTab(null);
    }
  };

  const handleResetDecrypt = () => {
    if (decryptCompletionData?.decryptedBytes) {
      decryptCompletionData.decryptedBytes.fill(0);
    }
    setDecryptFilePath(null);
    setDecryptFileName(null);
    setDecryptFileSize(null);
    setDecryptRawFile(null);
    setContainerMetadata(null);
    setDecryptCompletionData(null);
    setAirGapModalCustodian(null);
    setCollisionState({
      isOpen: false,
      targetPath: "",
      suggestedPath: "",
      isDirectory: false,
    });
    decryptQuorum.resetVerification();
    if (errorTab === "decrypt") {
      job.setError(null);
      setErrorTab(null);
    }
  };

  const hasActiveEncryptSession = Boolean(encryptFilePath || encryptCompletionData);
  const hasActiveDecryptSession = Boolean(
    decryptFilePath || containerMetadata || decryptCompletionData,
  );

  const pausedSettingsSession: PausedSessionInfo | null = (() => {
    if (lastWorkflowTab === "decrypt" && hasActiveDecryptSession) {
      return {
        tab: "decrypt",
        fileName: decryptFileName || "Encrypted Container",
      };
    }
    if (hasActiveEncryptSession) {
      return {
        tab: "encrypt",
        fileName: encryptFileName || "Selected File",
        hasExportedShares: Boolean(encryptCompletionData?.shares?.length),
      };
    }
    if (hasActiveDecryptSession) {
      return {
        tab: "decrypt",
        fileName: decryptFileName || "Encrypted Container",
      };
    }
    return null;
  })();

  const unsavedEncryptSharesCount = encryptCompletionData?.shares
    ? encryptCompletionData.shares.filter((s) => !encryptSavedStatus[s.custodian_id]).length
    : 0;

  const activeJobFileName =
    activeJobTab === "decrypt"
      ? decryptFileName || "Active Payload"
      : encryptFileName || "Active Payload";

  const showErrorBanner = !!job.error && (!errorTab || errorTab === activeTab);

  return (
    <div className="min-h-screen bg-[#080b13] text-slate-100 cyber-grid flex flex-col font-sans">
      <Header activeTab={activeTab} onTabChange={handleTabChange} disabled={job.isRunning} />
      <TabNav
        activeTab={activeTab}
        onTabChange={handleTabChange}
        unsavedEncryptSharesCount={unsavedEncryptSharesCount}
        hasActiveEncryptSession={hasActiveEncryptSession}
        hasActiveDecryptSession={hasActiveDecryptSession}
        disabled={job.isRunning}
      />

      <main className="flex-1 max-w-[1360px] w-full mx-auto px-4 sm:px-6 py-4 space-y-4">
        {/* Browser WebAssembly Runtime Notice Strip */}
        {!capabilities.isDesktop &&
          (capabilities.wasmStatus === "error" ? (
            <div className="w-full rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-2.5 flex items-center justify-between gap-4">
              <div className="flex items-center gap-2.5 text-xs text-rose-200">
                <AlertTriangle className="h-4 w-4 text-rose-400 shrink-0" />
                <span>
                  <span className="font-semibold text-rose-300">
                    WebAssembly Crypto Core Failed to Initialize:
                  </span>{" "}
                  {capabilities.wasmError ||
                    "Cryptographic operations are disabled because no weaker JS fallback is permitted."}
                </span>
              </div>
            </div>
          ) : (
            <div className="w-full bg-slate-900/80 border border-slate-800 border-l-2 border-l-cyan-400/80 rounded-md px-4 py-2 flex items-center justify-between gap-4">
              <p className="text-[11px] text-slate-300 truncate">
                <span className="font-semibold text-cyan-300">Browser WebAssembly Mode:</span> Local
                Argon2id, XChaCha20, and post-quantum crypto active. OS memory locking, SMTP relay,
                and local server require the Desktop App.
              </p>
              <button
                type="button"
                onClick={() => setActiveTab("settings")}
                className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300 whitespace-nowrap transition-colors cursor-pointer"
              >
                Learn more
              </button>
            </div>
          ))}

        {/* Error Alert */}
        {showErrorBanner && (
          <div className="rounded-2xl border border-rose-500/40 bg-rose-950/30 p-4 text-xs text-rose-300 flex items-center gap-3 backdrop-blur-md">
            <AlertTriangle className="h-5 w-5 text-rose-400 shrink-0" />
            <div className="flex-1 font-mono">{job.error}</div>
            <button
              type="button"
              onClick={() => {
                job.setError(null);
                setErrorTab(null);
              }}
              className="text-rose-400 hover:text-rose-200 underline font-semibold cursor-pointer focus-visible:ring-1 focus-visible:ring-rose-500 focus-visible:outline-none rounded"
            >
              Dismiss
            </button>
          </div>
        )}

        {/* Live Streaming Execution */}
        {job.isRunning && job.progress && (
          <LiveCryptoProgress
            progress={job.progress}
            fileName={activeJobFileName}
            onAbort={async () => {
              await job.abortActiveJob();
              setActiveJobTab(null);
            }}
          />
        )}

        {!job.isRunning && (
          <>
            {/* 1. ENCRYPT TAB */}
            {activeTab === "encrypt" &&
              (encryptCompletionData ? (
                <>
                  <CompleteDialog
                    title={encryptCompletionData.title}
                    message={encryptCompletionData.message}
                    bytesProcessed={encryptCompletionData.bytes}
                    exportedShares={encryptCompletionData.shares}
                    containerFilename={encryptCompletionData.containerFilename}
                    containerBytes={encryptCompletionData.containerBytes}
                    isDecryption={false}
                    savedStatus={encryptSavedStatus}
                    onShareExported={handleMarkEncryptShareExported}
                    zipSavedPath={encryptZipSavedPath}
                    onZipSaved={handleEncryptZipSaved}
                    onOpenSettings={() => handleOpenSettings("smtp")}
                    onDone={handleResetEncrypt}
                    onEnrollPhone={(share) => setEnrollmentQrShare(share)}
                  />

                  {enrollmentQrShare && (
                    <EnrollmentQrModal
                      isOpen={!!enrollmentQrShare}
                      onClose={() => setEnrollmentQrShare(null)}
                      share={enrollmentQrShare}
                      fileName={encryptFileName || "Vault"}
                    />
                  )}
                </>
              ) : !encryptFilePath ? (
                <div className="max-w-4xl mx-auto">
                  <FileDropzone
                    onFileSelected={handleEncryptFileSelected}
                    selectedFileName={encryptFileName}
                    selectedFileSize={encryptFileSize}
                    acceptDencOnly={false}
                  />
                </div>
              ) : (
                <div
                  data-testid="encrypt-two-pane-grid"
                  className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start"
                >
                  {/* Left Pane (5 cols): File Summary, Quorum Policy, Advanced Options, Primary CTA */}
                  <section
                    aria-label="Encryption Configuration"
                    className="lg:col-span-5 flex flex-col gap-3.5"
                  >
                    <FileDropzone
                      onFileSelected={handleEncryptFileSelected}
                      selectedFileName={encryptFileName}
                      selectedFileSize={encryptFileSize}
                      acceptDencOnly={false}
                      compact={true}
                    />

                    <QuorumConfigurator
                      thresholdK={encryptQuorum.thresholdK}
                      totalN={encryptQuorum.totalN}
                      cipher={encryptQuorum.cipher}
                      onThresholdChange={encryptQuorum.handleThresholdChange}
                      onCipherChange={encryptQuorum.setCipher}
                      compact={true}
                    />

                    {/* Collapsed-by-default Advanced Options Disclosure Panel */}
                    <div className="rounded-xl border border-slate-800/90 bg-slate-900/70 backdrop-blur-md overflow-hidden">
                      <button
                        type="button"
                        aria-expanded={advancedOptionsOpen}
                        onClick={() => setAdvancedOptionsOpen((prev) => !prev)}
                        className="w-full px-4 py-3 flex items-center justify-between text-left hover:bg-slate-900 transition-colors cursor-pointer group focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
                      >
                        <div>
                          <div className="text-xs font-semibold text-slate-200 group-hover:text-white flex items-center gap-2">
                            <span>Advanced Options (Optional)</span>
                            {(enableManifest || enableAuthorSignature) && (
                              <span className="px-1.5 py-0.5 text-[10px] font-mono rounded bg-cyan-950/80 text-cyan-300 border border-cyan-500/30">
                                Active
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-400 mt-0.5">
                            Governance manifest &amp; author digital signature
                          </div>
                        </div>
                        <ChevronDown
                          className={cn(
                            "h-4 w-4 text-slate-400 group-hover:text-slate-200 transition-transform duration-200 shrink-0",
                            advancedOptionsOpen && "rotate-180",
                          )}
                        />
                      </button>

                      {advancedOptionsOpen && (
                        <div className="px-4 pb-4 pt-3 border-t border-slate-800/80 space-y-3.5">
                          {/* Container Governance & Compliance Manifest */}
                          <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={enableManifest}
                                  onChange={(e) => setEnableManifest(e.target.checked)}
                                  className="h-4 w-4 rounded accent-cyan-500 cursor-pointer"
                                />
                                <span className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                                  <Tag className="h-3.5 w-3.5 text-cyan-400" />
                                  <span>Embed Governance &amp; Compliance Manifest (Optional)</span>
                                </span>
                              </label>
                            </div>

                            {enableManifest && (
                              <div className="space-y-3 pt-2 border-t border-slate-800 animate-in fade-in">
                                <div className="space-y-1.5">
                                  <span className="block text-[11px] font-medium text-slate-300">
                                    Security Classification Level
                                  </span>
                                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-1.5">
                                    {[
                                      {
                                        id: "TOP_SECRET",
                                        label: "Top Secret",
                                        border: "hover:border-rose-500",
                                        active: "bg-rose-500/20 text-rose-400 border-rose-500/50",
                                      },
                                      {
                                        id: "CONFIDENTIAL",
                                        label: "Confidential",
                                        border: "hover:border-amber-500",
                                        active:
                                          "bg-amber-500/20 text-amber-400 border-amber-500/50",
                                      },
                                      {
                                        id: "INTERNAL",
                                        label: "Internal",
                                        border: "hover:border-blue-500",
                                        active: "bg-blue-500/20 text-blue-400 border-blue-500/50",
                                      },
                                      {
                                        id: "RESTRICTED",
                                        label: "Restricted",
                                        border: "hover:border-purple-500",
                                        active:
                                          "bg-purple-500/20 text-purple-400 border-purple-500/50",
                                      },
                                      {
                                        id: "GENERAL",
                                        label: "General",
                                        border: "hover:border-emerald-500",
                                        active:
                                          "bg-emerald-500/20 text-emerald-400 border-emerald-500/50",
                                      },
                                    ].map((lvl) => (
                                      <button
                                        key={lvl.id}
                                        type="button"
                                        onClick={() => setManifestClassification(lvl.id)}
                                        className={`px-2 py-1.5 rounded-lg text-[11px] font-semibold font-mono border transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none ${
                                          manifestClassification === lvl.id
                                            ? lvl.active
                                            : `bg-slate-950 text-slate-400 border-slate-800 ${lvl.border}`
                                        }`}
                                      >
                                        {lvl.label}
                                      </button>
                                    ))}
                                  </div>
                                </div>

                                <div className="space-y-2.5">
                                  <div className="space-y-1">
                                    <label
                                      htmlFor="manifest-purpose-input"
                                      className="text-[11px] font-medium text-slate-300 flex items-center gap-1"
                                    >
                                      <FileText className="w-3 h-3 text-slate-400" />
                                      <span>Purpose / Scope Summary</span>
                                    </label>
                                    <input
                                      id="manifest-purpose-input"
                                      type="text"
                                      value={manifestPurpose}
                                      onChange={(e) => setManifestPurpose(e.target.value)}
                                      placeholder="e.g. Q3 Financial Audit & Disaster Recovery Archive"
                                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                                    />
                                  </div>

                                  <div className="space-y-1">
                                    <label
                                      htmlFor="manifest-org-input"
                                      className="text-[11px] font-medium text-slate-300 flex items-center gap-1"
                                    >
                                      <Building2 className="w-3 h-3 text-slate-400" />
                                      <span>Issuing Organization / Dept</span>
                                    </label>
                                    <input
                                      id="manifest-org-input"
                                      type="text"
                                      value={manifestOrganization}
                                      onChange={(e) => setManifestOrganization(e.target.value)}
                                      placeholder="e.g. Tokyo Treasury & Corporate Legal"
                                      className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                                    />
                                  </div>
                                </div>
                              </div>
                            )}
                          </div>

                          {/* Author Digital Signature */}
                          <div className="rounded-xl border border-slate-800 bg-slate-950/50 p-3.5 space-y-3">
                            <div className="flex items-center justify-between gap-2">
                              <label className="flex items-center gap-2 cursor-pointer">
                                <input
                                  type="checkbox"
                                  checked={enableAuthorSignature}
                                  onChange={(e) => setEnableAuthorSignature(e.target.checked)}
                                  className="h-4 w-4 rounded accent-indigo-600 cursor-pointer"
                                />
                                <span className="text-xs font-semibold text-slate-100 flex items-center gap-1.5">
                                  <ShieldCheck className="h-3.5 w-3.5 text-indigo-400" />
                                  <span>Sign Container with Author Key</span>
                                </span>
                              </label>
                            </div>

                            {enableAuthorSignature && (
                              <div className="space-y-2.5 pt-2 border-t border-slate-800 animate-in fade-in">
                                <div className="space-y-1">
                                  <label
                                    htmlFor="author-label-input"
                                    className="text-[11px] font-medium text-slate-300"
                                  >
                                    Author / Officer Identity
                                  </label>
                                  <input
                                    id="author-label-input"
                                    type="text"
                                    value={authorLabel}
                                    onChange={(e) => setAuthorLabel(e.target.value)}
                                    placeholder="e.g. Alice - Chief Security Officer"
                                    className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus-visible:ring-1 focus-visible:ring-indigo-500 focus-visible:outline-none"
                                  />
                                </div>

                                <button
                                  type="button"
                                  onClick={handleGenerateAuthorKey}
                                  disabled={isGeneratingAuthorKey}
                                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-lg border border-indigo-500/40 bg-indigo-950/40 hover:bg-indigo-900/60 py-2 text-xs font-semibold text-indigo-300 transition-colors cursor-pointer disabled:opacity-40 focus-visible:ring-1 focus-visible:ring-indigo-500 focus-visible:outline-none"
                                >
                                  <RefreshCw
                                    className={cn(
                                      "h-3.5 w-3.5",
                                      isGeneratingAuthorKey && "animate-spin",
                                    )}
                                  />
                                  <span>
                                    {isGeneratingAuthorKey
                                      ? "Generating Key..."
                                      : "Generate Signing Key"}
                                  </span>
                                </button>

                                <div className="space-y-1">
                                  <div className="flex items-center justify-between text-[11px] text-slate-300">
                                    <label
                                      htmlFor="author-signing-key-input"
                                      className="font-medium"
                                    >
                                      Author Signing Key
                                    </label>
                                    {authorSigningKeyBase64 && (
                                      <span className="text-[10px] font-mono text-emerald-400 flex items-center gap-1">
                                        <ShieldCheck className="h-3 w-3" /> Key Loaded
                                      </span>
                                    )}
                                  </div>
                                  <input
                                    id="author-signing-key-input"
                                    type="password"
                                    value={authorSigningKeyBase64}
                                    onChange={(e) => setAuthorSigningKeyBase64(e.target.value)}
                                    placeholder="Paste signing key or click generate above..."
                                    className="w-full rounded-lg border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 font-mono focus:border-indigo-500 focus-visible:ring-1 focus-visible:ring-indigo-500 focus-visible:outline-none"
                                  />
                                </div>
                              </div>
                            )}
                          </div>
                        </div>
                      )}
                    </div>

                    {/* Primary Action & Clear Session */}
                    <div className="flex flex-col gap-2 pt-0.5">
                      <div className="flex items-center justify-between px-1">
                        <span className="text-[11px] text-slate-400">
                          {encryptQuorum.isEncryptReady
                            ? "Ready to seal container"
                            : `${encryptQuorum.configuredCount} of ${encryptQuorum.totalN} custodians ready`}
                        </span>
                        <button
                          type="button"
                          onClick={handleResetEncrypt}
                          className="text-xs font-medium text-slate-400 hover:text-rose-400 transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-rose-500 focus-visible:outline-none rounded px-1 py-0.5"
                        >
                          Clear Session
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={handleStartEncryption}
                        className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-cyan-500 to-teal-500 hover:from-cyan-400 hover:to-teal-400 py-3.5 px-4 text-sm font-bold text-slate-950 shadow-[0_0_24px_rgba(6,182,212,0.25)] transition-all cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
                      >
                        <Lock className="h-4 w-4" />
                        <span>Encrypt &amp; Seal Container</span>
                      </button>
                    </div>
                  </section>

                  {/* Right Pane (7 cols): Threshold Meter & Custodian Grid */}
                  <section
                    aria-label="Custodian Threshold and Credentials"
                    className="lg:col-span-7 flex flex-col gap-4"
                  >
                    <ThresholdMeter
                      requiredK={encryptQuorum.thresholdK}
                      totalN={encryptQuorum.totalN}
                      providedCount={encryptQuorum.verifiedCount}
                      isUnlocked={encryptQuorum.isQuorumMet}
                    />

                    <div className="space-y-3">
                      <div className="flex items-baseline justify-between flex-wrap gap-2 px-0.5">
                        <h3 className="text-xs font-bold text-slate-200 uppercase tracking-wider">
                          Custodian Credentials ({encryptQuorum.totalN} Custodians)
                        </h3>
                        <span className="text-xs text-slate-400">
                          Assign passphrases or key files per party
                        </span>
                      </div>

                      <CustodianGrid
                        custodians={encryptQuorum.custodians}
                        mode="encrypt_setup"
                        columns={2}
                        resetKey={encryptQuorum.resetKey}
                        onCredentialSubmit={encryptQuorum.handleCredentialSubmit}
                        onUpdateSetup={encryptQuorum.handleUpdateSetup}
                        onEditCustodian={encryptQuorum.handleUnlockCustodian}
                        onOpenSettings={handleOpenSettings}
                      />
                    </div>
                  </section>
                </div>
              ))}

            {/* 2. DECRYPT TAB */}
            {activeTab === "decrypt" &&
              (decryptCompletionData ? (
                <CompleteDialog
                  title={decryptCompletionData.title}
                  message={decryptCompletionData.message}
                  bytesProcessed={decryptCompletionData.bytes}
                  isDecryption={true}
                  decryptedBytes={decryptCompletionData.decryptedBytes}
                  decryptedFilename={decryptCompletionData.decryptedFilename}
                  onDone={handleResetDecrypt}
                />
              ) : (
                <div className="space-y-6">
                  <FileDropzone
                    onFileSelected={handleDecryptFileSelected}
                    selectedFileName={decryptFileName}
                    selectedFileSize={decryptFileSize}
                    acceptDencOnly={true}
                  />

                  {containerMetadata && (
                    <>
                      <FileMetadataCard
                        metadata={containerMetadata}
                        fileName={decryptFileName || "Container"}
                      />

                      <ThresholdMeter
                        requiredK={decryptQuorum.thresholdK}
                        totalN={decryptQuorum.totalN}
                        providedCount={decryptQuorum.verifiedCount}
                        isUnlocked={decryptQuorum.isQuorumMet}
                      />

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                            Custodian Quorum Authorization
                          </h3>
                          <span className="text-xs text-slate-400 font-mono">
                            Submit {decryptQuorum.thresholdK} of {decryptQuorum.totalN} credentials
                            to unlock
                          </span>
                        </div>

                        <CustodianGrid
                          custodians={decryptQuorum.custodians}
                          mode="decrypt_unlock"
                          resetKey={decryptQuorum.resetKey}
                          onCredentialSubmit={decryptQuorum.handleCredentialSubmit}
                          onAirGapClick={(id) => {
                            const c = containerMetadata?.custodians.find(
                              (x) => x.custodian_id === id,
                            );
                            if (c) setAirGapModalCustodian(c);
                          }}
                          onOpenSettings={handleOpenSettings}
                        />
                      </div>

                      {/* Air-Gap Optical Handshake Modal */}
                      {airGapModalCustodian && containerMetadata && (
                        <AirGapDesktopModal
                          isOpen={!!airGapModalCustodian}
                          onClose={() => setAirGapModalCustodian(null)}
                          custodian={airGapModalCustodian}
                          containerMetadata={containerMetadata}
                          fileName={decryptFileName || "Container"}
                          onResponseReceived={(resp) => {
                            decryptQuorum.handleCredentialSubmit({
                              custodianId: resp.custodianId,
                              passphrase: resp.passphrase,
                              keyFileContent: resp.shareDataJson,
                              pqcPrivateKeyBase64: resp.pqcPrivateKeyBase64,
                              authType: "passphrase",
                            });
                          }}
                        />
                      )}

                      <CollisionResolutionModal
                        isOpen={collisionState.isOpen}
                        targetPath={collisionState.targetPath}
                        suggestedPath={collisionState.suggestedPath}
                        isDirectory={collisionState.isDirectory}
                        onSelectAction={handleCollisionAction}
                      />

                      <div className="pt-2 space-y-2">
                        <div className="flex justify-end px-1">
                          <button
                            type="button"
                            onClick={handleResetDecrypt}
                            className="text-xs font-medium text-slate-400 hover:text-rose-400 transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-rose-500 focus-visible:outline-none rounded px-1 py-0.5"
                          >
                            Clear Session
                          </button>
                        </div>
                        <button
                          type="button"
                          disabled={!decryptQuorum.isQuorumMet}
                          onClick={handleStartDecryption}
                          className="w-full inline-flex items-center justify-center gap-2.5 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 py-4 text-sm font-bold text-white shadow-[0_0_30px_rgba(16,185,129,0.25)] transition-all disabled:opacity-40 disabled:pointer-events-none cursor-pointer focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none"
                        >
                          <Unlock className="h-4 w-4" />
                          <span>Reconstruct Key & Decrypt File</span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}

            {/* 3. KEY TOOLS & ESCROW TAB */}
            {activeTab === "keytools" && <KeyEscrowView />}

            {/* 4. ACTIVITY & AUDIT HISTORY TAB */}
            {activeTab === "history" && <AuditHistoryView />}

            {/* 5. SETTINGS & EMAIL DISPATCH TAB */}
            {activeTab === "settings" && (
              <SettingsTab
                initialSection={settingsSection}
                pausedSession={pausedSettingsSession}
                onReturnToSession={(tab) => handleTabChange(tab)}
              />
            )}
          </>
        )}
      </main>
    </div>
  );
};
