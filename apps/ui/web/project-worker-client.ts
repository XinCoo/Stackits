/**
 * Browser-only binding for the save Worker (S0-4.2).
 *
 * Kept in `web/` rather than `src/` because `new Worker(new URL(...))` needs Vite's module graph and
 * the DOM `Worker` type; `apps/ui/src` must stay runnable under plain Node (AGENTS.md 分层规则).
 */

import {
  setProjectWorkerFactory,
  type ProjectEncodeRequest,
  type ProjectEncodeResponse,
} from "@stackits/ui";

/**
 * Bind one module Worker to the bridge.
 *
 * A single worker is enough: saves are user-driven and serialised by the dialog. The factory shape
 * still lets a test inject a fake without touching `Worker`.
 */
export function bindProjectWorker(): void {
  const worker = new Worker(new URL("./project.worker.ts", import.meta.url), {
    type: "module",
  });

  setProjectWorkerFactory(() => ({
    encode: (request: ProjectEncodeRequest): Promise<ProjectEncodeResponse> =>
      new Promise<ProjectEncodeResponse>((resolve, reject) => {
        worker.onmessage = (event: MessageEvent<ProjectEncodeResponse>): void => {
          resolve(event.data);
        };
        worker.onerror = (event: ErrorEvent): void => {
          reject(
            event.error instanceof Error
              ? event.error
              : new Error(String(event.message) || "project worker failed"),
          );
        };
        worker.postMessage(request);
      }),
  }));
}
