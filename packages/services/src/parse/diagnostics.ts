/**
 * Structural validation of a `FlatAst` before it becomes a document (S0-6.2, D3).
 *
 * A malformed AST is *document content*, not a function failure: it is reported through
 * `Diagnostic` with a stable error code (architecture rule H), never thrown as an `AppError`.
 * Callers branch on `code` only — the `message` is for humans and must never be parsed (rule 12).
 *
 * The checks here are intentionally limited to facts the flat tree can prove on its own: duplicate
 * node ids, dangling/cyclic parents, and missing required geometry fields. SVG/policy warnings
 * already live in `FlatAst.diagnostics` and are merged by the pipeline.
 */

import { ERROR_CODES } from "@stackits/shared-types";
import type { Diagnostic, FlatAst, FlatNode } from "@stackits/shared-types";

/** Required attributes for the node kinds the document model can represent directly. */
const REQUIRED_ATTRIBUTES: Readonly<Record<string, readonly string[]>> = {
  path: ["d"],
  rect: ["width", "height"],
  ellipse: ["rx", "ry"],
  circle: ["r"],
  line: ["x1", "y1", "x2", "y2"],
};

/**
 * Look up an attribute without normalising its spelling.
 *
 * 防错自检 A: the stored tuple key is the original SVG attribute name (`viewBox`, `xlink:href`,
 * `preserveAspectRatio`). Matching is case-sensitive on purpose — silently lowercasing here would
 * make `<rect WIDTH="1">` pass while the renderer reads `width`.
 */
export function attributeOf(node: FlatNode, name: string): string | undefined {
  const found = node.attrs.find(([key]) => key === name);
  return found?.[1];
}

/**
 * Collect every structural problem in one AST.
 *
 * @param ast - Parsed flat tree; not mutated.
 * @returns Diagnostics with stable `PARSE_*` codes, in node order.
 */
export function collectStructuralDiagnostics(ast: FlatAst): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];
  const ids = new Set<number>();
  const byId = new Map<number, FlatNode>();
  const seen = new Set<string>();

  const report = (node: FlatNode, code: string, message: string): void => {
    const key = `${node.id}:${code}`;
    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push({
      level: "error",
      code,
      message,
      nodeId: node.id,
    });
  };

  for (const node of ast.nodes) {
    if (ids.has(node.id)) {
      report(node, ERROR_CODES.PARSE_DUPLICATE_ID, `duplicate node id ${node.id}`);
    } else {
      ids.add(node.id);
      byId.set(node.id, node);
    }
  }

  for (const node of ast.nodes) {
    if (node.parent >= 0 && !ids.has(node.parent)) {
      report(node, ERROR_CODES.PARSE_INVALID_PARENT, `parent ${node.parent} does not exist`);
    }
    for (const child of node.children) {
      if (!ids.has(child)) {
        report(node, ERROR_CODES.PARSE_INVALID_PARENT, `child ${child} does not exist`);
      }
    }

    // A parent chain longer than the node count must revisit a node; walking with a bounded
    // step count also terminates on already-dangling parents without a second pass.
    const visited = new Set<number>([node.id]);
    let cursor = node.parent;
    let steps = 0;
    while (cursor >= 0 && steps <= ast.nodes.length) {
      if (visited.has(cursor)) {
        report(node, ERROR_CODES.PARSE_INVALID_PARENT, `cyclic parent chain at node ${cursor}`);
        break;
      }
      visited.add(cursor);
      cursor = byId.get(cursor)?.parent ?? -1;
      steps += 1;
    }

    const required = REQUIRED_ATTRIBUTES[node.kind.toLowerCase()];
    if (required !== undefined) {
      const missing = required.filter((name) => {
        const value = attributeOf(node, name);
        return value === undefined || value.trim().length === 0;
      });
      if (missing.length > 0) {
        report(
          node,
          ERROR_CODES.PARSE_MISSING_FIELD,
          `required attribute(s) missing: ${missing.join(", ")}`,
        );
      }
    }
  }

  return diagnostics;
}
