import * as Dialog from "@radix-ui/react-dialog";
import { type ClassValue, clsx } from "clsx";
import { X } from "lucide-react";
import type React from "react";
import { useEffect, useRef } from "react";
import { twMerge } from "tailwind-merge";

function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

export interface AccessibleDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: React.ReactNode;
  description?: React.ReactNode;
  srDescription?: string;
  headerIcon?: React.ReactNode;
  showCloseButton?: boolean;
  closeLabel?: string;
  closeOnOverlayClick?: boolean;
  overlayClassName?: string;
  contentClassName?: string;
  headerClassName?: string;
  titleClassName?: string;
  descriptionClassName?: string;
  closeButtonClassName?: string;
  closeIconClassName?: string;
  children: React.ReactNode;
}

export const AccessibleDialog: React.FC<AccessibleDialogProps> = ({
  open,
  onOpenChange,
  title,
  description,
  srDescription = "Modal dialog",
  headerIcon,
  showCloseButton = true,
  closeLabel = "Close dialog",
  closeOnOverlayClick = true,
  overlayClassName,
  contentClassName,
  headerClassName,
  titleClassName,
  descriptionClassName,
  closeButtonClassName,
  closeIconClassName,
  children,
}) => {
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const wasOpenRef = useRef(false);

  if (open && !wasOpenRef.current && typeof document !== "undefined") {
    const active = document.activeElement;
    previousFocusRef.current = active instanceof HTMLElement ? active : null;
  }
  wasOpenRef.current = open;

  useEffect(() => {
    return () => {
      const target = previousFocusRef.current;
      if (target?.isConnected) {
        requestAnimationFrame(() => {
          if (target.isConnected) {
            target.focus();
          }
        });
      }
    };
  }, []);

  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Overlay
          className={cn(
            "fixed inset-0 z-50 bg-black/80 backdrop-blur-sm animate-in fade-in duration-200",
            overlayClassName,
          )}
        />
        <Dialog.Content
          aria-modal="true"
          onCloseAutoFocus={(event) => {
            const target = previousFocusRef.current;
            if (target?.isConnected) {
              event.preventDefault();
              target.focus();
            }
          }}
          onPointerDownOutside={(event) => {
            if (!closeOnOverlayClick) {
              event.preventDefault();
            }
          }}
          onInteractOutside={(event) => {
            if (!closeOnOverlayClick) {
              event.preventDefault();
            }
          }}
          className={cn(
            "fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-950 p-5 text-white shadow-2xl focus:outline-none",
            contentClassName,
          )}
        >
          <div
            className={cn(
              "flex items-start justify-between gap-2 border-b border-slate-800 pb-3 shrink-0",
              headerClassName,
            )}
          >
            <div className="flex items-center gap-2 min-w-0 flex-1">
              {headerIcon}
              <div className="min-w-0 flex-1">
                <Dialog.Title
                  className={cn(
                    "text-xs font-bold font-mono [overflow-wrap:anywhere]",
                    titleClassName,
                  )}
                >
                  {title}
                </Dialog.Title>
                {description ? (
                  <Dialog.Description
                    className={cn(
                      "text-[10px] text-slate-400 [overflow-wrap:anywhere]",
                      descriptionClassName,
                    )}
                  >
                    {description}
                  </Dialog.Description>
                ) : (
                  <Dialog.Description className="sr-only">{srDescription}</Dialog.Description>
                )}
              </div>
            </div>

            {showCloseButton && (
              <Dialog.Close asChild>
                <button
                  type="button"
                  aria-label={closeLabel}
                  className={cn(
                    "p-1 rounded-lg text-slate-400 hover:text-white cursor-pointer transition-colors shrink-0 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
                    closeButtonClassName,
                  )}
                >
                  <X className={cn("w-4 h-4", closeIconClassName)} aria-hidden="true" />
                </button>
              </Dialog.Close>
            )}
          </div>

          {children}
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
};
