/**
 * Host-backed batch source for the parse pipeline (S0-6.2).
 *
 * The host owns the streaming parser and the security policy; this source only names the command
 * and forwards the request. Keeping it separate from the mapping pipeline lets tests inject an
 * in-memory iterable and keeps `@tauri-apps/api` out of `@stackits/services` (the shell binds the
 * transport). The abort signal is intentionally ignored here: Tauri's invoke has no cancellation
 * handle in M0, and the pipeline still stops slicing between batches.
 */

import type { ParseSvgResponse } from "@stackits/shared-types";
import { invokeCommand } from "../ipc/invoke.js";
import type { HostParseRequest, ParseBatchSource } from "./types.js";

/** Build a source that calls the Rust `parse_svg_file` command once per run. */
export function createHostParseSource(request: HostParseRequest): ParseBatchSource {
  return () => ({
    async *[Symbol.asyncIterator]() {
      const args: Record<string, unknown> = { path: request.path };
      if (request.options !== undefined) args.options = request.options;
      yield await invokeCommand<ParseSvgResponse>("parse_svg_file", args);
    },
  });
}
