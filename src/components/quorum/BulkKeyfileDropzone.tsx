import { open } from "@tauri-apps/plugin-dialog";
import { Loader2, UploadCloud } from "lucide-react";
import type React from "react";
import { useRef, useState } from "react";
import { type BulkKeyfileRoutingSummary, KEYFILE_EXTENSIONS } from "../../lib/keyfileRouting";
import { isTauriEnvironment } from "../../lib/tauri";
import { cn } from "../../lib/utils";

interface FileWithPath extends File {
  path?: string;
}

interface BulkKeyfileDropzoneProps {
  onPathsSelected: (paths: string[]) => Promise<void> | void;
  onFilesSelected: (files: File[]) => Promise<void> | void;
  summary: BulkKeyfileRoutingSummary | null;
  isProcessing?: boolean;
}

export const BulkKeyfileDropzone: React.FC<BulkKeyfileDropzoneProps> = ({
  onPathsSelected,
  onFilesSelected,
  summary,
  isProcessing = false,
}) => {
  const [isDragging, setIsDragging] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleBrowseClick = async () => {
    if (isProcessing) return;
    if (isTauriEnvironment()) {
      const selected = await open({
        multiple: true,
        directory: false,
        filters: [
          {
            name: "DualCrypt Keyfiles",
            extensions: [...KEYFILE_EXTENSIONS],
          },
        ],
      });
      if (!selected) return;
      const paths = Array.isArray(selected) ? selected : [selected];
      if (paths.length > 0) {
        await onPathsSelected(paths);
      }
    } else {
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
        fileInputRef.current.click();
      }
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLElement>) => {
    e.preventDefault();
    e.stopPropagation();
    setIsDragging(false);
    if (isProcessing) return;

    const files = Array.from(e.dataTransfer.files || []);
    if (files.length === 0) return;

    if (isTauriEnvironment()) {
      const tauriPaths = files
        .map((f) => (f as FileWithPath).path)
        .filter((p): p is string => typeof p === "string" && p.length > 0);
      if (tauriPaths.length > 0) {
        await onPathsSelected(tauriPaths);
        return;
      }
    }

    await onFilesSelected(files);
  };

  const hasSummary =
    summary !== null &&
    (summary.verified.length > 0 || summary.pinPending.length > 0 || summary.rejected.length > 0);

  return (
    <section
      aria-label="Bulk Keyfile Drop Zone"
      data-testid="bulk-keyfile-dropzone"
      onDragOver={(e) => {
        e.preventDefault();
        e.stopPropagation();
        if (!isDragging) setIsDragging(true);
      }}
      onDragLeave={(e) => {
        e.preventDefault();
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) {
          setIsDragging(false);
        }
      }}
      onDrop={handleDrop}
      className={cn(
        "rounded-xl border border-dashed p-4 sm:px-5 sm:py-4 transition-colors",
        isDragging
          ? "border-cyan-400 bg-cyan-950/30 shadow-[0_0_24px_rgba(6,182,212,0.18)]"
          : "border-cyan-500/40 bg-[#0c1524]/80 hover:border-cyan-400/60",
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        multiple
        accept=".dkey,.pqc,.key,.json"
        className="hidden"
        data-testid="bulk-keyfile-input"
        onChange={async (e) => {
          const selectedFiles = Array.from(e.target.files || []);
          if (selectedFiles.length > 0) {
            await onFilesSelected(selectedFiles);
          }
        }}
      />

      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start sm:items-center gap-3.5">
          <div className="w-9 h-9 rounded-lg bg-cyan-950/60 border border-cyan-500/30 flex items-center justify-center shrink-0">
            {isProcessing ? (
              <Loader2 className="w-4 h-4 text-cyan-400 animate-spin" />
            ) : (
              <UploadCloud className="w-4 h-4 text-cyan-400" />
            )}
          </div>
          <div>
            <p className="text-sm font-semibold text-white">
              Drop multiple .dkey or .pqc keyfiles here to auto-match custodians
            </p>
            <p className="text-xs text-slate-400 mt-0.5">
              Files are matched automatically by custodian ID
            </p>
          </div>
        </div>

        <button
          type="button"
          disabled={isProcessing}
          onClick={handleBrowseClick}
          className="self-start sm:self-center shrink-0 px-3.5 py-2 rounded-lg text-xs font-medium bg-cyan-950/60 hover:bg-cyan-900/60 border border-cyan-500/40 text-cyan-300 transition-colors cursor-pointer disabled:opacity-50 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
        >
          Browse Keyfiles
        </button>
      </div>

      {hasSummary && summary && (
        <output
          aria-live="polite"
          data-testid="bulk-keyfile-summary"
          className="mt-3 pt-2.5 border-t border-slate-800/70 block space-y-1.5 text-xs font-mono"
        >
          {summary.verified.length > 0 && (
            <div className="flex items-start gap-2 text-emerald-400">
              <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" />
              <span>
                Matched {summary.verified.length}{" "}
                {summary.verified.length === 1 ? "keyfile" : "keyfiles"}:{" "}
                {summary.verified.map((item, idx) => (
                  <span key={`${item.fileName}-${item.custodianId}`}>
                    {idx > 0 ? ", " : ""}
                    <span className="text-emerald-300 font-medium">{item.fileName}</span> routed to{" "}
                    {item.custodianLabel} (P{item.custodianId})
                  </span>
                ))}
              </span>
            </div>
          )}

          {summary.pinPending.length > 0 && (
            <div className="flex items-start gap-2 text-amber-300">
              <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0" />
              <span>
                PIN required for {summary.pinPending.length}{" "}
                {summary.pinPending.length === 1 ? "keyfile" : "keyfiles"}:{" "}
                {summary.pinPending.map((item, idx) => (
                  <span key={`${item.fileName}-${item.custodianId}`}>
                    {idx > 0 ? ", " : ""}
                    <span className="text-amber-200 font-medium">{item.fileName}</span> staged on{" "}
                    {item.custodianLabel} (P{item.custodianId})
                  </span>
                ))}
              </span>
            </div>
          )}

          {summary.rejected.map((item) => (
            <div
              key={`${item.fileName}-${item.reason}`}
              className="flex items-start gap-2 text-rose-400"
            >
              <span className="mt-1.5 w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0" />
              <span>
                Skipped <span className="text-rose-300 font-medium">{item.fileName}</span>:{" "}
                {item.reason}
              </span>
            </div>
          ))}
        </output>
      )}
    </section>
  );
};
