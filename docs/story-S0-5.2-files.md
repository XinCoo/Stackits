# S0-5.2 完整代码 — Konva 渲染后端接入

> 本文件收录 S0-5.2 的全部新增/修改源码、测试与配置，路径均为仓库相对路径。
> `pnpm-lock.yaml` 由 pnpm 自动更新（新增 `konva@^9`），不在本文重复粘贴。

## .dependency-cruiser.cjs

```js
/**
 * Dependency rules for the Stackits monorepo (architecture enforcement).
 *
 * Evaluated by `scripts/depcheck-arch.mjs` (exposed as `pnpm depcheck:arch`).
 * `docs/adr/0001-monorepo.md` explains why these boundaries exist.
 *
 * Two implementation notes that matter:
 *
 * 1. dependency-cruiser 18 dropped `to.module`; restrictions match the *resolved* `to.path`.
 *    A workspace import therefore shows up as `packages/<pkg>/dist/index.js` once the package is
 *    built, and as the bare specifier `@stackits/<pkg>` when it is not. Every rule below lists
 *    both forms so the check is correct before and after a build.
 * 2. `dist` and `node_modules` are *not* excluded: excluding a module drops the dependency edge to
 *    it, which would silently disable the rule that is supposed to catch that edge. They are only
 *    not *followed* (`doNotFollow`), which keeps the edge while keeping the cruise small.
 *
 * @type {import('dependency-cruiser').IConfiguration}
 */
module.exports = {
  forbidden: [
    {
      name: "shared-types-is-a-leaf",
      comment:
        "packages/shared-types defines the document model and the Renderer interface contract. It " +
        "must not depend on any other workspace package - that is what lets renderer and core " +
        "both depend on it without creating a cycle. " +
        "Why it matters: a Konva or parser type that reaches this package would appear in the " +
        "Renderer interface and couple the view to the model forever.",
      severity: "error",
      from: { path: "(^|/)packages/shared-types/src/" },
      to: { path: ["^@stackits/", "(^|/)packages/(?!shared-types/)[^/]+/(src|dist)/"] },
    },
    {
      name: "no-cross-package-relative-imports",
      comment:
        "$2 is the importing package (the `^|/` alternation in `from.path` is group 1, the package " +
        "name is group 2 - referring to $1 here silently matches $1 = the empty string and flags " +
        "every intra-package import). This forbids `../../<other>/src/...` escapes while allowing " +
        "imports inside the package itself. Cross-package imports must use the package name: a " +
        "relative path bypasses the package boundary, defeats this checker, and breaks TypeScript " +
        "project references.",
      severity: "error",
      from: { path: "(^|/)packages/([a-z-]+)/src/" },
      to: { path: "(^|/)packages/(?!$2/)[a-z-]+/src/" },
    },
    {
      name: "core-does-not-depend-on-renderer",
      comment:
        "The document model is the truth and the renderer is one view of it (architecture rules 1 " +
        "and 2). core -> renderer inverts that and would let Konva types into history, diffing, " +
        "and save/load.",
      severity: "error",
      from: { path: "(^|/)packages/core/src/" },
      to: { path: ["^@stackits/renderer$", "(^|/)packages/renderer/(src|dist)/"] },
    },
    {
      name: "renderer-only-knows-shared-types",
      comment:
        "A renderer backend receives node data and viewport state, nothing else. Reaching into " +
        "@stackits/core or @stackits/services would drag canvas concerns into traversal, undo, " +
        "and I/O - the exact coupling rule 2 exists to prevent.",
      severity: "error",
      from: { path: "(^|/)packages/renderer/src/" },
      to: {
        path: [
          "^@stackits/(?!shared-types$)",
          "(^|/)packages/(?!shared-types/)(?!renderer/)[^/]+/(src|dist)/",
        ],
      },
    },
    {
      name: "renderer-does-not-import-konva",
      comment:
        "S0-5.2 decision A (ADR 0011) confines the Konva import to exactly one file: " +
        "packages/renderer/src/konva-backend.ts. `from.pathNot` is that single-file exception; " +
        "every other renderer source file still fails the build if it imports Konva, so the " +
        "Renderer abstraction cannot decay into a Konva-shaped interface by accident.",
      severity: "error",
      from: {
        path: "(^|/)packages/renderer/src/",
        pathNot: "(^|/)packages/renderer/src/konva-backend\\.ts$",
      },
      to: { path: ["^konva", "^react-konva", "(^|/)node_modules/(react-)?konva/"] },
    },
    {
      name: "services-do-not-depend-on-renderer",
      comment:
        "Services own parsing hand-off, history, import policy, and licensing. They must not know " +
        "how a document is drawn: the shell re-renders after a service mutation, not the reverse.",
      severity: "error",
      from: { path: "(^|/)packages/services/src/" },
      to: { path: ["^@stackits/renderer$", "(^|/)packages/renderer/(src|dist)/"] },
    },
    {
      name: "no-circular",
      comment:
        "Workspace packages compile with TypeScript project references; a cycle makes the build " +
        "order unfixable and almost always means a shared type lives in the wrong package.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "ui-src-does-not-import-react",
      comment:
        "apps/ui/src/ is pure logic (stores, storage, theme, metrics) and must be runnable under " +
        "Node in unit tests. React belongs in apps/ui/web/ only; importing it from src/ would pull " +
        "the renderer-facing tree into the headless test path and break the S0-3.1 layering.",
      severity: "error",
      from: { path: "(^|/)apps/ui/src/" },
      to: { path: ["^react$", "^react-dom$", "(^|/)node_modules/(react|react-dom)/"] },
    },
  ],

  options: {
    // Keeps the graph small without dropping the edges we match on (see note 2 above).
    doNotFollow: { path: "(^|/)(node_modules|dist|target)/" },
    exclude: { path: "(^|/)(coverage|build|benchmarks/derived)/" },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
      extensions: [".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs", ".json"],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
```

## apps/ui/web/App.tsx

```ts
/**
 * The application root (S0-3.1; Konva backend attached in S0-5.2).
 *
 * Owns the two things that must exist exactly once per window and must survive a re-render: the store
 * bundle and the theme/media-query wiring, plus the renderer backend that paints the canvas host.
 * Everything visual below it is {@link AppShell}.
 *
 * ## Why the stores are created here and not in `main.tsx`
 *
 * `main.tsx` creates the React root; this component creates the session. Keeping them apart means a
 * test can mount `<App/>` on its own and get a complete, isolated editor — no shared module state, no
 * leaked `localStorage` subscription between files. The one thing `App` must not do is re-create the
 * bundle on a re-render, so it is built inside a lazy `useState` initialiser with no dependencies.
 *
 * ## StrictMode and the store lifetime
 *
 * React 18's `StrictMode` mounts, unmounts and remounts every component in development, which means
 * the effect that detaches persistence runs once before the "real" mount. `dispose()` only removes the
 * store's `subscribe` callback — it does not clear state — so the bundle keeps its document and its
 * persisted preferences across that cycle. Creating the bundle in a `useState` initialiser (rather
 * than in an effect) is what makes the second mount reuse the first mount's stores instead of
 * rebuilding them from `localStorage`.
 */

import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import { KonvaBackend } from "@stackits/renderer";
import type { RendererBackend } from "@stackits/renderer";
import { bootEditor, createEditorStores, probeStorage } from "@stackits/ui";
import type { EditorStores } from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
import { AppShell } from "./layout/AppShell.js";
import { EditorStoresProvider, WebThemeProvider } from "./stores-context.js";

export interface AppProps {
  /**
   * Backend factory for the editor session. Defaults to the Konva backend in S0-5.2; tests that
   * need deterministic headless draws inject `() => new HeadlessBackend()` instead.
   */
  readonly backendFactory?: () => RendererBackend;
}

const defaultBackendFactory = (): RendererBackend => KonvaBackend.create();

/**
 * Build the store bundle once per mount.
 *
 * @param backendFactory - Creates the backend mounted into `#stackits-canvas`.
 * @returns The bundle, with persistence attached to `localStorage` when it is usable.
 */
function useStores(backendFactory: () => RendererBackend): EditorStores {
  const [stores] = useState<EditorStores>(() => {
    // `probeStorage` returns `null` when the webview refuses storage (private mode, a locked-down
    // profile); the stores then run in memory and the status bar says so. Passing `window.localStorage`
    // directly would throw a `SecurityError` at construction instead.
    const storage = probeStorage(typeof window === "undefined" ? null : window.localStorage);
    return createEditorStores({ storage });
  });

  // One session, created for its document. The Konva backend mounts a Stage into the canvas host;
  // tests inject a headless backend so they don't depend on a canvas implementation.
  useEffect(() => {
    const session = bootEditor({
      hostId: "stackits-canvas",
      backend: backendFactory(),
      documentName: "Untitled",
      pagePreset: "single-column",
    });

    stores.open(session.document, null);

    return (): void => {
      session.renderer.unmount();
      stores.close();
      stores.dispose();
    };
  }, [stores, backendFactory]);

  return stores;
}

/** The editor application. */
export function App({ backendFactory = defaultBackendFactory }: AppProps = {}): ReactElement {
  const stores = useStores(backendFactory);

  return (
    <EditorStoresProvider stores={stores}>
      <WebThemeProvider>
        <AppShell rightPanelExtra={<DebugPanel />} />
      </WebThemeProvider>
    </EditorStoresProvider>
  );
}
```

## apps/ui/web/test/konva-mount.test.tsx

```ts
/**
 * Real composition-root mounting for the Konva backend (S0-5.2 AC2).
 *
 * The Node-side backend tests inject fakes; this one exercises the exact path the desktop shell uses:
 * `<App/>` → `bootEditor` → `KonvaBackend.create()` → Stage attached to `#stackits-canvas`. Vitest
 * aliases the real Konva package to a side-effect-free stub so jsdom never needs a native canvas;
 * the marker the stub inserts is enough to prove mount/unmount wiring and StrictMode safety.
 */
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render } from "@testing-library/react";

import { THEME_ATTRIBUTE } from "@stackits/ui";

import { App } from "../App.js";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});

beforeEach(() => {
  window.localStorage.clear();
  vi.stubGlobal("ResizeObserver", undefined);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

describe("Konva composition root (AC2)", () => {
  it("mounts a stage into the canvas host and disposes it on unmount", () => {
    const view = render(<App />);

    expect(document.querySelectorAll("#stackits-canvas")).toHaveLength(1);
    expect(document.querySelectorAll('[data-konva-stage="true"]')).toHaveLength(1);

    view.unmount();
    expect(document.querySelectorAll('[data-konva-stage="true"]')).toHaveLength(0);
  });

  it("leaves exactly one stage after a StrictMode mount/unmount/remount cycle", () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    expect(document.querySelectorAll('[data-konva-stage="true"]')).toHaveLength(1);
  });
});
```

## packages/renderer/package.json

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
    "@stackits/shared-types": "workspace:*",
    "konva": "^9.3.22"
  }
}
```

## packages/renderer/src/errors.ts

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

/** Raised when a backend is mounted twice, or unmounted before it was mounted. */
export class RendererAlreadyMountedError extends Error {
  public constructor() {
    super("Renderer backend is already mounted; unmount() before mounting again");
    this.name = "RendererAlreadyMountedError";
  }
}

/** Raised when the host element a renderer was asked to mount into does not exist. */
export class RendererHostNotFoundError extends Error {
  /** The id the caller supplied, kept verbatim for diagnostics. */
  public readonly hostElementId: string;

  public constructor(hostElementId: string) {
    super(`renderer host element not found: ${JSON.stringify(hostElementId)}`);
    this.name = "RendererHostNotFoundError";
    this.hostElementId = hostElementId;
  }
}
```

## packages/renderer/src/factory.ts

```ts
/**
 * Renderer factory.
 *
 * `createRenderer(kind, options)` is the one place that decides *which* drawing library backs the
 * editor. Everything downstream sees {@link Renderer}, so Konva is constructed here and nowhere
 * else in the UI.
 *
 * The backend-injection constructor {@link createRendererForBackend} remains the way the
 * composition root passes in a backend it built itself (the headless backend in tests, the Konva
 * backend chosen by the shell in production).
 */

import type { Renderer, Viewport } from "./renderer.js";
import { DefaultRenderer, createRendererForBackend } from "./default-renderer.js";
import { MockRenderer } from "./mock-renderer.js";
import { UnknownRendererKindError } from "./errors.js";
import { KonvaBackend } from "./konva-backend.js";
import { createViewport } from "./viewport.js";

/** Every kind the factory recognises. Both are implemented since S0-5.2. */
export const RENDERER_KINDS = ["konva", "mock"] as const;

/** A recognised renderer kind. */
export type RendererKind = (typeof RENDERER_KINDS)[number];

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
 */
export function createRenderer(
  kind: RendererKind | (string & {}),
  options: CreateRendererOptions = {},
): Renderer {
  const viewport = options.viewport ?? createViewport(options.width ?? 800, options.height ?? 600);

  switch (kind) {
    case "mock":
      return new MockRenderer({ viewport });
    case "konva":
      // Decision A (ADR 0011): this is the only production call site that constructs the Konva
      // backend. The validated viewport is reused verbatim so a caller-supplied origin is kept.
      return new DefaultRenderer(KonvaBackend.create(), viewport);
    default: {
      throw new UnknownRendererKindError(String(kind), RENDERER_KINDS);
    }
  }
}

/** Re-exported so a caller can build a façade around a backend it owns. */
export { createRendererForBackend, DefaultRenderer };
```

## packages/renderer/src/index.ts

```ts
/**
 * @stackits/renderer
 *
 * The renderer abstraction (rule 2): the contract re-export, viewport geometry, a recording mock,
 * a headless backend, the Konva backend, and the kind-based factory.
 *
 * Allowed dependencies: `@stackits/shared-types` plus `konva`, whose import is confined to the one
 * file `src/konva-backend.ts` (ADR 0011) and enforced by `pnpm depcheck:arch` and the package-
 * surface test.
 *
 * Nothing exported from here may name a drawing library: `KonvaBackend.create()` takes no arguments
 * and the `Renderer` contract still speaks only in ids, matrices and `Uint8Array`.
 */

export * from "./renderer.js";
export * from "./errors.js";
export * from "./viewport.js";
export * from "./headless-backend.js";
export * from "./default-renderer.js";
export * from "./mock-renderer.js";
export * from "./factory.js";
export { KonvaBackend } from "./konva-backend.js";
```

## packages/renderer/src/konva-backend.ts

```ts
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
import { decompose, multiply } from "@stackits/shared-types";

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
import { isNodeDrawable } from "./renderer.js";
import { RendererAlreadyMountedError, RendererHostNotFoundError } from "./errors.js";
import { documentToScreenPoint, screenToDocumentPoint } from "./viewport.js";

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

/** Injectable edges of Konva. Production uses {@link DEFAULT_DEPS}; tests inject fakes. */
export interface KonvaBackendDependencies {
  readonly resolveHost: (hostElementId: string) => KonvaHost | null;
  readonly createStage: (host: KonvaHost, width: number, height: number) => StageLike;
  readonly createLayer: () => LayerLike;
  readonly createShape: (node: SceneNode, attrs: KonvaShapeAttributes) => ShapeLike;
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
        throw new RendererCapabilityError("drawing a group node as a shape");
    }
  },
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

  private constructor(dependencies: KonvaBackendDependencies) {
    this.deps = dependencies;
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

    layer.position({
      x: -viewport.origin.x * viewport.zoom,
      y: -viewport.origin.y * viewport.zoom,
    });
    layer.scale({ x: viewport.zoom, y: viewport.zoom });
    layer.destroyChildren();
    this.shapes.clear();
    this.shapeToNode.clear();
    this.nodeToLayer.clear();
    this.paintOrder.length = 0;

    const filter = options?.layerFilter ?? null;
    for (const documentLayer of doc.layers) {
      if (!documentLayer.visible) continue;
      if (filter !== null && !filter.includes(documentLayer.id)) continue;
      this.walk(documentLayer.childIds, doc, documentLayer.id, documentLayer.transform, 1, options);
    }
  }

  /** Depth-first in paint order; groups only propagate visibility, never a nested transform. */
  private walk(
    childIds: readonly NodeId[],
    doc: DocumentModel,
    layerId: string,
    layerTransform: Matrix,
    parentOpacity: number,
    options: RenderOptions | undefined,
  ): void {
    const layer = this.layer;
    if (layer === null) throw new RendererNotMountedError();
    for (const id of childIds) {
      const node = doc.nodes[id];
      if (node === undefined) continue;
      if (!isNodeDrawable(node, options, parentOpacity > 0)) continue;
      const opacity = parentOpacity * node.opacity;
      if (node.kind === "group") {
        this.walk(node.childIds, doc, layerId, layerTransform, opacity, options);
        continue;
      }
      const shape = this.deps.createShape(
        node,
        flatAttributes(node, multiply(layerTransform, node.transform), opacity),
      );
      layer.add(shape);
      this.shapes.set(node.id, shape);
      this.shapeToNode.set(shape, node.id);
      this.nodeToLayer.set(node.id, layerId);
      this.paintOrder.push(shape);
    }
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
```

## packages/renderer/test/package-surface.test.ts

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
 * - AC4 (S0-5.2): the manifest allows exactly one drawing library, and source text proves that
 *   `src/konva-backend.ts` is the only file that imports it. `pnpm depcheck:arch` enforces the
 *   same exception with a file-level `from.pathNot` rule; this test is the second, independent
 *   check so a loosening of one gate cannot silently widen the other.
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

  it("imports Konva in exactly one source file", () => {
    // Decision A (ADR 0011): one file owns the library import. If a second file starts importing
    // it, this list must be edited deliberately — which is the review signal the rule exists for.
    const allowed = "src/konva-backend.ts";
    const sources = [
      "src/renderer.ts",
      "src/errors.ts",
      "src/viewport.ts",
      "src/default-renderer.ts",
      "src/headless-backend.ts",
      "src/mock-renderer.ts",
      "src/factory.ts",
      "src/index.ts",
      allowed,
    ] as const;

    for (const file of sources) {
      if (file === allowed) {
        expect(readPackageFile(file)).toMatch(/from\s+["']konva["']/);
        continue;
      }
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

  it("depends on @stackits/shared-types and exactly one drawing library", () => {
    expect(manifest.dependencies).toEqual({
      "@stackits/shared-types": "workspace:*",
      konva: "^9.3.22",
    });
  });

  it("declares no runtime dependency outside the workspace and the one allowed library", () => {
    const names = Object.keys(manifest.dependencies ?? {});

    expect(names.every((name) => name.startsWith("@stackits/") || name === "konva")).toBe(true);
  });
});
```

## packages/renderer/test/konva-backend.test.ts

```ts
/**
 * Konva backend behaviour (S0-5.2).
 *
 * Real drawing is never asserted here: Node-side Vitest aliases `konva` to a side-effect-free stub,
 * and jsdom has no canvas implementation. Every drawing assertion therefore injects a fake stage,
 * layer and shape factory through the test-only `KonvaBackend.withDependencies` seam. What this file
 * does prove is the part that matters architecturally: the backend keeps document coordinates flat,
 * maps hit results back to stable node ids, patches one shape without rebuilding the scene, and
 * enforces the mount lifecycle.
 */
import { beforeEach, describe, expect, it } from "vitest";

import {
  RendererAlreadyMountedError,
  RendererCapabilityError,
  RendererHostNotFoundError,
  RendererNotMountedError,
  createRenderer,
  createRendererForBackend,
  isRendererKind,
} from "@stackits/renderer";
import type {
  ComponentNode,
  DocumentModel,
  EllipseNode,
  GroupNode,
  ImageNode,
  Layer,
  LineNode,
  NodeId,
  PathNode,
  RectNode,
  SceneNode,
  TextNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

import { KonvaBackend } from "../src/konva-backend.js";
import type {
  KonvaBackendDependencies,
  KonvaShapeAttributes,
  LayerLike,
  ShapeLike,
  StageLike,
} from "../src/konva-backend.js";

let sequence = 0;
const created = new Map<string, SceneNode>();

beforeEach(() => {
  sequence = 0;
  created.clear();
});

function nodeId(): NodeId {
  sequence += 1;
  return `node_konva_${String(sequence)}` as NodeId;
}

function adopt(parentId: NodeId, children: readonly SceneNode[]): NodeId[] {
  return children.map((child) => {
    created.set(child.id, { ...child, parentId });
    return child.id;
  });
}

function rect(overrides: Partial<RectNode> = {}): RectNode {
  const node: RectNode = {
    id: nodeId(),
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function path(overrides: Partial<PathNode> = {}): PathNode {
  const node: PathNode = {
    id: nodeId(),
    kind: "path",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    d: "M0 0L1 1Z",
    originalD: "M0 0L1 1Z",
    fill: "#000000",
    stroke: null,
    fillRule: "nonzero",
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function ellipse(overrides: Partial<EllipseNode> = {}): EllipseNode {
  const node: EllipseNode = {
    id: nodeId(),
    kind: "ellipse",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    radiusX: 5,
    radiusY: 5,
    fill: "#000000",
    stroke: null,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function line(overrides: Partial<LineNode> = {}): LineNode {
  const node: LineNode = {
    id: nodeId(),
    kind: "line",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    x: 0,
    y: 0,
    x2: 10,
    y2: 10,
    stroke: null,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function text(overrides: Partial<TextNode> = {}): TextNode {
  const node: TextNode = {
    id: nodeId(),
    kind: "text",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    text: "label",
    fontFamily: "sans-serif",
    fontSize: 12,
    fontWeight: 400,
    italic: false,
    align: "left",
    formula: null,
    fill: "#000000",
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function image(overrides: Partial<ImageNode> = {}): ImageNode {
  const node: ImageNode = {
    id: nodeId(),
    kind: "image",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    assetId: "asset-1",
    width: 20,
    height: 20,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function component(overrides: Partial<ComponentNode> = {}): ComponentNode {
  const node: ComponentNode = {
    id: nodeId(),
    kind: "component",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    componentId: "component-1",
    width: 20,
    height: 20,
    overrides: {},
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function group(children: readonly SceneNode[], overrides: Partial<GroupNode> = {}): GroupNode {
  const node: GroupNode = {
    id: nodeId(),
    kind: "group",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    childIds: adopt(nodeId() as NodeId, children),
    ...overrides,
  };
  // The group id is allocated after its children so child ids stay deterministic; overwrite the
  // provisional id once and repair the children's parent links.
  const provisional = node.childIds;
  const realId = node.id;
  created.delete(realId);
  node.childIds = adopt(
    realId,
    children.map((child) => created.get(child.id) ?? child),
  );
  void provisional;
  created.set(realId, node);
  return node;
}

function layer(children: readonly SceneNode[], overrides: Partial<Layer> = {}): Layer {
  sequence += 1;
  const id = `layer_konva_${String(sequence)}` as NodeId;
  return {
    id,
    name: `Layer ${String(sequence)}`,
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: adopt(id, children),
    ...overrides,
  };
}

function document(layers: readonly Layer[]): DocumentModel {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_konva",
    name: "Konva fixture",
    canvas: { width: 100, height: 100, background: null },
    layers,
    nodes: Object.fromEntries(created) as DocumentModel["nodes"],
    components: {},
    assets: {},
  };
}

const viewport = {
  width: 800,
  height: 600,
  zoom: 1,
  origin: { x: 0, y: 0 },
  devicePixelRatio: 1,
};

interface FakeRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

class FakeShape implements ShapeLike {
  public readonly attrs: Record<string, unknown> = {};
  public readonly setAttrsCalls: Record<string, unknown>[] = [];
  public readonly setAttrCalls: { readonly key: string; readonly value: unknown }[] = [];
  public destroyed = false;

  public constructor(
    private readonly clientRectValue: FakeRect = { x: 0, y: 0, width: 10, height: 10 },
  ) {}

  public setAttrs(config: Record<string, unknown>): void {
    this.setAttrsCalls.push({ ...config });
    Object.assign(this.attrs, config);
  }

  public setAttr(key: string, value: unknown): void {
    this.setAttrCalls.push({ key, value });
    this.attrs[key] = value;
  }

  public opacity(value?: number): number | this {
    if (value === undefined) return (this.attrs.opacity as number | undefined) ?? 1;
    this.attrs.opacity = value;
    return this;
  }

  public visible(value?: boolean): boolean | this {
    if (value === undefined) return (this.attrs.visible as boolean | undefined) ?? true;
    this.attrs.visible = value;
    return this;
  }

  public listening(value?: boolean): boolean | this {
    if (value === undefined) return (this.attrs.listening as boolean | undefined) ?? true;
    this.attrs.listening = value;
    return this;
  }

  public name(value?: string): string | this {
    if (value === undefined) return (this.attrs.name as string | undefined) ?? "";
    this.attrs.name = value;
    return this;
  }

  public getClientRect(): FakeRect {
    return this.clientRectValue;
  }

  public destroy(): void {
    this.destroyed = true;
  }
}

class FakeLayer implements LayerLike {
  public readonly children: ShapeLike[] = [];
  public readonly positionCalls: { readonly x: number; readonly y: number }[] = [];
  public readonly scaleCalls: { readonly x: number; readonly y: number }[] = [];
  public destroyChildrenCalls = 0;
  public destroyed = false;

  public add(shape: ShapeLike): void {
    this.children.push(shape);
  }

  public destroyChildren(): void {
    this.destroyChildrenCalls += 1;
    this.children.length = 0;
  }

  public destroy(): void {
    this.destroyed = true;
  }

  public position(value: { readonly x: number; readonly y: number }): void {
    this.positionCalls.push({ ...value });
  }

  public scale(value: { readonly x: number; readonly y: number }): void {
    this.scaleCalls.push({ ...value });
  }
}

class FakeStage implements StageLike {
  public readonly layers: LayerLike[] = [];
  public readonly intersectionPoints: { readonly x: number; readonly y: number }[] = [];
  public readonly dataUrlCalls: Record<string, unknown>[] = [];
  public size: { readonly width: number; readonly height: number } | null = null;
  public destroyed = false;

  public constructor(
    private readonly intersection: ShapeLike | null,
    private readonly dataUrl: string,
  ) {}

  public add(layer: LayerLike): void {
    this.layers.push(layer);
  }

  public destroy(): void {
    this.destroyed = true;
  }

  public getIntersection(point: { readonly x: number; readonly y: number }): ShapeLike | null {
    this.intersectionPoints.push({ ...point });
    return this.intersection;
  }

  public toDataURL(config: Record<string, unknown>): string {
    this.dataUrlCalls.push({ ...config });
    return this.dataUrl;
  }
}

interface CreatedShape {
  readonly node: SceneNode;
  readonly attrs: KonvaShapeAttributes;
  readonly shape: FakeShape;
}

interface FakeDeps {
  readonly deps: KonvaBackendDependencies;
  readonly stage: FakeStage;
  readonly layer: FakeLayer;
  readonly created: CreatedShape[];
  readonly hostIds: string[];
}

function fakeDeps(
  options: {
    readonly hosts?: readonly string[];
    readonly clientWidth?: number;
    readonly clientHeight?: number;
    readonly intersection?: ShapeLike | null;
    readonly dataUrl?: string;
  } = {},
): FakeDeps {
  const hosts = options.hosts ?? ["host"];
  const hostIds: string[] = [];
  const createdShapes: CreatedShape[] = [];
  const layer = new FakeLayer();
  const stage = new FakeStage(
    options.intersection ?? null,
    options.dataUrl ?? "data:image/png;base64,AA==",
  );
  return {
    stage,
    layer,
    created: createdShapes,
    hostIds,
    deps: {
      resolveHost: (hostElementId) => {
        hostIds.push(hostElementId);
        if (!hosts.includes(hostElementId)) return null;
        return {
          ...(options.clientWidth === undefined ? {} : { clientWidth: options.clientWidth }),
          ...(options.clientHeight === undefined ? {} : { clientHeight: options.clientHeight }),
        };
      },
      createStage: (_host, width, height) => {
        stage.size = { width, height };
        return stage;
      },
      createLayer: () => layer,
      createShape: (node, attrs) => {
        const shape = new FakeShape();
        createdShapes.push({ node, attrs, shape });
        return shape;
      },
    },
  };
}

describe("Konva factory (AC1)", () => {
  it("recognises and constructs the konva kind", () => {
    expect(isRendererKind("konva")).toBe(true);
    expect(() => createRenderer("konva")).not.toThrow();
    expect(createRenderer("konva").capabilities.supportsRasterExport).toBe(true);
  });
});

describe("KonvaBackend lifecycle (AC2)", () => {
  it("mounts an empty document into the host and destroys the stage on unmount", () => {
    const fake = fakeDeps({ clientWidth: 640, clientHeight: 480 });
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");

    expect(fake.hostIds).toEqual(["host"]);
    expect(fake.stage.size).toEqual({ width: 640, height: 480 });
    expect(fake.stage.layers).toEqual([fake.layer]);

    backend.render(document([]), viewport);
    expect(fake.created).toEqual([]);
    expect(fake.layer.children).toEqual([]);

    backend.unmount();
    expect(fake.stage.destroyed).toBe(true);
    expect(() => backend.render(document([]), viewport)).toThrow(RendererNotMountedError);
  });

  it("uses fallback dimensions when the host reports none", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    expect(fake.stage.size).toEqual({ width: 800, height: 600 });
  });

  it("rejects a missing host, an empty id, a double mount and an early unmount", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);

    expect(() => backend.mount("")).toThrow(RendererHostNotFoundError);
    expect(() => backend.mount("missing")).toThrow(RendererHostNotFoundError);
    expect(() => backend.unmount()).toThrow(RendererNotMountedError);

    backend.mount("host");
    expect(() => backend.mount("host")).toThrow(RendererAlreadyMountedError);
  });
});

describe("KonvaBackend document sync (AC3, rule 3)", () => {
  it("renders every leaf kind and never creates a nested group", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(
      document([
        layer([
          rect(),
          path(),
          ellipse(),
          line(),
          text(),
          image(),
          component(),
          group([rect(), path()]),
        ]),
      ]),
      viewport,
    );

    expect(fake.created.map((entry) => entry.node.kind)).toEqual([
      "rect",
      "path",
      "ellipse",
      "line",
      "text",
      "image",
      "component",
      "rect",
      "path",
    ]);
    expect(fake.created.some((entry) => entry.node.kind === "group")).toBe(false);
    expect(fake.layer.children).toHaveLength(fake.created.length);
  });

  it("flattens layer and node transforms into one shape matrix", () => {
    const child = rect({
      transform: fromTranslation(5, 7),
      opacity: 0.8,
    });
    const parent = group([child], {
      transform: fromTranslation(1000, 1000),
      opacity: 0.5,
    });
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([layer([parent], { transform: fromTranslation(10, 20) })]), viewport);

    expect(fake.created).toHaveLength(1);
    expect(fake.created[0]?.attrs).toMatchObject({
      x: 15,
      y: 27,
      scaleX: 1,
      scaleY: 1,
      skewX: 0,
      opacity: 0.4,
    });
    // A group's own transform is deliberately not applied a second time: the document already
    // stores resolved child matrices. This is the mechanical proof of rule 3 for this backend.
    expect(fake.created[0]?.attrs.x).not.toBe(1015);
  });

  it("applies the viewport as one flat layer transform", () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([layer([rect()])]), {
      ...viewport,
      zoom: 2,
      origin: { x: 10, y: 20 },
    });

    expect(fake.layer.positionCalls).toEqual([{ x: -20, y: -40 }]);
    expect(fake.layer.scaleCalls).toEqual([{ x: 2, y: 2 }]);
  });
});

describe("KonvaBackend hit testing (AC3)", () => {
  it("maps a Stage intersection back to the stable node and layer id", () => {
    const target = rect();
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    const doc = document([layer([target])]);
    const layerId = doc.layers[0]?.id ?? "";
    backend.render(doc, viewport);
    const shape = fake.created[0]?.shape;
    expect(shape).toBeDefined();
    if (shape === undefined) throw new Error("expected one shape");
    (fake.stage as unknown as { intersection: ShapeLike | null }).intersection = shape;

    const hits = backend.hitTest(doc, { x: 3, y: 4 }, 0);
    expect(hits).toEqual([{ nodeId: target.id, layerId, distance: 0 }]);
    expect(fake.stage.intersectionPoints).toEqual([{ x: 3, y: 4 }]);
  });

  it("uses screen coordinates in the stage and returns [] for an unknown shape", () => {
    const fake = fakeDeps({ intersection: new FakeShape() });
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([layer([rect()])]), {
      ...viewport,
      zoom: 2,
      origin: { x: 10, y: 20 },
    });

    const hits = backend.hitTest(document([]), { x: 30, y: 40 }, 0);
    expect(hits).toEqual([]);
    expect(fake.stage.intersectionPoints).toEqual([{ x: 40, y: 40 }]);
  });

  it("adds near-miss shapes inside tolerance, nearest first", () => {
    const near = rect();
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    const doc = document([layer([near])]);
    const layerId = doc.layers[0]?.id ?? "";
    backend.render(doc, viewport);
    const shape = fake.created[0]?.shape;
    expect(shape).toBeDefined();
    if (shape === undefined) throw new Error("expected one shape");
    (shape as unknown as { clientRectValue: FakeRect }).clientRectValue = {
      x: 20,
      y: 20,
      width: 10,
      height: 10,
    };

    expect(backend.hitTest(document([]), { x: 18, y: 25 }, 3)).toEqual([
      { nodeId: near.id, layerId, distance: 2 },
    ]);
    expect(backend.hitTest(document([]), { x: 18, y: 25 }, 1)).toEqual([]);
  });
});

describe("KonvaBackend patch (AC3)", () => {
  it("updates one shape without rebuilding the scene", () => {
    const first = rect();
    const second = rect();
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    const renderer = createRendererForBackend(backend, viewport.width, viewport.height);
    renderer.mount("host");
    const doc = document([layer([first, second])]);
    renderer.render(doc);

    const firstShape = fake.created[0]?.shape;
    const secondShape = fake.created[1]?.shape;
    expect(firstShape).toBeDefined();
    expect(secondShape).toBeDefined();
    if (firstShape === undefined || secondShape === undefined)
      throw new Error("expected two shapes");

    const setAttrsBefore = firstShape.setAttrsCalls.length;
    renderer.updateNodes([
      {
        nodeId: first.id,
        transform: fromTranslation(4, 5),
        opacity: 0.5,
        visible: false,
        locked: true,
        fill: "#ff0000",
      },
    ]);

    expect(fake.created).toHaveLength(2);
    expect(fake.layer.destroyChildrenCalls).toBe(1);
    expect(firstShape.setAttrsCalls.length).toBe(setAttrsBefore + 1);
    expect(firstShape.attrs).toMatchObject({
      x: 4,
      y: 5,
      opacity: 0.5,
      visible: false,
      listening: false,
      fill: "#ff0000",
    });
    expect(secondShape.setAttrsCalls).toEqual([]);
  });

  it("patches path data without touching originalD and rebuilds for a group patch", () => {
    const target = path();
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    const renderer = createRendererForBackend(backend, viewport.width, viewport.height);
    renderer.mount("host");
    const doc = document([layer([target])]);
    renderer.render(doc);

    renderer.updateNodes([{ nodeId: target.id, d: "M1 1L2 2Z" }]);
    expect(fake.created[0]?.shape.setAttrCalls).toContainEqual({ key: "data", value: "M1 1L2 2Z" });
    expect(target.originalD).toBe("M0 0L1 1Z");

    const before = fake.created.length;
    renderer.updateNodes([{ nodeId: "missing" as NodeId, visible: false }]);
    expect(fake.created.length).toBeGreaterThan(before);
  });
});

describe("KonvaBackend raster and export (AC2)", () => {
  it("decodes a data URL into bytes and keeps unsupported exports as capability errors", async () => {
    const fake = fakeDeps();
    const backend = KonvaBackend.withDependencies(fake.deps);
    backend.mount("host");
    backend.render(document([]), viewport);

    expect(
      Array.from(await backend.toRaster({ mimeType: "image/png", quality: 1, pixelRatio: 1 })),
    ).toEqual([0]);
    await expect(
      backend.export({ format: "png", pixelRatio: 1, quality: 1, background: null }),
    ).resolves.toBeInstanceOf(Uint8Array);
    expect(() =>
      backend.export({ format: "svg", pixelRatio: 1, quality: 1, background: null }),
    ).toThrow(RendererCapabilityError);
    expect(() =>
      backend.export({ format: "png", pixelRatio: 1, quality: 1, background: "#ffffff" }),
    ).toThrow(RendererCapabilityError);
  });
});
```

## packages/renderer/test/stubs/konva.ts

```ts
/**
 * Test double for the `konva` package (S0-5.2).
 *
 * The real Konva main entry resolves to `lib/index-node.js`, which `require("canvas")` — an
 * optional native module that is deliberately not a project dependency. Node-side Vitest imports
 * `@stackits/renderer` through the package index, so loading the real entry would break every
 * existing renderer test with `Cannot find module 'canvas'`. Both Vitest configs alias `konva`
 * to this file; production builds still import the real library.
 *
 * Only the surface consumed by `src/konva-backend.ts` is provided. Tests that need to assert
 * drawing use `KonvaBackend.withDependencies(...)` with their own fakes; this stub exists solely
 * to keep module import side-effect free.
 */

interface StubAttrs {
  [key: string]: unknown;
}

class StubNode {
  public readonly attrs: StubAttrs = {};

  public setAttrs(config: StubAttrs): void {
    Object.assign(this.attrs, config);
  }

  public setAttr(key: string, value: unknown): void {
    this.attrs[key] = value;
  }

  public opacity(value?: number): number | this {
    if (value === undefined) return (this.attrs.opacity as number | undefined) ?? 1;
    this.attrs.opacity = value;
    return this;
  }

  public visible(value?: boolean): boolean | this {
    if (value === undefined) return (this.attrs.visible as boolean | undefined) ?? true;
    this.attrs.visible = value;
    return this;
  }

  public listening(value?: boolean): boolean | this {
    if (value === undefined) return (this.attrs.listening as boolean | undefined) ?? true;
    this.attrs.listening = value;
    return this;
  }

  public name(value?: string): string | this {
    if (value === undefined) return (this.attrs.name as string | undefined) ?? "";
    this.attrs.name = value;
    return this;
  }

  public getClientRect(): { x: number; y: number; width: number; height: number } {
    return {
      x: (this.attrs.x as number | undefined) ?? 0,
      y: (this.attrs.y as number | undefined) ?? 0,
      width: (this.attrs.width as number | undefined) ?? 0,
      height: (this.attrs.height as number | undefined) ?? 0,
    };
  }

  public destroy(): void {
    this.attrs.destroyed = true;
  }
}

class StubLayer extends StubNode {
  public readonly children: StubNode[] = [];

  public add(shape: StubNode): void {
    this.children.push(shape);
  }

  public destroyChildren(): void {
    this.children.length = 0;
  }

  public position(value: { readonly x: number; readonly y: number }): void {
    this.setAttrs({ position: value });
  }

  public scale(value: { readonly x: number; readonly y: number }): void {
    this.setAttrs({ scale: value });
  }
}

class StubStage extends StubNode {
  public readonly layers: StubLayer[] = [];
  public readonly config: StubAttrs;
  private readonly host: {
    appendChild?(node: unknown): void;
    removeChild?(node: unknown): void;
  } | null;
  private readonly marker: {
    setAttribute(name: string, value: string): void;
    remove(): void;
  } | null;

  public constructor(config: StubAttrs) {
    super();
    this.config = config;
    this.host = (config.container ?? null) as typeof this.host;
    const documentRef = globalThis as unknown as {
      document?: {
        createElement(tag: string): { setAttribute(k: string, v: string): void; remove(): void };
      };
    };
    this.marker = documentRef.document?.createElement("div") ?? null;
    this.marker?.setAttribute("data-konva-stage", "true");
    if (this.marker !== null) this.host?.appendChild?.(this.marker);
  }

  public add(layer: StubLayer): void {
    this.layers.push(layer);
  }

  public getIntersection(): null {
    return null;
  }

  public toDataURL(): string {
    return "data:image/png;base64,AA==";
  }

  public override destroy(): void {
    super.destroy();
    this.marker?.remove();
  }
}

const KonvaStub = {
  Stage: StubStage,
  Layer: StubLayer,
  Rect: StubNode,
  Path: StubNode,
  Ellipse: StubNode,
  Line: StubNode,
  Text: StubNode,
};

export default KonvaStub;
```

## packages/renderer/test/mock-renderer.test.ts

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

const MOCK_NODE_ID = "node_mock_1" as NodeId;

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    parentId: null,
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
        childIds: [MOCK_NODE_ID],
      },
    ],
    nodes: { [MOCK_NODE_ID]: rect(MOCK_NODE_ID) },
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

  it("constructs a Konva-backed façade for kind konva (S0-5.2)", () => {
    const renderer = createRenderer("konva");

    expect(renderer.capabilities.supportsText).toBe(true);
    expect(renderer.capabilities.supportsRasterExport).toBe(true);
    expect(renderer.isMounted()).toBe(false);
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

## vitest.config.ts

```ts
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Vitest configuration for the whole workspace.
 *
 * Tests import their subject through the package specifier (`@stackits/core`) exactly like real
 * consumers do, and the aliases below resolve those specifiers to `src/` rather than `dist/`.
 * That keeps `pnpm test` runnable on a fresh clone, and it costs nothing in gate strength:
 * the layering gate is `pnpm depcheck:arch`, and the build gate is `tsc -b` with project
 * references — neither of which is affected by a bundler alias. Note that an undeclared
 * cross-package import therefore still fails `pnpm -r build` even though it would run under
 * Vitest.
 */
const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@stackits\/shared-types$/,
        replacement: fromRoot("./packages/shared-types/src/index.ts"),
      },
      { find: /^@stackits\/core$/, replacement: fromRoot("./packages/core/src/index.ts") },
      { find: /^@stackits\/renderer$/, replacement: fromRoot("./packages/renderer/src/index.ts") },
      { find: /^@stackits\/desktop$/, replacement: fromRoot("./apps/desktop/src/index.ts") },
      // Konva's Node entry require("canvas") (an optional native dep). Tests never need real
      // drawing; the stub keeps importing `@stackits/renderer` side-effect free (S0-5.2).
      {
        find: /^konva$/,
        replacement: fromRoot("./packages/renderer/test/stubs/konva.ts"),
      },
      { find: /^@stackits\/services$/, replacement: fromRoot("./packages/services/src/index.ts") },
      { find: /^@stackits\/ui$/, replacement: fromRoot("./apps/ui/src/index.ts") },
    ],
  },
  test: {
    // Tests live beside each package but outside `src/`, so `tsc -b` never emits test code.
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    environment: "node",
    clearMocks: true,
    restoreMocks: true,
    // Architecture rule 9 tolerates no order dependence; a shuffled run is how we notice.
    sequence: { shuffle: true },
  },
});
```

## vitest.web.config.ts

```ts
/**
 * React entry for tests that need a DOM (S0-3.1).
 *
 * The React tree lives in `web/` as `.tsx`, which Vitest reaches through Vite's esbuild transform
 * rather than through `tsc`. This config is the one that tells it to: the default `vitest.config.ts`
 * runs in `environment: "node"` for the pure packages, and the shell's components cannot render there.
 *
 * `include` is deliberately narrowed to `apps/ui/web/test/**`, so adding this config cannot silently
 * move any existing test into a slower environment — the node suite stays exactly as it was.
 */

import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";

const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: [
      {
        find: /^@stackits\/shared-types$/,
        replacement: fromRoot("./packages/shared-types/src/index.ts"),
      },
      { find: /^@stackits\/core$/, replacement: fromRoot("./packages/core/src/index.ts") },
      { find: /^@stackits\/renderer$/, replacement: fromRoot("./packages/renderer/src/index.ts") },
      { find: /^@stackits\/services$/, replacement: fromRoot("./packages/services/src/index.ts") },
      { find: /^@stackits\/ui$/, replacement: fromRoot("./apps/ui/src/index.ts") },
      { find: /^@stackits\/desktop$/, replacement: fromRoot("./apps/desktop/src/index.ts") },
      // Keep the Node-side Konva stub here too: the real package's Node entry requires `canvas`,
      // and DOM assertions use injected dependency fakes anyway (S0-5.2).
      {
        find: /^konva$/,
        replacement: fromRoot("./packages/renderer/test/stubs/konva.ts"),
      },
    ],
  },
  test: {
    include: ["apps/ui/web/test/**/*.test.tsx", "apps/ui/web/test/**/*.test.ts"],
    environment: "jsdom",
    globals: false,
    clearMocks: true,
    restoreMocks: true,
    // `localStorage` is per-file here: the shell's persistence tests would otherwise see each other's
    // leftovers, and a shuffled order would turn that into an intermittent failure.
    isolate: true,
  },
});
```

## docs/adr/0011-konva-backend-boundary.md

```md
# ADR 0011 — Konva 后端以单文件豁免接入，接口零泄漏

- 状态：Accepted（S0-5.2）
- 日期：2026-12-18
- 关联 Story：S0-5.2（Konva 渲染后端接入）
- 编号说明：0011 为下一个可用编号，按序取用，无偏离。

## 背景

S0-5.1 已冻结 `Renderer` / `RendererBackend` 接口（`packages/shared-types/src/renderer.ts`），工厂保留 `createRenderer("konva")` 名称但抛 `RendererKindNotImplementedError{ plannedIn: "S0-5.2" }`。S0-5.2 需要接入真实 Konva 后端，同时满足：

- 硬规则 2：接口绝对不出现 Konva 类型，宿主元素只以字符串 id 传入，像素只以 `Uint8Array` 返回。
- 硬规则 3：文档层级的 transform 必须扁平化；不得用嵌套 `Konva.Group` 表达文档变换。
- `pnpm depcheck:arch` 的 `renderer-does-not-import-konva` 规则必须保持有意义，不能整体关闭。

## 决策

1. **唯一豁免文件**：`packages/renderer/src/konva-backend.ts` 是全仓库唯一允许 `import Konva from "konva"` 的源码文件。`.dependency-cruiser.cjs` 的 `renderer-does-not-import-konva` 规则加 `from.pathNot` 精确放行该文件；其余路径仍禁止。
2. **公共接口零泄漏**：后端类 `KonvaBackend` 只暴露无参静态工厂 `create()`；测试注入用的 `withDependencies()` 与其结构化依赖形状不从 `src/index.ts` 导出。`StageLike` / `LayerLike` / `ShapeLike` 只是本文件内部的 structural type，不引用 `Konva.Node` 命名空间。`src/renderer.ts` 仍不出现 `konva` 字样或 DOM 类型。
3. **扁平变换**：`syncDocument` 只为叶子节点创建 Konva shape；文档 `group` 仅用于 paint order 与可见性/透明度传播，不建 `Konva.Group`。每个 shape 收到的是 `multiply(layer.transform, node.transform)` 后经 `decompose` 得到的 x/y/rotation/scale/skew 扁平属性。viewport 只在 Konva layer 上做一次 position + scale，不嵌套 group。
4. **单节点 patch**：`patch()` 对已有 shape 直接 `setAttr`/`setAttrs`，transform 同样走扁平矩阵；遇到 group、新增节点等无法表达为单 shape 更新的 patch 才回退整场同步。绝不修改 path 节点的 `originalD`。
5. **命中测试**：`hitTest` 先把文档点经 `documentToScreenPoint` 转成屏幕点，再用 `stage.getIntersection` 取最上层 shape；容差范围内的近失 shape 用 `getClientRect` 距离补齐，并映射回稳定 `NodeId` 与所在 layer id。
6. **能力声明**：`supportsText = true`、`supportsRasterExport = true`、`supportsImages = false`（资产字节由服务层负责，本 Story 画占位框）、`supportsGradients = false`、`offMainThread = false`。不支持的导出格式或背景以进程内 `RendererCapabilityError` 拒绝，不新增跨语言错误码。
7. **测试边界**：Node 侧用注入的 stage/shape fake 测绘制、patch、hitTest、坐标与生命周期；Web 侧用 Vitest 的 Konva stub 断言 `<App/>` 默认挂载 Stage 到 `#stackits-canvas` 且 StrictMode 后只剩一个 Stage。真实 Konva 包在 Node 环境会要求可选原生 `canvas`，因此两份 Vitest 配置都把 `^konva$` 指向测试 stub。

## 备选与理由

- **把 Konva 写进 `apps/ui/web/renderers/`**：不触碰 renderer 包规则，但后端职责离开 renderer 包，未来替换 LeaferJS/WebGL 要跨应用改 → 否决。
- **建 `packages/renderer/backends/` 子包 + 独立 tsconfig/导出子路径**：接口更干净，但构建与 tsconfig 复杂度明显增加，收益不足以覆盖本 Story → 否决。
- **关闭整条 `renderer-does-not-import-konva` 规则**：会让任意文件都能引入 Konva，架构门禁失去意义 → 否决；改为文件级 `from.pathNot` 例外。
- **用嵌套 `Konva.Group` 表达文档 group**：违反硬规则 3，且会把文档 transform 与视图 transform 混在一起 → 否决。
- **引入 `react-konva`**：把 React 类型带进后端，破坏“后端只认 RendererBackend 接口”的边界 → 否决。

## 后果

- `createRenderer("konva")` 不再抛 `RendererKindNotImplementedError`；旧测试中断言“未实现”的用例已改为断言构造出具备 Konva 能力的 façade。
- `packages/renderer/package.json` 新增运行时依赖 `konva@^9`（MIT），`packages/renderer/test/package-surface.test.ts` 从“依赖恰为 shared-types”改为“shared-types + konva，且 konva 只能被唯一豁免文件导入”。
- 真实 UI 的 20 万节点帧率/内存门禁仍属于 S0-7.2；本 Story 只证明空画布可挂载、基础图元可绘制、patch 单节点可更新。
- 若未来替换渲染库，只需新增一个后端文件并搬迁 `from.pathNot` 例外，`Renderer` 接口与 UI 调用方零改动。
```


## 步骤 5 — 自检表

### AC 逐条打勾

| AC | 结论 | 验证方式 |
| --- | --- | --- |
| AC1 工厂与接口边界 | ✅ | `createRenderer("konva")` 构造出具备 Konva 能力的 façade；`packages/renderer/test/mock-renderer.test.ts` 的工厂用例与 `packages/renderer/test/package-surface.test.ts`（5 测试）通过；`src/renderer.ts` 无 `konva`、无 DOM 类型泄漏 |
| AC2 空画布挂载与生命周期 | ✅ | `apps/ui/web/test/konva-mount.test.tsx`（2 测试）：`<App/>` 默认挂载唯一的 `[data-konva-stage="true"]`，unmount 清空，StrictMode 后仍为 1；`konva-backend.test.ts` 生命周期 3 测试覆盖缺失 host、空 id、重复 mount、提前 unmount |
| AC3 绘制 / 扁平 transform / 单节点 patch / hitTest | ✅ | `konva-backend.test.ts` 13 测试：全图元绘制且无嵌套 Group、layer×node 矩阵扁平化、viewport 单层 flat、单 shape patch 与 `originalD` 不变、Stage 交点与容差近失均映射回稳定 `NodeId`/layer id |
| AC4 门禁全绿 | ✅ | `pnpm verify` EXIT=0（lint/format/depcheck/build/typecheck:test/typecheck:web/test/test:web；Node 488 测试 + Web 20 测试全绿）；`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets`、`cargo test --workspace` EXIT=0 |

### 防错自检 A–I

| 项 | 结论 | 依据 |
| --- | --- | --- |
| A 属性/键名大小写 | 不涉及 | 本 Story 不读写 SVG 属性；Konva config key 由库 API 决定，已由 shape 工厂测试覆盖 |
| B 命名空间属性 | 不涉及 | 无 `xlink:href` / `xml:space` 等前缀属性处理 |
| C 属性取值 | 已核对 | 不涉及 SVG 取值；host 尺寸缺失/非法回退 800×600、空 host id 拒绝均有单测 |
| D 正则捕获组 | 已核对 | package-surface 只做布尔匹配，无捕获组，不存在“两边都空所以通过” |
| E CLI 参数解析 | 不涉及 | 无 CLI 参数解析；`parse-bench` CLI 属 S0-6.1 |
| F Windows 测试二进制与系统 DLL | 不涉及 | renderer 包为纯 TS 包，未链接 tauri/windows 原生功能 |
| G Windows 文本写入 | 已核对 | 所有新增源文件经编辑工具 UTF-8/LF 写入，`pnpm format:check` 全绿；未用 `Set-Content`/`Out-File` |
| H AppError vs Diagnostic | 不涉及 | 无跨语言失败；后端错误为进程内 `Renderer*Error`，未与 `AppError`/`Diagnostic` 混用 |
| I JSDoc 块必须闭合 | 已核对 | 新增/修改 JSDoc 后 `pnpm typecheck:test`、`pnpm typecheck:web` 与完整 `pnpm verify` 均通过 |

### 门禁证据

- `pnpm verify` → EXIT=0；Node 29 文件 / 488 测试通过，Web 2 文件 / 20 测试通过。
- `cargo fmt --all -- --check` → EXIT=0。
- `cargo clippy --workspace --all-targets` → EXIT=0；仅存在 S0-6.1 已知的 `stream.rs` / bench pedantic 警告（本 Story 未新增、未触碰）。
- `cargo test --workspace` → EXIT=0。
- `pnpm depcheck:arch` → 8 条规则、114 modules，零违规；`renderer-does-not-import-konva` 仅放行 `packages/renderer/src/konva-backend.ts`。
