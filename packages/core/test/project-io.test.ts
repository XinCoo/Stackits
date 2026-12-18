import { describe, expect, it } from "vitest";

import {
  type AssetPayload,
  type CanvasInfo,
  IDENTITY,
  type DocumentModel,
  type NodeId,
  type ProjectFrameHeader,
  type RectNode,
  type SceneNode,
} from "@stackits/shared-types";

import {
  buildFrameHeader,
  createEmptyDocument,
  decodeDocument,
  decodeFrameBuffer,
  deserializeDocument,
  encodeDocument,
  encodeFrameBytes,
  encodeSaveFrame,
  flattenNodeTable,
  hydrateNodeTable,
  ProjectDocumentError,
  serializeDocument,
} from "@stackits/core";

const CANVAS: CanvasInfo = { width: 1920, height: 1080, background: null };
const MANIFEST = {
  formatVersion: 1 as const,
  documentId: "doc-roundtrip",
  createdAt: "2026-12-18T00:00:00.000Z",
  appVersion: "0.0.0-test",
  assetCount: 0,
};

function rect(id: string, index = 0): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10 + index,
    height: 20,
    cornerRadius: 0,
    fill: "#ff0000",
    stroke: null,
  };
}

function withRects(document: DocumentModel, nodes: SceneNode[]): DocumentModel {
  let table = hydrateNodeTable(flattenNodeTable(document.nodes));
  for (const node of nodes) table = table.withNode(node.id, node);
  return { ...document, nodes: table.view };
}

/** Mirror the Rust `encode_frame` return framing so the TS decoder sees the real wire shape. */
function toRustFrame(header: ProjectFrameHeader, body: Uint8Array): ArrayBuffer {
  const json = new TextEncoder().encode(JSON.stringify(header));
  const out = new Uint8Array(4 + json.byteLength + body.byteLength);
  new DataView(out.buffer).setUint32(0, json.byteLength, true);
  out.set(json, 4);
  out.set(body, 4 + json.byteLength);
  return out.buffer;
}

describe("flattenNodeTable / hydrateNodeTable (S0-4.2 AC1, ADR 0009)", () => {
  it("round-trips an empty document to a plain record and back", () => {
    const empty = createEmptyDocument(CANVAS);
    const flat = flattenNodeTable(empty.nodes);
    expect(Object.getPrototypeOf(flat)).toBe(Object.prototype);
    expect(Object.keys(flat)).toHaveLength(0);

    const hydrated = hydrateNodeTable(flat);
    expect(hydrated.size).toBe(0);
    expect(Object.keys(hydrated.view)).toHaveLength(0);
  });

  it("round-trips 200k nodes with every NodeId and structure intact", () => {
    const count = 200_000;
    const nodes: SceneNode[] = Array.from({ length: count }, (_, index) =>
      rect(`n-${index}`, index),
    );
    const document = withRects(createEmptyDocument(CANVAS), nodes);

    const started = performance.now();
    const flat = flattenNodeTable(document.nodes);
    const hydrated = hydrateNodeTable(flat);
    const elapsed = performance.now() - started;

    let mismatches = 0;
    for (let index = 0; index < count; index += 1) {
      const id = `n-${index}`;
      if (hydrated.get(id as NodeId) !== document.nodes[id as NodeId]) mismatches += 1;
    }
    expect(Object.keys(flat)).toHaveLength(count);
    expect(hydrated.size).toBe(count);
    expect(mismatches).toBe(0);
    // Informational only: the hard budget is the benchmark suite, not a CI host's speed.
    expect(elapsed).toBeGreaterThanOrEqual(0);
  }, 30_000);

  it("skips empty and duplicate ids with explicit warnings instead of throwing", () => {
    const payload = {
      schemaVersion: 2 as const,
      id: "doc-dirty",
      name: "Dirty",
      canvas: CANVAS,
      layers: [],
      components: {},
      assets: {},
      nodes: [rect("ok"), { ...rect(""), id: "" as NodeId }, rect("ok")],
    };
    const result = deserializeDocument(payload);
    expect(result.skipped).toEqual(["<empty>", "ok"]);
    expect(Object.keys(result.document.nodes)).toEqual(["ok"]);
  });

  it("rejects an unsupported schemaVersion with a stable code (rule 12)", () => {
    const payload = {
      schemaVersion: 1,
      id: "doc-old",
      name: "Old",
      canvas: CANVAS,
      layers: [],
      components: {},
      assets: {},
      nodes: [],
    };
    expect(() => deserializeDocument(payload as never)).toThrowError(ProjectDocumentError);
    try {
      deserializeDocument(payload as never);
    } catch (error: unknown) {
      expect((error as ProjectDocumentError).code).toBe("PROJECT_VERSION_UNSUPPORTED");
    }
  });
});

describe("raw frame framing (S0-4.2 AC1/AC3)", () => {
  it("encodes the path inside the byte payload so non-ASCII Windows paths survive", () => {
    const document = withRects(createEmptyDocument(CANVAS), [rect("n-1")]);
    const persisted = serializeDocument(document);
    const documentBytes = encodeDocument(persisted);
    const header = buildFrameHeader(
      { ...MANIFEST, documentId: persisted.id },
      documentBytes.byteLength,
      [],
    );
    const path = "C:\\Users\\中文\\文档\\实验.stackits";
    const framed = encodeSaveFrame({
      path,
      header,
      document: documentBytes,
      assets: [],
    });

    const metaLength = new DataView(framed.buffer, framed.byteOffset, framed.byteLength).getUint32(
      0,
      true,
    );
    const meta = JSON.parse(new TextDecoder().decode(framed.subarray(4, 4 + metaLength))) as {
      path: string;
    };
    expect(meta.path).toBe(path);

    const body = framed.slice(4 + metaLength);
    const frameBuffer = toRustFrame(header, body);
    const sliced = decodeFrameBuffer(frameBuffer);
    expect(sliced.header.manifest.formatVersion).toBe(1);
    expect(sliced.header.assets).toHaveLength(0);
    expect(decodeDocument(sliced.document)).toEqual(persisted);
  });

  it("keeps asset and original.svg slices zero-copy views of one buffer", () => {
    const documentBytes = encodeDocument(
      serializeDocument(withRects(createEmptyDocument(CANVAS), [])),
    );
    const assets: AssetPayload[] = [
      { id: "asset-0", mimeType: "image/png", bytes: new Uint8Array([1, 2, 3]) },
      { id: "asset-1", mimeType: "image/png", bytes: new Uint8Array([4, 5]) },
    ];
    const originalSvg = new TextEncoder().encode("<svg/>");
    const header = buildFrameHeader(
      MANIFEST,
      documentBytes.byteLength,
      assets,
      originalSvg.byteLength,
    );
    const body = encodeFrameBytes(header, documentBytes, assets, originalSvg);
    const framed = encodeSaveFrame({
      path: "C:/tmp/a.stackits",
      header,
      document: documentBytes,
      assets,
      originalSvg,
    });

    const prefixLength = new DataView(framed.buffer, framed.byteOffset, 4).getUint32(0, true);
    const frameBuffer = toRustFrame(header, framed.slice(4 + prefixLength));
    const sliced = decodeFrameBuffer(frameBuffer);
    expect(body.byteLength).toBe(
      documentBytes.byteLength +
        assets.reduce((sum, asset) => sum + asset.bytes.byteLength, 0) +
        originalSvg.byteLength,
    );
    expect(sliced.assets.map((asset) => [...asset.bytes])).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
    expect(new TextDecoder().decode(sliced.originalSvg ?? new Uint8Array())).toBe("<svg/>");
    expect(sliced.document.buffer).toBe(frameBuffer);
    expect(sliced.assets[0]?.bytes.buffer).toBe(frameBuffer);
  });

  it("rejects a header whose declared document length disagrees with the payload", () => {
    const documentBytes = encodeDocument(serializeDocument(createEmptyDocument(CANVAS)));
    const header = buildFrameHeader(MANIFEST, documentBytes.byteLength + 1, []);
    expect(() => encodeFrameBytes(header, documentBytes, [])).toThrowError(ProjectDocumentError);
  });
});
