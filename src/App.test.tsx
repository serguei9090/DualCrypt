import { describe, expect, it, spyOn } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { App } from "./App";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";

describe("App startup render smoke test", () => {
  it("renders App without throwing and includes primary tablist and tabpanel landmarks", () => {
    const html = renderToStaticMarkup(<App />);

    expect(html).toContain('role="tablist"');
    expect(html).toContain('role="tab"');
    expect(html).toContain('role="tabpanel"');
    expect(html).toContain('id="primary-tabs-tab-encrypt"');
    expect(html).toContain('id="primary-tabs-panel-encrypt"');
    expect(html).toContain('id="primary-tabs-panel-decrypt"');
    expect(html).toContain('id="primary-tabs-panel-keytools"');
  });
});

describe("ErrorBoundary", () => {
  it("renders children normally when no render error occurs", () => {
    const html = renderToStaticMarkup(
      <ErrorBoundary>
        <div>Healthy child content</div>
      </ErrorBoundary>,
    );

    expect(html).toContain("Healthy child content");
    expect(html).not.toContain("Something went wrong");
  });

  it("derives error state from a child render error and renders the recovery fallback", () => {
    const ThrowingChild = (): never => {
      throw new Error("Simulated TabList context failure");
    };

    let caughtError: unknown = null;
    try {
      renderToStaticMarkup(
        <ErrorBoundary>
          <ThrowingChild />
        </ErrorBoundary>,
      );
    } catch (error) {
      caughtError = error;
    }

    expect(caughtError).toBeInstanceOf(Error);

    const derivedState = ErrorBoundary.getDerivedStateFromError(caughtError);
    expect(derivedState).toEqual({
      hasError: true,
      errorMessage: "Simulated TabList context failure",
    });

    const consoleSpy = spyOn(console, "error").mockImplementation(() => {});
    try {
      let resetCalled = false;
      const boundary = new ErrorBoundary({
        children: <div>Recovered view</div>,
        onReset: () => {
          resetCalled = true;
        },
      });
      boundary.state = derivedState;
      boundary.componentDidCatch(caughtError as Error, {
        componentStack: "\n    in ThrowingChild",
      });
      expect(consoleSpy).toHaveBeenCalledTimes(1);

      const fallbackHtml = renderToStaticMarkup(boundary.render());
      expect(fallbackHtml).toContain('role="alert"');
      expect(fallbackHtml).toContain("Something went wrong");
      expect(fallbackHtml).toContain("Simulated TabList context failure");
      expect(fallbackHtml).toContain("Try Again");
      expect(fallbackHtml).toContain("Reload Application");

      boundary.setState = ((updater: unknown) => {
        if (typeof updater === "function") {
          boundary.state = {
            ...boundary.state,
            ...(updater as (prev: typeof boundary.state) => Partial<typeof boundary.state>)(
              boundary.state,
            ),
          };
        } else if (updater && typeof updater === "object") {
          boundary.state = { ...boundary.state, ...updater };
        }
      }) as typeof boundary.setState;

      boundary.handleReset();
      expect(resetCalled).toBe(true);
      expect(boundary.state).toEqual({ hasError: false, errorMessage: null });

      const recoveredHtml = renderToStaticMarkup(boundary.render());
      expect(recoveredHtml).toContain("Recovered view");
    } finally {
      consoleSpy.mockRestore();
    }
  });
});
