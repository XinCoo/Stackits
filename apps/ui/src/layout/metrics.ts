/**
 * Pane geometry for the three-pane shell (S0-3.1).
 *
 * Pure arithmetic only: no DOM, no React, no storage. The splitter component owns pointer capture and
 * the shell owns the measured container width; both hand their numbers to the functions below, which
 * is what makes "min/max actually hold" a unit-testable claim instead of a visual impression.
 *
 * ## Why the canvas keeps a minimum width
 *
 * A splitter that lets the side panes eat the whole window produces a zero-width canvas host, and a
 * canvas host with zero width mounts a renderer that draws nothing and reports nothing. Clamping the
 * panes against a reserved canvas width turns that into "the panes give way", which is recoverable.
 */

/** Which side pane a width belongs to. */
export type PaneId = "left" | "right";

/** Drag constraints for one pane, in CSS pixels. */
export interface PaneLimits {
  readonly min: number;
  readonly max: number;
}

/** Both pane widths, in CSS pixels. */
export interface LayoutWidths {
  readonly left: number;
  readonly right: number;
}

/** Per-pane limits. The right pane is wider because property panels hold longer labels. */
export const LAYOUT_LIMITS: Readonly<Record<PaneId, PaneLimits>> = {
  left: { min: 160, max: 520 },
  right: { min: 200, max: 560 },
};

/** Width the canvas must keep before the side panes are allowed to shrink further. */
export const CANVAS_MIN_WIDTH = 320;

/** Initial widths, used on first launch and after a layout reset. */
export const DEFAULT_LAYOUT: LayoutWidths = { left: 240, right: 300 };

/** Zoom bounds for the placeholder viewport, shared by the store and the status bar. */
export const ZOOM_LIMITS = { min: 0.05, max: 32 } as const;

/** `true` for the two pane ids, `else` false; used to validate persisted data. */
export function isPaneId(value: unknown): value is PaneId {
  return value === "left" || value === "right";
}

/**
 * Clamp one pane width to its own min/max.
 *
 * A non-finite input (NaN from a bad drag, Infinity from a persisted `1e999`) falls back to the
 * minimum rather than poisoning the layout: `Math.min/max` with NaN silently yields NaN, and a NaN
 * width renders as `0` only by accident of CSS, which is worse than a predictable minimum.
 *
 * @param pane - Which pane the width belongs to.
 * @param width - Requested width in CSS pixels.
 * @returns The width inside `[min, max]` for that pane.
 */
export function clampPaneWidth(pane: PaneId, width: number): number {
  const limits = LAYOUT_LIMITS[pane];
  if (!Number.isFinite(width)) return limits.min;
  return Math.min(limits.max, Math.max(limits.min, Math.round(width)));
}

/**
 * Convert a horizontal drag into a new width for one pane.
 *
 * The left splitter sits on the pane's right edge, so dragging right grows the pane; the right
 * splitter sits on the pane's *left* edge, so the same drag shrinks it. Encoding the sign here keeps
 * the two separators callable through one component without a `pane === "right" ? -1 : 1` scattered
 * through the JSX.
 *
 * @param pane - Which pane is being resized.
 * @param startWidth - Width when the drag began.
 * @param deltaX - Horizontal pointer movement since the drag began, in CSS pixels.
 * @returns The clamped width to apply.
 */
export function applyDrag(pane: PaneId, startWidth: number, deltaX: number): number {
  const signed = pane === "left" ? startWidth + deltaX : startWidth - deltaX;
  return clampPaneWidth(pane, signed);
}

/**
 * Shrink both panes proportionally when the window cannot fit them plus a usable canvas.
 *
 * Proportional rather than "shrink the bigger one": a user who deliberately widened the properties
 * pane keeps that preference in relative terms, and the panes reach their minimums at the same time
 * instead of one collapsing first.
 *
 * @param available - Total width available to the pane row, in CSS pixels.
 * @param layout - The widths the user asked for.
 * @returns Widths that leave {@link CANVAS_MIN_WIDTH} for the canvas, or the layout unchanged when
 *   there is no measurement yet (`available <= 0`).
 */
export function fitPanes(available: number, layout: LayoutWidths): LayoutWidths {
  if (!Number.isFinite(available) || available <= 0) return layout;

  const budget = available - CANVAS_MIN_WIDTH;
  const total = layout.left + layout.right;
  if (total <= budget) return layout;

  const floor = LAYOUT_LIMITS.left.min + LAYOUT_LIMITS.right.min;
  if (budget <= floor) return { left: LAYOUT_LIMITS.left.min, right: LAYOUT_LIMITS.right.min };

  const leftSlack = layout.left - LAYOUT_LIMITS.left.min;
  const rightSlack = layout.right - LAYOUT_LIMITS.right.min;
  const slack = leftSlack + rightSlack;
  if (slack <= 0) return { left: LAYOUT_LIMITS.left.min, right: LAYOUT_LIMITS.right.min };

  const shrink = Math.min(total - budget, slack);
  const leftCut = Math.round((shrink * leftSlack) / slack);
  return {
    left: clampPaneWidth("left", layout.left - leftCut),
    right: clampPaneWidth("right", layout.right - (shrink - leftCut)),
  };
}

/**
 * Coerce a persisted value into a usable layout.
 *
 * Written against `unknown` on purpose: the value comes out of `localStorage`, which any older build
 * of the app, a different locale of the number formatter, or a user with devtools can have written.
 * Every field is validated independently so a single bad number does not discard the good one.
 *
 * @param raw - Whatever was stored.
 * @returns A usable layout; {@link DEFAULT_LAYOUT} when nothing usable was found.
 */
export function normalizeLayout(raw: unknown): LayoutWidths {
  if (typeof raw !== "object" || raw === null) return DEFAULT_LAYOUT;

  const record = raw as Readonly<Record<string, unknown>>;
  return {
    left: widthOr(record["left"], "left"),
    right: widthOr(record["right"], "right"),
  };
}

/**
 * Pick a stored width or fall back to the default one.
 *
 * @param value - Stored value for one pane.
 * @param pane - The pane it belongs to, for the fallback and the limits.
 * @returns A clamped width.
 */
function widthOr(value: unknown, pane: PaneId): number {
  if (typeof value !== "number" || !Number.isFinite(value)) return DEFAULT_LAYOUT[pane];
  return clampPaneWidth(pane, value);
}

/**
 * Clamp a zoom factor into {@link ZOOM_LIMITS}.
 *
 * @param scale - Requested zoom; `1` is 100%.
 * @returns A finite zoom inside the allowed range.
 */
export function clampZoom(scale: number): number {
  if (!Number.isFinite(scale)) return 1;
  return Math.min(ZOOM_LIMITS.max, Math.max(ZOOM_LIMITS.min, scale));
}
