# Developer setup

Everything Stackits needs to build, test, and benchmark locally. The goal is that a fresh clone
reaches a green `pnpm verify` plus `cargo test --workspace` without a conversation with whoever set
the repo up — including when that "whoever" is an AI agent reading this file.

- [1. Prerequisites](#1-prerequisites)
- [2. First run](#2-first-run)
- [3. Cargo and the network](#3-cargo-and-the-network)
- [4. Gates, and what each one catches](#4-gates-and-what-each-one-catches)
- [5. Benchmark corpus](#5-benchmark-corpus)
- [6. Large files and Git LFS](#6-large-files-and-git-lfs)
- [7. Browser-dependent checks](#7-browser-dependent-checks)
- [8. Troubleshooting](#8-troubleshooting)
- [9. Desktop shell (Tauri 2)](#9-desktop-shell-tauri-2)

## 1. Prerequisites

| Tool     | Version           | Notes                                                              |
| -------- | ----------------- | ------------------------------------------------------------------ |
| Node.js  | `>=22 <25`        | Enforced by `engines` in the root `package.json`                   |
| pnpm     | `12.26.0`         | Pinned by `packageManager`; run `corepack enable` once             |
| Rust     | `1.87.0` (pinned) | `rust-toolchain.toml`; `rust-version` in `Cargo.toml` is the same  |
| Git      | any recent        | `core.autocrlf` is neutralised by `.gitattributes` (see below)     |
| Git LFS  | optional          | Only needed once real (non-reproducible) benchmark samples arrive  |
| WebView2 | any recent        | Windows only: Tauri 2 renders in Edge WebView2, preinstalled on 11 |

Rust is a hard requirement even for front-end-only work: `pnpm verify` does not run cargo, but
`crates/*` and `apps/desktop/src-tauri` are workspace members, so any `cargo build --workspace`
(including CI's) compiles them — and the app crate pulls the whole Tauri dependency tree.

`rust-toolchain.toml` pins the channel to `1.87.0`, so rustup switches toolchains automatically
inside this checkout (`rustup show active-toolchain` prints
`... (overridden by rust-toolchain.toml)`. Do not "fix" a build by running
`cargo +stable`; the pin exists because Tauri 2.11's tree is not buildable on every rustc.

### Line endings

`.gitattributes` sets `* text=auto eol=lf`, and Prettier is configured with `endOfLine: "lf"`.
A Windows checkout therefore keeps LF in the working tree, and does **not** need
`core.autocrlf=input`. Do not add a `.gitattributes` line that reintroduces CRLF for a text type:
`pnpm format:check` will start failing on files nobody edited.

## 2. First run

```bash
corepack enable                 # once per machine; provides the pinned pnpm
pnpm install                    # installs the workspace, links @stackits/* packages
pnpm -r build                   # tsc -b across project references
pnpm verify                     # lint + format:check + depcheck:arch + build + test

cargo build --workspace         # the four library crates
cargo test --workspace
```

`pnpm bench:gen` additionally writes the B1–B5 benchmark corpus; it is not needed for a normal
build (see [section 5](#5-benchmark-corpus)).

## 3. Cargo and the network

This is the one area where local configurations legitimately differ between machines, so the
policy is explicit: **environment-specific network settings never go into the repository.**

### What the repository contains

`/.cargo/config.toml` holds machine-independent settings only — currently `[net] retry = 3`. It
deliberately contains no `[http] proxy`, no `[net] offline`, and no `NO_PROXY`. A committed
`proxy = ""` would silently disable a corporate proxy for every clone; committed proxy settings are
how a repository breaks networking on machines its authors never see.

### What your machine may need

If `cargo build` fails while fetching the registry with a connection or certificate error, and your
machine routes traffic through a local proxy that is not running, fix it **outside** the repo, in
either of these ways:

```toml
# ~/.cargo/config.toml  (user level — applies to all of your projects)

# (a) bypass the proxy entirely
[http]
proxy = ""

# (b) or point cargo at the proxy you actually use
# [http]
# proxy = "http://127.0.0.1:1080"
```

```bash
# ...or per shell, when the proxy is the problem only for this session
export NO_PROXY='*'          # bash / zsh
$env:NO_PROXY = "*"          # PowerShell
```

On Windows, `git` may hold its own proxy setting (`git config --global --get http.proxy`) that is
unrelated to cargo and to the system proxy; check it before blaming the network.

### What CI does

CI sets environment variables in the job, not in a committed file, and does **not** set
`NO_PROXY=*` — a runner behind a corporate proxy needs that proxy, and blanket-bypassing it would
turn a working pipeline into a mysterious failure:

```yaml
env:
  CARGO_NET_RETRY: 3
  CARGO_TERM_COLOR: always
```

## 4. Gates, and what each one catches

Run them individually while iterating; `pnpm verify` runs the TypeScript half in the order below.

| Command                                  | Catches                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm lint`                              | ESLint, including `no-explicit-any` and type-aware unsafe-`any` flow     |
| `pnpm format:check`                      | Prettier drift (never fix by editing generated files — see below)        |
| `pnpm depcheck:arch`                     | Architecture-rule violations from `.dependency-cruiser.cjs`              |
| `pnpm -r build`                          | Type errors, and undeclared cross-package imports via project references |
| `pnpm test`                              | Vitest suites (unit + contract fixtures + parity checks)                 |
| `cargo fmt --all -- --check`             | Rust formatting                                                          |
| `cargo clippy --workspace --all-targets` | Rust lints; warnings are errors in the workspace lint table              |
| `cargo test --workspace`                 | Rust unit tests and the cross-language contract fixtures                 |

Two gates have generated inputs, and both are ignored by Prettier on purpose:

- `packages/shared-types/src/contracts/__fixtures__/` is rewritten by the test suite. Reformatting
  it would be undone by the next `pnpm test`, so `.prettierignore` excludes it.
- `docs/story-*-files.md` are generated review bundles (`pnpm bundle:story*`).

## 5. Benchmark corpus

`benchmarks/files/` holds the B1–B5 corpus. Every file is **synthetic and CC0-1.0**, generated from
fixed seeds by `benchmarks/files/generate.mjs`; `manifest.json` records the node count, byte size,
nesting depth, and SHA-256 of each.

```bash
pnpm bench:gen        # generate B1–B5, verify manifest.json, generate the runner fixtures
pnpm bench:parse      # parse throughput against budgets
pnpm bench:render     # draw-call emission against budgets
pnpm bench:gate       # evaluate recorded results; non-zero exit on a budget breach
```

The SVGs themselves are **not** committed — they are reproducible from seed, and 100 MiB of
regenerable markup would slow every clone for no review value. `manifest.json` _is_ committed: a
change in generator output then shows up as a small, reviewable diff rather than a binary blob.

## 6. Large files and Git LFS

Rule of thumb: **no file above a few MiB is committed unless it cannot be regenerated.**

- Generated benchmarks → reproduce with `pnpm bench:gen`; commit only `manifest.json`.
- Real-world samples (a licensed Matplotlib figure, a real Inkscape export) → not yet present. When
  one arrives, put it under `benchmarks/files/real/` (already git-ignored) and enable LFS _first_:
  `git lfs install`, then uncomment the `benchmarks/files/real/**` stanza at the bottom of
  `.gitattributes`, then `git add` the file. Turning LFS on after the file is in history requires a
  history rewrite.
- `docs/story-*-files.md` bundles are text and compress well; they are committed.

## 7. Browser-dependent checks

End-to-end tests (Playwright) and the browser smoke check for generated SVGs need a Chromium build.
Playwright resolves its browsers from `PLAYWRIGHT_BROWSERS_PATH` (default:
`%LOCALAPPDATA%\ms-playwright` on Windows, `~/Library/Caches/ms-playwright` on macOS,
`~/.cache/ms-playwright` on Linux). The revision directory name must match the revision the
installed Playwright expects — if a revision is missing, `npx playwright install chromium` fetches
exactly that one. Copying a differently-numbered revision directory into place "works" only until
the next upgrade; prefer the installer.

Opening a 30–50 MiB benchmark SVG in a browser takes several seconds and can exceed a navigation
timeout. That is the benchmark, not a parser failure — verify large-file correctness with the
non-visual path (parse it, count nodes) and keep browser checks to the small files.

## 8. Troubleshooting

| Symptom                                                       | Cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cargo` cannot reach the registry, `git`/`npm` work           | Dead local or `git config` proxy. Fix in `~/.cargo/config.toml` or `NO_PROXY` — **not** in the repo. See [section 3](#3-cargo-and-the-network).                                                                                                                                                                                                                                                                                                                                                                                |
| Every file shows as modified after cloning                    | `core.autocrlf=true` with a checkout predating `.gitattributes`; re-checkout (`git rm --cached -r . && git reset --hard`).                                                                                                                                                                                                                                                                                                                                                                                                     |
| `pnpm format:check` fails on `__fixtures__` or a story bundle | Those paths are excluded in `.prettierignore`; if the exclusion was lost, `pnpm test` and the bundle script regenerate them anyway.                                                                                                                                                                                                                                                                                                                                                                                            |
| `depcheck:arch` says a package produced no modules            | The package's `src/index.ts` is missing or the build has not run. The checker fails rather than passing vacuously.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pnpm -r build` fails on an import that `pnpm test` accepts   | Vitest aliases resolve to `src/`, the build resolves through project references. The import is undeclared — add it to `package.json`.                                                                                                                                                                                                                                                                                                                                                                                          |
| Rust tests fail with `unknown field` on a contract fixture    | A field was renamed on one side of the TS/Rust contract. Regenerate fixtures only after deciding which side is correct.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tauri` needs `rustc 1.92` but the pin says 1.87              | A dependency resolved past its MSRV (usually after a `Cargo.lock` reset). Keep the `2.11`-series pins in `[workspace.dependencies]`, or bump `channel` and `rust-version` together in one commit.                                                                                                                                                                                                                                                                                                                              |
| `tauri dev` opens a blank window                              | `frontendDist` (`../../ui/dist/web`) is missing: run `pnpm --filter @stackits/ui build:web`. In dev the `beforeDevCommand` starts Vite on port 5183 instead.                                                                                                                                                                                                                                                                                                                                                                   |
| Native menu does nothing                                      | The menu is built in Rust and clicks are emitted as `stackits://menu`; a frontend that never calls `onMenuEvent` looks "broken". See [section 9](#9-desktop-shell-tauri-2).                                                                                                                                                                                                                                                                                                                                                    |
| `cargo test` dies with `0xC0000139` before any test runs      | `STATUS_ENTRYPOINT_NOT_FOUND` on `TaskDialogIndirect`: `tauri` needs the Common-Controls **v6** assembly, which Windows activates only for an executable carrying a matching manifest, and `rustc` embeds that manifest into the app binary but not into `target/debug/deps/*.exe`. `apps/desktop/src-tauri/build.rs` now passes `cargo:rustc-link-arg-tests=/MANIFESTINPUT:tests/test-manifest.xml`. If you add a crate that also links `TaskDialogIndirect` and its tests fail the same way, copy that build-script snippet. |

## 9. Desktop shell (Tauri 2)

The Rust application crate is `apps/desktop/src-tauri` (package `stackits-desktop`), a workspace
member like the four libraries — see ADR 0001 § "Workspace membership" for why. The React tree lives
in `apps/ui/web/` and is built by Vite; `tsc -b` in `apps/ui` still compiles the package `src/` (the
headless parts), and `apps/ui/web/tsconfig.json` type-checks the JSX separately.

### Day to day

```bash
pnpm --filter @stackits/ui dev:web      # Vite only, on http://127.0.0.1:5183
pnpm --filter @stackits/desktop dev     # tauri dev: builds Rust, runs Vite via beforeDevCommand
pnpm --filter @stackits/desktop build:app   # production bundle
```

Three settings have to agree, and a mismatch produces a blank window with no error:

| Setting              | Lives in                    | Value                   |
| -------------------- | --------------------------- | ----------------------- |
| `build.devUrl`       | `src-tauri/tauri.conf.json` | `http://localhost:5183` |
| Vite `server.port`   | `apps/ui/vite.config.ts`    | `5183` (`strictPort`)   |
| `build.frontendDist` | `src-tauri/tauri.conf.json` | `../../ui/dist/web`     |

`devUrl` uses `localhost` while Vite binds `127.0.0.1`. That is intentional: Tauri parses `devUrl`
and connects to the host it names, and both resolve to the loopback interface — but if you change one,
change the other to match.

The built bundle is the input to `frontendDist`, so a release build needs `pnpm -r build &&
pnpm --filter @stackits/ui build:web` first; the `beforeBuildCommand` in `tauri.conf.json` does
exactly that, so `pnpm --filter @stackits/desktop build:app` is a single command.

### What the webview may call

`capabilities/main.json` grants `core:default`, `dialog:default`, `fs:default`, `store:default` and
an `fs:scope` limited to `$APPDATA`, `$APPLOCALDATA` and `$APPCONFIG` (with the WebView2 cache directory denied).
There is deliberately **no `$HOME` scope**: this story opens and saves through the Rust side, where
the path comes from a native dialog the user drove, so the webview does not need to read arbitrary
paths. `apps/desktop/src-tauri/src/lib.rs` has a test that fails if `$HOME` reappears in that file.

### Window state and recents

The window-state plugin writes `.window-state.json` into the **app config** directory (that is the
plugin's choice, not ours). The recent-files list is _not_ a hand-written JSON file: it lives in the
`tauri-plugin-store` store `recent-files.json`, also under the app config directory. The Rust side
talks to it through the `RecentPersistence` trait, so production uses the plugin and tests use
`MemoryStore` — no filesystem I/O in unit tests. Both are per-user, outside the repository. On the
Rust side, `cargo test -p stackits-desktop` covers menu ids, recent-list ordering, path validation,
store round-trips, and the `tauri.conf.json` window geometry.

## Windows 文件写入注意

PowerShell 的 Set-Content / Out-File 写 UTF-8 默认带 BOM 或破坏换行，会损坏源文件（S0-2.2 实际踩坑）。

正确做法（任选一）：

- PowerShell：`[System.IO.File]::WriteAllText($path, $content, [System.Text.UTF8Encoding]::new($false))`
- Node：`fs.writeFileSync(path, content, 'utf8')`
- Python：`Path(path).write_text(content, encoding='utf-8', newline='\n')`

禁止：`Set-Content -Encoding UTF8`（PS5 带 BOM）、`Out-File`（默认编码不可靠）。

`.editorconfig` 已强制 charset=utf-8、end_of_line=lf，编辑器兜底，但脚本写入仍需遵守上述规则。
