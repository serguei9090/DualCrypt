import { open, save } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  Building2,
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
import { RuntimeCapabilitiesModal } from "./components/dialogs/RuntimeCapabilitiesModal";
import { FileDropzone } from "./components/dropzone/FileDropzone";
import { FileMetadataCard } from "./components/dropzone/FileMetadataCard";
import { KeyEscrowView } from "./components/escrow/KeyEscrowView";
import { CompleteDialog } from "./components/execution/CompleteDialog";
import { LiveCryptoProgress } from "./components/execution/LiveCryptoProgress";
import { AuditHistoryView } from "./components/history/AuditHistoryView";
import { Header } from "./components/layout/Header";
import { type ActiveTab, TabNav } from "./components/layout/TabNav";
import { BulkKeyfileDropzone } from "./components/quorum/BulkKeyfileDropzone";
import { CustodianGrid } from "./components/quorum/CustodianGrid";
import { QuorumConfigurator } from "./components/quorum/QuorumConfigurator";
import { ThresholdMeter } from "./components/quorum/ThresholdMeter";
import { SettingsTab } from "./components/settings/SettingsTab";
import { AlertBanner } from "./components/ui/AlertBanner";
import { StatusMessage } from "./components/ui/StatusMessage";
import { TabPanel, Tabs } from "./components/ui/Tabs";
import { useCryptoJob } from "./hooks/useCryptoJob";
import { useQuorumState } from "./hooks/useQuorumState";
import { isCryptoRuntimeReady, useRuntimeCapabilities } from "./lib/capabilities";
import { logAuditEvent } from "./lib/historyStore";
import {
  type BulkKeyfileRoutingSummary,
  hasKeyfileCustodians,
  isKeyfilePath,
  resolveBulkKeyfileRoute,
} from "./lib/keyfileRouting";
import {
  checkPathCollision,
  executeDecryption,
  executeEncryption,
  generateMlDsaKeypair,
  getLaunchFile,
  inspectDencFile,
  isTauriEnvironment,
  parseKeyFile,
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

function createJobId(prefix: "encrypt" | "decrypt"): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ActiveTab>("encrypt");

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
  const [authorKeyError, setAuthorKeyError] = useState<string | null>(null);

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
  const [bulkDropSummary, setBulkDropSummary] = useState<BulkKeyfileRoutingSummary | null>(null);
  const [isProcessingBulkDrop, setIsProcessingBulkDrop] = useState(false);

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
  const isCryptoReady = isCryptoRuntimeReady(capabilities);
  const [isRetryingWasm, setIsRetryingWasm] = useState(false);
  const [capabilityModalOpen, setCapabilityModalOpen] = useState(false);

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

  const handleRetryWasm = async () => {
    if (isRetryingWasm || capabilities.isDesktop) return;
    setIsRetryingWasm(true);
    try {
      const { initWebCryptoRuntime } = await import("./lib/webCrypto");
      await initWebCryptoRuntime();
    } catch {
      // Error state is recorded in runtime capabilities registry
    } finally {
      setIsRetryingWasm(false);
    }
  };

  // Independent Quorum States per workflow tab
  const encryptQuorum = useQuorumState(2, 2);
  const decryptQuorum = useQuorumState(2, 2);

  // Job Streaming
  const job = useCryptoJob();
  const [activeJobTab, setActiveJobTab] = useState<"encrypt" | "decrypt" | null>(null);
  const [errorTab, setErrorTab] = useState<"encrypt" | "decrypt" | null>(null);
  const launchCheckedRef = useRef(false);

  // Prevent accidental window/tab close while a cryptographic stream is running
  useEffect(() => {
    if (!job.isRunning) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", handleBeforeUnload);
    };
  }, [job.isRunning]);

  const handleGenerateAuthorKey = async () => {
    if (!isCryptoReady) return;
    setIsGeneratingAuthorKey(true);
    setAuthorKeyError(null);
    try {
      const kp = await generateMlDsaKeypair();
      setAuthorSigningKeyBase64(kp.private_key_base64);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error("Failed to generate author signing key:", err);
      setAuthorKeyError(`Failed to generate author signing key: ${message}`);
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
      setBulkDropSummary(null);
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
    if (!isCryptoReady || !encryptFilePath || !encryptFileName) return;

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
      const jobId = createJobId("encrypt");
      setActiveJobTab("encrypt");
      setErrorTab(null);
      job.startJob(jobId);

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
          job_id: jobId,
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

    if (containerMetadata?.signature_block && containerMetadata.is_signature_valid === false) {
      setErrorTab("decrypt");
      job.setError(
        "Decryption blocked: NIST FIPS 204 ML-DSA-65 author signature verification failed. This container header may be forged or tampered.",
      );
      return;
    }

    try {
      const jobId = createJobId("decrypt");
      setActiveJobTab("decrypt");
      setErrorTab(null);
      job.startJob(jobId);

      let fileBytes: Uint8Array | undefined;
      if (!isTauriEnvironment() && decryptRawFile) {
        fileBytes = new Uint8Array(await decryptRawFile.arrayBuffer());
      }

      const res = await executeDecryption(
        {
          job_id: jobId,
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

      const isVerifiedAuthorSignature = Boolean(
        containerMetadata?.signature_block && containerMetadata?.is_signature_valid === true,
      );

      logAuditEvent({
        action: "decrypt",
        filename: decryptFileName,
        fileSizeFormatted: formatBytes(res.bytes_decrypted),
        rawSizeBytes: res.bytes_decrypted,
        custodianCount: decryptQuorum.totalN,
        thresholdK: decryptQuorum.thresholdK,
        cipherSuite: decryptQuorum.cipher,
        classification: containerMetadata?.manifest?.classification,
        authorSigned: isVerifiedAuthorSignature,
        authorLabel: isVerifiedAuthorSignature
          ? containerMetadata?.signature_block?.author_label
          : undefined,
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
    if (!isCryptoReady || !decryptFilePath || !decryptFileName) return;

    if (containerMetadata?.signature_block && containerMetadata.is_signature_valid === false) {
      setErrorTab("decrypt");
      job.setError(
        "Decryption blocked: NIST FIPS 204 ML-DSA-65 author signature verification failed. This container header may be forged or tampered.",
      );
      return;
    }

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
    setActiveTab(tab);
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
    setEncryptFilePath(null);
    setEncryptFileName(null);
    setEncryptFileSize(null);
    setEncryptRawFile(null);
    setEncryptCompletionData(null);
    setEncryptSavedStatus({});
    setEncryptZipSavedPath(null);
    setEnrollmentQrShare(null);
    setAuthorSigningKeyBase64("");
    setAuthorKeyError(null);
    encryptQuorum.resetVerification();
    if (errorTab === "encrypt") {
      job.setError(null);
      setErrorTab(null);
    }
  };

  const processBulkKeyfileEntries = useCallback(
    async (entries: Array<{ fileName: string; filePath: string; rawContent?: string }>) => {
      if (entries.length === 0) return;
      setIsProcessingBulkDrop(true);
      const summary: BulkKeyfileRoutingSummary = {
        verified: [],
        pinPending: [],
        rejected: [],
      };
      const verifiedInBatch = new Set<number>();

      try {
        for (const entry of entries) {
          if (!isKeyfilePath(entry.fileName)) {
            summary.rejected.push({
              fileName: entry.fileName,
              reason: "Unsupported file type (expected .dkey, .pqc, .key, or .json).",
            });
            continue;
          }

          try {
            const parsed = await parseKeyFile(entry.filePath, undefined, entry.rawContent);
            const route = resolveBulkKeyfileRoute(
              parsed,
              decryptQuorum.custodians,
              entry.fileName,
              verifiedInBatch,
            );

            if (route.status === "rejected") {
              summary.rejected.push({
                fileName: entry.fileName,
                reason: route.reason,
              });
              continue;
            }

            if (route.status === "pin_pending") {
              decryptQuorum.handleStagePinKeyFile(route.custodian.custodianId, {
                fileName: entry.fileName,
                filePath: entry.filePath,
                rawContent: entry.rawContent,
                isPqc: route.isPqc,
                custodianId: route.custodian.custodianId,
              });
              summary.pinPending.push({
                fileName: entry.fileName,
                custodianId: route.custodian.custodianId,
                custodianLabel: route.custodian.label,
                isPqc: route.isPqc,
              });
              continue;
            }

            const submitted = decryptQuorum.handleCredentialSubmit({
              custodianId: route.custodian.custodianId,
              keyFileContent: route.keyFileContent,
              pqcPrivateKeyBase64: route.pqcPrivateKeyBase64,
              authType: route.authType,
              parsedCustodianId: parsed.custodian_id,
              preserveAuthType: true,
            });
            if (submitted) {
              verifiedInBatch.add(route.custodian.custodianId);
              summary.verified.push({
                fileName: entry.fileName,
                custodianId: route.custodian.custodianId,
                custodianLabel: route.custodian.label,
                isPqc: route.authType === "pqc",
              });
            } else {
              summary.rejected.push({
                fileName: entry.fileName,
                reason: `Share identity validation failed for ${route.custodian.label} (P${route.custodian.custodianId}).`,
              });
            }
          } catch (err) {
            summary.rejected.push({
              fileName: entry.fileName,
              reason: err instanceof Error ? err.message : String(err),
            });
          }
        }
      } finally {
        setBulkDropSummary(summary);
        setIsProcessingBulkDrop(false);
      }
    },
    [decryptQuorum],
  );

  const handleBulkKeyfilePaths = useCallback(
    async (paths: string[]) => {
      const entries = paths.map((p) => ({
        filePath: p,
        fileName: p.split(/[\\/]/).pop() || p,
      }));
      await processBulkKeyfileEntries(entries);
    },
    [processBulkKeyfileEntries],
  );

  const handleBulkKeyfileFiles = useCallback(
    async (files: File[]) => {
      const entries = await Promise.all(
        files.map(async (f) => ({
          filePath: f.name,
          fileName: f.name,
          rawContent: isKeyfilePath(f.name) ? await f.text() : undefined,
        })),
      );
      await processBulkKeyfileEntries(entries);
    },
    [processBulkKeyfileEntries],
  );

  const handleResetDecrypt = () => {
    setDecryptFilePath(null);
    setDecryptFileName(null);
    setDecryptFileSize(null);
    setDecryptRawFile(null);
    setContainerMetadata(null);
    setDecryptCompletionData(null);
    setAirGapModalCustodian(null);
    setBulkDropSummary(null);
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

  const unsavedEncryptSharesCount = encryptCompletionData?.shares
    ? encryptCompletionData.shares.filter((s) => !encryptSavedStatus[s.custodian_id]).length
    : 0;

  const activeJobFileName =
    activeJobTab === "decrypt"
      ? decryptFileName || "Active Payload"
      : encryptFileName || "Active Payload";

  const showErrorBanner = !!job.error && (!errorTab || errorTab === activeTab);
  const isDecryptSignatureInvalid = Boolean(
    containerMetadata?.signature_block && containerMetadata.is_signature_valid === false,
  );

  return (
    <div className="min-h-screen bg-[#080b13] text-slate-100 cyber-grid flex flex-col font-sans">
      <Header activeTab={activeTab} onTabChange={handleTabChange} disabled={job.isRunning} />
      <Tabs
        value={activeTab}
        onValueChange={handleTabChange}
        idPrefix="primary-tabs"
        fallbackTabbableValue={activeTab === "settings" ? "encrypt" : undefined}
      >
        <TabNav
          activeTab={activeTab}
          unsavedEncryptSharesCount={unsavedEncryptSharesCount}
          disabled={job.isRunning}
        />

        <main className="flex-1 max-w-6xl w-full mx-auto p-6 space-y-6">
          {/* Browser WebAssembly Runtime Notice Strip */}
          {!capabilities.isDesktop &&
            (capabilities.wasmStatus === "error" || isRetryingWasm ? (
              <AlertBanner className="w-full rounded-xl border border-rose-500/40 bg-rose-950/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div className="flex items-start sm:items-center gap-2.5 text-xs text-rose-200">
                  <AlertTriangle
                    className="h-4 w-4 text-rose-400 shrink-0 mt-0.5 sm:mt-0"
                    aria-hidden="true"
                  />
                  <span>
                    {isRetryingWasm ? (
                      <>
                        <span className="font-semibold text-rose-300">
                          Retrying WebAssembly Crypto Core Initialization:
                        </span>{" "}
                        Attempting to reconnect to the local Rust WebAssembly worker...
                      </>
                    ) : (
                      <>
                        <span className="font-semibold text-rose-300">
                          WebAssembly Crypto Core Failed to Initialize:
                        </span>{" "}
                        {capabilities.wasmError ||
                          "Cryptographic operations are disabled because no weaker JS fallback is permitted."}
                      </>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-2.5 shrink-0">
                  <button
                    type="button"
                    onClick={() => setCapabilityModalOpen(true)}
                    className="text-xs font-medium text-rose-300 hover:text-rose-100 px-2.5 py-1.5 rounded-lg hover:bg-rose-900/40 whitespace-nowrap transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:outline-none"
                  >
                    Learn more
                  </button>
                  <button
                    type="button"
                    onClick={handleRetryWasm}
                    disabled={isRetryingWasm}
                    aria-busy={isRetryingWasm}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-rose-400/40 bg-rose-600/80 hover:bg-rose-500 px-3 py-1.5 text-xs font-semibold text-white whitespace-nowrap transition-colors cursor-pointer disabled:opacity-60 disabled:cursor-not-allowed focus-visible:ring-2 focus-visible:ring-rose-400 focus-visible:outline-none"
                  >
                    <RefreshCw
                      className={cn("h-3.5 w-3.5", isRetryingWasm && "animate-spin")}
                      aria-hidden="true"
                    />
                    <span>{isRetryingWasm ? "Retrying..." : "Retry Initialization"}</span>
                  </button>
                </div>
              </AlertBanner>
            ) : (
              <div className="w-full bg-slate-900/80 border border-slate-800 border-l-2 border-l-cyan-400/80 rounded-md px-4 py-2 flex items-center justify-between gap-4">
                <p className="text-[11px] text-slate-300 truncate">
                  <span className="font-semibold text-cyan-300">Browser WebAssembly Mode:</span>{" "}
                  Local Argon2id, XChaCha20, and post-quantum crypto active. OS memory locking, SMTP
                  relay, and local server require the Desktop App.
                </p>
                <button
                  type="button"
                  onClick={() => setCapabilityModalOpen(true)}
                  className="text-[11px] font-medium text-cyan-400 hover:text-cyan-300 whitespace-nowrap transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none rounded"
                >
                  Learn more
                </button>
              </div>
            ))}

          {!capabilities.isDesktop && (
            <RuntimeCapabilitiesModal
              open={capabilityModalOpen}
              onOpenChange={setCapabilityModalOpen}
            />
          )}

          {/* Error Alert */}
          {showErrorBanner && (
            <AlertBanner className="rounded-2xl border border-rose-500/40 bg-rose-950/30 p-4 text-xs text-rose-300 flex items-center gap-3 backdrop-blur-md">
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
            </AlertBanner>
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

          {/* 1. ENCRYPT TAB */}
          <TabPanel value="encrypt" className="focus:outline-none">
            {!job.isRunning &&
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
                    onOpenSettings={() => handleTabChange("settings")}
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
              ) : (
                <div className="space-y-6">
                  <FileDropzone
                    onFileSelected={handleEncryptFileSelected}
                    selectedFileName={encryptFileName}
                    selectedFileSize={encryptFileSize}
                    acceptDencOnly={false}
                  />

                  {encryptFilePath && (
                    <>
                      <QuorumConfigurator
                        thresholdK={encryptQuorum.thresholdK}
                        totalN={encryptQuorum.totalN}
                        cipher={encryptQuorum.cipher}
                        onThresholdChange={encryptQuorum.handleThresholdChange}
                        onCipherChange={encryptQuorum.setCipher}
                      />

                      <ThresholdMeter
                        requiredK={encryptQuorum.thresholdK}
                        totalN={encryptQuorum.totalN}
                        providedCount={encryptQuorum.verifiedCount}
                        isUnlocked={encryptQuorum.isQuorumMet}
                      />

                      <div className="space-y-2">
                        <div className="flex items-center justify-between">
                          <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                            Custodian Credentials Configuration ({encryptQuorum.totalN} Quadrants)
                          </h3>
                          <span className="text-xs text-slate-500 font-mono">
                            Assign passphrases or key files per party
                          </span>
                        </div>

                        <CustodianGrid
                          custodians={encryptQuorum.custodians}
                          mode="encrypt_setup"
                          onCredentialSubmit={encryptQuorum.handleCredentialSubmit}
                          onUpdateSetup={encryptQuorum.handleUpdateSetup}
                        />
                      </div>

                      {/* Container Governance & Compliance Manifest */}
                      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3 backdrop-blur-md">
                        <div className="flex items-center justify-between">
                          <label className="flex items-center gap-2.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={enableManifest}
                              onChange={(e) => setEnableManifest(e.target.checked)}
                              className="h-4 w-4 rounded accent-cyan-500 cursor-pointer"
                            />
                            <span className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                              <Tag className="h-4 w-4 text-cyan-400" />
                              <span>Embed Governance & Compliance Manifest (Optional)</span>
                            </span>
                          </label>
                          <span className="text-[10px] font-mono text-cyan-300 bg-cyan-950/60 border border-cyan-800/40 px-2 py-0.5 rounded-md">
                            Provenance Passport
                          </span>
                        </div>

                        {enableManifest && (
                          <div className="space-y-3 pt-2 border-t border-slate-800 animate-in fade-in">
                            {/* Classification Selector */}
                            <div className="space-y-1.5">
                              <span className="block text-[11px] font-medium text-slate-300">
                                Security Classification Level
                              </span>
                              <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
                                {[
                                  {
                                    id: "TOP_SECRET",
                                    label: "Top Secret 🔴",
                                    border: "hover:border-rose-500",
                                    active: "bg-rose-500/20 text-rose-400 border-rose-500/50",
                                  },
                                  {
                                    id: "CONFIDENTIAL",
                                    label: "Confidential 🟠",
                                    border: "hover:border-amber-500",
                                    active: "bg-amber-500/20 text-amber-400 border-amber-500/50",
                                  },
                                  {
                                    id: "INTERNAL",
                                    label: "Internal 🔵",
                                    border: "hover:border-blue-500",
                                    active: "bg-blue-500/20 text-blue-400 border-blue-500/50",
                                  },
                                  {
                                    id: "RESTRICTED",
                                    label: "Restricted 🟣",
                                    border: "hover:border-purple-500",
                                    active: "bg-purple-500/20 text-purple-400 border-purple-500/50",
                                  },
                                  {
                                    id: "GENERAL",
                                    label: "General 🟢",
                                    border: "hover:border-emerald-500",
                                    active:
                                      "bg-emerald-500/20 text-emerald-400 border-emerald-500/50",
                                  },
                                ].map((lvl) => (
                                  <button
                                    key={lvl.id}
                                    type="button"
                                    onClick={() => setManifestClassification(lvl.id)}
                                    className={`px-2.5 py-1.5 rounded-xl text-xs font-semibold font-mono border transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none ${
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

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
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
                                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-cyan-500 focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                                />
                              </div>
                            </div>
                          </div>
                        )}
                      </div>

                      {/* Author Digital Signature (NIST FIPS 204 ML-DSA-65) */}
                      <div className="rounded-2xl border border-slate-800 bg-slate-900/60 p-4 space-y-3 backdrop-blur-md">
                        <div className="flex items-center justify-between">
                          <label className="flex items-center gap-2.5 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={enableAuthorSignature}
                              onChange={(e) => setEnableAuthorSignature(e.target.checked)}
                              className="h-4 w-4 rounded accent-indigo-600 cursor-pointer"
                            />
                            <span className="text-xs font-bold text-slate-100 flex items-center gap-1.5">
                              <ShieldCheck className="h-4 w-4 text-indigo-400" />
                              <span>Digitally Sign Container (NIST FIPS 204 ML-DSA-65)</span>
                            </span>
                          </label>
                          <span className="text-[10px] font-mono text-indigo-300 bg-indigo-950/60 border border-indigo-800/40 px-2 py-0.5 rounded-md">
                            Anti-Tamper & Origin Proof
                          </span>
                        </div>

                        {enableAuthorSignature && (
                          <div className="space-y-3 pt-1 border-t border-slate-800 animate-in fade-in">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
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
                                  className="w-full rounded-xl border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus-visible:ring-1 focus-visible:ring-indigo-500 focus-visible:outline-none"
                                />
                              </div>

                              <div className="space-y-1 flex flex-col justify-end">
                                <button
                                  type="button"
                                  onClick={handleGenerateAuthorKey}
                                  disabled={isGeneratingAuthorKey || !isCryptoReady}
                                  className="w-full inline-flex items-center justify-center gap-1.5 rounded-xl border border-indigo-500/40 bg-indigo-950/40 hover:bg-indigo-900/60 py-2 text-xs font-semibold text-indigo-300 transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-1 focus-visible:ring-indigo-500 focus-visible:outline-none"
                                >
                                  <RefreshCw
                                    className={cn(
                                      "h-3.5 w-3.5",
                                      (isGeneratingAuthorKey ||
                                        (!isCryptoReady &&
                                          capabilities.wasmStatus === "loading")) &&
                                        "animate-spin",
                                    )}
                                  />
                                  <span>
                                    {isGeneratingAuthorKey
                                      ? "Generating Key..."
                                      : !isCryptoReady && capabilities.wasmStatus === "loading"
                                        ? "Initializing WebAssembly Core..."
                                        : !isCryptoReady && capabilities.wasmStatus === "error"
                                          ? "WASM Core Unavailable"
                                          : "⚡ Generate 1-Click Signing Key"}
                                  </span>
                                </button>
                              </div>
                            </div>

                            {authorKeyError && (
                              <div
                                role="alert"
                                className="rounded-xl border border-rose-500/40 bg-rose-950/30 px-3 py-2 text-xs text-rose-200 flex items-center justify-between gap-2"
                              >
                                <div className="flex items-center gap-2 min-w-0">
                                  <AlertTriangle className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                                  <span className="font-mono break-words">{authorKeyError}</span>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setAuthorKeyError(null)}
                                  className="text-rose-400 hover:text-rose-200 underline font-semibold shrink-0 cursor-pointer"
                                >
                                  Dismiss
                                </button>
                              </div>
                            )}

                            <div className="space-y-1">
                              <div className="flex items-center justify-between text-[10px] text-slate-400 font-mono">
                                <label htmlFor="author-signing-key-input">
                                  ML-DSA-65 Private Signing Key (Base64 Seed)
                                </label>
                                {authorSigningKeyBase64 && (
                                  <StatusMessage
                                    as="span"
                                    className="text-emerald-400 flex items-center gap-1"
                                  >
                                    <ShieldCheck className="h-3 w-3" /> Key Loaded
                                  </StatusMessage>
                                )}
                              </div>
                              <input
                                id="author-signing-key-input"
                                type="password"
                                autoComplete="new-password"
                                data-lpignore="true"
                                value={authorSigningKeyBase64}
                                onChange={(e) => setAuthorSigningKeyBase64(e.target.value)}
                                placeholder="Paste 32-byte Base64 ML-DSA Seed or click generate above..."
                                className="w-full rounded-xl border border-slate-700/80 bg-slate-950 px-3 py-1.5 text-xs text-slate-200 font-mono focus:border-indigo-500 focus-visible:ring-1 focus-visible:ring-indigo-500 focus-visible:outline-none"
                              />
                            </div>
                          </div>
                        )}
                      </div>

                      <div className="pt-2">
                        <button
                          type="button"
                          disabled={!isCryptoReady}
                          onClick={handleStartEncryption}
                          className="w-full inline-flex items-center justify-center gap-2.5 rounded-2xl bg-gradient-to-r from-cyan-600 to-teal-500 hover:from-cyan-500 hover:to-teal-400 py-4 text-sm font-bold text-white shadow-[0_0_30px_rgba(6,182,212,0.25)] transition-all disabled:opacity-60 disabled:cursor-not-allowed disabled:from-slate-800 disabled:to-slate-800 disabled:text-slate-400 disabled:shadow-none disabled:border disabled:border-slate-700/80 cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
                        >
                          {!isCryptoReady && capabilities.wasmStatus === "loading" ? (
                            <RefreshCw className="h-4 w-4 animate-spin" />
                          ) : (
                            <Lock className="h-4 w-4" />
                          )}
                          <span>
                            {!isCryptoReady && capabilities.wasmStatus === "loading"
                              ? "Initializing WebAssembly Core..."
                              : !isCryptoReady && capabilities.wasmStatus === "error"
                                ? "WebAssembly Core Unavailable — Retry Above to Encrypt"
                                : "Start Zero-Trust Dual-Control Encryption"}
                          </span>
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}
          </TabPanel>

          {/* 2. DECRYPT TAB */}
          <TabPanel value="decrypt" className="focus:outline-none">
            {!job.isRunning &&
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

                      <div className="space-y-3">
                        <div className="flex items-center justify-between">
                          <h3 className="text-xs font-semibold text-slate-300 uppercase tracking-wider">
                            Custodian Quorum Authorization
                          </h3>
                          <span className="text-xs text-slate-400 font-mono">
                            Submit {decryptQuorum.thresholdK} of {decryptQuorum.totalN} credentials
                            to unlock
                          </span>
                        </div>

                        {hasKeyfileCustodians(decryptQuorum.custodians) && (
                          <BulkKeyfileDropzone
                            onPathsSelected={handleBulkKeyfilePaths}
                            onFilesSelected={handleBulkKeyfileFiles}
                            summary={bulkDropSummary}
                            isProcessing={isProcessingBulkDrop}
                          />
                        )}

                        <CustodianGrid
                          custodians={decryptQuorum.custodians}
                          mode="decrypt_unlock"
                          resetKey={decryptQuorum.resetKey}
                          onCredentialSubmit={decryptQuorum.handleCredentialSubmit}
                          onClearStagedPinKeyFile={decryptQuorum.handleClearStagedPinKeyFile}
                          onAirGapClick={(id) => {
                            const c = containerMetadata?.custodians.find(
                              (x) => x.custodian_id === id,
                            );
                            if (c) setAirGapModalCustodian(c);
                          }}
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
                              authType: airGapModalCustodian.auth_type,
                              preserveAuthType: true,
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

                      <div className="pt-2">
                        <button
                          type="button"
                          disabled={
                            !decryptQuorum.isQuorumMet ||
                            !isCryptoReady ||
                            isDecryptSignatureInvalid
                          }
                          onClick={handleStartDecryption}
                          className="w-full inline-flex items-center justify-center gap-2.5 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 py-4 text-sm font-bold text-white shadow-[0_0_30px_rgba(16,185,129,0.25)] transition-all disabled:opacity-40 disabled:cursor-not-allowed disabled:pointer-events-none cursor-pointer focus-visible:ring-2 focus-visible:ring-emerald-500 focus-visible:outline-none"
                        >
                          {!isCryptoReady && capabilities.wasmStatus === "loading" ? (
                            <>
                              <RefreshCw className="h-4 w-4 animate-spin" aria-hidden="true" />
                              <span>Initializing WebAssembly Core...</span>
                            </>
                          ) : !isCryptoReady && capabilities.wasmStatus === "error" ? (
                            <>
                              <Unlock className="h-4 w-4" aria-hidden="true" />
                              <span>WebAssembly Core Unavailable — Retry Above to Decrypt</span>
                            </>
                          ) : isDecryptSignatureInvalid ? (
                            <>
                              <AlertTriangle className="h-4 w-4" aria-hidden="true" />
                              <span>Decryption Blocked — Invalid Author Signature</span>
                            </>
                          ) : (
                            <>
                              <Unlock className="h-4 w-4" aria-hidden="true" />
                              <span>Reconstruct Key & Decrypt File</span>
                            </>
                          )}
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}
          </TabPanel>

          {/* 3. KEY TOOLS & ESCROW TAB */}
          <TabPanel value="keytools" className="focus:outline-none">
            {!job.isRunning && <KeyEscrowView />}
          </TabPanel>

          {/* 4. ACTIVITY & AUDIT HISTORY TAB */}
          <TabPanel value="history" className="focus:outline-none">
            {!job.isRunning && <AuditHistoryView />}
          </TabPanel>

          {/* 5. SETTINGS & EMAIL DISPATCH TAB */}
          {!job.isRunning && activeTab === "settings" && <SettingsTab />}
        </main>
      </Tabs>
    </div>
  );
};
