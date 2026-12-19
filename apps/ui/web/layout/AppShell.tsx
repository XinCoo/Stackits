/**
 * The three-pane editor shell (S0-3.1).
 *
 * One component tree, three regions, and the layout numbers come from the store rather than from
 * CSS: the splitter reports a width, the store clamps and fits it, and the panes render whatever the
 * store says. That is the difference between "the pane looks resized" and "the pane *is* resized" --
 * a CSS-only drag would drift from the persisted value and come back wrong after a refresh.
 *
 * ## Layout
 *
 * ```
 * +------------------------------------------------ top bar (toolbar) --------------------------------+
 * | Stackits · file name · undo/redo · zoom · theme                                                   |
 * +------------+---+---------------------------------------------+---+--------------------------------+
 * | left pane  | : | canvas host (`CANVAS_HOST_ID`)               | : | right pane                     |
 * | layers     | : |                                             | : | properties                     |
 * +------------+---+---------------------------------------------+---+--------------------------------+
 * | status bar: zoom · canvas state · file path · host · storage                                     |
 * +--------------------------------------------------------------------------------------------------+
 * ```
 *
 * ## Why the canvas host is a `ref` callback and not `useRef`
 *
 * AC5 asks for a container that is stable under `StrictMode` double-mounting. A `useRef` object is
 * stable but its `.current` is not observable, so a later renderer mount has no way to know when the
 * node arrives or leaves. A callback ref fires on exactly those two transitions, and the shell reports
 * both to the store, so the "mount the renderer here" path can be a subscription instead of a poll.
 *
 * ## What is placeholder here
 *
 * The left and right panes render their titles and a hint; the toolbar has the buttons this story's
 * ACs need (undo/redo state, zoom, theme) and no drawing tools. S0-3.2 fills the panes with content.
 */

import { useCallback, useEffect, useMemo, useRef } from "react";
import type { PointerEvent as ReactPointerEvent, ReactElement, ReactNode } from "react";
import type { WheelEvent as ReactWheelEvent } from "react";

import { createShortcutRegistry } from "@stackits/core";
import {
  ZOOM_STEP,
  comboFor,
  createIoStatusStore,
  dispatchShortcut,
  isDesktopHost,
  nextThemeLabel,
  panBy,
  registerShellShortcuts,
  zoomAt,
} from "@stackits/ui";
import type { EditorActions } from "@stackits/ui";

import { useEditorRuntime, useEditorStores, useStoreSelector } from "../stores-context.js";
import { documentLabel } from "./document-label.js";
import { Splitter } from "./Splitter.js";

/**
 * Id of the canvas host element.
 *
 * Exported because a later renderer mount takes the id, not the node (the `Renderer` interface is
 * `mount(hostElementId: string)`), and both halves must agree on the spelling.
 */
export const CANVAS_HOST_ID = "stackits-canvas";

/**
 * Stable stand-in for the IO store before the renderer boots (layout-only tests) so hooks are never
 * called conditionally.
 */
const EMPTY_IO_STORE = createIoStatusStore();

/**
 * Report that a shortcut binding fired against a placeholder handler.
 *
 * The file, edit and history commands land in later stories; until then a shortcut's job in this story
 * is to prove the binding fires. Routed through one function so the `console` call is written once,
 * the message format stays greppable, and the one `no-console` suppression is here rather than seven
 * times in the action map.
 *
 * @param action - Which binding fired.
 */
function announceShortcut(action: string): void {
  // eslint-disable-next-line no-console -- deliberate: the visible evidence that a binding fired.
  console.info(`[stackits] shortcut ${action}`);
}

/** Props for {@link AppShell}. */
export interface AppShellProps {
  /** Right-pane content below the properties placeholder (the IPC debug strip, in this story). */
  readonly rightPanelExtra?: ReactNode;
  /** Extra toolbar buttons, appended after the built-in ones. */
  readonly toolbarExtra?: ReactNode;
}

/**
 * Render the shell chrome.
 *
 * @param props - Optional pane and toolbar extensions.
 * @returns The full editor frame, reading every number from the store bundle in context.
 */
export function AppShell(props: AppShellProps): ReactElement {
  const stores = useEditorStores();
  const runtime = useEditorRuntime();
  const app = stores.app;

  const layout = useStoreSelector(app, (state) => state.fittedLayout);
  const themePreference = useStoreSelector(app, (state) => state.themePreference);
  const theme = useStoreSelector(app, (state) => state.theme);
  const scale = useStoreSelector(app, (state) => state.viewport.scale);
  const currentFilePath = useStoreSelector(app, (state) => state.currentFilePath);
  const storageDegraded = useStoreSelector(app, (state) => state.storageDegraded);
  const canvasSize = useStoreSelector(app, (state) => state.canvasSize);
  const ioState = useStoreSelector(runtime?.io ?? EMPTY_IO_STORE, (state) => state);

  const docState = useStoreSelector(stores.doc, (state) => state.doc);
  const dirty = useStoreSelector(stores.doc, (state) => state.dirty);
  const canUndo = useStoreSelector(stores.history, (state) => state.snapshot.canUndo);
  const canRedo = useStoreSelector(stores.history, (state) => state.snapshot.canRedo);

  const rowRef = useRef<HTMLDivElement | null>(null);
  const canvasHostRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<{ readonly x: number; readonly y: number } | null>(null);

  // One measurement: the row's own size. The store owns the fit, the component only reports what it
  // can see. A missing `ResizeObserver` (jsdom, an old webview) leaves the store on its fallback.
  useEffect(() => {
    const node = rowRef.current;
    if (node === null || typeof ResizeObserver === "undefined") return;

    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry === undefined) return;
      // `contentRect` excludes padding and border, which is what the pane arithmetic assumes.
      app
        .getState()
        .setCanvasSize({ width: entry.contentRect.width, height: entry.contentRect.height });
    });

    observer.observe(node);
    return (): void => {
      observer.disconnect();
    };
  }, [app]);

  // Stability evidence for AC5: the callback ref records every attach.
  const mountCount = useRef(0);
  const setCanvasHost = useCallback((node: HTMLDivElement | null): void => {
    canvasHostRef.current = node;
    if (node === null) return;
    mountCount.current += 1;
    // Exposed so a test can assert StrictMode did not leave two *live* hosts behind.
    node.dataset["mountCount"] = String(mountCount.current);
  }, []);

  const onCanvasWheel = useCallback(
    (event: ReactWheelEvent<HTMLDivElement>): void => {
      event.preventDefault();
      const rect = event.currentTarget.getBoundingClientRect();
      const state = app.getState();
      state.setViewport(
        zoomAt(
          state.viewport,
          event.clientX - rect.left,
          event.clientY - rect.top,
          event.deltaY,
          ZOOM_STEP,
        ),
      );
    },
    [app],
  );

  const onCanvasPointerDown = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    if (event.button !== 0) return;
    dragRef.current = { x: event.clientX, y: event.clientY };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  }, []);

  const onCanvasPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLDivElement>): void => {
      const start = dragRef.current;
      if (start === null) return;
      const state = app.getState();
      state.setViewport(panBy(state.viewport, event.clientX - start.x, event.clientY - start.y));
      dragRef.current = { x: event.clientX, y: event.clientY };
    },
    [app],
  );

  const onCanvasPointerUp = useCallback((event: ReactPointerEvent<HTMLDivElement>): void => {
    dragRef.current = null;
    event.currentTarget.releasePointerCapture?.(event.pointerId);
  }, []);

  const actions = useMemo<EditorActions>(
    () => ({
      open: (): void => {
        announceShortcut(`open (${comboFor("open") ?? "?"})`);
        void runtime?.openFile();
      },
      save: (): void => {
        announceShortcut("save");
      },
      undo: (): void => {
        stores.undo();
        announceShortcut("undo");
      },
      redo: (): void => {
        stores.redo();
        announceShortcut("redo");
      },
      zoomIn: (): void => {
        app.getState().zoomBy(ZOOM_STEP);
        announceShortcut("zoom in");
      },
      zoomOut: (): void => {
        app.getState().zoomBy(1 / ZOOM_STEP);
        announceShortcut("zoom out");
      },
      zoomReset: (): void => {
        app.getState().resetViewport();
        announceShortcut("zoom reset");
      },
    }),
    [app, runtime, stores],
  );

  // One registry per shell, populated on mount. `registerShellShortcuts` hands back a disposer that
  // removes exactly its own handles, so an unmount cannot strip a binding some other layer added.
  useEffect(() => {
    const registry = createShortcutRegistry();
    const dispose = registerShellShortcuts(registry, actions);

    const onKeyDown = (event: KeyboardEvent): void => {
      // A key pressed inside a text field is text, not a command. `event.target` is narrowed rather
      // than cast: the check must work for a real input and be inert for `document`.
      const target = event.target;
      if (target instanceof HTMLElement && isTextEntry(target)) return;
      dispatchShortcut(registry, event, actions);
    };

    document.addEventListener("keydown", onKeyDown);
    return (): void => {
      document.removeEventListener("keydown", onKeyDown);
      dispose();
    };
  }, [actions]);

  const host = isDesktopHost();

  return (
    <main className="shell">
      <header className="shell__bar">
        <span className="shell__title">Stackits</span>
        <span className="shell__doc">
          {documentLabel(currentFilePath, docState)}
          {dirty ? (
            <span className="shell__dirty" title="Unsaved changes">
              *
            </span>
          ) : null}
        </span>

        <span className="shell__bar-group">
          <button
            type="button"
            onClick={() => {
              void runtime?.openFile();
            }}
            disabled={runtime === null || ioState.phase === "parsing"}
            title="Open SVG or .stackits"
          >
            Open
          </button>
        </span>

        <span className="shell__bar-group">
          <button
            type="button"
            onClick={() => {
              stores.undo();
            }}
            disabled={!canUndo}
            title="Undo"
          >
            Undo
          </button>
          <button
            type="button"
            onClick={() => {
              stores.redo();
            }}
            disabled={!canRedo}
            title="Redo"
          >
            Redo
          </button>
        </span>

        <span className="shell__bar-group">
          <button
            type="button"
            onClick={() => app.getState().zoomBy(1 / ZOOM_STEP)}
            title="Zoom out"
          >
            -
          </button>
          <button type="button" onClick={() => app.getState().zoomBy(ZOOM_STEP)} title="Zoom in">
            +
          </button>
          <button type="button" onClick={() => app.getState().resetViewport()} title="Zoom to 100%">
            {Math.round(scale * 100)}%
          </button>
        </span>

        <button
          type="button"
          className="shell__theme"
          onClick={() => app.getState().cycleTheme()}
          title={`${theme} theme (preference: ${themePreference}); click for ${nextThemeLabel(themePreference)}`}
        >
          {theme === "dark" ? "Dark" : "Light"} ({themePreference})
        </button>

        {props.toolbarExtra}
      </header>

      <section
        className="shell__body"
        ref={rowRef}
        style={{ gridTemplateColumns: paneTemplate(layout) }}
      >
        <aside className="pane pane--left" style={{ width: layout.left }} aria-label="Layers">
          <h2 className="pane__title">Layers</h2>
          <p className="pane__hint">Layer tree lands in S0-3.2.</p>
        </aside>

        <Splitter
          pane="left"
          width={layout.left}
          onResize={(width) => app.getState().setPaneWidth("left", width)}
        />

        <div className="pane pane--canvas">
          <div
            id={CANVAS_HOST_ID}
            ref={setCanvasHost}
            className="canvas-host"
            aria-label="Canvas host"
            onWheel={onCanvasWheel}
            onPointerDown={onCanvasPointerDown}
            onPointerMove={onCanvasPointerMove}
            onPointerUp={onCanvasPointerUp}
          >
            <p className="pane__hint">
              {docState === null
                ? "No document open"
                : `${docState.canvas.width} x ${docState.canvas.height} units`}
            </p>
          </div>
        </div>

        <Splitter
          pane="right"
          width={layout.right}
          onResize={(width) => app.getState().setPaneWidth("right", width)}
        />

        <aside className="pane pane--right" style={{ width: layout.right }} aria-label="Properties">
          <h2 className="pane__title">Properties</h2>
          <p className="pane__hint">Property editor lands in S0-3.2.</p>
          {props.rightPanelExtra}
        </aside>
      </section>

      <footer className="shell__status">
        <span>Zoom {Math.round(scale * 100)}%</span>
        <span className="shell__sep">|</span>
        <span>{canvasSize.width === 0 ? "canvas unmeasured" : "canvas ready"}</span>
        {ioState.phase !== "idle" ? (
          <>
            <span className="shell__sep">|</span>
            <span className="shell__progress" role="status">
              {ioState.phase}
              {ioState.progress === null
                ? ""
                : ` ${ioState.progress.processedNodes}/${ioState.progress.totalNodes}`}
            </span>
          </>
        ) : null}
        {ioState.error === null ? null : (
          <span className="shell__error" role="alert">
            {ioState.error.code}
          </span>
        )}
        {ioState.security === null ? null : (
          <span className="shell__security" title={ioState.security.warnings.join("\n")}>
            security: {ioState.security.stripped.length} stripped
          </span>
        )}
        {ioState.warnings.length === 0 ? null : (
          <span className="shell__warning" title={ioState.warnings.join("\n")}>
            {ioState.warnings.length} warnings
          </span>
        )}
        <span className="shell__sep">|</span>
        <span className="shell__path">{currentFilePath ?? "untitled"}</span>
        <span className="shell__sep">|</span>
        <span>{host ? "desktop" : "browser"}</span>
        {storageDegraded ? (
          <>
            <span className="shell__sep">|</span>
            <span className="shell__warning" title="Preferences could not be read; defaults in use">
              storage degraded
            </span>
          </>
        ) : null}
      </footer>
    </main>
  );
}

/**
 * Grid template for the pane row.
 *
 * The two side panes are fixed-width and the canvas takes the rest, so the canvas cannot be squeezed
 * below zero by a wide pane: `minmax(0, 1fr)` lets the middle column shrink, while `auto` would let
 * its content force the row wider than the window and produce a horizontal scrollbar.
 *
 * @param layout - Fitted pane widths.
 * @returns A `grid-template-columns` value.
 */
function paneTemplate(layout: { readonly left: number; readonly right: number }): string {
  return `${layout.left}px 5px minmax(0, 1fr) 5px ${layout.right}px`;
}

/**
 * `true` when a node consumes typed characters.
 *
 * A shell-wide `keydown` listener sees every keystroke; without this, typing `s` in a text field with
 * Ctrl held would fire "save".
 *
 * @param node - The event target.
 * @returns Whether the node is an editable control.
 */
function isTextEntry(node: HTMLElement): boolean {
  if (node.isContentEditable) return true;
  const tag = node.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}
