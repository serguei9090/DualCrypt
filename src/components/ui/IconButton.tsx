import React from "react";

export type NonEmptyString<T extends string = string> = T extends "" ? never : T;

export interface IconButtonProps<TLabel extends string = string>
  extends Omit<React.ButtonHTMLAttributes<HTMLButtonElement>, "aria-label"> {
  /** Required programmatic accessible name for screen readers. Must be non-empty. */
  ariaLabel: NonEmptyString<TLabel>;
  /** Decorative icon element(s); aria-hidden="true" is applied automatically. */
  children: React.ReactNode;
}

export function IconButton<TLabel extends string>({
  ariaLabel,
  type = "button",
  children,
  ...rest
}: IconButtonProps<TLabel>) {
  const decorativeChildren = React.Children.map(children, (child) => {
    if (React.isValidElement<{ "aria-hidden"?: boolean | "true" | "false" }>(child)) {
      return React.cloneElement(child, { "aria-hidden": true });
    }
    return child;
  });

  return (
    <button type={type} aria-label={ariaLabel} {...rest}>
      {decorativeChildren}
    </button>
  );
}
