import type React from "react";

export interface AlertBannerProps extends Omit<React.HTMLAttributes<HTMLElement>, "role"> {
  /** Underlying semantic element. Defaults to "div". */
  as?: "div" | "p";
  children: React.ReactNode;
}

export function AlertBanner({ as = "div", children, ...rest }: AlertBannerProps) {
  const Component = as;
  return (
    <Component role="alert" aria-atomic="true" {...rest}>
      {children}
    </Component>
  );
}
