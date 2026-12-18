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

## Verification note — S0-1.1 AC1–AC4 最终状态归档（2026-12-18 复核）

- **AC1 ✅ 前端工作区 + Rust workspace 均可构建。** 主树实测：`pnpm install` → `Already up to date / Done in 63ms using pnpm v12.26.0`，EXIT=0；`pnpm -r build` → shared-types/core/renderer/services/ui/desktop 六个包均 `Done`，EXIT=0；`cargo build --workspace` → `Finished dev profile [unoptimized + debuginfo] target(s) in 7.72s`，EXIT=0。workspace 现有 6 个 member（其中 `default-members` 5 个；桌面壳由 S0-2.1 恢复、contracts 由 S0-1.4 加入，演进轨迹见本 ADR 下节与 AGENTS.md §3.1）。Windows test binary 的 `STATUS_ENTRYPOINT_NOT_FOUND (0xC0000139)` 曾要求 `cargo build --workspace --exclude stackits-desktop`；S0-1.4 在 `apps/desktop/src-tauri/build.rs` 用 `cargo:rustc-link-arg-tests` 注入 `tests/test-manifest.xml` 后，完整 `cargo build --workspace` 与 `cargo test --workspace` 均通过，无需再排除。
- **AC2 ✅ 架构边界机械检查已证明会红。** 实测：临时在 `packages/core/src/__ac2_violation_probe.ts` 写 `import "@stackits/renderer";`，`pnpm depcheck:arch` 输出 `error core-does-not-depend-on-renderer: packages/core/src/__ac2_violation_probe.ts → @stackits/renderer`、`x 1 dependency violations (1 errors, 0 warnings). 102 modules, 244 dependencies cruised.`、`FAIL core-does-not-depend-on-renderer (1)`，EXIT=1；删除该文件后复跑 `no rule violations across 8 rules`、`Architecture check passed.`，EXIT=0，且确认文件已不存在。规则落在 `.dependency-cruiser.cjs`（8 条）与 `scripts/depcheck-arch.mjs`（含「每个 workspace 包至少贡献一个模块」检查，避免空跑假绿）。
- **AC3 ✅ 共享 lint/format/test 策略落地。** 门禁清单：`pnpm lint`（eslint flat config `eslint.config.mjs`）、`pnpm format:check`（prettier + `.prettierignore`）、`pnpm depcheck:arch`、`pnpm -r build`、`pnpm typecheck:test`、`pnpm typecheck:web`、`pnpm test`（vitest 26 文件 461 测试）、`pnpm test:web`（18 测试）、`cargo fmt --all -- --check`、`cargo clippy --workspace --all-targets`、`cargo test --workspace`。S0-4.1b 分支全量门禁 EXIT=0（详见 AGENTS.md §3.1）；clippy 的 parser/stream.rs 与 benches 警告为 S0-6.1 已知技术债，不影响退出码。
- **AC4 ✅ 目录结构与约定一致。** `pnpm-workspace.yaml` 声明 `packages/shared-types`、`packages/core`、`packages/renderer`、`packages/services`、`apps/ui`、`apps/desktop` 六个 package；Rust `Cargo.toml` 含 `crates/{contracts,parser,geom,font,license}` 五个基础 crate 与桌面壳；跨语言契约唯一源 `packages/shared-types/src/contracts/` ⇄ `crates/contracts/`；架构校验 `.dependency-cruiser.cjs` + `scripts/depcheck-arch.mjs`；ADR `docs/adr/0001-monorepo.md`、`docs/adr/0002-hybrid-language.md`；基准 `benchmarks/`（B1–B5 + patch-bench）。相对 S0-1.1 原文的演进（桌面壳成员、ADR 0004–0009、flat 节点表等）均逐条记于 AGENTS.md §3.1/§3.2/§3.4，未偏离「契约唯一源 + 分层 + 可机械校验」三项原始约定。

AC2 的原始演练记要保留：S0-1.1 收尾时曾把 `import "@stackits/renderer";` 临时加入 `packages/core/src/index.ts`，确认 `depcheck:arch` 退出 1 后移除；2026-12-18 复核改用独立探针文件重跑，结论一致。边界规则从未被观察到失败即视为未测试。

## Workspace membership (amended by S0-2.1)

S0-1.1 pinned `members` to exactly four crates and recorded the reason: `cargo build --workspace`
was the story's acceptance command, and a fifth member would have made that command mean something
it did not yet support. S0-2.1 pays that debt and changes the count, so the change is recorded here
rather than left visible only in `Cargo.toml`.

**Before (S0-1.1):** `crates/parser`, `crates/geom`, `crates/font`, `crates/license` — four
reusable libraries, no application crate.

**After (S0-2.1):** the same four, plus `apps/desktop/src-tauri` as a fifth member.

### Why the app crate is a member and not `exclude`d

The alternative — `exclude = ["apps/desktop/src-tauri"]` plus its own lockfile — was rejected on
three counts:

1. **One lockfile.** An excluded crate resolves its own dependency graph, so `tauri`'s transitive
   versions could drift from the ones the rest of the workspace builds against. The measured cost of
   that drift is not theoretical: resolving outside the workspace's MSRV-aware resolver is what
   pulled `tauri 2.13`, `tauri-utils 2.11`, `wry 0.58` and `time 0.3.55` — all requiring rustc
   ≥ 1.88 — into a workspace pinned to 1.87.0.
2. **One `target/`.** A separate crate root means a separate build directory and a cold rebuild of
   the shared Tauri tree on every switch.
3. **Coverage by the existing gates.** `cargo clippy --workspace --all-targets` and
   `cargo test --workspace` reach a member automatically; an excluded crate needs its own gate
   wiring, which is exactly the kind of second path that rots.

### Why it is still not under `crates/`

The four `crates/*` entries are **libraries** with no `main` and no Tauri dependency; they are the
parts of a future WASM/sidecar split that must stay framework-free. `apps/desktop/src-tauri` is an
**application**: it owns a window, a menu, and plugin registration, and nothing may depend on it.
Keeping it under `apps/` keeps that asymmetry readable from the directory listing alone.

### Consequences

- `cargo build --workspace` (AC5) now compiles the Tauri tree, so the pin in `rust-toolchain.toml`
  is load-bearing rather than decorative: without a pinned channel the workspace would not build on
  a machine whose default toolchain is older than 1.92.
- `resolver = "3"` in the root `Cargo.toml` is required, not stylistic. Resolver 2 does not consult
  `rust-version` when choosing versions, which is how the MSRV-incompatible set above got locked in
  the first place.
- The app crate depends on `stackits-parser`, not on a copy of its types: the IPC error shape and
  the frozen policy tables have exactly one definition (architecture rules 11 and 12).
- Adding a sixth member later (for example a CLI) requires no new decision — it is the same rule
  applied again: a member if it shares the dependency graph, under `apps/` if it is an application.

## Workspace membership, second amendment (S0-1.4)

S0-2.1 left the note above: a sixth _library_ member would be “the same rule applied again”. S0-1.4
is that case, and it changed one thing the note did not anticipate.

**Before (S0-2.1):** five members (`contracts` did not exist) — `crates/parser`, `crates/geom`,
`crates/font`, `crates/license`, `apps/desktop/src-tauri`; `default-members` held the four
libraries.

**After (S0-1.4):** six members — the same five plus `crates/contracts`; `default-members` holds
five libraries.

### Why `contracts` is a library at the _bottom_ of the graph

The alternative was to leave `AppError`, `Encoding`, `IpcRequest`/`IpcResponse` and the error-code
constants in `stackits-parser` and have `geom`/`font` depend on the parser. That is backwards: an
IPC envelope has nothing to do with XML, and a geometry crate that links a streaming XML parser so
it can return an error object is a dependency nobody would defend in review. Pulling the shared
types down into a crate with no opinion about XML is the smaller graph and the honest one.

The split is _partial_ on purpose: the parse-domain payloads (`FlatAst`, `FlatNode`, `Diagnostic`,
`ParseOptions`, `ParseStats`, `SecurityReport`, `StrippedItem`) stay in `stackits-parser`, because
they describe a parse result and only the parser can produce one. See ADR 0005 for that line and for
the M1 trigger that would move more of it.

### Why the `stackits_parser::` paths still resolve

S0-2.1's host code imports `stackits_parser::contracts::AppError` and
`stackits_parser::error_codes`. Moving the definitions without a forwarding layer would have forced
a single commit that touches every call site — and a partially-applied move of a _contract_ is
worse than either endpoint, because the two halves would disagree at runtime instead of at compile
time.

So `crates/parser/src/contracts.rs` re-exports the moved items and
`crates/parser/src/lib.rs` re-exports the error-code module. Both are transitional: the doc
comments say so, and `crates/parser/tests/contract_path_compat.rs` enforces that the re-export is a
re-export (type identity, not a look-alike wrapper). The paths can be deleted in M1 once every call
site has been repointed; until then they are the migration, not a second definition.

### Consequences

- `default-members` grew from four to five, so a bare `cargo test` now also runs the contract crate
  — which is correct: it has tests, and they are the cheapest ones in the workspace.
- The dependency graph gained one edge per library crate (`→ stackits-contracts`) and lost the
  _implied_ edge from `geom`/`font` to `stackits-parser` that the rejected option would have
  created. Net: fewer, narrower edges.
- `apps/desktop` gained `stackits-geom` and `stackits-font` as dependencies for the S0-1.4 probes.
  Those probes are the only reason the edges exist, and they are what makes the two skeleton crates
  more than dead code: `geom_ping` / `font_ping` are reachable from the webview, proven by test.
