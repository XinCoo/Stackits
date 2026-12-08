# ADR 0005 — Contract layering: shared IPC types live below the parser

- **Status:** Accepted (S0-1.4)
- **Supersedes:** nothing. **Amends:** ADR 0001 (workspace membership) and ADR 0002 (hybrid language
  boundary), by narrowing where the shared half of the contract lives.
- **Numbering note:** S0-1.4's story text asked for `0004-contracts-layering.md`. **0004 is already
  taken** by `0004-naming-aliases.md` (S0-1.2, the `node.ts`/`mat2d.ts` shim decision), so this ADR
  is numbered 0005 and the deviation is recorded here rather than resolved by renumbering a committed
  ADR. Renumbering would have broken the `docs/adr/0004-naming-aliases.md` references already in the
  repo for less value than this note costs.

## Context

S0-1.3 put the cross-language contract in two homes: TypeScript schemas under
`packages/shared-types/src/contracts/` and their Rust mirrors under `crates/parser/src/`. One file
held two different kinds of thing:

- **Transport contracts** — `AppError`, `Encoding`, `TransferMode`, `IpcRequest<T>`,
  `IpcResponse<T>`, and the error-code constants. These describe how _any_ host command talks to the
  webview. They have nothing to do with SVG.
- **Parse-domain contracts** — `FlatAst`, `FlatNode`, `Diagnostic`, `ParseOptions`, `ParseStats`,
  `SecurityReport`, `StrippedItem`. These describe the result of a parse and are meaningless without a
  parser.

S0-2.1 made the cost visible. The Tauri host owns dialogs, menus, recent files and window state — most
of its commands never parse anything — yet every one of them imports `stackits_parser::contracts::
AppError` for the single error shape rule 12 requires. S0-1.4 then added two crates (`geom`, `font`)
that need `AppError` and must not depend on a streaming XML parser. The alternative — making
`stackits-geom` depend on `stackits-parser` so it can return an error object — would put quick-xml in
the dependency tree of a geometry library. That is the kind of edge that survives only because nobody
looks at it.

## Decision

Create `crates/contracts` (`stackits-contracts`), depending only on `serde` + `serde_json`, as the
**bottom** of the Rust crate graph. Move into it:

| Item                                                             | Was                                | Is                                    |
| ---------------------------------------------------------------- | ---------------------------------- | ------------------------------------- |
| `AppError`                                                       | `crates/parser/src/contracts.rs`   | `crates/contracts/src/lib.rs`         |
| `Encoding`, `TransferMode`                                       | `crates/parser/src/contracts.rs`   | `crates/contracts/src/lib.rs`         |
| `IpcRequest<T>`, `IpcResponse<T>`, `IpcSuccess<T>`, `IpcFailure` | `crates/parser/src/contracts.rs`   | `crates/contracts/src/lib.rs`         |
| `FixturePayload`                                                 | `crates/parser/src/contracts.rs`   | `crates/contracts/src/lib.rs`         |
| `PARSE_INVALID_XML` … `LICENSE_NOT_IMPLEMENTED`                  | `crates/parser/src/error_codes.rs` | `crates/contracts/src/error_codes.rs` |

Keep in `stackits-parser`: `ParseOptions`, `ParseStats`, `DiagnosticLevel`, `Diagnostic`,
`StrippedItem`, `SecurityReport`, `FlatNode`, `FlatAst` — the parse result and its inputs.

Keep the old paths working through a **forwarding** re-export, not a copy:

```rust
// crates/parser/src/contracts.rs
pub use stackits_contracts::{
    AppError, Encoding, FixturePayload, IpcFailure, IpcRequest, IpcResponse, IpcSuccess,
    TransferMode,
};

// crates/parser/src/lib.rs
pub mod error_codes {
    pub use stackits_contracts::error_codes::*;
}
```

Both blocks are marked transitional in their doc comments and are removable in M1.

The TypeScript side does not split: `packages/shared-types/src/contracts/` stays one directory,
because a non-parsing TS module is already cheap to import (`parse.ts` is a zod schema set, not a
parser). Rule 11's "single source" refers to the TS side, which is unchanged; the Rust side is a
mirror and this ADR only decides where the mirror's shared half sits.

## Why the split is partial

A full move (all contracts into `stackits-contracts`) was rejected for now: `FlatAst` describes a
parse result, so putting it in a parser-free crate means the crate would hold types nothing in it can
construct — dead weight that invites a second, drifting definition later. The domain payloads stay
next to the code that produces them.

**M1 trigger:** if `geom` or `font` ever needs a parse-domain type (most plausibly `FlatNode` for
path-node geometry, or `Diagnostic` for reporting a font-parsing fault alongside a parse fault),
re-open this decision and move _that_ type down — with the same forwarding shim and the same
type-identity test. Do not move the whole set speculatively.

## Why forwarding rather than a fixup commit

A contract move touches every call site. Doing it in one commit means the tree is briefly wrong in a
way that compiles in neither half-state if the commit is interrupted; doing it gradually without a
shim means `stackits_parser::contracts::AppError` stops resolving while the host still names it. The
shim makes the move atomic _in behaviour_ and non-atomic in time, which is what a monorepo of six
crates needs.

A wrapper (`pub struct AppError(stackits_contracts::AppError);`) was rejected: two nominally different
types that serialize identically are the exact failure mode this layer exists to prevent, and the
failure would surface at runtime, not at compile time. `crates/parser/tests/contract_path_compat.rs`
pins the difference by asserting type _identity_ through a generic `same_type` function.

## Consequences

- `stackits-geom` and `stackits-font` depend on `stackits-contracts`, not on `stackits-parser`. The
  dependency graph is a tree again: `contracts ← {geom, font, parser, license?}`.
- The error-code parity test (`packages/shared-types/test/error-codes-parity.test.ts`) now parses
  `crates/contracts/src/error_codes.rs` and additionally asserts that `crates/parser/src/lib.rs`
  declares **zero** codes — so the shim cannot quietly become a second table.
- The fixture generator stays in `stackits-parser` (`crates/parser/tests/contract_fixtures.rs`) because
  it emits the parse-domain payloads too; only the envelope fixtures it writes come from
  `stackits-contracts`. The two `__fixtures__` directories are unchanged in shape.
- `default-members` grows to five libraries. The app crate stays out of it, so a routine library test
  run still does not compile the webview tree.
- M1 cleanup: delete the two forwarding blocks and repoint call sites. The `same_type` test disappears
  with them; the parity test's "parser declares zero codes" assertion stays useful until then and is
  deleted in the same commit.
