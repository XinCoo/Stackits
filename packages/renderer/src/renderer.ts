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
