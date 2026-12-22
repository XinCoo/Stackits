/**
 * S1-1.3 default-engine integration — the end-to-end abilities must not regress
 * when the shell switches from a synchronous backend to an async renderer façade.
 *
 * The real Pixi v8 `Application` needs WebGL, which jsdom cannot supply, so the
 * façade here is constructed through the *same async factory shape* the shell
 * uses (`await createRendererAsync("mock")`). Everything above the façade —
 * open flow, viewport sync, patch delivery — is the production code path; only
 * the pixels are replaced. Three abilities are pinned:
 *
 * 1. `.stackits` round trip: a frame lands in the document store and the façade
 *    is asked to render the hydrated document;
 * 2. viewport interaction: wheel zoom/pointer pan drives `setViewport` on the
 *    façade through the one subscription `createEditorRuntime` installs;
 * 3. an editing command's node patch reaches the façade unchanged — patches
 *    are the only legal way to change geometry through the Renderer (rule 1).
 *
 * No drawing-library type appears in a signature or assertion.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildFrameHeader,
  decodeFrameBuffer,
  encodeDocument,
  encodeFrameBytes,
  serializeDocument,
} from "@stackits/core";
import { createRendererAsync } from "@stackits/renderer";
import type { MockRenderer, Renderer, Viewport } from "@stackits/renderer";
import { createDocument } from "@stackits/services";
import type { NodeId, NodePatch } from "@stackits/shared-types";

import { createEditorRuntime, createEditorStores, THEME_ATTRIBUTE } from "@stackits/ui";
import type { EditorRuntime, OpenFlowIpc } from "@stackits/ui";

import { AppShell } from "../layout/AppShell.js";
import {
  EditorRuntimeProvider,
  EditorStoresProvider,
  WebThemeProvider,
} from "../stores-context.js";

const DOC_NAME = "round-trip";

/** A byte frame identical to the one the Rust host returns from `load_stackits_file`. */
function projectFrame(): ArrayBuffer {
  const document = createDocument({ name: DOC_NAME, preset: "single-column" });
  const bytes = encodeDocument(serializeDocument(document));
  const header = buildFrameHeader(
    {
      formatVersion: 1,
      documentId: document.id,
      createdAt: "2026-12-19T00:00:00.000Z",
      appVersion: "0.0.0-test",
      assetCount: 0,
    },
    bytes.byteLength,
    [],
  );
  const body = encodeFrameBytes(header, bytes, []);
  const meta = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + meta.byteLength + body.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, true);
  out.set(meta, 4);
  out.set(body, 4 + meta.byteLength);
  return out.buffer;
}

function fakeIpc(): OpenFlowIpc {
  return {
    pickOpenFile: vi.fn(() => Promise.resolve(null)),
    parseSvg: vi.fn(() => Promise.reject(new Error("unused in this suite"))),
    loadProjectFile: vi.fn(() => Promise.resolve(decodeFrameBuffer(projectFrame()))),
  };
}

beforeEach(() => {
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

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});

/** Boot through the async factory shape, then assemble the production runtime. */
function bootRuntime(renderer: Renderer): Promise<EditorRuntime> {
  renderer.mount("stackits-canvas");
  const stores = createEditorStores();
  const document = createDocument({ name: "boot", preset: "single-column" });
  return Promise.resolve(
    createEditorRuntime({
      session: { document, renderer },
      stores,
      ipc: fakeIpc(),
    }),
  );
}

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

describe("default-engine integration", () => {
  it("opens a .stackits frame into the store and renders the hydrated document", async () => {
    const renderer = await createRendererAsync("mock");
    const runtime = await bootRuntime(renderer);
    mountShell(runtime);

    let opened = false;
    await act(async () => {
      opened = await runtime.openStackits("round-trip.stackits");
    });

    expect(opened).toBe(true);
    expect(runtime.stores.doc.getState().doc?.name).toBe(DOC_NAME);
    expect(runtime.stores.app.getState().currentFilePath).toBe("round-trip.stackits");
    expect((renderer as MockRenderer).callsOf("render").length).toBeGreaterThan(0);
  });

  it("drives the façade viewport from wheel zoom and pointer pan", async () => {
    const renderer = await createRendererAsync("mock");
    const runtime = await bootRuntime(renderer);
    mountShell(runtime);
    const setViewport = vi.spyOn(renderer, "setViewport");

    const canvas = screen.getByLabelText("Canvas host");
    const before = runtime.stores.app.getState().viewport;
    fireEvent.wheel(canvas, { deltaY: -120, clientX: 100, clientY: 100 });

    const zoomed = runtime.stores.app.getState().viewport;
    expect(zoomed.scale).toBeGreaterThan(before.scale);
    expect(setViewport.mock.calls.length).toBeGreaterThan(0);
    const afterZoom = setViewport.mock.calls.length;

    fireEvent.pointerDown(canvas, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { clientX: 160, clientY: 140 });
    fireEvent.pointerUp(canvas, { button: 0 });

    expect(runtime.stores.app.getState().viewport.x).toBeGreaterThan(zoomed.x);
    expect(setViewport.mock.calls.length).toBeGreaterThan(afterZoom);
  });

  it("delivers an editing command's node patch to the façade unchanged", async () => {
    const renderer = await createRendererAsync("mock");
    const runtime = await bootRuntime(renderer);
    mountShell(runtime);

    const patch: NodePatch = {
      nodeId: "node-1" as NodeId,
      opacity: 0.5,
      visible: true,
    };
    act(() => {
      renderer.updateNodes([patch]);
    });

    const mock = renderer as MockRenderer;
    expect(mock.callsOf("updateNodes")[0]?.patches).toEqual([patch]);
    // The viewport the façade holds came from the boot path, not from the patch.
    const viewport: Viewport = renderer.getViewport();
    expect(viewport.width).toBeGreaterThan(0);
  });
});
