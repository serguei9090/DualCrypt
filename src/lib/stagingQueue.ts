import type { TarEntry } from "./webCrypto";

/**
 * Browser memory warning threshold (256 MiB) before in-memory TAR packing and WASM encryption.
 */
export const BROWSER_SAFE_STAGING_LIMIT_BYTES = 256 * 1024 * 1024;

export interface StagedFolderFile {
  file: File;
  relativePath: string;
}

export interface StagedItem {
  /** Deterministic deduplication key (normalized OS path on Tauri, or metadata/path key on Web). */
  id: string;
  kind: "file" | "folder";
  /** Full filesystem path on desktop Tauri, or relative/display path on web. */
  path: string;
  /** Display basename (e.g. `report.pdf` or `Q4_tax_receipts`). */
  name: string;
  /** Total byte size (sum of contained files for folders). */
  size: number;
  /** Contained file count for folder items. */
  fileCount?: number;
  /** Original File handle for web loose files (deferred reading). */
  rawFile?: File;
  /** Recursive file list for web folders (deferred TAR packing until encryption starts). */
  folderFiles?: StagedFolderFile[];
}

/**
 * Normalizes a relative archive path to POSIX separators without leading slashes, `.`, or `..`.
 */
export function normalizeArchivePath(rawPath: string): string {
  const parts = rawPath
    .replace(/\\/g, "/")
    .split("/")
    .filter((segment) => segment.length > 0 && segment !== "." && segment !== "..");
  return parts.join("/");
}

/**
 * Deterministically disambiguates a root archive basename (e.g. `report (2).pdf`, `folder (2)`)
 * using case-insensitive collision detection.
 */
export function disambiguateArchiveName(
  rawName: string,
  isDir: boolean,
  usedLower: Set<string>,
): string {
  const cleaned = rawName
    .trim()
    .replace(/[/\\]/g, "_")
    .replace(/^\.+|\.+$/g, "");
  const base = cleaned || (isDir ? "folder" : "file");

  if (!usedLower.has(base.toLowerCase())) {
    usedLower.add(base.toLowerCase());
    return base;
  }

  let stem = base;
  let ext = "";
  if (!isDir) {
    const dotIdx = base.lastIndexOf(".");
    if (dotIdx > 0) {
      stem = base.slice(0, dotIdx);
      ext = base.slice(dotIdx);
    }
  }

  let counter = 2;
  while (true) {
    const candidate = `${stem} (${counter})${ext}`;
    if (!usedLower.has(candidate.toLowerCase())) {
      usedLower.add(candidate.toLowerCase());
      return candidate;
    }
    counter += 1;
  }
}

/**
 * Computes the deterministic archive entry root name for every staged item.
 */
export function computeArchiveNames(items: StagedItem[]): Map<string, string> {
  const usedLower = new Set<string>();
  const result = new Map<string, string>();
  for (const item of items) {
    const archiveName = disambiguateArchiveName(item.name, item.kind === "folder", usedLower);
    result.set(item.id, archiveName);
  }
  return result;
}

/**
 * Appends incoming items to the staging queue while deduplicating identical source keys.
 */
export function mergeStagedItems(existing: StagedItem[], incoming: StagedItem[]): StagedItem[] {
  if (incoming.length === 0) return existing;
  const seen = new Set(existing.map((item) => item.id));
  const merged = [...existing];
  for (const item of incoming) {
    if (!seen.has(item.id)) {
      seen.add(item.id);
      merged.push(item);
    }
  }
  return merged;
}

/**
 * Builds a deterministic deduplication ID for a browser File object.
 */
export function makeWebFileId(file: File, explicitPath?: string): string {
  if (explicitPath) return `file:${explicitPath}`;
  if (file.webkitRelativePath) return `file:${file.webkitRelativePath}`;
  return `file:${file.name}::${file.size}::${file.lastModified}`;
}

/**
 * Builds a deterministic deduplication ID for a browser Folder item.
 */
export function makeWebFolderId(name: string, fileCount: number, totalSize: number): string {
  return `folder:${name}::${fileCount}::${totalSize}`;
}

/**
 * Derives a sensible default bundle filename (ending with `.denc`) for multi-item staging.
 */
export function getDefaultBundleName(items: StagedItem[]): string {
  if (items.length === 0) return "encrypted_bundle.denc";
  if (items.length === 1) {
    const clean = items[0].name.replace(/\.denc$/i, "");
    return `${clean}.denc`;
  }
  const firstFolder = items.find((item) => item.kind === "folder");
  if (firstFolder) {
    const clean = firstFolder.name.replace(/[^a-zA-Z0-9._-]/g, "_").replace(/^_+|_+$/g, "");
    if (clean) return `${clean}_bundle.denc`;
  }
  return "dualcrypt_bundle.denc";
}

/**
 * Sanitizes an editable bundle filename into both a `.denc` container filename and its base stem.
 */
export function normalizeBundleFilename(
  rawInput: string,
  fallback = "dualcrypt_bundle",
): {
  containerFilename: string;
  baseName: string;
} {
  const trimmed = rawInput
    .trim()
    .replace(/[/\\:*?"<>|]/g, "_")
    .replace(/^\.+/, "");
  const withoutExt = trimmed.replace(/\.denc$/i, "").trim();
  const baseName = withoutExt || fallback;
  return {
    baseName,
    containerFilename: `${baseName}.denc`,
  };
}

export interface WebEncryptionPayload {
  bytes: Uint8Array;
  isArchive: boolean;
}

/**
 * Deferred browser payload builder:
 * - For a single regular file, reads raw bytes directly with NO TAR wrapping.
 * - For a folder or multiple staged items, packs all entries into a POSIX USTAR archive
 *   with normalized relative paths and deterministic duplicate basename disambiguation.
 */
export async function buildWebEncryptionPayload(
  items: StagedItem[],
): Promise<WebEncryptionPayload> {
  if (items.length === 0) {
    throw new Error("No files or folders staged for encryption.");
  }

  // Single regular file: raw encryption without TAR wrapping
  if (items.length === 1 && items[0].kind === "file" && items[0].rawFile) {
    const buffer = await items[0].rawFile.arrayBuffer();
    return {
      bytes: new Uint8Array(buffer),
      isArchive: false,
    };
  }

  // Single folder or multi-item bundle: deferred POSIX USTAR packing
  const archiveNames = computeArchiveNames(items);
  const entries: TarEntry[] = [];

  for (const item of items) {
    const rootName = archiveNames.get(item.id) || item.name;
    if (item.kind === "file" && item.rawFile) {
      const normalized = normalizeArchivePath(rootName);
      if (!normalized) continue;
      const buffer = await item.rawFile.arrayBuffer();
      entries.push({
        name: normalized,
        data: new Uint8Array(buffer),
        mtime: item.rawFile.lastModified,
      });
    } else if (item.kind === "folder" && item.folderFiles) {
      const originalFolderPrefix = `${item.name.replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")}/`;
      for (const child of item.folderFiles) {
        const cleanRel = normalizeArchivePath(child.relativePath);
        if (!cleanRel) continue;
        let finalPath: string;
        if (items.length === 1) {
          // Preserve single-folder relative paths directly inside archive
          finalPath = cleanRel;
        } else if (cleanRel.toLowerCase().startsWith(originalFolderPrefix.toLowerCase())) {
          finalPath = normalizeArchivePath(
            `${rootName}/${cleanRel.slice(originalFolderPrefix.length)}`,
          );
        } else {
          finalPath = normalizeArchivePath(`${rootName}/${cleanRel}`);
        }
        if (!finalPath) continue;
        const buffer = await child.file.arrayBuffer();
        entries.push({
          name: finalPath,
          data: new Uint8Array(buffer),
          mtime: child.file.lastModified,
        });
      }
    }
  }

  if (entries.length === 0) {
    throw new Error("No readable files found in staged items.");
  }

  const { packTarWeb } = await import("./webCrypto");
  return {
    bytes: packTarWeb(entries),
    isArchive: true,
  };
}
