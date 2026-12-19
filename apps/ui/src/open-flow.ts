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
