/**
 * A headless backend used by tests, benchmarks, and CI.
 *
 * It records the draw calls it *would* make instead of touching a canvas. This is what makes the
 * renderer abstraction verifiable without a browser, and it doubles as the reference implementation
 * of backend behaviour (mount guards, viewport bookkeeping).
 */

import { isContainerNode } from "@stackits/shared-types";
import type { Document, Node, NodeId, SceneNode, Vec2 } from "@stackits/shared-types";
import type {
  HitResult,
  RasterOptions,
  RenderOptions,
  RendererBackend,
  RendererCapabilities,
  Viewport,
} from "./renderer.js";
import { RendererCapabilityError, RendererNotMountedError, isNodeDrawable } from "./renderer.js";

/** One recorded draw operation. Deliberately data-only so it can be diffed in tests. */
export interface DrawCall {
  readonly kind: Node["kind"];
  readonly nodeId: NodeId;
  /** Opacity resolved against ancestors, matching what a real backend would paint with. */
  readonly resolvedOpacity: number;
}

/** A deterministic, DOM-free renderer backend. */
export class HeadlessBackend implements RendererBackend {
  public readonly capabilities: RendererCapabilities = {
    supportsText: true,
    supportsImages: false,
    supportsGradients: false,
    supportsRasterExport: false,
    offMainThread: false,
  };

  private mounted = false;
  private calls: DrawCall[] = [];

  public mount(hostElementId: string): void {
    if (hostElementId.length === 0) {
      throw new Error("HeadlessBackend.mount requires a non-empty host element id");
    }
    this.mounted = true;
  }

  public unmount(): void {
    this.mounted = false;
    this.calls = [];
  }

  public render(doc: Document, _viewport: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    const calls: DrawCall[] = [];
    const visibleLayers = options?.layerFilter ?? null;

    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      if (visibleLayers !== null && !visibleLayers.includes(layer.id)) continue;
      this.walk(layer.childIds, doc.nodes, options, 1, calls);
    }

    this.calls = calls;
  }

  public hitTest(_doc: Document, _point: Vec2, _tolerance: number): HitResult[] {
    this.assertMounted();
    // Headless hit-testing is the backend's own concern; tests assert on `recordedCalls` instead.
    return [];
  }

  public screenToDocument(point: Vec2, viewport: Viewport): Vec2 {
    return {
      x: point.x / viewport.zoom + viewport.origin.x,
      y: point.y / viewport.zoom + viewport.origin.y,
    };
  }

  public documentToScreen(point: Vec2, viewport: Viewport): Vec2 {
    return {
      x: (point.x - viewport.origin.x) * viewport.zoom,
      y: (point.y - viewport.origin.y) * viewport.zoom,
    };
  }

  // `async` is kept so the signature matches the interface exactly; the rejection is the point —
  // a headless backend has no pixels, and returning an empty array would be a silent lie.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  public async toRaster(_options: RasterOptions): Promise<Uint8Array> {
    this.assertMounted();
    throw new RendererCapabilityError("raster export");
  }

  /** Draw calls recorded during the last `render`. */
  public recordedCalls(): readonly DrawCall[] {
    return this.calls;
  }

  /**
   * Depth-first walk in paint order over ids, resolving each through the node table.
   *
   * The ids come from the parent (`Layer.childIds` / `GroupNode.childIds`), never from a node's own
   * children — schema v2 has no nested children. A dangling id is skipped rather than thrown on,
   * matching `@stackits/core`'s traversal: this backend must render a half-broken document, and
   * `validateDocument` is what reports the damage.
   */
  private walk(
    childIds: readonly NodeId[],
    nodes: Readonly<Record<NodeId, SceneNode>>,
    options: RenderOptions | undefined,
    parentOpacity: number,
    out: DrawCall[],
  ): void {
    for (const id of childIds) {
      const node = nodes[id];
      if (node === undefined) continue;
      const drawable = isNodeDrawable(node, options, parentOpacity > 0);
      if (!drawable) continue;
      const resolvedOpacity = parentOpacity * node.opacity;
      // The `<svg>` root establishes viewport space but draws no shape of its own (ADR 0012).
      if (node.kind !== "svg") out.push({ kind: node.kind, nodeId: node.id, resolvedOpacity });
      if (isContainerNode(node)) {
        this.walk(node.childIds, nodes, options, resolvedOpacity, out);
      }
    }
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
