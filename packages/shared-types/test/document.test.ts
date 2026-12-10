import { describe, expect, it } from "vitest";

import type {
  ComponentDefinition,
  ComponentNode,
  DocumentModel,
  EllipseNode,
  GroupNode,
  ImageNode,
  Layer,
  LineNode,
  NodeId,
  PathNode,
  RectNode,
  SceneNode,
  StrokeStyle,
  TextNode,
  Unit,
} from "@stackits/shared-types";
import {
  applyNodeStyle,
  DEFAULT_UNIT,
  DOCUMENT_SCHEMA_VERSION,
  IDENTITY,
  isNodeOfKind,
  nodeStyleOf,
  UNIT_TO_POINTS,
} from "@stackits/shared-types";

function id(value: string): NodeId {
  return value as NodeId;
}

const BASE = {
  visible: true,
  locked: false,
  transform: IDENTITY,
  opacity: 1,
} as const;

const RUBRIC: PathNode = {
  ...BASE,
  id: id("node-path"),
  kind: "path",
  parentId: id("node-group"),
  name: "Axis line",
  d: "M0 0L10 10",
  originalD: "M0 0 L 10 10",
  fill: "none",
  stroke: {
    paint: "#111111",
    width: 0.75,
    linecap: "round",
    linejoin: "round",
    dashArray: [3, 2],
  },
  fillRule: "evenodd",
  simplification: {
    algorithm: "rdp",
    params: { tolerance: 0.1 },
    simplifiedD: "M0 0L10 10",
    tolerance: 0.1,
  },
};

const BAR: RectNode = {
  ...BASE,
  id: id("node-rect"),
  kind: "rect",
  parentId: id("node-group"),
  width: 40,
  height: 12,
  cornerRadius: 2,
  fill: "#3366cc",
  stroke: null,
};

const POINT_MARKER: EllipseNode = {
  ...BASE,
  id: id("node-ellipse"),
  kind: "ellipse",
  parentId: id("node-group-inner"),
  radiusX: 3,
  radiusY: 3,
  fill: "#cc3366",
  stroke: null,
};

const ERROR_BAR: LineNode = {
  ...BASE,
  id: id("node-line"),
  kind: "line",
  parentId: id("node-group-inner"),
  x: 0,
  y: 4,
  x2: 40,
  y2: 4,
  stroke: { paint: "#000000", width: 0.5, linecap: "butt", linejoin: "miter", dashArray: [] },
};

const LABEL: TextNode = {
  ...BASE,
  id: id("node-text"),
  kind: "text",
  parentId: id("node-group"),
  text: "Expression (a.u.)",
  fontFamily: "Inter",
  fontSize: 8,
  fontWeight: 600,
  italic: false,
  align: "center",
  formula: null,
  fill: "#000000",
};

const FORMULA: TextNode = {
  ...BASE,
  id: id("node-formula"),
  kind: "text",
  parentId: id("node-group"),
  text: "c = a / b",
  fontFamily: "KaTeX_Main",
  fontSize: 9,
  fontWeight: 400,
  italic: true,
  align: "left",
  formula: "c = \\frac{a}{b}",
  fill: "#000000",
};

const PANEL: ImageNode = {
  ...BASE,
  id: id("node-image"),
  kind: "image",
  parentId: id("node-group"),
  assetId: "sha256-abc",
  width: 120,
  height: 80,
};

const LEGEND: ComponentNode = {
  ...BASE,
  id: id("node-component"),
  kind: "component",
  parentId: id("node-group"),
  componentId: "legend-def",
  width: 60,
  height: 24,
  overrides: { title: "Treatment A" },
};

const INNER: GroupNode = {
  ...BASE,
  id: id("node-group-inner"),
  kind: "group",
  parentId: id("node-group"),
  childIds: [id("node-ellipse"), id("node-line")],
};

const PANEL_GROUP: GroupNode = {
  ...BASE,
  id: id("node-group"),
  kind: "group",
  name: "Panel A",
  parentId: null,
  childIds: [
    id("node-path"),
    id("node-rect"),
    id("node-group-inner"),
    id("node-text"),
    id("node-formula"),
    id("node-image"),
    id("node-component"),
  ],
};

/** Every SceneNode subtype the document model can currently hold, in one tree. */
const ALL_NODES: readonly SceneNode[] = [
  RUBRIC,
  BAR,
  POINT_MARKER,
  ERROR_BAR,
  LABEL,
  FORMULA,
  PANEL,
  LEGEND,
  INNER,
  PANEL_GROUP,
];

const LEGEND_DEFINITION: ComponentDefinition = {
  id: "legend-def",
  name: "Legend",
  rootIds: [id("node-rect"), id("node-text")],
  slots: ["title"],
};

const FIGURE_LAYER: Layer = {
  id: "layer-figure",
  name: "Figure",
  visible: true,
  locked: false,
  transform: IDENTITY,
  childIds: [id("node-group")],
};

const GUIDE_LAYER: Layer = {
  id: "layer-guides",
  name: "Guides",
  visible: false,
  locked: true,
  transform: IDENTITY,
  childIds: [],
};

/**
 * The compilation witness for AC4.
 *
 * This value is the whole point of the file: if a `SceneNode` variant gained a required field, or a
 * union member were dropped from `SceneNode`, this literal would stop compiling. The tests below
 * then assert the same facts at runtime so the sample cannot rot into an unchecked blob.
 */
const SAMPLE_DOCUMENT: DocumentModel = {
  schemaVersion: DOCUMENT_SCHEMA_VERSION,
  id: "doc-sample",
  name: "All node kinds",
  canvas: { width: 180, height: 120, background: "#ffffff", unit: "mm" },
  layers: [FIGURE_LAYER, GUIDE_LAYER],
  // The tree is expressed twice on purpose: the table holds every node once, and each parent's
  // `childIds` carries the paint order. A test that only walked `childIds` would pass while the
  // table held nothing, so both halves are asserted below.
  nodes: {
    [id("node-path")]: RUBRIC,
    [id("node-rect")]: BAR,
    [id("node-ellipse")]: POINT_MARKER,
    [id("node-line")]: ERROR_BAR,
    [id("node-text")]: LABEL,
    [id("node-formula")]: FORMULA,
    [id("node-image")]: PANEL,
    [id("node-component")]: LEGEND,
    [id("node-group-inner")]: INNER,
    [id("node-group")]: PANEL_GROUP,
  },
  components: { "legend-def": LEGEND_DEFINITION },
  assets: {
    "sha256-abc": {
      id: "sha256-abc",
      mimeType: "image/png",
      byteLength: 2048,
      ref: "assets/sha256-abc.png",
    },
  },
  provenance: {
    sourceHash: "0".repeat(64),
    fileName: "figure.svg",
    importedAt: "2026-01-01T00:00:00.000Z",
    originalBytesRef: "original/figure.svg",
    warnings: [
      {
        code: "script-removed",
        detail: "1 <script> element removed",
        location: "#layer1 > g:nth-child(2) > script[3]",
      },
    ],
  },
};

/**
 * Walk the flat document: ids come from `childIds`, the nodes themselves from the table.
 *
 * Deliberately local to this test rather than imported from `@stackits/core`: this package must not
 * depend on core (dependency rule), and the point of the sample is to prove the *contract* works on
 * its own, not to re-test the module under test.
 */
function walkFlat(doc: DocumentModel, layerIndex: number): SceneNode[] {
  const layer = doc.layers[layerIndex];
  if (layer === undefined) return [];
  const out: SceneNode[] = [];
  const visit = (ids: readonly NodeId[]): void => {
    for (const childId of ids) {
      const node = doc.nodes[childId];
      if (node === undefined) continue;
      out.push(node);
      if (node.kind === "group") visit(node.childIds);
    }
  };
  visit(layer.childIds);
  return out;
}

describe("document/model sample", () => {
  it("carries the schema version constant", () => {
    expect(SAMPLE_DOCUMENT.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(DOCUMENT_SCHEMA_VERSION).toBe(2);
  });

  it("stores every node in the table, keyed by its own id", () => {
    for (const node of ALL_NODES) {
      expect(SAMPLE_DOCUMENT.nodes[node.id]?.id).toBe(node.id);
    }
    expect(Object.keys(SAMPLE_DOCUMENT.nodes)).toHaveLength(ALL_NODES.length);
  });

  it("reaches every node from a layer through childIds", () => {
    const ids = new Set(walkFlat(SAMPLE_DOCUMENT, 0).map((node) => node.id));
    for (const node of ALL_NODES) {
      expect(ids.has(node.id)).toBe(true);
    }
  });

  it("holds a definition for every component instance", () => {
    for (const node of walkFlat(SAMPLE_DOCUMENT, 0)) {
      if (node.kind !== "component") continue;
      expect(SAMPLE_DOCUMENT.components[node.componentId]).toBeDefined();
    }
  });

  it("holds an asset entry for every image node", () => {
    for (const node of walkFlat(SAMPLE_DOCUMENT, 0)) {
      if (node.kind !== "image") continue;
      expect(SAMPLE_DOCUMENT.assets[node.assetId]).toBeDefined();
    }
  });

  it("keeps the original path data next to the simplified data", () => {
    expect(RUBRIC.originalD).toBe("M0 0 L 10 10");
    expect(RUBRIC.simplification?.simplifiedD).toBe(RUBRIC.d);
  });

  it("stores a formula as TeX source, not as rendered output", () => {
    expect(FORMULA.formula).toBe("c = \\frac{a}{b}");
    expect(FORMULA.text).not.toContain("frac");
  });

  it("treats a hidden layer as a document fact", () => {
    const guides = SAMPLE_DOCUMENT.layers.find((layer) => layer.id === "layer-guides");
    expect(guides?.visible).toBe(false);
    expect(guides?.locked).toBe(true);
  });
});

describe("document/units", () => {
  it("defaults to points", () => {
    expect(DEFAULT_UNIT).toBe("pt");
  });

  it("maps the print units onto points", () => {
    expect(UNIT_TO_POINTS.pt).toBe(1);
    expect(UNIT_TO_POINTS.in).toBe(72);
    expect(UNIT_TO_POINTS.px).toBe(0.75);
    expect(UNIT_TO_POINTS.mm).toBeCloseTo(2.8346457, 6);
    expect(UNIT_TO_POINTS.cm).toBeCloseTo(28.3464567, 6);
  });

  it("covers every convertible unit", () => {
    const units: readonly Exclude<Unit, "user">[] = ["pt", "px", "mm", "cm", "in"];
    for (const unit of units) {
      expect(UNIT_TO_POINTS[unit]).toBeGreaterThan(0);
    }
  });
});

describe("document/isNodeOfKind", () => {
  it("narrows a path", () => {
    const node: SceneNode = RUBRIC;
    expect(isNodeOfKind(node, "path")).toBe(true);
    if (!isNodeOfKind(node, "path")) return;
    expect(node.originalD).toBe("M0 0 L 10 10");
  });

  it("rejects a kind the node is not", () => {
    expect(isNodeOfKind(BAR, "ellipse")).toBe(false);
  });

  it("distinguishes a group from a leaf", () => {
    expect(isNodeOfKind(PANEL_GROUP, "group")).toBe(true);
    expect(isNodeOfKind(RUBRIC, "group")).toBe(false);
  });

  it("recognises a component instance", () => {
    expect(isNodeOfKind(LEGEND, "component")).toBe(true);
  });
});

describe("document/nodeStyleOf", () => {
  it("reports the fill of a filled node", () => {
    expect(nodeStyleOf(BAR).fill).toBe("#3366cc");
  });

  it("reports none for a line, which has no fill", () => {
    expect(nodeStyleOf(ERROR_BAR).fill).toBe("none");
  });

  it("reports none for an image", () => {
    expect(nodeStyleOf(PANEL).fill).toBe("none");
  });

  it("reports the stroke of a stroked node", () => {
    expect(nodeStyleOf(ERROR_BAR).stroke?.width).toBe(0.5);
  });

  it("reports a null stroke when the node has none", () => {
    expect(nodeStyleOf(BAR).stroke).toBeNull();
  });

  it("defaults an absent blend mode to normal", () => {
    expect(nodeStyleOf(BAR).blendMode).toBe("normal");
  });

  it("reports an explicit blend mode", () => {
    expect(nodeStyleOf({ ...BAR, blendMode: "multiply" }).blendMode).toBe("multiply");
  });
});

describe("document/applyNodeStyle", () => {
  it("writes fill and stroke onto a rect", () => {
    const stroke: StrokeStyle = {
      paint: "#ffffff",
      width: 2,
      linecap: "butt",
      linejoin: "miter",
      dashArray: [],
    };
    const updated = applyNodeStyle(BAR, { ...nodeStyleOf(BAR), fill: "#00ff00", stroke });
    expect(updated.kind).toBe("rect");
    if (updated.kind !== "rect") return;
    expect(updated.fill).toBe("#00ff00");
    expect(updated.stroke?.paint).toBe("#ffffff");
  });

  it("ignores fill on a line rather than corrupting it", () => {
    // A line has no fill in the model, so the shared control set can ask for one and the write is
    // simply dropped. The check is that the node is still a line with its stroke intact — not deep
    // equality, because the shared facets (blend mode) are normalised on every write.
    const updated = applyNodeStyle(ERROR_BAR, { ...nodeStyleOf(ERROR_BAR), fill: "#ff0000" });
    expect(updated.kind).toBe("line");
    if (updated.kind !== "line") return;
    expect("fill" in updated).toBe(false);
    expect(updated.stroke).toEqual(ERROR_BAR.stroke);
    expect(updated.x2).toBe(ERROR_BAR.x2);
  });

  it("writes stroke onto a line", () => {
    const stroke: StrokeStyle = {
      paint: "#123456",
      width: 1,
      linecap: "round",
      linejoin: "round",
      dashArray: [],
    };
    const updated = applyNodeStyle(ERROR_BAR, { ...nodeStyleOf(ERROR_BAR), stroke });
    expect(updated.kind).toBe("line");
    if (updated.kind !== "line") return;
    expect(updated.stroke?.paint).toBe("#123456");
  });

  it("writes fill onto text", () => {
    const updated = applyNodeStyle(LABEL, { ...nodeStyleOf(LABEL), fill: "#abcdef" });
    expect(updated.kind).toBe("text");
    if (updated.kind !== "text") return;
    expect(updated.fill).toBe("#abcdef");
  });

  it("writes the shared facets on every kind", () => {
    const style = { ...nodeStyleOf(BAR), opacity: 0.5, visible: false, locked: true };
    for (const node of [BAR, RUBRIC, POINT_MARKER, ERROR_BAR, LABEL, PANEL, LEGEND, PANEL_GROUP]) {
      const updated = applyNodeStyle(node, style);
      expect(updated.opacity).toBe(0.5);
      expect(updated.visible).toBe(false);
      expect(updated.locked).toBe(true);
    }
  });

  it("keeps the discriminator of a group", () => {
    const updated = applyNodeStyle(PANEL_GROUP, nodeStyleOf(PANEL_GROUP));
    expect(updated.kind).toBe("group");
    if (updated.kind !== "group") return;
    expect(updated.childIds).toEqual(PANEL_GROUP.childIds);
  });

  it("does not mutate the input node", () => {
    applyNodeStyle(BAR, { ...nodeStyleOf(BAR), opacity: 0.25 });
    expect(BAR.opacity).toBe(1);
  });
});
