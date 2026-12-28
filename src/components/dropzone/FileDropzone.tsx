import { open } from "@tauri-apps/plugin-dialog";
import {
  AlertTriangle,
  File as FileIcon,
  FilePlus,
  FileText,
  Folder,
  FolderOpen,
  FolderPlus,
  Loader2,
  Package,
  UploadCloud,
  X,
} from "lucide-react";
import type React from "react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  BROWSER_SAFE_STAGING_LIMIT_BYTES,
  computeArchiveNames,
  makeWebFileId,
  makeWebFolderId,
  type StagedFolderFile,
  type StagedItem,
} from "../../lib/stagingQueue";
import { inspectInputPaths, isTauriEnvironment } from "../../lib/tauri";
import { cn, formatBytes } from "../../lib/utils";

interface FileDropzoneProps {
  onFileSelected?: (path: string, name: string, size?: number, rawFile?: File) => void;
  selectedFileName?: string | null;
  selectedFileSize?: number | null;
  acceptDencOnly?: boolean;
  // Multi-item staging queue props (Encrypt mode)
  stagedItems?: StagedItem[];
  bundleName?: string;
  onBundleNameChange?: (name: string) => void;
  onItemsAdded?: (items: StagedItem[]) => void;
  onRemoveItem?: (id: string) => void;
  onClearItems?: () => void;
}

interface WebkitFileEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file: (success: (file: File) => void, error?: () => void) => void;
  createReader: () => {
    readEntries: (success: (entries: WebkitFileEntry[]) => void, error?: () => void) => void;
  };
}

interface FileWithPath extends File {
  path?: string;
}

async function scanEntryRecursive(
  entry: WebkitFileEntry | null | undefined,
  path = "",
): Promise<StagedFolderFile[]> {
  if (!entry) return [];
  if (entry.isFile) {
    return new Promise((resolve) => {
      entry.file(
        (f: File) => resolve([{ file: f, relativePath: path + f.name }]),
        () => resolve([]),
      );
    });
  }
  if (entry.isDirectory) {
    const dirReader = entry.createReader();
    const readAllEntries = async (): Promise<WebkitFileEntry[]> => {
      const all: WebkitFileEntry[] = [];
      let batch: WebkitFileEntry[];
      do {
        batch = await new Promise((resolve) => {
          dirReader.readEntries(resolve, () => resolve([]));
        });
        if (batch && batch.length > 0) all.push(...batch);
      } while (batch && batch.length > 0);
      return all;
    };

    const children = await readAllEntries();
    const results: StagedFolderFile[] = [];
    for (const child of children) {
      const childResults = await scanEntryRecursive(child, `${path + entry.name}/`);
      results.push(...childResults);
    }
    return results;
  }
  return [];
}

async function buildTauriStagedItems(paths: string[]): Promise<StagedItem[]> {
  if (paths.length === 0) return [];
  const inspected = await inspectInputPaths(paths);
  return inspected.map((info) => ({
    id: info.path,
    kind: info.is_directory ? "folder" : "file",
    path: info.path,
    name: info.name,
    size: info.size_bytes,
    fileCount: info.is_directory ? info.file_count : undefined,
  }));
}

export const FileDropzone: React.FC<FileDropzoneProps> = ({
  onFileSelected,
  selectedFileName,
  selectedFileSize,
  acceptDencOnly = false,
  stagedItems = [],
  bundleName = "",
  onBundleNameChange,
  onItemsAdded,
  onRemoveItem,
  onClearItems,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const [isScanningItems, setIsScanningItems] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const isMultiQueueMode = !acceptDencOnly && !!onItemsAdded;
  const totalStagedSize = useMemo(
    () => stagedItems.reduce((acc, item) => acc + (item.size || 0), 0),
    [stagedItems],
  );
  const archiveNames = useMemo(() => computeArchiveNames(stagedItems), [stagedItems]);
  const isBrowserMemoryWarning =
    isMultiQueueMode && !isTauriEnvironment() && totalStagedSize > BROWSER_SAFE_STAGING_LIMIT_BYTES;

  // Tauri v2 drag-and-drop listener
  useEffect(() => {
    if (!isTauriEnvironment()) return;
    let unlisten: (() => void) | undefined;
    import("@tauri-apps/api/webview")
      .then(({ getCurrentWebview }) => {
        return getCurrentWebview().onDragDropEvent(async (event) => {
          if (event.payload.type === "over" || event.payload.type === "enter") {
            setIsDragging(true);
          } else if (event.payload.type === "leave") {
            setIsDragging(false);
          } else if (event.payload.type === "drop") {
            setIsDragging(false);
            const paths = event.payload.paths;
            if (!paths || paths.length === 0) return;

            if (isMultiQueueMode && onItemsAdded) {
              setIsScanningItems(true);
              try {
                const items = await buildTauriStagedItems(paths);
                if (items.length > 0) {
                  onItemsAdded(items);
                }
              } finally {
                setIsScanningItems(false);
              }
            } else if (onFileSelected) {
              const droppedPath = paths[0];
              const name = droppedPath.split(/[\\/]/).pop() || droppedPath;
              onFileSelected(droppedPath, name);
            }
          }
        });
      })
      .then((fn) => {
        unlisten = fn;
      })
      .catch(() => {});

    return () => {
      if (unlisten) unlisten();
    };
  }, [isMultiQueueMode, onFileSelected, onItemsAdded]);

  const handlePickFile = async () => {
    if (isTauriEnvironment()) {
      const filters = acceptDencOnly
        ? [{ name: "DualCrypt Encrypted Container", extensions: ["denc"] }]
        : [{ name: "All Files", extensions: ["*"] }];

      const selected = await open({
        multiple: !acceptDencOnly,
        directory: false,
        filters,
      });

      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length === 0) return;

      if (isMultiQueueMode && onItemsAdded) {
        setIsScanningItems(true);
        try {
          const items = await buildTauriStagedItems(paths);
          if (items.length > 0) {
            onItemsAdded(items);
          }
        } finally {
          setIsScanningItems(false);
        }
      } else if (onFileSelected) {
        const first = paths[0];
        const name = first.split(/[\\/]/).pop() || first;
        onFileSelected(first, name);
      }
    } else {
      fileInputRef.current?.click();
    }
  };

  const handlePickFolder = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (isTauriEnvironment()) {
      const selected = await open({
        multiple: !acceptDencOnly,
        directory: true,
      });

      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length === 0) return;

      if (isMultiQueueMode && onItemsAdded) {
        setIsScanningItems(true);
        try {
          const items = await buildTauriStagedItems(paths);
          if (items.length > 0) {
            onItemsAdded(items);
          }
        } finally {
          setIsScanningItems(false);
        }
      } else if (onFileSelected) {
        const first = paths[0];
        const name = first.split(/[\\/]/).pop() || first;
        onFileSelected(first, `📁 ${name} (Folder Archive)`);
      }
    } else {
      const input = document.createElement("input");
      input.type = "file";
      input.webkitdirectory = true;
      input.onchange = async (ev) => {
        const fileList = (ev.target as HTMLInputElement).files;
        if (!fileList || fileList.length === 0) return;

        const folderName = fileList[0].webkitRelativePath?.split("/")[0] || "Folder_Archive";
        const files: StagedFolderFile[] = [];
        let totalSize = 0;
        for (let i = 0; i < fileList.length; i++) {
          const f = fileList[i];
          totalSize += f.size;
          files.push({
            file: f,
            relativePath: f.webkitRelativePath || `${folderName}/${f.name}`,
          });
        }

        if (isMultiQueueMode && onItemsAdded) {
          // Defer TAR packing until encryption starts to keep staging instant
          onItemsAdded([
            {
              id: makeWebFolderId(folderName, files.length, totalSize),
              kind: "folder",
              path: folderName,
              name: folderName,
              size: totalSize,
              fileCount: files.length,
              folderFiles: files,
            },
          ]);
        }
      };
      input.click();
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    setIsDragging(false);

    // Synchronously snapshot DataTransfer items and files BEFORE any await
    const droppedFiles = e.dataTransfer.files
      ? (Array.from(e.dataTransfer.files) as FileWithPath[])
      : [];
    const rawItems = e.dataTransfer.items ? Array.from(e.dataTransfer.items) : [];
    const webkitEntries = rawItems
      .map((item) =>
        (
          item as unknown as { webkitGetAsEntry?: () => WebkitFileEntry | null }
        ).webkitGetAsEntry?.(),
      )
      .filter((entry): entry is WebkitFileEntry => Boolean(entry));

    // Decrypt mode: strictly single-file
    if (!isMultiQueueMode) {
      if (droppedFiles.length > 0 && onFileSelected) {
        const file = droppedFiles[0];
        const path = file.path || file.name;
        onFileSelected(path, file.name, file.size, file);
      }
      return;
    }

    if (!onItemsAdded) return;

    // 1. Tauri dropped filesystem paths
    const tauriPaths = droppedFiles
      .map((f) => f.path)
      .filter((p): p is string => typeof p === "string" && p.length > 0);
    if (isTauriEnvironment() && tauriPaths.length > 0) {
      setIsScanningItems(true);
      try {
        const items = await buildTauriStagedItems(tauriPaths);
        if (items.length > 0) {
          onItemsAdded(items);
        }
      } finally {
        setIsScanningItems(false);
      }
      return;
    }

    // 2. Web drag-and-drop via DataTransferItemList (supports mixed loose files + folders)
    if (webkitEntries.length > 0) {
      setIsScanningItems(true);
      try {
        const staged: StagedItem[] = [];
        for (const entry of webkitEntries) {
          if (entry.isDirectory) {
            const folderName = entry.name || "Folder_Archive";
            const scannedFiles = await scanEntryRecursive(entry, "");
            const folderSize = scannedFiles.reduce((acc, f) => acc + f.file.size, 0);
            staged.push({
              id: makeWebFolderId(folderName, scannedFiles.length, folderSize),
              kind: "folder",
              path: folderName,
              name: folderName,
              size: folderSize,
              fileCount: scannedFiles.length,
              folderFiles: scannedFiles,
            });
          } else if (entry.isFile) {
            const fileObj = await new Promise<File | null>((resolve) => {
              entry.file(
                (f) => resolve(f),
                () => resolve(null),
              );
            });
            if (fileObj) {
              staged.push({
                id: makeWebFileId(fileObj),
                kind: "file",
                path: fileObj.name,
                name: fileObj.name,
                size: fileObj.size,
                rawFile: fileObj,
              });
            }
          }
        }
        if (staged.length > 0) {
          onItemsAdded(staged);
          return;
        }
      } finally {
        setIsScanningItems(false);
      }
    }

    // 3. Fallback to all files in DataTransfer.files
    if (droppedFiles.length > 0) {
      const staged: StagedItem[] = droppedFiles.map((file) => ({
        id: makeWebFileId(file, file.path),
        kind: "file",
        path: file.path || file.name,
        name: file.name,
        size: file.size,
        rawFile: file,
      }));
      onItemsAdded(staged);
    }
  };

  const handleFileInputChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const fileList = e.target.files;
    if (!fileList || fileList.length === 0) return;

    if (isMultiQueueMode && onItemsAdded) {
      const staged: StagedItem[] = Array.from(fileList).map((file) => ({
        id: makeWebFileId(file),
        kind: "file",
        path: file.name,
        name: file.name,
        size: file.size,
        rawFile: file,
      }));
      onItemsAdded(staged);
    } else if (onFileSelected) {
      const file = fileList[0];
      onFileSelected(file.name, file.name, file.size, file);
    }

    // Reset input value so removing and re-selecting the same file works
    e.target.value = "";
  };

  const hasMultiQueueItems = isMultiQueueMode && stagedItems.length > 0;
  const isMultiItemBundle = stagedItems.length > 1;
  const isSingleFolder = stagedItems.length === 1 && stagedItems[0].kind === "folder";

  return (
    <section
      aria-label="File Selection Dropzone"
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragging(true);
      }}
      onDragLeave={() => setIsDragging(false)}
      onDrop={handleDrop}
      className={cn(
        "group relative w-full rounded-2xl border-2 border-dashed transition-all duration-300",
        hasMultiQueueItems
          ? "p-5 flex flex-col gap-4 text-left"
          : "p-8 flex flex-col items-center justify-center text-center",
        isDragging
          ? "border-cyan-400 bg-cyan-950/30 shadow-[0_0_30px_rgba(6,182,212,0.2)]"
          : hasMultiQueueItems || selectedFileName
            ? "border-emerald-500/40 bg-[#0B121E]/80"
            : "border-slate-800 bg-slate-900/40 hover:border-slate-700 hover:bg-slate-900/60",
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple={!acceptDencOnly}
        accept={acceptDencOnly ? ".denc" : undefined}
        className="hidden"
        data-testid={acceptDencOnly ? "denc-file-input" : "payload-file-input"}
        onChange={handleFileInputChange}
      />

      {hasMultiQueueItems ? (
        <>
          {/* Top bar: bundle name, item count badge, and staging actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-800/80">
            <div className="flex items-center gap-3 flex-wrap min-w-0">
              <div className="w-8 h-8 rounded-lg bg-emerald-500/10 border border-emerald-500/30 flex items-center justify-center text-emerald-400 shrink-0">
                {isMultiItemBundle || isSingleFolder ? (
                  <Package className="w-4 h-4" aria-hidden="true" />
                ) : (
                  <FileText className="w-4 h-4" aria-hidden="true" />
                )}
              </div>

              <div className="flex items-center gap-2 flex-wrap min-w-0">
                {isMultiItemBundle ? (
                  <input
                    type="text"
                    aria-label="Encrypted bundle filename"
                    value={bundleName}
                    onChange={(e) => onBundleNameChange?.(e.target.value)}
                    placeholder="dualcrypt_bundle.denc"
                    className="bg-[#070B12]/90 border border-slate-700/70 focus:border-cyan-500/60 focus:outline-none focus-visible:ring-1 focus-visible:ring-cyan-500 rounded-lg px-2.5 py-1 text-sm font-mono text-slate-100 w-56 sm:w-64 transition-colors"
                  />
                ) : (
                  <span className="font-mono text-sm font-semibold text-slate-100 truncate max-w-xs sm:max-w-md">
                    {stagedItems[0].name}
                  </span>
                )}

                <span
                  data-testid="staging-summary-badge"
                  className="px-2.5 py-1 rounded-full bg-emerald-500/15 border border-emerald-500/30 text-xs font-mono text-emerald-400 whitespace-nowrap"
                >
                  {stagedItems.length} {stagedItems.length === 1 ? "item" : "items"} ·{" "}
                  {formatBytes(totalStagedSize)}
                </span>
              </div>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={handlePickFile}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800/90 hover:bg-slate-700/90 border border-slate-700 text-xs font-medium text-slate-200 transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
              >
                <FilePlus className="w-3.5 h-3.5 text-cyan-400" aria-hidden="true" />
                <span>Add Files</span>
              </button>
              <button
                type="button"
                onClick={handlePickFolder}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-teal-950/40 hover:bg-teal-950/60 border border-teal-500/30 text-xs font-medium text-teal-300 transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none"
              >
                <FolderPlus className="w-3.5 h-3.5 text-teal-400" aria-hidden="true" />
                <span>Add Folder</span>
              </button>
              <button
                type="button"
                onClick={() => onClearItems?.()}
                className="px-2.5 py-1.5 rounded-lg text-xs font-medium text-slate-400 hover:text-rose-300 hover:bg-slate-800/60 transition-colors cursor-pointer focus-visible:ring-1 focus-visible:ring-rose-500 focus-visible:outline-none"
              >
                Clear All
              </button>
            </div>
          </div>

          {/* Browser in-memory limit warning */}
          {isBrowserMemoryWarning && (
            <div
              role="alert"
              className="flex items-start gap-2.5 rounded-lg border border-amber-500/40 bg-amber-950/30 px-3.5 py-2.5 text-xs text-amber-200"
            >
              <AlertTriangle
                className="w-4 h-4 text-amber-400 shrink-0 mt-0.5"
                aria-hidden="true"
              />
              <span>
                <strong className="font-semibold text-amber-300">Large Browser Bundle:</strong>{" "}
                Combined staged payload ({formatBytes(totalStagedSize)}) exceeds the recommended{" "}
                {formatBytes(BROWSER_SAFE_STAGING_LIMIT_BYTES)} in-memory browser limit. Consider
                removing large items or using the DualCrypt Desktop App for streaming disk-to-disk
                encryption.
              </span>
            </div>
          )}

          {/* Staged payload items list */}
          <div
            data-testid="staged-items-list"
            className="flex flex-col gap-1.5 max-h-64 overflow-y-auto pr-0.5"
          >
            {stagedItems.map((item) => {
              const disambiguated = archiveNames.get(item.id);
              const isRenamed = isMultiItemBundle && disambiguated && disambiguated !== item.name;
              return (
                <div
                  key={item.id}
                  className="group/row flex items-center justify-between gap-3 px-3.5 py-2 rounded-lg bg-[#0F172A]/70 hover:bg-[#131D33] border border-slate-800/80 transition-colors"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    {item.kind === "folder" ? (
                      <Folder className="w-4 h-4 text-teal-400 shrink-0" aria-hidden="true" />
                    ) : (
                      <FileText className="w-4 h-4 text-cyan-400 shrink-0" aria-hidden="true" />
                    )}
                    <div className="flex items-center gap-2 min-w-0">
                      <span className="font-mono text-xs text-slate-200 truncate">
                        {item.kind === "folder" ? `${item.name}/` : item.name}
                      </span>
                      {item.kind === "folder" && (
                        <span className="text-[11px] text-slate-400 shrink-0">
                          (Folder · {item.fileCount ?? 0} {item.fileCount === 1 ? "file" : "files"})
                        </span>
                      )}
                      {isRenamed && (
                        <span className="text-[10px] font-mono text-amber-300/90 bg-amber-950/40 border border-amber-500/30 px-1.5 py-0.5 rounded shrink-0">
                          → {item.kind === "folder" ? `${disambiguated}/` : disambiguated}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-4 shrink-0">
                    <span className="font-mono text-xs text-slate-400">
                      {formatBytes(item.size)}
                    </span>
                    <button
                      type="button"
                      aria-label={`Remove ${item.name}`}
                      onClick={() => onRemoveItem?.(item.id)}
                      className="text-slate-500 hover:text-rose-400 transition-colors cursor-pointer rounded p-0.5 focus-visible:ring-1 focus-visible:ring-rose-500 focus-visible:outline-none"
                    >
                      <X className="w-3.5 h-3.5" aria-hidden="true" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Bottom helper footer */}
          <div className="pt-1 text-center">
            <p className="text-xs text-slate-500">
              {isScanningItems
                ? "Scanning dropped items..."
                : "Drop more files or folders anywhere here to append to this encrypted bundle."}
            </p>
          </div>
        </>
      ) : (
        <>
          <div
            className={cn(
              "mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border transition-all duration-300",
              isScanningItems
                ? "border-cyan-500/50 bg-cyan-500/20 text-cyan-400 animate-spin"
                : selectedFileName
                  ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-400"
                  : "border-slate-700 bg-slate-800 text-slate-400 group-hover:border-cyan-500/50 group-hover:bg-cyan-500/10 group-hover:text-cyan-400",
            )}
          >
            {isScanningItems ? (
              <Loader2 className="h-7 w-7" aria-hidden="true" />
            ) : selectedFileName ? (
              <FileIcon className="h-7 w-7" aria-hidden="true" />
            ) : (
              <UploadCloud className="h-7 w-7" aria-hidden="true" />
            )}
          </div>

          {isScanningItems ? (
            <div className="space-y-2">
              <p className="text-sm font-semibold text-cyan-300">
                Scanning dropped files and folder hierarchy...
              </p>
              <p className="text-xs text-slate-400">
                Staging payload items for zero-knowledge threshold encryption
              </p>
            </div>
          ) : selectedFileName ? (
            <div className="space-y-3">
              <div className="flex items-center justify-center gap-2">
                <span className="font-mono text-sm font-semibold text-slate-100">
                  {selectedFileName}
                </span>
                <span className="rounded-full bg-emerald-500/20 px-2.5 py-0.5 font-mono text-xs text-emerald-300">
                  {selectedFileSize ? formatBytes(selectedFileSize) : "Ready"}
                </span>
              </div>
              <button
                type="button"
                onClick={handlePickFile}
                className="text-xs text-cyan-400 hover:text-cyan-300 underline font-semibold cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none rounded px-2 py-1"
              >
                Choose a different target file
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <p className="text-sm font-semibold text-slate-200">
                {acceptDencOnly
                  ? "Drag and drop your encrypted .denc file here"
                  : "Drag and drop files or folders to encrypt"}
              </p>
              <div className="flex items-center justify-center gap-3 flex-wrap">
                <button
                  type="button"
                  onClick={handlePickFile}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 text-xs font-semibold text-slate-200 hover:text-white transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
                >
                  <FolderOpen className="h-3.5 w-3.5 text-cyan-400" aria-hidden="true" />
                  <span>{acceptDencOnly ? "Browse File" : "Browse Files"}</span>
                </button>
                {!acceptDencOnly && (
                  <button
                    type="button"
                    onClick={handlePickFolder}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-teal-600/40 bg-teal-950/40 hover:bg-teal-900/60 text-xs font-semibold text-teal-300 hover:text-teal-100 transition-all cursor-pointer focus-visible:ring-1 focus-visible:ring-teal-500 focus-visible:outline-none"
                  >
                    <FolderOpen className="h-3.5 w-3.5 text-teal-400" aria-hidden="true" />
                    <span>Select Folder</span>
                  </button>
                )}
              </div>
            </div>
          )}
        </>
      )}
    </section>
  );
};
