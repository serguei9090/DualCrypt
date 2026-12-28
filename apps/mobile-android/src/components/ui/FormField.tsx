import { type ClassValue, clsx } from "clsx";
import React, { useId } from "react";
import { twMerge } from "tailwind-merge";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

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
  /** Optional helper description rendered beneath the label. */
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
              "text-xs font-semibold flex items-center gap-1.5 cursor-pointer",
              labelClassName,
            )}
          >
            {labelIcon}
            <span>{label}</span>
          </label>
          {description && (
            <p className={cn("text-[10px] mt-0.5", descriptionClassName)}>{description}</p>
          )}
        </div>
        {renderedControl}
      </div>
    );
  }

  if (layout === "inline-checkbox") {
    return (
      <div className={cn("flex items-center gap-2.5", className)}>
        {renderedControl}
        <div className="text-left">
          <label
            htmlFor={fieldId}
            className={cn(
              "text-xs font-semibold flex items-center gap-1.5 cursor-pointer",
              labelClassName,
            )}
          >
            {labelIcon}
            <span>{label}</span>
          </label>
          {description && (
            <span className={cn("text-[10px] block", descriptionClassName)}>{description}</span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={cn("space-y-1", className)}>
      <label
        htmlFor={fieldId}
        className={cn(
          "block text-xs font-semibold",
          labelIcon && "flex items-center gap-1.5",
          labelClassName,
        )}
      >
        {labelIcon}
        <span>{label}</span>
      </label>
      {renderedControl}
      {description && <p className={cn("text-[10px]", descriptionClassName)}>{description}</p>}
    </div>
  );
}
