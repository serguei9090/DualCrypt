import type React from "react";

export interface StatusMessageProps extends Omit<React.HTMLAttributes<HTMLElement>, "role"> {
  /** Underlying element. Defaults to "div". */
  as?: "div" | "p" | "span";
  /** ARIA live region role: "status" (ARIA22) or "log" (ARIA23). Defaults to "status". */
  role?: "status" | "log";
  /** Whether assistive tech should announce the entire region on updates. Defaults to true for status, false for log. */
  atomic?: boolean;
  children: React.ReactNode;
}

export function StatusMessage({
  as = "div",
  role = "status",
  atomic,
  children,
  ...rest
}: StatusMessageProps) {
  const Component = as;
  const isAtomic = atomic ?? role === "status";
  return (
    <Component role={role} aria-live="polite" aria-atomic={isAtomic} {...rest}>
      {children}
    </Component>
  );
}
