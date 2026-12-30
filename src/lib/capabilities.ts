import { useSyncExternalStore } from "react";

export type WasmRuntimeStatus = "desktop" | "loading" | "ready" | "error";

export interface RuntimeCapabilities {
  isDesktop: boolean;
  wasmLoaded: boolean;
  wasmStatus: WasmRuntimeStatus;
  wasmError: string | null;
  supportsMemoryLock: boolean;
  supportsSmtp: boolean;
  supportsLocalServer: boolean;
}

function detectDesktopRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const initialDesktop = detectDesktopRuntime();

let state: RuntimeCapabilities = {
  isDesktop: initialDesktop,
  wasmLoaded: false,
  wasmStatus: initialDesktop ? "desktop" : "loading",
  wasmError: null,
  supportsMemoryLock: initialDesktop,
  supportsSmtp: initialDesktop,
  supportsLocalServer: initialDesktop,
};

const listeners = new Set<() => void>();

function emitChange(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getRuntimeCapabilities(): RuntimeCapabilities {
  return state;
}

export function setWasmRuntimeState(
  status: Exclude<WasmRuntimeStatus, "desktop">,
  error?: string | null,
): void {
  if (state.isDesktop) return;
  const nextLoaded = status === "ready";
  const nextError =
    status === "error" ? error || "Failed to initialize WebAssembly crypto core." : null;
  if (
    state.wasmLoaded === nextLoaded &&
    state.wasmStatus === status &&
    state.wasmError === nextError
  ) {
    return;
  }
  state = {
    ...state,
    wasmLoaded: nextLoaded,
    wasmStatus: status,
    wasmError: nextError,
  };
  emitChange();
}

export function subscribeRuntimeCapabilities(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useRuntimeCapabilities(): RuntimeCapabilities {
  return useSyncExternalStore(
    subscribeRuntimeCapabilities,
    getRuntimeCapabilities,
    getRuntimeCapabilities,
  );
}

export function isCryptoRuntimeReady(capabilities: RuntimeCapabilities): boolean {
  return capabilities.isDesktop || capabilities.wasmStatus === "ready";
}
