import { Check } from "lucide-react";
import type React from "react";
import { createContext, useContext, useRef } from "react";
import { cn } from "../../lib/utils";

interface OptionGroupContextValue {
  value: string;
  onValueChange: (value: string) => void;
  disabled: boolean;
  fallbackTabbableValue?: string;
}

const OptionGroupContext = createContext<OptionGroupContextValue | null>(null);

function useOptionGroupContext(): OptionGroupContextValue {
  const ctx = useContext(OptionGroupContext);
  if (!ctx) {
    throw new Error("OptionGroupItem must be used within an <OptionGroup>.");
  }
  return ctx;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export interface OptionGroupProps<TValue extends string = string>
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "role" | "onChange"> {
  /** Currently selected option value. */
  value: TValue;
  /** Called when the user selects an option via click or arrow/Home/End keys. */
  onValueChange: (value: TValue) => void;
  /** Programmatic accessible name for the radiogroup. */
  ariaLabel?: string;
  /** ID of an external heading/label element naming the radiogroup. */
  ariaLabelledBy?: string;
  /** Disables all options in the group. */
  disabled?: boolean;
  /** Optional fallback option value that receives tabIndex=0 when no option matches `value`. */
  fallbackTabbableValue?: string;
  children: React.ReactNode;
}

export function OptionGroup<TValue extends string = string>({
  value,
  onValueChange,
  ariaLabel,
  ariaLabelledBy,
  disabled = false,
  fallbackTabbableValue,
  onKeyDown,
  children,
  ...rest
}: OptionGroupProps<TValue>) {
  const groupRef = useRef<HTMLDivElement>(null);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || disabled || isEditableTarget(event.target)) return;

    const isNext = event.key === "ArrowRight" || event.key === "ArrowDown";
    const isPrev = event.key === "ArrowLeft" || event.key === "ArrowUp";
    const isHome = event.key === "Home";
    const isEnd = event.key === "End";

    if (!isNext && !isPrev && !isHome && !isEnd) return;

    const container = groupRef.current;
    if (!container) return;

    const radios = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[role="radio"]:not([disabled]):not([aria-disabled="true"])',
      ),
    );
    if (radios.length === 0) return;

    const currentIndex = radios.findIndex(
      (radio) => radio === event.target || radio.contains(event.target as Node),
    );

    let nextIndex = 0;
    if (isHome) {
      nextIndex = 0;
    } else if (isEnd) {
      nextIndex = radios.length - 1;
    } else if (isNext) {
      nextIndex = currentIndex >= 0 ? (currentIndex + 1) % radios.length : 0;
    } else if (isPrev) {
      nextIndex = currentIndex >= 0 ? (currentIndex - 1 + radios.length) % radios.length : 0;
    }

    const targetRadio = radios[nextIndex];
    const targetValue = targetRadio?.dataset.optionValue;
    if (targetRadio && targetValue !== undefined) {
      event.preventDefault();
      targetRadio.focus();
      onValueChange(targetValue as TValue);
    }
  };

  return (
    <OptionGroupContext.Provider
      value={{
        value,
        onValueChange: onValueChange as (v: string) => void,
        disabled,
        fallbackTabbableValue,
      }}
    >
      <div
        ref={groupRef}
        role="radiogroup"
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        onKeyDown={handleKeyDown}
        {...rest}
      >
        {children}
      </div>
    </OptionGroupContext.Provider>
  );
}

export interface OptionGroupItemProps
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "role" | "aria-checked" | "value"> {
  /** Unique value for this option. */
  value: string;
  /** Additional classes applied when this option is selected. */
  activeClassName?: string;
  /** Additional classes applied when this option is not selected. */
  inactiveClassName?: string;
  /**
   * Built-in non-color active indicator (WCAG 2.2 SC 1.4.1 Use of Color).
   * - "inline": renders a Check icon inline alongside children when selected.
   * - "badge": renders a compact "Active" check pill in the top-right corner when selected.
   * - "none": caller renders its own non-color active indicator.
   */
  indicator?: "inline" | "badge" | "none";
  /** Optional className for the built-in active indicator. */
  indicatorClassName?: string;
  children: React.ReactNode;
}

export function OptionGroupItem({
  value,
  disabled = false,
  className,
  activeClassName,
  inactiveClassName,
  indicator = "inline",
  indicatorClassName,
  onClick,
  children,
  ...rest
}: OptionGroupItemProps) {
  const {
    value: activeValue,
    onValueChange,
    disabled: groupDisabled,
    fallbackTabbableValue,
  } = useOptionGroupContext();

  const isDisabled = disabled || groupDisabled;
  const isSelected = activeValue === value;
  const isTabbable = !isDisabled && (isSelected || fallbackTabbableValue === value);

  return (
    // biome-ignore lint/a11y/useSemanticElements: Custom WAI-ARIA radiogroup option button with roving tabindex and non-color active indicator
    <button
      type="button"
      role="radio"
      aria-checked={isSelected}
      tabIndex={isTabbable ? 0 : -1}
      disabled={isDisabled}
      data-option-value={value}
      data-state={isSelected ? "checked" : "unchecked"}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && !isDisabled) {
          onValueChange(value);
        }
      }}
      className={cn(
        indicator === "badge" && "relative",
        className,
        isSelected ? activeClassName : inactiveClassName,
      )}
      {...rest}
    >
      {children}
      {isSelected && indicator === "inline" && (
        <Check
          className={cn("h-3 w-3 shrink-0", indicatorClassName)}
          aria-hidden="true"
          data-testid="option-active-indicator"
        />
      )}
      {isSelected && indicator === "badge" && (
        <span
          aria-hidden="true"
          data-testid="option-active-indicator"
          className={cn(
            "inline-flex items-center gap-0.5 rounded-full border border-current/30 bg-current/10 px-1.5 py-0.5 text-[10px] font-mono font-semibold leading-none",
            indicatorClassName,
          )}
        >
          <Check className="h-2.5 w-2.5 shrink-0" aria-hidden="true" />
          <span>Active</span>
        </span>
      )}
    </button>
  );
}
