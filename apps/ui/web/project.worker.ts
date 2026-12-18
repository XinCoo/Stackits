/// <reference lib="webworker" />
/**
 * Vite worker entry: the only place that knows about `self` (S0-4.2).
 *
 * All encoding logic lives in `apps/ui/src/project-worker.ts` so it can be unit-tested in Node.
 * This file is a shell: receive a plain request, call the pure function, transfer the single byte
 * buffer back. Keeping it this small is what stops a browser-only copy of the framing from drifting.
 */

import {
  handleProjectEncodeRequest,
  type ProjectEncodeRequest,
  type ProjectEncodeResponse,
} from "../src/project-worker.js";

const workerGlobal = self as unknown as DedicatedWorkerGlobalScope;

workerGlobal.onmessage = (event: MessageEvent<ProjectEncodeRequest>): void => {
  const response: ProjectEncodeResponse = handleProjectEncodeRequest(event.data);
  // Transfer, never clone: a cloned 50 MB buffer would be a second long task on the worker side.
  workerGlobal.postMessage(response, [response.bytes.buffer as ArrayBuffer]);
};
