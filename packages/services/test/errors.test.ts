import { describe, expect, it } from "vitest";

import { ServiceError, isServiceError, toServiceError } from "@stackits/services";
import type { ServiceErrorCode } from "@stackits/services";

describe("ServiceError", () => {
  it("defaults to non-retryable", () => {
    const error = new ServiceError("PARSE_INVALID_SVG", "bad svg");
    expect(error.retryable).toBe(false);
    expect(error.code).toBe("PARSE_INVALID_SVG");
    expect(error.message).toBe("bad svg");
    expect(error.name).toBe("ServiceError");
  });

  it("remembers the retryable flag", () => {
    expect(new ServiceError("IO_NOT_FOUND", "gone", { retryable: true }).retryable).toBe(true);
  });

  it("stores a cause when one is given", () => {
    const cause = new Error("inner");
    const error = new ServiceError("INTERNAL", "wrapped", { cause });
    expect(error.cause).toBe(cause);
  });

  it("leaves cause undefined when none is given", () => {
    expect(new ServiceError("INTERNAL", "no cause").cause).toBeUndefined();
  });

  it("is a real Error subclass with a usable stack", () => {
    const error = new ServiceError("PARSE_CANCELLED", "stopped");
    expect(error).toBeInstanceOf(Error);
    expect(typeof error.stack).toBe("string");
  });

  it("accepts every documented code", () => {
    const codes: readonly ServiceErrorCode[] = [
      "PARSE_INVALID_SVG",
      "PARSE_UNSUPPORTED_ELEMENT",
      "PARSE_CANCELLED",
      "IO_NOT_FOUND",
      "IO_PERMISSION_DENIED",
      "LICENSE_REQUIRED",
      "LICENSE_INVALID",
      "IMPORT_POLICY_VIOLATION",
      "INTERNAL",
    ];
    for (const code of codes) {
      expect(new ServiceError(code, "x").code).toBe(code);
    }
  });
});

describe("toServiceError", () => {
  it("passes a ServiceError through unchanged", () => {
    const original = new ServiceError("IO_PERMISSION_DENIED", "denied");
    expect(toServiceError(original)).toBe(original);
  });

  it("wraps a foreign Error as INTERNAL and keeps the message and cause", () => {
    const foreign = new RangeError("out of range");
    const wrapped = toServiceError(foreign);

    expect(wrapped.code).toBe("INTERNAL");
    expect(wrapped.message).toBe("out of range");
    expect(wrapped.cause).toBe(foreign);
    expect(wrapped.retryable).toBe(false);
  });

  it("wraps a non-Error value", () => {
    const wrapped = toServiceError("strings are not errors");
    expect(wrapped.code).toBe("INTERNAL");
    expect(wrapped.message).toBe("Unknown error");
    expect(wrapped.cause).toBe("strings are not errors");
  });

  it("never throws, whatever it is given", () => {
    for (const value of [undefined, null, 0, {}, Symbol("s"), () => undefined]) {
      expect(() => toServiceError(value)).not.toThrow();
    }
  });
});

describe("isServiceError", () => {
  it("recognises ServiceError instances", () => {
    expect(isServiceError(new ServiceError("INTERNAL", "x"))).toBe(true);
  });

  it("rejects plain errors and arbitrary values", () => {
    expect(isServiceError(new Error("plain"))).toBe(false);
    expect(isServiceError({ code: "INTERNAL", message: "fake" })).toBe(false);
    expect(isServiceError(null)).toBe(false);
  });
});
