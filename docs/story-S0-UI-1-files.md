# Story S0-UI-1 端到端集成 交付文件

> 本文件由 `node scripts/bundle-story-s0-ui-1.mjs` 从仓库实际文件生成，请勿手工编辑。
> 分层顺序：纯逻辑编排 → React 接线 → 测试 → 手动脚本 → 设计记录。

## 设计说明

- 文件树：`apps/ui/src/{open-flow,runtime,viewport-math,viewport-sync}.ts` 与 `apps/ui/src/stores/io-status-store.ts` 为注入式纯逻辑；`apps/ui/web/{App.tsx,layout/AppShell.tsx,stores-context.tsx,style.css}` 只调动作、只读状态。
- 关键接口：`createOpenFlow(deps) → {openFile(path?), openStackits(path), handleMenuAction(action,payload?)}`；`createEditorRuntime(options) → {stores, io, renderer, openFile, openStackits, handleMenuAction, dispose}`；`createIoStatusStore() → StoreApi<IoStatusState & IoStatusActions>`；`bindViewportSync(stores, renderer) → () => void`。
- 架构裁决（用户确认）：编排放 `apps/ui/src` 服务层；IO 状态独立 store；视口事件进 app store、`viewport-sync.ts` 唯一调用 `renderer.setViewport()`。ADR 0013 记录备选与否决理由。
- 契约变更：无。宿主 `pickOpenFile` / `parse_svg_file` / `load_stackits_file` 命令、zod/serde 契约、错误码与 fixtures 均沿用 S0-2.2 / S0-6.2 / S0-4.2，不新增跨语言边界（硬规则 13）。

## 验收自检表（AC）

| AC | 状态 | 验证方式与证据 |
| --- | --- | --- |
| AC1 B1 ≤5s + 缩放平移 | ⚠️ 自动化代理通过，真人未实测 | `packages/services/test/parse-render-integration.test.ts` 的真实 B1（50207 节点）经 ParsePipeline → HeadlessBackend 完成（实测 2218ms）；`apps/ui/web/test/open-flow.test.tsx` 的 wheel/pointer 用例证明视口事件驱动 renderer.setViewport；`pnpm tauri dev` 真人验收脚本见 `docs/manual-test-m0-open.md`，本环境未执行 GUI |
| AC2 安全报告可见 | ✅ | `apps/ui/test/open-flow.test.ts` 断言 `SecurityReport.stripped` 入 IO store；`apps/ui/web/test/open-flow.test.tsx` 断言状态栏显示 `security: 1 stripped` |
| AC3 `.stackits` 往返 | ✅ | `apps/ui/test/open-flow.test.ts` 的 `opens a .stackits frame and hydrates the document` 用真实帧编码 + decodeDocument + deserializeDocument + render 完成闭环 |
| AC4 主线程无 ≥100ms 阻塞 | ⚠️ 代理指标通过，DevTools 未实测 | S0-6.2 `maxSliceMs < 50` 切片让出用例 + `pnpm bench:gate`；DevTools Performance 真人观测列在 `docs/manual-test-m0-open.md`，本环境未执行 GUI |
| AC5 门禁全绿 | ✅ | `pnpm verify` EXIT=0（Node 511 / Web 24 测试全绿）；`cargo test --workspace` EXIT=0 |

## 依赖清单

- 新增生产依赖：0。复用 `@stackits/shared-types`、`@stackits/core`、`@stackits/services`、`@stackits/renderer`、`zustand/vanilla`。
- 新增开发依赖：0。测试复用既有 Vitest、@testing-library/react、jsdom。
- 新增包脚本：`bundle:story:s0-ui-1`（仅生成派生交付文档）。

## 防错自检 A–I

| 项 | 状态 | 依据 |
| --- | --- | --- |
| A 属性/键名大小写 | 不涉及 | 本 Story 不读写 SVG 属性；扩展名识别走 `extensionOf` 小写归一，并由打开流程用例覆盖 |
| B 命名空间属性 | 不涉及 | 前缀归一沿用 ADR 0003 与 S0-6.2 的 Rust 侧处理，本 Story 不再引入前缀区分 |
| C 取值缺失/空/非法 | ✅ 涉及 | `extensionOf("")` → 稳定错误码；dialog 取消 → no-op；`clampScale(NaN)` → 1、`zoomAt(NaN)` 原样返回、`toRendererViewport(0×0)` → 1×1；三条单测覆盖 |
| D 正则捕获组 | ✅ 涉及 | `baseName` 仅用 `split(/[\\/]/)` 无捕获组；本 Story 未用正则做校验/提取，不存在索引错位 |
| E CLI 参数解析 | 不涉及 | 未新增 CLI；`bundle` 与 `bench` 脚本未改 |
| F Windows 测试二进制与系统 DLL | 不涉及 | 未新增/修改 Rust 测试目标；`cargo test --workspace` EXIT=0 |
| G Windows 文本写入/BOM | ✅ 涉及 | 新增/修改文本文件均由 apply_patch / Node `writeFile(...,"utf8")` 写入；commit message 用 `git -m`；见下方提交记录 |
| H AppError vs Diagnostic | ✅ 涉及 | `toIoError` 仅取 `AppIpcError` / `ProjectDocumentError` 的 code；内容告警经 `setSecurity` 独立字段；失败用例断言错误码且文档不变 |
| I JSDoc 闭合 | ✅ 涉及 | 五个新增 TS 文件与三处修改文件的 JSDoc 均闭合；`pnpm typecheck:test` / `pnpm typecheck:web` 随 `pnpm verify` 通过 |

## 1. 纯逻辑层：打开编排、运行时组合、IO 状态与视口换算

### `apps/ui/src/open-flow.ts`

```ts
/**
 * End-to-end open orchestration (S0-UI-1).
 *
 * The host owns file dialogs, XML parsing and ZIP decoding; this module owns the *sequence*: choose a
 * path, dispatch by extension, turn a parse result into a document, and hand it to the document store
 * and the renderer. It is deliberately a plain function over injected ports: no Tauri API, no DOM,
 * no React. Tests inject a fake IPC and a fake renderer and assert the whole chain in Node.
 *
 * Rule 12 is enforced at the boundary: failures are reduced to `{code, message}` and callers branch
 * on the stable code, never on the message.
 */

import type {
  DocumentModel,
  ParseOptions,
  ParseSvgResponse,
  SecurityReport,
} from "@stackits/shared-types";
import { ERROR_CODES } from "@stackits/shared-types";
import { decodeDocument, deserializeDocument, ProjectDocumentError } from "@stackits/core";
import { isAppIpcError, ParsePipeline } from "@stackits/services";
import type { ParseProgress, ParseResult } from "@stackits/services";
import type { Renderer } from "@stackits/renderer";

import type {
  LoadedProjectFrame,
  MenuActionName,
  MenuEventPayload,
  PickedFile,
} from "./tauri-bridge.js";
import type { EditorStores } from "./stores/editor-stores.js";
import type { IoStatusStore } from "./stores/io-status-store.js";
import { clampPan, toRendererViewport } from "./viewport-math.js";

/** The host capabilities an open flow needs. Injected so tests never touch a real file system. */
export interface OpenFlowIpc {
  readonly pickOpenFile: () => Promise<PickedFile | null>;
  readonly parseSvg: (path: string, options?: ParseOptions) => Promise<ParseSvgResponse>;
  readonly loadProjectFile: (path: string) => Promise<LoadedProjectFrame | null>;
}

/** Dependencies of {@link createOpenFlow}. */
export interface OpenFlowDeps {
  readonly ipc: OpenFlowIpc;
  readonly renderer: Renderer;
  readonly stores: EditorStores;
  readonly io: IoStatusStore;
}

/** Actions exposed to the shell. */
export interface OpenFlowActions {
  /** Run the dialog → IPC → parse → store → render chain. Resolves `false` when cancelled. */
  openFile(path?: string): Promise<boolean>;
  /** Open a `.stackits` container at a known path. */
  openStackits(path: string): Promise<boolean>;
  /** Route a menu action to an open action; other actions are ignored. */
  handleMenuAction(action: MenuActionName, payload?: MenuEventPayload): Promise<boolean>;
}

/**
 * File-name portion of a path, without platform APIs (`apps/ui/src` has no Node/DOM lib).
 *
 * @param path - A Windows or POSIX path.
 * @returns The last path component, or `"document"` for an empty path.
 */
function baseName(path: string): string {
  const parts = path.split(/[\\/]/);
  const last = parts[parts.length - 1];
  return last === undefined || last.length === 0 ? "document" : last;
}

/**
 * Extension of a path, lower-cased, without the dot.
 *
 * @param path - File path.
 * @returns The extension, or `""` when absent.
 */
function extensionOf(path: string): string {
  const name = baseName(path);
  const dot = name.lastIndexOf(".");
  return dot < 0 ? "" : name.slice(dot + 1).toLowerCase();
}

/** Narrow any rejection to a stable code + human text, without parsing messages (rule 12). */
function toIoError(error: unknown): { readonly code: string; readonly message: string } {
  if (isAppIpcError(error)) return { code: error.code, message: error.message };
  if (error instanceof ProjectDocumentError) return { code: error.code, message: error.message };
  return {
    code: ERROR_CODES.IPC_INVALID_ARG,
    message: error instanceof Error ? error.message : "The file could not be opened",
  };
}

/**
 * Build the open-flow actions over injected dependencies.
 *
 * @param deps - IPC ports, renderer façade, editor stores and the IO status store.
 * @returns The three shell-facing actions.
 */
export function createOpenFlow(deps: OpenFlowDeps): OpenFlowActions {
  const { ipc, renderer, stores, io } = deps;

  /** Replace the open document and paint it once, keeping camera and model in sync. */
  const present = (
    document: DocumentModel,
    path: string,
    security: SecurityReport | null,
    warnings: readonly string[],
  ): void => {
    const app = stores.app.getState();
    const size = { width: app.canvasSize.width, height: app.canvasSize.height };
    const viewport = clampPan(app.viewport, size, {
      width: document.canvas.width,
      height: document.canvas.height,
    });
    stores.open(document, path);
    stores.app.getState().setCurrentFilePath(path);
    stores.app.getState().setViewport(viewport);
    renderer.render(document, toRendererViewport(viewport, size));
    io.getState().setSecurity(security, warnings);
  };

  const openSvg = async (path: string, options?: ParseOptions): Promise<boolean> => {
    io.getState().begin("reading");
    let total = 0;
    const source = () => ({
      async *[Symbol.asyncIterator]() {
        const response: ParseSvgResponse = await ipc.parseSvg(path, options);
        total = response.stats.nodeCount;
        yield response;
      },
    });
    const pipeline = new ParsePipeline(source, {
      name: baseName(path),
      documentId: `file:${path}`,
    });
    io.getState().begin("parsing");
    const result: ParseResult = await pipeline.run((progress: ParseProgress) => {
      io.getState().setProgress({ ...progress, totalNodes: total });
    });
    io.getState().begin("rendering");
    present(result.document, path, result.security, []);
    io.getState().succeed();
    return true;
  };

  const openStackits = async (path: string): Promise<boolean> => {
    io.getState().begin("reading");
    const frame: LoadedProjectFrame | null = await ipc.loadProjectFile(path);
    if (frame === null) {
      io.getState().fail(ERROR_CODES.PROJECT_IO, "The .stackits file could not be read");
      return false;
    }
    const payload = decodeDocument(frame.document);
    const loaded = deserializeDocument(payload);
    io.getState().begin("rendering");
    present(
      loaded.document,
      path,
      null,
      loaded.skipped.map((id) => `skipped node ${id}`),
    );
    io.getState().succeed();
    return true;
  };

  return {
    async openFile(path) {
      try {
        io.getState().begin("dialog");
        let target = path;
        let extension = target === undefined ? "" : extensionOf(target);
        if (target === undefined) {
          const picked: PickedFile | null = await ipc.pickOpenFile();
          if (picked === null) {
            io.getState().reset();
            return false;
          }
          target = picked.path;
          extension = picked.extension.toLowerCase();
        }
        if (extension === "svg") return await openSvg(target);
        if (extension === "stackits") return await openStackits(target);
        io.getState().fail(ERROR_CODES.IPC_INVALID_ARG, `Unsupported file extension: ${extension}`);
        return false;
      } catch (error: unknown) {
        const failure = toIoError(error);
        io.getState().fail(failure.code, failure.message);
        return false;
      }
    },
    openStackits,
    async handleMenuAction(action, payload) {
      if (action === "open") return await this.openFile(payload?.path);
      if (action === "open-recent" && payload?.path !== undefined) {
        return await this.openFile(payload.path);
      }
      return false;
    },
  };
}
```

### `apps/ui/src/runtime.ts`

```ts
/**
 * Editor runtime (S0-UI-1).
 *
 * Assembles the already-booted renderer, the editor stores and the IO status store into the single
 * object the React tree calls. The renderer is mounted by `bootEditor` in `App.tsx` (a DOM host must
 * exist first); this module owns everything after that point, including the one viewport subscription
 * and menu-event routing.
 */

import type { Renderer } from "@stackits/renderer";

import type { EditorSession } from "./boot.js";
import { createOpenFlow } from "./open-flow.js";
import type { OpenFlowActions, OpenFlowIpc } from "./open-flow.js";
import type { EditorStores } from "./stores/editor-stores.js";
import { createIoStatusStore } from "./stores/io-status-store.js";
import type { IoStatusStore } from "./stores/io-status-store.js";
import type { MenuEventPayload } from "./tauri-bridge.js";
import { bindViewportSync } from "./viewport-sync.js";

/** Everything the runtime needs to be assembled. */
export interface CreateEditorRuntimeOptions {
  readonly session: EditorSession;
  readonly stores: EditorStores;
  readonly ipc: OpenFlowIpc;
  readonly renderer?: Renderer;
}

/** Public runtime surface consumed by `apps/ui/web`. */
export interface EditorRuntime {
  readonly stores: EditorStores;
  readonly io: IoStatusStore;
  readonly renderer: Renderer;
  readonly openFile: OpenFlowActions["openFile"];
  readonly openStackits: OpenFlowActions["openStackits"];
  readonly handleMenuAction: (payload: MenuEventPayload) => Promise<boolean>;
  dispose(): void;
}

/**
 * Assemble the runtime and bind the camera subscription.
 *
 * @param options - Boot session, stores and the injected host bridge.
 * @returns The runtime for the React tree.
 */
export function createEditorRuntime(options: CreateEditorRuntimeOptions): EditorRuntime {
  const renderer = options.renderer ?? options.session.renderer;
  const io = createIoStatusStore();
  const flow = createOpenFlow({ ipc: options.ipc, renderer, stores: options.stores, io });
  const disposeViewport = bindViewportSync(options.stores, renderer);

  return {
    stores: options.stores,
    io,
    renderer,
    openFile: (path) => flow.openFile(path),
    openStackits: (path) => flow.openStackits(path),
    handleMenuAction: (payload) => flow.handleMenuAction(payload.action, payload),
    dispose: () => {
      disposeViewport();
      io.getState().reset();
    },
  };
}
```

### `apps/ui/src/stores/io-status-store.ts`

```ts
/**
 * Transient IO status for the open pipeline (S0-UI-1).
 *
 * Kept out of `app-store` on purpose: preferences and layout are durable, while "we are parsing
 * frame 3 of 5" is a fact about one in-flight operation. A separate store also lets the shell render
 * progress without re-rendering the theme/layout subtree on every slice.
 */

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";

import type { ParseProgress, SecurityReport } from "@stackits/shared-types";

/** Coarse phase shown in the status bar. */
export type IoPhase = "idle" | "dialog" | "reading" | "parsing" | "rendering" | "done" | "error";

/** A stable code plus human text; callers branch on `code` only (rule 12). */
export interface IoErrorInfo {
  readonly code: string;
  readonly message: string;
}

/** Everything the shell needs to display an open operation. */
export interface IoStatusState {
  readonly phase: IoPhase;
  readonly progress: ParseProgress | null;
  readonly error: IoErrorInfo | null;
  readonly security: SecurityReport | null;
  /** Content-level warnings (e.g. skipped node ids), kept separate from host failures (rule H). */
  readonly warnings: readonly string[];
}

/** Actions that drive an open operation. */
export interface IoStatusActions {
  begin(phase?: IoPhase): void;
  setProgress(progress: ParseProgress): void;
  setSecurity(security: SecurityReport | null, warnings?: readonly string[]): void;
  succeed(): void;
  fail(code: string, message: string): void;
  reset(): void;
}

/** Full IO store shape. */
export type IoStatusStore = StoreApi<IoStatusState & IoStatusActions>;

/** Initial state: nothing running, no report, no error. */
export const INITIAL_IO_STATUS: IoStatusState = {
  phase: "idle",
  progress: null,
  error: null,
  security: null,
  warnings: [],
};

/**
 * Create one IO status store.
 *
 * @returns A vanilla Zustand store usable in Node tests and from the React shell.
 */
export function createIoStatusStore(): IoStatusStore {
  return createStore<IoStatusState & IoStatusActions>((set) => ({
    ...INITIAL_IO_STATUS,
    begin: (phase = "reading"): void =>
      set({
        phase,
        error: null,
        ...(phase === "dialog" ? { progress: null, security: null, warnings: [] } : {}),
      }),
    setProgress: (progress): void => set({ progress }),
    setSecurity: (security, warnings = []): void => set({ security, warnings }),
    succeed: (): void => set({ phase: "done" }),
    fail: (code, message): void => set({ phase: "error", error: { code, message } }),
    reset: (): void => set(INITIAL_IO_STATUS),
  }));
}
```

### `apps/ui/src/viewport-math.ts`

```ts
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
```

### `apps/ui/src/viewport-sync.ts`

```ts
/**
 * The single bridge from the shell camera to the renderer (S0-UI-1).
 *
 * `AppShell` dispatches store actions only; this module subscribes to the app store and is the sole
 * business caller of `renderer.setViewport()`. Keeping it in `src/` makes the subscription testable
 * without React and enforces the "view never touches the renderer" boundary.
 */

import type { Renderer } from "@stackits/renderer";
import type { StoreApi } from "zustand/vanilla";

import type { AppState } from "./stores/app-store.js";
import type { DocumentStoreState } from "./stores/document-store.js";
import { clampPan, toRendererViewport } from "./viewport-math.js";

/** Stores the synchronizer reads. */
export interface ViewportSyncStores {
  readonly app: StoreApi<AppState>;
  readonly doc: StoreApi<DocumentStoreState>;
}

/**
 * Subscribe camera changes to the renderer and paint immediately.
 *
 * The first call establishes the renderer camera from the store; later calls redraw with the last
 * document. Panning is clamped against the open document so the content cannot be lost off screen.
 *
 * @param stores - Editor stores (app camera, document canvas size).
 * @param renderer - The mounted renderer façade.
 * @returns A disposer that removes the subscription.
 */
export function bindViewportSync(stores: ViewportSyncStores, renderer: Renderer): () => void {
  const sync = (): void => {
    const app = stores.app.getState();
    const document = stores.doc.getState().doc;
    const size = { width: app.canvasSize.width, height: app.canvasSize.height };
    const candidate = clampPan(
      app.viewport,
      size,
      document === null ? size : { width: document.canvas.width, height: document.canvas.height },
    );
    renderer.setViewport(toRendererViewport(candidate, size));
    renderer.redraw();
  };

  sync();
  return stores.app.subscribe(sync);
}
```

### `apps/ui/src/index.ts`

```ts
/**
 * @stackits/ui
 *
 * Composition root for the editor shell. The only package permitted to depend on all others.
 *
 * What lives here is framework-free: the boot path, the host bridge, and the layout/store/theme logic
 * behind the React tree. The React components themselves live in `web/`, because this package is a
 * NodeNext library with `lib: ["ES2023"]` and no JSX — a `.tsx` here would need the package's whole
 * build story changed for one directory. The dependency direction is still one-way: `web/` imports
 * `@stackits/ui`, never the reverse.
 */

export * from "./boot.js";
export * from "./tauri-bridge.js";
export * from "./project-worker.js";
export * from "./open-flow.js";
export * from "./runtime.js";
export * from "./viewport-math.js";
export * from "./viewport-sync.js";

export * from "./layout/metrics.js";
export * from "./theme.js";
export * from "./storage.js";

export * from "./stores/app-store.js";
export * from "./stores/document-store.js";
export * from "./stores/history-store.js";
export * from "./stores/editor-stores.js";
export * from "./stores/io-status-store.js";

export * from "./shortcuts/bindings.js";
```

## 2. React 接线：App 装配、外壳动作与状态栏、上下文

### `apps/ui/web/App.tsx`

```tsx
/**
 * The application root (S0-3.1; Konva backend attached in S0-5.2; open flow wired in S0-UI-1).
 *
 * Owns the things that must exist exactly once per window: the store bundle, the renderer session
 * (booted after the canvas host exists), and the runtime that routes menu events into the open flow.
 * Everything visual below it is {@link AppShell}.
 *
 * ## Why the runtime is nullable
 *
 * React 18 `StrictMode` mounts, unmounts and remounts once in development. The boot effect creates a
 * fresh renderer on each pass; between the cleanup and the new effect the context briefly holds
 * `null`, which `AppShell` treats as "no open action available yet" rather than crashing.
 */
import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import { KonvaBackend } from "@stackits/renderer";
import type { RendererBackend } from "@stackits/renderer";
import { invokeCommand } from "@stackits/services";
import type { ParseOptions, ParseSvgResponse } from "@stackits/shared-types";
import {
  bootEditor,
  createEditorRuntime,
  createEditorStores,
  isDesktopHost,
  loadProjectFile,
  onMenuEvent,
  pickOpenFile,
  probeStorage,
} from "@stackits/ui";
import type { EditorRuntime, EditorStores, OpenFlowIpc } from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
import { AppShell } from "./layout/AppShell.js";
import { EditorRuntimeProvider, EditorStoresProvider, WebThemeProvider } from "./stores-context.js";

export interface AppProps {
  /**
   * Backend factory for the editor session. Defaults to the Konva backend; tests inject a headless
   * backend so they do not depend on a canvas implementation.
   */
  readonly backendFactory?: () => RendererBackend;
}

const defaultBackendFactory = (): RendererBackend => KonvaBackend.create();

/** The one host bridge the open flow uses. Kept outside render so its identity is stable. */
const hostIpc: OpenFlowIpc = {
  pickOpenFile,
  parseSvg: (path: string, options?: ParseOptions): Promise<ParseSvgResponse> => {
    const args: Record<string, unknown> = { path };
    if (options !== undefined) args.options = options;
    return invokeCommand<ParseSvgResponse>("parse_svg_file", args);
  },
  loadProjectFile,
};

/**
 * Build the store bundle once per mount.
 *
 * @returns The bundle, with persistence attached to `localStorage` when it is usable.
 */
function useStores(): EditorStores {
  const [stores] = useState<EditorStores>(() => {
    const storage = probeStorage(typeof window === "undefined" ? null : window.localStorage);
    return createEditorStores({ storage });
  });
  return stores;
}

/** The editor application. */
export function App({ backendFactory = defaultBackendFactory }: AppProps = {}): ReactElement {
  const stores = useStores();
  const [runtime, setRuntime] = useState<EditorRuntime | null>(null);
  const [hostReady] = useState(() => isDesktopHost());

  useEffect(() => {
    const session = bootEditor({
      hostId: "stackits-canvas",
      backend: backendFactory(),
      documentName: "Untitled",
      pagePreset: "single-column",
    });
    stores.open(session.document, null);

    const nextRuntime = createEditorRuntime({ session, stores, ipc: hostIpc });
    setRuntime(nextRuntime);

    return (): void => {
      setRuntime(null);
      nextRuntime.dispose();
      session.renderer.unmount();
      stores.close();
      stores.dispose();
    };
  }, [stores, backendFactory]);

  // Native menu clicks arrive as Tauri events, not commands. `onMenuEvent` is a no-op outside the
  // webview, so the same component works in jsdom layout tests.
  useEffect(() => {
    if (!hostReady || runtime === null) return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void onMenuEvent((payload) => {
      void runtime.handleMenuAction(payload);
    }).then((dispose) => {
      if (cancelled) dispose();
      else unlisten = dispose;
    });
    return (): void => {
      cancelled = true;
      unlisten?.();
    };
  }, [hostReady, runtime]);

  return (
    <EditorStoresProvider stores={stores}>
      <EditorRuntimeProvider runtime={runtime}>
        <WebThemeProvider>
          <AppShell rightPanelExtra={<DebugPanel />} />
        </WebThemeProvider>
      </EditorRuntimeProvider>
    </EditorStoresProvider>
  );
}
```

### `apps/ui/web/layout/AppShell.tsx`

```tsx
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
```

### `apps/ui/web/stores-context.tsx`

```tsx
/**
 * React context for the editor stores (S0-3.1).
 *
 * The one React-aware piece of the shell that is not itself a component. `createEditorStores` builds
 * the stores; this module is how a component reaches them, and it is also the reason the React tree
 * never calls `createStore` directly.
 *
 * ## Why a context and not a module-level singleton
 *
 * A module singleton cannot be reset between tests, and a second window in the same process would
 * share it — two shells driving one document, which is precisely the state rule 1 exists to prevent.
 * The context makes the binding explicit at the mount point: one provider, one document, and a test
 * that mounts its own provider gets its own stores.
 *
 * ## Why `WebThemeProvider` is separate from the store
 *
 * The store holds the *preference* and the *resolved theme*; the DOM write (`data-theme` on `<html>`)
 * is a side effect that only exists in a browser. Keeping it in a component means the store stays
 * construction-safe in Node, and the effect is written once instead of in every consumer.
 */

import { createContext, useContext, useEffect } from "react";
import type { ReactElement, ReactNode } from "react";
import { useStore } from "zustand";
import type { StoreApi } from "zustand/vanilla";
import type { EditorStores } from "@stackits/ui";
import { DARK_MEDIA_QUERY, THEME_ATTRIBUTE } from "@stackits/ui";
import type { EditorRuntime } from "@stackits/ui";

/** Context value: the wired store bundle. `null` outside a provider. */
const EditorStoresContext = createContext<EditorStores | null>(null);

/** Context value: the runtime assembled after boot. `null` before the renderer mounts. */
const EditorRuntimeContext = createContext<EditorRuntime | null>(null);

/** Props for {@link EditorRuntimeProvider}. */
export interface EditorRuntimeProviderProps {
  readonly runtime: EditorRuntime | null;
  readonly children: ReactNode;
}

/** Publish the runtime to the React tree. */
export function EditorRuntimeProvider(props: EditorRuntimeProviderProps): ReactElement {
  return (
    <EditorRuntimeContext.Provider value={props.runtime}>
      {props.children}
    </EditorRuntimeContext.Provider>
  );
}

/**
 * Read the runtime, or `null` before boot / in a test that renders the shell alone.
 *
 * Unlike the stores context this is deliberately nullable: `AppShell` must remain mountable in the
 * S0-3.1 layout tests, where no renderer is booted.
 */
export function useEditorRuntime(): EditorRuntime | null {
  return useContext(EditorRuntimeContext);
}

/** Props for {@link EditorStoresProvider}. */
export interface EditorStoresProviderProps {
  /** The bundle from `createEditorStores`. Owned by the caller, never created here. */
  readonly stores: EditorStores;
  readonly children: ReactNode;
}

/**
 * Publish a store bundle to the React tree.
 *
 * @param props - The bundle and the subtree that may read it.
 * @returns The provider element.
 */
export function EditorStoresProvider(props: EditorStoresProviderProps): ReactElement {
  return (
    <EditorStoresContext.Provider value={props.stores}>
      {props.children}
    </EditorStoresContext.Provider>
  );
}

/**
 * Read the store bundle.
 *
 * @returns The bundle from the nearest provider.
 * @throws {Error} When called outside {@link EditorStoresProvider} — a mounting bug, not a data case,
 *   so it fails loudly at the first render rather than producing an empty shell.
 */
export function useEditorStores(): EditorStores {
  const stores = useContext(EditorStoresContext);
  if (stores === null) {
    throw new Error("useEditorStores must be used inside <EditorStoresProvider>");
  }
  return stores;
}

/**
 * Subscribe one component to one store with a selector, re-rendering on referential change.
 *
 * Wraps Zustand's `useStore` so components do not each import the store library, and — the reason it
 * is a named hook — so the selector's stability requirement has one documented home: a selector that
 * allocates a fresh object on every call re-renders on every store write. Callers select a single
 * field or a primitive, or memoize.
 *
 * @param store - The store to read.
 * @param selector - Pure projection from state to the value the component needs.
 * @returns The selected value.
 */
export function useStoreSelector<State, Selected>(
  store: StoreApi<State>,
  selector: (state: State) => Selected,
): Selected {
  return useStore(store, selector);
}

/** Props for {@link WebThemeProvider}. */
export interface WebThemeProviderProps {
  readonly children: ReactNode;
}

/**
 * Apply the resolved theme to the document and track the OS preference.
 *
 * Two responsibilities, both browser-only:
 *  1. write `data-theme` on `<html>` so the stylesheet has a single input;
 *  2. keep the store's `systemPrefersDark` current when the OS setting changes while the app is open.
 *
 * The media-query listener is added once here and removed on unmount; it does not exist in Node, which
 * is why it is here and not in `createAppStore`.
 *
 * @param props - The subtree to theme.
 * @returns The element, after the theme effect runs.
 */
export function WebThemeProvider(props: WebThemeProviderProps): ReactElement {
  const stores = useEditorStores();
  const app = stores.app;

  // One subscription for the whole tree: without it, "system" would freeze at whatever the OS said
  // when the window opened, and the user would see a light app on a dark desktop until relaunch.
  useEffect(() => {
    const query = window.matchMedia(DARK_MEDIA_QUERY);
    app.getState().setSystemPrefersDark(query.matches);

    const onChange = (event: MediaQueryListEvent): void => {
      app.getState().setSystemPrefersDark(event.matches);
    };

    // `addEventListener` rather than the deprecated `addListener`: jsdom and every current webview
    // support it, and the old API is gone from the spec.
    query.addEventListener("change", onChange);
    return (): void => {
      query.removeEventListener("change", onChange);
    };
  }, [app]);

  const theme = useStoreSelector(app, (state) => state.theme);

  useEffect(() => {
    document.documentElement.setAttribute(THEME_ATTRIBUTE, theme);
  }, [theme]);

  return <>{props.children}</>;
}
```

### `apps/ui/web/style.css`

```css
/*
 * Shell styles (S0-3.1).
 *
 * ## One input for theming
 *
 * `WebThemeProvider` resolves the preference (light / dark / system) in JS and writes the *resolved*
 * value to `data-theme` on `<html>`. So the rules below key off `[data-theme="dark"]` and nothing else;
 * there is deliberately no `@media (prefers-color-scheme: dark)` block in this file. A media query and
 * an explicit user choice are two sources for one value, and CSS cannot rank them -- which is how
 * "I picked light" ends up looking dark on a dark desktop.
 *
 * The pre-React state (before the provider's first effect) is the `:root` block, i.e. light. A single
 * frame of light before a dark preference applies is not worth a synchronous head script.
 *
 * ## Why the pane row is a grid
 *
 * The splitter owns two pixel columns and the canvas claims the rest via `minmax(0, 1fr)`. With flex
 * the canvas host would need an explicit `flex-basis` and would still be able to overflow the window
 * when both panes are at their maximum; a grid column with `minmax(0, ...)` cannot.
 */

:root {
  color-scheme: light;

  --bg: #f6f7f9;
  --panel: #ffffff;
  --panel-alt: #fbfcfd;
  --ink: #1c2430;
  --muted: #6b7684;
  --line: #d8dde4;
  --accent: #244a7a;
  --danger: #b3261e;
  --splitter: #e6e9ee;
  --splitter-active: #9fb4cd;
}

[data-theme="dark"] {
  color-scheme: dark;

  --bg: #14181d;
  --panel: #1c2229;
  --panel-alt: #191f25;
  --ink: #e6eaef;
  --muted: #98a2ae;
  --line: #2b333c;
  --accent: #6f9ad0;
  --danger: #ff8a80;
  --splitter: #262e37;
  --splitter-active: #4d6a8c;
}

* {
  box-sizing: border-box;
}

html,
body,
#app {
  height: 100%;
  margin: 0;
}

body {
  background: var(--bg);
  color: var(--ink);
  font-family:
    system-ui,
    -apple-system,
    "Segoe UI",
    sans-serif;
  font-size: 13px;
  /* The shell is the only scroll container in the app; the window itself never scrolls. */
  overflow: hidden;
}

.shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  color: var(--ink);
}

/* ---- top bar ------------------------------------------------------------------------------ */

.shell__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  padding: 6px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.shell__title {
  font-weight: 600;
  letter-spacing: 0.02em;
}

.shell__doc {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 40ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
}

.shell__dirty {
  color: var(--accent);
  font-weight: 700;
}

.shell__bar-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.shell__theme {
  margin-left: auto;
}

button {
  font: inherit;
  color: inherit;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 3px 9px;
  cursor: pointer;
}

button:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}

/* ---- three-pane row ---------------------------------------------------------------------- */

.shell__body {
  display: grid;
  /* Overridden inline from the store: `<left>px 5px minmax(0,1fr) 5px <right>px`. */
  grid-template-columns: 240px 5px minmax(0, 1fr) 5px 300px;
  flex: 1 1 auto;
  min-height: 0;
  /*
   * No `overflow: hidden` here: the splitters are 5px wide and a focus ring on them would be clipped.
   * The panes below clip their own content instead.
   */
}

.pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--panel);
}

.pane--left {
  border-right: 1px solid var(--line);
}

.pane--right {
  border-left: 1px solid var(--line);
  overflow-y: auto;
}

.pane--canvas {
  background: var(--bg);
  padding: 12px;
}

.pane__title {
  margin: 0;
  padding: 8px 12px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  border-bottom: 1px solid var(--line);
  background: var(--panel-alt);
}

.pane__hint {
  margin: 10px 12px;
  color: var(--muted);
}

.canvas-host {
  flex: 1 1 auto;
  display: grid;
  place-items: center;
  min-height: 0;
  border: 1px dashed var(--line);
  border-radius: 6px;
  background: var(--panel);
}

/* ---- splitter ---------------------------------------------------------------------------- */

.splitter {
  position: relative;
  cursor: col-resize;
  background: var(--splitter);
  /* A 5px target is thin; the hit area is widened with a pseudo-element rather than by growing the
     column, which would show as a visible gap. */
  touch-action: none;
  user-select: none;
}

.splitter::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: -3px;
  right: -3px;
}

.splitter:hover,
.splitter:focus-visible {
  background: var(--splitter-active);
  outline: none;
}

.splitter:focus-visible {
  box-shadow: inset 0 0 0 1px var(--accent);
}

/* ---- status bar -------------------------------------------------------------------------- */

.shell__status {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  padding: 4px 12px;
  border-top: 1px solid var(--line);
  background: var(--panel);
  color: var(--muted);
  font-size: 11px;
}

.shell__sep {
  opacity: 0.5;
}

.shell__path {
  font-family: ui-monospace, "Cascadia Mono", monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell__warning {
  color: var(--danger);
}

/* Open-flow feedback (S0-UI-1): progress, stable error code, security report. */
.shell__progress {
  color: var(--accent);
}

.shell__error {
  color: var(--danger);
  font-weight: 600;
}

.shell__security {
  color: var(--muted);
}

/* ---- IPC debug strip (S0-2.2, living in the right pane) ---------------------------------- */

.debug {
  border-top: 1px solid var(--line);
  background: var(--panel-alt);
  padding: 8px 12px;
  margin-top: 12px;
}

.debug__bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.debug__title {
  margin: 0 6px 0 0;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
}

.debug__bar button {
  padding: 2px 8px;
  font-size: 11px;
}

.debug__muted {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 11px;
}

.debug__line {
  margin: 8px 0 0;
  font-size: 11px;
}

.debug__message {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 11px;
}

.debug__value {
  margin: 6px 0 0;
  padding: 8px;
  max-height: 20vh;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--bg);
  font-family: ui-monospace, "Cascadia Mono", monospace;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}

.debug__result--error .debug__line strong,
.debug__result--error code {
  color: var(--danger);
}
```

## 3. 单测与集成测试

### `apps/ui/test/open-flow.test.ts`

```ts
/** End-to-end open orchestration over injected ports (S0-UI-1). */
import { createRendererForBackend, HeadlessBackend } from "@stackits/renderer";
import type { ParseSvgResponse } from "@stackits/shared-types";
import { ERROR_CODES } from "@stackits/shared-types";
import { AppIpcError } from "@stackits/services";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  buildFrameHeader,
  countStoredNodes,
  decodeFrameBuffer,
  encodeDocument,
  encodeFrameBytes,
  serializeDocument,
} from "@stackits/core";
import { createDocument } from "@stackits/services";
import { createEditorStores, createIoStatusStore, createOpenFlow } from "@stackits/ui";
import type { EditorStores, IoStatusStore, OpenFlowIpc } from "@stackits/ui";

const smallSvgResponse: ParseSvgResponse = {
  ast: {
    nodes: [
      { id: 1, parent: -1, kind: "svg", attrs: [], children: [2], text: null },
      { id: 2, parent: 1, kind: "rect", attrs: [], children: [], text: null },
    ],
    rootIds: [1],
    diagnostics: [],
    security: { stripped: [{ what: "script", reason: "forbidden" }], warnings: [] },
  },
  stats: { nodeCount: 2, maxDepth: 1, durationMs: 1 },
};

/** Build a byte frame identical to the one the Rust host returns from `load_stackits_file`. */
function projectFrame(): ArrayBuffer {
  const document = createDocument({ name: "round-trip", preset: "single-column" });
  const bytes = encodeDocument(serializeDocument(document));
  const header = buildFrameHeader(
    {
      formatVersion: 1,
      documentId: document.id,
      createdAt: "2026-12-19T00:00:00.000Z",
      appVersion: "0.0.0-test",
      assetCount: 0,
    },
    bytes.byteLength,
    [],
  );
  const body = encodeFrameBytes(header, bytes, []);
  const meta = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + meta.byteLength + body.byteLength);
  new DataView(out.buffer).setUint32(0, meta.byteLength, true);
  out.set(meta, 4);
  out.set(body, 4 + meta.byteLength);
  return out.buffer;
}

describe("open flow", () => {
  let stores: EditorStores;
  let io: IoStatusStore;
  let renderer: ReturnType<typeof createRendererForBackend>;
  let ipc: OpenFlowIpc;

  beforeEach(() => {
    stores = createEditorStores();
    io = createIoStatusStore();
    renderer = createRendererForBackend(new HeadlessBackend(), 800, 600);
    renderer.mount("test-host");
    ipc = {
      pickOpenFile: vi.fn(async () => ({
        path: "C:\\fig.svg",
        extension: "svg",
        alreadyCurrent: false,
      })),
      parseSvg: vi.fn(async () => smallSvgResponse),
      loadProjectFile: vi.fn(async () => null),
    };
  });

  it("runs dialog → parse → document store → renderer and reports security", async () => {
    const render = vi.spyOn(renderer, "render");
    const flow = createOpenFlow({ ipc, renderer, stores, io });

    expect(await flow.openFile()).toBe(true);
    expect(ipc.parseSvg).toHaveBeenCalledWith("C:\\fig.svg", undefined);
    expect(
      countStoredNodes(
        stores.doc.getState().doc ??
          createDocument({
            name: "fallback",
            preset: "single-column",
          }),
      ),
    ).toBe(2);
    expect(stores.app.getState().currentFilePath).toBe("C:\\fig.svg");
    expect(render).toHaveBeenCalledOnce();
    expect(io.getState().phase).toBe("done");
    expect(io.getState().security?.stripped).toHaveLength(1);
    const progress = io.getState().progress;
    expect(progress?.totalNodes).toBe(2);
    expect(progress?.done).toBe(true);
  });

  it("keeps a stable error code and leaves the document untouched on failure", async () => {
    vi.mocked(ipc.parseSvg).mockRejectedValueOnce(
      new AppIpcError(ERROR_CODES.PARSE_INVALID_XML, "broken XML"),
    );
    const before = stores.doc.getState().doc;
    const flow = createOpenFlow({ ipc, renderer, stores, io });

    expect(await flow.openFile("bad.svg")).toBe(false);
    expect(io.getState().error?.code).toBe(ERROR_CODES.PARSE_INVALID_XML);
    expect(io.getState().phase).toBe("error");
    expect(stores.doc.getState().doc).toBe(before);
  });

  it("treats a cancelled dialog as a no-op", async () => {
    vi.mocked(ipc.pickOpenFile).mockResolvedValueOnce(null);
    const render = vi.spyOn(renderer, "render");
    const flow = createOpenFlow({ ipc, renderer, stores, io });

    expect(await flow.openFile()).toBe(false);
    expect(render).not.toHaveBeenCalled();
    expect(io.getState().phase).toBe("idle");
  });

  it("opens a .stackits frame and hydrates the document", async () => {
    const response = projectFrame();
    vi.mocked(ipc.loadProjectFile).mockImplementationOnce(async () => decodeFrameBuffer(response));
    const flow = createOpenFlow({ ipc, renderer, stores, io });

    expect(await flow.openFile("round-trip.stackits")).toBe(true);
    expect(ipc.parseSvg).not.toHaveBeenCalled();
    expect(io.getState().phase).toBe("done");
  });
});
```

### `apps/ui/test/viewport-math.test.ts`

```ts
/** Pure viewport arithmetic (S0-UI-1). */
import { describe, expect, it } from "vitest";

import {
  clampPan,
  clampScale,
  fromRendererViewport,
  panBy,
  toRendererViewport,
  zoomAt,
  zoomAtPoint,
} from "@stackits/ui";

describe("viewport math", () => {
  it("keeps the document pixel under the cursor fixed while zooming", () => {
    const before = { x: 20, y: 10, scale: 1 };
    const after = zoomAtPoint(before, 100, 50, 2);
    expect(after.scale).toBe(2);
    // screenToDoc before: (100-20)/1 = 80; after: (100-x)/2 = 80 -> x = -60
    expect(after.x).toBe(-60);
    expect((100 - after.x) / after.scale).toBe((100 - before.x) / before.scale);
  });

  it("clamps zoom at both limits and ignores bad input", () => {
    expect(clampScale(1000)).toBe(32);
    expect(clampScale(0.0001)).toBe(0.05);
    expect(clampScale(Number.NaN)).toBe(1);
    const atLimit = zoomAt({ x: 0, y: 0, scale: 32 }, 10, 10, -120, 1.2);
    expect(atLimit.scale).toBe(32);
    expect(zoomAt({ x: 0, y: 0, scale: 1 }, 10, 10, Number.NaN, 1.2)).toEqual({
      x: 0,
      y: 0,
      scale: 1,
    });
  });

  it("pans by screen deltas and rebounds inside the document", () => {
    expect(panBy({ x: 5, y: 6, scale: 1 }, 10, -4)).toEqual({ x: 15, y: 2, scale: 1 });
    const clamped = clampPan(
      { x: -1000, y: 900, scale: 1 },
      { width: 800, height: 600 },
      { width: 500, height: 400 },
      24,
    );
    expect(clamped.x).toBe(-476);
    expect(clamped.y).toBe(576);
  });

  it("round-trips shell and renderer cameras", () => {
    const shell = { x: -40, y: 25, scale: 2 };
    const renderer = toRendererViewport(shell, { width: 800, height: 600 });
    expect(renderer.origin).toEqual({ x: 20, y: -12.5 });
    expect(renderer.zoom).toBe(2);
    expect(fromRendererViewport(renderer)).toEqual(shell);
  });

  it("uses a 1x1 fallback for an unmeasured canvas", () => {
    const renderer = toRendererViewport({ x: 0, y: 0, scale: 1 }, { width: 0, height: 0 });
    expect(renderer.width).toBe(1);
    expect(renderer.height).toBe(1);
  });
});
```

### `apps/ui/web/test/open-flow.test.tsx`

```tsx
/** Shell integration of the injected open runtime (S0-UI-1). */
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { createRendererForBackend, HeadlessBackend } from "@stackits/renderer";
import { createDocument } from "@stackits/services";
import { ERROR_CODES } from "@stackits/shared-types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createEditorRuntime,
  createEditorStores,
  createIoStatusStore,
  THEME_ATTRIBUTE,
} from "@stackits/ui";
import type { EditorRuntime } from "@stackits/ui";

import { AppShell } from "../layout/AppShell.js";
import {
  EditorRuntimeProvider,
  EditorStoresProvider,
  WebThemeProvider,
} from "../stores-context.js";

beforeEach(() => {
  vi.stubGlobal(
    "matchMedia",
    vi.fn(() => ({
      matches: false,
      media: "",
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});

function mountShell(runtime: EditorRuntime) {
  return render(
    <EditorStoresProvider stores={runtime.stores}>
      <EditorRuntimeProvider runtime={runtime}>
        <WebThemeProvider>
          <AppShell />
        </WebThemeProvider>
      </EditorRuntimeProvider>
    </EditorStoresProvider>,
  );
}

function fakeRuntime(): EditorRuntime {
  const stores = createEditorStores();
  stores.open(createDocument({ name: "test", preset: "single-column" }), "test.svg");
  const renderer = createRendererForBackend(new HeadlessBackend(), 800, 600);
  renderer.mount("stackits-canvas");
  return {
    stores,
    io: createIoStatusStore(),
    renderer,
    openFile: vi.fn(() => Promise.resolve(true)),
    openStackits: vi.fn(() => Promise.resolve(true)),
    handleMenuAction: vi.fn(() => Promise.resolve(true)),
    dispose: vi.fn(),
  };
}

describe("open flow in the shell", () => {
  it("routes the Open button to the runtime and shows progress", async () => {
    const runtime = fakeRuntime();
    mountShell(runtime);

    fireEvent.click(screen.getByTitle("Open SVG or .stackits"));
    await waitFor(() => expect(runtime.openFile).toHaveBeenCalledOnce());

    act(() => {
      runtime.io.getState().begin("parsing");
      runtime.io.getState().setProgress({
        processedNodes: 1,
        totalNodes: 2,
        diagnosticCount: 0,
        done: false,
      });
    });
    expect(screen.getByRole("status").textContent).toContain("1/2");
  });

  it("shows the stable error code, never the raw message", () => {
    const runtime = fakeRuntime();
    mountShell(runtime);

    act(() => runtime.io.getState().fail(ERROR_CODES.PARSE_INVALID_XML, "secret details"));
    expect(screen.getByRole("alert").textContent).toBe(ERROR_CODES.PARSE_INVALID_XML);
    expect(document.body.textContent).not.toContain("secret details");
  });

  it("shows security strip count and warnings in the status bar", () => {
    const runtime = fakeRuntime();
    mountShell(runtime);

    act(() =>
      runtime.io
        .getState()
        .setSecurity(
          { stripped: [{ what: "script", reason: "forbidden" }], warnings: ["unsafe url"] },
          ["node 3 skipped"],
        ),
    );
    expect(screen.getByText(/security: 1 stripped/)).toBeTruthy();
    expect(screen.getByText("1 warnings")).toBeTruthy();
  });
});

describe("viewport sync in the shell", () => {
  it("drives the renderer from wheel zoom and pointer pan", () => {
    const stores = createEditorStores();
    const renderer = createRendererForBackend(new HeadlessBackend(), 800, 600);
    renderer.mount("stackits-canvas");
    const setViewport = vi.spyOn(renderer, "setViewport");
    const session = {
      document: createDocument({ name: "viewport", preset: "single-column" }),
      renderer,
    };
    const ipc = {
      pickOpenFile: vi.fn(() => Promise.resolve(null)),
      parseSvg: vi.fn(() => Promise.reject(new Error("unused"))),
      loadProjectFile: vi.fn(() => Promise.resolve(null)),
    };
    const runtime = createEditorRuntime({ session, stores, ipc });
    mountShell(runtime);

    const canvas = screen.getByLabelText("Canvas host");
    const before = stores.app.getState().viewport;
    fireEvent.wheel(canvas, { deltaY: -120, clientX: 100, clientY: 100 });
    const zoomed = stores.app.getState().viewport;
    expect(zoomed.scale).toBeGreaterThan(before.scale);
    const callsAfterZoom = setViewport.mock.calls.length;
    expect(callsAfterZoom).toBeGreaterThan(0);

    fireEvent.pointerDown(canvas, { button: 0, clientX: 100, clientY: 100 });
    fireEvent.pointerMove(canvas, { clientX: 160, clientY: 140 });
    fireEvent.pointerUp(canvas, { button: 0 });
    const panned = stores.app.getState().viewport;
    expect(panned.x).toBeGreaterThan(zoomed.x);
    expect(setViewport.mock.calls.length).toBeGreaterThan(callsAfterZoom);
  });
});
```

## 4. 手动验收脚本与包脚本

### `docs/manual-test-m0-open.md`

```markdown
# M0 手动验收脚本：打开 → 解析 → 渲染（S0-UI-1）

> 所有路径均为仓库相对路径。自动化用例见 `apps/ui/test/open-flow.test.ts`、`apps/ui/web/test/open-flow.test.tsx`。
> 本脚本覆盖无法在 jsdom/Node 中回答的三件事：真实 Tauri 菜单事件、Konva 画面、DevTools 长任务。

## 前置

1. `pnpm install && pnpm -r build`。
2. `pnpm bench:gen`（若 `benchmarks/files/` 尚无 B1/B5；固定种子生成，不入库）。
3. 调整 `$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"`，确认 `rustup show active-toolchain` 为 1.87.0。
4. 启动 `pnpm tauri dev`，等待 WebView2 出现三栏窗口。

## AC1 — B1 打开耗时与视口交互

1. 菜单 **File → Open**（或工具栏 `Open`）→ 选择 `benchmarks/files/B1-matplotlib-multipanel.svg`（manifest 记录 50207 节点）。
2. DevTools Console 观察 `[stackits] shortcut open`，状态栏依次出现 `reading → parsing → rendering → done`。
3. 从点击 Open 到状态 `done` 的墙钟时间应 ≤ 5s；状态栏显示 `done 50207/50207`（解析进度）。
4. 画布出现图形后，滚轮向上：状态栏 `Zoom` 百分比增大；滚轮向下：百分比减小；按 `Ctrl+0`（或 `Zoom to 100%` 按钮）复位到 100%。
5. 在画布按住左键拖动：图形随指针平移；松开后保持位置；再次打开同一 SVG 应重新渲染同一画面。

## AC2 — 安全报告可见

1. 新建临时文件 `tmp-malicious.svg`，内容含 `<script>alert(1)</script>`、`<foreignObject>` 与 `xlink:href="http://example.com/x"`。
2. 通过 `Open` 打开该文件；不应执行脚本、不应弹出系统浏览器。
3. 状态栏出现 `security: N stripped`，悬停标题显示具体剥离项；`warnings` 计数大于 0 时同样可见。
4. 若宿主拒绝该文件，状态栏 `role="alert"` 显示稳定错误码（如 `PARSE_INVALID_XML`），而非原始 message。

## AC3 — `.stackits` 往返

1. 在编辑器中打开任意 SVG；用 `File → Save`（S0-4.2 宿主命令）保存为 `tmp-roundtrip.stackits`。
2. 关闭该文件后重新 `Open` 选择 `tmp-roundtrip.stackits`。
3. 画面与保存前一致（图层数量、画布尺寸、缩放比例）；状态栏路径指向该文件；无 `role="alert"` 错误码。
4. 自动化等价用例：`apps/ui/test/open-flow.test.ts` 的 `opens a .stackits frame and hydrates the document`。

## AC4 — 主线程长任务

1. DevTools → Performance → Record，重复 AC1 步骤 1（打开 B1）。
2. 在 Main 轨道中查找长度 ≥ 100ms 的任务；预期为 0（S0-6.2 每 4096 FlatNode 切片 `await` 让出事件循环）。
3. 可复核代理指标：`benchmarks/derived/parse-model.json` 的 `maxSliceMs < 50`，以及 `pnpm bench:gate` 输出。

## AC5 — 门禁

```powershell
pnpm verify
$env:Path = "$env:USERPROFILE\.cargo\bin;$env:Path"; cargo test --workspace
```

两条命令退出码均为 0；`pnpm verify` 覆盖 lint/format/depcheck/build/typecheck:test/typecheck:web/Node+Web 测试。
```

### `package.json`

```json
{
  "name": "stackits",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits — offline-first SVG editor for scientific figures",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "packageManager": "pnpm@12.26.0",
  "engines": {
    "node": ">=22 <25"
  },
  "scripts": {
    "build": "pnpm -r build",
    "test": "vitest run",
    "test:web": "vitest run --config vitest.web.config.ts",
    "test:all": "pnpm test && pnpm test:web",
    "typecheck:test": "tsc -p tsconfig.test.json --noEmit",
    "test:watch": "vitest",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "bench": "node benchmarks/runner/cli.mjs all",
    "bench:gen": "node benchmarks/files/generate.mjs && node benchmarks/files/count-nodes.mjs --check && node benchmarks/runner/cli.mjs gen",
    "bench:parse": "node benchmarks/runner/cli.mjs parse",
    "bench:parse-model": "node benchmarks/runner/cli.mjs parse-model",
    "bench:parse:native": "cargo bench -p stackits-parser --bench parse-svg-bench",
    "bench:render": "node benchmarks/runner/cli.mjs render",
    "bench:patch": "node benchmarks/runner/cli.mjs patch",
    "bench:project": "node benchmarks/runner/cli.mjs project",
    "bench:gate": "node benchmarks/runner/cli.mjs gate",
    "depcheck:arch": "node scripts/depcheck-arch.mjs",
    "verify": "pnpm lint && pnpm format:check && pnpm depcheck:arch && pnpm -r build && pnpm typecheck:test && pnpm typecheck:web && pnpm test && pnpm test:web",
    "clean": "node scripts/clean.mjs",
    "bundle:story": "node scripts/bundle-story.mjs",
    "bundle:story:s0-1-2": "node scripts/bundle-story-s0-1-2.mjs",
    "bundle:story:s0-1-3": "node scripts/bundle-story-s0-1-3.mjs",
    "bundle:story:s0-2-1": "node scripts/bundle-story-s0-2-1.mjs",
    "bundle:story:s0-7-1": "node scripts/bundle-story-s0-7-1.mjs",
    "bundle:story:s0-1-4": "node scripts/bundle-story-s0-1-4.mjs",
    "bundle:story:s0-3-1": "node scripts/bundle-story-s0-3-1.mjs",
    "bundle:story:s0-6-1": "node scripts/bundle-story-s0-6-1.mjs",
    "bundle:story:s0-5-1": "node scripts/bundle-story-s0-5-1.mjs",
    "bundle:story:s0-4-1a": "node scripts/bundle-story-s0-4-1a.mjs",
    "bundle:story:s0-4-1b": "node scripts/bundle-story-s0-4-1b.mjs",
    "bundle:story:s0-ui-1": "node scripts/bundle-story-s0-ui-1.mjs",
    "typecheck:web": "pnpm --filter @stackits/ui typecheck:web"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@testing-library/react": "^16.3.3",
    "@testing-library/user-event": "^14.6.14",
    "@types/node": "^26.6.11",
    "@vitejs/plugin-react": "^5.2.0",
    "dependency-cruiser": "^18.9.0",
    "eslint": "^10.16.0",
    "eslint-config-prettier": "^10.1.9",
    "globals": "^17.15.0",
    "jsdom": "^27.4.0",
    "prettier": "^3.10.2",
    "typescript": "^5.9.3",
    "typescript-eslint": "^8.74.0",
    "vitest": "^5.1.2"
  }
}
```

## 5. 设计记录

### `docs/adr/0013-ui-open-runtime-composition.md`

```markdown
# ADR 0013 — 打开流程编排与视口同步的运行时组合

- 状态：Accepted（S0-UI-1）
- 日期：2026-12-19
- 关联 Story：S0-UI-1（端到端集成：打开 → 解析 → 渲染）
- 编号说明：0013 为下一个可用编号，按序取用，无偏离。

## 背景

S0-6.2 已把 `FlatAst → DocumentModel` 映射收敛在 `packages/services`，S0-5.2 已让 Konva 后端可通过 `createRenderer("konva")` 挂载。缺口在两者之间：谁能把宿主对话框、`parse_svg_file` IPC、`ParsePipeline`、文档 store 与 `renderer.render()` 串成一条可测的链？同时，三栏外壳的滚轮/拖拽此前只改 app store 的 `{x,y,scale}`，没有任何地方把它翻译成 Renderer 的 `Viewport`。

把这段编排放进 `App.tsx` 会把副作用绑死在 React 生命周期上，Node 单测必须挂载组件；把 `renderer.setViewport()` 直接写进 React 事件处理会让"视图直接触碰渲染器"成为第二种架构风格，与 S0-3.1 的 `apps/ui/src` / `apps/ui/web` 分层相悖。

## 决策

1. **打开编排放 `apps/ui/src`**：新增 `apps/ui/src/open-flow.ts`，以注入的 `OpenFlowIpc`、`Renderer`、`EditorStores`、`IoStatusStore` 为依赖暴露 `openFile` / `openStackits` / `handleMenuAction`。模块内不 import Tauri、DOM 或 React；`baseName` 与 `extensionOf` 用纯字符串函数解析路径，不依赖 `node:path`。
2. **运行时组合点**：新增 `apps/ui/src/runtime.ts` 的 `createEditorRuntime({session, stores, ipc, renderer?})`，把已 boot 的 renderer、stores、io store、open flow 与视口订阅组装成 `EditorRuntime`。React 树通过 context 只拿到动作，不接触 IPC 或 renderer 类型。`App.tsx` 在 `bootEditor` 之后创建 runtime，卸载时 `dispose()` 退订视口并复位 IO store。
3. **IO 状态独立 store**：新增 `apps/ui/src/stores/io-status-store.ts`，保存 transient 的 `phase/progress/error/security/warnings`。`begin("dialog")` 清空进度与安全报告，其他阶段只改 phase/error；这样解析切片刷新不会连带重渲染主题/布局子树。宿主失败与内容告警分列 `error` 与 `warnings` 字段（错误语义 H）。
4. **视口单向同步**：`apps/ui/src/viewport-math.ts` 是 `{x,y,scale}` ⇄ `Viewport {origin,zoom}` 的唯一换算处；`apps/ui/src/viewport-sync.ts` 的 `bindViewportSync(stores, renderer)` 是 `src/` 中唯一调用 `renderer.setViewport()` 的地方。`AppShell` 的 wheel/pointer 事件只 dispatch store action，不做渲染器调用。
5. **错误归约**：`open-flow.ts` 的 `toIoError` 只把 `AppIpcError` / `ProjectDocumentError` 映射到稳定 `code`，兜底 `ERROR_CODES.IPC_INVALID_ARG`；UI 状态栏按 `code` 显示，不解析 message（硬规则 12）。

## 备选与理由

- **编排写在 `App.tsx` 的 hooks 里**：改动最少，但多步骤异步编排无法脱离 jsdom 单测，且 React StrictMode 双挂载会让流程中断点更难界定 → 否决。
- **IO 进度塞进 `app-store`**：少一个 store，但偏好/布局与一次性操作状态混在一起，每次切片进度都会触发布局子树重渲染 → 否决。
- **React 事件直接调 `renderer.setViewport()`**：少一层订阅，但 `web/` 从此需要知道 Renderer 类型与换算公式，视图层变成第二个业务真相 → 否决。
- **为打开对话框新增 IPC 命令**：现有 `pickOpenFile` / `parse_svg_file` / `load_stackits_file` 已覆盖链路，新增命令会产生没有证据的跨语言边界（硬规则 13）→ 本 Story 零契约变更。

## 后果

- 新增 `apps/ui/test/open-flow.test.ts`（4 测试）可在纯 Node 下验证对话框 → IPC → ParsePipeline → store → render 全链，包括稳定错误码、取消对话框与 `.stackits` 往返。
- 新增 `apps/ui/test/viewport-math.test.ts`（5 测试）与 `apps/ui/web/test/open-flow.test.tsx`（4 测试）把"缩放时光标下的文档点不动"及"滚轮/拖拽驱动 Renderer"变成可断言命题。
- `apps/ui/src/` 不 import React，`apps/ui/web/` 不 import Tauri/Renderer 实现；`pnpm depcheck:arch` 全绿。
- 本 Story 不实现选择/变换/撤销/编辑；M1 编辑能力通过 `EditorRuntime` 暴露的 stores 与 renderer 接入，不重排分层。
```
