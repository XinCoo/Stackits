/**
 * Pure viewport arithmetic for the editor shell (S0-UI-1).
 *
 * The shell keeps a small `{x, y, scale}` shape (screen-space offset of the document origin, in CSS
 * pixels); the renderer keeps `Viewport {origin, zoom, ...}` (document-space origin). Both are views
 * of one camera, and this file is the ONLY place that translates between them. No DOM, no React, no
 * renderer calls live here, so every edge case can be tested in plain Node.
 */

import type { Viewport } from "@stackits/shared-types";

import { ZOOM_LIMITS } from "./layout/metrics.js";

/** Shell-space camera: document origin at screen `(x, y)`, scale as a multiplier. */
export interface ShellViewport {
  readonly x: number;
  readonly y: number;
  readonly scale: number;
}

/** A width/height pair in CSS pixels. */
export interface ViewportSize {
  readonly width: number;
  readonly height: number;
}

/** Zoom bounds, reused from the shell metrics so the status bar and the math agree. */
export interface ZoomLimits {
  readonly min: number;
  readonly max: number;
}

/**
 * Clamp a zoom factor into `[min, max]`.
 *
 * A non-finite input would poison every later transform; it falls back to 1:1 rather than throwing,
 * because a wheel event with a NaN delta is noise, not a reason to kill the editor.
 *
 * @param scale - Requested scale.
 * @param limits - Bounds (defaults to the shell limits).
 * @returns A finite scale inside the bounds.
 */
export function clampScale(scale: number, limits: ZoomLimits = ZOOM_LIMITS): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(limits.max, Math.max(limits.min, scale));
}

/**
 * Zoom around a fixed screen point: the document pixel under the cursor stays put.
 *
 * `newX = sx - (sx - oldX) * (newScale / oldScale)` is the whole rule; keeping it here (instead of in
 * `onWheel`) makes "zoom at cursor" a testable claim rather than a visual impression (防错自检 D/E).
 *
 * @param viewport - Current shell viewport.
 * @param screenX - Cursor X relative to the canvas host, in CSS pixels.
 * @param screenY - Cursor Y relative to the canvas host, in CSS pixels.
 * @param factor - Multiplier (>1 zooms in).
 * @param limits - Zoom bounds.
 * @returns The new shell viewport.
 */
export function zoomAtPoint(
  viewport: ShellViewport,
  screenX: number,
  screenY: number,
  factor: number,
  limits: ZoomLimits = ZOOM_LIMITS,
): ShellViewport {
  const nextScale = clampScale(viewport.scale * factor, limits);
  const ratio = nextScale / viewport.scale;
  return {
    x: screenX - (screenX - viewport.x) * ratio,
    y: screenY - (screenY - viewport.y) * ratio,
    scale: nextScale,
  };
}

/**
 * Translate a wheel delta into a zoom step. Positive `deltaY` (scroll down) zooms out.
 *
 * @param viewport - Current shell viewport.
 * @param screenX - Cursor X relative to the canvas host.
 * @param screenY - Cursor Y relative to the canvas host.
 * @param deltaY - Wheel delta; any non-finite value is treated as no scroll.
 * @param step - Multiplier per wheel notch.
 * @param limits - Zoom bounds.
 * @returns The new shell viewport.
 */
export function zoomAt(
  viewport: ShellViewport,
  screenX: number,
  screenY: number,
  deltaY: number,
  step: number,
  limits: ZoomLimits = ZOOM_LIMITS,
): ShellViewport {
  if (!Number.isFinite(deltaY) || deltaY === 0) return viewport;
  const factor = deltaY > 0 ? 1 / step : step;
  return zoomAtPoint(viewport, screenX, screenY, factor, limits);
}

/**
 * Pan by a screen-space delta.
 *
 * @param viewport - Current shell viewport.
 * @param dx - Horizontal pointer movement, in CSS pixels.
 * @param dy - Vertical pointer movement, in CSS pixels.
 * @returns The new shell viewport.
 */
export function panBy(viewport: ShellViewport, dx: number, dy: number): ShellViewport {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return viewport;
  return { x: viewport.x + dx, y: viewport.y + dy, scale: viewport.scale };
}

/**
 * Keep at least `margin` pixels of the document visible on each edge.
 *
 * This is the "rebound" rule for panning: without it a fast drag can lose a 200k-node document off
 * screen with no way back except a reload.
 *
 * @param viewport - Candidate shell viewport.
 * @param canvas - Measured canvas size.
 * @param document - Document canvas size in document units.
 * @param margin - Minimum visible strip, in CSS pixels.
 * @returns A clamped shell viewport.
 */
export function clampPan(
  viewport: ShellViewport,
  canvas: ViewportSize,
  document: ViewportSize,
  margin = 24,
): ShellViewport {
  const scale = clampScale(viewport.scale);
  const docWidth = document.width * scale;
  const docHeight = document.height * scale;
  const minX = margin - docWidth;
  const maxX = canvas.width - margin;
  const minY = margin - docHeight;
  const maxY = canvas.height - margin;
  return {
    x: Math.min(maxX, Math.max(minX, viewport.x)),
    y: Math.min(maxY, Math.max(minY, viewport.y)),
    scale,
  };
}

/**
 * Shell camera → renderer `Viewport`.
 *
 * Renderer uses `screenToDocument = p / zoom + origin`, so a shell offset `(x, y)` becomes
 * `origin = (-x / scale, -y / scale)`. Sizes must be positive; a not-yet-measured canvas falls back
 * to 1×1 so `assertValidViewport` can never see a zero-sized host.
 *
 * @param viewport - Shell camera.
 * @param size - Measured canvas size.
 * @returns The renderer viewport.
 */
export function toRendererViewport(viewport: ShellViewport, size: ViewportSize): Viewport {
  const scale = clampScale(viewport.scale);
  const width = Number.isFinite(size.width) && size.width > 0 ? size.width : 1;
  const height = Number.isFinite(size.height) && size.height > 0 ? size.height : 1;
  return {
    width,
    height,
    zoom: scale,
    origin: { x: -viewport.x / scale, y: -viewport.y / scale },
    devicePixelRatio: 1,
  };
}

/**
 * Renderer `Viewport` → shell camera. Inverse of {@link toRendererViewport}.
 *
 * @param viewport - Renderer viewport.
 * @returns The shell camera.
 */
export function fromRendererViewport(viewport: Viewport): ShellViewport {
  return {
    x: -viewport.origin.x * viewport.zoom,
    y: -viewport.origin.y * viewport.zoom,
    scale: viewport.zoom,
  };
}
