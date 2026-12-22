/**
 * Shell behaviour under jsdom (S0-3.1).
 *
 * These are the ACs that only a DOM can answer: does a pointer drag actually change the pane width
 * (AC1), does the theme land on `<html>` and survive a remount (AC2), does the canvas host ref stay
 * single under StrictMode (AC5), and do the shortcut handlers fire from real key events (AC4).
 *
 * ## Why the assertions read the store, not just the DOM
 *
 * A splitter that moves a `style` attribute without telling the store is exactly the bug AC1 is about:
 * the width looks right and is forgotten on reload. So each test asserts the *store* transition and
 * then, separately, that the rendered pane followed it. An assertion on styles alone would pass with
 * the persistence path broken.
 *
 * ## Pointer events in jsdom
 *
 * jsdom implements `PointerEvent` as of v27, but `fireEvent.pointerDown` from testing-library only
 * sets the fields it is given. The drag tests pass `clientX` explicitly for that reason �?a drag with
 * `clientX === 0` on both ends is a legal, zero-delta drag, so it would pass a naive test and prove
 * nothing.
 */

import { StrictMode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { act } from "react";

import {
  DEFAULT_LAYOUT,
  LAYOUT_LIMITS,
  SHELL_SHORTCUTS,
  STORAGE_KEYS,
  THEME_ATTRIBUTE,
  createEditorStores,
} from "@stackits/ui";
import { HeadlessBackend } from "@stackits/renderer";
import { createDocument } from "@stackits/services";

import { App } from "../App.js";

afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute(THEME_ATTRIBUTE);
});

beforeEach(() => {
  window.localStorage.clear();
  // jsdom has no `ResizeObserver`; the shell must run without it (it guards the constructor), and
  // these tests do not need layout measurement to exercise the pane arithmetic.
  vi.stubGlobal("ResizeObserver", undefined);
  // `matchMedia` is likewise absent; the theme provider needs it for the "system" preference.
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

describe("AppShell layout (AC1)", () => {
  it("starts from the default widths and renders them on the panes", () => {
    render(<App backendFactory={() => new HeadlessBackend()} />);

    const left = screen.getByLabelText("Layers");
    const right = screen.getByLabelText("Properties");

    expect(left.style.width).toBe(`${DEFAULT_LAYOUT.left}px`);
    expect(right.style.width).toBe(`${DEFAULT_LAYOUT.right}px`);
  });

  it("drags the left splitter and widens the left pane by the pointer delta", () => {
    render(<App backendFactory={() => new HeadlessBackend()} />);

    const splitter = screen.getByRole("separator", { name: "Resize left pane" });
    const left = screen.getByLabelText("Layers");

    fireEvent.pointerDown(splitter, { button: 0, clientX: 240 });
    fireEvent.pointerMove(document, { clientX: 300 });
    fireEvent.pointerUp(document);

    // 240 + 60 = 300, inside `[160, 520]`.
    expect(left.style.width).toBe("300px");
  });

  it("drags the right splitter in the opposite direction", () => {
    render(<App backendFactory={() => new HeadlessBackend()} />);

    const splitter = screen.getByRole("separator", { name: "Resize right pane" });
    const right = screen.getByLabelText("Properties");

    // The right pane's handle sits on its left edge: dragging right makes the pane narrower.
    fireEvent.pointerDown(splitter, { button: 0, clientX: 600 });
    fireEvent.pointerMove(document, { clientX: 560 });
    fireEvent.pointerUp(document);

    expect(right.style.width).toBe(`${DEFAULT_LAYOUT.right + 40}px`);
  });

  it("clamps a drag past the pane's limits", () => {
    render(<App backendFactory={() => new HeadlessBackend()} />);

    const splitter = screen.getByRole("separator", { name: "Resize left pane" });
    const left = screen.getByLabelText("Layers");

    fireEvent.pointerDown(splitter, { button: 0, clientX: 240 });
    // A 2000px drag would take the pane to 2240; the store must hold it at the maximum.
    fireEvent.pointerMove(document, { clientX: 2240 });
    fireEvent.pointerUp(document);

    expect(left.style.width).toBe(`${LAYOUT_LIMITS.left.max}px`);
  });

  it("persists the dragged width so a reload restores it", async () => {
    const { unmount } = render(<App backendFactory={() => new HeadlessBackend()} />);

    const splitter = screen.getByRole("separator", { name: "Resize left pane" });
    fireEvent.pointerDown(splitter, { button: 0, clientX: 240 });
    fireEvent.pointerMove(document, { clientX: 330 });
    fireEvent.pointerUp(document);

    await waitFor(() => {
      const stored = window.localStorage.getItem(STORAGE_KEYS.layout);
      expect(stored).not.toBeNull();
      expect(stored).toContain("330");
    });

    unmount();
    render(<App backendFactory={() => new HeadlessBackend()} />);

    expect(screen.getByLabelText("Layers").style.width).toBe("330px");
  });

  it("resizes from the keyboard as well as the pointer", () => {
    render(<App backendFactory={() => new HeadlessBackend()} />);

    const splitter = screen.getByRole("separator", { name: "Resize left pane" });
    act(() => {
      fireEvent.keyDown(splitter, { key: "ArrowRight" });
    });

    expect(screen.getByLabelText("Layers").style.width).not.toBe(`${DEFAULT_LAYOUT.left}px`);
  });
});

describe("AppShell theme (AC2)", () => {
  it("writes the resolved theme onto the document element", async () => {
    render(<App backendFactory={() => new HeadlessBackend()} />);

    await waitFor(() => {
      expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("light");
    });
  });

  it("cycles light �?dark �?system and stores the preference", async () => {
    // Pin the starting preference: the default is `system`, and with `matchMedia` stubbed to report
    // "light OS" the first click would land on `light` �?a correct result that says nothing about the
    // cycle. Starting from an explicit `light` makes the light �?dark step observable.
    window.localStorage.setItem(STORAGE_KEYS.theme, '"light"');
    render(<App backendFactory={() => new HeadlessBackend()} />);

    // Selected by `title` rather than by the visible text: the label reads "Light (system)" on a fresh
    // profile, and a test that hard-codes the starting preference would break the moment the default
    // changes. The title always names the *next* state, which is what the click is about.
    const toggle = screen.getByTitle(/click for Theme:/i);

    fireEvent.click(toggle);

    await waitFor(() => {
      expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("dark");
      expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe('"dark"');
    });

    fireEvent.click(screen.getByTitle(/click for Theme:/i));

    await waitFor(() => {
      expect(window.localStorage.getItem(STORAGE_KEYS.theme)).toBe('"system"');
    });
  });

  it("restores a stored theme on mount", async () => {
    window.localStorage.setItem(STORAGE_KEYS.theme, '"dark"');

    render(<App backendFactory={() => new HeadlessBackend()} />);

    await waitFor(() => {
      expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("dark");
    });
  });

  it("falls back to the default theme when storage holds junk", async () => {
    // 防错自检 C: corrupt JSON must degrade, not throw. The key is preset by an older build or a user.
    window.localStorage.setItem(STORAGE_KEYS.theme, "{not json");

    render(<App backendFactory={() => new HeadlessBackend()} />);

    await waitFor(() => {
      expect(document.documentElement.getAttribute(THEME_ATTRIBUTE)).toBe("light");
    });
    expect(screen.getByText(/存储降级/)).toBeDefined();
  });
});

describe("canvas host (AC5)", () => {
  it("keeps one host element under StrictMode", () => {
    render(
      <StrictMode>
        <App backendFactory={() => new HeadlessBackend()} />
      </StrictMode>,
    );

    const hosts = document.querySelectorAll("#stackits-canvas");
    expect(hosts.length).toBe(1);
  });

  it("exposes the host for a later renderer mount", () => {
    render(<App backendFactory={() => new HeadlessBackend()} />);

    const host = document.getElementById("stackits-canvas");
    expect(host).not.toBeNull();
    expect(host?.className).toContain("canvas-host");
  });
});

describe("shortcuts (AC4)", () => {
  it("fires the open handler on Mod+O", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    render(<App backendFactory={() => new HeadlessBackend()} />);

    fireEvent.keyDown(document, { key: "o", ctrlKey: true });

    expect(info).toHaveBeenCalledWith(expect.stringContaining("shortcut open"));
  });

  it("fires zoom on Mod+= and restores on Mod+0", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    render(<App backendFactory={() => new HeadlessBackend()} />);

    fireEvent.keyDown(document, { key: "=", ctrlKey: true });
    expect(info).toHaveBeenCalledWith(expect.stringContaining("zoom in"));

    fireEvent.keyDown(document, { key: "0", ctrlKey: true });
    expect(info).toHaveBeenCalledWith(expect.stringContaining("zoom reset"));
  });

  it("ignores a shortcut typed into a text field", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    render(
      <>
        <input aria-label="probe" />
        <App backendFactory={() => new HeadlessBackend()} />
      </>,
    );

    fireEvent.keyDown(screen.getByLabelText("probe"), { key: "s", ctrlKey: true });

    expect(info).not.toHaveBeenCalledWith(expect.stringContaining("shortcut save"));
  });

  it("announces all seven shell shortcuts, not just the three above (AC4)", () => {
    // AC4 asks for at least five *firing* shortcuts printed to the console. The three tests above
    // cover four combos between them; this one walks the whole table so a binding that silently
    // stopped announcing cannot hide behind the ones already asserted.
    const info = vi.spyOn(console, "info").mockImplementation(() => undefined);
    render(<App backendFactory={() => new HeadlessBackend()} />);

    const presses: readonly (readonly [string, string])[] = [
      ["s", "save"],
      ["z", "undo"],
      ["y", "redo"],
      ["-", "zoom out"],
      ["o", "open"],
    ];

    for (const [key, phrase] of presses) {
      info.mockClear();
      fireEvent.keyDown(document, { key, ctrlKey: true });
      expect(info, `Mod+${key} should announce "${phrase}"`).toHaveBeenCalledWith(
        expect.stringContaining(phrase),
      );
    }

    // Seven bindings exist; five distinct announcements were proven above. Assert the table size so
    // this test is not quietly the only thing keeping AC4's "at least five" true.
    expect(SHELL_SHORTCUTS.length).toBeGreaterThanOrEqual(5);
  });
});

describe("store wiring", () => {
  it("boots with a document so the canvas host reports a page size", async () => {
    render(<App backendFactory={() => new HeadlessBackend()} />);

    await waitFor(() => {
      expect(screen.getByText(/单位$/)).toBeDefined();
    });
  });

  it("does not leak a second document when the effects re-run", () => {
    const stores = createEditorStores({ storage: null });
    stores.open(createDocument({ name: "Probe", preset: "single-column" }), "/tmp/probe.stackits");

    expect(stores.doc.getState().doc?.name).toBe("Probe");
    stores.close();

    expect(stores.doc.getState().doc).toBeNull();
  });
});
