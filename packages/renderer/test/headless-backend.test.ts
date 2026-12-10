import { describe, expect, it } from "vitest";

import { HeadlessBackend } from "@stackits/renderer";
import type {
  Document,
  GroupNode,
  Layer,
  Node,
  NodeId,
  RectNode,
  SceneNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

let sequence = 0;
function nodeId(): NodeId {
  sequence += 1;
  return `node_render_${String(sequence)}` as NodeId;
}

/**
 * Nodes created by the helpers below, so `document()` can put them in the table.
 *
 * Schema v2 splits a node's existence (`DocumentModel.nodes`) from its position (the parent's
 * `childIds`), so a fixture builder has to write both. Collecting them here keeps each test's body
 * unchanged: it still just says "a layer with these two rects".
 */
const created = new Map<string, SceneNode>();

function rect(overrides: Partial<RectNode> = {}): RectNode {
  const node: RectNode = {
    id: nodeId(),
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function group(children: readonly SceneNode[], overrides: Partial<GroupNode> = {}): GroupNode {
  const node: GroupNode = {
    id: nodeId(),
    kind: "group",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    childIds: adopt(nodeId(), children),
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

/**
 * Record `children` as belonging to `parentId` and hand back their ids.
 *
 * Schema v2 states a node's parent twice — `parentId` on the node, membership in the parent's
 * `childIds` — and a fixture that sets only one of them describes a document that cannot exist.
 * Doing both here means every test body just names its children.
 */
function adopt(parentId: NodeId, children: readonly SceneNode[]): NodeId[] {
  return children.map((child) => {
    created.set(child.id, { ...child, parentId });
    return child.id;
  });
}

function layer(children: readonly SceneNode[], overrides: Partial<Layer> = {}): Layer {
  sequence += 1;
  const id = `layer_render_${String(sequence)}` as NodeId;
  return {
    id,
    name: `Layer ${String(sequence)}`,
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: adopt(id, children),
    ...overrides,
  };
}

function document(layers: readonly Layer[]): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_render",
    name: "Render fixture",
    canvas: { width: 100, height: 100, background: null },
    layers,
    nodes: Object.fromEntries(created) as Document["nodes"],
    components: {},
    assets: {},
  };
}
const viewport = { width: 800, height: 600, zoom: 1, origin: { x: 0, y: 0 }, devicePixelRatio: 1 };

describe("HeadlessBackend", () => {
  it("records one draw call per visible node, in paint order", () => {
    const first = rect();
    const second = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([first, second])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([first.id, second.id]);
    expect(backend.recordedCalls().map((call) => call.kind)).toEqual(["rect", "rect"]);
  });

  it("recurses into groups and records the group itself", () => {
    const child = rect();
    const parent = group([child]);
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([parent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([parent.id, child.id]);
  });

  it("multiplies opacity down the tree", () => {
    const child = rect({ opacity: 0.5 });
    const parent = group([child], { opacity: 0.5 });
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([parent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.resolvedOpacity)).toEqual([0.5, 0.25]);
  });

  it("skips invisible layers", () => {
    const visible = rect();
    const hidden = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([visible]), layer([hidden], { visible: false })]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([visible.id]);
  });

  it("honours an explicit layer filter", () => {
    const a = rect();
    const b = rect();
    const keep = layer([a]);
    const drop = layer([b]);
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([keep, drop]), viewport, { layerFilter: [keep.id] });

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([a.id]);
  });

  it("skips hidden nodes and fully transparent nodes", () => {
    const shown = rect();
    const invisible = rect({ visible: false });
    const transparent = rect({ opacity: 0 });
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([shown, invisible, transparent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([shown.id]);
  });

  it("skips nodes listed in hiddenNodeIds", () => {
    const shown = rect();
    const suppressed = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([shown, suppressed])]), viewport, {
      hiddenNodeIds: new Set([suppressed.id]),
    });

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([shown.id]);
  });

  it("clears recorded calls on unmount and refuses to render afterwards", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([rect()])]), viewport);
    expect(backend.recordedCalls()).not.toHaveLength(0);

    backend.unmount();

    expect(backend.recordedCalls()).toHaveLength(0);
    expect(() => backend.render(document([]), viewport)).toThrowError(/mount/i);
  });

  it("refuses to mount without a host element id", () => {
    const backend = new HeadlessBackend();
    expect(() => backend.mount("")).toThrowError(/host element id/);
  });

  it("replaces the recorded calls on each render instead of appending", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([rect(), rect()])]), viewport);
    backend.render(document([layer([rect()])]), viewport);
    expect(backend.recordedCalls()).toHaveLength(1);
  });

  it("maps coordinates between screen and document space", () => {
    const backend = new HeadlessBackend();
    const zoomed = { ...viewport, zoom: 2, origin: { x: -10, y: 5 } };

    expect(backend.documentToScreen({ x: 20, y: 25 }, zoomed)).toEqual({ x: 60, y: 40 });
    expect(backend.screenToDocument({ x: 60, y: 40 }, zoomed)).toEqual({ x: 20, y: 25 });
  });

  it("round-trips a coordinate through both mappings", () => {
    const backend = new HeadlessBackend();
    const zoomed = { ...viewport, zoom: 1.5, origin: { x: 12, y: -3 } };
    const point = { x: 7.5, y: 42.25 };
    expect(backend.screenToDocument(backend.documentToScreen(point, zoomed), zoomed)).toEqual(
      point,
    );
  });

  it("returns no hits because hit-testing is backend-owned", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    expect(backend.hitTest(document([layer([rect()])]), { x: 0, y: 0 }, 4)).toEqual([]);
  });

  it("reports that raster export is unsupported", async () => {
    const backend = new HeadlessBackend();
    backend.mount("host");

    await expect(
      backend.toRaster({ mimeType: "image/png", quality: 1, pixelRatio: 1 }),
    ).rejects.toThrowError(/raster export/);
  });

  it("advertises capabilities that reflect a DOM-free backend", () => {
    const backend = new HeadlessBackend();
    expect(backend.capabilities.supportsRasterExport).toBe(false);
    expect(backend.capabilities.supportsImages).toBe(false);
    expect(backend.capabilities.offMainThread).toBe(false);
  });

  it("does not apply node transforms to its coordinate mapping", () => {
    const moved: Node = rect({ transform: fromTranslation(100, 100) });
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([moved])]), viewport);
    // World transforms are the renderer's business; the backend only reports what to draw.
    expect(backend.recordedCalls()).toHaveLength(1);
  });
});
