/**
 * Application error taxonomy.
 *
 * Services are the only layer allowed to throw across a boundary the UI observes (I/O, parsing,
 * licensing). Errors carry a stable `code` so the UI can localise without string matching, and a
 * `retryable` flag so the UI knows whether "try again" is honest.
 */

/** Stable machine-readable error codes. Add new members; never renumber. */
export type ServiceErrorCode =
  | "PARSE_INVALID_SVG"
  | "PARSE_UNSUPPORTED_ELEMENT"
  | "PARSE_CANCELLED"
  | "IO_NOT_FOUND"
  | "IO_PERMISSION_DENIED"
  | "LICENSE_REQUIRED"
  | "LICENSE_INVALID"
  | "IMPORT_POLICY_VIOLATION"
  | "INTERNAL";

/** Base class for everything a service throws. */
export class ServiceError extends Error {
  public readonly code: ServiceErrorCode;
  public readonly retryable: boolean;
  /** Optional underlying cause; mirrors the ES2022 `Error.cause` contract. */
  public override readonly cause?: unknown;

  public constructor(
    code: ServiceErrorCode,
    message: string,
    options: { readonly retryable?: boolean; readonly cause?: unknown } = {},
  ) {
    super(message);
    this.name = "ServiceError";
    this.code = code;
    this.retryable = options.retryable ?? false;
    if (options.cause !== undefined) this.cause = options.cause;
  }
}

/**
 * Narrow an unknown thrown value into a {@link ServiceError}.
 *
 * Services catch foreign errors (Rust IPC rejections, DOM exceptions); this keeps `unknown`
 * honest at the boundary (TS strict, no `any`).
 */
export function toServiceError(error: unknown): ServiceError {
  if (error instanceof ServiceError) return error;
  if (error instanceof Error) {
    return new ServiceError("INTERNAL", error.message, { cause: error });
  }
  return new ServiceError("INTERNAL", "Unknown error", { cause: error });
}

/** Type guard for UI error rendering. */
export function isServiceError(value: unknown): value is ServiceError {
  return value instanceof ServiceError;
}
