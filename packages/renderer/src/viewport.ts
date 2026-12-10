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
