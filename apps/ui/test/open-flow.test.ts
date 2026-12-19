/** End-to-end open orchestration over injected ports (S0-UI-1). */
import { createRendererForBackend, HeadlessBackend } from "@stackits/renderer";
import type { ParseSvgResponse } from "@stackits/shared-types";
import { ERROR_CODES } from "@stackits/shared-types";
import { AppIpcError } from "@stackits/services";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildFrameHeader,
  countStoredNodes,
  decodeFrameBuffer,
  encodeDocument,
  encodeFrameBytes,
  serializeDocument,
} from "@stackits/core";
import { createDocument } from "@stackits/services";
import { createEditorStores, createIoStatusStore, createOpenFlow } from "@stackits/ui";
import type { EditorStores, IoStatusStore, OpenFlowIpc } from "@stackits/ui";

const smallSvgResponse: ParseSvgResponse = {
  ast: {
    nodes: [
      { id: 1, parent: -1, kind: "svg", attrs: [], children: [2], text: null },
      { id: 2, parent: 1, kind: "rect", attrs: [], children: [], text: null },
    ],
    rootIds: [1],
    diagnostics: [],
    security: { stripped: [{ what: "script", reason: "forbidden" }], warnings: [] },
  },
  stats: { nodeCount: 2, maxDepth: 1, durationMs: 1 },
};

/** Build a byte frame identical to the one the Rust host returns from `load_stackits_file`. */
function projectFrame(): ArrayBuffer {
  const document = createDocument({ name: "round-trip", preset: "single-column" });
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

describe("open flow", () => {
  let stores: EditorStores;
  let io: IoStatusStore;
  let renderer: ReturnType<typeof createRendererForBackend>;
  let ipc: OpenFlowIpc;

  beforeEach(() => {
    stores = createEditorStores();
    io = createIoStatusStore();
    renderer = createRendererForBackend(new HeadlessBackend(), 800, 600);
    renderer.mount("test-host");
    ipc = {
      pickOpenFile: vi.fn(async () => ({
        path: "C:\\fig.svg",
        extension: "svg",
        alreadyCurrent: false,
      })),
      parseSvg: vi.fn(async () => smallSvgResponse),
      loadProjectFile: vi.fn(async () => null),
    };
  });

  it("runs dialog → parse → document store → renderer and reports security", async () => {
    const render = vi.spyOn(renderer, "render");
    const flow = createOpenFlow({ ipc, renderer, stores, io });

    expect(await flow.openFile()).toBe(true);
    expect(ipc.parseSvg).toHaveBeenCalledWith("C:\\fig.svg", undefined);
    expect(
      countStoredNodes(
        stores.doc.getState().doc ??
          createDocument({
            name: "fallback",
            preset: "single-column",
          }),
      ),
    ).toBe(2);
    expect(stores.app.getState().currentFilePath).toBe("C:\\fig.svg");
    expect(render).toHaveBeenCalledOnce();
    expect(io.getState().phase).toBe("done");
    expect(io.getState().security?.stripped).toHaveLength(1);
    const progress = io.getState().progress;
    expect(progress?.totalNodes).toBe(2);
    expect(progress?.done).toBe(true);
  });

  it("keeps a stable error code and leaves the document untouched on failure", async () => {
    vi.mocked(ipc.parseSvg).mockRejectedValueOnce(
      new AppIpcError(ERROR_CODES.PARSE_INVALID_XML, "broken XML"),
    );
    const before = stores.doc.getState().doc;
    const flow = createOpenFlow({ ipc, renderer, stores, io });

    expect(await flow.openFile("bad.svg")).toBe(false);
    expect(io.getState().error?.code).toBe(ERROR_CODES.PARSE_INVALID_XML);
    expect(io.getState().phase).toBe("error");
    expect(stores.doc.getState().doc).toBe(before);
  });

  it("treats a cancelled dialog as a no-op", async () => {
    vi.mocked(ipc.pickOpenFile).mockResolvedValueOnce(null);
    const render = vi.spyOn(renderer, "render");
    const flow = createOpenFlow({ ipc, renderer, stores, io });

    expect(await flow.openFile()).toBe(false);
    expect(render).not.toHaveBeenCalled();
    expect(io.getState().phase).toBe("idle");
  });

  it("opens a .stackits frame and hydrates the document", async () => {
    const response = projectFrame();
    vi.mocked(ipc.loadProjectFile).mockImplementationOnce(async () => decodeFrameBuffer(response));
    const flow = createOpenFlow({ ipc, renderer, stores, io });

    expect(await flow.openFile("round-trip.stackits")).toBe(true);
    expect(ipc.parseSvg).not.toHaveBeenCalled();
    expect(io.getState().phase).toBe("done");
  });
});
