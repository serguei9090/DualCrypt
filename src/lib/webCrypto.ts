import type { ContainerHeaderInfo, ExportedShare } from "../types/container";
import type {
  DecryptResponse,
  EncryptResponse,
  ProgressPayload,
  StartDecryptRequest,
  StartEncryptRequest,
} from "../types/ipc";
import { setWasmRuntimeState } from "./capabilities";
import type { KeyFileParseResult, PqcKeypair } from "./tauri";
import { buildZipArchive, type ZipEntryInput } from "./zipArchive";

export class CryptoCancelledError extends Error {
  constructor(message = "Operation cancelled.") {
    super(message);
    this.name = "CryptoCancelledError";
  }
}

interface WorkerSuccessResponse<T> {
  id: number;
  ok: true;
  result: T;
}

interface WorkerErrorResponse {
  id: number;
  ok: false;
  error: string;
}

type WorkerResponse<T> = WorkerSuccessResponse<T> | WorkerErrorResponse;

interface PendingWorkerRequest<T = unknown> {
  resolve: (value: T) => void;
  reject: (reason: Error) => void;
}

class ManagedWasmWorker {
  private worker: Worker | null = null;
  private nextId = 1;
  private pending = new Map<number, PendingWorkerRequest>();

  private ensureWorker(): Worker {
    if (this.worker) return this.worker;
    if (typeof Worker === "undefined") {
      const msg = "Web Workers are not supported in this browser; WASM crypto engine unavailable.";
      setWasmRuntimeState("error", msg);
      throw new Error(msg);
    }

    const worker = new Worker(new URL("../workers/cryptoWorker.ts", import.meta.url), {
      type: "module",
    });

    worker.onmessage = (event: MessageEvent<WorkerResponse<unknown>>) => {
      const msg = event.data;
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (msg.ok) {
        entry.resolve(msg.result);
      } else {
        entry.reject(new Error(msg.error || "WebAssembly cryptographic operation failed."));
      }
    };

    worker.onerror = (event: ErrorEvent) => {
      const errMsg =
        event.message || "WebAssembly crypto worker failed to load or crashed unexpectedly.";
      setWasmRuntimeState("error", errMsg);
      this.rejectAll(new Error(errMsg));
      this.dispose();
    };

    worker.onmessageerror = () => {
      const errMsg = "Failed to deserialize message from WebAssembly crypto worker.";
      this.rejectAll(new Error(errMsg));
    };

    this.worker = worker;
    return worker;
  }

  private rejectAll(err: Error): void {
    for (const [, entry] of this.pending) {
      entry.reject(err);
    }
    this.pending.clear();
  }

  public call<T>(payload: Record<string, unknown>, transfer?: Transferable[]): Promise<T> {
    const worker = this.ensureWorker();
    const id = this.nextId++;
    return new Promise<T>((resolve, reject) => {
      this.pending.set(id, {
        resolve: resolve as (value: unknown) => void,
        reject,
      });
      try {
        worker.postMessage({ ...payload, id }, transfer ?? []);
      } catch (err) {
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  public terminateWithError(err: Error): void {
    this.rejectAll(err);
    this.dispose();
  }

  public dispose(): void {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
  }
}

const utilityWorker = new ManagedWasmWorker();
let activeJobWorker: ManagedWasmWorker | null = null;
let activeJobId: string | null = null;
let runtimeInitPromise: Promise<void> | null = null;

/**
 * Eagerly initializes the Rust WASM crypto worker and updates the runtime capability registry.
 */
export async function initWebCryptoRuntime(): Promise<void> {
  if (runtimeInitPromise) return runtimeInitPromise;
  setWasmRuntimeState("loading");
  runtimeInitPromise = utilityWorker
    .call<{ ready: boolean }>({ op: "init" })
    .then(() => {
      setWasmRuntimeState("ready");
    })
    .catch((err) => {
      const message = err instanceof Error ? err.message : String(err);
      setWasmRuntimeState("error", message);
      runtimeInitPromise = null;
      throw err;
    });
  return runtimeInitPromise;
}

async function ensureWasmReady(): Promise<void> {
  try {
    await initWebCryptoRuntime();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(
      `DualCrypt WebAssembly crypto core is unavailable: ${message}. Refusing to fall back to weaker JavaScript cryptography.`,
    );
  }
}

/**
 * Terminates any active browser encryption/decryption Web Worker immediately.
 */
export function cancelWebCryptoJob(jobId?: string): void {
  if (!activeJobWorker) return;
  if (jobId && activeJobId && activeJobId !== jobId) return;
  const workerToKill = activeJobWorker;
  activeJobWorker = null;
  activeJobId = null;
  workerToKill.terminateWithError(new CryptoCancelledError("Operation cancelled."));
}

export async function generateWebPqcKeypair(): Promise<PqcKeypair> {
  await ensureWasmReady();
  return await utilityWorker.call<PqcKeypair>({ op: "generate_pqc_keypair" });
}

export async function generateWebMlDsaKeypair(): Promise<PqcKeypair> {
  await ensureWasmReady();
  return await utilityWorker.call<PqcKeypair>({ op: "generate_ml_dsa_keypair" });
}

export async function inspectWebDenc(dencBytes: Uint8Array): Promise<ContainerHeaderInfo> {
  if (!dencBytes || dencBytes.length < 8) {
    throw new Error("File too small to be a valid .denc container.");
  }
  await ensureWasmReady();
  const copy = new Uint8Array(dencBytes);
  return await utilityWorker.call<ContainerHeaderInfo>({ op: "inspect_denc", bytes: copy }, [
    copy.buffer,
  ]);
}

export async function executeWebEncryption(
  request: StartEncryptRequest,
  onProgress: (payload: ProgressPayload) => void,
): Promise<EncryptResponse> {
  const payloadBytes = request.file_bytes;
  if (!payloadBytes) {
    throw new Error("No binary file payload provided for browser encryption.");
  }
  await ensureWasmReady();

  // Terminate any stale job worker before starting a new one
  cancelWebCryptoJob();

  const jobId = request.job_id?.trim() || "encrypt-job";
  const jobWorker = new ManagedWasmWorker();
  activeJobWorker = jobWorker;
  activeJobId = jobId;

  const totalBytes = payloadBytes.length;
  const startTime = performance.now();

  onProgress({
    job_id: jobId,
    bytes_processed: 0,
    total_bytes: Math.max(totalBytes, 1),
    percentage: 10,
    throughput_bytes_per_sec: 0,
    eta_seconds: 0,
    phase: "WASM Rust Core: Deriving Keys & Splitting Shares",
  });

  const isTar = isTarArchiveWeb(payloadBytes);
  const manifest = request.manifest
    ? {
        ...request.manifest,
        is_directory: request.manifest.is_directory ?? (isTar || undefined),
      }
    : isTar
      ? {
          classification: "UNCLASSIFIED",
          created_at_utc: Math.floor(Date.now() / 1000),
          original_filename: request.input_path,
          is_directory: true,
        }
      : undefined;

  const paramsJson = JSON.stringify({
    cipher: request.cipher === "xchacha20-poly1305" ? "XChaCha20Poly1305" : "Aes256Gcm",
    threshold_k: request.threshold_k,
    total_n: request.total_n,
    chunk_size: 65536,
    custodians: request.custodians.map((c) => ({
      custodian_id: c.custodian_id,
      label: c.label,
      auth_type:
        c.auth_type === "postquantum" || c.auth_type === "pqc"
          ? "PostQuantum"
          : c.auth_type === "passphrase"
            ? "Passphrase"
            : c.auth_type === "otp"
              ? "OtpChallenge"
              : "KeyFile",
      passphrase: c.passphrase,
      public_key_base64: c.public_key_base64,
    })),
    author_signing_key_base64: request.author_signing_key_base64,
    author_label: request.author_label,
    manifest,
  });

  const payloadCopy = new Uint8Array(payloadBytes);

  try {
    const result = await jobWorker.call<{
      encrypted_bytes: Uint8Array;
      exported_shares: ExportedShare[];
      author_signature_block?: import("../types/container").DencSignatureBlock;
    }>({ op: "encrypt_payload", payloadBytes: payloadCopy, paramsJson }, [payloadCopy.buffer]);

    const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.001);
    const throughput = Math.round(totalBytes / elapsedSec);

    if (activeJobWorker === jobWorker) {
      onProgress({
        job_id: jobId,
        bytes_processed: totalBytes,
        total_bytes: Math.max(totalBytes, 1),
        percentage: 100,
        throughput_bytes_per_sec: throughput,
        eta_seconds: 0,
        phase: "Finalized Authenticated .denc Container",
      });
    }

    return {
      job_id: jobId,
      bytes_encrypted: totalBytes,
      exported_shares: result.exported_shares || [],
      author_signature_block: result.author_signature_block,
      encrypted_bytes: new Uint8Array(result.encrypted_bytes),
    };
  } finally {
    if (activeJobWorker === jobWorker) {
      activeJobWorker = null;
      activeJobId = null;
    }
    jobWorker.dispose();
  }
}

export interface NormalizedWebDecryptCredential {
  custodian_id: number;
  passphrase?: string;
  direct_share?: { id: number; data: number[] };
  pqc_private_key_base64?: string;
}

/**
 * Normalizes browser decryption credentials and enforces that any direct share's
 * embedded `share.id` matches its declared `custodian_id`.
 */
export function normalizeWebDecryptCredentials(
  credentials: StartDecryptRequest["credentials"],
): NormalizedWebDecryptCredential[] {
  return credentials.map((c) => {
    let directShare: { id: number; data: number[] } | undefined;
    if (c.share_data_json) {
      const parsed = JSON.parse(c.share_data_json);
      if (parsed && typeof parsed.id === "number" && Array.isArray(parsed.data)) {
        directShare = { id: parsed.id, data: parsed.data };
      } else if (
        parsed?.share &&
        typeof parsed.share.id === "number" &&
        Array.isArray(parsed.share.data)
      ) {
        directShare = { id: parsed.share.id, data: parsed.share.data };
      }
    }

    if (directShare && directShare.id !== c.custodian_id) {
      throw new Error(
        `Custodian ID mismatch: credential specifies custodian ${c.custodian_id}, but share belongs to custodian ${directShare.id}`,
      );
    }

    return {
      custodian_id: c.custodian_id,
      passphrase: c.passphrase,
      direct_share: directShare,
      pqc_private_key_base64: c.pqc_private_key_base64,
    };
  });
}

/**
 * Executes container decryption in browser mode via the Rust WASM engine.
 *
 * Dead Man's Quorum timelocks (`manifest.custodian_timelocks`) and embedded
 * `share.id` bindings are enforced inside `denc-wasm` (via `denc_core::validate_timelocks`)
 * using the current UTC timestamp. Note that client-side UTC clock checks are advisory
 * against an adversary who controls the local OS or browser clock.
 */
export async function executeWebDecryption(
  request: StartDecryptRequest,
  onProgress: (payload: ProgressPayload) => void,
): Promise<DecryptResponse> {
  const dencBytes = request.file_bytes;
  if (!dencBytes || dencBytes.length < 12) {
    throw new Error("No binary .denc file payload provided for decryption.");
  }

  const normalizedCredentials = normalizeWebDecryptCredentials(request.credentials);

  await ensureWasmReady();

  cancelWebCryptoJob();

  const jobId = request.job_id?.trim() || "decrypt-job";
  const jobWorker = new ManagedWasmWorker();
  activeJobWorker = jobWorker;
  activeJobId = jobId;

  const startTime = performance.now();

  onProgress({
    job_id: jobId,
    bytes_processed: 0,
    total_bytes: dencBytes.length,
    percentage: 15,
    throughput_bytes_per_sec: 0,
    eta_seconds: 0,
    phase: "WASM Rust Core: Reconstructing Quorum & Verifying AEAD",
  });

  const credsJson = JSON.stringify(normalizedCredentials);
  const dencCopy = new Uint8Array(dencBytes);

  try {
    const decBytes = await jobWorker.call<Uint8Array>(
      { op: "decrypt_payload", dencBytes: dencCopy, credsJson },
      [dencCopy.buffer],
    );

    const elapsedSec = Math.max((performance.now() - startTime) / 1000, 0.001);
    const throughput = Math.round(dencBytes.length / elapsedSec);

    if (activeJobWorker === jobWorker) {
      onProgress({
        job_id: jobId,
        bytes_processed: dencBytes.length,
        total_bytes: dencBytes.length,
        percentage: 100,
        throughput_bytes_per_sec: throughput,
        eta_seconds: 0,
        phase: "Decryption Complete & AEAD Tags Verified",
      });
    }

    return {
      job_id: jobId,
      bytes_decrypted: decBytes.length,
      decrypted_bytes: new Uint8Array(decBytes),
    };
  } finally {
    if (activeJobWorker === jobWorker) {
      activeJobWorker = null;
      activeJobId = null;
    }
    jobWorker.dispose();
  }
}

export interface CreateWebKeyFileParams {
  share?: { id: number; data: number[] };
  pqcPublicKeyBase64?: string;
  pqcPrivateKeyBase64?: string;
  custodianId?: number;
  label?: string;
  algorithm?: string;
  pin?: string;
}

/**
 * Produces real JSON keyfile content (.dkey, .pqc, .dsa, or .pqc.pub), using Rust WASM
 * Argon2id + AES-256-GCM encryption whenever a PIN is supplied.
 */
export async function createWebKeyFileContent(params: CreateWebKeyFileParams): Promise<string> {
  const pin = params.pin?.trim() || undefined;
  const cid = params.custodianId ?? 1;
  const label = params.label || `Custodian ${cid}`;
  const algorithm = params.algorithm || "NIST-FIPS-203-ML-KEM-768";

  if (params.pqcPrivateKeyBase64) {
    await ensureWasmReady();
    return await utilityWorker.call<string>({
      op: "encrypt_pqc_keyfile",
      publicKeyBase64: params.pqcPublicKeyBase64 || "",
      privateKeyBase64: params.pqcPrivateKeyBase64,
      custodianId: cid,
      label,
      algorithm,
      pin,
    });
  }

  if (params.pqcPublicKeyBase64) {
    return JSON.stringify(
      {
        algorithm,
        type: "public_key",
        custodian_id: cid,
        label,
        public_key_base64: params.pqcPublicKeyBase64,
      },
      null,
      2,
    );
  }

  if (params.share) {
    await ensureWasmReady();
    return await utilityWorker.call<string>({
      op: "encrypt_share_keyfile",
      shareJson: JSON.stringify(params.share),
      pin,
    });
  }

  throw new Error("No key share or post-quantum key material provided for export.");
}

/**
 * Generates a real PKZIP (.zip) archive in browser mode containing PIN-encrypted (when PIN set)
 * custodian keyfiles (.dkey / .pqc / .pqc.pub) and RECOVERY_INSTRUCTIONS.txt.
 */
export async function createWebKeyFilesZip(
  shares: ExportedShare[],
  pins?: Record<number, string>,
): Promise<Uint8Array> {
  const entries: ZipEntryInput[] = [];

  for (const s of shares) {
    const sanitizedLabel = s.label.replace(/[^a-zA-Z0-9_]/g, "_");
    const pin = pins?.[s.custodian_id]?.trim() || undefined;
    const isPqc = s.auth_type === "pqc" || !!s.pqc_private_key_base64;

    if (isPqc && s.pqc_private_key_base64) {
      const privJson = await createWebKeyFileContent({
        pqcPublicKeyBase64: s.pqc_public_key_base64,
        pqcPrivateKeyBase64: s.pqc_private_key_base64,
        custodianId: s.custodian_id,
        label: s.label,
        algorithm: "NIST-FIPS-203-ML-KEM-768",
        pin,
      });
      entries.push({
        name: `custodian_${s.custodian_id}_${sanitizedLabel}.pqc`,
        data: privJson,
      });

      if (s.pqc_public_key_base64) {
        const pubJson = await createWebKeyFileContent({
          pqcPublicKeyBase64: s.pqc_public_key_base64,
          custodianId: s.custodian_id,
          label: s.label,
          algorithm: "NIST-FIPS-203-ML-KEM-768",
        });
        entries.push({
          name: `custodian_${s.custodian_id}_${sanitizedLabel}.pqc.pub`,
          data: pubJson,
        });
      }
    } else if (s.share) {
      const shareJson = await createWebKeyFileContent({
        share: s.share,
        custodianId: s.custodian_id,
        label: s.label,
        pin,
      });
      entries.push({
        name: `custodian_${s.custodian_id}_${sanitizedLabel}.dkey`,
        data: shareJson,
      });
    }
  }

  const recoveryInstructions = [
    "DualCrypt Key Share Archive — Recovery Instructions",
    "===================================================",
    `Total Custodian Key Slots: ${shares.length}`,
    `Generated UTC: ${new Date().toISOString()}`,
    "",
    "FILE FORMATS:",
    "- .dkey     : Shamir Secret Sharing (SSS) key share (Argon2id + AES-256-GCM encrypted if PIN set)",
    "- .pqc      : NIST FIPS 203 ML-KEM-768 Post-Quantum Private Key (Secret — distribute individually)",
    "- .pqc.pub  : NIST FIPS 203 ML-KEM-768 Public Key (Shareable for future encryptions)",
    "",
    "SECURITY & RECOVERY STEPS:",
    "1. Distribute each custodian's .dkey or .pqc file over separate secure channels.",
    "2. Do NOT store all custodian key files together on the same workstation or cloud bucket.",
    "3. If PIN protection was configured during export, communicate the PIN out-of-band.",
    "4. To recover the encrypted payload, open DualCrypt (Desktop, CLI, or WebAssembly Client),",
    "   load the .denc container, and supply the required quorum (k-of-n) of custodian keys.",
    "",
  ].join("\n");

  entries.push({
    name: "RECOVERY_INSTRUCTIONS.txt",
    data: recoveryInstructions,
  });

  return buildZipArchive(entries);
}

/**
 * Parses and optionally PIN-decrypts key files (.pqc, .dsa, .dkey) via the Rust WASM engine.
 */
export async function parseWebKeyFileContent(
  content: string,
  pin?: string,
): Promise<KeyFileParseResult> {
  await ensureWasmReady();
  return await utilityWorker.call<KeyFileParseResult>({
    op: "parse_keyfile",
    content: content.trim(),
    pin: pin?.trim() || undefined,
  });
}

export interface TarEntry {
  name: string;
  data: Uint8Array;
  mtime?: number;
}

function sanitizeTarEntryName(rawName: string): string {
  return rawName
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..")
    .join("/");
}

function splitUstarPath(
  normalizedPath: string,
  encoder: TextEncoder,
): { nameBytes: Uint8Array; prefixBytes: Uint8Array } {
  const fullBytes = encoder.encode(normalizedPath);
  if (fullBytes.length <= 100) {
    return { nameBytes: fullBytes, prefixBytes: new Uint8Array(0) };
  }

  // Split at a `/` boundary so prefix <= 155 bytes and name <= 100 bytes (POSIX USTAR)
  let splitIdx = -1;
  for (let i = normalizedPath.length - 1; i > 0; i--) {
    if (normalizedPath[i] === "/") {
      const prefixCandidate = encoder.encode(normalizedPath.slice(0, i));
      const nameCandidate = encoder.encode(normalizedPath.slice(i + 1));
      if (prefixCandidate.length <= 155 && nameCandidate.length <= 100) {
        splitIdx = i;
        break;
      }
    }
  }

  if (splitIdx > 0) {
    return {
      prefixBytes: encoder.encode(normalizedPath.slice(0, splitIdx)),
      nameBytes: encoder.encode(normalizedPath.slice(splitIdx + 1)),
    };
  }

  return {
    prefixBytes: new Uint8Array(0),
    nameBytes: fullBytes.subarray(0, 100),
  };
}

/// Package multiple files with relative paths into a standard POSIX TAR byte archive in browser
export function packTarWeb(entries: TarEntry[]): Uint8Array {
  let totalBlocks = 0;
  for (const entry of entries) {
    const dataBlocks = Math.ceil(entry.data.length / 512);
    totalBlocks += 1 + dataBlocks;
  }
  totalBlocks += 2; // End of archive (2 zero blocks)
  const buffer = new Uint8Array(totalBlocks * 512);
  let offset = 0;
  const encoder = new TextEncoder();

  for (const entry of entries) {
    const header = buffer.subarray(offset, offset + 512);

    // Normalized relative file name (0..100) + optional USTAR prefix (345..500)
    const safeName = sanitizeTarEntryName(entry.name) || "file";
    const { nameBytes, prefixBytes } = splitUstarPath(safeName, encoder);
    header.set(nameBytes.subarray(0, Math.min(100, nameBytes.length)), 0);
    if (prefixBytes.length > 0) {
      header.set(prefixBytes.subarray(0, Math.min(155, prefixBytes.length)), 345);
    }

    // File mode (100..108) e.g. "0000644\0"
    header.set(encoder.encode("0000644\0"), 100);

    // UID / GID (108..124)
    header.set(encoder.encode("0000000\x0000\0"), 108);

    // File size (124..136) in octal
    const sizeOctal = `${entry.data.length.toString(8).padStart(11, "0")} `;
    header.set(encoder.encode(sizeOctal), 124);

    // MTime (136..148) in octal
    const mtime = Math.floor((entry.mtime || Date.now()) / 1000);
    const mtimeOctal = `${mtime.toString(8).padStart(11, "0")} `;
    header.set(encoder.encode(mtimeOctal), 136);

    // Checksum placeholder (8 spaces: 148..156)
    header.fill(32, 148, 156);

    // Typeflag (156) '0' for normal file
    header[156] = 48; // '0'

    // Magic (257..263) "ustar\0"
    header.set(encoder.encode("ustar\0"), 257);
    // Version (263..265) "00"
    header.set(encoder.encode("00"), 263);

    // Calculate checksum
    let checksum = 0;
    for (let i = 0; i < 512; i++) {
      checksum += header[i];
    }
    const checksumOctal = `${checksum.toString(8).padStart(6, "0")}\0 `;
    header.set(encoder.encode(checksumOctal), 148);

    offset += 512;

    // Write file data
    buffer.set(entry.data, offset);
    offset += Math.ceil(entry.data.length / 512) * 512;
  }

  return buffer;
}

/// Unpacks a TAR byte stream into separate files in browser
export function unpackTarWeb(tarBytes: Uint8Array): TarEntry[] {
  const entries: TarEntry[] = [];
  let offset = 0;
  const decoder = new TextDecoder();

  while (offset + 512 <= tarBytes.length) {
    const header = tarBytes.subarray(offset, offset + 512);
    let isZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        isZero = false;
        break;
      }
    }
    if (isZero) break;

    let nameEnd = 0;
    while (nameEnd < 100 && header[nameEnd] !== 0) nameEnd++;
    const rawName = decoder.decode(header.subarray(0, nameEnd)).trim();
    let prefixEnd = 345;
    while (prefixEnd < 500 && header[prefixEnd] !== 0) prefixEnd++;
    const prefix = decoder.decode(header.subarray(345, prefixEnd)).trim();
    const name = prefix ? `${prefix}/${rawName}` : rawName;
    if (!name) break;

    let sizeStr = "";
    for (let i = 124; i < 136; i++) {
      if (header[i] >= 48 && header[i] <= 55) {
        sizeStr += String.fromCharCode(header[i]);
      }
    }
    const size = sizeStr ? Number.parseInt(sizeStr, 8) : 0;
    const typeflag = header[156];

    offset += 512;
    if (typeflag === 48 || typeflag === 0) {
      const data = tarBytes.slice(offset, offset + size);
      entries.push({ name, data });
    }
    offset += Math.ceil(size / 512) * 512;
  }

  return entries;
}

/// Check if a byte array contains a valid standard TAR archive header
export function isTarArchiveWeb(bytes: Uint8Array): boolean {
  if (!bytes || bytes.length < 512) return false;
  const magic = new TextDecoder().decode(bytes.subarray(257, 262));
  return magic === "ustar";
}
