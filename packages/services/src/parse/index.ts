/** @stackits/services parse pipeline surface (S0-6.2). */

export { collectStructuralDiagnostics, attributeOf } from "./diagnostics.js";
export {
  flatNodeToSceneNode,
  flattenTransform,
  importFlatAst,
  wireIdToNodeId,
} from "./flat-to-document.js";
export type { FlatAstImport, FlatAstImportOptions } from "./flat-to-document.js";
export { createHostParseSource } from "./host-source.js";
export { createPipelineFromBatches, DEFAULT_SLICE_SIZE, ParsePipeline } from "./pipeline.js";
export type {
  HostParseRequest,
  ParseBatch,
  ParseBatchSource,
  ParsePipelineOptions,
  ParseProgress,
  ParseResult,
} from "./types.js";
