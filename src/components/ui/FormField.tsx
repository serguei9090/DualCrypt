import React, { useId } from "react";
import { cn } from "../../lib/utils";

export type NonEmptyString<T extends string = string> = T extends "" ? never : T;

type FieldControl = React.ReactElement<{ id?: string }> | ((id: string) => React.ReactNode);

export interface FormFieldProps<TLabel extends string = string> {
  /** Programmatic accessible label for the form control. Must be non-empty. */
  label: NonEmptyString<TLabel>;
  /** Optional explicit id; defaults to a unique React useId() value. */
  id?: string;
  /** Visually hides the label using Tailwind sr-only while keeping it exposed to assistive tech. */
  srOnly?: boolean;
  /** Layout arrangement between the label and control. Defaults to "vertical". */
  layout?: "vertical" | "between" | "inline-checkbox";
  /** Optional icon rendered alongside the visible label text. */
  labelIcon?: React.ReactNode;
  /** Optional secondary element rendered on the right side of the label row. */
  labelAside?: React.ReactNode;
  /** Optional helper description rendered beneath the label (used with layout="between" or "inline-checkbox"). */
  description?: React.ReactNode;
  /** Wrapper container className. */
  className?: string;
  /** Label element className. */
  labelClassName?: string;
  /** Description text className. */
  descriptionClassName?: string;
  /** Either a single form control element (cloned with id) or a render function receiving the generated id. */
  children: FieldControl;
}

export function FormField<TLabel extends string>({
  label,
  id,
  srOnly = false,
  layout = "vertical",
  labelIcon,
  labelAside,
  description,
  className,
  labelClassName,
  descriptionClassName,
  children,
}: FormFieldProps<TLabel>) {
  const generatedId = useId();
  const fieldId = id ?? generatedId;

  const renderedControl =
    typeof children === "function"
      ? children(fieldId)
      : React.cloneElement(children, { id: fieldId });

  if (srOnly) {
    return (
      <div className={className}>
        <label htmlFor={fieldId} className="sr-only">
          {label}
        </label>
        {renderedControl}
      </div>
    );
  }

  if (layout === "between") {
    return (
      <div className={cn("flex items-center justify-between gap-3", className)}>
        <div>
          <label
            htmlFor={fieldId}
            className={cn(
              "text-xs font-bold text-slate-200 flex items-center gap-1.5 cursor-pointer",
              labelClassName,
            )}
          >
            {labelIcon}
            <span>{label}</span>
          </label>
          {description && (
            <p className={cn("text-[11px] text-slate-400 mt-0.5", descriptionClassName)}>
              {description}
            </p>
          )}
        </div>
        {renderedControl}
      </div>
    );
  }

  if (layout === "inline-checkbox") {
    return (
      <div className={cn("flex items-center gap-2 select-none", className)}>
        {renderedControl}
        <label
          htmlFor={fieldId}
          className={cn(
            "flex items-center gap-1.5 text-xs font-semibold text-slate-200 cursor-pointer",
            labelClassName,
          )}
        >
          {labelIcon}
          <span>{label}</span>
        </label>
      </div>
    );
  }

  return (
    <div className={cn("space-y-1.5", className)}>
      {labelAside ? (
        <div className="flex items-center justify-between gap-2">
          <label
            htmlFor={fieldId}
            className={cn(
              "text-xs font-semibold text-slate-300 flex items-center gap-1.5",
              labelClassName,
            )}
          >
            {labelIcon}
            <span>{label}</span>
          </label>
          {labelAside}
        </div>
      ) : (
        <label
          htmlFor={fieldId}
          className={cn(
            "block text-xs font-semibold text-slate-300",
            labelIcon && "flex items-center gap-1.5",
            labelClassName,
          )}
        >
          {labelIcon}
          <span>{label}</span>
        </label>
      )}
      {renderedControl}
      {description && (
        <p className={cn("text-[10px] text-slate-500", descriptionClassName)}>{description}</p>
      )}
    </div>
  );
}
