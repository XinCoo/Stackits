/**
 * Renderer-package error types.
 *
 * These live in the renderer package rather than in `@stackits/shared-types` because they describe
 * the *lifecycle* of a concrete renderer instance, not the document model or the cross-language
 * contract. Rule 12 (stable error codes) is about the IPC boundary; an in-process programming error
 * has no code to serialise and is caught by a test rather than by a `try` in the UI.
 *
 * Every class here is exported so that a caller — and a test — can branch on the *type* instead of
 * matching on message text, which is the in-process equivalent of the "never parse `message`" rule.
 */

/** Raised when a renderer is used after `dispose()`. */
export class RendererDisposedError extends Error {
  public constructor() {
    super("Renderer has been disposed; build a new instance instead of reusing this one");
    this.name = "RendererDisposedError";
  }
}

/** Raised when a viewport would make coordinate conversion meaningless (zero zoom, NaN origin). */
export class InvalidViewportError extends RangeError {
  /** Which viewport field failed validation, e.g. `"zoom"`. */
  public readonly field: string;
  /** The rejected value, kept verbatim so the message stays diagnostic. */
  public readonly value: number;

  public constructor(field: string, value: number, reason: string) {
    super(`viewport.${field} must be ${reason}, received ${String(value)}`);
    this.name = "InvalidViewportError";
    this.field = field;
    this.value = value;
  }
}

/** Raised when `createRenderer` is asked for a kind that does not exist. */
export class UnknownRendererKindError extends Error {
  /** The rejected kind, exactly as received (may be the empty string). */
  public readonly kind: string;
  /** The kinds the factory does understand, so the message is actionable. */
  public readonly knownKinds: readonly string[];

  public constructor(kind: string, knownKinds: readonly string[]) {
    super(
      `unknown renderer kind ${JSON.stringify(kind)}; expected one of: ${knownKinds.join(", ")}`,
    );
    this.name = "UnknownRendererKindError";
    this.kind = kind;
    this.knownKinds = knownKinds;
  }
}

/**
 * Raised when a kind needs asynchronous backend construction but was requested through the
 * synchronous factory. PixiJS v8 `Application.init()` is async (S1-1.1, decision D1).
 */
export class AsyncRendererKindError extends Error {
  /** The kind that requires the async factory. */
  public readonly kind: string;
  /** The factory callers should use instead. */
  public readonly useFactory: string;

  public constructor(kind: string, useFactory = "createRendererAsync") {
    super(
      `renderer kind ${JSON.stringify(kind)} is constructed asynchronously; use ${useFactory}()`,
    );
    this.name = "AsyncRendererKindError";
    this.kind = kind;
    this.useFactory = useFactory;
  }
}

/**
 * Raised when a kind is recognised but deliberately unavailable.
 *
 * Distinct from {@link UnknownRendererKindError}: "you asked for a typo" and "the canvas backend is
 * a later story" send a developer to different places.
 */
export class RendererKindNotImplementedError extends Error {
  /** The kind that exists in the registry but has no implementation yet. */
  public readonly kind: string;
  /** The story or milestone that is expected to land it. */
  public readonly plannedIn: string;

  public constructor(kind: string, plannedIn: string) {
    super(`renderer kind ${JSON.stringify(kind)} is not implemented yet (planned in ${plannedIn})`);
    this.name = "RendererKindNotImplementedError";
    this.kind = kind;
    this.plannedIn = plannedIn;
  }
}

/** Raised when a backend is mounted twice, or unmounted before it was mounted. */
export class RendererAlreadyMountedError extends Error {
  public constructor() {
    super("Renderer backend is already mounted; unmount() before mounting again");
    this.name = "RendererAlreadyMountedError";
  }
}

/** Raised when the host element a renderer was asked to mount into does not exist. */
export class RendererHostNotFoundError extends Error {
  /** The id the caller supplied, kept verbatim for diagnostics. */
  public readonly hostElementId: string;

  public constructor(hostElementId: string) {
    super(`renderer host element not found: ${JSON.stringify(hostElementId)}`);
    this.name = "RendererHostNotFoundError";
    this.hostElementId = hostElementId;
  }
}
