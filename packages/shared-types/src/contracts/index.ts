/**
 * Cross-language contract barrel (S0-1.3).
 *
 * Importers should use this module rather than reaching into individual contract files: it is the
 * stable boundary, and the fixture generator pins this exact export surface.
 */

export * from "./parse.js";
export * from "./ipc.js";
export * from "./error-codes.js";
export * from "./encoding.js";
export * from "./project.js";
