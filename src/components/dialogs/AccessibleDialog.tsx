import * as Dialog from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import type React from "react";
import { useEffect, useRef } from "react";
import { cn } from "../../lib/utils";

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
            "fixed inset-0 z-50 bg-black/80 backdrop-blur-md animate-in fade-in duration-200",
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
            "fixed left-1/2 top-1/2 z-50 -translate-x-1/2 -translate-y-1/2 w-[calc(100%-2rem)] max-h-[90vh] overflow-y-auto rounded-2xl border border-slate-800 bg-slate-950 p-6 text-slate-100 shadow-2xl focus:outline-none",
            contentClassName,
          )}
        >
          <div
            className={cn(
              "flex items-center justify-between gap-3 border-b border-slate-800 pb-3",
              headerClassName,
            )}
          >
            <div className="flex items-center gap-3 min-w-0">
              {headerIcon}
              <div className="min-w-0">
                <Dialog.Title className={cn("text-sm font-bold text-white", titleClassName)}>
                  {title}
                </Dialog.Title>
                {description ? (
                  <Dialog.Description
                    className={cn("text-xs text-slate-400", descriptionClassName)}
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
                    "p-1.5 rounded-xl text-slate-400 hover:text-white cursor-pointer transition-colors shrink-0 focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none",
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
