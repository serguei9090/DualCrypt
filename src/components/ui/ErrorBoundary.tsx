import { AlertTriangle, RefreshCw, RotateCcw } from "lucide-react";
import React from "react";

export interface ErrorBoundaryProps {
  children: React.ReactNode;
  onReset?: () => void;
}

export interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string | null;
}

export class ErrorBoundary extends React.Component<ErrorBoundaryProps, ErrorBoundaryState> {
  constructor(props: ErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      errorMessage: null,
    };
  }

  static getDerivedStateFromError(error: unknown): ErrorBoundaryState {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      hasError: true,
      errorMessage: errorMessage || "An unexpected error occurred.",
    };
  }

  componentDidCatch(error: Error, errorInfo: React.ErrorInfo): void {
    console.error("[ErrorBoundary] Uncaught render error:", error, errorInfo);
  }

  handleReset = (): void => {
    this.setState({
      hasError: false,
      errorMessage: null,
    });
    this.props.onReset?.();
  };

  handleReload = (): void => {
    if (typeof window !== "undefined") {
      window.location.reload();
    }
  };

  render(): React.ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="min-h-screen bg-[#080b13] text-slate-100 flex items-center justify-center p-6 font-sans">
        <div
          role="alert"
          className="max-w-lg w-full rounded-2xl border border-rose-500/40 bg-slate-900/90 p-6 shadow-2xl space-y-5"
        >
          <div className="flex items-start gap-3">
            <div className="rounded-xl bg-rose-500/15 p-2.5 text-rose-400 shrink-0">
              <AlertTriangle className="h-6 w-6" aria-hidden="true" />
            </div>
            <div className="space-y-1">
              <h1 className="text-lg font-semibold text-slate-100">Something went wrong</h1>
              <p className="text-sm text-slate-300">
                DualCrypt encountered an unexpected interface error and could not render this view.
                You can try resetting the view or reloading the application.
              </p>
            </div>
          </div>

          {this.state.errorMessage && (
            <div className="rounded-xl border border-slate-800 bg-slate-950/80 px-4 py-3 text-xs font-mono text-rose-300 break-words">
              {this.state.errorMessage}
            </div>
          )}

          <div className="flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={this.handleReset}
              className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 hover:bg-slate-700 px-4 py-2 text-sm font-medium text-slate-100 transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-500 focus-visible:outline-none"
            >
              <RotateCcw className="h-4 w-4" aria-hidden="true" />
              <span>Try Again</span>
            </button>
            <button
              type="button"
              onClick={this.handleReload}
              className="inline-flex items-center gap-2 rounded-xl bg-cyan-600 hover:bg-cyan-500 px-4 py-2 text-sm font-semibold text-white transition-colors cursor-pointer focus-visible:ring-2 focus-visible:ring-cyan-400 focus-visible:outline-none"
            >
              <RefreshCw className="h-4 w-4" aria-hidden="true" />
              <span>Reload Application</span>
            </button>
          </div>
        </div>
      </div>
    );
  }
}
