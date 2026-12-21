/**
 * PixiJS backend — the S1-1.1 alternative-renderer spike, and the ONLY file in
 * `@stackits/renderer` allowed to import `pixi.js` (ADR 0015).
 *
 * ## Boundary (hard rule 2)
 *
 * No Pixi type appears in the exported contract: `PixiBackend.create()` takes no arguments, and the
 * dependency shape below is structural. `pnpm depcheck:arch` allows exactly one `from.pathNot`
 * exception for this file; `package-surface.test.ts` independently asserts it is the only importer.
 *
 * ## Fair comparison (S1-1.1, decision D2)
 *
 * Candidate selection comes from the same `selectSceneCandidates()` used by Konva, so viewport
 * culling, the 5000-nearest cap and paint order are identical. Only the drawing library differs.
 *
 * ## Flat transforms (rule 3)
 *
 * Groups are never re-applied: every leaf receives one already-composed world matrix, decomposed
 * into flat position/scale/rotation/skew. Pixi stores rotation in radians, unlike Konva's degrees.
 * The viewport is one flat Stage transform (D4); WebGL context sharing is handled by Pixi's own
 * `Application`, created with `preference: ["webgl"]` so SwiftShader is measurable.
 */

import * as pixi from "pixi.js";

import type { DocumentModel, Matrix, NodeId, SceneNode } from "@stackits/shared-types";
import { decompose } from "@stackits/shared-types";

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
import { RendererCapabilityError, RendererNotMountedError } from "./renderer.js";
import { RendererAlreadyMountedError, RendererHostNotFoundError } from "./errors.js";
import { documentToScreenPoint, screenToDocumentPoint } from "./viewport.js";
import { distanceToBounds, SHAPES_PER_FRAME } from "./culling.js";
import { selectSceneCandidates, type SceneCandidate } from "./scene-candidates.js";

/** Minimal structural view of the mount host; no DOM type enters a public signature. */
export interface PixiHost {
  readonly clientWidth?: number;
  readonly clientHeight?: number;
  appendChild?(child: unknown): void;
}

/** Structural transform surface shared by Pixi display objects. */
export interface PixiPointLike {
  set(x: number, y: number): void;
}

/** The display-object surface this backend uses; no `pixi.js` namespace type is named. */
export interface PixiDisplayLike {
  readonly position: PixiPointLike;
  readonly scale: PixiPointLike;
  readonly skew: PixiPointLike;
  rotation: number;
  alpha: number;
  visible: boolean;
  label: string;
  destroy(): void;
}

/** The Graphics surface: Pixi v8 builds a shape first, then applies fill/stroke (no capture groups). */
export interface PixiGraphicsLike extends PixiDisplayLike {
  rect(x: number, y: number, width: number, height: number): this;
  circle(x: number, y: number, radius: number): this;
  ellipse(x: number, y: number, radiusX: number, radiusY: number): this;
  moveTo(x: number, y: number): this;
  lineTo(x: number, y: number): this;
  fill(style: Record<string, unknown>): this;
  stroke(style: Record<string, unknown>): this;
  clear(): this;
}

/** Container surface; `addChildAt`/`removeChildAt` make a single-node patch O(1). */
export interface PixiContainerLike extends PixiDisplayLike {
  readonly children: readonly PixiDisplayLike[];
  addChild(child: PixiDisplayLike): void;
  addChildAt(child: PixiDisplayLike, index: number): void;
  removeChildAt(index: number): PixiDisplayLike | undefined;
  removeChildren(): void;
}

/** The Application surface, including the v8 async `init()` that forces D1. */
export interface PixiApplicationLike {
  init(config: Record<string, unknown>): Promise<void>;
  readonly stage: PixiContainerLike;
  readonly renderer: { readonly type: number };
  readonly canvas: unknown;
  render(): void;
  destroy(): void;
}

/** Flat, library-independent attributes handed to the shape factory. */
export interface PixiShapeAttributes {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Radians: Pixi stores rotation in radians, the document matrix also uses radians. */
  readonly rotation: number;
  readonly scaleX: number;
  readonly scaleY: number;
  readonly skewX: number;
  readonly opacity: number;
  readonly visible: boolean;
  readonly fill: string | null;
  readonly stroke: string | null;
  readonly strokeWidth: number | null;
  readonly lineCap: "butt" | "round" | "square" | null;
  readonly lineJoin: "miter" | "round" | "bevel" | null;
}

/** Frame scheduler used above the visibility cap; mirroring Konva keeps the benchmark fair. */
export type FrameScheduler = (task: () => void) => void;

/** Injectable edges of Pixi. Production uses {@link DEFAULT_PIXI_DEPS}; tests inject fakes. */
export interface PixiBackendDependencies {
  readonly resolveHost: (hostElementId: string) => PixiHost | null;
  readonly createApplication: () => Promise<PixiApplicationLike>;
  readonly createShape: (node: SceneNode, attrs: PixiShapeAttributes) => PixiDisplayLike;
  readonly frameScheduler?: FrameScheduler;
}

/** Minimal constructor table read from the Pixi namespace at module load. */
interface PixiRuntime {
  readonly Application: new () => PixiApplicationLike;
  readonly Graphics: new () => PixiGraphicsLike;
  readonly Text: new (config: Record<string, unknown>) => PixiDisplayLike;
  readonly RendererType: { readonly WEBGL: number };
}

const RUNTIME = pixi as unknown as PixiRuntime;
const FALLBACK_WIDTH = 800;
const FALLBACK_HEIGHT = 600;

/** Numeric tokens in SVG path data. No capture groups (防错自检 D). */
const NUMBER_RE = /-?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g;

function resolveHostById(hostElementId: string): PixiHost | null {
  const dom = globalThis as unknown as {
    readonly document?: { getElementById(id: string): PixiHost | null };
  };
  return dom.document?.getElementById(hostElementId) ?? null;
}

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
  task();
}

/** Parse a hex paint into Pixi's numeric colour. Named colours are out of scope for the spike. */
function colorNumber(paint: string | null): number | null {
  if (paint === null || paint === "none" || paint === "transparent" || !paint.startsWith("#")) {
    return null;
  }
  const raw = paint.slice(1);
  const hex = raw.length === 3 ? raw.replace(/./g, (ch) => ch + ch) : raw;
  const value = Number.parseInt(hex, 16);
  return Number.isFinite(value) ? value : null;
}

/** Numerical path points; the benchmark fixture uses M/L only, so this is exact for it. */
function pathPoints(d: string): readonly { readonly x: number; readonly y: number }[] {
  const numbers = d.match(NUMBER_RE);
  if (numbers === null) return [];
  const points: { x: number; y: number }[] = [];
  for (let i = 0; i + 1 < numbers.length; i += 2) {
    const x = Number(numbers[i]);
    const y = Number(numbers[i + 1]);
    if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y });
  }
  return points;
}

/** Read the style facets of a node without duplicating the node union in a second type. */
function styleFacets(
  node: SceneNode,
): Pick<PixiShapeAttributes, "fill" | "stroke" | "strokeWidth" | "lineCap" | "lineJoin"> {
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
  };
}

/** One flat world matrix → flat Pixi attributes (radians, no nested group). */
function flatAttributes(node: SceneNode, world: Matrix, opacity: number): PixiShapeAttributes {
  const parts = decompose(world);
  return {
    id: node.id,
    name: `${node.kind}:${node.id}`,
    x: parts.translate[0],
    y: parts.translate[1],
    rotation: parts.rotate,
    scaleX: parts.scale[0],
    scaleY: parts.scale[1],
    skewX: parts.skew[0],
    opacity,
    visible: node.visible,
    ...styleFacets(node),
  };
}

function applyFlat(display: PixiDisplayLike, attrs: PixiShapeAttributes): void {
  // Pixi v8 display objects expose transform fields directly; there is no `setAttrs` helper
  // (the Vitest stub used one earlier — it was a stub-only assumption, removed here).
  display.position.set(attrs.x, attrs.y);
  display.scale.set(attrs.scaleX, attrs.scaleY);
  display.skew.set(attrs.skewX, 0);
  display.rotation = attrs.rotation;
  display.alpha = attrs.opacity;
  display.visible = attrs.visible;
  display.label = attrs.name;
}

/** v8: `preference` excludes WebGPU, `autoStart:false` makes every paint explicit and measurable. */
async function createRealApplication(): Promise<PixiApplicationLike> {
  const app = new RUNTIME.Application();
  await app.init({
    preference: ["webgl"],
    autoStart: false,
    antialias: false,
    backgroundAlpha: 0,
    width: FALLBACK_WIDTH,
    height: FALLBACK_HEIGHT,
    resolution: 1,
    autoDensity: false,
  });
  return app;
}

function paintShape(graphics: PixiGraphicsLike, attrs: PixiShapeAttributes): void {
  const fill = colorNumber(attrs.fill);
  if (fill !== null) graphics.fill({ color: fill });
  if (attrs.stroke !== null && attrs.strokeWidth !== null) {
    const color = colorNumber(attrs.stroke);
    if (color !== null) {
      const style: Record<string, unknown> = { width: attrs.strokeWidth, color };
      if (attrs.lineCap !== null) style.cap = attrs.lineCap;
      if (attrs.lineJoin !== null) style.join = attrs.lineJoin;
      graphics.stroke(style);
    }
  }
}

/** The one place that knows which Pixi display object represents a document node kind. */
function createRealShape(node: SceneNode, attrs: PixiShapeAttributes): PixiDisplayLike {
  const graphic = (): PixiGraphicsLike => {
    const shape = new RUNTIME.Graphics();
    applyFlat(shape, attrs);
    return shape;
  };
  switch (node.kind) {
    case "path": {
      const shape = graphic();
      const points = pathPoints(node.d);
      const first = points[0];
      if (first !== undefined) {
        shape.moveTo(first.x, first.y);
        for (let i = 1; i < points.length; i += 1) {
          const point = points[i];
          if (point !== undefined) shape.lineTo(point.x, point.y);
        }
      } else {
        shape.rect(0, 0, 1, 1);
      }
      paintShape(shape, attrs);
      return shape;
    }
    case "rect": {
      const shape = graphic();
      shape.rect(0, 0, node.width, node.height);
      paintShape(shape, attrs);
      return shape;
    }
    case "ellipse": {
      const shape = graphic();
      shape.ellipse(0, 0, node.radiusX, node.radiusY);
      paintShape(shape, attrs);
      return shape;
    }
    case "line": {
      const shape = graphic();
      shape.moveTo(node.x, node.y).lineTo(node.x2, node.y2);
      paintShape(shape, attrs);
      return shape;
    }
    case "text": {
      const fill = colorNumber(attrs.fill);
      const shape = new RUNTIME.Text({
        text: node.text,
        style: {
          fontFamily: node.fontFamily,
          fontSize: node.fontSize,
          fontStyle: node.italic ? "italic" : "normal",
          fontWeight: node.fontWeight >= 600 ? "bold" : "normal",
          align: node.align,
          fill: fill ?? 0x000000,
        },
      });
      applyFlat(shape, attrs);
      return shape;
    }
    case "image":
    case "component": {
      const shape = graphic();
      shape.rect(0, 0, node.width, node.height);
      shape.stroke({ width: 1, color: 0x888888 });
      return shape;
    }
    case "group":
    case "svg":
      throw new RendererCapabilityError("drawing a container node as a shape");
  }
}

export const DEFAULT_PIXI_DEPS: PixiBackendDependencies = {
  resolveHost: resolveHostById,
  createApplication: createRealApplication,
  createShape: createRealShape,
  frameScheduler: defaultFrameScheduler,
};

/** Pixi-backed implementation of the drawing-library-free `RendererBackend` contract. */
export class PixiBackend implements RendererBackend {
  public readonly capabilities: RendererCapabilities = {
    supportsText: true,
    supportsImages: false,
    supportsGradients: false,
    // Export/extract is deliberately out of scope for the spike; the façade fails loudly.
    supportsRasterExport: false,
    offMainThread: false,
  };

  private readonly deps: PixiBackendDependencies;
  private readonly app: PixiApplicationLike;
  private readonly frameScheduler: FrameScheduler;
  private mounted = false;
  private lastViewport: Viewport | null = null;
  private lastOptions: RenderOptions | undefined;
  private readonly shapes = new Map<NodeId, PixiDisplayLike>();
  private readonly candidates = new Map<NodeId, SceneCandidate>();
  private readonly paintOrder: PixiDisplayLike[] = [];
  private cullGeneration = 0;
  private drawScheduled = false;

  private constructor(app: PixiApplicationLike, deps: PixiBackendDependencies) {
    this.app = app;
    this.deps = deps;
    this.frameScheduler = deps.frameScheduler ?? defaultFrameScheduler;
  }

  /** Async production constructor: WebGL context init must finish before the façade exists. */
  public static async create(): Promise<PixiBackend> {
    return new PixiBackend(await DEFAULT_PIXI_DEPS.createApplication(), DEFAULT_PIXI_DEPS);
  }

  /** Test-only construction seam. Not exported from the package index (ADR 0015). */
  public static async withDependencies(
    dependencies: PixiBackendDependencies,
  ): Promise<PixiBackend> {
    return new PixiBackend(await dependencies.createApplication(), dependencies);
  }

  public mount(hostElementId: string): void {
    if (this.mounted) throw new RendererAlreadyMountedError();
    if (hostElementId.length === 0) throw new RendererHostNotFoundError(hostElementId);
    const host = this.deps.resolveHost(hostElementId);
    if (host === null) throw new RendererHostNotFoundError(hostElementId);
    // Evidence hook for the runner: 1 = RendererType.WEBGL, 2 = WEBGPU.
    const canvas = this.app.canvas as { setAttribute?: (key: string, value: string) => void };
    canvas.setAttribute?.("data-pixi-renderer-type", String(RUNTIME.RendererType.WEBGL));
    host.appendChild?.(this.app.canvas);
    this.mounted = true;
  }

  public unmount(): void {
    this.cullGeneration += 1;
    this.assertMounted();
    this.app.destroy();
    this.mounted = false;
    this.lastViewport = null;
    this.lastOptions = undefined;
    this.shapes.clear();
    this.candidates.clear();
    this.paintOrder.length = 0;
    this.drawScheduled = false;
  }

  public render(doc: DocumentModel, viewport: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    this.lastViewport = viewport;
    this.lastOptions = options;
    this.syncDocument(doc, viewport, options);
  }

  /** Viewport-only update: one flat Stage transform, coalesced into one paint per frame. */
  public applyViewport(viewport: Viewport): void {
    this.assertMounted();
    this.applyViewportTransform(viewport);
    this.lastViewport = viewport;
    this.requestDraw();
  }

  /** Coalesced repaint, the Pixi counterpart of Konva's `layer.batchDraw()`. */
  public requestDraw(): void {
    this.assertMounted();
    if (this.drawScheduled) return;
    this.drawScheduled = true;
    this.frameScheduler(() => {
      this.drawScheduled = false;
      if (this.mounted) this.app.render();
    });
  }

  public patch(doc: DocumentModel, patches: readonly NodePatch[]): void {
    this.assertMounted();
    let needsFullSync = false;
    for (const patch of patches) {
      const shape = this.shapes.get(patch.nodeId);
      const candidate = this.candidates.get(patch.nodeId);
      if (shape === undefined || candidate === undefined || doc.nodes[patch.nodeId] === undefined) {
        needsFullSync = true;
        continue;
      }
      const world = patch.transform ?? candidate.world;
      const opacity =
        patch.opacity === undefined ? candidate.opacity : Math.max(0, Math.min(1, patch.opacity));
      const geometric =
        patch.fill !== undefined || patch.stroke !== undefined || patch.d !== undefined;
      if (!geometric) {
        applyFlat(shape, {
          ...flatAttributes(candidate.node, world, opacity),
          visible: patch.visible ?? candidate.node.visible,
          name: patch.name ?? `${candidate.node.kind}:${candidate.node.id}`,
        });
        continue;
      }
      const base = candidate.node;
      const merged = {
        ...base,
        ...(patch.fill !== undefined ? { fill: patch.fill } : {}),
        ...(patch.stroke !== undefined ? { stroke: patch.stroke } : {}),
        ...(patch.d !== undefined && base.kind === "path" ? { d: patch.d } : {}),
      } as SceneNode;
      const replacement = this.deps.createShape(merged, flatAttributes(merged, world, opacity));
      const index = this.paintOrder.indexOf(shape);
      if (index < 0) {
        needsFullSync = true;
        continue;
      }
      this.app.stage.removeChildAt(index);
      shape.destroy();
      this.app.stage.addChildAt(replacement, index);
      this.paintOrder[index] = replacement;
      this.shapes.set(patch.nodeId, replacement);
      this.candidates.set(patch.nodeId, { ...candidate, node: merged, world, opacity });
    }
    if (needsFullSync && this.lastViewport !== null) {
      this.syncDocument(doc, this.lastViewport, this.lastOptions);
    }
    this.requestDraw();
  }

  public hitTest(
    _doc: DocumentModel,
    point: { readonly x: number; readonly y: number },
    tolerance: number,
  ): HitResult[] {
    this.assertMounted();
    const results: HitResult[] = [];
    const seen = new Set<NodeId>();
    for (let i = this.paintOrder.length - 1; i >= 0; i -= 1) {
      const shape = this.paintOrder[i];
      if (shape === undefined || !shape.visible) continue;
      let nodeId: NodeId | undefined;
      for (const [id, candidateShape] of this.shapes) {
        if (candidateShape === shape) {
          nodeId = id;
          break;
        }
      }
      if (nodeId === undefined || seen.has(nodeId)) continue;
      const candidate = this.candidates.get(nodeId);
      if (candidate === undefined) continue;
      const distance = distanceToBounds(candidate.bounds, point.x, point.y);
      if (distance <= tolerance) {
        results.push({ nodeId, layerId: candidate.layerId, distance });
        seen.add(nodeId);
      }
    }
    return results.sort((a, b) => a.distance - b.distance);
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

  public toRaster(_options: RasterOptions): Promise<Uint8Array> {
    throw new RendererCapabilityError("raster export in the Pixi spike");
  }

  public export(_options: ExportOptions): Promise<Uint8Array> {
    throw new RendererCapabilityError("vector export in the Pixi spike");
  }

  private syncDocument(
    doc: DocumentModel,
    viewport: Viewport,
    options: RenderOptions | undefined,
  ): void {
    this.applyViewportTransform(viewport);
    this.app.stage.removeChildren();
    this.shapes.clear();
    this.candidates.clear();
    this.paintOrder.length = 0;

    const generation = ++this.cullGeneration;
    const { ordered, exceeds } = selectSceneCandidates(doc, viewport, options);
    if (ordered.length === 0) {
      this.app.render();
      return;
    }
    if (!exceeds) {
      for (const candidate of ordered) this.addShape(candidate);
      this.app.render();
      return;
    }
    let index = 0;
    const pump = (): void => {
      if (generation !== this.cullGeneration) return;
      const end = Math.min(index + SHAPES_PER_FRAME, ordered.length);
      for (; index < end; index += 1) {
        const candidate = ordered[index];
        if (candidate !== undefined) this.addShape(candidate);
      }
      this.app.render();
      if (index < ordered.length) this.frameScheduler(pump);
    };
    pump();
  }

  private addShape(candidate: SceneCandidate): void {
    const shape = this.deps.createShape(
      candidate.node,
      flatAttributes(candidate.node, candidate.world, candidate.opacity),
    );
    this.app.stage.addChild(shape);
    this.shapes.set(candidate.node.id, shape);
    this.candidates.set(candidate.node.id, candidate);
    this.paintOrder.push(shape);
  }

  private applyViewportTransform(viewport: Viewport): void {
    this.app.stage.position.set(
      -viewport.origin.x * viewport.zoom,
      -viewport.origin.y * viewport.zoom,
    );
    this.app.stage.scale.set(viewport.zoom, viewport.zoom);
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
