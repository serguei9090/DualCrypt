import { useCallback, useRef, useState } from "react";
import { getRuntimeCapabilities } from "../lib/capabilities";
import { cancelJob } from "../lib/tauri";
import type { ProgressPayload } from "../types/ipc";

export interface UseCryptoJobOptions {
  cancelJobFn?: (jobId: string) => Promise<void>;
}

export function useCryptoJob(options?: UseCryptoJobOptions) {
  const cancelJobImpl = options?.cancelJobFn ?? cancelJob;
  const [isRunning, setIsRunning] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const activeJobIdRef = useRef<string | null>(null);
  const cancelledRef = useRef(false);

  const startJob = useCallback((jobId: string) => {
    cancelledRef.current = false;
    activeJobIdRef.current = jobId;
    setIsRunning(true);
    setActiveJobId(jobId);
    setError(null);
    const { supportsMemoryLock } = getRuntimeCapabilities();
    setProgress({
      job_id: jobId,
      bytes_processed: 0,
      total_bytes: 1,
      percentage: 0,
      throughput_bytes_per_sec: 0,
      eta_seconds: 0,
      phase: supportsMemoryLock
        ? "Initializing Zeroize Buffers"
        : "Initializing WASM Crypto Worker",
    });
  }, []);

  const updateProgress = useCallback((payload: ProgressPayload) => {
    if (cancelledRef.current) return;
    const payloadJobId = payload.job_id?.trim();
    if (payloadJobId && payloadJobId !== activeJobIdRef.current) {
      activeJobIdRef.current = payloadJobId;
      setActiveJobId(payloadJobId);
    }
    setProgress(payload);
  }, []);

  const finishJob = useCallback(() => {
    activeJobIdRef.current = null;
    setIsRunning(false);
    setActiveJobId(null);
  }, []);

  const failJob = useCallback((err: string) => {
    activeJobIdRef.current = null;
    setIsRunning(false);
    setActiveJobId(null);
    if (!cancelledRef.current) {
      setError(err);
    }
  }, []);

  const abortActiveJob = useCallback(async () => {
    const jobId = activeJobIdRef.current;
    if (!jobId) return;

    activeJobIdRef.current = null;
    cancelledRef.current = true;
    const { supportsMemoryLock } = getRuntimeCapabilities();
    const cancelledMessage = supportsMemoryLock
      ? "Operation cancelled and memory zeroized."
      : "Operation cancelled.";

    try {
      await cancelJobImpl(jobId);
      setError(cancelledMessage);
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err ?? "");
      setError(detail ? `${cancelledMessage} (${detail})` : cancelledMessage);
    } finally {
      activeJobIdRef.current = null;
      setIsRunning(false);
      setActiveJobId(null);
    }
  }, [cancelJobImpl]);

  return {
    isRunning,
    activeJobId,
    progress,
    error,
    startJob,
    updateProgress,
    finishJob,
    failJob,
    abortActiveJob,
    setError,
  };
}
