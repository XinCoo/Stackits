/** Shell integration of the injected open runtime (S0-UI-1). */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRendererForBackend, HeadlessBackend } from "@stackits/renderer";
import { createDocument } from "@stackits/services";
import { ERROR_CODES } from "@stackits/shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createEditorRuntime,
  createEditorStores,
  createIoStatusStore,
  THEME_ATTRIBUTE,
} from "@stackits/ui";
import type { EditorRuntime } from "@stackits/ui";

import { AppShell } from "../layout/AppShell.js";
import {
  EditorRuntimeProvider,
  EditorStoresProvider,
  WebThemeProvider,
} from "../stores-context.js";

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});

function mountShell(runtime: EditorRuntime) {
  return render(
    <EditorStoresProvider stores={runtime.stores}>
      <EditorRuntimeProvider runtime={runtime}>
        <WebThemeProvider>
          <AppShell />
        </WebThemeProvider>
      </EditorRuntimeProvider>
    </EditorStoresProvider>,
  );
}

function fakeRuntime(): EditorRuntime {
  const stores = createEditorStores();
  stores.open(createDocument({ name: "test", preset: "single-column" }), "test.svg");
  const renderer = createRendererForBackend(new HeadlessBackend(), 800, 600);
  renderer.mount("stackits-canvas");
  return {
    stores,
    io: createIoStatusStore(),
    renderer,
    openFile: vi.fn(() => Promise.resolve(true)),
    openStackits: vi.fn(() => Promise.resolve(true)),
    handleMenuAction: vi.fn(() => Promise.resolve(true)),
    dispose: vi.fn(),
  };
}

describe("open flow in the shell", () => {
  it("routes the Open button to the runtime and shows progress", async () => {
    const runtime = fakeRuntime();
    mountShell(runtime);

    fireEvent.click(screen.getByTitle("Open SVG or .stackits"));
    await waitFor(() => expect(runtime.openFile).toHaveBeenCalledOnce());

    act(() => {
      runtime.io.getState().begin("parsing");
      runtime.io.getState().setProgress({
        processedNodes: 1,
        totalNodes: 2,
        diagnosticCount: 0,
        done: false,
      });
    });
    expect(screen.getByRole("status").textContent).toContain("1/2");
  });

  it("shows the stable error code, never the raw message", () => {
    const runtime = fakeRuntime();
    mountShell(runtime);

    act(() => runtime.io.getState().fail(ERROR_CODES.PARSE_INVALID_XML, "secret details"));
    expect(screen.getByRole("alert").textContent).toBe(ERROR_CODES.PARSE_INVALID_XML);
    expect(document.body.textContent).not.toContain("secret details");
  });

  it("shows security strip count and warnings in the status bar", () => {
    const runtime = fakeRuntime();
    mountShell(runtime);

    act(() =>
      runtime.io
        .getState()
        .setSecurity(
          { stripped: [{ what: "script", reason: "forbidden" }], warnings: ["unsafe url"] },
          ["node 3 skipped"],
        ),
    );
    expect(screen.getByText(/security: 1 stripped/)).toBeTruthy();
    expect(screen.getByText("1 warnings")).toBeTruthy();
  });
});

describe("viewport sync in the shell", () => {
  it("drives the renderer from wheel zoom and pointer pan", () => {
    const stores = createEditorStores();
    const renderer = createRendererForBackend(new HeadlessBackend(), 800, 600);
    renderer.mount("stackits-canvas");
    const setViewport = vi.spyOn(renderer, "setViewport");
    const session = {
      document: createDocument({ name: "viewport", preset: "single-column" }),
      renderer,
    };
    const ipc = {
      pickOpenFile: vi.fn(() => Promise.resolve(null)),
      parseSvg: vi.fn(() => Promise.reject(new Error("unused"))),
      loadProjectFile: vi.fn(() => Promise.resolve(null)),
    };
    const runtime = createEditorRuntime({ session, stores, ipc });
    mountShell(runtime);

    const canvas = screen.getByLabelText("Canvas host");
    const before = stores.app.getState().viewport;
    fireEvent.wheel(canvas, { deltaY: -120, clientX: 100, clientY: 100 });
    const zoomed = stores.app.getState().viewport;
    expect(zoomed.scale).toBeGreaterThan(before.scale);
    const callsAfterZoom = setViewport.mock.calls.length;
    expect(callsAfterZoom).toBeGreaterThan(0);

    fireEvent.pointerDown(canvas, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { clientX: 160, clientY: 140 });
    fireEvent.pointerUp(canvas, { button: 0 });
    const panned = stores.app.getState().viewport;
    expect(panned.x).toBeGreaterThan(zoomed.x);
    expect(setViewport.mock.calls.length).toBeGreaterThan(callsAfterZoom);
  });
});
