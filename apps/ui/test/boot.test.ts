import { describe, expect, it } from "vitest";

import { bootEditor } from "@stackits/ui";
import { HeadlessBackend } from "@stackits/renderer";
import { PAGE_PRESETS } from "@stackits/services";

describe("bootEditor", () => {
  it("creates a document and a mounted, rendered session", () => {
    const backend = new HeadlessBackend();
    const session = bootEditor({ hostId: "editor-host", backend, documentName: "Figure 1" });

    expect(session.document.name).toBe("Figure 1");
    expect(session.renderer.isMounted()).toBe(true);
    expect(backend.recordedCalls()).toEqual([]);
  });

  it("defaults the document name to Untitled", () => {
    const session = bootEditor({ hostId: "host", backend: new HeadlessBackend() });
    expect(session.document.name).toBe("Untitled");
  });

  it("trims the document name", () => {
    const session = bootEditor({
      hostId: "host",
      backend: new HeadlessBackend(),
      documentName: "  Results  ",
    });
    expect(session.document.name).toBe("Results");
  });

  it("rejects a blank document name", () => {
    expect(() =>
      bootEditor({ hostId: "host", backend: new HeadlessBackend(), documentName: "   " }),
    ).toThrowError(/documentName/);
  });

  it("defaults to the single-column preset", () => {
    const session = bootEditor({ hostId: "host", backend: new HeadlessBackend() });
    expect(session.document.canvas).toEqual(PAGE_PRESETS["single-column"]);
  });

  it("honours an explicit page preset", () => {
    const session = bootEditor({
      hostId: "host",
      backend: new HeadlessBackend(),
      pagePreset: "double-column",
    });
    expect(session.document.canvas).toEqual(PAGE_PRESETS["double-column"]);
  });

  it("sizes the viewport from the canvas when none is given", () => {
    const session = bootEditor({
      hostId: "host",
      backend: new HeadlessBackend(),
      pagePreset: "double-column",
    });
    const viewport = session.renderer.getViewport();
    expect(viewport.width).toBe(PAGE_PRESETS["double-column"].width);
    expect(viewport.height).toBe(PAGE_PRESETS["double-column"].height);
  });

  it("honours an explicit viewport", () => {
    const session = bootEditor({
      hostId: "host",
      backend: new HeadlessBackend(),
      viewport: { width: 1280, height: 720 },
    });
    expect(session.renderer.getViewport().width).toBe(1280);
    expect(session.renderer.getViewport().height).toBe(720);
  });

  it("renders the empty document once, producing no draw calls", () => {
    const backend = new HeadlessBackend();
    bootEditor({ hostId: "host", backend });
    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("propagates a backend mount failure", () => {
    expect(() => bootEditor({ hostId: "", backend: new HeadlessBackend() })).toThrowError(
      /host element id/,
    );
  });

  it("gives each session its own document", () => {
    const first = bootEditor({ hostId: "host", backend: new HeadlessBackend() });
    const second = bootEditor({ hostId: "host", backend: new HeadlessBackend() });
    expect(first.document.id).not.toBe(second.document.id);
    expect(first.renderer).not.toBe(second.renderer);
  });
});
