/**
 * Browser entry point for the Tauri webview (S0-2.1).
 *
 * Deliberately tiny: create the React root, render the placeholder shell, and report a fatal mount
 * failure in the one place a browser will show it. All host wiring lives in `./tauri-bridge.ts`, and
 * all editor wiring lives in `@stackits/ui`'s `bootEditor` — this file is the seam between them.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.js";
import "./style.css";

const container = document.getElementById("app");

if (container === null) {
  // The document has no mount point, which means `index.html` and this file disagree. Throwing here
  // is better than an empty window with no explanation.
  throw new Error("index.html is missing the #app mount point");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
