# ADR 0002 — Hybrid TypeScript / Rust language strategy

- Status: Accepted
- Date: 2026-12-06
- Deciders: Stackits core team
- Story: S0-1.1

## Context

Stackits must open a 50 MB SVG with 200 000 nodes and keep the editor responsive. Measurements from
comparable editing tools and the shape of our own workload point the same way:

- Parsing 200 000 elements is tens of millions of small allocations. In V8 this is where GC pauses
  live, and a GC pause is a visible frame drop.
- Geometry (matrix math, path simplification with Ramer–Douglas–Peucker) is tight numeric loops
  over large arrays — the workload Rust is best at, and the one where a GC makes performance
  unpredictable rather than merely slower.
- Text metrics must match the figures researchers already have. That means reproducing AFM tables
  and kerning rules exactly; this is deterministic table math, again not a place where a GC helps.
- The licence check must be tamper-resistant and must never contain the private key. Keeping it in a
  tiny, dependency-free Rust crate makes the attack surface auditable.

At the same time, the editor is a UI product: React, canvas, event handling, undo/redo, dialogs. A
native-only or Rust-only UI would multiply the effort for no user-visible benefit, and the
ecosystem we need (Konva, KaTeX) is TypeScript.

So the repo is deliberately polyglot. That is only viable with a written rule about the boundary,
because "add it to Rust" and "add it to TS" both look reasonable in the moment.

## Decision

**Rust owns data and compute. TypeScript owns interaction and presentation.** The boundary is an IPC
or Worker message carrying plain data — never a shared object graph and never a pointer.

### What lives where

| Concern                                       | Language                            | Why not the other side                                                                                                                                                   |
| --------------------------------------------- | ----------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| SVG streaming parse                           | Rust (`crates/parser`)              | 200 000-element parse on the UI thread GCs the app; also the place where the security policy (script / foreignObject / external refs) is enforced before any node exists |
| Matrix math, RDP simplification               | Rust (`crates/geom`)                | Inner loops over large arrays; results are plain numbers, trivially serialisable                                                                                         |
| Text measurement                              | Rust (`crates/font`)                | Deterministic table lookups; must match published metrics exactly                                                                                                        |
| Licence evaluation                            | Rust (`crates/license`)             | Must be tiny and auditable; dependency-free so no third-party code can touch the verification path                                                                       |
| Document model, traversal, ids                | TypeScript (`shared-types`, `core`) | It is the single source of truth for the UI and for undo; crossing a process boundary per edit would be worse than the compute we saved                                  |
| Rendering                                     | TypeScript (`renderer`)             | Konva is a canvas library; the abstraction is ours but the drawing is inherently a main-thread, DOM-adjacent activity                                                    |
| Import policy presentation, history, services | TypeScript (`services`)             | Reacts to the model and to user intent                                                                                                                                   |

### The boundary contract

1. **Data only.** Messages are JSON-shaped (plus typed-array payloads for bulk geometry). No class
   instances, no functions, no `Date` — an ISO string is a `Date` that survives serialisation.
2. **Versioned.** Every Rust→TS payload carries the schema version it was produced with. The TS side
   refuses a payload it does not know rather than guessing, because a silently mis-parsed document
   is worse than a visible error.
3. **Chunked, never atomic-then-too-late.** The parser yields batches (`SvgStream::next_batch`,
   budget 4 096 elements by default) so the UI can interleave rendering with parsing. Architecture
   rule 8 is a property of the API shape, not of a caller remembering to yield.
4. **Errors are values, not panics.** Rust returns `Result` with a typed error; `unwrap`/`expect`
   are denied by the workspace clippy config. A panic across FFI/IPC would abort the editor.
5. **Policy before construction.** The parser rejects forbidden elements and emits violations; the
   TypeScript side never receives a node it must then remember to sanitise. Rule 6 is enforced at
   the boundary where it cannot be forgotten.

### Why not WASM in this story

WASM would let one build target serve desktop and web, and it avoids per-call IPC. But:

- The desktop target is Tauri, which has a first-class Rust side; going through WASM would add a
  second Rust build target and a binding layer for no gain on the shipping platform.
- Parser + geometry in one WASM module would put the licence check either in the same module (bad
  for auditability) or in a second module (bad for size and for keeping the check out of reach of
  the rest of the code).
- WASM's memory model still requires copying across the boundary, so the "no shared object graph"
  rule applies anyway — we would pay the complexity without changing the contract.

It stays a live option for the web build if one is ever added; the boundary contract above is
written so that only the transport changes.

### Why not do everything in TypeScript

For the first 5 000 nodes it would be fine, and it would remove an entire toolchain from the repo.
The product claim is 200 000 nodes at 50 MB, and the parser is also the security boundary. Deferring
Rust would mean rewriting both the hot path and the policy enforcement later, with the UI already
built around a synchronous parser — precisely the shape that is hardest to retrofit for
incrementalism.

### Why not do everything in Rust

The figure-editing experience is the product: dragging, snapping, inline formula editing, keyboard
shortcuts. Building that in Rust means either an immediate-mode UI with a hand-written accessibility
story or a React frontend anyway. Neither is a good use of the team's time, and the licence model
(buyout, small dependency surface) favours the mature TS UI libraries we already rely on.

## Consequences

- **Two toolchains in CI.** `cargo build --workspace` and `pnpm -r build` are separate gates and
  both must be green. Accepted: they are cheap and catch different classes of error.
- **The benchmark suite must not require a build.** `benchmarks/runner` is dependency-free and
  measures TypeScript reference implementations, so `pnpm bench:gate` works on a fresh clone. When
  the Rust parser lands, `bench:parse` gains a native path and will report which path it measured
  rather than quietly mixing the two.
- **Serialisation is a real cost.** Bulk geometry crosses as typed arrays, and the parser emits
  batches. Both are part of the design, not optimisations to add later.
- **Duplicated forbidden-element lists.** `packages/services/src/import-policy.ts` and
  `crates/parser/src/lib.rs` both know about `script`/`foreignObject`/external refs. This is
  deliberate defence in depth: the TypeScript copy guards the path where a document arrives as JSON,
  the Rust copy guards the parse. A test asserts both lists agree.
- **The licence crate has no dependencies at all.** That is a constraint, not an accident: SHA-256
  is implemented in-tree so no third-party crate sits between the payload and the signature check.
