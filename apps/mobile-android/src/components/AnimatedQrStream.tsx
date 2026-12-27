import { Pause, Play, Sliders } from "lucide-react";
import QRCode from "qrcode";
import type React from "react";
import { useEffect, useRef, useState } from "react";
import { FormField } from "./ui/FormField";

interface AnimatedQrStreamProps {
  frames: string[];
  initialFps?: number;
  size?: number;
  className?: string;
}

export const AnimatedQrStream: React.FC<AnimatedQrStreamProps> = ({
  frames,
  initialFps = 8,
  size = 280,
  className = "",
}) => {
  const [currentFrameIndex, setCurrentFrameIndex] = useState(0);
  const [fps, setFps] = useState(initialFps);
  const [isPlaying, setIsPlaying] = useState(true);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    if (!isPlaying || frames.length === 0) return;

    const interval = setInterval(() => {
      setCurrentFrameIndex((prev) => (prev + 1) % frames.length);
    }, 1000 / fps);

    return () => clearInterval(interval);
  }, [isPlaying, frames.length, fps]);

  useEffect(() => {
    if (!canvasRef.current || frames.length === 0) return;

    const textToRender = frames[currentFrameIndex] || "";
    QRCode.toCanvas(canvasRef.current, textToRender, {
      width: size,
      margin: 1,
      color: {
        dark: "#000000",
        light: "#ffffff",
      },
      errorCorrectionLevel: "M",
    }).catch((err) => console.error("QR render error:", err));
  }, [currentFrameIndex, frames, size]);

  return (
    <div className={`flex flex-col items-center gap-3 ${className}`}>
      <div className="relative p-2.5 bg-white rounded-2xl border-2 border-cyan-500/30 shadow-[0_0_25px_rgba(6,182,212,0.15)] flex items-center justify-center">
        <canvas ref={canvasRef} width={size} height={size} className="rounded-xl block" />
      </div>

      <div className="w-full max-w-[280px] space-y-2">
        <div className="flex items-center justify-between text-xs font-mono">
          <span className="text-slate-400">
            Frame {currentFrameIndex + 1} of {frames.length}
          </span>
          <span className="text-cyan-400 font-semibold">{fps} FPS</span>
        </div>

        <div className="flex gap-1 h-1.5 w-full bg-slate-800 rounded-full overflow-hidden">
          {frames.map((_, idx) => (
            <div
              // biome-ignore lint/suspicious/noArrayIndexKey: Fixed index
              key={idx}
              className={`flex-1 transition-colors ${
                idx === currentFrameIndex
                  ? "bg-cyan-400 shadow-[0_0_8px_rgba(6,182,212,0.8)]"
                  : "bg-slate-700/60"
              }`}
            />
          ))}
        </div>

        <div className="flex items-center justify-between pt-1">
          <button
            type="button"
            onClick={() => setIsPlaying(!isPlaying)}
            className="flex items-center gap-1 text-[11px] font-mono text-slate-300 hover:text-white px-2 py-1 rounded-lg bg-slate-800/80 hover:bg-slate-700/80 border border-slate-700 cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none transition-all"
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

          <FormField
            label="QR stream frame rate (FPS)"
            srOnly
            className="flex items-center gap-1.5"
          >
            {(fieldId) => (
              <>
                <Sliders className="w-3 h-3 text-slate-500" aria-hidden="true" />
                <input
                  id={fieldId}
                  type="range"
                  min="3"
                  max="12"
                  step="1"
                  value={fps}
                  onChange={(e) => setFps(parseInt(e.target.value, 10))}
                  className="w-20 accent-cyan-400 cursor-pointer h-1.5 bg-slate-800 rounded-lg focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
                />
              </>
            )}
          </FormField>
        </div>
      </div>
    </div>
  );
};
