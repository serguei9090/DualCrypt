import { Activity, Gauge, HardDrive, ShieldCheck, XCircle } from "lucide-react";
import type React from "react";
import { useEffect, useRef } from "react";
import { formatBytes, formatThroughput } from "../../lib/utils";
import type { ProgressPayload } from "../../types/ipc";
import { useAnnounce } from "../ui/LiveAnnouncer";
import { ProgressBar } from "../ui/ProgressBar";

interface LiveCryptoProgressProps {
  progress: ProgressPayload;
  fileName: string;
  onAbort: () => void;
}

export const LiveCryptoProgress: React.FC<LiveCryptoProgressProps> = ({
  progress,
  fileName,
  onAbort,
}) => {
  const announce = useAnnounce();
  const lastPhaseRef = useRef<string | null>(null);
  const lastMilestoneRef = useRef<number>(0);

  useEffect(() => {
    const phaseChanged = progress.phase !== lastPhaseRef.current;
    const clampedPct = Math.min(100, Math.max(0, progress.percentage));
    const currentMilestone = Math.floor(clampedPct / 25) * 25;
    const milestoneReached = currentMilestone >= 25 && currentMilestone > lastMilestoneRef.current;

    if (phaseChanged) {
      lastPhaseRef.current = progress.phase;
      if (milestoneReached) {
        lastMilestoneRef.current = currentMilestone;
        announce(`${fileName}: ${progress.phase}, ${currentMilestone}% complete.`);
      } else {
        announce(`${fileName}: ${progress.phase}.`);
      }
    } else if (milestoneReached) {
      lastMilestoneRef.current = currentMilestone;
      announce(`${fileName}: ${currentMilestone}% complete.`);
    }
  }, [announce, fileName, progress.phase, progress.percentage]);

  const roundedPercentage = Math.round(Math.min(100, Math.max(0, progress.percentage)));

  return (
    <section
      aria-label="Live Cryptographic Streaming Progress"
      className="rounded-2xl border border-cyan-500/30 bg-slate-950/90 p-6 shadow-2xl backdrop-blur-xl space-y-5"
    >
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-cyan-500/40 bg-cyan-500/10 text-cyan-400">
            <Activity className="h-5 w-5 animate-pulse" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-sm font-bold text-slate-100">{fileName}</h2>
            <span className="font-mono text-xs text-cyan-400">Phase: {progress.phase}</span>
          </div>
        </div>

        <button
          type="button"
          onClick={onAbort}
          className="inline-flex items-center gap-1.5 rounded-xl border border-rose-500/30 bg-rose-500/10 px-3.5 py-2 text-xs font-medium text-rose-400 hover:bg-rose-500/20 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-rose-500 focus-visible:outline-none"
        >
          <XCircle className="h-4 w-4" aria-hidden="true" /> Cancel & Zeroize RAM
        </button>
      </div>

      {/* Progress Bar */}
      <div className="space-y-2">
        <div className="flex justify-between font-mono text-xs text-slate-400">
          <span className="font-bold text-cyan-300">{progress.percentage.toFixed(1)}%</span>
          <span>
            {formatBytes(progress.bytes_processed)} / {formatBytes(progress.total_bytes)}
          </span>
        </div>
        <ProgressBar
          value={roundedPercentage}
          min={0}
          max={100}
          label="Cryptographic operation progress"
          valueText={`${roundedPercentage}%`}
          className="h-3 w-full overflow-hidden rounded-full bg-slate-900 border border-slate-800"
          barClassName="h-full bg-gradient-to-r from-cyan-500 via-teal-400 to-emerald-400 transition-all duration-150"
        />
      </div>

      {/* Telemetry Metrics */}
      <div className="grid grid-cols-3 gap-3 pt-4 border-t border-slate-800/80">
        <div className="flex items-center gap-2.5 bg-slate-900/60 p-3 rounded-xl border border-slate-800/60">
          <Gauge className="h-4 w-4 text-cyan-400" />
          <div>
            <div className="text-[10px] text-slate-500 uppercase font-medium">Throughput</div>
            <div className="font-mono text-xs font-bold text-slate-200">
              {formatThroughput(progress.throughput_bytes_per_sec)}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 bg-slate-900/60 p-3 rounded-xl border border-slate-800/60">
          <HardDrive className="h-4 w-4 text-emerald-400" />
          <div>
            <div className="text-[10px] text-slate-500 uppercase font-medium">ETA Remaining</div>
            <div className="font-mono text-xs font-bold text-slate-200">
              {progress.eta_seconds}s
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2.5 bg-slate-900/60 p-3 rounded-xl border border-slate-800/60">
          <ShieldCheck className="h-4 w-4 text-purple-400" />
          <div>
            <div className="text-[10px] text-slate-500 uppercase font-medium">Framing Security</div>
            <div className="font-mono text-xs font-bold text-slate-200">AEAD STREAM</div>
          </div>
        </div>
      </div>
    </section>
  );
};
