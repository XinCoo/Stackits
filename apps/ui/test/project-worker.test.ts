import { afterEach, describe, expect, it, vi } from "vitest";

import { createEmptyDocument, flattenNodeTable, hydrateNodeTable } from "@stackits/core";
import {
  PROJECT_IO_COMMANDS,
  SaveFrameMetaSchema,
  type NodeId,
  type RectNode,
} from "@stackits/shared-types";
import { resetIpcTransport, setRawIpcTransport } from "@stackits/services";

import {
  encodeInWorker,
  handleProjectEncodeRequest,
  setProjectWorkerFactory,
  type ProjectEncodeRequest,
  type ProjectEncodeResponse,
  type ProjectWorkerHandle,
} from "../src/project-worker.js";
import { saveProjectFile as bridgeSaveProjectFile } from "../src/tauri-bridge.js";

const RECT: RectNode = {
  id: "rect-1" as NodeId,
  kind: "rect",
  parentId: null,
  visible: true,
  locked: false,
  transform: [1, 0, 0, 1, 0, 0],
  opacity: 1,
  width: 10,
  height: 20,
  cornerRadius: 0,
  fill: "#ff0000",
  stroke: null,
};

const MANIFEST = {
  formatVersion: 1 as const,
  documentId: "doc-worker",
  createdAt: "2026-12-18T00:00:00.000Z",
  appVersion: "0.0.0-test",
  assetCount: 0,
};

function request(path = "C:\\Users\\中文\\文档\\实验.stackits"): ProjectEncodeRequest {
  const empty = createEmptyDocument({ width: 800, height: 600, background: null });
  let table = hydrateNodeTable(flattenNodeTable(empty.nodes));
  table = table.withNode(RECT.id, RECT);
  return {
    kind: "encode",
    path,
    document: { ...empty, nodes: Object.values(table.view) },
    manifest: MANIFEST,
    assets: [],
  };
}

afterEach(() => {
  setProjectWorkerFactory(null);
  resetIpcTransport();
});

describe("project worker encoder (S0-4.2 AC1, rule 8)", () => {
  it("builds a framed payload with a non-ASCII path inside the bytes", () => {
    const req = request();
    const response = handleProjectEncodeRequest(req);
    const view = new DataView(
      response.bytes.buffer,
      response.bytes.byteOffset,
      response.bytes.byteLength,
    );
    const metaLength = view.getUint32(0, true);
    const metaJson = new TextDecoder().decode(response.bytes.subarray(4, 4 + metaLength));
    const meta = SaveFrameMetaSchema.parse(JSON.parse(metaJson));

    expect(meta.path).toBe(req.path);
    expect(meta.header.manifest.documentId).toBe(MANIFEST.documentId);
    expect(meta.header.documentByteLength).toBeGreaterThan(0);
    expect(response.bytes.byteLength).toBeGreaterThan(metaLength + 4);
  });

  it("delegates to the injected worker handle instead of encoding inline", async () => {
    let received: ProjectEncodeRequest | undefined;
    const handle: ProjectWorkerHandle = {
      encode: vi.fn(async (req: ProjectEncodeRequest) => {
        received = req;
        const response: ProjectEncodeResponse = {
          kind: "encoded",
          bytes: new Uint8Array([1, 2, 3]),
        };
        return response;
      }),
    };
    setProjectWorkerFactory(() => handle);

    const response = await encodeInWorker(request());
    expect(handle.encode).toHaveBeenCalledOnce();
    expect(received?.kind).toBe("encode");
    expect([...response.bytes]).toEqual([1, 2, 3]);
  });

  it("rejects an unknown request kind (防错自检 E)", () => {
    expect(() =>
      handleProjectEncodeRequest({ ...request(), kind: "decode" } as never),
    ).toThrowError(/unknown project worker request kind/);
  });
});

describe("saveProjectFile transport (S0-4.2 AC2)", () => {
  it("sends one raw byte payload and no JSON envelope", async () => {
    setProjectWorkerFactory(() => ({
      encode: async () => ({ kind: "encoded" as const, bytes: new Uint8Array([9, 8, 7]) }),
    }));
    let commandSeen = "";
    let bodySeen: Uint8Array | undefined;
    let headerSeen: Readonly<Record<string, string>> | undefined;
    setRawIpcTransport(async (command, body, headers) => {
      commandSeen = command;
      bodySeen = body;
      headerSeen = headers;
      return new ArrayBuffer(0);
    });

    await bridgeSaveProjectFile(request());

    expect(commandSeen).toBe(PROJECT_IO_COMMANDS.save);
    expect([...(bodySeen ?? [])]).toEqual([9, 8, 7]);
    expect(headerSeen).toEqual({});
  });

  it("falls back to inline encoding when no worker is bound (Node tests)", async () => {
    setRawIpcTransport(async () => new ArrayBuffer(0));
    await expect(bridgeSaveProjectFile(request())).resolves.toBeUndefined();
  });
});
