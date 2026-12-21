/**
 * Shared scene-candidate traversal (S1-1.1, decision D2).
 *
 * Both the Konva backend and the experimental Pixi backend must compare like with like: the same
 * viewport culling (S0-UI-3), the same nearest-first cap, and the same paint order. This module owns
 * that traversal so a change to one backend cannot silently make a benchmark unfair. It is pure —
 * no drawing-library type, no DOM call, no mutable document state.
 *
 * Architecture rule 2: nothing here names a drawing library. Rule 3: a group contributes paint order
 * and opacity only; every leaf receives one already-composed world matrix.
 */

import type { DocumentModel, Matrix, NodeId, SceneNode } from "@stackits/shared-types";
import { isContainerNode, multiply } from "@stackits/shared-types";

import type { RenderOptions, Viewport } from "./renderer.js";
import { composeWorldTransform, isNodeDrawable } from "./renderer.js";
import {
  MAX_VISIBLE_SHAPES,
  intersects,
  nearestFirst,
  nodeWorldBounds,
  viewportCentre,
  visibleDocRect,
  type Bounds,
  type CullCandidate,
} from "./culling.js";

/** A drawable leaf plus everything a backend needs to flatten it. */
export interface SceneCandidate extends CullCandidate<SceneNode> {
  readonly layerId: string;
  readonly world: Matrix;
  readonly opacity: number;
}

/** Small document-unit expansion so a node on the viewport edge does not pop while panning. */
export const CULL_MARGIN = 16;

/** The selected drawables, in paint order, plus whether the nearest-first cap was applied. */
export interface SceneSelection {
  readonly ordered: readonly SceneCandidate[];
  readonly exceeds: boolean;
}

/** Depth-first in paint order; groups only propagate visibility, never a nested transform. */
function collectCandidates(
  childIds: readonly NodeId[],
  doc: DocumentModel,
  layerId: string,
  layerTransform: Matrix,
  parentOpacity: number,
  options: RenderOptions | undefined,
  visibleRect: Bounds,
  out: SceneCandidate[],
): void {
  for (const id of childIds) {
    const node = doc.nodes[id];
    if (node === undefined) continue;
    if (!isNodeDrawable(node, options, parentOpacity > 0)) continue;
    const opacity = parentOpacity * node.opacity;
    if (isContainerNode(node)) {
      // `<svg>` contributes its own resolved matrix exactly once (ADR 0012); groups keep the
      // parent matrix because their children already store resolved coordinates (rule 3).
      const childTransform =
        node.kind === "svg" ? multiply(layerTransform, node.transform) : layerTransform;
      collectCandidates(
        node.childIds,
        doc,
        layerId,
        childTransform,
        opacity,
        options,
        visibleRect,
        out,
      );
      continue;
    }
    const world = composeWorldTransform([layerTransform, node.transform]);
    const bounds = nodeWorldBounds(node, world);
    if (!intersects(bounds, visibleRect)) continue;
    out.push({ node, order: out.length, bounds, layerId, world, opacity });
  }
}

/**
 * Apply layer filtering, viewport culling and the 5000-nearest cap, then restore paint order.
 *
 * @param doc - The document model (single source of truth).
 * @param viewport - Current viewport; width/height are CSS pixels.
 * @param options - Optional layer filter and hidden-node set.
 * @param margin - Document-unit expansion on every side of the visible rectangle.
 * @returns Paint-ordered candidates and whether the cap was applied.
 */
export function selectSceneCandidates(
  doc: DocumentModel,
  viewport: Viewport,
  options: RenderOptions | undefined,
  margin = CULL_MARGIN,
): SceneSelection {
  const filter = options?.layerFilter ?? null;
  const visibleRect = visibleDocRect(viewport, margin);
  const candidates: SceneCandidate[] = [];
  for (const documentLayer of doc.layers) {
    if (!documentLayer.visible) continue;
    if (filter !== null && !filter.includes(documentLayer.id)) continue;
    collectCandidates(
      documentLayer.childIds,
      doc,
      documentLayer.id,
      documentLayer.transform,
      1,
      options,
      visibleRect,
      candidates,
    );
  }

  const visible = candidates.filter((candidate) => intersects(candidate.bounds, visibleRect));
  const exceeds = visible.length > MAX_VISIBLE_SHAPES;
  if (!exceeds) return { ordered: visible, exceeds };

  const centre = viewportCentre(viewport);
  const selected = nearestFirst(visible, centre.x, centre.y, MAX_VISIBLE_SHAPES);
  // Ranking is for selection only; shapes must be added in paint order for z-order + hit tests.
  return { ordered: [...selected].sort((a, b) => a.order - b.order), exceeds: true };
}
