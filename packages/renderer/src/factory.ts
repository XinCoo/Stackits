/**
 * Renderer factory.
 *
 * `createRenderer(kind, options)` is the one place that decides *which* drawing library backs the
 * editor. Everything downstream sees {@link Renderer}, so Konva is constructed here and nowhere
 * else in the UI.
 *
 * The backend-injection constructor {@link createRendererForBackend} remains the way the
 * composition root passes in a backend it built itself (the headless backend in tests, the Konva
 * backend chosen by the shell in production).
 */

import type { Renderer, Viewport } from "./renderer.js";
import { DefaultRenderer, createRendererForBackend } from "./default-renderer.js";
import { MockRenderer } from "./mock-renderer.js";
import { AsyncRendererKindError, UnknownRendererKindError } from "./errors.js";
import { KonvaBackend } from "./konva-backend.js";
import { PixiBackend } from "./pixi-backend.js";
import { createViewport } from "./viewport.js";

/** Every kind the factory recognises. `pixi` is the S1-1.1 spike and needs the async factory. */
export const RENDERER_KINDS = ["konva", "mock", "pixi"] as const;

/** A recognised renderer kind. */
export type RendererKind = (typeof RENDERER_KINDS)[number];

/** Options for {@link createRenderer}. */
export interface CreateRendererOptions {
  /** Initial viewport; defaults to a 1:1, 800×600 view. */
  readonly viewport?: Viewport;
  /** Optional width/height shorthand used only when `viewport` is absent. */
  readonly width?: number;
  readonly height?: number;
}

/**
 * Type guard for {@link RendererKind}.
 *
 * Takes `unknown` so that a value arriving from a settings file or a query string can be narrowed
 * without an `as` cast — the project rule forbids `any`, and this is the idiomatic replacement.
 *
 * @param value - Candidate kind.
 * @returns `true` when `value` is one of {@link RENDERER_KINDS}.
 */
export function isRendererKind(value: unknown): value is RendererKind {
  return typeof value === "string" && (RENDERER_KINDS as readonly string[]).includes(value);
}

/**
 * Build a renderer by kind.
 *
 * @param kind - `"konva"`, `"mock"`, or `"pixi"` (the last one throws; use the async factory).
 * @param options - Initial viewport, or width/height shorthand.
 * @returns A renderer façade; never `null`.
 * @throws UnknownRendererKindError - `kind` is not in {@link RENDERER_KINDS}.
 */
export function createRenderer(
  kind: RendererKind | (string & {}),
  options: CreateRendererOptions = {},
): Renderer {
  const viewport = options.viewport ?? createViewport(options.width ?? 800, options.height ?? 600);

  switch (kind) {
    case "mock":
      return new MockRenderer({ viewport });
    case "konva":
      // Decision A (ADR 0011): this is the only production call site that constructs the Konva
      // backend. The validated viewport is reused verbatim so a caller-supplied origin is kept.
      return new DefaultRenderer(KonvaBackend.create(), viewport);
    case "pixi":
      // PixiJS v8 initialises its WebGL context asynchronously; the synchronous factory cannot
      // return a mounted-ready backend, so it fails loudly instead of returning a half-built one.
      throw new AsyncRendererKindError("pixi");
    default: {
      throw new UnknownRendererKindError(String(kind), RENDERER_KINDS);
    }
  }
}

/**
 * Build a renderer by kind, awaiting any asynchronous backend initialisation.
 *
 * `konva` and `mock` are synchronous and delegate straight to {@link createRenderer}; `pixi`
 * awaits `PixiBackend.create()` (S1-1.1 decision D1). The returned façade still speaks only in
 * ids, matrices and `Uint8Array`, so callers never see a drawing-library type.
 *
 * @param kind - A recognised renderer kind.
 * @param options - Initial viewport, or width/height shorthand.
 * @returns A ready renderer façade.
 * @throws UnknownRendererKindError - `kind` is not in {@link RENDERER_KINDS}.
 */
export async function createRendererAsync(
  kind: RendererKind | (string & {}),
  options: CreateRendererOptions = {},
): Promise<Renderer> {
  const viewport = options.viewport ?? createViewport(options.width ?? 800, options.height ?? 600);
  switch (kind) {
    case "pixi": {
      const backend = await PixiBackend.create();
      return new DefaultRenderer(backend, viewport);
    }
    case "mock":
    case "konva":
      return createRenderer(kind, options);
    default:
      throw new UnknownRendererKindError(String(kind), RENDERER_KINDS);
  }
}

/** Re-exported so a caller can build a façade around a backend it owns. */
export { createRendererForBackend, DefaultRenderer };
