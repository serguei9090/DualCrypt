import { beforeEach, describe, expect, it, mock } from "bun:test";
import type { ProgressPayload } from "../types/ipc";

// Minimal deterministic hook state container for exercising useCryptoJob in bun:test
// without requiring a DOM environment.
let hookCursor = 0;
let hookSlots: unknown[] = [];

function resetHookState() {
  hookCursor = 0;
  hookSlots = [];
}

function renderHook<T>(hookFn: () => T): {
  current: () => T;
  rerender: () => T;
} {
  let latest: T;
  const rerender = () => {
    hookCursor = 0;
    latest = hookFn();
    return latest;
  };
  latest = rerender();
  return {
    current: () => latest,
    rerender,
  };
}

const actualReact = await import("react");

mock.module("react", () => ({
  ...actualReact,
  useState<T>(initial: T | (() => T)) {
    const idx = hookCursor++;
    if (!(idx in hookSlots)) {
      hookSlots[idx] = typeof initial === "function" ? (initial as () => T)() : initial;
    }
    const setState = (next: T | ((prev: T) => T)) => {
      hookSlots[idx] =
        typeof next === "function" ? (next as (prev: T) => T)(hookSlots[idx] as T) : next;
    };
    return [hookSlots[idx] as T, setState] as const;
  },
  useRef<T>(initial: T) {
    const idx = hookCursor++;
    if (!(idx in hookSlots)) {
      hookSlots[idx] = { current: initial };
    }
    return hookSlots[idx] as { current: T };
  },
  useCallback<T extends (...args: never[]) => unknown>(fn: T) {
    hookCursor++;
    return fn;
  },
}));

const { useCryptoJob } = await import("./useCryptoJob");

function makeProgress(jobId: string, overrides?: Partial<ProgressPayload>): ProgressPayload {
  return {
    job_id: jobId,
    bytes_processed: 512,
    total_bytes: 1024,
    percentage: 50,
    throughput_bytes_per_sec: 1024,
    eta_seconds: 1,
    phase: "Streaming AEAD Cipher",
    ...overrides,
  };
}

describe("useCryptoJob", () => {
  beforeEach(() => {
    resetHookState();
  });

  it("cancels an active job using the client-generated UUID before any progress tick arrives", async () => {
    const cancelledIds: string[] = [];
    const generatedId = crypto.randomUUID();

    const hook = renderHook(() =>
      useCryptoJob({
        cancelJobFn: async (jobId) => {
          cancelledIds.push(jobId);
        },
      }),
    );

    hook.current().startJob(generatedId);
    hook.rerender();

    expect(hook.current().isRunning).toBe(true);
    expect(hook.current().activeJobId).toBe(generatedId);
    expect(hook.current().progress?.job_id).toBe(generatedId);

    await hook.current().abortActiveJob();
    hook.rerender();

    expect(cancelledIds).toEqual([generatedId]);
    expect(hook.current().isRunning).toBe(false);
    expect(hook.current().activeJobId).toBeNull();
    expect(hook.current().error).toContain("Operation cancelled");
  });

  it("syncs activeJobId from updateProgress payload.job_id and cancels with the synced ID", async () => {
    const cancelledIds: string[] = [];

    const hook = renderHook(() =>
      useCryptoJob({
        cancelJobFn: async (jobId) => {
          cancelledIds.push(jobId);
        },
      }),
    );

    hook.current().startJob("initial-client-id");
    hook.rerender();

    // Backend reports an authoritative job_id in progress payload
    hook.current().updateProgress(makeProgress("backend-uuid-999"));

    // Even before React re-renders, abortActiveJob reads the ref synced by updateProgress
    await hook.current().abortActiveJob();
    hook.rerender();

    expect(cancelledIds).toEqual(["backend-uuid-999"]);
    expect(hook.current().isRunning).toBe(false);
    expect(hook.current().activeJobId).toBeNull();
  });

  it("updates activeJobId state on updateProgress and ignores blank payload job_id", () => {
    const hook = renderHook(() =>
      useCryptoJob({
        cancelJobFn: async () => {},
      }),
    );

    hook.current().startJob("client-id-1");
    hook.rerender();
    expect(hook.current().activeJobId).toBe("client-id-1");

    hook.current().updateProgress(makeProgress("   "));
    hook.rerender();
    expect(hook.current().activeJobId).toBe("client-id-1");

    hook.current().updateProgress(makeProgress("  synced-id-2  "));
    hook.rerender();
    expect(hook.current().activeJobId).toBe("synced-id-2");
  });

  it("recovers cleanly without throwing or freezing when cancelJob rejects", async () => {
    const generatedId = crypto.randomUUID();
    const hook = renderHook(() =>
      useCryptoJob({
        cancelJobFn: async (jobId) => {
          throw new Error(`Job with ID ${jobId} not found`);
        },
      }),
    );

    hook.current().startJob(generatedId);
    hook.rerender();
    expect(hook.current().isRunning).toBe(true);

    // Must not reject
    await expect(hook.current().abortActiveJob()).resolves.toBeUndefined();
    hook.rerender();

    expect(hook.current().isRunning).toBe(false);
    expect(hook.current().activeJobId).toBeNull();
    expect(hook.current().error).toContain("Operation cancelled");
    expect(hook.current().error).toContain(`Job with ID ${generatedId} not found`);

    // Late progress ticks or late failJob errors after cancellation must not overwrite state
    const errorAfterCancel = hook.current().error;
    hook.current().updateProgress(makeProgress(generatedId, { percentage: 99 }));
    hook.current().failJob("late worker error");
    hook.rerender();

    expect(hook.current().isRunning).toBe(false);
    expect(hook.current().error).toBe(errorAfterCancel);
  });
});
