/**
 * Draggable pane divider (S0-3.1).
 *
 * The arithmetic lives in `@stackits/ui`'s `applyDrag` — clamped, sign-aware, unit-tested in Node.
 * This component is only the DOM half: it records where a drag started, turns every pointer move into
 * `applyDrag(pane, startWidth, deltaX)`, and reports the result.
 *
 * ## Why document listeners instead of pointer capture
 *
 * `setPointerCapture` is the modern answer, but it is the one part of the drag path that does not
 * exist in every environment this component has to survive — and a splitter that throws on
 * `setPointerCapture` is a splitter that cannot be dragged at all. Listening on `document` for
 * `pointermove`/`pointerup` has the same effect (the drag keeps tracking when the cursor leaves the
 * handle, which is the actual requirement) and works everywhere, including the test DOM.
 *
 * ## Listeners only while dragging
 *
 * They are attached in the `pointerdown` handler and removed in `pointerup`, rather than mounted for
 * the component's whole life: a permanently attached `pointermove` handler fires on every mouse move
 * over the window, and there are two of these components.
 *
 * ## Keyboard
 *
 * A separator that only responds to dragging is unusable without a mouse, so `ArrowLeft`/`ArrowRight`
 * step the width by {@link KEY_STEP} and `Home`/`End` jump to the pane's limits. The keys go through
 * the same `applyDrag` path, so the clamps cannot disagree between the two input methods.
 */

import { useCallback, useEffect, useRef } from "react";
import type {
  KeyboardEvent as ReactKeyboardEvent,
  PointerEvent as ReactPointerEvent,
  ReactElement,
} from "react";

import { LAYOUT_LIMITS, applyDrag } from "@stackits/ui";
import type { PaneId } from "@stackits/ui";

/** Width change for one arrow key press, in CSS pixels. */
export const KEY_STEP = 16;

/** Props for {@link Splitter}. */
export interface SplitterProps {
  /** Which pane this handle resizes. Also decides the drag's sign. */
  readonly pane: PaneId;
  /** The pane's current width, in CSS pixels. */
  readonly width: number;
  /** Called on every clamped change, including each drag frame. */
  readonly onResize: (width: number) => void;
  /**
   * Called once when the gesture ends, with the final width.
   *
   * Separate from {@link SplitterProps.onResize} because the store persists on every change already;
   * this exists for callers that want to snapshot the *settled* value (e.g. a "layout changed"
   * telemetry event) without firing per frame.
   */
  readonly onResizeEnd?: (width: number) => void;
}

/** Drag state that outlives a render but must not trigger one. */
interface DragState {
  /** Pointer x when the drag started. */
  readonly startX: number;
  /** Pane width when the drag started. */
  readonly startWidth: number;
  /** Value last reported, so `pointerup` can settle on it. */
  lastWidth: number;
}

/**
 * One vertical pane divider.
 *
 * @param props - Pane, current width, and the two callbacks.
 * @returns A `role="separator"` handle, focusable and arrow-key resizable.
 */
export function Splitter(props: SplitterProps): ReactElement {
  const { pane, width, onResize, onResizeEnd } = props;

  // A ref, not state: a drag that re-rendered on every pointermove would re-create the handler
  // closures mid-gesture and, worse, re-run the effect that owns the listeners.
  const drag = useRef<DragState | null>(null);
  // Latest callbacks, so the listeners attached at `pointerdown` always call the current props.
  const handlers = useRef({ onResize, onResizeEnd });
  handlers.current = { onResize, onResizeEnd };

  const detach = useRef<(() => void) | null>(null);

  const stop = useCallback((): void => {
    detach.current?.();
    detach.current = null;
    const state = drag.current;
    drag.current = null;
    if (state !== null) handlers.current.onResizeEnd?.(state.lastWidth);
  }, []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      // Primary button only: a right-click on the handle is a context menu, not a resize.
      if (event.button !== 0) return;
      event.preventDefault();

      drag.current = { startX: event.clientX, startWidth: width, lastWidth: width };

      const onMove = (moveEvent: PointerEvent): void => {
        const state = drag.current;
        if (state === null) return;
        const next = applyDrag(pane, state.startWidth, moveEvent.clientX - state.startX);
        if (next === state.lastWidth) return;
        state.lastWidth = next;
        handlers.current.onResize(next);
      };

      const onUp = (): void => {
        stop();
      };

      document.addEventListener("pointermove", onMove);
      document.addEventListener("pointerup", onUp);
      // A pointer cancelled by the browser (a system gesture, the window losing focus) must not leave
      // the listeners attached and the splitter stuck in "dragging" forever.
      document.addEventListener("pointercancel", onUp);

      detach.current = (): void => {
        document.removeEventListener("pointermove", onMove);
        document.removeEventListener("pointerup", onUp);
        document.removeEventListener("pointercancel", onUp);
      };
    },
    [pane, width, stop],
  );

  // Unmount during a drag would otherwise leak three document listeners.
  useEffect(
    () => (): void => {
      detach.current?.();
      detach.current = null;
    },
    [],
  );

  const onKeyDown = useCallback(
    (event: ReactKeyboardEvent<HTMLDivElement>): void => {
      const limits = LAYOUT_LIMITS[pane];
      // For the right pane a positive `deltaX` shrinks the width, so the arrow keys are mirrored to
      // match what the user sees: `ArrowRight` always makes *that pane* smaller on the right side.
      const towardLarger = pane === "left" ? KEY_STEP : -KEY_STEP;
      let delta: number | null = null;

      switch (event.key) {
        case "ArrowLeft":
          delta = -towardLarger;
          break;
        case "ArrowRight":
          delta = towardLarger;
          break;
        case "Home":
          delta = limits.min - width;
          break;
        case "End":
          delta = limits.max - width;
          break;
        default:
          return;
      }

      event.preventDefault();
      const next = applyDrag(pane, width, delta);
      if (next === width) return;
      handlers.current.onResize(next);
      handlers.current.onResizeEnd?.(next);
    },
    [pane, width],
  );

  const limits = LAYOUT_LIMITS[pane];

  return (
    <div
      className={`splitter splitter--${pane}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={`Resize ${pane} pane`}
      aria-valuenow={width}
      aria-valuemin={limits.min}
      aria-valuemax={limits.max}
      tabIndex={0}
      onPointerDown={onPointerDown}
      onKeyDown={onKeyDown}
    />
  );
}
