import { useEffect, useRef } from "react";
import type { AutoLockPolicy } from "./autoLockPolicy";

interface UseSessionAutoLockOptions {
  isUnlocked: boolean;
  policy: AutoLockPolicy;
  onLock: () => void;
}

const ACTIVITY_EVENTS: ReadonlyArray<keyof WindowEventMap> = [
  "pointerdown",
  "keydown",
  "touchstart",
  "mousemove",
  "scroll",
];

/**
 * Automatically locks an unlocked vault session when:
 * 1. The document becomes hidden (`visibilitychange` with `document.hidden === true`) and `lockOnBackground` is enabled.
 * 2. No user activity is observed for `inactivityTimeoutMs` (when > 0).
 */
export function useSessionAutoLock({ isUnlocked, policy, onLock }: UseSessionAutoLockOptions) {
  const onLockRef = useRef(onLock);
  onLockRef.current = onLock;

  useEffect(() => {
    if (!isUnlocked || !policy.lockOnBackground) {
      return;
    }

    const handleVisibilityChange = () => {
      if (document.hidden) {
        onLockRef.current();
      }
    };

    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, [isUnlocked, policy.lockOnBackground]);

  useEffect(() => {
    if (!isUnlocked || policy.inactivityTimeoutMs <= 0) {
      return;
    }

    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    let lastResetAt = 0;

    const scheduleLock = () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      timeoutId = setTimeout(() => {
        onLockRef.current();
      }, policy.inactivityTimeoutMs);
    };

    const handleActivity = () => {
      const now = Date.now();
      if (now - lastResetAt < 500) {
        return;
      }
      lastResetAt = now;
      scheduleLock();
    };

    scheduleLock();
    for (const eventName of ACTIVITY_EVENTS) {
      window.addEventListener(eventName, handleActivity, { passive: true });
    }

    return () => {
      if (timeoutId !== null) {
        clearTimeout(timeoutId);
      }
      for (const eventName of ACTIVITY_EVENTS) {
        window.removeEventListener(eventName, handleActivity);
      }
    };
  }, [isUnlocked, policy.inactivityTimeoutMs]);
}
