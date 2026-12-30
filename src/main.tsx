import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";
import { LiveAnnouncerProvider } from "./components/ui/LiveAnnouncer";
import "./index.css";

const rootElement = document.getElementById("root");
if (rootElement) {
  ReactDOM.createRoot(rootElement).render(
    <React.StrictMode>
      <LiveAnnouncerProvider>
        <ErrorBoundary>
          <App />
        </ErrorBoundary>
      </LiveAnnouncerProvider>
    </React.StrictMode>,
  );
}
