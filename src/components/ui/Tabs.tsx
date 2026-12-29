import type React from "react";
import { createContext, useContext, useId, useRef } from "react";

export type TabsOrientation = "horizontal" | "vertical";

interface TabsContextValue {
  value: string;
  onValueChange: (value: string) => void;
  orientation: TabsOrientation;
  idPrefix: string;
  fallbackTabbableValue?: string;
}

const TabsContext = createContext<TabsContextValue | null>(null);

function useTabsContext(componentName: string): TabsContextValue {
  const ctx = useContext(TabsContext);
  if (!ctx) {
    throw new Error(`${componentName} must be used within a <Tabs> provider.`);
  }
  return ctx;
}

export function getTabId(idPrefix: string, value: string): string {
  return `${idPrefix}-tab-${value}`;
}

export function getTabPanelId(idPrefix: string, value: string): string {
  return `${idPrefix}-panel-${value}`;
}

function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target.isContentEditable;
}

export interface TabsProps<TValue extends string = string> {
  /** Currently active tab value. */
  value: TValue;
  /** Called when the user selects a tab via click or keyboard navigation. */
  onValueChange: (value: TValue) => void;
  /** Layout orientation for aria-orientation and arrow-key navigation. Defaults to "horizontal". */
  orientation?: TabsOrientation;
  /** Optional stable ID prefix for tab/tabpanel ARIA linkage. */
  idPrefix?: string;
  /** Optional fallback tab value that receives tabIndex=0 when `value` is not present in the TabList. */
  fallbackTabbableValue?: string;
  children: React.ReactNode;
}

export function Tabs<TValue extends string = string>({
  value,
  onValueChange,
  orientation = "horizontal",
  idPrefix,
  fallbackTabbableValue,
  children,
}: TabsProps<TValue>) {
  const generatedId = useId();
  const resolvedPrefix = idPrefix ?? `tabs-${generatedId.replace(/:/g, "")}`;

  return (
    <TabsContext.Provider
      value={{
        value,
        onValueChange: onValueChange as (v: string) => void,
        orientation,
        idPrefix: resolvedPrefix,
        fallbackTabbableValue,
      }}
    >
      {children}
    </TabsContext.Provider>
  );
}

export interface TabListProps extends React.HTMLAttributes<HTMLDivElement> {
  /** Accessible label for the tablist when not labelled by an external heading. */
  ariaLabel?: string;
  /** ID of an external element labelling this tablist. */
  ariaLabelledBy?: string;
  children: React.ReactNode;
}

export function TabList({ ariaLabel, ariaLabelledBy, onKeyDown, children, ...rest }: TabListProps) {
  const { orientation, onValueChange } = useTabsContext("TabList");
  const listRef = useRef<HTMLDivElement>(null);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    onKeyDown?.(event);
    if (event.defaultPrevented || isEditableTarget(event.target)) return;

    const prevKey = orientation === "vertical" ? "ArrowUp" : "ArrowLeft";
    const nextKey = orientation === "vertical" ? "ArrowDown" : "ArrowRight";

    if (
      event.key !== prevKey &&
      event.key !== nextKey &&
      event.key !== "Home" &&
      event.key !== "End"
    ) {
      return;
    }

    const container = listRef.current;
    if (!container) return;

    const tabs = Array.from(
      container.querySelectorAll<HTMLButtonElement>(
        '[role="tab"]:not([disabled]):not([aria-disabled="true"])',
      ),
    );
    if (tabs.length === 0) return;

    const currentIndex = tabs.findIndex(
      (tab) => tab === event.target || tab.contains(event.target as Node),
    );

    let nextIndex = 0;
    if (event.key === "Home") {
      nextIndex = 0;
    } else if (event.key === "End") {
      nextIndex = tabs.length - 1;
    } else if (event.key === nextKey) {
      nextIndex = currentIndex >= 0 ? (currentIndex + 1) % tabs.length : 0;
    } else if (event.key === prevKey) {
      nextIndex = currentIndex >= 0 ? (currentIndex - 1 + tabs.length) % tabs.length : 0;
    }

    const targetTab = tabs[nextIndex];
    const targetValue = targetTab?.dataset.tabValue;
    if (targetTab && targetValue !== undefined) {
      event.preventDefault();
      targetTab.focus();
      onValueChange(targetValue);
    }
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-orientation={orientation}
      aria-label={ariaLabel}
      aria-labelledby={ariaLabelledBy}
      onKeyDown={handleKeyDown}
      {...rest}
    >
      {children}
    </div>
  );
}

export interface TabProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    "role" | "aria-selected" | "aria-controls" | "value"
  > {
  /** Unique value identifying this tab. */
  value: string;
  children: React.ReactNode;
}

export function Tab({ value, disabled = false, onClick, children, ...rest }: TabProps) {
  const {
    value: activeValue,
    onValueChange,
    idPrefix,
    fallbackTabbableValue,
  } = useTabsContext("Tab");
  const isSelected = activeValue === value;
  const isTabbable = !disabled && (isSelected || fallbackTabbableValue === value);

  return (
    <button
      type="button"
      role="tab"
      id={getTabId(idPrefix, value)}
      aria-selected={isSelected}
      aria-controls={getTabPanelId(idPrefix, value)}
      tabIndex={isTabbable ? 0 : -1}
      disabled={disabled}
      data-tab-value={value}
      onClick={(event) => {
        onClick?.(event);
        if (!event.defaultPrevented && !disabled) {
          onValueChange(value);
        }
      }}
      {...rest}
    >
      {children}
    </button>
  );
}

export interface TabPanelProps
  extends Omit<React.HTMLAttributes<HTMLDivElement>, "role" | "aria-labelledby"> {
  /** Value of the tab that controls this panel. */
  value: string;
  /** Keep children mounted in DOM when inactive (hidden). Defaults to false. */
  forceMount?: boolean;
  children?: React.ReactNode;
}

export function TabPanel({ value, forceMount = false, children, ...rest }: TabPanelProps) {
  const { value: activeValue, idPrefix } = useTabsContext("TabPanel");
  const isSelected = activeValue === value;

  return (
    <div
      role="tabpanel"
      id={getTabPanelId(idPrefix, value)}
      aria-labelledby={getTabId(idPrefix, value)}
      tabIndex={isSelected ? 0 : -1}
      hidden={!isSelected}
      {...rest}
    >
      {isSelected || forceMount ? children : null}
    </div>
  );
}
