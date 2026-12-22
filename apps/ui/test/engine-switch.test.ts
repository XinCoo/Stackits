/**
 * S1-1.3 default-engine switch — Node-side composition-root checks.
 *
 * The shell changed from `bootEditor` (synchronous `RendererBackend`) to
 * `bootEditorAsync` (an already-constructed `Renderer` façade) so PixiJS v8's
 * `await init()` can run before mount. These tests pin the two facts that keep
 * that seam honest without ever loading WebGL:
 *
 * 1. the default factory `createRendererAsync("pixi")` resolves to a façade and
 *    never throws synchronously (the async seam exists for a reason);
 * 2. `bootEditorAsync` only mounts/renders the façade it is handed — no
 *    drawing-library type ever crosses into the composition root.
 *
 * Vitest aliases `pixi.js` to a side-effect-free stub, so construction here is
 * deterministic and needs no DOM.
 */
import { describe, expect, it } from "vitest";

import {
  AsyncRendererKindError,
  RENDERER_KINDS,
  createRenderer,
  createRendererAsync,
} from "@stackits/renderer";
import { bootEditorAsync } from "@stackits/ui";

describe("default engine switch", () => {
  it("recognises pixi as a renderer kind", async () => {
    expect(RENDERER_KINDS).toContain("pixi");
    const renderer = await createRendererAsync("pixi");
    // The façade speaks only in ids/matrices; no Pixi type leaks to the caller.
    expect(typeof renderer.mount).toBe("function");
    expect(typeof renderer.render).toBe("function");
    expect(renderer.isMounted()).toBe(false);
  });

  it("createRendererAsync('pixi') never throws synchronously", () => {
    // Pixi v8 initialisation is async; calling the factory must hand back a
    // Promise immediately rather than throwing before the caller can await.
    let pending: Promise<unknown>;
    expect(() => {
      pending = createRendererAsync("pixi");
    }).not.toThrow();
    expect(pending!).toBeInstanceOf(Promise);
    return expect(pending!).resolves.toBeDefined();
  });

  it("the synchronous factory rejects pixi loudly", () => {
    // A half-built backend is worse than a clear error: the sync seam exists
    // for backends that construct without awaiting, and pixi is not one.
    expect(() => createRenderer("pixi")).toThrowError(AsyncRendererKindError);
  });

  it("bootEditorAsync mounts and renders the façade it is handed", async () => {
    const renderer = await createRendererAsync("mock");
    const session = await bootEditorAsync({
      hostId: "engine-switch-host",
      renderer,
      documentName: "  Figure 1  ",
      viewport: { width: 640, height: 480 },
    });

    expect(session.document.name).toBe("Figure 1");
    expect(session.renderer).toBe(renderer);
    expect(renderer.isMounted()).toBe(true);
    expect(renderer.getViewport().width).toBe(640);
  });

  it("bootEditorAsync keeps the same naming and viewport guards", async () => {
    const renderer = await createRendererAsync("mock");
    await expect(
      bootEditorAsync({ hostId: "host", renderer, documentName: "   " }),
    ).rejects.toThrowError(/documentName/);
  });
});
