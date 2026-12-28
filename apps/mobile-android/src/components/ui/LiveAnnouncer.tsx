import type React from "react";
import { createContext, useCallback, useContext, useEffect, useRef, useState } from "react";

export type AnnouncePoliteness = "polite" | "assertive";

export type AnnounceFn = (message: string, politeness?: AnnouncePoliteness) => void;

const LiveAnnouncerContext = createContext<AnnounceFn>(() => {});

const RETRIGGER_DELAY_MS = 30;
const AUTO_CLEAR_DELAY_MS = 7000;

interface ChannelTimers {
  setTimer: ReturnType<typeof setTimeout> | null;
  clearTimer: ReturnType<typeof setTimeout> | null;
}

export interface LiveAnnouncerProviderProps {
  children: React.ReactNode;
}

export function LiveAnnouncerProvider({ children }: LiveAnnouncerProviderProps) {
  const [politeMessage, setPoliteMessage] = useState("");
  const [assertiveMessage, setAssertiveMessage] = useState("");

  const politeTimersRef = useRef<ChannelTimers>({ setTimer: null, clearTimer: null });
  const assertiveTimersRef = useRef<ChannelTimers>({ setTimer: null, clearTimer: null });

  const clearChannelTimers = useCallback((timers: ChannelTimers) => {
    if (timers.setTimer !== null) {
      clearTimeout(timers.setTimer);
      timers.setTimer = null;
    }
    if (timers.clearTimer !== null) {
      clearTimeout(timers.clearTimer);
      timers.clearTimer = null;
    }
  }, []);

  useEffect(() => {
    const politeTimers = politeTimersRef.current;
    const assertiveTimers = assertiveTimersRef.current;
    return () => {
      clearChannelTimers(politeTimers);
      clearChannelTimers(assertiveTimers);
    };
  }, [clearChannelTimers]);

  const announce = useCallback<AnnounceFn>(
    (message, politeness = "polite") => {
      const normalized = message.trim();
      if (!normalized) return;

      const isAssertive = politeness === "assertive";
      const timers = isAssertive ? assertiveTimersRef.current : politeTimersRef.current;
      const setMessage = isAssertive ? setAssertiveMessage : setPoliteMessage;

      clearChannelTimers(timers);
      setMessage("");

      timers.setTimer = setTimeout(() => {
        setMessage(normalized);
        timers.setTimer = null;

        timers.clearTimer = setTimeout(() => {
          setMessage("");
          timers.clearTimer = null;
        }, AUTO_CLEAR_DELAY_MS);
      }, RETRIGGER_DELAY_MS);
    },
    [clearChannelTimers],
  );

  return (
    <LiveAnnouncerContext.Provider value={announce}>
      {children}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="live-announcer-polite"
        className="sr-only"
      >
        {politeMessage}
      </div>
      <div
        role="alert"
        aria-live="assertive"
        aria-atomic="true"
        data-testid="live-announcer-assertive"
        className="sr-only"
      >
        {assertiveMessage}
      </div>
    </LiveAnnouncerContext.Provider>
  );
}

export function useAnnounce(): AnnounceFn {
  return useContext(LiveAnnouncerContext);
}
