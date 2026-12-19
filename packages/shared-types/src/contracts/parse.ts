/**
 * Cross-language parse contract (S0-1.3).
 *
 * This file is the TypeScript half of the single source of truth for the Rust parser boundary.
 * Every schema here has a serde mirror in `crates/parser/src/contracts.rs`; the mirror is checked
 * bidirectionally by fixtures (see `packages/shared-types/test/contracts.test.ts` and
 * `crates/parser/tests/contract_ts_fixtures.rs`).
 *
 * Schemas are **strict**: an unknown field is a contract violation, not something to ignore.
 * That is deliberate — the failure mode this layer prevents is "one side gained a field and the
 * other kept quietly dropping it".
 *
 * Node ids are plain `number` on the wire (not the branded `NodeId` from `../node.js`): the Rust
 * side emits integers, and a brand cannot cross an IPC boundary. The domain layer is responsible
 * for branding after validation.
 */

import { z } from "zod";

/** Options accepted by the Rust parse worker. */
export const ParseOptionsSchema = z
  .object({
    stripExternal: z.boolean(),
    stripScripts: z.boolean(),
    maxNodes: z.number().int().positive().optional(),
  })
  .strict();

/** Timing/volume summary returned alongside a parsed document. */
export const ParseStatsSchema = z
  .object({
    nodeCount: z.number().int().nonnegative(),
    maxDepth: z.number().int().nonnegative(),
    durationMs: z.number().nonnegative(),
  })
  .strict();

/** One parser diagnostic. `nodeId` and `line` are absent rather than null when unknown. */
export const DiagnosticSchema = z
  .object({
    level: z.enum(["info", "warn", "error"]),
    code: z.string().min(1),
    message: z.string(),
    nodeId: z.number().int().nonnegative().optional(),
    line: z.number().int().positive().optional(),
  })
  .strict();

/** A single security-policy removal, reported rather than silently performed. */
export const StrippedItemSchema = z
  .object({
    nodeId: z.number().int().nonnegative().optional(),
    what: z.string().min(1),
    reason: z.string(),
  })
  .strict();

/** Security policy outcome for an import. */
export const SecurityReportSchema = z
  .object({
    stripped: z.array(StrippedItemSchema),
    warnings: z.array(z.string()),
  })
  .strict();

/**
 * One node in the flattened AST.
 *
 * `parent` is -1 for a root node (rather than nullable) so that Rust can use a plain `i64` and
 * the JSON stays free of null-vs-absent ambiguity on a hot path.
 */
export const FlatNodeSchema = z
  .object({
    id: z.number().int().nonnegative(),
    parent: z.number().int(),
    kind: z.string().min(1),
    attrs: z.array(z.tuple([z.string(), z.string()])),
    children: z.array(z.number().int().nonnegative()),
    text: z.string().nullable(),
  })
  .strict();

/** Flattened parse result. `rootIds` indexes into `nodes` and is ordered. */
export const FlatAstSchema = z
  .object({
    nodes: z.array(FlatNodeSchema),
    rootIds: z.array(z.number().int().nonnegative()),
    diagnostics: z.array(DiagnosticSchema),
    security: SecurityReportSchema,
  })
  .strict();

export type ParseOptions = z.infer<typeof ParseOptionsSchema>;
export type ParseStats = z.infer<typeof ParseStatsSchema>;
export type Diagnostic = z.infer<typeof DiagnosticSchema>;
export type StrippedItem = z.infer<typeof StrippedItemSchema>;
export type SecurityReport = z.infer<typeof SecurityReportSchema>;
export type FlatNode = z.infer<typeof FlatNodeSchema>;
export type FlatAst = z.infer<typeof FlatAstSchema>;

/** Request for the `parse_svg_file` host command: an already-validated local path plus options. */
export const ParseSvgRequestSchema = z
  .object({
    path: z.string().min(1),
    options: ParseOptionsSchema.optional(),
  })
  .strict();

/** Response from `parse_svg_file`: the flat AST and its parse statistics. */
export const ParseSvgResponseSchema = z
  .object({
    ast: FlatAstSchema,
    stats: ParseStatsSchema,
  })
  .strict();

/** One progress slice emitted while a flat AST is turned into a document model. */
export const ParseProgressSchema = z
  .object({
    processedNodes: z.number().int().nonnegative(),
    totalNodes: z.number().int().nonnegative(),
    diagnosticCount: z.number().int().nonnegative(),
    done: z.boolean(),
  })
  .strict();

export type ParseSvgRequest = z.infer<typeof ParseSvgRequestSchema>;
export type ParseSvgResponse = z.infer<typeof ParseSvgResponseSchema>;
export type ParseProgress = z.infer<typeof ParseProgressSchema>;
