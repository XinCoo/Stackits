/**
 * A recording {@link Renderer} for tests and for the shell's headless mode.
 *
 * Two things make this different from {@link HeadlessBackend}:
 *
 * 1. It implements the *façade* (`Renderer`), not the backend, so a UI test can talk to exactly the
 *    type the app receives at runtime and assert on what the app asked for.
 * 2. Every call is appended to {@link MockCall}s list as a discriminated union rather than a
 *    stringly-typed log. Assertions read `call.method` / `call.viewport` with real types, and
 *    `exactOptionalPropertyTypes` cannot bite because absent values are encoded as `null`.
 *
 * Hit testing is *preset*: the test says which document point hits which nodes. The mock never
 * reasons about geometry, because a mock that guesses would hide the very bugs these tests exist
 * to catch.
 */
import type { DocumentModel } from "@stackits/shared-types";
import type {
  ExportOptions,
  HitResult,
  NodePatch,
  Point,
  RasterOptions,
  RenderOptions,
  Renderer,
  RendererCapabilities,
  Viewport,
} from "./renderer.js";
import { RendererDisposedError } from "./errors.js";
import {
  assertValidViewport,
  createViewport,
  documentToScreenPoint,
  screenToDocumentPoint,
} from "./viewport.js";

/** One recorded interaction, tagged by method so the union narrows in a `switch`. */
export type MockCall =
  | { readonly method: "mount"; readonly hostElementId: string }
  | { readonly method: "unmount" }
  | { readonly method: "dispose" }
  | {
      readonly method: "render";
      readonly documentId: string;
      readonly viewport: Viewport;
      readonly options: RenderOptions | null;
    }
  | { readonly method: "redraw" }
  | { readonly method: "updateNodes"; readonly patches: readonly NodePatch[] }
  | { readonly method: "setViewport"; readonly viewport: Viewport }
  | {
      readonly method: "hitTest";
      readonly point: Point;
      readonly tolerance: number;
      /** How many hits the preset map produced, so a test can assert the lookup happened. */
      readonly matched: number;
    }
  | { readonly method: "screenToDocument"; readonly point: Point }
  | { readonly method: "documentToScreen"; readonly point: Point }
  | { readonly method: "toRaster"; readonly options: RasterOptions }
  | { readonly method: "export"; readonly options: ExportOptions };

/** Any recorded method name, usable as a filter key in {@link MockRenderer.callsOf}. */
export type MockMethod = MockCall["method"];

/** Options accepted by the mock. All are optional so `new MockRenderer()` works in one line. */
export interface MockRendererOptions {
  /** Initial viewport; defaults to a 1:1, 800×600 view. */
  readonly viewport?: Viewport;
  /** Capabilities to report; defaults to a permissive-but-honest set (see the default below). */
  readonly capabilities?: RendererCapabilities;
  /**
   * Preset hit-test answers keyed by {@link MockRenderer.hitKey}.
   *
   * A point without an entry hits nothing and returns `[]` — never `null`, because the `Renderer`
   * contract returns a list and an empty list is the documented "nothing here".
   */
  readonly hits?: ReadonlyMap<string, readonly HitResult[]>;
}

/** What the default capabilities claim: text yes, images/gradients/raster no, on-thread. */
const DEFAULT_MOCK_CAPABILITIES: RendererCapabilities = {
  supportsText: true,
  supportsImages: false,
  supportsGradients: false,
  supportsRasterExport: false,
  offMainThread: false,
};

/**
 * A {@link Renderer} that records instead of drawing.
 *
 * Lifecycle: `mount` → N × (`render` | `updateNodes` | `hitTest` | conversions) → `dispose`.
 * `dispose()` is idempotent and terminal: any call afterwards throws {@link RendererDisposedError},
 * so a test that tears a view down and forgets to stop a timer fails loudly instead of silently
 * painting into a dead instance.
 */
export class MockRenderer implements Renderer {
  public readonly capabilities: RendererCapabilities;

  private readonly calls: MockCall[] = [];
  private readonly hits: ReadonlyMap<string, readonly HitResult[]>;
  private viewport: Viewport;
  private mounted = false;
  private disposed = false;

  public constructor(options: MockRendererOptions = {}) {
    this.viewport = options.viewport ?? createViewport(800, 600);
    this.capabilities = options.capabilities ?? DEFAULT_MOCK_CAPABILITIES;
    this.hits = options.hits ?? new Map<string, readonly HitResult[]>();
  }

  /** Stable key for the preset hit map: `"<x>,<y>"` with the exact numbers given. */
  public static hitKey(point: Point): string {
    return `${String(point.x)},${String(point.y)}`;
  }

  /** Every call so far, in order. */
  public recordedCalls(): readonly MockCall[] {
    return this.calls;
  }

  /** Calls of one method, narrowed — `callsOf("render")` yields only render records. */
  public callsOf<M extends MockMethod>(
    method: M,
  ): readonly Extract<MockCall, { readonly method: M }>[] {
    return this.calls.filter(
      (call): call is Extract<MockCall, { readonly method: M }> => call.method === method,
    );
  }

  /** Number of calls of one method, so a test can assert "never called". */
  public countOf(method: MockMethod): number {
    return this.callsOf(method).length;
  }

  /** Drop the recorded history without touching lifecycle state. */
  public clearCalls(): void {
    this.calls.length = 0;
  }

  /** Whether {@link MockRenderer.dispose} has run. */
  public isDisposed(): boolean {
    return this.disposed;
  }

  // ---- Renderer implementation ---------------------------------------------------------------

  public mount(hostElementId: string): void {
    this.assertAlive();
    if (hostElementId.length === 0) {
      throw new RangeError("MockRenderer.mount requires a non-empty host element id");
    }
    this.calls.push({ method: "mount", hostElementId });
    this.mounted = true;
  }

  public unmount(): void {
    this.assertAlive();
    this.calls.push({ method: "unmount" });
    this.mounted = false;
  }

  public isMounted(): boolean {
    this.assertAlive();
    return this.mounted;
  }

  public setViewport(viewport: Viewport): void {
    this.assertAlive();
    // Validated here rather than silently stored: a `zoom: 0` viewport makes every conversion a
    // division by zero, and a mock that accepts it would let a UI bug reach production.
    assertValidViewport(viewport);
    this.calls.push({ method: "setViewport", viewport });
    this.viewport = viewport;
  }

  public getViewport(): Viewport {
    this.assertAlive();
    return this.viewport;
  }

  public redraw(): void {
    this.assertAlive();
    this.calls.push({ method: "redraw" });
  }

  public render(doc: DocumentModel, viewport?: Viewport, options?: RenderOptions): void {
    this.assertAlive();
    if (viewport !== undefined) {
      assertValidViewport(viewport);
      this.viewport = viewport;
    }
    this.calls.push({
      method: "render",
      documentId: doc.id,
      viewport: this.viewport,
      options: options ?? null,
    });
  }

  public updateNodes(patches: readonly NodePatch[]): void {
    this.assertAlive();
    this.calls.push({ method: "updateNodes", patches });
  }

  /**
   * Hit-test using the preset map.
   *
   * @param point - A point in **document coordinates**; the mock does not transform it, so a test
   *   that passes screen pixels will simply miss and that is the intended failure mode.
   * @param tolerance - Distance in CSS pixels, recorded for assertions.
   * @returns The preset hits for this point, or `[]`.
   */
  public hitTest(_doc: DocumentModel, point: Point, tolerance = 4): HitResult[] {
    this.assertAlive();
    const matched = this.hits.get(MockRenderer.hitKey(point)) ?? [];
    this.calls.push({ method: "hitTest", point, tolerance, matched: matched.length });
    return [...matched];
  }

  public screenToDocument(point: Point): Point {
    this.assertAlive();
    this.calls.push({ method: "screenToDocument", point });
    return screenToDocumentPoint(point, this.viewport);
  }

  public documentToScreen(point: Point): Point {
    this.assertAlive();
    this.calls.push({ method: "documentToScreen", point });
    return documentToScreenPoint(point, this.viewport);
  }

  // `async` without `await` is deliberate: the signature must match the interface exactly, and a
  // rejected promise is the honest answer for a backend with no pixels.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  public async toRaster(options?: Partial<RasterOptions>): Promise<Uint8Array> {
    this.assertAlive();
    const resolved: RasterOptions = {
      mimeType: options?.mimeType ?? "image/png",
      quality: options?.quality ?? 1,
      pixelRatio: options?.pixelRatio ?? this.viewport.devicePixelRatio,
    };
    this.calls.push({ method: "toRaster", options: resolved });
    return new Uint8Array(0);
  }

  /**
   * Record the export request and return empty bytes.
   *
   * Empty rather than a fake image: a caller that writes those bytes to disk gets a visibly empty
   * file instead of a plausible-looking lie.
   */
  // eslint-disable-next-line @typescript-eslint/require-await -- interface parity, see toRaster
  public async export(options: ExportOptions): Promise<Uint8Array> {
    this.assertAlive();
    this.calls.push({ method: "export", options });
    return new Uint8Array(0);
  }

  /**
   * Release the instance. Idempotent; subsequent calls of any method throw
   * {@link RendererDisposedError}.
   */
  public dispose(): void {
    if (this.disposed) return;
    this.calls.push({ method: "dispose" });
    this.disposed = true;
    this.mounted = false;
  }

  private assertAlive(): void {
    if (this.disposed) throw new RendererDisposedError();
  }
}
