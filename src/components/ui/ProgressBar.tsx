import type React from "react";

export interface ProgressBarProps extends Omit<React.HTMLAttributes<HTMLDivElement>, "role"> {
  /** Current progress value. */
  value: number;
  /** Minimum value. Defaults to 0. */
  min?: number;
  /** Maximum value. Defaults to 100. */
  max?: number;
  /** Accessible name describing the progress indicator. */
  label: string;
  /** Optional human-readable text alternative for aria-valuetext. */
  valueText?: string;
  /** Class name for the default inner fill bar (ignored when custom children are provided). */
  barClassName?: string;
  /** Optional custom visual track contents (e.g., segmented frame indicators). */
  children?: React.ReactNode;
}

export function ProgressBar({
  value,
  min = 0,
  max = 100,
  label,
  valueText,
  barClassName,
  children,
  ...rest
}: ProgressBarProps) {
  const safeMax = max >= min ? max : min;
  const numericValue = Number.isFinite(value) ? value : min;
  const clampedValue = Math.min(safeMax, Math.max(min, numericValue));
  const range = safeMax - min;
  const percentage = range > 0 ? ((clampedValue - min) / range) * 100 : 0;

  return (
    <div
      role="progressbar"
      aria-valuenow={clampedValue}
      aria-valuemin={min}
      aria-valuemax={safeMax}
      aria-label={label}
      aria-valuetext={valueText}
      {...rest}
    >
      {children ?? <div className={barClassName} style={{ width: `${percentage}%` }} />}
    </div>
  );
}
