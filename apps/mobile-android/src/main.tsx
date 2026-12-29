import React from "react";
import ReactDOM from "react-dom/client";
import { App } from "./App";
import { LiveAnnouncerProvider } from "./components/ui/LiveAnnouncer";
import "./index.css";

const root = document.getElementById("root");
if (root) {
  ReactDOM.createRoot(root).render(
    <React.StrictMode>
      <LiveAnnouncerProvider>
        <App />
      </LiveAnnouncerProvider>
    </React.StrictMode>,
  );
}
