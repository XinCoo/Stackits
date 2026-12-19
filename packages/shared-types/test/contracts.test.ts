/**
 * Bidirectional contract validation — TypeScript half (S0-1.3).
 *
 * Two jobs:
 *
 * 1. Read the committed Rust-authored fixtures (`__fixtures__/rust/*.json`) and validate each one
 *    with its zod schema. A one-sided Rust field rename or value-shape change fails here.
 * 2. Generate the TypeScript-authored fixtures (`__fixtures__/ts/*.json`) that the Rust integration
 *    test `crates/parser/tests/contract_ts_fixtures.rs` deserializes. A one-sided Rust change fails
 *    there. The generated values are fixed constants, so regeneration is deterministic and the
 *    output can be committed: `cargo test` never has to run before `pnpm test` to find them.
 *
 * Both directories are intentionally committed. See `contract_fixtures.rs` for why pre-generated
 * snapshots (rather than write-at-test-time) are the only shape that can actually detect drift.
 *
 * The fixtures are written in `beforeAll`, not inside an `it`, because vitest shuffles tests: a
 * reader must never depend on the writer having already executed.
 */

import { beforeAll, describe, expect, it } from "vitest";
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { z } from "zod";

import {
  AppErrorSchema,
  AppInfoSchema,
  DiagnosticSchema,
  EchoRequestSchema,
  EchoResultSchema,
  FlatAstSchema,
  FlatNodeSchema,
  IpcRequestSchema,
  IpcResponseSchema,
  ProjectFrameHeaderSchema,
  ParseOptionsSchema,
  ParseProgressSchema,
  ParseSvgRequestSchema,
  ParseSvgResponseSchema,
  ParseStatsSchema,
  SecurityReportSchema,
  SaveFrameMetaSchema,
  StrippedItemSchema,
} from "../src/contracts/index.js";

const CONTRACTS_DIR = dirname(fileURLToPath(new URL("../src/contracts/index.ts", import.meta.url)));
const RUST_FIXTURES = join(CONTRACTS_DIR, "__fixtures__", "rust");
const TS_FIXTURES = join(CONTRACTS_DIR, "__fixtures__", "ts");

/** Payload used to exercise the generic IPC envelope schemas. */
const fixturePayloadSchema = z.object({ value: z.number().int() }).strict();

/** Rust fixture name → the schema that must accept it. */
const FIXTURE_SCHEMAS: Readonly<Record<string, z.ZodType>> = {
  "parse-options": ParseOptionsSchema,
  "parse-options-minimal": ParseOptionsSchema,
  "parse-stats": ParseStatsSchema,
  "parse-svg-request": ParseSvgRequestSchema,
  "parse-svg-response": ParseSvgResponseSchema,
  "parse-progress": ParseProgressSchema,
  diagnostic: DiagnosticSchema,
  "diagnostic-minimal": DiagnosticSchema,
  "stripped-item": StrippedItemSchema,
  "security-report": SecurityReportSchema,
  "flat-node": FlatNodeSchema,
  "flat-node-with-text": FlatNodeSchema,
  "flat-ast": FlatAstSchema,
  "app-error": AppErrorSchema,
  "app-error-minimal": AppErrorSchema,
  "ipc-request": IpcRequestSchema(fixturePayloadSchema),
  "ipc-response-ok": IpcResponseSchema(fixturePayloadSchema),
  "ipc-response-error": IpcResponseSchema(fixturePayloadSchema),
  "app-info": AppInfoSchema,
  "echo-args-null": EchoRequestSchema,
  "echo-args-nested": EchoRequestSchema,
  "echo-result-null": EchoResultSchema,
  "project-frame-header": ProjectFrameHeaderSchema,
  "save-frame-meta": SaveFrameMetaSchema,
};

/**
 * TypeScript-authored samples, mirroring the Rust ones one-for-one. Fixed constants make
 * regeneration byte-identical, so the committed files can be diffed in review.
 */
const TS_SAMPLES: Readonly<Record<string, unknown>> = {
  "parse-options": { stripExternal: true, stripScripts: false, maxNodes: 200_000 },
  "parse-options-minimal": { stripExternal: false, stripScripts: false },
  "parse-stats": { nodeCount: 42, maxDepth: 7, durationMs: 12.5 },
  "parse-svg-request": {
    path: "C:\\data\\figures\\panel.svg",
    options: { stripExternal: true, stripScripts: true },
  },
  "parse-svg-response": {
    ast: {
      nodes: [{ id: 1, parent: -1, kind: "svg", attrs: [], children: [], text: null }],
      rootIds: [1],
      diagnostics: [],
      security: { stripped: [], warnings: [] },
    },
    stats: { nodeCount: 1, maxDepth: 0, durationMs: 2.5 },
  },
  "parse-progress": {
    processedNodes: 4096,
    totalNodes: 200000,
    diagnosticCount: 3,
    done: false,
  },
  diagnostic: {
    level: "warn",
    code: "PARSE_USE_CYCLE",
    message: "use chain contains a cycle",
    nodeId: 17,
    line: 23,
  },
  "diagnostic-minimal": {
    level: "info",
    code: "PARSE_TOO_LARGE",
    message: "node budget reached",
  },
  "stripped-item": {
    nodeId: 3,
    what: "foreignObject",
    reason: "arbitrary HTML is not allowed",
  },
  "security-report": {
    stripped: [{ nodeId: 3, what: "script", reason: "scripts are never allowed" }],
    warnings: ["external reference removed"],
  },
  "flat-node": {
    id: 1,
    parent: -1,
    kind: "svg",
    attrs: [["viewBox", "0 0 100 50"]],
    children: [2, 3],
    text: null,
  },
  "flat-node-with-text": {
    id: 4,
    parent: 2,
    kind: "text",
    attrs: [],
    children: [],
    text: "Fig. 1",
  },
  "flat-ast": {
    nodes: [
      {
        id: 1,
        parent: -1,
        kind: "svg",
        attrs: [["viewBox", "0 0 100 50"]],
        children: [2],
        text: null,
      },
      {
        id: 2,
        parent: 1,
        kind: "rect",
        attrs: [
          ["x", "1"],
          ["width", "4"],
        ],
        children: [],
        text: null,
      },
    ],
    rootIds: [1],
    diagnostics: [
      {
        level: "warn",
        code: "PARSE_USE_CYCLE",
        message: "use chain contains a cycle",
        nodeId: 2,
      },
    ],
    security: {
      stripped: [{ what: "script", reason: "scripts are never allowed" }],
      warnings: [],
    },
  },
  "app-error": {
    code: "IPC_INVALID_ARG",
    message: "payload is empty",
    detail: { field: "payload" },
  },
  "app-error-minimal": {
    code: "LICENSE_NOT_IMPLEMENTED",
    message: "licensing arrives in M1",
  },
  "ipc-request": {
    encoding: "json",
    transferMode: "inline",
    payload: { value: 7 },
  },
  "ipc-response-ok": { ok: true, data: { value: 7 } },
  "ipc-response-error": {
    ok: false,
    error: { code: "PARSE_INVALID_XML", message: "unclosed tag", detail: { line: 3 } },
  },
  // 防错自检 A: both keys are camelCase-safe today, but the sample is what makes a future
  // `app_name` rename fail on the Rust side instead of silently emptying Help > About.
  "app-info": { name: "Stackits", version: "0.1.0" },
  // 防错自检 C: `null` is a legitimate payload; an empty object and a deep nesting exercise the
  // other two boundaries the echo command has to survive unchanged.
  "echo-args-null": { payload: null },
  "echo-args-nested": {
    payload: { empty: {}, list: [1, 2, 3], deep: { a: { b: { c: [null, true, "x"] } } } },
  },
  "echo-result-null": { payload: null },
  "project-frame-header": {
    manifest: {
      formatVersion: 1,
      documentId: "doc-fixture",
      createdAt: "2026-12-18T00:00:00.000Z",
      appVersion: "0.0.0-test",
      assetCount: 1,
    },
    documentByteLength: 128,
    assets: [{ id: "asset-0", mimeType: "image/png", offset: 128, length: 64 }],
    originalSvg: { id: "original.svg", mimeType: "image/svg+xml", offset: 192, length: 256 },
  },
  "save-frame-meta": {
    path: "C:\\Users\\中文\\实验.stackits",
    header: {
      manifest: {
        formatVersion: 1,
        documentId: "doc-fixture",
        createdAt: "2026-12-18T00:00:00.000Z",
        appVersion: "0.0.0-test",
        assetCount: 1,
      },
      documentByteLength: 128,
      assets: [{ id: "asset-0", mimeType: "image/png", offset: 128, length: 64 }],
      originalSvg: { id: "original.svg", mimeType: "image/svg+xml", offset: 192, length: 256 },
    },
  },
};

/** Load a committed fixture as already-parsed JSON. */
function readFixture(dir: string, name: string): unknown {
  return JSON.parse(readFileSync(join(dir, `${name}.json`), "utf8")) as unknown;
}

/** Write a TS-authored fixture, pretty-printed with two spaces. */
function writeFixture(name: string, value: unknown): void {
  mkdirSync(TS_FIXTURES, { recursive: true });
  writeFileSync(join(TS_FIXTURES, `${name}.json`), `${JSON.stringify(value, null, 2)}\n`, "utf8");
}

// Generate the TS fixtures before any test (including a shuffled one) can read them.
beforeAll(() => {
  for (const [name, value] of Object.entries(TS_SAMPLES)) {
    const schema = FIXTURE_SCHEMAS[name];
    expect(schema, `no schema registered for TS fixture ${name}`).toBeDefined();
    if (schema === undefined) continue;

    const result = schema.safeParse(value);
    expect(
      result.success,
      `${name}: ${JSON.stringify(result.success ? [] : result.error.issues)}`,
    ).toBe(true);
    writeFixture(name, value);
  }
});

describe("Rust → TypeScript contract fixtures", () => {
  const actualFiles = readdirSync(RUST_FIXTURES)
    .filter((file) => file.endsWith(".json"))
    .map((file) => file.slice(0, -5))
    .sort();

  it("has a schema registered for every committed Rust fixture", () => {
    expect(actualFiles).toEqual(Object.keys(FIXTURE_SCHEMAS).sort());
  });

  for (const [name, schema] of Object.entries(FIXTURE_SCHEMAS)) {
    it(`validates ${name}.json`, () => {
      const result = schema.safeParse(readFixture(RUST_FIXTURES, name));
      expect(result.success, result.success ? "" : JSON.stringify(result.error.issues)).toBe(true);
    });
  }
});

describe("TypeScript → Rust contract fixtures", () => {
  it("writes every TypeScript sample and validates it against its own schema first", () => {
    for (const [name, value] of Object.entries(TS_SAMPLES)) {
      const schema = FIXTURE_SCHEMAS[name];
      expect(schema, `no schema registered for TS fixture ${name}`).toBeDefined();
      if (schema === undefined) continue;
      expect(schema.safeParse(value).success, `${name} must satisfy its own schema`).toBe(true);
      writeFixture(name, value);
    }
  });

  it("writes exactly the fixture set the Rust test expects", () => {
    const files = readdirSync(TS_FIXTURES)
      .filter((file) => file.endsWith(".json"))
      .map((file) => file.slice(0, -5))
      .sort();
    expect(files).toEqual(Object.keys(TS_SAMPLES).sort());
  });
});
