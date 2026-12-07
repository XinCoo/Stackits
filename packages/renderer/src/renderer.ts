/**
 * Renderer package surface (architecture rule 2).
 *
 * The *contract* now lives in `@stackits/shared-types` (`src/renderer.ts`) so that the document
 * model and the interface that consumes it cannot drift apart, and so that the dependency rule
 * "renderer only knows shared-types" has exactly one direction to enforce.
 *
 * This module re-exports that contract for the package's own callers (`@stackits/renderer` has been
 * the import path in the UI and in tests since S0-1.1) and adds nothing to it. Implementations —
 * {@link DefaultRenderer}, {@link HeadlessBackend} — build on it.
 *
 * HARD RULE: no exported type may come from a drawing library or from the DOM. The host element is
 * a string id and pixels leave as `Uint8Array`; that is what keeps a future WebGL/WebGPU swap
 * confined to one backend.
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
