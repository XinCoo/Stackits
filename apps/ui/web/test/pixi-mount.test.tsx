/**
 * S1-1.3 default-engine composition root (jsdom).
 *
 * The shell now boots through `createRendererAsync("pixi")` by default. The real
 * PixiJS v8 `Application` needs a WebGL canvas, which jsdom does not provide, so
 * we replace only the async factory with a recording stub that returns the
 * package's own `MockRenderer`. Two facts are pinned:
 *
 * 1. with no injection props the shell calls the default async factory with
 *    `"pixi"` — the new default engine is really on the boot path;
 * 2. a React 18 StrictMode mount/unmount/remount cycle leaves exactly one
 *    renderer mounted (the in-flight session from the torn-down effect is
 *    disposed, never published).
 *
 * The drawing-library type never appears in an assertion: the shell speaks
 * only to the `Renderer` façade (hard rule 2).
 */
import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";
import type * as RendererModule from "@stackits/renderer";

import { THEME_ATTRIBUTE } from "@stackits/ui";

import { App } from "../App.js";

/** Cross the vi.mock hoist boundary: the factory pushes into these arrays. */
const state = vi.hoisted(() => ({
  kinds: [] as string[],
  renderers: [] as Array<{ isMounted(): boolean; countOf(method: string): number }>,
}));

vi.mock("@stackits/renderer", async (importOriginal) => {
  const actual = await importOriginal<typeof RendererModule>();
  return {
    ...actual,
    createRendererAsync: vi.fn((kind: string) => {
      state.kinds.push(kind);
      const renderer = new actual.MockRenderer();
      state.renderers.push(renderer);
      return Promise.resolve(renderer);
    }),
  };
});

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});

beforeEach(() => {
  window.localStorage.clear();
  state.kinds.length = 0;
  state.renderers.length = 0;
  vi.stubGlobal("ResizeObserver", undefined);
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  );
});

describe("Pixi default engine composition root", () => {
  it("boots the async factory with 'pixi' and mounts one façade", async () => {
    render(<App />);

    await waitFor(() => {
      expect(state.renderers.some((renderer) => renderer.isMounted())).toBe(true);
    });
    expect(state.kinds).toContain("pixi");
    expect(document.querySelectorAll("#stackits-canvas")).toHaveLength(1);
  });

  it("leaves exactly one mounted façade after a StrictMode cycle", async () => {
    render(
      <StrictMode>
        <App />
      </StrictMode>,
    );

    // StrictMode runs the effect twice; the first async session is cancelled
    // and unmounted, so only the second remains mounted at steady state.
    await waitFor(() => {
      expect(state.renderers.filter((renderer) => renderer.isMounted())).toHaveLength(1);
    });
    expect(state.kinds.every((kind) => kind === "pixi")).toBe(true);
    expect(state.renderers.filter((renderer) => renderer.isMounted())).toHaveLength(1);
  });
});
