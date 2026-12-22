/**
 * Real composition-root mounting for the Konva backend (S0-5.2 AC2).
 *
 * The Node-side backend tests inject fakes; this one exercises the exact path the desktop shell uses:
 * `<App/>` → `bootEditor` → `KonvaBackend.create()` → Stage attached to `#stackits-canvas`. Vitest
 * aliases the real Konva package to a side-effect-free stub so jsdom never needs a native canvas;
 * the marker the stub inserts is enough to prove mount/unmount wiring and StrictMode safety.
 */
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { THEME_ATTRIBUTE } from "@stackits/ui";
import { KonvaBackend } from "@stackits/renderer";

import { App } from "../App.js";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", undefined);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

describe("Konva composition root (AC2)", () => {
  it("mounts a stage into the canvas host and disposes it on unmount", () => {
    const view = render(<App backendFactory={() => KonvaBackend.create()} />);

    expect(document.querySelectorAll("#stackits-canvas")).toHaveLength(1);
    expect(document.querySelectorAll('[data-konva-stage="true"]')).toHaveLength(1);

    view.unmount();
    expect(document.querySelectorAll('[data-konva-stage="true"]')).toHaveLength(0);
  });

  it("leaves exactly one stage after a StrictMode mount/unmount/remount cycle", () => {
    render(
      <StrictMode>
        <App backendFactory={() => KonvaBackend.create()} />
      </StrictMode>,
    );

    expect(document.querySelectorAll('[data-konva-stage="true"]')).toHaveLength(1);
  });
});
