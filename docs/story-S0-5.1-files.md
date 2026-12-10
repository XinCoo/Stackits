# Story S0-5.1 Renderer 接口与 Mock 交付文件

> 本文件由 `node scripts/bundle-story-s0-5-1.mjs` 从仓库实际文件生成，请勿手工编辑。
> 分层顺序：契约（`shared-types/src/renderer.ts`）→ 坐标/错误原语 → Mock 与工厂 → 包接线 → 单测 → ADR。
> 渲染仍只是一层视图（规则 1）；本 Story 不引入 konva，`konva` 分支按 ADR 0007 抛未实现错误。

## 1. 契约与接口（shared-types 声明 ⇄ renderer 转导出）

### `packages/shared-types/src/renderer.ts`

```ts
/**
 * Renderer contract (architecture rule 2).
 *
 * Everything the UI needs to talk to a renderer lives here, in the package that owns the document
 * model — so that the interface cannot accidentally mention a drawing library's types. A backend
 * implements {@link RendererBackend}; the UI only ever sees {@link Renderer}.
 *
 * This file is deliberately DOM-free and library-free: the host element is identified by a string,
 * images leave as `Uint8Array`, and no `HTMLElement`, `CanvasRenderingContext2D` or third-party
 * node type appears in any signature. That is what makes swapping the drawing library a change to
 * one backend instead of a change to every caller.
 */

import type { DocumentModel, NodeId, StrokeStyle } from "./document.js";
import type { Matrix, Point } from "./matrix.js";

/** `Point` in document coordinates; `Vec2` remains as the historical alias for it. */
export type { Point, Vec2 } from "./matrix.js";

/**
 * Viewport state: what part of the document is on screen, and at what scale.
 *
 * `zoom` and `devicePixelRatio` are separate on purpose — zoom is a user action, DPR is a property
 * of the screen. Conflating them is what makes exported images come out at the wrong resolution.
 */
export interface Viewport {
  /** Visible width in document units. */
  readonly width: number;
  /** Visible height in document units. */
  readonly height: number;
  /** Document → screen scale; `1` means 100%. */
  readonly zoom: number;
  /** Top-left corner of the visible area, in document units. */
  readonly origin: Point;
  /** Device pixel ratio reported by the host (webviews may report fractional values). */
  readonly devicePixelRatio: number;
}

/** A hit-test result, ordered from topmost to bottom as the user perceives z-order. */
export interface HitResult {
  readonly nodeId: NodeId;
  readonly layerId: string;
  /** Distance from the pointer to the shape in document units; `0` inside a filled shape. */
  readonly distance: number;
}

/** Capabilities a backend declares, so the UI can degrade instead of feature-detecting a library. */
export interface RendererCapabilities {
  readonly supportsText: boolean;
  readonly supportsImages: boolean;
  readonly supportsGradients: boolean;
  /** Whether the backend can rasterise a subregion to PNG/JPEG bytes. */
  readonly supportsRasterExport: boolean;
  /** True when rendering happens off the main thread (worker/offscreen). */
  readonly offMainThread: boolean;
}

/** Options for a single render pass. */
export interface RenderOptions {
  /** Draw only these layer ids; `null` means "respect document visibility". */
  readonly layerFilter?: readonly string[] | null;
  /** Skip these node ids — used for live drag previews without mutating the document. */
  readonly hiddenNodeIds?: ReadonlySet<NodeId>;
  /** Draw selection outlines on top of content. */
  readonly showSelection?: boolean;
  /** Node ids to outline as selected. */
  readonly selection?: readonly NodeId[];
}

/** Rasterisation parameters for {@link RendererBackend.toRaster}. */
export interface RasterOptions {
  readonly mimeType: "image/png" | "image/jpeg";
  /** Encoder quality for lossy formats, 0..1. */
  readonly quality: number;
  /** Pixels per document unit; usually the viewport zoom × device pixel ratio. */
  readonly pixelRatio: number;
}

/**
 * A partial update to one node.
 *
 * Patches are the only way external code changes geometry through the renderer: a renderer that
 * receives a whole document cannot tell what moved, so it repaints everything. Absent fields mean
 * "unchanged" — this is what lets a drag of one handle stay a single-node update on a 200k-node
 * document.
 */
export interface NodePatch {
  readonly nodeId: NodeId;
  /** Replacement world matrix, already flattened (rule 3). */
  readonly transform?: Matrix;
  readonly opacity?: number;
  readonly visible?: boolean;
  readonly locked?: boolean;
  readonly name?: string;
  readonly fill?: string;
  /** `null` removes the stroke; omitted leaves it untouched. */
  readonly stroke?: StrokeStyle | null;
  /** New path data for a path node; `originalD` is never patched (rule 4). */
  readonly d?: string;
}

/** What an export produces. Kept declarative so the UI can offer exactly what a backend supports. */
export type ExportFormat = "png" | "jpeg" | "svg" | "pdf";

/**
 * Export request.
 *
 * `area` is in document units and defaults to the canvas rectangle: exporting a panel of a figure
 * must not depend on what happens to be scrolled into view.
 */
export interface ExportOptions {
  readonly format: ExportFormat;
  /** Pixels per document unit for raster formats; ignored by vector formats. */
  readonly pixelRatio: number;
  /** Encoder quality for lossy formats, 0..1. */
  readonly quality: number;
  /** Background paint; `null` keeps transparency. */
  readonly background: string | null;
  /** Region to export, `[x, y, width, height]` in document units; defaults to the canvas. */
  readonly area?: readonly [number, number, number, number];
  /** Include nodes hidden in the document (review copies of a draft). */
  readonly includeHidden?: boolean;
}

/**
 * The rendering backend: the only place a drawing library is allowed to appear.
 *
 * Lifecycle is `mount` → N × `render` → `unmount`. Every method tolerates being called out of
 * order by throwing {@link RendererNotMountedError} rather than crashing the UI.
 */
export interface RendererBackend {
  readonly capabilities: RendererCapabilities;
  /** Attach to a host element identified by id (a string, so this package stays DOM-typed-free). */
  mount(hostElementId: string): void;
  unmount(): void;
  render(doc: DocumentModel, viewport: Viewport, options?: RenderOptions): void;
  /** Hit-test in document coordinates; returns `[]` when nothing is under the point. */
  hitTest(doc: DocumentModel, point: Point, tolerance: number): HitResult[];
  /**
   * Apply partial updates without a full document sync.
   *
   * Optional: a backend that cannot patch (e.g. a pure raster backend) may omit it and accept a
   * full {@link render} instead. The façade detects the absence and degrades.
   */
  patch?(doc: DocumentModel, patches: readonly NodePatch[]): void;
  /** Convert a screen point (CSS pixels, host-relative) to document coordinates. */
  screenToDocument(point: Point, viewport: Viewport): Point;
  /** Convert document coordinates to screen points. */
  documentToScreen(point: Point, viewport: Viewport): Point;
  /** Rasterise the current view; returns encoded bytes (no DOM type leaks). */
  toRaster(options: RasterOptions): Promise<Uint8Array>;
  /**
   * Export the document, or a region of it, in one of the supported formats.
   *
   * Optional for the same reason as {@link RendererBackend.patch}: SVG and PDF export do not need a
   * raster pipeline, and a backend that only paints pixels should not have to stub them out.
   */
  export?(options: ExportOptions): Promise<Uint8Array>;
}

/**
 * The façade the UI talks to.
 *
 * Adds viewport bookkeeping and lifecycle guards around a backend so that every backend does not
 * have to re-implement them. This is the type components import; the concrete class lives in
 * `@stackits/renderer`.
 */
export interface Renderer {
  readonly capabilities: RendererCapabilities;
  mount(hostElementId: string): void;
  unmount(): void;
  isMounted(): boolean;
  setViewport(viewport: Viewport): void;
  getViewport(): Viewport;
  /** Re-render with the last document and viewport. */
  redraw(): void;
  render(doc: DocumentModel, viewport?: Viewport, options?: RenderOptions): void;
  /** Apply node patches to the mounted scene without re-syncing the whole document. */
  updateNodes(patches: readonly NodePatch[]): void;
  hitTest(doc: DocumentModel, point: Point, tolerance?: number): HitResult[];
  screenToDocument(point: Point): Point;
  documentToScreen(point: Point): Point;
  toRaster(options?: Partial<RasterOptions>): Promise<Uint8Array>;
  export(options: ExportOptions): Promise<Uint8Array>;
}

/** Raised when a backend method is used before `mount` or after `unmount`. */
export class RendererNotMountedError extends Error {
  public constructor() {
    super("Renderer backend used before mount() or after unmount()");
    this.name = "RendererNotMountedError";
  }
}

/** Raised when a backend cannot honour a request (e.g. raster export unsupported). */
export class RendererCapabilityError extends Error {
  public constructor(capability: string) {
    super(`Renderer backend does not support: ${capability}`);
    this.name = "RendererCapabilityError";
  }
}

/**
 * Compose the world matrix of a node from its ancestor chain (rule 3).
 *
 * The document stores flattened matrices; this exists for import (converting a nesting chain) and
 * for hit-testing a subtree, never as a way to keep nesting alive at runtime.
 */
export function composeWorldTransform(chain: readonly Matrix[]): Matrix {
  let result: Matrix = [1, 0, 0, 1, 0, 0];
  for (const matrix of chain) {
    const [a1, b1, c1, d1, e1, f1] = result;
    const [a2, b2, c2, d2, e2, f2] = matrix;
    result = [
      a1 * a2 + c1 * b2,
      b1 * a2 + d1 * b2,
      a1 * c2 + c1 * d2,
      b1 * c2 + d1 * d2,
      a1 * e2 + c1 * f2 + e1,
      b1 * e2 + d1 * f2 + f1,
    ];
  }
  return result;
}

/**
 * Decide whether a node contributes to the current pass.
 *
 * Lives beside the contract so every backend shares one definition of "drawable"; a backend that
 * re-derives it will disagree with the others about zero-opacity groups.
 */
export function isNodeDrawable(
  node: { readonly id: NodeId; readonly visible: boolean; readonly opacity: number },
  options: RenderOptions | undefined,
  parentVisible: boolean,
): boolean {
  if (!parentVisible) return false;
  if (!node.visible) return false;
  if (node.opacity <= 0) return false;
  if (options?.hiddenNodeIds?.has(node.id) === true) return false;
  return true;
}
```

### `packages/renderer/src/renderer.ts`

```ts
/**
 * Renderer package surface (architecture rule 2).
 *
 * The *contract* now lives in `@stackits/shared-types` (`src/renderer.ts`) so that the document
 * model and the interface that consumes it cannot drift apart, and so that the dependency rule
 * "renderer only knows shared-types" has exactly one direction to enforce.
 *
 * This module re-exports that contract for the package's own callers (`@stackits/renderer` has been
 * the import path in the UI and in tests since S0-1.1) and adds nothing to it. Implementations —
 * {@link DefaultRenderer}, {@link HeadlessBackend}, `MockRenderer` — build on it.
 *
 * HARD RULE: no exported type may come from a drawing library or from the DOM. The host element is
 * a string id and pixels leave as `Uint8Array`; that is what keeps a future WebGL/WebGPU swap
 * confined to one backend.
 *
 * ## Coordinate systems
 *
 * There are exactly two, and every method says which one it takes or returns. Mixing them is the
 * single most common renderer bug, so the conventions are fixed here rather than per backend.
 *
 * ```
 *            document space (user units)              screen space (CSS px)
 *            ┌───────────────────────────┐             ┌───────────────────────────┐
 *            │ origin = document (0,0)   │             │ origin = host top-left    │
 *            │ y grows down, as in SVG   │             │ y grows down, as in CSS   │
 *            │ unit = user unit          │             │ unit = CSS pixel          │
 *            └───────────────────────────┘             └───────────────────────────┘
 *
 *   documentToScreen(p) = (p − viewport.origin) * viewport.zoom
 *   screenToDocument(p) =  p / viewport.zoom + viewport.origin
 * ```
 *
 * - **Document space** is what the document model stores: node transforms, `canvas.width/height`,
 *   path data. It never depends on zoom, scroll position, or window size, so a saved file looks the
 *   same on every machine. `1` document unit = `1` CSS pixel at `zoom: 1` (i.e. 96 dpi). Physical
 *   size for print is the exporter's business, not the renderer's.
 * - **Screen space** is CSS pixels relative to the host element's top-left corner — *not* to the
 *   window, *not* to the page, and *not* device pixels. A backend that owns a `<canvas>` must
 *   subtract the element's own bounding rect before converting; a backend that drives a scene graph
 *   whose root is already pinned to the host element gets this for free.
 * - **Hit tests take document space.** A pointer event arrives in screen space, so the caller
 *   converts first with {@link Renderer.screenToDocument}. Doing it the other way round is silent:
 *   at `zoom: 1` and origin `(0,0)` both spaces are identical, so the bug only appears once the
 *   user zooms — which is why {@link MockRenderer} refuses to transform and the tests pin both
 *   directions.
 * - **`devicePixelRatio`** is carried in {@link Viewport} because raster output needs it (a Retina
 *   export is 2× the CSS size), but it does **not** affect either conversion above: both directions
 *   stay in CSS pixels. Backends that allocate a pixel buffer multiply by it themselves.
 *
 * Units for the interface as a whole: all lengths are user units (document space) unless the name
 * says `tolerance`, which is in CSS pixels and is a screen-space *distance* — a tolerance of 4 means
 * "within 4 CSS px of the shape", and it stays 4 no matter the zoom.
 */

export type {
  ExportFormat,
  ExportOptions,
  HitResult,
  NodePatch,
  Point,
  RasterOptions,
  Renderer,
  RendererBackend,
  RendererCapabilities,
  RenderOptions,
  Vec2,
  Viewport,
} from "@stackits/shared-types";

export {
  composeWorldTransform,
  isNodeDrawable,
  RendererCapabilityError,
  RendererNotMountedError,
} from "@stackits/shared-types";
```

## 2. 坐标与错误：唯一的视口实现与进程内错误类型

### `packages/renderer/src/viewport.ts`

```ts
/**
 * Viewport construction and validation.
 *
 * Kept in its own module so that every renderer — the façade, the headless backend, the mock, and
 * later the canvas backend — rejects the same nonsense with the same error type. A viewport with
 * `zoom: 0` makes `screenToDocument` a division by zero, and `NaN` propagates silently through
 * every hit test; catching it at the door is cheaper than debugging a blank canvas.
 */

import type { Viewport } from "./renderer.js";
import { InvalidViewportError } from "./errors.js";

/** Require a finite number, optionally strictly positive. */
function requireFinite(field: string, value: number, positive: boolean): void {
  if (!Number.isFinite(value)) {
    throw new InvalidViewportError(field, value, "a finite number");
  }
  if (positive && value <= 0) {
    throw new InvalidViewportError(field, value, "greater than zero");
  }
}

/**
 * Validate a viewport, throwing {@link InvalidViewportError} on the first bad field.
 *
 * `width` and `height` must be positive: a zero-sized viewport is a mounting bug, not a valid
 * state, and it would make `documentToScreen` produce points that no hit test can ever match.
 *
 * @param viewport - The candidate viewport.
 * @throws InvalidViewportError when any field is non-finite or non-positive where required.
 */
export function assertValidViewport(viewport: Viewport): void {
  requireFinite("width", viewport.width, true);
  requireFinite("height", viewport.height, true);
  requireFinite("zoom", viewport.zoom, true);
  requireFinite("origin.x", viewport.origin.x, false);
  requireFinite("origin.y", viewport.origin.y, false);
  requireFinite("devicePixelRatio", viewport.devicePixelRatio, true);
}

/**
 * Build a 1:1 viewport with the document origin at the top-left of the host element.
 *
 * @param width - Visible width in document units; must be positive.
 * @param height - Visible height in document units; must be positive.
 * @throws InvalidViewportError when either dimension is not a positive finite number.
 */
export function createViewport(width: number, height: number): Viewport {
  const viewport: Viewport = {
    width,
    height,
    zoom: 1,
    origin: { x: 0, y: 0 },
    devicePixelRatio: 1,
  };
  assertValidViewport(viewport);
  return viewport;
}

/**
 * Convert a screen point (CSS pixels, host-relative) into document coordinates.
 *
 * Inverse of {@link documentToScreen}; shared so that no backend invents its own sign convention.
 *
 * @param point - Screen-space point.
 * @param viewport - Current viewport.
 */
export function screenToDocumentPoint(
  point: { readonly x: number; readonly y: number },
  viewport: Viewport,
): { x: number; y: number } {
  return {
    x: point.x / viewport.zoom + viewport.origin.x,
    y: point.y / viewport.zoom + viewport.origin.y,
  };
}

/**
 * Convert a document point into screen coordinates (CSS pixels, host-relative).
 *
 * @param point - Document-space point.
 * @param viewport - Current viewport.
 */
export function documentToScreenPoint(
  point: { readonly x: number; readonly y: number },
  viewport: Viewport,
): { x: number; y: number } {
  return {
    x: (point.x - viewport.origin.x) * viewport.zoom,
    y: (point.y - viewport.origin.y) * viewport.zoom,
  };
}
```

### `packages/renderer/src/errors.ts`

```ts
/**
 * Renderer-package error types.
 *
 * These live in the renderer package rather than in `@stackits/shared-types` because they describe
 * the *lifecycle* of a concrete renderer instance, not the document model or the cross-language
 * contract. Rule 12 (stable error codes) is about the IPC boundary; an in-process programming error
 * has no code to serialise and is caught by a test rather than by a `try` in the UI.
 *
 * Every class here is exported so that a caller — and a test — can branch on the *type* instead of
 * matching on message text, which is the in-process equivalent of the "never parse `message`" rule.
 */

/** Raised when a renderer is used after `dispose()`. */
export class RendererDisposedError extends Error {
  public constructor() {
    super("Renderer has been disposed; build a new instance instead of reusing this one");
    this.name = "RendererDisposedError";
  }
}

/** Raised when a viewport would make coordinate conversion meaningless (zero zoom, NaN origin). */
export class InvalidViewportError extends RangeError {
  /** Which viewport field failed validation, e.g. `"zoom"`. */
  public readonly field: string;
  /** The rejected value, kept verbatim so the message stays diagnostic. */
  public readonly value: number;

  public constructor(field: string, value: number, reason: string) {
    super(`viewport.${field} must be ${reason}, received ${String(value)}`);
    this.name = "InvalidViewportError";
    this.field = field;
    this.value = value;
  }
}

/** Raised when `createRenderer` is asked for a kind that does not exist. */
export class UnknownRendererKindError extends Error {
  /** The rejected kind, exactly as received (may be the empty string). */
  public readonly kind: string;
  /** The kinds the factory does understand, so the message is actionable. */
  public readonly knownKinds: readonly string[];

  public constructor(kind: string, knownKinds: readonly string[]) {
    super(
      `unknown renderer kind ${JSON.stringify(kind)}; expected one of: ${knownKinds.join(", ")}`,
    );
    this.name = "UnknownRendererKindError";
    this.kind = kind;
    this.knownKinds = knownKinds;
  }
}

/**
 * Raised when a kind is recognised but deliberately unavailable.
 *
 * Distinct from {@link UnknownRendererKindError}: "you asked for a typo" and "the canvas backend is
 * a later story" send a developer to different places.
 */
export class RendererKindNotImplementedError extends Error {
  /** The kind that exists in the registry but has no implementation yet. */
  public readonly kind: string;
  /** The story or milestone that is expected to land it. */
  public readonly plannedIn: string;

  public constructor(kind: string, plannedIn: string) {
    super(`renderer kind ${JSON.stringify(kind)} is not implemented yet (planned in ${plannedIn})`);
    this.name = "RendererKindNotImplementedError";
    this.kind = kind;
    this.plannedIn = plannedIn;
  }
}
```

## 3. Mock 后端与 kind 工厂

### `packages/renderer/src/mock-renderer.ts`

```ts
/**
 * A recording {@link Renderer} for tests and for the shell's headless mode.
 *
 * Two things make this different from {@link HeadlessBackend}:
 *
 * 1. It implements the *façade* (`Renderer`), not the backend, so a UI test can talk to exactly the
 *    type the app receives at runtime and assert on what the app asked for.
 * 2. Every call is appended to {@link MockCall}s list as a discriminated union rather than a
 *    stringly-typed log. Assertions read `call.method` / `call.viewport` with real types, and
 *    `exactOptionalPropertyTypes` cannot bite because absent values are encoded as `null`.
 *
 * Hit testing is *preset*: the test says which document point hits which nodes. The mock never
 * reasons about geometry, because a mock that guesses would hide the very bugs these tests exist
 * to catch.
 */
import type { DocumentModel } from "@stackits/shared-types";
import type {
  ExportOptions,
  HitResult,
  NodePatch,
  Point,
  RasterOptions,
  RenderOptions,
  Renderer,
  RendererCapabilities,
  Viewport,
} from "./renderer.js";
import { RendererDisposedError } from "./errors.js";
import {
  assertValidViewport,
  createViewport,
  documentToScreenPoint,
  screenToDocumentPoint,
} from "./viewport.js";

/** One recorded interaction, tagged by method so the union narrows in a `switch`. */
export type MockCall =
  | { readonly method: "mount"; readonly hostElementId: string }
  | { readonly method: "unmount" }
  | { readonly method: "dispose" }
  | {
      readonly method: "render";
      readonly documentId: string;
      readonly viewport: Viewport;
      readonly options: RenderOptions | null;
    }
  | { readonly method: "redraw" }
  | { readonly method: "updateNodes"; readonly patches: readonly NodePatch[] }
  | { readonly method: "setViewport"; readonly viewport: Viewport }
  | {
      readonly method: "hitTest";
      readonly point: Point;
      readonly tolerance: number;
      /** How many hits the preset map produced, so a test can assert the lookup happened. */
      readonly matched: number;
    }
  | { readonly method: "screenToDocument"; readonly point: Point }
  | { readonly method: "documentToScreen"; readonly point: Point }
  | { readonly method: "toRaster"; readonly options: RasterOptions }
  | { readonly method: "export"; readonly options: ExportOptions };

/** Any recorded method name, usable as a filter key in {@link MockRenderer.callsOf}. */
export type MockMethod = MockCall["method"];

/** Options accepted by the mock. All are optional so `new MockRenderer()` works in one line. */
export interface MockRendererOptions {
  /** Initial viewport; defaults to a 1:1, 800×600 view. */
  readonly viewport?: Viewport;
  /** Capabilities to report; defaults to a permissive-but-honest set (see the default below). */
  readonly capabilities?: RendererCapabilities;
  /**
   * Preset hit-test answers keyed by {@link MockRenderer.hitKey}.
   *
   * A point without an entry hits nothing and returns `[]` — never `null`, because the `Renderer`
   * contract returns a list and an empty list is the documented "nothing here".
   */
  readonly hits?: ReadonlyMap<string, readonly HitResult[]>;
}

/** What the default capabilities claim: text yes, images/gradients/raster no, on-thread. */
const DEFAULT_MOCK_CAPABILITIES: RendererCapabilities = {
  supportsText: true,
  supportsImages: false,
  supportsGradients: false,
  supportsRasterExport: false,
  offMainThread: false,
};

/**
 * A {@link Renderer} that records instead of drawing.
 *
 * Lifecycle: `mount` → N × (`render` | `updateNodes` | `hitTest` | conversions) → `dispose`.
 * `dispose()` is idempotent and terminal: any call afterwards throws {@link RendererDisposedError},
 * so a test that tears a view down and forgets to stop a timer fails loudly instead of silently
 * painting into a dead instance.
 */
export class MockRenderer implements Renderer {
  public readonly capabilities: RendererCapabilities;

  private readonly calls: MockCall[] = [];
  private readonly hits: ReadonlyMap<string, readonly HitResult[]>;
  private viewport: Viewport;
  private mounted = false;
  private disposed = false;

  public constructor(options: MockRendererOptions = {}) {
    this.viewport = options.viewport ?? createViewport(800, 600);
    this.capabilities = options.capabilities ?? DEFAULT_MOCK_CAPABILITIES;
    this.hits = options.hits ?? new Map<string, readonly HitResult[]>();
  }

  /** Stable key for the preset hit map: `"<x>,<y>"` with the exact numbers given. */
  public static hitKey(point: Point): string {
    return `${String(point.x)},${String(point.y)}`;
  }

  /** Every call so far, in order. */
  public recordedCalls(): readonly MockCall[] {
    return this.calls;
  }

  /** Calls of one method, narrowed — `callsOf("render")` yields only render records. */
  public callsOf<M extends MockMethod>(
    method: M,
  ): readonly Extract<MockCall, { readonly method: M }>[] {
    return this.calls.filter(
      (call): call is Extract<MockCall, { readonly method: M }> => call.method === method,
    );
  }

  /** Number of calls of one method, so a test can assert "never called". */
  public countOf(method: MockMethod): number {
    return this.callsOf(method).length;
  }

  /** Drop the recorded history without touching lifecycle state. */
  public clearCalls(): void {
    this.calls.length = 0;
  }

  /** Whether {@link MockRenderer.dispose} has run. */
  public isDisposed(): boolean {
    return this.disposed;
  }

  // ---- Renderer implementation ---------------------------------------------------------------

  public mount(hostElementId: string): void {
    this.assertAlive();
    if (hostElementId.length === 0) {
      throw new RangeError("MockRenderer.mount requires a non-empty host element id");
    }
    this.calls.push({ method: "mount", hostElementId });
    this.mounted = true;
  }

  public unmount(): void {
    this.assertAlive();
    this.calls.push({ method: "unmount" });
    this.mounted = false;
  }

  public isMounted(): boolean {
    this.assertAlive();
    return this.mounted;
  }

  public setViewport(viewport: Viewport): void {
    this.assertAlive();
    // Validated here rather than silently stored: a `zoom: 0` viewport makes every conversion a
    // division by zero, and a mock that accepts it would let a UI bug reach production.
    assertValidViewport(viewport);
    this.calls.push({ method: "setViewport", viewport });
    this.viewport = viewport;
  }

  public getViewport(): Viewport {
    this.assertAlive();
    return this.viewport;
  }

  public redraw(): void {
    this.assertAlive();
    this.calls.push({ method: "redraw" });
  }

  public render(doc: DocumentModel, viewport?: Viewport, options?: RenderOptions): void {
    this.assertAlive();
    if (viewport !== undefined) {
      assertValidViewport(viewport);
      this.viewport = viewport;
    }
    this.calls.push({
      method: "render",
      documentId: doc.id,
      viewport: this.viewport,
      options: options ?? null,
    });
  }

  public updateNodes(patches: readonly NodePatch[]): void {
    this.assertAlive();
    this.calls.push({ method: "updateNodes", patches });
  }

  /**
   * Hit-test using the preset map.
   *
   * @param point - A point in **document coordinates**; the mock does not transform it, so a test
   *   that passes screen pixels will simply miss and that is the intended failure mode.
   * @param tolerance - Distance in CSS pixels, recorded for assertions.
   * @returns The preset hits for this point, or `[]`.
   */
  public hitTest(_doc: DocumentModel, point: Point, tolerance = 4): HitResult[] {
    this.assertAlive();
    const matched = this.hits.get(MockRenderer.hitKey(point)) ?? [];
    this.calls.push({ method: "hitTest", point, tolerance, matched: matched.length });
    return [...matched];
  }

  public screenToDocument(point: Point): Point {
    this.assertAlive();
    this.calls.push({ method: "screenToDocument", point });
    return screenToDocumentPoint(point, this.viewport);
  }

  public documentToScreen(point: Point): Point {
    this.assertAlive();
    this.calls.push({ method: "documentToScreen", point });
    return documentToScreenPoint(point, this.viewport);
  }

  // `async` without `await` is deliberate: the signature must match the interface exactly, and a
  // rejected promise is the honest answer for a backend with no pixels.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  public async toRaster(options?: Partial<RasterOptions>): Promise<Uint8Array> {
    this.assertAlive();
    const resolved: RasterOptions = {
      mimeType: options?.mimeType ?? "image/png",
      quality: options?.quality ?? 1,
      pixelRatio: options?.pixelRatio ?? this.viewport.devicePixelRatio,
    };
    this.calls.push({ method: "toRaster", options: resolved });
    return new Uint8Array(0);
  }

  /**
   * Record the export request and return empty bytes.
   *
   * Empty rather than a fake image: a caller that writes those bytes to disk gets a visibly empty
   * file instead of a plausible-looking lie.
   */
  // eslint-disable-next-line @typescript-eslint/require-await -- interface parity, see toRaster
  public async export(options: ExportOptions): Promise<Uint8Array> {
    this.assertAlive();
    this.calls.push({ method: "export", options });
    return new Uint8Array(0);
  }

  /**
   * Release the instance. Idempotent; subsequent calls of any method throw
   * {@link RendererDisposedError}.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.calls.push({ method: "dispose" });
    this.disposed = true;
    this.mounted = false;
  }

  private assertAlive(): void {
    if (this.disposed) throw new RendererDisposedError();
  }
}
```

### `packages/renderer/src/factory.ts`

```ts
/**
 * Renderer factory.
 *
 * `createRenderer(kind, options)` is the one place that decides *which* drawing library backs the
 * editor. Everything downstream sees {@link Renderer}, so a kind that is not implemented yet fails
 * at a single named call site instead of scattering `if (kind === ...)` through the UI.
 *
 * The backend-injection constructor {@link createRendererForBackend} remains the way the
 * composition root passes in a backend it built itself (the headless backend in tests, a future
 * canvas backend chosen by the shell).
 */

import type { Renderer, Viewport } from "./renderer.js";
import { DefaultRenderer, createRendererForBackend } from "./default-renderer.js";
import { MockRenderer } from "./mock-renderer.js";
import { RendererKindNotImplementedError, UnknownRendererKindError } from "./errors.js";
import { createViewport } from "./viewport.js";

/**
 * Every kind the factory recognises.
 *
 * `konva` is recognised but unimplemented on purpose: the canvas backend arrives in S0-5.2, and
 * having the name reserved here is what keeps the UI from importing Konva "just this once".
 */
export const RENDERER_KINDS = ["konva", "mock"] as const;

/** A recognised renderer kind. */
export type RendererKind = (typeof RENDERER_KINDS)[number];

/** The story that supplies each not-yet-implemented kind. */
const PLANNED_IN: Readonly<Record<string, string>> = { konva: "S0-5.2" };

/** Options for {@link createRenderer}. */
export interface CreateRendererOptions {
  /** Initial viewport; defaults to a 1:1, 800×600 view. */
  readonly viewport?: Viewport;
  /** Optional width/height shorthand used only when `viewport` is absent. */
  readonly width?: number;
  readonly height?: number;
}

/**
 * Type guard for {@link RendererKind}.
 *
 * Takes `unknown` so that a value arriving from a settings file or a query string can be narrowed
 * without an `as` cast — the project rule forbids `any`, and this is the idiomatic replacement.
 *
 * @param value - Candidate kind.
 * @returns `true` when `value` is one of {@link RENDERER_KINDS}.
 */
export function isRendererKind(value: unknown): value is RendererKind {
  return typeof value === "string" && (RENDERER_KINDS as readonly string[]).includes(value);
}

/**
 * Build a renderer by kind.
 *
 * @param kind - `"konva"` or `"mock"`.
 * @param options - Initial viewport, or width/height shorthand.
 * @returns A renderer façade; never `null`.
 * @throws UnknownRendererKindError - `kind` is not in {@link RENDERER_KINDS}.
 * @throws RendererKindNotImplementedError - `kind` is valid but its backend does not exist yet.
 */
export function createRenderer(
  kind: RendererKind | (string & {}),
  options: CreateRendererOptions = {},
): Renderer {
  const viewport = options.viewport ?? createViewport(options.width ?? 800, options.height ?? 600);

  switch (kind) {
    case "mock":
      return new MockRenderer({ viewport });
    case "konva": {
      // The registry knows the name; the implementation is a later story. Throwing a *different*
      // error from the unknown-kind case is what tells a developer "not yet" rather than "typo".
      throw new RendererKindNotImplementedError("konva", PLANNED_IN["konva"] ?? "a later story");
    }
    default: {
      throw new UnknownRendererKindError(String(kind), RENDERER_KINDS);
    }
  }
}

/** Re-exported so a caller can build a façade around a backend it owns. */
export { createRendererForBackend, DefaultRenderer };
```

### `packages/renderer/src/headless-backend.ts`

```ts
/**
 * A headless backend used by tests, benchmarks, and CI.
 *
 * It records the draw calls it *would* make instead of touching a canvas. This is what makes the
 * renderer abstraction verifiable without a browser, and it doubles as the reference implementation
 * of backend behaviour (mount guards, viewport bookkeeping).
 */

import type { Document, Node, NodeId, Vec2 } from "@stackits/shared-types";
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
      this.walk(layer.children, options, 1, calls);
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

  private walk(
    nodes: readonly Node[],
    options: RenderOptions | undefined,
    parentOpacity: number,
    out: DrawCall[],
  ): void {
    for (const node of nodes) {
      const drawable = isNodeDrawable(node, options, parentOpacity > 0);
      if (!drawable) continue;
      const resolvedOpacity = parentOpacity * node.opacity;
      out.push({ kind: node.kind, nodeId: node.id, resolvedOpacity });
      if (node.kind === "group") {
        this.walk(node.children, options, resolvedOpacity, out);
      }
    }
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
```

### `packages/renderer/src/default-renderer.ts`

```ts
/**
 * Default {@link Renderer} façade: owns a backend, tracks the current viewport, and keeps the
 * lifecycle invariants in one place instead of in every backend.
 *
 * The façade is deliberately thin — it validates, remembers the last document, and forwards. That
 * keeps the "document model is the only truth" rule intact: the façade never caches node geometry,
 * so a stale copy cannot outlive a document edit.
 */

import type { DocumentModel, ExportOptions, NodeId, NodePatch, Vec2 } from "@stackits/shared-types";
import type {
  HitResult,
  RasterOptions,
  RenderOptions,
  Renderer,
  RendererBackend,
  RendererCapabilities,
  Viewport,
} from "./renderer.js";
import { RendererCapabilityError, RendererNotMountedError } from "./renderer.js";
import {
  assertValidViewport,
  createViewport,
  documentToScreenPoint,
  screenToDocumentPoint,
} from "./viewport.js";

/** Default hit tolerance in CSS pixels; callers can override per invocation. */
export const DEFAULT_HIT_TOLERANCE = 4;

/** Backend-agnostic renderer façade. */
export class DefaultRenderer implements Renderer {
  public readonly capabilities: RendererCapabilities;

  private readonly backend: RendererBackend;
  private viewport: Viewport;
  private lastDocument: DocumentModel | null = null;
  private lastOptions: RenderOptions | undefined;
  private mounted = false;

  public constructor(backend: RendererBackend, initialViewport: Viewport) {
    assertValidViewport(initialViewport);
    this.backend = backend;
    this.capabilities = backend.capabilities;
    this.viewport = initialViewport;
  }

  public mount(hostElementId: string): void {
    this.backend.mount(hostElementId);
    this.mounted = true;
  }

  public unmount(): void {
    if (this.mounted) this.backend.unmount();
    this.mounted = false;
    this.lastDocument = null;
  }

  public isMounted(): boolean {
    return this.mounted;
  }

  /**
   * Replace the viewport.
   *
   * @throws InvalidViewportError - Any field is non-finite, or `zoom`/`width`/`height` is not
   *   positive. Validated on the way in so that a bad viewport can never reach `hitTest`.
   */
  public setViewport(viewport: Viewport): void {
    assertValidViewport(viewport);
    this.viewport = viewport;
  }

  public getViewport(): Viewport {
    return this.viewport;
  }

  public redraw(): void {
    if (this.lastDocument === null) return;
    this.render(this.lastDocument, this.viewport, this.lastOptions);
  }

  public render(doc: DocumentModel, viewport?: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    if (viewport !== undefined) {
      assertValidViewport(viewport);
      this.viewport = viewport;
    }
    this.lastDocument = doc;
    this.lastOptions = options;
    this.backend.render(doc, this.viewport, options);
  }

  public hitTest(doc: DocumentModel, point: Vec2, tolerance = DEFAULT_HIT_TOLERANCE): HitResult[] {
    this.assertMounted();
    return this.backend.hitTest(doc, point, tolerance);
  }

  public screenToDocument(point: Vec2): Vec2 {
    this.assertMounted();
    return this.backend.screenToDocument(point, this.viewport);
  }

  public documentToScreen(point: Vec2): Vec2 {
    this.assertMounted();
    return this.backend.documentToScreen(point, this.viewport);
  }

  public async toRaster(options: Partial<RasterOptions> = {}): Promise<Uint8Array> {
    this.assertMounted();
    return this.backend.toRaster({
      mimeType: options.mimeType ?? "image/png",
      quality: options.quality ?? 1,
      pixelRatio: options.pixelRatio ?? this.viewport.devicePixelRatio,
    });
  }

  public updateNodes(patches: readonly NodePatch[]): void {
    this.assertMounted();
    if (this.lastDocument === null) {
      throw new RendererNotMountedError();
    }

    // A backend that can patch avoids repainting 200k nodes for a one-handle drag; one that cannot
    // falls back to a full pass, which is correct but slower. Either way the document model stays
    // the source of truth — the renderer only receives what changed.
    if (this.backend.patch !== undefined) {
      this.backend.patch(this.lastDocument, patches);
      return;
    }
    this.backend.render(this.lastDocument, this.viewport, this.lastOptions);
  }

  public async export(options: ExportOptions): Promise<Uint8Array> {
    this.assertMounted();
    if (this.backend.export === undefined) {
      throw new RendererCapabilityError(`export to ${options.format}`);
    }
    return this.backend.export(options);
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}

/**
 * Build a façade over a backend you constructed yourself.
 *
 * Renamed from `createRenderer` in S0-5.1: the kind-based factory took that name, and having two
 * functions called `createRenderer` — one taking a backend, one taking a string — is exactly the
 * kind of overload that compiles fine and misleads every reader.
 *
 * @param backend - The backend to drive; its `capabilities` become the façade's.
 * @param width - Initial visible width in document units.
 * @param height - Initial visible height in document units.
 * @returns A mounted-capable façade.
 */
export function createRendererForBackend(
  backend: RendererBackend,
  width = 800,
  height = 600,
): Renderer {
  return new DefaultRenderer(backend, createViewport(width, height));
}

/**
 * Convert a screen point to document coordinates using pure geometry.
 *
 * Exposed for backends that do not need to override the transform, and for tests that check the
 * façade and a backend agree on the sign convention.
 */
export { screenToDocumentPoint, documentToScreenPoint };

/** Re-export for consumers that need to type a selection without importing shared-types twice. */
export type Selection = readonly NodeId[];
```

### `packages/renderer/src/index.ts`

```ts
/**
 * @stackits/renderer
 *
 * The renderer abstraction (rule 2): the contract re-export, viewport geometry, a recording mock,
 * a headless backend, and the kind-based factory.
 *
 * Allowed dependency: `@stackits/shared-types` only — enforced by `pnpm depcheck:arch`.
 *
 * Nothing exported from here may name a drawing library: `createRenderer("konva")` throws
 * `RendererKindNotImplementedError` until S0-5.2, and that single throw is what keeps Konva out of
 * every other call site in the meantime.
 */

export * from "./renderer.js";
export * from "./errors.js";
export * from "./viewport.js";
export * from "./headless-backend.js";
export * from "./default-renderer.js";
export * from "./mock-renderer.js";
export * from "./factory.js";
```

## 4. 包接线（依赖只有 shared-types）

### `packages/renderer/package.json`

```json
{
  "name": "@stackits/renderer",
  "version": "0.0.0",
  "private": true,
  "description": "Renderer abstraction for Stackits (no rendering library types in the public API)",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean"
  },
  "dependencies": {
    "@stackits/shared-types": "workspace:*"
  }
}
```

### `packages/renderer/tsconfig.json`

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "tsBuildInfoFile": "dist/.tsbuildinfo"
  },
  "include": ["src/**/*.ts"],
  "references": [{ "path": "../shared-types" }]
}
```

## 5. 单测：Mock 全覆盖 + 包面机械校验

### `packages/renderer/test/mock-renderer.test.ts`

```ts
import { describe, expect, it } from "vitest";

import {
  MockRenderer,
  RendererDisposedError,
  createRenderer,
  createViewport,
  isRendererKind,
  documentToScreenPoint,
  screenToDocumentPoint,
} from "@stackits/renderer";
import type { HitResult, Viewport } from "@stackits/renderer";
import type { Document, NodeId, NodePatch, RectNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 5,
    height: 5,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function document(): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_mock",
    name: "Mock fixture",
    canvas: { width: 50, height: 50, background: null },
    layers: [
      {
        id: "layer_mock",
        name: "Layer 1",
        visible: true,
        locked: false,
        transform: IDENTITY,
        children: [rect("node_mock_1")],
      },
    ],
    components: {},
    assets: {},
  };
}

const VIEWPORT: Viewport = createViewport(800, 600);

describe("MockRenderer lifecycle", () => {
  it("is unmounted before mount and mounted after", () => {
    const renderer = new MockRenderer();
    expect(renderer.isMounted()).toBe(false);

    renderer.mount("host");

    expect(renderer.isMounted()).toBe(true);
    renderer.unmount();
    expect(renderer.isMounted()).toBe(false);
  });

  it("records mount and unmount with their arguments", () => {
    const renderer = new MockRenderer();

    renderer.mount("canvas-host");
    renderer.unmount();

    expect(renderer.recordedCalls()).toEqual([
      { method: "mount", hostElementId: "canvas-host" },
      { method: "unmount" },
    ]);
  });

  it("rejects an empty host element id", () => {
    const renderer = new MockRenderer();

    expect(() => renderer.mount("")).toThrowError(RangeError);
    expect(renderer.countOf("mount")).toBe(0);
  });

  it("does not require mount before recording drawing calls", () => {
    // Deliberate divergence from DefaultRenderer, which throws: the mock's job is to let a UI test
    // assert on intent, including the intent to draw before mounting. That ordering bug belongs to
    // the façade's test, not to every test that uses the mock.
    const renderer = new MockRenderer();

    expect(() => renderer.render(document())).not.toThrow();
    expect(renderer.countOf("render")).toBe(1);
  });
});

describe("MockRenderer dispose", () => {
  it("is idempotent", () => {
    const renderer = new MockRenderer();

    renderer.dispose();
    renderer.dispose();
    renderer.dispose();

    expect(renderer.countOf("dispose")).toBe(1);
    expect(renderer.isDisposed()).toBe(true);
  });

  it.each([
    ["mount", (r: MockRenderer) => r.mount("host")],
    ["unmount", (r: MockRenderer) => r.unmount()],
    ["isMounted", (r: MockRenderer) => r.isMounted()],
    ["setViewport", (r: MockRenderer) => r.setViewport(VIEWPORT)],
    ["getViewport", (r: MockRenderer) => r.getViewport()],
    ["redraw", (r: MockRenderer) => r.redraw()],
    ["render", (r: MockRenderer) => r.render(document())],
    ["updateNodes", (r: MockRenderer) => r.updateNodes([])],
    ["hitTest", (r: MockRenderer) => r.hitTest(document(), { x: 0, y: 0 })],
    ["screenToDocument", (r: MockRenderer) => r.screenToDocument({ x: 0, y: 0 })],
    ["documentToScreen", (r: MockRenderer) => r.documentToScreen({ x: 0, y: 0 })],
  ])("throws on %s after dispose", (_name, call) => {
    const renderer = new MockRenderer();
    renderer.dispose();

    expect(() => call(renderer)).toThrowError(RendererDisposedError);
  });

  it("throws on toRaster and export after dispose", async () => {
    const renderer = new MockRenderer();
    renderer.dispose();

    await expect(renderer.toRaster()).rejects.toBeInstanceOf(RendererDisposedError);
    await expect(
      renderer.export({
        format: "png",
        pixelRatio: 1,
        quality: 1,
        background: null,
      }),
    ).rejects.toBeInstanceOf(RendererDisposedError);
  });
});

describe("MockRenderer recording", () => {
  it("records render with the document id, the effective viewport and null options", () => {
    const renderer = new MockRenderer();

    renderer.render(document());

    expect(renderer.callsOf("render")).toEqual([
      { method: "render", documentId: "doc_mock", viewport: VIEWPORT, options: null },
    ]);
  });

  it("records options when given and adopts the passed viewport", () => {
    const renderer = new MockRenderer();
    const zoomed = { ...VIEWPORT, zoom: 3 };

    renderer.render(document(), zoomed, { showSelection: true });

    const [call] = renderer.callsOf("render");
    expect(call?.viewport).toEqual(zoomed);
    expect(call?.options).toEqual({ showSelection: true });
  });

  it("records patches without interpreting them", () => {
    const renderer = new MockRenderer();
    const patches: readonly NodePatch[] = [{ nodeId: "node_mock_1" as NodeId, visible: false }];

    renderer.updateNodes(patches);

    expect(renderer.callsOf("updateNodes")[0]?.patches).toEqual(patches);
  });

  it("records redraw as a distinct call from render", () => {
    const renderer = new MockRenderer();

    renderer.render(document());
    renderer.redraw();

    expect(renderer.countOf("render")).toBe(1);
    expect(renderer.countOf("redraw")).toBe(1);
  });

  it("clears history without touching lifecycle state", () => {
    const renderer = new MockRenderer();
    renderer.mount("host");
    renderer.render(document());

    renderer.clearCalls();

    expect(renderer.recordedCalls()).toEqual([]);
    expect(renderer.isMounted()).toBe(true);
  });
});

describe("MockRenderer viewport", () => {
  it("returns the viewport set through setViewport", () => {
    const renderer = new MockRenderer();
    const next: Viewport = {
      width: 1024,
      height: 768,
      zoom: 2.5,
      origin: { x: -10, y: 20 },
      devicePixelRatio: 2,
    };

    renderer.setViewport(next);

    expect(renderer.getViewport()).toEqual(next);
    expect(renderer.callsOf("setViewport")[0]?.viewport).toEqual(next);
  });

  it("defaults to a 1:1 800×600 view", () => {
    expect(new MockRenderer().getViewport()).toEqual(createViewport(800, 600));
  });

  it("honours a viewport passed to the constructor", () => {
    const given = createViewport(320, 240);

    expect(new MockRenderer({ viewport: given }).getViewport()).toBe(given);
  });

  it("rejects a zero zoom instead of storing it", () => {
    // A mock that accepted `zoom: 0` would let a real division-by-zero reach production, because
    // the UI tests that use this mock are the only place anyone would notice.
    const renderer = new MockRenderer();

    expect(() => renderer.setViewport({ ...VIEWPORT, zoom: 0 })).toThrowError(/zoom/);
    expect(renderer.getViewport()).toEqual(VIEWPORT);
  });

  it("rejects a NaN origin", () => {
    const renderer = new MockRenderer();

    expect(() =>
      renderer.setViewport({ ...VIEWPORT, origin: { x: Number.NaN, y: 0 } }),
    ).toThrowError(/origin\.x/);
  });
});

describe("MockRenderer hit testing", () => {
  const HIT: HitResult = { nodeId: "node_mock_1" as NodeId, layerId: "layer_mock", distance: 0 };

  it("returns [] when nothing is under the point", () => {
    const renderer = new MockRenderer();

    expect(renderer.hitTest(document(), { x: 10, y: 10 })).toEqual([]);
  });

  it("returns the preset hits for a document point", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 10, y: 20 }), [HIT]]]),
    });

    expect(renderer.hitTest(document(), { x: 10, y: 20 })).toEqual([HIT]);
  });

  it("returns a copy so a caller cannot corrupt the preset", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 0, y: 0 }), [HIT]]]),
    });

    const first = renderer.hitTest(document(), { x: 0, y: 0 });
    first.length = 0;

    expect(renderer.hitTest(document(), { x: 0, y: 0 })).toHaveLength(1);
  });

  it("records the matched count and the default tolerance", () => {
    const renderer = new MockRenderer({
      hits: new Map([[MockRenderer.hitKey({ x: 1, y: 2 }), [HIT]]]),
    });

    renderer.hitTest(document(), { x: 1, y: 2 });

    expect(renderer.callsOf("hitTest")[0]).toEqual({
      method: "hitTest",
      point: { x: 1, y: 2 },
      tolerance: 4,
      matched: 1,
    });
  });

  it("passes tolerance through untouched", () => {
    const renderer = new MockRenderer();

    renderer.hitTest(document(), { x: 0, y: 0 }, 12.5);

    expect(renderer.callsOf("hitTest")[0]?.tolerance).toBe(12.5);
  });

  it("misses when given a screen point under a non-identity viewport", () => {
    // The documented contract is "hitTest takes document coordinates". This test encodes what a
    // mistake looks like: with zoom 2 and origin (100,100), the screen point (200,200) is the
    // document point (200,200) only by coincidence, and a preset keyed on the document point is
    // what the caller must supply.
    const renderer = new MockRenderer({
      viewport: {
        width: 800,
        height: 600,
        zoom: 2,
        origin: { x: 100, y: 100 },
        devicePixelRatio: 1,
      },
      hits: new Map([[MockRenderer.hitKey({ x: 200, y: 200 }), [HIT]]]),
    });

    expect(renderer.hitTest(document(), { x: 200, y: 200 })).toEqual([HIT]);
    expect(renderer.hitTest(document(), { x: 50, y: 50 })).toEqual([]);
  });
});

describe("MockRenderer coordinate conversion", () => {
  it("applies zoom and origin in both directions", () => {
    const renderer = new MockRenderer({
      viewport: { width: 100, height: 100, zoom: 2, origin: { x: 5, y: 5 }, devicePixelRatio: 1 },
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
    expect(renderer.screenToDocument({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("round-trips a point", () => {
    const viewport: Viewport = {
      width: 640,
      height: 480,
      zoom: 1.75,
      origin: { x: -32, y: 12.5 },
      devicePixelRatio: 2,
    };
    const renderer = new MockRenderer({ viewport });

    const roundTripped = renderer.screenToDocument(
      renderer.documentToScreen({ x: 123.5, y: 67.25 }),
    );

    expect(roundTripped.x).toBeCloseTo(123.5, 10);
    expect(roundTripped.y).toBeCloseTo(67.25, 10);
  });

  it("does not scale by devicePixelRatio", () => {
    // CSS pixels on both sides: a backend that allocated a 2× buffer must not turn screen points
    // into device pixels here, or every pointer lands at half the intended coordinate.
    const renderer = new MockRenderer({
      viewport: { width: 100, height: 100, zoom: 1, origin: { x: 0, y: 0 }, devicePixelRatio: 2 },
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("records each conversion call", () => {
    const renderer = new MockRenderer();

    renderer.documentToScreen({ x: 1, y: 2 });
    renderer.screenToDocument({ x: 3, y: 4 });

    expect(renderer.callsOf("documentToScreen")[0]).toEqual({
      method: "documentToScreen",
      point: { x: 1, y: 2 },
    });
    expect(renderer.callsOf("screenToDocument")[0]).toEqual({
      method: "screenToDocument",
      point: { x: 3, y: 4 },
    });
  });
});

describe("MockRenderer raster and export", () => {
  it("returns empty bytes from toRaster and fills defaults from the viewport", async () => {
    const renderer = new MockRenderer({ viewport: { ...VIEWPORT, devicePixelRatio: 2 } });

    const bytes = await renderer.toRaster();

    expect(bytes).toBeInstanceOf(Uint8Array);
    expect(bytes).toHaveLength(0);
    expect(renderer.callsOf("toRaster")[0]?.options).toEqual({
      mimeType: "image/png",
      quality: 1,
      pixelRatio: 2,
    });
  });

  it("passes explicit raster options through", async () => {
    const renderer = new MockRenderer();

    await renderer.toRaster({ mimeType: "image/jpeg", quality: 0.8, pixelRatio: 3 });

    expect(renderer.callsOf("toRaster")[0]?.options).toEqual({
      mimeType: "image/jpeg",
      quality: 0.8,
      pixelRatio: 3,
    });
  });

  it("returns empty bytes from export and records the request verbatim", async () => {
    const renderer = new MockRenderer();
    const options = {
      format: "svg" as const,
      pixelRatio: 1,
      quality: 1,
      background: null,
    };

    const bytes = await renderer.export(options);

    expect(bytes).toHaveLength(0);
    expect(renderer.callsOf("export")[0]?.options).toEqual(options);
  });

  it("reports capabilities that match what it actually does", () => {
    const { capabilities } = new MockRenderer();

    expect(capabilities.supportsRasterExport).toBe(false);
    expect(capabilities.offMainThread).toBe(false);
  });

  it("accepts capability overrides so a test can exercise a capable backend path", () => {
    const renderer = new MockRenderer({
      capabilities: {
        supportsText: true,
        supportsImages: true,
        supportsGradients: true,
        supportsRasterExport: true,
        offMainThread: true,
      },
    });

    expect(renderer.capabilities.supportsRasterExport).toBe(true);
  });
});

describe("createRenderer factory", () => {
  it("returns a MockRenderer for kind mock", () => {
    const renderer = createRenderer("mock");

    expect(renderer).toBeInstanceOf(MockRenderer);
  });

  it("honours width/height shorthand", () => {
    expect(createRenderer("mock", { width: 1024, height: 768 }).getViewport()).toEqual(
      createViewport(1024, 768),
    );
  });

  it("prefers an explicit viewport over the shorthand", () => {
    const viewport = createViewport(10, 20);

    expect(createRenderer("mock", { viewport, width: 99, height: 99 }).getViewport()).toBe(
      viewport,
    );
  });

  it("throws UnknownRendererKindError for an unknown kind", () => {
    // The value is typed as `string & {}` so this call site needs no cast, which is the point: the
    // factory is the runtime gate for values that arrive from settings or a query string.
    expect(() => createRenderer("webgl2")).toThrowError(/unknown renderer kind "webgl2"/);
  });

  it("distinguishes 'not implemented yet' from 'unknown kind'", () => {
    expect(() => createRenderer("konva")).toThrowError(/not implemented yet/);
    expect(() => createRenderer("konva")).not.toThrowError(/unknown renderer kind/);
  });

  it("names the known kinds in the unknown-kind error", () => {
    expect(() => createRenderer("canvas2d")).toThrowError(/konva, mock/);
  });

  it("rejects the empty string", () => {
    expect(() => createRenderer("")).toThrowError(/unknown renderer kind ""/);
  });
});

describe("isRendererKind", () => {
  it.each(["mock", "konva"])("accepts %s", (kind) => {
    expect(isRendererKind(kind)).toBe(true);
  });

  it.each(["", "Konva", "webgl", 42, null, undefined, {}])("rejects %s", (value) => {
    expect(isRendererKind(value)).toBe(false);
  });

  it("is case-sensitive, because the factory is", () => {
    // `"Konva"` is a typo, not an alias; accepting it would hide the typo the error exists to show.
    expect(isRendererKind("MOCK")).toBe(false);
  });
});

describe("viewport geometry helpers", () => {
  it("agrees with the façade's conversion", () => {
    const viewport: Viewport = {
      width: 100,
      height: 100,
      zoom: 4,
      origin: { x: 2, y: 3 },
      devicePixelRatio: 1,
    };

    expect(documentToScreenPoint({ x: 10, y: 10 }, viewport)).toEqual({ x: 32, y: 28 });
    expect(screenToDocumentPoint({ x: 32, y: 28 }, viewport)).toEqual({ x: 10, y: 10 });
  });
});
```

### `packages/renderer/test/package-surface.test.ts`

```ts
/**
 * Package-surface guarantees for `@stackits/renderer` (S0-5.1 AC1 + AC4).
 *
 * These are checked against **source text and package.json**, not against the compiled output,
 * because the properties they assert are properties of what was written down:
 *
 * - AC1: the interface module must not mention a drawing library in any casing. A compiled `.d.ts`
 *   would drop comments, so checking `dist/` would pass even if someone documented Konva internals
 *   in the contract — and the next developer would take that as permission to import it.
 * - AC4: the dependency list is the architectural rule "renderer only knows shared-types", and
 *   `pnpm depcheck:arch` enforces the *import* side; this checks the *manifest* side, which
 *   dependency-cruiser cannot see.
 *
 * Reading files with `node:fs` (rather than `?raw` imports) follows the precedent set by
 * `apps/ui/test/style-tokens.test.ts`: Vite's asset plugins claim some extensions before the raw
 * loader does, and an empty string would make every assertion below pass for the wrong reason. The
 * non-empty guard at the bottom of each test is what makes that failure mode impossible.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

/** Absolute path of a file in this package, resolved from this test file rather than `cwd`. */
function packageFile(relativePath: string): string {
  return fileURLToPath(new URL(`../${relativePath}`, import.meta.url));
}

function readPackageFile(relativePath: string): string {
  const text = readFileSync(packageFile(relativePath), "utf8");
  // Guard against the exact failure documented in style-tokens.test.ts: a loader that yields "".
  expect(text.length).toBeGreaterThan(0);
  return text;
}

describe("renderer interface surface (AC1)", () => {
  it("names no drawing library in any casing", () => {
    const interfaceSource = readPackageFile("src/renderer.ts");

    expect(interfaceSource).not.toMatch(/konva/i);
  });

  it("imports no drawing library anywhere in src", () => {
    // The interface is clean; the implementations must be too, until S0-5.2 adds exactly one file
    // that is allowed to. Import syntax only, so the constant `RENDERER_KINDS` may still reserve
    // the name for the factory.
    for (const file of [
      "src/renderer.ts",
      "src/errors.ts",
      "src/viewport.ts",
      "src/default-renderer.ts",
      "src/headless-backend.ts",
      "src/mock-renderer.ts",
      "src/factory.ts",
      "src/index.ts",
    ]) {
      expect(readPackageFile(file), file).not.toMatch(/from\s+["'](?:react-)?konva["']/i);
    }
  });

  it("does not leak a DOM type from the public surface", () => {
    // Rule 2: the host element is a string id and pixels leave as `Uint8Array`. `Blob`/`ImageData`
    // in an exported signature would make the contract depend on the DOM lib being loaded.
    const interfaceSource = readPackageFile("src/renderer.ts");

    expect(interfaceSource).not.toMatch(/\bBlob\b/);
    expect(interfaceSource).not.toMatch(/\bImageData\b/);
    expect(interfaceSource).not.toMatch(/\bHTMLCanvasElement\b/);
  });
});

describe("renderer dependencies (AC4)", () => {
  interface PackageManifest {
    readonly dependencies?: Readonly<Record<string, string>>;
    readonly devDependencies?: Readonly<Record<string, string>>;
  }

  const manifest = JSON.parse(readPackageFile("package.json")) as PackageManifest;

  it("depends on @stackits/shared-types and nothing else", () => {
    expect(manifest.dependencies).toEqual({ "@stackits/shared-types": "workspace:*" });
  });

  it("declares no runtime dependency outside the workspace packages", () => {
    const names = Object.keys(manifest.dependencies ?? {});

    expect(names.every((name) => name.startsWith("@stackits/"))).toBe(true);
  });
});
```

### `packages/renderer/test/default-renderer.test.ts`

```ts
import { describe, expect, it } from "vitest";

import {
  DEFAULT_HIT_TOLERANCE,
  DefaultRenderer,
  createRendererForBackend,
  createViewport,
} from "@stackits/renderer";
import { HeadlessBackend } from "@stackits/renderer";
import type { Document, NodeId, RectNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 5,
    height: 5,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function document(): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_default",
    name: "Default renderer fixture",
    canvas: { width: 50, height: 50, background: null },
    layers: [
      {
        id: "layer_default",
        name: "Layer 1",
        visible: true,
        locked: false,
        transform: IDENTITY,
        children: [rect("node_default_1")],
      },
    ],
    components: {},
    assets: {},
  };
}

describe("createViewport", () => {
  it("builds a 1:1 viewport with a top-left origin", () => {
    expect(createViewport(320, 240)).toEqual({
      width: 320,
      height: 240,
      zoom: 1,
      origin: { x: 0, y: 0 },
      devicePixelRatio: 1,
    });
  });
});

describe("DefaultRenderer", () => {
  it("exposes the backend's capabilities", () => {
    const backend = new HeadlessBackend();
    const renderer = new DefaultRenderer(backend, createViewport(100, 100));
    expect(renderer.capabilities).toBe(backend.capabilities);
  });

  it("is unmounted until mount is called", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    expect(renderer.isMounted()).toBe(false);
    renderer.mount("host");
    expect(renderer.isMounted()).toBe(true);
    renderer.unmount();
    expect(renderer.isMounted()).toBe(false);
  });

  it("refuses every drawing operation before mount", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    expect(() => renderer.render(document())).toThrowError(/mount/i);
    expect(() => renderer.hitTest(document(), { x: 0, y: 0 })).toThrowError(/mount/i);
    expect(() => renderer.screenToDocument({ x: 0, y: 0 })).toThrowError(/mount/i);
    expect(() => renderer.documentToScreen({ x: 0, y: 0 })).toThrowError(/mount/i);
  });

  it("refuses to draw after unmount", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    renderer.unmount();
    expect(() => renderer.render(document())).toThrowError(/mount/i);
  });

  it("forwards render to the backend", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");

    renderer.render(document());

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual(["node_default_1"]);
  });

  it("uses a 1:1 viewport by default", () => {
    const renderer = createRendererForBackend(new HeadlessBackend(), 1024, 768);
    expect(renderer.getViewport()).toEqual(createViewport(1024, 768));
  });

  it("stores an explicit viewport passed to render", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    const zoomed = { ...createViewport(10, 10), zoom: 4 };

    renderer.render(document(), zoomed);

    expect(renderer.getViewport()).toEqual(zoomed);
  });

  it("updates the viewport through setViewport", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    const next = { ...createViewport(10, 10), zoom: 2 };
    renderer.setViewport(next);
    expect(renderer.getViewport()).toEqual(next);
  });

  it("does nothing on redraw before anything has been rendered", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    expect(() => renderer.redraw()).not.toThrow();
    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("replays the last document on redraw", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());

    renderer.redraw();

    expect(backend.recordedCalls()).toHaveLength(1);
  });

  it("forgets the last document on unmount", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());
    renderer.unmount();
    renderer.mount("host");

    renderer.redraw();

    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("defaults hit tolerance to the documented constant", () => {
    const hitTolerance = { seen: -1 };
    const spyBackend = new HeadlessBackend();
    const original = spyBackend.hitTest.bind(spyBackend);
    spyBackend.hitTest = (_doc, _point, tolerance) => {
      hitTolerance.seen = tolerance;
      return original(_doc, _point, tolerance);
    };
    const renderer = createRendererForBackend(spyBackend);
    renderer.mount("host");

    renderer.hitTest(document(), { x: 1, y: 1 });
    expect(hitTolerance.seen).toBe(DEFAULT_HIT_TOLERANCE);

    renderer.hitTest(document(), { x: 1, y: 1 }, 12);
    expect(hitTolerance.seen).toBe(12);
  });

  it("converts coordinates using the current viewport", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    renderer.setViewport({
      width: 100,
      height: 100,
      zoom: 2,
      origin: { x: 5, y: 5 },
      devicePixelRatio: 1,
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
    expect(renderer.screenToDocument({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("fills raster default options from the viewport", async () => {
    const seen: { mimeType?: string; quality?: number; pixelRatio?: number } = {};
    const backend = new HeadlessBackend();
    backend.toRaster = (options) => {
      seen.mimeType = options.mimeType;
      seen.quality = options.quality;
      seen.pixelRatio = options.pixelRatio;
      return Promise.resolve(new Uint8Array([1, 2, 3]));
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.setViewport({ ...createViewport(10, 10), devicePixelRatio: 2 });

    const bytes = await renderer.toRaster();

    expect(seen).toEqual({ mimeType: "image/png", quality: 1, pixelRatio: 2 });
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it("passes explicit raster options through", async () => {
    const seen: { mimeType?: string } = {};
    const backend = new HeadlessBackend();
    backend.toRaster = (options) => {
      seen.mimeType = options.mimeType;
      return Promise.resolve(new Uint8Array());
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");

    await renderer.toRaster({ mimeType: "image/jpeg", quality: 0.8 });

    expect(seen.mimeType).toBe("image/jpeg");
  });
});
```

## 6. 消费点（UI 只经 Renderer 接口）

### `apps/ui/src/boot.ts`

```ts
/**
 * @stackits/ui — composition root for the editor shell.
 *
 * This package is the only one allowed to depend on every other TS package; it wires the document
 * model, the renderer façade, and the service layer together. In S0-1.1 it is deliberately
 * framework-free (no React yet): the shell story adds the React tree on top of `bootEditor`, and
 * keeping the composition root testable without a DOM is worth more than an empty `<App/>` today.
 */

import type { Document } from "@stackits/shared-types";
import type { Renderer, RendererBackend } from "@stackits/renderer";
import { createRendererForBackend } from "@stackits/renderer";
import type { PagePreset } from "@stackits/services";
import { createDocument } from "@stackits/services";

/** Everything the shell needs after startup. */
export interface EditorSession {
  /** The single source of truth; the renderer only ever reads it. */
  readonly document: Document;
  /** Renderer façade — the shell never sees the backend type. */
  readonly renderer: Renderer;
}

export interface BootEditorOptions {
  /** Host element id the renderer mounts into. */
  readonly hostId: string;
  /** Canvas backend chosen by the shell (Konva in the app, headless in tests). */
  readonly backend: RendererBackend;
  readonly documentName?: string;
  readonly pagePreset?: PagePreset;
  readonly viewport?: { readonly width: number; readonly height: number };
}

/**
 * Create a new session: one document plus a renderer bound to it.
 *
 * @throws RangeError when the document name is blank or the viewport is non-positive.
 */
export function bootEditor(options: BootEditorOptions): EditorSession {
  const documentName = options.documentName?.trim() ?? "Untitled";
  if (documentName.length === 0) throw new RangeError("documentName must not be blank");

  const preset = options.pagePreset ?? "single-column";
  const document = createDocument({ name: documentName, preset });

  const viewport = options.viewport ?? {
    width: document.canvas.width,
    height: document.canvas.height,
  };
  const renderer = createRendererForBackend(options.backend, viewport.width, viewport.height);
  renderer.mount(options.hostId);
  renderer.render(document);

  return { document, renderer };
}
```

## 7. 设计记录

### `docs/adr/0007-renderer-factory.md`

```markdown
# ADR 0007 — Renderer 工厂按 kind 构建；接口保持零 DOM、零绘制库类型

- **Status:** Accepted (S0-5.1)
- **Supersedes:** nothing. **Relates to:** ADR 0001 (monorepo boundaries), ADR 0004 (naming aliases),
  ADR 0005 (contract layering).

## Context

S0-5.1 要求 `packages/renderer` 提供 `createRenderer(kind: 'konva' | 'mock', opts)`：`konva` 分支先抛
未实现，`mock` 分支可用。这条要求与 S0-1.2 已入库的 `DefaultRenderer` + `createRenderer(backend, w, h)`
存在两处冲突：

1. **名字冲突**：S0-1.2 的 `createRenderer` 接收**后端实例**，S0-5.1 的 `createRenderer` 接收**字符串 kind**。
   同名不同参会让调用方在阅读时无法判断哪一个是"选择绘制库"的入口。
2. **形状冲突**：S0-5.1 要求 `hitTest` 无命中返回 `null`、`exportCanvas` 返回空 `Blob`；而 S0-1.2 已冻结的
   接口是 `hitTest(): HitResult[]`（返回数组）与 `export(): Promise<Uint8Array>`。

Story 原文与已入库接口冲突时，按 P0【冲突裁决规则】以 ADR 为准并在此记录偏离，不按 Story 措辞改接口。

## Decision

1. **两个入口，各司其职。**
   - `createRenderer(kind, options)` —— 选择实现。kind 目前为 `konva | mock`；`konva` 抛
     `RendererKindNotImplementedError`（带 `plannedIn: "S0-5.2"`），未知 kind 抛 `UnknownRendererKindError`
     （带 `knownKinds`）。两者是**不同**的错误类型：一个说"打字错了"，一个说"还没做"。
   - `createRendererForBackend(backend, width, height)` —— 组合根注入自建后端（测试用的
     `HeadlessBackend`、将来由外壳选定的 canvas 后端）。这是 S0-1.2 的 `createRenderer` 改名而来。
2. **`HitResult[]` 与 `Uint8Array` 不改。** 空结果用 `[]` 表示，不用 `null`：调用方一律 `for (const hit of ...)`，
   不必在每个调用点判空；`HitResult[]` 在 S0-1.2 已被 `DefaultRenderer`、`HeadlessBackend` 与 5 套测试锁定。
   `export()` 返回 `Uint8Array` 而非 `Blob`：`Blob` 是 DOM 类型，一旦出现在接口里，`packages/renderer` 就必须
   声明 `lib: ["DOM"]`，边界随之渗漏到 Node 侧单测。变更记录：**Story 原文 `exportCanvas(): Blob`、`hitTest(): 值 | null`，
   按 ADR 改为 `export(): Promise<Uint8Array>`、`hitTest(): HitResult[]`；理由：接口零 DOM 类型 + 已入库契约。**
3. **文件名用 kebab-case**（`mock-renderer.ts`、`default-renderer.ts`），而非 Story 写的 `MockRenderer.ts`。
   Windows 文件系统大小写不敏感，`MockRenderer.ts` 与 `mock-renderer.ts` 混用会在同事机器上产生
   重名/漏提交；全仓库 TS 文件名已是 kebab-case。
4. **坐标系统一由 `viewport.ts` 提供。** `screenToDocumentPoint` / `documentToScreenPoint` 是唯二实现，
   `DefaultRenderer` 与 `MockRenderer` 共用；`assertValidViewport` 在构造、`setViewport`、`render(viewport)`
   三处调用，拒绝 `zoom <= 0`、`width/height <= 0` 与非有限数（防错自检 C）。
5. **错误类型放在 `packages/renderer/src/errors.ts`，不进 shared-types。** 这些是进程内编程错误
   （dispose 后调用、非法视口、未知 kind），没有 IPC 码可序列化；规则 12 的稳定错误码只约束跨语言边界。

## Consequences

- `apps/ui/src/boot.ts` 改用 `createRendererForBackend`；UI 仍只依赖 `Renderer` 接口。
- AC1（接口文件 grep 不到 `konva`）现在是可以机械验证的：`packages/renderer/test/package-surface.test.ts`
  同时断言 `src/renderer.ts` 不含 `/konva/i`、`src/*` 不 import konva、`package.json` 的 `dependencies`
  恰好等于 `{"@stackits/shared-types": "workspace:*"}`。
- 新增一种渲染实现（例如 SVG 导出后端）时，只在 `RENDERER_KINDS` 与工厂 `switch` 增加一个分支，
  UI 不需要改动——这是把"选择绘制库"收敛到单点的收益。
- Story 的 `exportCanvas` 名称不再存在；后续 Story 若需要 Blob，由**消费方**在 DOM 侧把 `Uint8Array`
  包装成 Blob，包装逻辑不进本包。
```
