# ADR 0001 — Monorepo layout and package boundaries

- Status: Accepted
- Date: 2026-12-06
- Deciders: Stackits core team
- Story: S0-1.1

## Context

Stackits is a desktop SVG editor with four constraints that pull the packaging in different
directions:

1. **Offline-first** — no service may be assumed at runtime, so every capability must ship in the
   binary. That rules out splitting functionality into separately-deployed services and makes the
   _process_ boundary, not the network boundary, the interesting one.
2. **50 MB / 200 000 nodes must stay fluid** — the expensive work (SVG scanning, geometry) has to
   live in Rust, which means the repo is polyglot and needs an explicit rule about which side owns
   what.
3. **The document model must survive the renderer** — the product must be able to swap or upgrade
   Konva without touching project files. This is only enforceable if the model is in a package that
   _cannot_ import the renderer.
4. **Buyout licensing** — the dependency surface must stay small and auditable, so a large
   "framework" package that bundles everything is a liability.

The alternative we rejected was a single `src/` tree with path aliases. It is simpler to start and
becomes unmaintainable the moment two areas need different tsconfig `lib` sets (Node-side services
vs DOM-side renderer) or different test environments.

## Decision

Use a pnpm workspace with **five TypeScript packages, two app shells, and four Rust crates**, with
dependency direction enforced by `dependency-cruiser` in CI.

```
apps/desktop          Tauri 2 shell — the only thing that may talk to the OS
apps/ui               React editor surface — composition root, may import everything
packages/shared-types Document model + Renderer interface contract — imports nothing
packages/core         Traversal, ids, transforms — imports shared-types only
packages/renderer     Renderer abstraction + backends — imports shared-types only
packages/services     Parsing hand-off, history, import policy, licensing — imports core + shared-types
crates/parser         quick-xml streaming SVG parse (Rust)
crates/geom           Mat2D, RDP simplification (Rust)
crates/font           Metric-compatible text measurement (Rust)
crates/license        LicenseGate evaluation + machine binding (Rust)
```

### The five rules, and the failure each one prevents

| Rule                                                    | Prevented failure                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `shared-types` imports no workspace package             | A Konva or parser type leaking into the document model, after which the model can never be extracted    |
| `core` must not import `renderer`                       | History/undo or save logic depending on canvas state; the renderer becomes load-bearing for persistence |
| `renderer` imports only `shared-types`                  | Canvas code reaching into traversal or I/O, making the renderer untestable in isolation                 |
| `services` must not import `renderer`                   | A service triggering a redraw directly, which desynchronises the model and the view                     |
| `apps/ui` may import all of the above, and nothing else | Any package importing an app shell, which would make the shell un-swappable and create cycles           |

`apps/ui` is deliberately _unconstrained_ by a rule rather than granted an exception: it is the
composition root, so "no rule" is the honest statement. `apps/desktop` is a placeholder in this
story (see below).

### Consequences of putting the document model in `shared-types`

The model had to move out of `core` because `renderer` may only import `shared-types` — the Renderer
interface needs `Document`/`Node` types, so those types must live where the renderer can see them
without importing `core`. `core` therefore holds _behaviour over the model_ (traversal, id minting),
not the model itself.

### Cross-package imports resolve through workspace links, not tsconfig paths

`paths` aliases would resolve any package from anywhere and would make the boundary check
meaningless — worse, the AC2 violation test (adding `core → renderer`) would still _compile_ under
aliases. Workspace protocol (`workspace:*`) plus `composite` project references means an undeclared
dependency fails the build, and `depcheck:arch` fails for the semantic reason as well.

### Builds use TypeScript project references

`tsc -b` at the root plus per-package `composite: true`. This gives incremental builds (important
once the model grows) and makes build order a property of the code rather than a script someone has
to remember to update.

## Rejected alternatives

- **Single package, one tsconfig.** Fastest to start; loses the ability to compile the Node-side
  services without DOM libs, and makes "the model cannot import the renderer" a convention instead
  of a check.
- **Nx or Turborepo.** Both bring a task graph we do not need yet (pnpm's topological order is
  sufficient for six packages) and add a licence and config surface to audit.
- **One crate for all Rust.** Would put quick-xml, geometry, and the license gate in one
  compilation unit, so the license crate could call into the parser; the four-crate split keeps
  `license` dependency-free on purpose (it must not be able to leak parser input into a signature
  check).
- **Tauri's `src-tauri` scaffold in this story.** `cargo build --workspace` must contain exactly the
  four crates, and a Tauri shell crate would pull in the whole Tauri dependency tree plus a
  `build.rs` before any story needs it. `apps/desktop` ships a typed host probe instead, and the
  Tauri crate arrives in the shell story.

## How this is enforced

- `pnpm depcheck:arch` — `scripts/depcheck-arch.mjs` runs dependency-cruiser over the real import
  graph and exits non-zero on any violation. It also fails if a workspace package produced _no_
  modules, so a rule cannot pass merely because it was never given anything to check.
- `pnpm -r build` — project references make an undeclared cross-package import a build error.
- `pnpm depcheck:arch` in `pnpm verify` — runs before `build` there, so a layering mistake is
  reported as a layering mistake instead of a confusing type error.

## Verification note

AC2 of S0-1.1 requires proving the check actually fires. The check was verified by temporarily
adding `import "@stackits/renderer";` to `packages/core/src/index.ts`, confirming
`depcheck:arch` exits 1 with `core-does-not-depend-on-renderer`, then removing the import and
confirming the check returns to green. A boundary rule that has never been observed failing is an
untested rule.
