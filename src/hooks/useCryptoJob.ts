import { useCallback, useRef, useState } from "react";
import { getRuntimeCapabilities } from "../lib/capabilities";
import { cancelJob } from "../lib/tauri";
import type { ProgressPayload } from "../types/ipc";

export function useCryptoJob() {
  const [isRunning, setIsRunning] = useState(false);
  const [activeJobId, setActiveJobId] = useState<string | null>(null);
  const [progress, setProgress] = useState<ProgressPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const cancelledRef = useRef(false);

  const startJob = useCallback((jobId: string) => {
    cancelledRef.current = false;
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
    setProgress(payload);
  }, []);

  const finishJob = useCallback(() => {
    setIsRunning(false);
    setActiveJobId(null);
  }, []);

  const failJob = useCallback((err: string) => {
    setIsRunning(false);
    setActiveJobId(null);
    if (!cancelledRef.current) {
      setError(err);
    }
  }, []);

  const abortActiveJob = useCallback(async () => {
    if (activeJobId) {
      cancelledRef.current = true;
      await cancelJob(activeJobId);
      setIsRunning(false);
      setActiveJobId(null);
      const { supportsMemoryLock } = getRuntimeCapabilities();
      setError(
        supportsMemoryLock ? "Operation cancelled and memory zeroized." : "Operation cancelled.",
      );
    }
  }, [activeJobId]);

  return {
    isRunning,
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
