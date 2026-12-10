/**
 * Renderer factory.
 *
 * `createRenderer(kind, options)` is the one place that decides *which* drawing library backs the
 * editor. Everything downstream sees {@link Renderer}, so a kind that is not implemented yet fails
 * at a single named call site instead of scattering `if (kind === ...)` through the UI.
 *
 * The backend-injection constructor {@link createRendererForBackend} remains the way the
 * composition root passes in a backend it built itself (the headless backend in tests, a future
 * canvas backend chosen by the shell).
 */

import type { Renderer, Viewport } from "./renderer.js";
import { DefaultRenderer, createRendererForBackend } from "./default-renderer.js";
import { MockRenderer } from "./mock-renderer.js";
import { RendererKindNotImplementedError, UnknownRendererKindError } from "./errors.js";
import { createViewport } from "./viewport.js";

/**
 * Every kind the factory recognises.
 *
 * `konva` is recognised but unimplemented on purpose: the canvas backend arrives in S0-5.2, and
 * having the name reserved here is what keeps the UI from importing Konva "just this once".
 */
export const RENDERER_KINDS = ["konva", "mock"] as const;

/** A recognised renderer kind. */
export type RendererKind = (typeof RENDERER_KINDS)[number];

/** The story that supplies each not-yet-implemented kind. */
const PLANNED_IN: Readonly<Record<string, string>> = { konva: "S0-5.2" };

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
 * @param kind - `"konva"` or `"mock"`.
 * @param options - Initial viewport, or width/height shorthand.
 * @returns A renderer façade; never `null`.
 * @throws UnknownRendererKindError - `kind` is not in {@link RENDERER_KINDS}.
 * @throws RendererKindNotImplementedError - `kind` is valid but its backend does not exist yet.
 */
export function createRenderer(
  kind: RendererKind | (string & {}),
  options: CreateRendererOptions = {},
): Renderer {
  const viewport = options.viewport ?? createViewport(options.width ?? 800, options.height ?? 600);

  switch (kind) {
    case "mock":
      return new MockRenderer({ viewport });
    case "konva": {
      // The registry knows the name; the implementation is a later story. Throwing a *different*
      // error from the unknown-kind case is what tells a developer "not yet" rather than "typo".
      throw new RendererKindNotImplementedError("konva", PLANNED_IN["konva"] ?? "a later story");
    }
    default: {
      throw new UnknownRendererKindError(String(kind), RENDERER_KINDS);
    }
  }
}

/** Re-exported so a caller can build a façade around a backend it owns. */
export { createRendererForBackend, DefaultRenderer };
