import { ChevronLeft, ChevronRight, Pause, Play, Sliders } from "lucide-react";
import QRCode from "qrcode";
import type React from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { ProgressBar } from "../ui/ProgressBar";

const MIN_FPS = 1;
const MAX_FPS = 3;
const DEFAULT_FPS = 2;

function clampFps(value: number): number {
  if (!Number.isFinite(value)) return DEFAULT_FPS;
  return Math.min(MAX_FPS, Math.max(MIN_FPS, Math.round(value)));
}

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

interface AnimatedQrStreamProps {
  frames: string[];
  initialFps?: number;
  size?: number;
  className?: string;
}

export const AnimatedQrStream: React.FC<AnimatedQrStreamProps> = ({
  frames,
  initialFps = DEFAULT_FPS,
  size = 280,
  className = "",
}) => {
  const [currentFrameIndex, setCurrentFrameIndex] = useState(0);
  const [fps, setFps] = useState(() => clampFps(initialFps));
  const [isPlaying, setIsPlaying] = useState(() => !prefersReducedMotion());
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const safeFrameIndex = frames.length > 0 ? currentFrameIndex % frames.length : 0;
  const displayFrameNumber = frames.length > 0 ? safeFrameIndex + 1 : 0;

  // Pause automatically if OS reduced motion is toggled on while mounted
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mediaQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    const handleChange = (event: MediaQueryListEvent) => {
      if (event.matches) {
        setIsPlaying(false);
      }
    };
    mediaQuery.addEventListener("change", handleChange);
    return () => mediaQuery.removeEventListener("change", handleChange);
  }, []);

  // Reset frame index if frames shrink below current index
  useEffect(() => {
    if (frames.length === 0 || currentFrameIndex >= frames.length) {
      setCurrentFrameIndex(0);
    }
  }, [frames.length, currentFrameIndex]);

  // Cycle through frames
  useEffect(() => {
    if (!isPlaying || frames.length <= 1) return;

    const interval = setInterval(() => {
      setCurrentFrameIndex((prev) => (prev + 1) % frames.length);
    }, 1000 / fps);

    return () => clearInterval(interval);
  }, [isPlaying, frames.length, fps]);

  // Render current frame to canvas
  useEffect(() => {
    if (!canvasRef.current || frames.length === 0) return;

    const textToRender = frames[safeFrameIndex] || "";
    QRCode.toCanvas(canvasRef.current, textToRender, {
      width: size,
      margin: 1,
      color: {
        dark: "#000000",
        light: "#ffffff",
      },
      errorCorrectionLevel: "M",
    }).catch((err) => console.error("QR render error:", err));
  }, [safeFrameIndex, frames, size]);

  const stepPrevious = useCallback(() => {
    if (frames.length <= 1) return;
    setIsPlaying(false);
    setCurrentFrameIndex((prev) => (prev - 1 + frames.length) % frames.length);
  }, [frames.length]);

  const stepNext = useCallback(() => {
    if (frames.length <= 1) return;
    setIsPlaying(false);
    setCurrentFrameIndex((prev) => (prev + 1) % frames.length);
  }, [frames.length]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLElement>) => {
    const target = e.target as HTMLElement | null;
    if (target?.tagName === "INPUT") {
      return;
    }
    if (e.key === "ArrowLeft") {
      e.preventDefault();
      stepPrevious();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      stepNext();
    }
  };

  const fpsLabel = `${fps} ${fps === 1 ? "frame" : "frames"} per second`;
  const canvasAriaLabel = `QR code frame ${displayFrameNumber} of ${frames.length}, ${
    isPlaying ? `playing at ${fpsLabel}` : "paused"
  }`;
  const liveStatusText = isPlaying
    ? `Playing QR stream at ${fpsLabel}, ${frames.length} frames total.`
    : `Paused on QR code frame ${displayFrameNumber} of ${frames.length}.`;

  return (
    <section
      aria-label="Animated QR code stream"
      onKeyDown={handleKeyDown}
      className={`flex flex-col items-center gap-3 ${className}`}
    >
      <div className="relative p-2.5 bg-white rounded-2xl border-2 border-cyan-500/30 shadow-[0_0_25px_rgba(6,182,212,0.15)] flex items-center justify-center">
        <canvas
          ref={canvasRef}
          width={size}
          height={size}
          role="img"
          aria-label={canvasAriaLabel}
          className="rounded-xl block"
        />
      </div>

      {/* Progress Bar & Frame Info */}
      <div className="w-full max-w-[280px] space-y-2">
        <div className="flex items-center justify-between text-xs font-mono">
          <span className="text-slate-400">
            Frame {displayFrameNumber} of {frames.length}
          </span>
          <span className="text-cyan-400 font-semibold">
            {isPlaying ? `${fps} FPS` : `Paused · ${fps} FPS`}
          </span>
        </div>

        <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
          {liveStatusText}
        </div>

        {/* Multi-Segment Visual Progress Tracker */}
        <ProgressBar
          value={displayFrameNumber}
          min={frames.length > 0 ? 1 : 0}
          max={Math.max(1, frames.length)}
          label="QR stream frame progress"
          valueText={`Frame ${displayFrameNumber} of ${frames.length}`}
          className="flex gap-1 h-1.5 w-full bg-slate-800 rounded-full overflow-hidden"
        >
          {frames.map((_, idx) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: Fixed frame stream index
              key={idx}
              className={`flex-1 transition-colors ${
                idx === safeFrameIndex
                  ? "bg-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.8)]"
                  : "bg-slate-700/60"
              }`}
            />
          ))}
        </ProgressBar>

        {/* Controls */}
        <div className="flex items-center justify-between gap-2 pt-1">
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={stepPrevious}
              disabled={frames.length <= 1}
              aria-label="Previous frame"
              title="Previous frame (Left Arrow)"
              className="flex items-center justify-center text-slate-300 hover:text-white p-1 rounded-lg bg-slate-800/80 border border-slate-700 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
            </button>

            <button
              type="button"
              onClick={() => setIsPlaying((prev) => !prev)}
              aria-pressed={!isPlaying}
              className="flex items-center gap-1 text-[11px] font-mono text-slate-300 hover:text-white px-2 py-1 rounded-lg bg-slate-800/80 border border-slate-700 cursor-pointer focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
            >
              {isPlaying ? (
                <>
                  <Pause className="w-3 h-3 text-amber-400" /> Pause
                </>
              ) : (
                <>
                  <Play className="w-3 h-3 text-emerald-400" /> Play
                </>
              )}
            </button>

            <button
              type="button"
              onClick={stepNext}
              disabled={frames.length <= 1}
              aria-label="Next frame"
              title="Next frame (Right Arrow)"
              className="flex items-center justify-center text-slate-300 hover:text-white p-1 rounded-lg bg-slate-800/80 border border-slate-700 cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
            >
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="flex items-center gap-1.5">
            <Sliders className="w-3 h-3 text-slate-500" aria-hidden="true" />
            <input
              type="range"
              min={MIN_FPS}
              max={MAX_FPS}
              step="1"
              value={fps}
              aria-label="QR stream frame rate"
              aria-valuetext={fpsLabel}
              onChange={(e) => setFps(clampFps(Number.parseInt(e.target.value, 10)))}
              className="w-16 accent-cyan-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg focus-visible:ring-1 focus-visible:ring-cyan-500 focus-visible:outline-none"
              title="Adjust optical transmission frame rate (1 to 3 FPS)"
            />
          </div>
        </div>
      </div>
    </section>
  );
};
