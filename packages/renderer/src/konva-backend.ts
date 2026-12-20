/**
 * Konva backend — the ONLY file in `@stackits/renderer` allowed to import a drawing library
 * (S0-5.2, ADR 0011).
 *
 * ## Boundary
 *
 * The public contract never mentions Konva. This module's exported class has a zero-argument
 * factory (`KonvaBackend.create()`), and the injectable dependency shape below is structural:
 * it is intentionally NOT re-exported from the package index. `pnpm depcheck:arch` allows exactly
 * one `from.pathNot` exception for this file; `package-surface.test.ts` independently asserts
 * that it is the only importer in `src/`.
 *
 * ## Flat transforms (architecture rule 3)
 *
 * `syncDocument` NEVER creates a group for a document group. A group's `childIds` are visited only
 * to preserve paint order and to propagate visibility/opacity; every shape receives one already
 * composed world matrix (`layer.transform × node.transform`) decomposed into flat attributes.
 * Re-applying a group's transform here would double-apply what the document already stores as a
 * resolved matrix.
 *
 * The viewport is a single flat transform on the layer, never a nested group. Document coordinates
 * therefore stay in shapes and screen coordinates in the stage, which is what makes `hitTest` and
 * the pure viewport conversions agree.
 */

import Konva from "konva";

import type { DocumentModel, Matrix, NodeId, SceneNode } from "@stackits/shared-types";
import { decompose, isContainerNode, multiply } from "@stackits/shared-types";

import type {
  ExportOptions,
  HitResult,
  NodePatch,
  RasterOptions,
  RendererBackend,
  RendererCapabilities,
  RenderOptions,
  Viewport,
} from "./renderer.js";
import {
  composeWorldTransform,
  RendererCapabilityError,
  RendererNotMountedError,
} from "./renderer.js";
import { isNodeDrawable } from "./renderer.js";
import { RendererAlreadyMountedError, RendererHostNotFoundError } from "./errors.js";
import { documentToScreenPoint, screenToDocumentPoint } from "./viewport.js";
import {
  MAX_VISIBLE_SHAPES,
  SHAPES_PER_FRAME,
  intersects,
  nearestFirst,
  nodeWorldBounds,
  viewportCentre,
  visibleDocRect,
  type Bounds,
  type CullCandidate,
} from "./culling.js";
/** Minimal structural view of the mount host; no DOM type enters a public signature. */
export interface KonvaHost {
  readonly clientWidth?: number;
  readonly clientHeight?: number;
}

/** Flat, library-independent attributes handed to the shape factory. */
export interface KonvaShapeAttributes {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Degrees: Konva stores rotation in degrees, the document stores radians. */
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly skewX: number;
  readonly opacity: number;
  readonly visible: boolean;
  readonly listening: boolean;
  readonly fill: string | null;
  readonly stroke: string | null;
  readonly strokeWidth: number | null;
  readonly lineCap: "butt" | "round" | "square" | null;
  readonly lineJoin: "miter" | "round" | "bevel" | null;
  readonly dash: readonly number[] | null;
}

/** The stage surface this backend uses. Structural so no Konva namespace type is needed. */
export interface StageLike {
  add(layer: LayerLike): void;
  destroy(): void;
  position(value: { readonly x: number; readonly y: number }): void;
  scale(value: { readonly x: number; readonly y: number }): void;
  getIntersection(point: { readonly x: number; readonly y: number }): ShapeLike | null;
  toDataURL(config: Record<string, unknown>): string;
}

/** The layer surface this backend uses. */
export interface LayerLike {
  add(shape: ShapeLike): void;
  destroyChildren(): void;
  destroy(): void;
  position(value: { readonly x: number; readonly y: number }): void;
  scale(value: { readonly x: number; readonly y: number }): void;
  /** Konva's coalesced repaint: redraw the existing shapes once on the next animation frame. */
  batchDraw(): void;
}

/** The shape surface this backend uses. */
export interface ShapeLike {
  setAttrs(config: Record<string, unknown>): void;
  setAttr(key: string, value: unknown): void;
  opacity(value?: number): number | this;
  visible(value?: boolean): boolean | this;
  listening(value?: boolean): boolean | this;
  name(value?: string): string | this;
  getClientRect(config: Record<string, unknown>): {
    readonly x: number;
    readonly y: number;
    readonly width: number;
    readonly height: number;
  };
  destroy(): void;
}

/** Minimal constructor table read from the Konva default export at module load. */
interface KonvaRuntime {
  readonly Stage: new (config: Record<string, unknown>) => StageLike;
  readonly Layer: new () => LayerLike;
  readonly Rect: new (config: Record<string, unknown>) => ShapeLike;
  readonly Path: new (config: Record<string, unknown>) => ShapeLike;
  readonly Ellipse: new (config: Record<string, unknown>) => ShapeLike;
  readonly Line: new (config: Record<string, unknown>) => ShapeLike;
  readonly Text: new (config: Record<string, unknown>) => ShapeLike;
}

const RUNTIME = Konva as unknown as KonvaRuntime;
const RAD_TO_DEG = 180 / Math.PI;
const FALLBACK_WIDTH = 800;
const FALLBACK_HEIGHT = 600;

/** Resolve a host through `document.getElementById` without naming a DOM type in this module. */
function resolveHostById(hostElementId: string): KonvaHost | null {
  const dom = globalThis as unknown as {
    readonly document?: { getElementById(id: string): KonvaHost | null };
  };
  const element = dom.document?.getElementById(hostElementId);
  return element ?? null;
}

function positiveSize(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0 ? value : fallback;
}

/** Convert flat attributes into a Konva config, omitting fields whose model value is `null`. */
function konvaConfig(attrs: KonvaShapeAttributes): Record<string, unknown> {
  const config: Record<string, unknown> = {
    id: attrs.id,
    name: attrs.name,
    x: attrs.x,
    y: attrs.y,
    rotation: attrs.rotation,
    scaleX: attrs.scaleX,
    scaleY: attrs.scaleY,
    skewX: attrs.skewX,
    skewY: 0,
    opacity: attrs.opacity,
    visible: attrs.visible,
    listening: attrs.listening,
  };
  if (attrs.fill !== null) config.fill = attrs.fill;
  if (attrs.stroke !== null) config.stroke = attrs.stroke;
  if (attrs.strokeWidth !== null) config.strokeWidth = attrs.strokeWidth;
  if (attrs.lineCap !== null) config.lineCap = attrs.lineCap;
  if (attrs.lineJoin !== null) config.lineJoin = attrs.lineJoin;
  if (attrs.dash !== null && attrs.dash.length > 0) config.dash = [...attrs.dash];
  return config;
}

/**
 * Frame scheduler used when more than {@link MAX_VISIBLE_SHAPES} candidates survive culling.
 * Injectable so tests can drain frames deterministically (S0-UI-3 decision 2).
 */
export type FrameScheduler = (task: () => void) => void;

/** Production scheduler: `requestAnimationFrame` when available, a macrotask otherwise. */
function defaultFrameScheduler(task: () => void): void {
  const host = globalThis as unknown as {
    requestAnimationFrame?: (callback: () => void) => number;
    setTimeout?: (callback: () => void, delay: number) => unknown;
  };
  if (host.requestAnimationFrame !== undefined) {
    host.requestAnimationFrame(task);
    return;
  }
  if (host.setTimeout !== undefined) {
    host.setTimeout(task, 0);
    return;
  }
  // No host scheduler (strict Node test env): drain synchronously, still bounded by the cap.
  task();
}

/** Injectable edges of Konva. Production uses {@link DEFAULT_DEPS}; tests inject fakes. */
/** A drawable leaf plus everything needed to flatten it onto the Konva layer. */
interface SceneCandidate extends CullCandidate<SceneNode> {
  readonly layerId: string;
  readonly world: Matrix;
  readonly opacity: number;
}

/** Small document-unit expansion so a node on the viewport edge does not pop while panning. */
const CULL_MARGIN = 16;

export interface KonvaBackendDependencies {
  readonly resolveHost: (hostElementId: string) => KonvaHost | null;
  readonly createStage: (host: KonvaHost, width: number, height: number) => StageLike;
  readonly createLayer: () => LayerLike;
  readonly createShape: (node: SceneNode, attrs: KonvaShapeAttributes) => ShapeLike;
  /** Optional; defaults to `requestAnimationFrame`. Only used above 5000 visible candidates. */
  readonly frameScheduler?: FrameScheduler;
}

/** The one place that knows which Konva shape class represents each document node kind. */
export const DEFAULT_DEPS: KonvaBackendDependencies = {
  resolveHost: resolveHostById,
  createStage: (host, width, height) => new RUNTIME.Stage({ container: host, width, height }),
  createLayer: () => new RUNTIME.Layer(),
  createShape: (node, attrs) => {
    const config = konvaConfig(attrs);
    switch (node.kind) {
      case "path":
        return new RUNTIME.Path({ ...config, data: node.d, fillRule: node.fillRule });
      case "rect":
        return new RUNTIME.Rect({
          ...config,
          width: node.width,
          height: node.height,
          cornerRadius: Math.min(node.cornerRadius, Math.min(node.width, node.height) / 2),
        });
      case "ellipse":
        return new RUNTIME.Ellipse({ ...config, radiusX: node.radiusX, radiusY: node.radiusY });
      case "line":
        return new RUNTIME.Line({ ...config, points: [node.x, node.y, node.x2, node.y2] });
      case "text":
        return new RUNTIME.Text({
          ...config,
          text: node.text,
          fontFamily: node.fontFamily,
          fontSize: node.fontSize,
          fontStyle:
            `${node.italic ? "italic" : ""} ${node.fontWeight >= 600 ? "bold" : ""}`.trim(),
          align: node.align,
        });
      case "image":
        // Asset bytes are resolved by the service layer; S0-5.2 draws a labelled placeholder.
        return new RUNTIME.Rect({
          ...config,
          fill: "transparent",
          stroke: "#888888",
          strokeWidth: 1,
          dash: [4, 2],
          width: node.width,
          height: node.height,
          name: `${attrs.name}:asset:${node.assetId}`,
        });
      case "component":
        return new RUNTIME.Rect({
          ...config,
          fill: "transparent",
          stroke: "#888888",
          strokeWidth: 1,
          dash: [4, 2],
          width: node.width,
          height: node.height,
          name: `${attrs.name}:component:${node.componentId}`,
        });
      case "group":
      case "svg":
        throw new RendererCapabilityError("drawing a container node as a shape");
    }
  },
  frameScheduler: defaultFrameScheduler,
};

/** Read the style facets of a node without duplicating the node union in a second type. */
function styleFacets(
  node: SceneNode,
): Pick<KonvaShapeAttributes, "fill" | "stroke" | "strokeWidth" | "lineCap" | "lineJoin" | "dash"> {
  const rich = node as SceneNode & {
    readonly fill?: string;
    readonly stroke?: {
      readonly paint: string;
      readonly width: number;
      readonly linecap: "butt" | "round" | "square";
      readonly linejoin: "miter" | "round" | "bevel";
      readonly dashArray: readonly number[];
    } | null;
  };
  return {
    fill: rich.fill ?? null,
    stroke: rich.stroke?.paint ?? null,
    strokeWidth: rich.stroke?.width ?? null,
    lineCap: rich.stroke?.linecap ?? null,
    lineJoin: rich.stroke?.linejoin ?? null,
    dash: rich.stroke?.dashArray ?? null,
  };
}

/** Convert one already-flattened world matrix into Konva's flat node attributes. */
function flatAttributes(node: SceneNode, world: Matrix, opacity: number): KonvaShapeAttributes {
  const parts = decompose(world);
  return {
    id: node.id,
    name: `${node.kind}:${node.id}`,
    x: parts.translate[0],
    y: parts.translate[1],
    rotation: parts.rotate * RAD_TO_DEG,
    scaleX: parts.scale[0],
    scaleY: parts.scale[1],
    skewX: parts.skew[0],
    opacity,
    visible: node.visible,
    listening: !node.locked,
    ...styleFacets(node),
  };
}

/** Apply a replacement world matrix from a patch, still flat — never via a nested group. */
function applyFlatMatrix(shape: ShapeLike, world: Matrix): void {
  const parts = decompose(world);
  shape.setAttrs({
    x: parts.translate[0],
    y: parts.translate[1],
    rotation: parts.rotate * RAD_TO_DEG,
    scaleX: parts.scale[0],
    scaleY: parts.scale[1],
    skewX: parts.skew[0],
    skewY: 0,
  });
}

function distanceToRect(
  point: { readonly x: number; readonly y: number },
  rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number },
): number {
  const dx = Math.max(rect.x - point.x, 0, point.x - (rect.x + rect.width));
  const dy = Math.max(rect.y - point.y, 0, point.y - (rect.y + rect.height));
  return Math.hypot(dx, dy);
}

function decodeDataUrl(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const atob = (globalThis as unknown as { atob?: (input: string) => string }).atob;
  if (comma < 0 || atob === undefined) {
    throw new RendererCapabilityError("raster export in this environment");
  }
  const binary = atob(dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** Konva-backed implementation of the drawing-library-free `RendererBackend` contract. */
export class KonvaBackend implements RendererBackend {
  public readonly capabilities: RendererCapabilities = {
    supportsText: true,
    // Asset bytes are owned by the service layer; S0-5.2 draws a labelled placeholder instead.
    supportsImages: false,
    supportsGradients: false,
    supportsRasterExport: true,
    offMainThread: false,
  };

  private readonly deps: KonvaBackendDependencies;
  private stage: StageLike | null = null;
  private layer: LayerLike | null = null;
  private mounted = false;
  private readonly shapes = new Map<NodeId, ShapeLike>();
  private readonly shapeToNode = new Map<ShapeLike, NodeId>();
  private readonly nodeToLayer = new Map<NodeId, string>();
  private readonly paintOrder: ShapeLike[] = [];
  private lastViewport: Viewport | null = null;
  private lastOptions: RenderOptions | undefined;
  private readonly frameScheduler: FrameScheduler;
  /** Invalidates pending chunked shape creation when a newer render starts. */
  private cullGeneration = 0;

  private constructor(dependencies: KonvaBackendDependencies) {
    this.deps = dependencies;
    this.frameScheduler = dependencies.frameScheduler ?? defaultFrameScheduler;
  }

  /** Production constructor: no arguments, so no library type can reach a caller's signature. */
  public static create(): KonvaBackend {
    return new KonvaBackend(DEFAULT_DEPS);
  }

  /** Test-only construction seam. Not exported from the package index (ADR 0011). */
  public static withDependencies(dependencies: KonvaBackendDependencies): KonvaBackend {
    return new KonvaBackend(dependencies);
  }

  public mount(hostElementId: string): void {
    if (this.mounted) throw new RendererAlreadyMountedError();
    if (hostElementId.length === 0) throw new RendererHostNotFoundError(hostElementId);
    const host = this.deps.resolveHost(hostElementId);
    if (host === null) throw new RendererHostNotFoundError(hostElementId);

    const stage = this.deps.createStage(
      host,
      positiveSize(host.clientWidth, FALLBACK_WIDTH),
      positiveSize(host.clientHeight, FALLBACK_HEIGHT),
    );
    const layer = this.deps.createLayer();
    stage.add(layer);
    this.stage = stage;
    this.layer = layer;
    this.mounted = true;
  }

  public unmount(): void {
    this.cullGeneration += 1;
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    stage.destroy();
    this.stage = null;
    this.layer = null;
    this.mounted = false;
    this.lastViewport = null;
    this.lastOptions = undefined;
    this.shapes.clear();
    this.shapeToNode.clear();
    this.nodeToLayer.clear();
    this.paintOrder.length = 0;
  }

  public render(doc: DocumentModel, viewport: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    this.lastViewport = viewport;
    this.lastOptions = options;
    this.syncDocument(doc, viewport, options);
  }

  /**
   * Viewport-only update: one flat transform on the Stage, no document walk and no shape rebuild.
   * The façade calls this from `setViewport`, so pan/zoom never touches the 200k-node model.
   */
  public applyViewport(viewport: Viewport): void {
    this.assertMounted();
    this.applyViewportTransform(viewport);
    this.lastViewport = viewport;
    this.layer?.batchDraw();
  }

  /** Paint the already-built scene; the fast path for `redraw` during pan/zoom. */
  public requestDraw(): void {
    this.assertMounted();
    this.layer?.batchDraw();
  }

  public patch(doc: DocumentModel, patches: readonly NodePatch[]): void {
    this.assertMounted();
    let needsFullSync = false;

    for (const patch of patches) {
      const shape = this.shapes.get(patch.nodeId);
      const node = doc.nodes[patch.nodeId];
      if (shape === undefined || node === undefined) {
        // A patch to a group or to a node added since the last render cannot be expressed as one
        // shape update; rebuilding keeps the document model the single source of truth.
        needsFullSync = true;
        continue;
      }
      if (patch.transform !== undefined) applyFlatMatrix(shape, patch.transform);
      if (patch.opacity !== undefined)
        shape.setAttr("opacity", Math.max(0, Math.min(1, patch.opacity)));
      if (patch.visible !== undefined) shape.setAttr("visible", patch.visible);
      if (patch.locked !== undefined) shape.setAttr("listening", !patch.locked);
      if (patch.name !== undefined) shape.setAttr("name", patch.name);
      if (patch.fill !== undefined) shape.setAttr("fill", patch.fill);
      if (patch.d !== undefined && node.kind === "path") shape.setAttr("data", patch.d);
      if (patch.stroke !== undefined) {
        if (patch.stroke === null) {
          shape.setAttrs({ stroke: undefined, strokeWidth: undefined, dash: undefined });
        } else {
          shape.setAttrs({
            stroke: patch.stroke.paint,
            strokeWidth: patch.stroke.width,
            lineCap: patch.stroke.linecap,
            lineJoin: patch.stroke.linejoin,
            dash: [...patch.stroke.dashArray],
          });
        }
      }
    }

    if (needsFullSync && this.lastViewport !== null) {
      this.syncDocument(doc, this.lastViewport, this.lastOptions);
    }
  }

  public hitTest(
    _doc: DocumentModel,
    point: { readonly x: number; readonly y: number },
    tolerance: number,
  ): HitResult[] {
    this.assertMounted();
    const stage = this.stage;
    const layer = this.layer;
    const viewport = this.lastViewport;
    if (stage === null || layer === null || viewport === null) return [];

    const results: HitResult[] = [];
    const seen = new Set<NodeId>();
    const hit = stage.getIntersection(documentToScreenPoint(point, viewport));
    if (hit !== null) {
      const nodeId = this.shapeToNode.get(hit);
      if (nodeId !== undefined) {
        results.push({ nodeId, layerId: this.nodeToLayer.get(nodeId) ?? "", distance: 0 });
        seen.add(nodeId);
      }
    }

    if (tolerance > 0) {
      // `getIntersection` only sees the hit graph; a near miss still needs a distance test.
      for (let i = this.paintOrder.length - 1; i >= 0; i -= 1) {
        const shape = this.paintOrder[i];
        if (shape === undefined) continue;
        const nodeId = this.shapeToNode.get(shape);
        if (nodeId === undefined || seen.has(nodeId)) continue;
        const distance = distanceToRect(
          point,
          shape.getClientRect({ relativeTo: layer, skipStroke: true }),
        );
        if (distance <= tolerance) {
          results.push({ nodeId, layerId: this.nodeToLayer.get(nodeId) ?? "", distance });
        }
      }
    }
    return results;
  }

  public screenToDocument(
    point: { readonly x: number; readonly y: number },
    viewport: Viewport,
  ): { x: number; y: number } {
    return screenToDocumentPoint(point, viewport);
  }

  public documentToScreen(
    point: { readonly x: number; readonly y: number },
    viewport: Viewport,
  ): { x: number; y: number } {
    return documentToScreenPoint(point, viewport);
  }

  public toRaster(options: RasterOptions): Promise<Uint8Array> {
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    return Promise.resolve(decodeDataUrl(stage.toDataURL({ ...options })));
  }

  public export(options: ExportOptions): Promise<Uint8Array> {
    this.assertMounted();
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    if (options.format !== "png" && options.format !== "jpeg") {
      throw new RendererCapabilityError(`export to ${options.format}`);
    }
    if (options.background !== null) throw new RendererCapabilityError("export background");
    const area = options.area;
    const dataUrl = stage.toDataURL({
      mimeType: options.format === "png" ? "image/png" : "image/jpeg",
      quality: options.quality,
      pixelRatio: options.pixelRatio,
      ...(area === undefined ? {} : { x: area[0], y: area[1], width: area[2], height: area[3] }),
    });
    return Promise.resolve(decodeDataUrl(dataUrl));
  }

  /** Rebuild the whole scene from the document; used by `render` and by non-leaf patches. */
  private syncDocument(
    doc: DocumentModel,
    viewport: Viewport,
    options: RenderOptions | undefined,
  ): void {
    const layer = this.layer;
    if (layer === null) throw new RendererNotMountedError();

    // The viewport lives on the Stage, not on the layer: pan/zoom is one GPU transform and the
    // document-coordinate shapes stay untouched (ADR 0011 + rule 8).
    this.applyViewportTransform(viewport);
    layer.destroyChildren();
    this.shapes.clear();
    this.shapeToNode.clear();
    this.nodeToLayer.clear();
    this.paintOrder.length = 0;

    const generation = ++this.cullGeneration;
    const candidates: SceneCandidate[] = [];
    const filter = options?.layerFilter ?? null;
    const visibleRect = visibleDocRect(viewport, CULL_MARGIN);
    for (const documentLayer of doc.layers) {
      if (!documentLayer.visible) continue;
      if (filter !== null && !filter.includes(documentLayer.id)) continue;
      this.collectCandidates(
        documentLayer.childIds,
        doc,
        documentLayer.id,
        documentLayer.transform,
        1,
        options,
        visibleRect,
        candidates,
      );
    }

    const visible = candidates.filter((candidate) => intersects(candidate.bounds, visibleRect));
    const exceeds = visible.length > MAX_VISIBLE_SHAPES;
    const centre = viewportCentre(viewport);
    const selected = exceeds
      ? nearestFirst(visible, centre.x, centre.y, MAX_VISIBLE_SHAPES)
      : visible;
    // Ranking is for selection only; shapes must be added in paint order for z-order + hit tests.
    const ordered = [...selected].sort((a, b) => a.order - b.order);
    this.scheduleShapes(ordered, generation, exceeds);
  }

  /** Depth-first in paint order; groups only propagate visibility, never a nested transform. */
  private collectCandidates(
    childIds: readonly NodeId[],
    doc: DocumentModel,
    layerId: string,
    layerTransform: Matrix,
    parentOpacity: number,
    options: RenderOptions | undefined,
    visibleRect: Bounds,
    out: SceneCandidate[],
  ): void {
    for (const id of childIds) {
      const node = doc.nodes[id];
      if (node === undefined) continue;
      if (!isNodeDrawable(node, options, parentOpacity > 0)) continue;
      const opacity = parentOpacity * node.opacity;
      if (isContainerNode(node)) {
        // Container nodes (`svg` root and `group`) propagate paint order and opacity but draw no
        // shape of their own. The `<svg>` viewport is the canvas (ADR 0012).
        // The svg root contributes its own resolved matrix exactly once; groups keep the parent
        // matrix because their children already store resolved coordinates (rule 3).
        const childTransform =
          node.kind === "svg" ? multiply(layerTransform, node.transform) : layerTransform;
        this.collectCandidates(
          node.childIds,
          doc,
          layerId,
          childTransform,
          opacity,
          options,
          visibleRect,
          out,
        );
        continue;
      }
      // Rule 3 + AC: one composed world matrix feeds both culling and the flat shape attributes.
      const world = composeWorldTransform([layerTransform, node.transform]);
      const bounds = nodeWorldBounds(node, world);
      if (!intersects(bounds, visibleRect)) continue;
      out.push({ node, order: out.length, bounds, layerId, world, opacity });
    }
  }

  /** Add one selected candidate as a flat shape; the only place that mutates the scene maps. */
  private addShape(candidate: SceneCandidate): void {
    const layer = this.layer;
    if (layer === null) throw new RendererNotMountedError();
    const { node, world, opacity, layerId } = candidate;
    const shape = this.deps.createShape(node, flatAttributes(node, world, opacity));
    layer.add(shape);
    this.shapes.set(node.id, shape);
    this.shapeToNode.set(shape, node.id);
    this.nodeToLayer.set(node.id, layerId);
    this.paintOrder.push(shape);
  }

  /**
   * Create shapes synchronously below the threshold; above it, drain in `SHAPES_PER_FRAME` chunks
   * through the injectable scheduler so no single frame blocks the UI thread (rule 8, decision 2).
   */
  private scheduleShapes(
    candidates: readonly SceneCandidate[],
    generation: number,
    exceeds: boolean,
  ): void {
    if (candidates.length === 0) return;
    if (!exceeds) {
      for (const candidate of candidates) this.addShape(candidate);
      return;
    }
    let index = 0;
    const pump = (): void => {
      if (generation !== this.cullGeneration) return;
      const end = Math.min(index + SHAPES_PER_FRAME, candidates.length);
      for (; index < end; index += 1) {
        const candidate = candidates[index];
        if (candidate !== undefined) this.addShape(candidate);
      }
      if (index < candidates.length) this.frameScheduler(pump);
    };
    pump();
  }

  private applyViewportTransform(viewport: Viewport): void {
    const stage = this.stage;
    if (stage === null) throw new RendererNotMountedError();
    stage.position({
      x: -viewport.origin.x * viewport.zoom,
      y: -viewport.origin.y * viewport.zoom,
    });
    stage.scale({ x: viewport.zoom, y: viewport.zoom });
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
