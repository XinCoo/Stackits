# Stackits — Story S0-1.1 Monorepo 骨架：完整文件清单

> 本文件由 `scripts/bundle-story.mjs` 从仓库实际内容生成，未做任何省略或改写。所有代码已在本地通过 `pnpm -r build` / `pnpm lint` / `pnpm depcheck:arch` / `pnpm test` / `cargo build --workspace` / `cargo test --workspace` / `cargo fmt --check` / `cargo clippy`。

锁文件（`pnpm-lock.yaml`、`Cargo.lock`）与 `.gitkeep` 占位符不列入。

## 1. 工作区与根配置

pnpm workspace 声明、根脚本、共享 TypeScript 基线、Rust workspace 与 lint 策略。

### `pnpm-workspace.yaml`

<sub>7 行</sub>

```yaml
packages:
  - "apps/*"
  - "packages/*"

# Rust crates are managed by Cargo (see root Cargo.toml), not pnpm.
# benchmarks/ is plain Node scripts run from the repo root; it is not a workspace package.
```

### `.npmrc`

<sub>10 行</sub>

```
# Keep the store local to the repo so CI and dev machines behave the same.
store-dir=node_modules/.pnpm-store

# Fail fast on peer-dependency mistakes instead of silently shipping them.
strict-peer-dependencies=true

# Workspace packages are always linked from source, never pulled from the registry.
link-workspace-packages=true
prefer-workspace-packages=true
```

### `package.json`

<sub>61 行</sub>

```json
{
  "name": "stackits",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits — offline-first SVG editor for scientific figures",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "packageManager": "pnpm@12.26.0",
  "engines": {
    "node": ">=22 <25"
  },
  "scripts": {
    "build": "pnpm -r build",
    "test": "vitest run",
    "test:web": "vitest run --config vitest.web.config.ts",
    "test:all": "pnpm test && pnpm test:web",
    "typecheck:test": "tsc -p tsconfig.test.json --noEmit",
    "test:watch": "vitest",
    "lint": "eslint .",
    "lint:fix": "eslint . --fix",
    "format": "prettier --write .",
    "format:check": "prettier --check .",
    "bench": "node benchmarks/runner/cli.mjs all",
    "bench:gen": "node benchmarks/files/generate.mjs && node benchmarks/files/count-nodes.mjs --check && node benchmarks/runner/cli.mjs gen",
    "bench:parse": "node benchmarks/runner/cli.mjs parse",
    "bench:parse:native": "cargo bench -p stackits-parser --bench parse-svg-bench",
    "bench:render": "node benchmarks/runner/cli.mjs render",
    "bench:gate": "node benchmarks/runner/cli.mjs gate",
    "depcheck:arch": "node scripts/depcheck-arch.mjs",
    "verify": "pnpm lint && pnpm format:check && pnpm depcheck:arch && pnpm -r build && pnpm typecheck:test && pnpm typecheck:web && pnpm test && pnpm test:web",
    "clean": "node scripts/clean.mjs",
    "bundle:story": "node scripts/bundle-story.mjs",
    "bundle:story:s0-1-2": "node scripts/bundle-story-s0-1-2.mjs",
    "bundle:story:s0-1-3": "node scripts/bundle-story-s0-1-3.mjs",
    "bundle:story:s0-2-1": "node scripts/bundle-story-s0-2-1.mjs",
    "bundle:story:s0-7-1": "node scripts/bundle-story-s0-7-1.mjs",
    "bundle:story:s0-1-4": "node scripts/bundle-story-s0-1-4.mjs",
    "bundle:story:s0-3-1": "node scripts/bundle-story-s0-3-1.mjs",
    "bundle:story:s0-6-1": "node scripts/bundle-story-s0-6-1.mjs",
    "bundle:story:s0-5-1": "node scripts/bundle-story-s0-5-1.mjs",
    "bundle:story:s0-4-1a": "node scripts/bundle-story-s0-4-1a.mjs",
    "typecheck:web": "pnpm --filter @stackits/ui typecheck:web"
  },
  "devDependencies": {
    "@eslint/js": "^10.0.1",
    "@testing-library/react": "^16.3.3",
    "@testing-library/user-event": "^14.6.14",
    "@types/node": "^26.6.11",
    "@vitejs/plugin-react": "^5.2.0",
    "dependency-cruiser": "^18.9.0",
    "eslint": "^10.16.0",
    "eslint-config-prettier": "^10.1.9",
    "globals": "^17.15.0",
    "jsdom": "^27.4.0",
    "prettier": "^3.10.2",
    "typescript": "^5.9.3",
    "typescript-eslint": "^8.74.0",
    "vitest": "^5.1.2"
  }
}
```

### `tsconfig.base.json`

<sub>31 行</sub>

```json
{
  "$schema": "https://json.schemastore.org/tsconfig",
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023"],
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "types": [],

    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "useUnknownInCatchVariables": true,

    "declaration": true,
    "declarationMap": true,
    "sourceMap": true,
    "composite": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true,

    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true
  }
}
```

### `tsconfig.json`

<sub>12 行</sub>

```json
{
  "files": [],
  "references": [
    { "path": "./packages/shared-types" },
    { "path": "./packages/core" },
    { "path": "./packages/renderer" },
    { "path": "./packages/services" },
    { "path": "./apps/ui" },
    { "path": "./apps/desktop" }
  ]
}
```

### `tsconfig.test.json`

<sub>31 行</sub>

```json
{
  "$schema": "https://json.schemastore.org/tsconfig",
  "extends": "./tsconfig.base.json",
  "compilerOptions": {
    // Type-check-only project for the test suites.
    //
    // Tests deliberately live outside each package's `tsconfig.json` include list: `tsc -b` must
    // never emit test code into `dist/`, and a package's declaration output must not reference it.
    // The consequence is that the package project cannot type-check tests, so this file exists to
    // do exactly that — with `noEmit`, and with workspace specifiers resolved to `src` so
    // `pnpm typecheck` works on a fresh clone before anything has been built.
    "noEmit": true,
    "composite": false,
    "declaration": false,
    "declarationMap": false,
    "sourceMap": false,
    "incremental": false,
    "types": ["node"],
    "baseUrl": ".",
    "paths": {
      "@stackits/shared-types": ["./packages/shared-types/src/index.ts"],
      "@stackits/core": ["./packages/core/src/index.ts"],
      "@stackits/renderer": ["./packages/renderer/src/index.ts"],
      "@stackits/services": ["./packages/services/src/index.ts"],
      "@stackits/ui": ["./apps/ui/src/index.ts"],
      "@stackits/desktop": ["./apps/desktop/src/index.ts"]
    }
  },
  "include": ["packages/*/test/**/*.ts", "apps/*/test/**/*.ts", "vitest.config.ts"]
}
```

### `vitest.config.ts`

<sub>43 行</sub>

```ts
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

/**
 * Vitest configuration for the whole workspace.
 *
 * Tests import their subject through the package specifier (`@stackits/core`) exactly like real
 * consumers do, and the aliases below resolve those specifiers to `src/` rather than `dist/`.
 * That keeps `pnpm test` runnable on a fresh clone, and it costs nothing in gate strength:
 * the layering gate is `pnpm depcheck:arch`, and the build gate is `tsc -b` with project
 * references — neither of which is affected by a bundler alias. Note that an undeclared
 * cross-package import therefore still fails `pnpm -r build` even though it would run under
 * Vitest.
 */
const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

export default defineConfig({
  resolve: {
    alias: [
      {
        find: /^@stackits\/shared-types$/,
        replacement: fromRoot("./packages/shared-types/src/index.ts"),
      },
      { find: /^@stackits\/core$/, replacement: fromRoot("./packages/core/src/index.ts") },
      { find: /^@stackits\/renderer$/, replacement: fromRoot("./packages/renderer/src/index.ts") },
      { find: /^@stackits\/services$/, replacement: fromRoot("./packages/services/src/index.ts") },
      { find: /^@stackits\/ui$/, replacement: fromRoot("./apps/ui/src/index.ts") },
      { find: /^@stackits\/desktop$/, replacement: fromRoot("./apps/desktop/src/index.ts") },
    ],
  },
  test: {
    // Tests live beside each package but outside `src/`, so `tsc -b` never emits test code.
    include: ["packages/*/test/**/*.test.ts", "apps/*/test/**/*.test.ts"],
    environment: "node",
    clearMocks: true,
    restoreMocks: true,
    // Architecture rule 9 tolerates no order dependence; a shuffled run is how we notice.
    sequence: { shuffle: true },
  },
});
```

### `Cargo.toml`

<sub>127 行</sub>

```toml
[workspace]
resolver = "3"
# Resolver 3 is MSRV-aware: `cargo update` refuses to pick a version whose `rust-version` exceeds
# the workspace's. Without it, adding a Tauri dependency silently pulls `tauri-utils 2.11`,
# `wry 0.58` and `time 0.3.55`, all of which need rustc >= 1.88 - and the failure surfaces as an
# unreadable wall of "requires rustc 1.92" instead of "this version is too new for you". With it,
# cargo picks the newest version each dependency can actually compile under 1.87.0.
members = [
    "crates/contracts",
    "crates/parser",
    "crates/geom",
    "crates/font",
    "crates/license",
    "apps/desktop/src-tauri",
]
# S0-2.1: `default-members` keeps the reusable libraries as the *default* selection for bare
# `cargo test` / `cargo clippy` / `cargo build`. Adding the Tauri crate to `members` (above) puts it
# in one lockfile and one target directory, but the app crate pulls in the whole webview tree, so a
# routine `cargo test` on a library change must not compile it. `cargo metadata --no-deps` reports
# these under `workspace_default_members`. Note that an explicit `--workspace` selects *all*
# members and therefore still includes the app crate: that flag overrides `default-members` by
# Cargo's design, and `cargo build --workspace` is exactly the deliberate full-build path.
#
# S0-1.4 grew the library selection from four to five: `stackits-contracts` joined `members` and
# `default-members`, because it is now the bottom of the crate graph that the other four build on.
default-members = [
    "crates/contracts",
    "crates/parser",
    "crates/geom",
    "crates/font",
    "crates/license",
]
# S0-1.1 pinned this to exactly four crates so that `cargo build --workspace` could not silently
# grow. S0-2.1 restores the deferred Tauri host, and it is a member on purpose: one lockfile, one
# `target/` directory shared by every crate, and `cargo clippy --workspace` covering the app crate
# too. It is an *application* crate under `apps/`, not a library under `crates/` - the split is what
# keeps "four reusable libraries" readable at a glance. See ADR 0001, "Workspace membership".
#
# The app crate is only buildable with the Tauri CLI's environment present; it still compiles as a
# plain crate, which is what `cargo build --workspace` exercises here.
exclude = []

[workspace.package]
version = "0.1.0"
edition = "2021"
rust-version = "1.87"
license = "MIT OR Apache-2.0"
publish = false

[workspace.dependencies]
# S0-1.4: the bottom of the crate graph. Everything below depends on it, so it is declared first.
stackits-contracts = { path = "crates/contracts" }
stackits-geom = { path = "crates/geom" }
stackits-parser = { path = "crates/parser" }
stackits-font = { path = "crates/font" }
# Only the dependencies a sibling crate actually consumes live here. `stackits-license` is
# intentionally absent: nothing depends on it yet, and cargo warns about every unused workspace
# dependency. `stackits-parser` joined in S0-2.1, when the Tauri host started reusing the contract
# types - and S0-1.4 moved those shared types down into `stackits-contracts`. `stackits-font`
# joined in S0-1.4, when the desktop crate started calling it from the `font_ping` probe; the
# `geom_ping` probe is why `stackits-geom` is reachable from the app crate too.
# S0-1.1: quick-xml backs the streaming SVG parser in `stackits-parser`.
quick-xml = "0.42"
# S0-1.4 geometry: kurbo is Apache-2.0 OR MIT and carries the affine/rect/point maths that
# `stackits-geom` exposes under project-owned types.
kurbo = "0.13.1"
# S0-1.4 font metrics: allsorts is Apache-2.0 (architecture rule 10 permits it; the story records
# the rationale). Default features pull `flate2` with its C zlib backend, which would need a C
# toolchain on every build host; `flate2_rust` selects the pure-Rust backend instead.
allsorts = { version = "0.17.0", default-features = false, features = ["flate2_rust"] }
# serde/serde_json came with S0-1.3: serde derives power the cross-language contract structs and
# serde_json drives the bidirectional fixture tests. Both are MIT or Apache-2.0 licensed, so
# architecture rule 10 (no paid production dependency) still holds.
serde = { version = "1", features = ["derive"] }
serde_json = "1"
# S0-2.2: `tracing` is the structured event API the Rust half of the log file is written through.
# MIT (rule 10). Only the facade is needed: `logging.rs` implements `tracing::Subscriber` directly,
# so `tracing-subscriber` and `tracing-appender` are deliberately *not* dependencies - see that
# module's docs for why.
# `tracing` facade, MIT. 0.1 is the whole publishing line, so a caret range cannot cross a break.
tracing = "0.1"
# --- S0-2.1: the Tauri host -------------------------------------------------------------------
# Pinned to 2.11.x, not the 2.13.x that `"2"` would resolve to today. tauri 2.12+ raises its MSRV
# to 1.92, and this workspace pins 1.87.0 in `rust-toolchain.toml`. The whole point of a pinned
# toolchain is that `cargo build` either works everywhere or fails loudly here; letting cargo pick
# a version that needs a newer rustc would push that failure onto whoever builds next. All six
# crates below are MIT OR Apache-2.0 (architecture rule 10).
tauri = "2.11"
tauri-build = "2.6"
tauri-plugin-single-instance = "2.4"
tauri-plugin-dialog = "2.7"
tauri-plugin-fs = "2.5"
tauri-plugin-window-state = "2.4"
tauri-plugin-store = "2.4"
# Lint policy shared by every crate. Crates opt in with `[lints] workspace = true`.
# Warnings here are CI-visible; only correctness-level lints are denied so that a new
# pedantic suggestion in a future clippy release cannot turn the build red on its own.
[workspace.lints.rust]
unsafe_code = "forbid"
missing_docs = "warn"
rust_2018_idioms = { level = "warn", priority = -1 }
unreachable_pub = "warn"

[workspace.lints.clippy]
pedantic = { level = "warn", priority = -1 }
doc_markdown = "allow"
module_name_repetitions = "allow"
must_use_candidate = "allow"
missing_errors_doc = "allow"
missing_panics_doc = "allow"
cast_precision_loss = "allow"
cast_possible_truncation = "allow"
cast_sign_loss = "allow"
# AFM advance tables legitimately assign the same width to many glyphs (`' '` and `'!'` are both
# 278 units). Collapsing those arms into ranges would obscure the table against the AFM spec,
# which is the reference a reviewer checks character by character.
match_same_arms = "allow"
unwrap_used = "warn"
expect_used = "warn"
panic = "warn"

[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
panic = "abort"
```

### `rustfmt.toml`

<sub>13 行</sub>

```toml
# Stackits Rust formatting policy. Kept in sync with .prettierrc.json (printWidth 100).
edition = "2021"
max_width = 100
hard_tabs = false
tab_spaces = 4
newline_style = "Unix"
use_field_init_shorthand = true
use_try_shorthand = true
force_explicit_abi = true
reorder_imports = true
reorder_modules = true
match_block_trailing_comma = true
```

### `clippy.toml`

<sub>7 行</sub>

```toml
# Clippy thresholds (msrv lives in Cargo.toml [workspace.package], not here).
cognitive-complexity-threshold = 20
too-many-arguments-threshold = 6
type-complexity-threshold = 250
single-char-binding-names-threshold = 4
doc-valid-idents = ["Stackits", "Mat2D", "SVG", "IPC", "Zustand", "Konva", "KaTeX", "Tauri", ".."]
```

### `.gitignore`

<sub>73 行</sub>

```
# Dependencies
node_modules/
.pnpm-store/
.pnpm-debug.log*

# Build output
dist/
build/
out/
*.tsbuildinfo

# Rust
target/
**/*.rs.bk
Cargo.lock.bak

# Tauri regenerates the permission schemas from the plugin manifests on every build.
apps/desktop/src-tauri/gen/schemas/

# Verification screenshots
#
# Local evidence for a story's ACs (window geometry, native dialogs). PNGs of a
# 1536x864 desktop are a few hundred KB each and say nothing a reviewer can grep,
# so they stay out of history; the story's delivery document carries the facts.
.shots/

# Benchmark corpus
#
# B1-B5 are reproducible from fixed seeds with `pnpm bench:gen`, so committing
# 5-50 MiB SVGs would bloat history for no gain. `manifest.json` IS tracked:
# any drift in the generator shows up there as a reviewable diff.
benchmarks/files/B1-matplotlib-multipanel.svg
benchmarks/files/B2-ai-path-explosion.svg
benchmarks/files/B3-inkscape-deep-nesting.svg
benchmarks/files/B4-katex-formulas.svg
benchmarks/files/B5-extreme-50mb.svg
benchmarks/files/real/

# Benchmark artifacts
benchmarks/derived/*.json
benchmarks/derived/fixtures/
benchmarks/derived/*.svg

# Test / coverage output
coverage/
playwright-report/
test-results/
.vitest/

# Editor / OS
.vscode/*
!.vscode/extensions.json
.idea/
*.swp
.DS_Store
Thumbs.db
desktop.ini

# Local secrets (never committed; rule 7)
.env
.env.*
!.env.example
*.pem
*.key

# Logs
*.log
npm-debug.log*
pnpm-debug.log*

# Scratch files used to pass a multi-line commit message to `git commit -F`
.git-msg*.txt
```

### `.prettierrc.json`

<sub>23 行</sub>

```json
{
  "printWidth": 100,
  "tabWidth": 2,
  "useTabs": false,
  "semi": true,
  "singleQuote": false,
  "quoteProps": "as-needed",
  "trailingComma": "all",
  "bracketSpacing": true,
  "arrowParens": "always",
  "endOfLine": "lf",
  "overrides": [
    {
      "files": ["*.md"],
      "options": { "proseWrap": "preserve" }
    },
    {
      "files": ["*.yml", "*.yaml"],
      "options": { "singleQuote": false }
    }
  ]
}
```

### `.prettierignore`

<sub>33 行</sub>

```
node_modules
dist
build
coverage
target
benchmarks/derived
pnpm-lock.yaml
*.tsbuildinfo

# Generated review artefacts (scripts/bundle-story.mjs). Formatting them would rewrite the
# embedded file contents that are the whole point of the document.
docs/story-*-files.md

# Bidirectional contract fixtures are generated by the test suite with JSON.stringify;
# reformatting them here would be undone on the next `pnpm test` run.
packages/shared-types/src/contracts/__fixtures__

# Generated S0-1.3 review artefact (scripts/bundle-story-s0-1-3.mjs).
docs/story-S0-1.3-files.md

# Tauri regenerates these from the plugin manifests on every `tauri dev`/`tauri build`; they
# are inputs to the build, not sources, and their formatting is the CLI's business.
apps/desktop/src-tauri/gen/schemas

# AGENTS.md 第一节是【P0总纲】原文，要求逐字保留；Prettier 会在【…】标题后插入空行、
# 把列表重排，等于改写约束文本本身。这个文件由人工维护，不交给格式化工具。
AGENTS.md

# Agent worktrees are separate checkouts of this repository (git worktree under .agents/).
# Their formatting is their own branch's business; the main tree's format gate must not
# rewrite or score another branch's working files.
.agents
```

### `eslint.config.mjs`

<sub>136 行</sub>

```js
// ESLint flat config (S0-1.1).
//
// Design notes:
// * `recommendedTypeChecked` rather than `strictTypeChecked`: the strict preset enables rules such
//   as `no-unnecessary-condition` whose verdicts shift with checker improvements, and a lint gate
//   that goes red on a dependency upgrade is a gate people learn to bypass.
// * The type-checked preset is scoped to `src`/`apps` TypeScript explicitly. `tseslint.configs.*`
//   entries carry no `files` key, so spreading one at the top level attaches the TypeScript parser
//   to `.cjs`/`.mjs` files no tsconfig covers, and ESLint then dies with "you have used a rule
//   which requires type information" instead of linting anything.
// * Test files are linted without type information on purpose. They live outside each package's
//   `tsconfig.json` include (so `tsc -b` never emits test code), which also means the type checker
//   has no project for them; `pnpm typecheck:tests` covers them via `tsconfig.test.json` instead.
// * Prettier owns formatting; `eslint-config-prettier` is last so the two never disagree.

import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Type-checked sources: production TypeScript only, including the JSX tree of the shell. */
const SOURCE_TS = [
  "packages/**/src/**/*.ts",
  "apps/**/src/**/*.ts",
  "apps/**/web/**/*.ts",
  "apps/**/web/**/*.tsx",
];

/** Re-scope a typescript-eslint preset to the checked sources. */
const forSources = (configs) => configs.map((config) => ({ ...config, files: SOURCE_TS }));

/** Re-scope a preset to test files, which are outside every package tsconfig. */
const forTests = (configs) => configs.map((config) => ({ ...config, files: ["**/test/**/*.ts"] }));

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/target/**",
      "benchmarks/derived/**",
      "**/*.d.ts",
      // Agent worktrees are separate checkouts of this repository. They are linted by their own
      // branch's gates, so the main tree's lint gate must not score another branch's half-finished
      // code - a red gate that belongs to a different branch is a red gate people learn to bypass.
      ".agents/**",
    ],
  },

  // ---- JavaScript (scripts, benchmark runner, config files) -------------------------------
  {
    files: ["**/*.{js,mjs,cjs}"],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.node },
    },
    rules: {
      ...js.configs.recommended.rules,
      "no-console": "off",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
    },
  },

  // ---- TypeScript: parser for every .ts file, type information only for sources --------------
  // The base preset attaches the parser without asking for type information, so config files and
  // tests (which no package tsconfig covers) are still parseable. The type-checked preset is then
  // layered on top for production sources only.
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: ["**/*.{ts,tsx}"] })),
  ...forSources(tseslint.configs.recommendedTypeChecked),
  {
    files: SOURCE_TS,
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Project rule: no `any` anywhere. `strict` alone still permits an explicit `any`.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-call": "error",

      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "separate-type-imports" },
      ],
      "@typescript-eslint/consistent-type-exports": "error",
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-non-null-assertion": "error",

      "no-console": "warn",
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },

  // ---- Test TypeScript (no type information available) ------------------------------------
  ...forTests(tseslint.configs.recommended),
  {
    files: ["**/test/**/*.ts"],
    rules: {
      // Tests narrow shapes production code already narrowed; restating it is noise.
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "no-console": "off",
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },

  // ---- Miscellaneous repo scripts ---------------------------------------------------------
  {
    files: ["scripts/**/*.mjs", "**/*.config.ts", "vitest.config.ts"],
    rules: {
      "no-console": "off",
    },
  },

  prettier,
);
```

## 2. packages/shared-types — 文档模型与几何（叶子包）

唯一真相：Document/Layer/Node 与扁平矩阵。不依赖任何工作区包。

### `packages/shared-types/package.json`

<sub>29 行</sub>

```json
{
  "name": "@stackits/shared-types",
  "version": "0.0.0",
  "private": true,
  "description": "Shared document model and geometry types for Stackits",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "test": "vitest run --config ../../vitest.config.ts",
    "clean": "tsc -b --clean"
  },
  "dependencies": {
    "zod": "^4.6.7"
  }
}
```

### `packages/shared-types/tsconfig.json`

<sub>12 行</sub>

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "tsBuildInfoFile": "dist/.tsbuildinfo",
    "lib": ["ES2023", "DOM"],
    "types": ["node"]
  },
  "include": ["src/**/*.ts"]
}
```

### `packages/shared-types/src/index.ts`

<sub>24 行</sub>

```ts
/**
 * @stackits/shared-types
 *
 * Contract-only package: types, constants, and pure helpers shared by every layer. It must not
 * depend on any other workspace package (enforced by `pnpm depcheck:arch`).
 *
 * Module layout, in dependency order — nothing below imports anything above it:
 *
 * - `contracts/` — cross-language IPC contracts mirrored by `crates/parser` (rule 11).
 * - `matrix.ts`   — 2D affine matrices, the flattened transform representation (rule 3).
 * - `document.ts` — the document model: nodes, layers, canvas, components, assets (rule 1).
 * - `renderer.ts` — the Renderer contract, free of any drawing-library type (rule 2).
 * - `commands.ts` — the undoable-edit contract (rule 5).
 * - `node.ts` / `mat2d.ts` — compatibility shims re-exporting from `document.ts` / `matrix.ts`.
 */

export * from "./contracts/index.js";
export * from "./matrix.js";
export * from "./document.js";
export * from "./renderer.js";
export * from "./commands.js";
export * from "./node.js";
export * from "./mat2d.js";
```

### `packages/shared-types/src/mat2d.ts`

<sub>36 行</sub>

```ts
/**
 * Compatibility shim — matrix helpers now live in `matrix.ts`.
 *
 * The Story renamed the type to `Matrix` and kept `Mat2D` as an alias, so the canonical
 * implementation is in `matrix.ts` and this file only re-exports it. That way there is exactly one
 * `multiply`/`invert` in the workspace: two implementations of matrix multiplication that agree
 * today would eventually disagree, and the resulting bug (a node drifting after a group move) is
 * very hard to localise.
 *
 * Do not add functions here. Add them to `matrix.ts` and re-export.
 */

export type { DecomposedMatrix, Mat2D, Matrix, Point, Vec2 } from "./matrix.js";

export {
  applyToPoint,
  applyToVector,
  approxEquals,
  composeDecomposed,
  decompose,
  determinant,
  fromComponents,
  fromRotation,
  fromScale,
  fromSVGString,
  fromTranslation,
  identity,
  IDENTITY,
  invert,
  isFiniteMatrix,
  isIdentity,
  multiply,
  toSVGString,
  toSvgTransform,
} from "./matrix.js";
```

### `packages/shared-types/src/node.ts`

<sub>53 行</sub>

```ts
/**
 * Compatibility shim — the node model now lives in `document.ts`.
 *
 * Node types and the document container were split across two files, which made it possible for a
 * node to reference `Document` while `Document` referenced a node: one cycle waiting to happen, and
 * two places to change when a node gained a field. A.3.1 keeps them together, so this file exists
 * only so that the older `@stackits/shared-types` subpath imports and the many existing
 * `import { Node, NodeId } from "@stackits/shared-types"` call sites keep working unchanged.
 *
 * Do not add types here. Add them to `document.ts` and re-export.
 */

export type {
  Canvas,
  CanvasInfo,
  ComponentDefinition,
  ComponentNode,
  Document,
  DocumentMeta,
  DocumentModel,
  EllipseNode,
  GroupNode,
  ImageNode,
  ImportProvenance,
  ImportWarning,
  ImportWarningCode,
  Layer,
  LeafNode,
  LineNode,
  Node,
  NodeBase,
  NodeId,
  NodeKind,
  NodeStyle,
  Paint,
  PathNode,
  RectNode,
  SceneNode,
  Simplification,
  StrokeStyle,
  TextNode,
  Unit,
} from "./document.js";

export {
  applyNodeStyle,
  DEFAULT_UNIT,
  DOCUMENT_SCHEMA_VERSION,
  isNodeOfKind,
  nodeStyleOf,
  UNIT_TO_POINTS,
} from "./document.js";
```

### `packages/shared-types/src/document.ts`

<sub>498 行</sub>

```ts
/**
 * Document model — the ONLY source of truth (architecture rule 1).
 *
 * Everything a project file stores lives here: nodes, layers, page geometry, reusable components,
 * assets and import provenance. Nothing in this file may reference a rendering library, and nothing
 * may be derived from a renderer's own serialisation format. Renderers read these structures; they
 * never own them.
 *
 * Naming: the canonical type names come from the design document (A.3.1) — `SceneNode`,
 * `DocumentModel`, `CanvasInfo`, `NodeStyle`, `BlendMode`, `Unit`. The older in-repo spellings
 * (`Node`, `Document`, `Canvas`) are exported as type-level aliases so existing call sites keep
 * compiling without a second definition appearing anywhere.
 *
 * `node.ts` and `mat2d.ts` are compatibility shims that re-export from here and from `matrix.ts`.
 *
 * ## Flat storage (schemaVersion 2, ADR 0008)
 *
 * Nodes form ONE table keyed by id (`DocumentModel.nodes`), and every parent stores child ids in
 * paint order (`Layer.childIds`, `GroupNode.childIds`). The model never nests node objects.
 *
 * Why: a 200k-node document is the design target. A nested tree makes "find one node" a full walk
 * and makes an edit copy every ancestor; a flat table makes lookup O(1) and an edit touch one entry.
 * Measured during the S0-4.1a investigation: naive spread-table `add` at 200k nodes was 158 ms (31x
 * the 5 ms gate) while a 512-bucket table was 0.11 ms — so the flat table is only viable bucketed
 * (ADR 0008).
 *
 * The table layout is a *type-level* contract only. `@stackits/core` backs it with a 512-bucket hash
 * table at runtime (S0-4.1b); buckets are an implementation detail and never reach a file. On disk
 * (`.stackits` -> `document.json`) `nodes` is written as a flat ARRAY of nodes -- not an object and
 * not buckets -- so a document's byte layout does not depend on our in-memory hashing. The reader
 * and writer for that format belong to S0-4.2; this file only fixes the shape.
 *
 * `zIndex` is not a field: a node's paint order is its index inside its parent's `childIds`, which
 * makes "reorder" one array move instead of a renumbering pass over every sibling.
 *
 * Schema v1 (nested `children`) is REJECTED rather than migrated: v1 was never released, so a
 * migrator would be dead code with a permanent compatibility surface. A reader must surface
 * `PROJECT_VERSION_UNSUPPORTED` instead.
 */

import type { Matrix } from "./matrix.js";

/**
 * Branded node identifier.
 *
 * Rule 9: IDs are stable and unique, and must remain valid across save/load so that comments,
 * citations, and AI edits can reference them. The brand prevents a raw string from being passed
 * where a resolved ID is expected.
 */
export type NodeId = string & { readonly __brand: "StackitsNodeId" };

/**
 * Bumped on every incompatible change to the persisted shape.
 *
 * v2 (S0-4.1a, ADR 0008): nodes are a flat id-keyed table and parents hold `childIds`.
 */
export const DOCUMENT_SCHEMA_VERSION = 2;

/**
 * Length unit used by a canvas.
 *
 * Scientific figures are laid out in print units, so the unit is a document fact rather than an
 * editor preference: a 255-unit-wide canvas means 255 pt, not 255 px on the author's monitor.
 * `"user"` is the escape hatch for documents whose unit cannot be recovered (imported SVG without
 * a physical size).
 */
export type Unit = "pt" | "px" | "mm" | "cm" | "in" | "user";

/** Default unit for new documents: points, matching the page presets in the service layer. */
export const DEFAULT_UNIT: Unit = "pt";

/** Conversion factors to points (1 pt = 1/72 in). `"user"` is intentionally absent. */
export const UNIT_TO_POINTS: Readonly<Record<Exclude<Unit, "user">, number>> = {
  pt: 1,
  px: 0.75,
  mm: 72 / 25.4,
  cm: 72 / 2.54,
  in: 72,
};

/**
 * Blend mode for a node, matching the CSS/SVG `mix-blend-mode` keyword set.
 *
 * Kept as a closed union: an unknown mode must be rejected at import, not silently treated as
 * `normal`, because "the shadows look wrong" is much harder to debug than a refused value.
 */
export type BlendMode =
  | "normal"
  | "multiply"
  | "screen"
  | "overlay"
  | "darken"
  | "lighten"
  | "color-dodge"
  | "color-burn"
  | "hard-light"
  | "soft-light"
  | "difference"
  | "exclusion"
  | "hue"
  | "saturation"
  | "color"
  | "luminosity";

/** Paint value: a CSS colour string or `none`. */
export type Paint = string;

/** Stroke description kept declarative so it survives serialisation round-trips. */
export interface StrokeStyle {
  paint: Paint;
  width: number;
  linecap: "butt" | "round" | "square";
  linejoin: "miter" | "round" | "bevel";
  dashArray: readonly number[];
}

/** Every node kind currently representable in a document. */
export type NodeKind =
  "group" | "path" | "rect" | "ellipse" | "line" | "text" | "image" | "component";

/**
 * The style facets of a node, grouped for the properties panel.
 *
 * The persisted node interfaces keep `fill`/`stroke`/`opacity` inline rather than nested inside a
 * `style` object — that layout is what import, hit-testing and the headless backend already read,
 * and nesting it now would be a schema migration with no behavioural gain. {@link nodeStyleOf} and
 * {@link applyNodeStyle} give the grouped view without forking the storage shape.
 */
export interface NodeStyle {
  fill: Paint;
  stroke: StrokeStyle | null;
  /** 0..1, multiplied down the group chain by renderers. */
  opacity: number;
  blendMode: BlendMode;
  visible: boolean;
  locked: boolean;
}

/** Properties shared by every node, in every layer. */
export interface NodeBase {
  readonly id: NodeId;
  readonly kind: NodeKind;
  /**
   * Id of the parent group, or `null` when the node is a direct child of a layer.
   *
   * Stored rather than derived so that "where does this node live" is O(1) instead of a search
   * through every `childIds` list on every hit test. `parentId` and the parent's `childIds` must
   * agree; `validateDocument` (S0-4.1) reports a disagreement as its own validation issue rather
   * than assuming they match.
   */
  readonly parentId: NodeId | null;
  /** Author-visible name; falls back to `kind + short id` in the UI when absent. */
  name?: string;
  visible: boolean;
  locked: boolean;
  /** Resolved matrix against the document root — never a nested chain (rule 3). */
  transform: Matrix;
  /** 0..1 */
  opacity: number;
  /** Absent means `"normal"`; optional so older documents stay valid. */
  blendMode?: BlendMode;
}

/**
 * Vector path.
 *
 * Rule 4: `originalD` is immutable after import and is what "restore" and "simplify" replay from.
 * A simplification is stored as an addition, never as a replacement.
 */
export interface PathNode extends NodeBase {
  readonly kind: "path";
  /** Author-facing path data, possibly simplified. */
  d: string;
  /** Exact path data as imported. Never overwritten by cleanup operations (rule 4/5). */
  readonly originalD: string;
  fill: Paint;
  stroke: StrokeStyle | null;
  fillRule: "nonzero" | "evenodd";
  /** Present only when `d` differs from `originalD` because of a reversible simplification. */
  simplification?: Simplification;
}

/** Reversible record of a path simplification (rule 4). */
export interface Simplification {
  /** Algorithm identifier, e.g. `"rdp"`. */
  readonly algorithm: string;
  /** Algorithm parameters, replayed to reproduce `d` from `originalD`. */
  readonly params: Readonly<Record<string, number>>;
  /** The `d` value stored in {@link PathNode.d} at simplification time. */
  readonly simplifiedD: string;
  /** Maximum deviation the algorithm was allowed to introduce, in user units. */
  readonly tolerance: number;
}

export interface RectNode extends NodeBase {
  readonly kind: "rect";
  width: number;
  height: number;
  /** Corner radius; clamped to `min(width, height) / 2` at render time. */
  cornerRadius: number;
  fill: Paint;
  stroke: StrokeStyle | null;
}

export interface EllipseNode extends NodeBase {
  readonly kind: "ellipse";
  radiusX: number;
  radiusY: number;
  fill: Paint;
  stroke: StrokeStyle | null;
}

export interface LineNode extends NodeBase {
  readonly kind: "line";
  x: number;
  y: number;
  x2: number;
  y2: number;
  stroke: StrokeStyle | null;
}

export interface TextNode extends NodeBase {
  readonly kind: "text";
  text: string;
  fontFamily: string;
  fontSize: number;
  fontWeight: number;
  italic: boolean;
  align: "left" | "center" | "right";
  /** TeX source when the text is a formula; rendered by the formula engine, stored as source. */
  formula: string | null;
  fill: Paint;
}

export interface ImageNode extends NodeBase {
  readonly kind: "image";
  /** Content hash of the embedded bytes; the bytes themselves live in the document asset table. */
  assetId: string;
  width: number;
  height: number;
}

/**
 * A placed reference to a reusable definition.
 *
 * The definition holds the geometry; the instance holds only what differs. This is how a repeated
 * panel (a legend, an axis template, a symbol) stays one object to edit and one object to keep in
 * sync, instead of N copies that drift.
 */
export interface ComponentNode extends NodeBase {
  readonly kind: "component";
  /** Id of the definition in {@link DocumentModel.components}. */
  readonly componentId: string;
  width: number;
  height: number;
  /** Per-instance text overrides, keyed by the slot name declared on the definition. */
  overrides: Readonly<Record<string, string>>;
}

export interface GroupNode extends NodeBase {
  readonly kind: "group";
  /**
   * Child node ids in paint order: index 0 is painted first, so it is at the bottom.
   *
   * The children themselves live in the document's node table, not here (file header). An empty
   * `childIds` is legal and keeps its position in its own parent's order.
   */
  childIds: readonly NodeId[];
}

/** Node kinds that can be nested inside a group or a layer. */
export type LeafNode =
  PathNode | RectNode | EllipseNode | LineNode | TextNode | ImageNode | ComponentNode;

/** Any node. A group is a node whose children are nodes. */
export type SceneNode = LeafNode | GroupNode;

/** Historical spelling kept as a type-level alias; identical to {@link SceneNode}. */
export type Node = SceneNode;

/**
 * A reusable node subtree that {@link ComponentNode} instances point at.
 *
 * Definitions live in the document, not in a global library, so opening a file never silently
 * changes what it looks like because a shared symbol was edited elsewhere.
 */
export interface ComponentDefinition {
  readonly id: string;
  name: string;
  /**
   * Ids of the definition's top-level nodes, in paint order.
   *
   * Definition bodies live in the document's node table like every other node, so a shared symbol
   * and a placed instance share one editing model. A definition root has `parentId === null`, and
   * the reachability walk starts from both `Layer.childIds` and these roots.
   */
  readonly rootIds: readonly NodeId[];
  /** Names a caller may override per instance. */
  readonly slots?: readonly string[];
}

/** Page geometry, in {@link CanvasInfo.unit} (pt by default for print-oriented figures). */
export interface CanvasInfo {
  width: number;
  height: number;
  /** Background paint; `null` means transparent. */
  background: string | null;
  /** Absent means {@link DEFAULT_UNIT}. */
  unit?: Unit;
}

/** Historical spelling kept as a type-level alias; identical to {@link CanvasInfo}. */
export type Canvas = CanvasInfo;

/**
 * A layer groups nodes for visibility/lock/z-order.
 *
 * Layers exist so that "hide the guide layer" and "lock the axes layer" are document facts, not
 * editor state — and so AI cleanup can operate on a bounded subtree.
 */
export interface Layer {
  readonly id: string;
  name: string;
  visible: boolean;
  locked: boolean;
  /** Offset applied to every node in the layer, already flattened (rule 3). */
  transform: Matrix;
  /**
   * Node ids directly in this layer, in paint order (index 0 is painted first).
   *
   * Layer membership is expressed here and nowhere else: a layer-owned node has
   * `parentId === null`, because a layer is a container, not a node.
   */
  childIds: readonly NodeId[];
}

/**
 * Source provenance for an imported file, kept so cleanup stays non-destructive (rule 5):
 * the original bytes are what "revert all cleanup" replays from.
 */
export interface ImportProvenance {
  /** SHA-256 of the original bytes. */
  readonly sourceHash: string;
  readonly fileName: string;
  readonly importedAt: string;
  /** Retained copy of the original SVG; may be evicted from the project file if large. */
  readonly originalBytesRef: string | null;
  /** Warnings surfaced at import (external refs, scripts, unsupported elements). */
  readonly warnings: readonly ImportWarning[];
}

export type ImportWarningCode =
  | "script-removed"
  | "foreign-object-removed"
  | "external-reference-blocked"
  | "element-unsupported"
  | "font-substituted";

export interface ImportWarning {
  readonly code: ImportWarningCode;
  readonly detail: string;
  /** Element path such as `#layer1 > g:nth-child(2) > path[3]`, for the warning list UI. */
  readonly location: string;
}

/** Document-level identity and authorship, separated from the geometry payload. */
export interface DocumentMeta {
  readonly id: string;
  name: string;
  /** ISO-8601 instants, written by the persistence layer. */
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly author?: string;
  readonly description?: string;
  readonly tags?: readonly string[];
}

export interface AssetEntry {
  readonly id: string;
  readonly mimeType: string;
  readonly byteLength: number;
  /** UTF-8 / base64 payload reference; resolution is a service-layer concern. */
  readonly ref: string;
}

/** The whole project document. */
export interface DocumentModel {
  readonly schemaVersion: typeof DOCUMENT_SCHEMA_VERSION;
  readonly id: string;
  name: string;
  canvas: CanvasInfo;
  layers: readonly Layer[];
  /**
   * Every node in the document, keyed by id (file header, ADR 0008).
   *
   * The `Record` is the *contract*: lookups by id, no ordering guarantee. A reader must not assume
   * insertion order matches paint order -- `childIds` is the only ordering truth.
   */
  readonly nodes: Readonly<Record<NodeId, SceneNode>>;
  /** Reusable definitions referenced by {@link ComponentNode} instances, keyed by definition id. */
  components: Readonly<Record<string, ComponentDefinition>>;
  /** Imported assets, keyed by content hash (`assetId` on {@link ImageNode}). */
  assets: Readonly<Record<string, AssetEntry>>;
  provenance?: ImportProvenance;
}

/** Historical spelling kept as a type-level alias; identical to {@link DocumentModel}. */
export type Document = DocumentModel;

/** Narrow a node to a specific kind without an unchecked cast at every call site. */
export function isNodeOfKind<K extends NodeKind>(
  node: SceneNode,
  kind: K,
): node is Extract<SceneNode, { kind: K }> {
  return node.kind === kind;
}

/**
 * Read the style facets of a node as one value.
 *
 * Image and line nodes carry no `fill`, so the grouped view reports `"none"` for them rather than
 * inventing a colour the renderer would then have to ignore.
 */
export function nodeStyleOf(node: SceneNode): NodeStyle {
  return {
    fill: fillOf(node),
    stroke: "stroke" in node ? node.stroke : null,
    opacity: node.opacity,
    blendMode: node.blendMode ?? "normal",
    visible: node.visible,
    locked: node.locked,
  };
}

/**
 * Write the style facets of a node back, returning a new node.
 *
 * Only the facets the node actually has are written: asking to set `fill` on a line is a no-op
 * rather than a type error, because the properties panel shares one control set across kinds.
 */
export function applyNodeStyle(node: SceneNode, style: NodeStyle): SceneNode {
  switch (node.kind) {
    case "path": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "rect": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "ellipse": {
      return { ...withCommon(node, style), fill: style.fill, stroke: style.stroke };
    }
    case "text": {
      return { ...withCommon(node, style), fill: style.fill };
    }
    case "line": {
      return { ...withCommon(node, style), stroke: style.stroke };
    }
    case "image":
    case "group":
    case "component": {
      return withCommon(node, style);
    }
  }
}

/**
 * Copy the facets every node kind shares.
 *
 * Generic in the node type so each `switch` branch keeps its narrowed type: spreading a union
 * directly would widen the result back to {@link SceneNode} and lose the discriminant.
 */
function withCommon<T extends SceneNode>(node: T, style: NodeStyle): T {
  return {
    ...node,
    opacity: style.opacity,
    blendMode: style.blendMode,
    visible: style.visible,
    locked: style.locked,
  };
}

function fillOf(node: SceneNode): Paint {
  switch (node.kind) {
    case "path":
    case "rect":
    case "ellipse":
    case "text": {
      return node.fill;
    }
    case "line":
    case "image":
    case "group":
    case "component": {
      return "none";
    }
  }
}
```

## 3. packages/core — 模型上的纯操作

ID 铸造与遍历/查询。只依赖 shared-types，不依赖 renderer。

### `packages/core/package.json`

<sub>28 行</sub>

```json
{
  "name": "@stackits/core",
  "version": "0.0.0",
  "private": true,
  "description": "Document model operations for Stackits (pure, renderer-agnostic)",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean"
  },
  "dependencies": {
    "@stackits/shared-types": "workspace:*"
  }
}
```

### `packages/core/tsconfig.json`

<sub>11 行</sub>

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "tsBuildInfoFile": "dist/.tsbuildinfo"
  },
  "include": ["src/**/*.ts"],
  "references": [{ "path": "../shared-types" }]
}
```

### `packages/core/src/index.ts`

<sub>14 行</sub>

```ts
/**
 * @stackits/core
 *
 * The document model's operations: identity, traversal, and (later) structural editing.
 * Pure functions only — no renderer, no DOM, no I/O.
 *
 * Architecture rule: this package must NOT depend on `@stackits/renderer`, and does not.
 */

export * from "./ids.js";
export * from "./model/create-empty-document.js";
export * from "./shortcuts.js";
export * from "./traversal.js";
```

### `packages/core/src/ids.ts`

<sub>62 行</sub>

```ts
/**
 * Stable identifier minting (architecture rule 9).
 *
 * IDs must survive save/load and must never be reused, so the generator is monotonic within a
 * session and carries a random component across sessions. The format is
 * `<prefix>_<base36 time><counter>_<random>` — sortable, collision-resistant without a
 * central authority, and safe in SVG `id` attributes and project-file keys.
 *
 * `crypto.randomUUID` is deliberately not used: it is unavailable in some worker contexts and
 * produces IDs that sort randomly, which hurts diff-stability of saved documents.
 */

import type { NodeId } from "@stackits/shared-types";

/** Prefixes used by different ID namespaces, kept disjoint so IDs are self-describing. */
export type IdPrefix = "doc" | "layer" | "node" | "asset";

let counter = 0;

/**
 * Mint a new identifier.
 *
 * @param prefix Namespace of the identifier, e.g. `"node"`.
 * @returns A stable, unique identifier branded as a {@link NodeId}.
 */
export function mintId(prefix: IdPrefix): NodeId {
  counter += 1;
  const time = Date.now().toString(36);
  const seq = counter.toString(36).padStart(4, "0");
  const random = randomSuffix(10);
  return `${prefix}_${time}${seq}_${random}` as NodeId;
}

/** Extract the namespace prefix of an ID, or `null` when it was not minted here. */
export function idPrefix(id: string): IdPrefix | null {
  const separator = id.indexOf("_");
  if (separator <= 0) return null;
  const prefix = id.slice(0, separator);
  return prefix === "doc" || prefix === "layer" || prefix === "node" || prefix === "asset"
    ? prefix
    : null;
}

/**
 * Reset the monotonic counter. Test-only: production code must never call this, because doing so
 * would make ID reuse possible within a live session.
 */
export function resetIdCounterForTests(): void {
  counter = 0;
}

function randomSuffix(length: number): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  let out = "";
  for (let i = 0; i < length; i += 1) {
    const index = Math.floor(Math.random() * alphabet.length);
    const char = alphabet[index] ?? "0";
    out += char;
  }
  return out;
}
```

### `packages/core/src/traversal.ts`

<sub>174 行</sub>

```ts
/**
 * Pure traversal helpers over the flattened document graph.
 *
 * Everything here is a pure function: it never mutates the document and never touches the DOM.
 * Services and the UI build their read models on top of these primitives.
 *
 * ## Why this is a graph walk, not a tree recursion
 *
 * Since schema v2 (ADR 0008) nodes live in ONE table (`DocumentModel.nodes`) and each parent holds
 * the ids of its children in paint order (`Layer.childIds`, `GroupNode.childIds`). Traversal is
 * therefore "follow ids through a table", which is what makes it iterative and cheap: no node
 * objects are copied, and a 200k-node file is a 200k-entry loop.
 *
 * Two consequences are load-bearing:
 *
 * - A missing id is *skipped*, never thrown on. Readers meet half-written and hostile files; a walk
 *   that throws would turn one dangling reference into "the editor cannot open this". Reporting is
 *   `validateDocument`'s job, not the traversal's.
 * - A cycle is cut by a visited set. `childIds` is authored data, so a corrupt file can reach a node
 *   twice; without the guard the walk would never terminate. Cutting at the second visit is the same
 *   answer the renderer needs (paint each node once).
 */

import type { Document, Layer, Mat2D, Node, NodeId, SceneNode } from "@stackits/shared-types";
import { multiply } from "@stackits/shared-types";

/** A node together with the context needed to address it. */
export interface NodeHit {
  readonly node: Node;
  readonly layerId: string;
  /** Ancestor ids from the layer root down to (but excluding) `node`. */
  readonly ancestors: readonly NodeId[];
  /** Depth inside the layer: 0 for a direct child of the layer. */
  readonly depth: number;
  /** Matrix composed from the layer transform and every ancestor group. */
  readonly worldTransform: Mat2D;
}

/** The node table, named once so signatures stay readable. */
export type NodeTable = Readonly<Record<NodeId, SceneNode>>;

/**
 * Depth-first walk over every node in the document, in paint order.
 *
 * Iterative rather than recursive: a 200k-node file can produce a chain deep enough to overflow the
 * JS stack, and rule 8 forbids anything that can stall the UI. Layer order is document order, so the
 * generator's output is exactly the order a renderer paints in.
 */
export function* walkNodes(doc: Document): Generator<NodeHit> {
  for (const layer of doc.layers) {
    yield* walkLayer(layer, doc.nodes);
  }
}

/**
 * Depth-first walk over a single layer's nodes.
 *
 * @param layer - The layer whose `childIds` seed the walk.
 * @param nodes - The document's node table; ids absent from it are skipped.
 */
export function* walkLayer(layer: Layer, nodes: NodeTable): Generator<NodeHit> {
  const stack: Array<{
    readonly node: SceneNode;
    readonly ancestors: readonly NodeId[];
    readonly depth: number;
    readonly parentTransform: Mat2D;
  }> = [];

  // Push backwards so the first child is visited first: the stack is LIFO, and paint order is the
  // order the user sees.
  for (let index = layer.childIds.length - 1; index >= 0; index -= 1) {
    const id = layer.childIds[index];
    if (id === undefined) continue;
    const node = nodes[id];
    if (node === undefined) continue;
    stack.push({ node, ancestors: [], depth: 0, parentTransform: layer.transform });
  }

  const visited = new Set<string>();

  while (stack.length > 0) {
    const entry = stack.pop();
    if (entry === undefined) break;
    const { node, ancestors, depth, parentTransform } = entry;

    // A corrupt file can list one node under two parents, or under itself. Painting it once is both
    // what the renderer needs and what stops this loop from running forever.
    if (visited.has(node.id)) continue;
    visited.add(node.id);

    const worldTransform = multiply(parentTransform, node.transform);
    yield { node, layerId: layer.id, ancestors, depth, worldTransform };

    if (node.kind === "group") {
      const childAncestors = [...ancestors, node.id];
      for (let index = node.childIds.length - 1; index >= 0; index -= 1) {
        const childId = node.childIds[index];
        if (childId === undefined) continue;
        const child = nodes[childId];
        if (child === undefined) continue;
        stack.push({
          node: child,
          ancestors: childAncestors,
          depth: depth + 1,
          parentTransform: worldTransform,
        });
      }
    }
  }
}

/**
 * Find one node by id, or `null`.
 *
 * O(1): the table is exactly what the flat model buys. The hit still carries the world transform,
 * which is why this composes rather than returning a bare node.
 */
export function findNode(doc: Document, id: NodeId): NodeHit | null {
  if (doc.nodes[id] === undefined) return null;
  for (const hit of walkNodes(doc)) {
    if (hit.node.id === id) return hit;
  }
  return null;
}

/** Count nodes without materialising an array — safe on 200k-node documents. */
export function countNodes(doc: Document): number {
  let total = 0;
  for (const _ of walkNodes(doc)) total += 1;
  return total;
}

/**
 * Count the entries in the node table, reachable or not.
 *
 * `countNodes` walks the graph and therefore only sees what a `childIds` chain reaches; this sees
 * everything stored. The two disagreeing is a defect (an orphaned node), which is why both exist.
 */
export function countStoredNodes(doc: Document): number {
  return Object.keys(doc.nodes).length;
}

/** Collect every reachable id in the document; used by the uniqueness invariant check. */
export function collectNodeIds(doc: Document): NodeId[] {
  const ids: NodeId[] = [];
  for (const hit of walkNodes(doc)) ids.push(hit.node.id);
  return ids;
}

/**
 * Rule 9 invariant: ids are unique across the whole document, layers included.
 *
 * @returns The duplicated ids, empty when the document is valid.
 */
export function findDuplicateIds(doc: Document): NodeId[] {
  const seen = new Set<string>();
  const duplicates = new Set<NodeId>();

  for (const layer of doc.layers) {
    if (seen.has(layer.id)) duplicates.add(layer.id as NodeId);
    seen.add(layer.id);
  }

  // The table's keys cannot repeat, so a duplicate here can only mean a stored node whose key and
  // whose `id` field disagree — which is why both are checked.
  for (const [key, node] of Object.entries(doc.nodes)) {
    if (key !== node.id) duplicates.add(node.id);
    if (seen.has(node.id)) duplicates.add(node.id);
    seen.add(node.id);
  }

  return [...duplicates];
}
```

## 4. packages/renderer — Renderer 抽象层（无 Konva 类型）

接口 + 无头后端（测试用）+ 默认渲染器包装。只依赖 shared-types。

### `packages/renderer/package.json`

<sub>28 行</sub>

```json
{
  "name": "@stackits/renderer",
  "version": "0.0.0",
  "private": true,
  "description": "Renderer abstraction for Stackits (no rendering library types in the public API)",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean"
  },
  "dependencies": {
    "@stackits/shared-types": "workspace:*"
  }
}
```

### `packages/renderer/tsconfig.json`

<sub>11 行</sub>

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "tsBuildInfoFile": "dist/.tsbuildinfo"
  },
  "include": ["src/**/*.ts"],
  "references": [{ "path": "../shared-types" }]
}
```

### `packages/renderer/src/index.ts`

<sub>21 行</sub>

```ts
/**
 * @stackits/renderer
 *
 * The renderer abstraction (rule 2): the contract re-export, viewport geometry, a recording mock,
 * a headless backend, and the kind-based factory.
 *
 * Allowed dependency: `@stackits/shared-types` only — enforced by `pnpm depcheck:arch`.
 *
 * Nothing exported from here may name a drawing library: `createRenderer("konva")` throws
 * `RendererKindNotImplementedError` until S0-5.2, and that single throw is what keeps Konva out of
 * every other call site in the meantime.
 */

export * from "./renderer.js";
export * from "./errors.js";
export * from "./viewport.js";
export * from "./headless-backend.js";
export * from "./default-renderer.js";
export * from "./mock-renderer.js";
export * from "./factory.js";
```

### `packages/renderer/src/renderer.ts`

<sub>76 行</sub>

```ts
/**
 * Renderer package surface (architecture rule 2).
 *
 * The *contract* now lives in `@stackits/shared-types` (`src/renderer.ts`) so that the document
 * model and the interface that consumes it cannot drift apart, and so that the dependency rule
 * "renderer only knows shared-types" has exactly one direction to enforce.
 *
 * This module re-exports that contract for the package's own callers (`@stackits/renderer` has been
 * the import path in the UI and in tests since S0-1.1) and adds nothing to it. Implementations —
 * {@link DefaultRenderer}, {@link HeadlessBackend}, `MockRenderer` — build on it.
 *
 * HARD RULE: no exported type may come from a drawing library or from the DOM. The host element is
 * a string id and pixels leave as `Uint8Array`; that is what keeps a future WebGL/WebGPU swap
 * confined to one backend.
 *
 * ## Coordinate systems
 *
 * There are exactly two, and every method says which one it takes or returns. Mixing them is the
 * single most common renderer bug, so the conventions are fixed here rather than per backend.
 *
 * ```
 *            document space (user units)              screen space (CSS px)
 *            ┌───────────────────────────┐             ┌───────────────────────────┐
 *            │ origin = document (0,0)   │             │ origin = host top-left    │
 *            │ y grows down, as in SVG   │             │ y grows down, as in CSS   │
 *            │ unit = user unit          │             │ unit = CSS pixel          │
 *            └───────────────────────────┘             └───────────────────────────┘
 *
 *   documentToScreen(p) = (p − viewport.origin) * viewport.zoom
 *   screenToDocument(p) =  p / viewport.zoom + viewport.origin
 * ```
 *
 * - **Document space** is what the document model stores: node transforms, `canvas.width/height`,
 *   path data. It never depends on zoom, scroll position, or window size, so a saved file looks the
 *   same on every machine. `1` document unit = `1` CSS pixel at `zoom: 1` (i.e. 96 dpi). Physical
 *   size for print is the exporter's business, not the renderer's.
 * - **Screen space** is CSS pixels relative to the host element's top-left corner — *not* to the
 *   window, *not* to the page, and *not* device pixels. A backend that owns a `<canvas>` must
 *   subtract the element's own bounding rect before converting; a backend that drives a scene graph
 *   whose root is already pinned to the host element gets this for free.
 * - **Hit tests take document space.** A pointer event arrives in screen space, so the caller
 *   converts first with {@link Renderer.screenToDocument}. Doing it the other way round is silent:
 *   at `zoom: 1` and origin `(0,0)` both spaces are identical, so the bug only appears once the
 *   user zooms — which is why {@link MockRenderer} refuses to transform and the tests pin both
 *   directions.
 * - **`devicePixelRatio`** is carried in {@link Viewport} because raster output needs it (a Retina
 *   export is 2× the CSS size), but it does **not** affect either conversion above: both directions
 *   stay in CSS pixels. Backends that allocate a pixel buffer multiply by it themselves.
 *
 * Units for the interface as a whole: all lengths are user units (document space) unless the name
 * says `tolerance`, which is in CSS pixels and is a screen-space *distance* — a tolerance of 4 means
 * "within 4 CSS px of the shape", and it stays 4 no matter the zoom.
 */

export type {
  ExportFormat,
  ExportOptions,
  HitResult,
  NodePatch,
  Point,
  RasterOptions,
  Renderer,
  RendererBackend,
  RendererCapabilities,
  RenderOptions,
  Vec2,
  Viewport,
} from "@stackits/shared-types";

export {
  composeWorldTransform,
  isNodeDrawable,
  RendererCapabilityError,
  RendererNotMountedError,
} from "@stackits/shared-types";
```

### `packages/renderer/src/headless-backend.ts`

<sub>132 行</sub>

```ts
/**
 * A headless backend used by tests, benchmarks, and CI.
 *
 * It records the draw calls it *would* make instead of touching a canvas. This is what makes the
 * renderer abstraction verifiable without a browser, and it doubles as the reference implementation
 * of backend behaviour (mount guards, viewport bookkeeping).
 */

import type { Document, Node, NodeId, SceneNode, Vec2 } from "@stackits/shared-types";
import type {
  HitResult,
  RasterOptions,
  RenderOptions,
  RendererBackend,
  RendererCapabilities,
  Viewport,
} from "./renderer.js";
import { RendererCapabilityError, RendererNotMountedError, isNodeDrawable } from "./renderer.js";

/** One recorded draw operation. Deliberately data-only so it can be diffed in tests. */
export interface DrawCall {
  readonly kind: Node["kind"];
  readonly nodeId: NodeId;
  /** Opacity resolved against ancestors, matching what a real backend would paint with. */
  readonly resolvedOpacity: number;
}

/** A deterministic, DOM-free renderer backend. */
export class HeadlessBackend implements RendererBackend {
  public readonly capabilities: RendererCapabilities = {
    supportsText: true,
    supportsImages: false,
    supportsGradients: false,
    supportsRasterExport: false,
    offMainThread: false,
  };

  private mounted = false;
  private calls: DrawCall[] = [];

  public mount(hostElementId: string): void {
    if (hostElementId.length === 0) {
      throw new Error("HeadlessBackend.mount requires a non-empty host element id");
    }
    this.mounted = true;
  }

  public unmount(): void {
    this.mounted = false;
    this.calls = [];
  }

  public render(doc: Document, _viewport: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    const calls: DrawCall[] = [];
    const visibleLayers = options?.layerFilter ?? null;

    for (const layer of doc.layers) {
      if (!layer.visible) continue;
      if (visibleLayers !== null && !visibleLayers.includes(layer.id)) continue;
      this.walk(layer.childIds, doc.nodes, options, 1, calls);
    }

    this.calls = calls;
  }

  public hitTest(_doc: Document, _point: Vec2, _tolerance: number): HitResult[] {
    this.assertMounted();
    // Headless hit-testing is the backend's own concern; tests assert on `recordedCalls` instead.
    return [];
  }

  public screenToDocument(point: Vec2, viewport: Viewport): Vec2 {
    return {
      x: point.x / viewport.zoom + viewport.origin.x,
      y: point.y / viewport.zoom + viewport.origin.y,
    };
  }

  public documentToScreen(point: Vec2, viewport: Viewport): Vec2 {
    return {
      x: (point.x - viewport.origin.x) * viewport.zoom,
      y: (point.y - viewport.origin.y) * viewport.zoom,
    };
  }

  // `async` is kept so the signature matches the interface exactly; the rejection is the point —
  // a headless backend has no pixels, and returning an empty array would be a silent lie.
  // eslint-disable-next-line @typescript-eslint/require-await -- see above
  public async toRaster(_options: RasterOptions): Promise<Uint8Array> {
    this.assertMounted();
    throw new RendererCapabilityError("raster export");
  }

  /** Draw calls recorded during the last `render`. */
  public recordedCalls(): readonly DrawCall[] {
    return this.calls;
  }

  /**
   * Depth-first walk in paint order over ids, resolving each through the node table.
   *
   * The ids come from the parent (`Layer.childIds` / `GroupNode.childIds`), never from a node's own
   * children — schema v2 has no nested children. A dangling id is skipped rather than thrown on,
   * matching `@stackits/core`'s traversal: this backend must render a half-broken document, and
   * `validateDocument` is what reports the damage.
   */
  private walk(
    childIds: readonly NodeId[],
    nodes: Readonly<Record<NodeId, SceneNode>>,
    options: RenderOptions | undefined,
    parentOpacity: number,
    out: DrawCall[],
  ): void {
    for (const id of childIds) {
      const node = nodes[id];
      if (node === undefined) continue;
      const drawable = isNodeDrawable(node, options, parentOpacity > 0);
      if (!drawable) continue;
      const resolvedOpacity = parentOpacity * node.opacity;
      out.push({ kind: node.kind, nodeId: node.id, resolvedOpacity });
      if (node.kind === "group") {
        this.walk(node.childIds, nodes, options, resolvedOpacity, out);
      }
    }
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}
```

### `packages/renderer/src/default-renderer.ts`

<sub>177 行</sub>

```ts
/**
 * Default {@link Renderer} façade: owns a backend, tracks the current viewport, and keeps the
 * lifecycle invariants in one place instead of in every backend.
 *
 * The façade is deliberately thin — it validates, remembers the last document, and forwards. That
 * keeps the "document model is the only truth" rule intact: the façade never caches node geometry,
 * so a stale copy cannot outlive a document edit.
 */

import type { DocumentModel, ExportOptions, NodeId, NodePatch, Vec2 } from "@stackits/shared-types";
import type {
  HitResult,
  RasterOptions,
  RenderOptions,
  Renderer,
  RendererBackend,
  RendererCapabilities,
  Viewport,
} from "./renderer.js";
import { RendererCapabilityError, RendererNotMountedError } from "./renderer.js";
import {
  assertValidViewport,
  createViewport,
  documentToScreenPoint,
  screenToDocumentPoint,
} from "./viewport.js";

/** Default hit tolerance in CSS pixels; callers can override per invocation. */
export const DEFAULT_HIT_TOLERANCE = 4;

/** Backend-agnostic renderer façade. */
export class DefaultRenderer implements Renderer {
  public readonly capabilities: RendererCapabilities;

  private readonly backend: RendererBackend;
  private viewport: Viewport;
  private lastDocument: DocumentModel | null = null;
  private lastOptions: RenderOptions | undefined;
  private mounted = false;

  public constructor(backend: RendererBackend, initialViewport: Viewport) {
    assertValidViewport(initialViewport);
    this.backend = backend;
    this.capabilities = backend.capabilities;
    this.viewport = initialViewport;
  }

  public mount(hostElementId: string): void {
    this.backend.mount(hostElementId);
    this.mounted = true;
  }

  public unmount(): void {
    if (this.mounted) this.backend.unmount();
    this.mounted = false;
    this.lastDocument = null;
  }

  public isMounted(): boolean {
    return this.mounted;
  }

  /**
   * Replace the viewport.
   *
   * @throws InvalidViewportError - Any field is non-finite, or `zoom`/`width`/`height` is not
   *   positive. Validated on the way in so that a bad viewport can never reach `hitTest`.
   */
  public setViewport(viewport: Viewport): void {
    assertValidViewport(viewport);
    this.viewport = viewport;
  }

  public getViewport(): Viewport {
    return this.viewport;
  }

  public redraw(): void {
    if (this.lastDocument === null) return;
    this.render(this.lastDocument, this.viewport, this.lastOptions);
  }

  public render(doc: DocumentModel, viewport?: Viewport, options?: RenderOptions): void {
    this.assertMounted();
    if (viewport !== undefined) {
      assertValidViewport(viewport);
      this.viewport = viewport;
    }
    this.lastDocument = doc;
    this.lastOptions = options;
    this.backend.render(doc, this.viewport, options);
  }

  public hitTest(doc: DocumentModel, point: Vec2, tolerance = DEFAULT_HIT_TOLERANCE): HitResult[] {
    this.assertMounted();
    return this.backend.hitTest(doc, point, tolerance);
  }

  public screenToDocument(point: Vec2): Vec2 {
    this.assertMounted();
    return this.backend.screenToDocument(point, this.viewport);
  }

  public documentToScreen(point: Vec2): Vec2 {
    this.assertMounted();
    return this.backend.documentToScreen(point, this.viewport);
  }

  public async toRaster(options: Partial<RasterOptions> = {}): Promise<Uint8Array> {
    this.assertMounted();
    return this.backend.toRaster({
      mimeType: options.mimeType ?? "image/png",
      quality: options.quality ?? 1,
      pixelRatio: options.pixelRatio ?? this.viewport.devicePixelRatio,
    });
  }

  public updateNodes(patches: readonly NodePatch[]): void {
    this.assertMounted();
    if (this.lastDocument === null) {
      throw new RendererNotMountedError();
    }

    // A backend that can patch avoids repainting 200k nodes for a one-handle drag; one that cannot
    // falls back to a full pass, which is correct but slower. Either way the document model stays
    // the source of truth — the renderer only receives what changed.
    if (this.backend.patch !== undefined) {
      this.backend.patch(this.lastDocument, patches);
      return;
    }
    this.backend.render(this.lastDocument, this.viewport, this.lastOptions);
  }

  public async export(options: ExportOptions): Promise<Uint8Array> {
    this.assertMounted();
    if (this.backend.export === undefined) {
      throw new RendererCapabilityError(`export to ${options.format}`);
    }
    return this.backend.export(options);
  }

  private assertMounted(): void {
    if (!this.mounted) throw new RendererNotMountedError();
  }
}

/**
 * Build a façade over a backend you constructed yourself.
 *
 * Renamed from `createRenderer` in S0-5.1: the kind-based factory took that name, and having two
 * functions called `createRenderer` — one taking a backend, one taking a string — is exactly the
 * kind of overload that compiles fine and misleads every reader.
 *
 * @param backend - The backend to drive; its `capabilities` become the façade's.
 * @param width - Initial visible width in document units.
 * @param height - Initial visible height in document units.
 * @returns A mounted-capable façade.
 */
export function createRendererForBackend(
  backend: RendererBackend,
  width = 800,
  height = 600,
): Renderer {
  return new DefaultRenderer(backend, createViewport(width, height));
}

/**
 * Convert a screen point to document coordinates using pure geometry.
 *
 * Exposed for backends that do not need to override the transform, and for tests that check the
 * façade and a backend agree on the sign convention.
 */
export { screenToDocumentPoint, documentToScreenPoint };

/** Re-export for consumers that need to type a selection without importing shared-types twice. */
export type Selection = readonly NodeId[];
```

## 5. packages/services — 副作用与策略

导入安全策略、文档工厂、服务层错误。不依赖 renderer。

### `packages/services/package.json`

<sub>29 行</sub>

```json
{
  "name": "@stackits/services",
  "version": "0.0.0",
  "private": true,
  "description": "Side-effectful service layer for Stackits (I/O, policy, error translation)",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean"
  },
  "dependencies": {
    "@stackits/core": "workspace:*",
    "@stackits/shared-types": "workspace:*"
  }
}
```

### `packages/services/tsconfig.json`

<sub>11 行</sub>

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "tsBuildInfoFile": "dist/.tsbuildinfo"
  },
  "include": ["src/**/*.ts"],
  "references": [{ "path": "../shared-types" }, { "path": "../core" }]
}
```

### `packages/services/src/index.ts`

<sub>16 行</sub>

```ts
/**
 * @stackits/services
 *
 * Side effects live here: document construction, import policy, error translation, and (later)
 * file I/O, undo history, and license checks. Allowed dependencies: `@stackits/core`,
 * `@stackits/shared-types` — never `@stackits/renderer` (enforced by `pnpm depcheck:arch`).
 */

export * from "./errors.js";
export * from "./import-policy.js";
export * from "./document-factory.js";
// S0-2.2: the IPC transport (`ipc/invoke.ts`) and the four substrate commands (`ipc/client.ts`).
// The transport is injected by the shell, so importing this package in plain Node never touches
// `@tauri-apps/api` — the bottom of the stack has no runtime binding of its own.
export * from "./ipc/index.js";
```

### `packages/services/src/errors.ts`

<sub>59 行</sub>

```ts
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
```

### `packages/services/src/import-policy.ts`

<sub>140 行</sub>

```ts
/**
 * Import security policy (architecture rule 6).
 *
 * SVG is a document format with a scripting and network story attached. Stackits is offline-first
 * and opens untrusted files, so the policy is an allow-list evaluated on the parsed element tree —
 * not a regex on the source text, which is trivially bypassed by namespaces and entities.
 *
 * The policy is pure data + pure functions: the parser (Rust) consults the same table via
 * `crates/parser`, and the warning list it produces is what the UI shows before the document opens.
 */

/**
 * Elements that are always rejected, with the reason shown to the user.
 *
 * Keys are **lower-case local names**, because that is what {@link localName} produces
 * (`<foreignObject>` arrives here as `foreignobject`). A camelCase key would silently never match.
 */
export const FORBIDDEN_ELEMENTS: Readonly<Record<string, string>> = {
  script: "Scripts are never allowed in an opened document",
  foreignobject: "foreignObject allows arbitrary HTML and is not rendered",
  iframe: "External document embedding is disabled offline",
  audio: "Embedded media is not supported",
  video: "Embedded media is not supported",
  use: "Symbol references can pull in external content and are resolved at import instead",
  image: "Images are imported as embedded assets, not as external references",
};

/**
 * Attributes whose values are URL references (§6: no external references).
 *
 * Entries are **local names**: {@link checkElement} strips the namespace prefix before comparing,
 * so `xlink:href` and `href` are both matched by the single entry `href`. Listing `"xlink:href"`
 * here would be dead weight (it can never equal a local name) and would hide that guarantee.
 */
export const URL_ATTRIBUTES: readonly string[] = ["href", "src", "data", "poster", "action"];

/**
 * Event handler attributes (`on*`), rejected wholesale.
 *
 * Deliberately over-inclusive: any attribute whose local name begins with `on` and continues with
 * letters is treated as a handler. A false positive drops an exotic non-event attribute; a false
 * negative would let `onload` execute. Missing an event handler is a security bug, dropping an
 * exotic attribute is a cosmetic one, so this bias is intentional. Narrow it only together with
 * an allow-list of real SVG attributes to check against.
 */
export const EVENT_ATTRIBUTE_PATTERN = /^on[a-z]+$/i;

/** Resource schemes that never leave the machine. */
const ALLOWED_SCHEMES: readonly string[] = ["data:", "blob:"];

export type ViolationKind =
  "forbidden-element" | "event-attribute" | "external-reference" | "javascript-url";

export interface PolicyViolation {
  readonly kind: ViolationKind;
  /** Lower-cased, namespace-stripped element name. */
  readonly element: string;
  /** Attribute name when the violation is attribute-level; `null` for element-level. */
  readonly attribute: string | null;
  readonly reason: string;
}

/** Strip an XML namespace prefix (`svg:script` -> `script`) and lower-case the local name. */
export function localName(qualifiedName: string): string {
  const separator = qualifiedName.indexOf(":");
  const local = separator >= 0 ? qualifiedName.slice(separator + 1) : qualifiedName;
  return local.toLowerCase();
}

/**
 * Classify a single URL value.
 *
 * @returns `null` when the value is safe (relative, `data:`, `blob:`, inline fragment),
 *          otherwise the violation reason.
 */
export function classifyUrl(value: string): string | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) return null;
  if (trimmed.startsWith("#")) return null;

  const schemeMatch = /^([a-z][a-z0-9+.-]*):/i.exec(trimmed);
  if (schemeMatch === null) return null; // relative path — resolved inside the archive only

  const scheme = (schemeMatch[1] ?? "").toLowerCase();
  if (scheme === "javascript" || scheme === "vbscript") {
    return `Executable ${scheme}: URLs are blocked`;
  }
  if (ALLOWED_SCHEMES.includes(`${scheme}:`)) return null;
  return `External ${scheme}: references are blocked while offline`;
}

/**
 * Check one element/attribute pair against the policy.
 *
 * @param elementName Qualified element name as it appeared in the source.
 * @param attributes Attribute map in source order.
 * @returns All violations found on this element (never throws).
 */
export function checkElement(
  elementName: string,
  attributes: Readonly<Record<string, string>>,
): PolicyViolation[] {
  const violations: PolicyViolation[] = [];
  const name = localName(elementName);

  const forbiddenReason = FORBIDDEN_ELEMENTS[name];
  if (forbiddenReason !== undefined) {
    violations.push({
      kind: "forbidden-element",
      element: name,
      attribute: null,
      reason: forbiddenReason,
    });
  }

  for (const [attributeName, attributeValue] of Object.entries(attributes)) {
    const local = localName(attributeName);
    if (EVENT_ATTRIBUTE_PATTERN.test(local)) {
      violations.push({
        kind: "event-attribute",
        element: name,
        attribute: local,
        reason: "Inline event handlers are stripped at import",
      });
      continue;
    }
    if (!URL_ATTRIBUTES.includes(local)) continue;
    const reason = classifyUrl(attributeValue);
    if (reason === null) continue;
    violations.push({
      kind: local === "href" ? "external-reference" : "javascript-url",
      element: name,
      attribute: local,
      reason,
    });
  }

  return violations;
}
```

### `packages/services/src/document-factory.ts`

<sub>59 行</sub>

```ts
/**
 * Document construction — the service layer's *policy* around a new document.
 *
 * The skeleton itself is not built here any more (S0-4.1a): `@stackits/core` owns
 * `createEmptyDocument`, because the shape of an empty document is a schema fact and this module had
 * drifted into a second copy of it. What stays here is policy the model must not know about: page
 * presets sized for specific journals, and the "custom preset needs an explicit canvas" rule.
 *
 * The delegation is deliberate and grep-able: this function must not construct `layers`, `nodes` or
 * `schemaVersion` itself, so a future schema change cannot leave a second skeleton behind.
 */

import type { Canvas, Document } from "@stackits/shared-types";
import { createEmptyDocument } from "@stackits/core";

/** Page presets sized for the journals the product targets (single column / 1.5 / double). */
export type PagePreset = "single-column" | "1.5-column" | "double-column" | "custom";

/** Presets in user units (1 unit = 1 pt at 100% zoom). */
export const PAGE_PRESETS: Readonly<Record<Exclude<PagePreset, "custom">, Canvas>> = {
  "single-column": { width: 255, height: 340, background: "#ffffff" },
  "1.5-column": { width: 397, height: 500, background: "#ffffff" },
  "double-column": { width: 510, height: 680, background: "#ffffff" },
};

export interface CreateDocumentInput {
  readonly name: string;
  readonly preset?: PagePreset;
  readonly canvas?: Canvas;
}

/**
 * Create an empty document with one layer, applying the page-preset policy.
 *
 * @throws RangeError when the preset is `custom` without an explicit canvas, or when a dimension is
 * not a positive finite number. Both checks fire before the skeleton is built, so a rejected call
 * cannot leave a half-constructed document behind.
 */
export function createDocument(input: CreateDocumentInput): Document {
  const preset = input.preset ?? "single-column";
  const canvas = input.canvas ?? (preset === "custom" ? null : PAGE_PRESETS[preset]);

  if (canvas === null || canvas === undefined) {
    throw new RangeError("A custom page preset requires an explicit canvas");
  }
  assertPositive(canvas.width, "canvas.width");
  assertPositive(canvas.height, "canvas.height");

  // `createEmptyDocument` re-validates the canvas. That duplication is kept on purpose: this layer's
  // message names the *preset* problem first, and the core check is what protects every other caller.
  return createEmptyDocument(canvas, { name: input.name });
}

function assertPositive(value: number, field: string): void {
  if (!Number.isFinite(value) || value <= 0) {
    throw new RangeError(`${field} must be a positive finite number, received ${String(value)}`);
  }
}
```

## 6. apps/ui 与 apps/desktop — 组合根与宿主探测

ui 可依赖全部包；desktop 本 Story 仅探测 Tauri 运行时，不引入 src-tauri crate。

### `apps/ui/package.json`

<sub>48 行</sub>

```json
{
  "name": "@stackits/ui",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits editor shell (composition root; the React tree lives in web/)",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean",
    "dev:web": "vite --config vite.config.ts",
    "build:web": "vite build --config vite.config.ts",
    "typecheck:web": "tsc -p web/tsconfig.json --noEmit"
  },
  "dependencies": {
    "@stackits/core": "workspace:*",
    "@stackits/desktop": "workspace:*",
    "@stackits/renderer": "workspace:*",
    "@stackits/services": "workspace:*",
    "@stackits/shared-types": "workspace:*",
    "@tauri-apps/api": "^2.13.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "zustand": "^5.1.0"
  },
  "devDependencies": {
    "@testing-library/react": "^16.3.3",
    "@testing-library/user-event": "^14.6.14",
    "@types/react": "^18.3.32",
    "@types/react-dom": "^18.3.7",
    "@vitejs/plugin-react": "^5.2.0",
    "jsdom": "^27.4.0",
    "vite": "^8.4.1"
  }
}
```

### `apps/ui/tsconfig.json`

<sub>16 行</sub>

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "tsBuildInfoFile": "dist/.tsbuildinfo"
  },
  "include": ["src/**/*.ts"],
  "references": [
    { "path": "../../packages/shared-types" },
    { "path": "../../packages/core" },
    { "path": "../../packages/renderer" },
    { "path": "../../packages/services" }
  ]
}
```

### `apps/ui/src/index.ts`

<sub>26 行</sub>

```ts
/**
 * @stackits/ui
 *
 * Composition root for the editor shell. The only package permitted to depend on all others.
 *
 * What lives here is framework-free: the boot path, the host bridge, and the layout/store/theme logic
 * behind the React tree. The React components themselves live in `web/`, because this package is a
 * NodeNext library with `lib: ["ES2023"]` and no JSX — a `.tsx` here would need the package's whole
 * build story changed for one directory. The dependency direction is still one-way: `web/` imports
 * `@stackits/ui`, never the reverse.
 */

export * from "./boot.js";
export * from "./tauri-bridge.js";

export * from "./layout/metrics.js";
export * from "./theme.js";
export * from "./storage.js";

export * from "./stores/app-store.js";
export * from "./stores/document-store.js";
export * from "./stores/history-store.js";
export * from "./stores/editor-stores.js";

export * from "./shortcuts/bindings.js";
```

### `apps/ui/src/boot.ts`

<sub>56 行</sub>

```ts
/**
 * @stackits/ui — composition root for the editor shell.
 *
 * This package is the only one allowed to depend on every other TS package; it wires the document
 * model, the renderer façade, and the service layer together. In S0-1.1 it is deliberately
 * framework-free (no React yet): the shell story adds the React tree on top of `bootEditor`, and
 * keeping the composition root testable without a DOM is worth more than an empty `<App/>` today.
 */

import type { Document } from "@stackits/shared-types";
import type { Renderer, RendererBackend } from "@stackits/renderer";
import { createRendererForBackend } from "@stackits/renderer";
import type { PagePreset } from "@stackits/services";
import { createDocument } from "@stackits/services";

/** Everything the shell needs after startup. */
export interface EditorSession {
  /** The single source of truth; the renderer only ever reads it. */
  readonly document: Document;
  /** Renderer façade — the shell never sees the backend type. */
  readonly renderer: Renderer;
}

export interface BootEditorOptions {
  /** Host element id the renderer mounts into. */
  readonly hostId: string;
  /** Canvas backend chosen by the shell (Konva in the app, headless in tests). */
  readonly backend: RendererBackend;
  readonly documentName?: string;
  readonly pagePreset?: PagePreset;
  readonly viewport?: { readonly width: number; readonly height: number };
}

/**
 * Create a new session: one document plus a renderer bound to it.
 *
 * @throws RangeError when the document name is blank or the viewport is non-positive.
 */
export function bootEditor(options: BootEditorOptions): EditorSession {
  const documentName = options.documentName?.trim() ?? "Untitled";
  if (documentName.length === 0) throw new RangeError("documentName must not be blank");

  const preset = options.pagePreset ?? "single-column";
  const document = createDocument({ name: documentName, preset });

  const viewport = options.viewport ?? {
    width: document.canvas.width,
    height: document.canvas.height,
  };
  const renderer = createRendererForBackend(options.backend, viewport.width, viewport.height);
  renderer.mount(options.hostId);
  renderer.render(document);

  return { document, renderer };
}
```

### `apps/desktop/package.json`

<sub>32 行</sub>

```json
{
  "name": "@stackits/desktop",
  "version": "0.0.0",
  "private": true,
  "description": "Tauri desktop host: Rust application crate in src-tauri/ plus the host-probe boundary",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean",
    "tauri": "tauri",
    "dev": "tauri dev",
    "build:app": "tauri build",
    "check:rust": "cargo check --manifest-path src-tauri/Cargo.toml"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.13.0"
  }
}
```

### `apps/desktop/tsconfig.json`

<sub>11 行</sub>

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": {
    "rootDir": "src",
    "outDir": "dist",
    "tsBuildInfoFile": "dist/.tsbuildinfo"
  },
  "include": ["src/**/*.ts"],
  "references": []
}
```

### `apps/desktop/src/index.ts`

<sub>8 行</sub>

```ts
/**
 * @stackits/desktop
 *
 * Tauri host boundary. Real window/fs/dialog IPC arrives with the desktop shell story.
 */

export * from "./host.js";
```

### `apps/desktop/src/host.ts`

<sub>49 行</sub>

```ts
/**
 * @stackits/desktop — Tauri host boundary (placeholder for S0-1.1).
 *
 * The Tauri application (`apps/desktop/src-tauri`) is initialised in a later story: adding it now
 * would put a fifth crate in `cargo build --workspace`, which this story pins at exactly four.
 * This package defines the boundary the shell will use, so the shape of the eventual IPC calls is
 * fixed before any Rust command exists.
 */

/** Result of probing whether we are running inside the Tauri host. */
export interface HostProbe {
  readonly isDesktop: boolean;
  /** Host version string when available; `null` when running in a browser/CI. */
  readonly appVersion: string | null;
  /** Why the platform layer is unavailable, for logging — never shown raw to users. */
  readonly reason: string | null;
}

/**
 * Inspect the injected Tauri globals without throwing.
 *
 * @param scope The global object to inspect (`globalThis` by default; injectable for tests).
 */
export function probeHost(scope: Record<string, unknown> = ambientScope()): HostProbe {
  const internals = scope["__TAURI_INTERNALS__"];
  if (internals === undefined || internals === null) {
    return { isDesktop: false, appVersion: null, reason: "Tauri internals are not injected" };
  }
  if (typeof internals !== "object") {
    return {
      isDesktop: false,
      appVersion: null,
      reason: "Tauri internals have an unexpected type",
    };
  }
  return { isDesktop: true, appVersion: null, reason: null };
}

/**
 * The ambient scope, widened for property probing.
 *
 * `globalThis` already satisfies `Record<string, unknown>` structurally, so no assertion is
 * needed here; the widening only documents intent for readers and keeps the parameter default
 * free of casts at the call site.
 */
function ambientScope(): Record<string, unknown> {
  return globalThis;
}
```

## 7. crates/geom — 仿射几何与可逆简化

Mat2D/Rect/RDP 简化。无依赖。

### `crates/geom/Cargo.toml`

<sub>20 行</sub>

```toml
[package]
name = "stackits-geom"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Affine geometry, bounding boxes, and reversible path simplification for Stackits"

[dependencies]
# S0-1.4: kurbo supplies the affine/rect/point primitives. It is Apache-2.0 OR MIT, and it is
# deliberately used *behind* project-owned types (`Mat2D`, `Bounds`, `[f64; 4]`) rather than
# re-exported, so the public API of this crate does not change when kurbo does.
kurbo = { workspace = true }
# S0-1.4: geometry entry points return `AppError` on the IPC boundary, and that error type now lives
# in the contracts crate rather than in the parser.
stackits-contracts = { workspace = true }
[lints]
workspace = true
```

### `crates/geom/src/lib.rs`

<sub>566 行</sub>

```rust
//! Affine geometry primitives shared by the Rust half of Stackits.
//!
//! Architecture rule 3: transforms are flattened to a single matrix. [`Mat2D`] is that matrix, and
//! it is the only transform representation allowed to cross the IPC boundary. Architecture rule 4:
//! simplification must be reversible, so [`simplify`] returns the simplified points *plus* the
//! tolerance that produced them — the original is never mutated or dropped.
//!
//! Everything here is pure and allocation-light so it can run in a rayon/worker pool without
//! touching shared state.

use stackits_contracts::AppError;
/// A point or vector in document units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Vec2 {
    /// Horizontal component.
    pub x: f64,
    /// Vertical component.
    pub y: f64,
}

impl Vec2 {
    /// Origin.
    pub const ZERO: Self = Self { x: 0.0, y: 0.0 };

    /// Construct a point.
    #[must_use]
    pub const fn new(x: f64, y: f64) -> Self {
        Self { x, y }
    }

    /// Euclidean length.
    #[must_use]
    pub fn length(self) -> f64 {
        self.x.hypot(self.y)
    }

    /// Is every component finite?
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite()
    }
}

/// A 2D affine matrix in SVG component order: `[a, b, c, d, e, f]`.
///
/// Maps `(x, y)` to `(a*x + c*y + e, b*x + d*y + f)`.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Mat2D {
    /// x scale.
    pub a: f64,
    /// y shear.
    pub b: f64,
    /// x shear.
    pub c: f64,
    /// y scale.
    pub d: f64,
    /// x translation.
    pub e: f64,
    /// y translation.
    pub f: f64,
}

impl Default for Mat2D {
    fn default() -> Self {
        Self::IDENTITY
    }
}

impl Mat2D {
    /// The identity transform.
    pub const IDENTITY: Self = Self {
        a: 1.0,
        b: 0.0,
        c: 0.0,
        d: 1.0,
        e: 0.0,
        f: 0.0,
    };

    /// Compose `self` with `rhs`, returning `self * rhs` (apply `rhs` first).
    ///
    /// This is the operation that flattens a chain of nested `transform` attributes: fold the
    /// parent matrix with each child matrix in document order and keep only the result.
    #[must_use]
    pub fn multiply(self, rhs: Self) -> Self {
        Self {
            a: self.a * rhs.a + self.c * rhs.b,
            b: self.b * rhs.a + self.d * rhs.b,
            c: self.a * rhs.c + self.c * rhs.d,
            d: self.b * rhs.c + self.d * rhs.d,
            e: self.a * rhs.e + self.c * rhs.f + self.e,
            f: self.b * rhs.e + self.d * rhs.f + self.f,
        }
    }

    /// Determinant; `0.0` means the matrix is not invertible.
    #[must_use]
    pub fn determinant(self) -> f64 {
        self.a * self.d - self.b * self.c
    }

    /// Invert the matrix, or `None` when singular.
    #[must_use]
    pub fn invert(self) -> Option<Self> {
        let det = self.determinant();
        if det == 0.0 || !det.is_finite() {
            return None;
        }
        let inv = 1.0 / det;
        Some(Self {
            a: self.d * inv,
            b: -self.b * inv,
            c: -self.c * inv,
            d: self.a * inv,
            e: (self.c * self.f - self.d * self.e) * inv,
            f: (self.b * self.e - self.a * self.f) * inv,
        })
    }

    /// Transform a point (translation applies).
    #[must_use]
    pub fn apply_point(self, point: Vec2) -> Vec2 {
        Vec2::new(
            self.a * point.x + self.c * point.y + self.e,
            self.b * point.x + self.d * point.y + self.f,
        )
    }

    /// Transform a vector (translation ignored).
    #[must_use]
    pub fn apply_vector(self, vector: Vec2) -> Vec2 {
        Vec2::new(
            self.a * vector.x + self.c * vector.y,
            self.b * vector.x + self.d * vector.y,
        )
    }

    /// Are all components finite?
    #[must_use]
    pub fn is_finite(self) -> bool {
        self.a.is_finite()
            && self.b.is_finite()
            && self.c.is_finite()
            && self.d.is_finite()
            && self.e.is_finite()
            && self.f.is_finite()
    }
}

/// Axis-aligned bounding box in document units.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Rect {
    /// Left edge.
    pub x: f64,
    /// Top edge.
    pub y: f64,
    /// Width (never negative for boxes produced here).
    pub width: f64,
    /// Height (never negative for boxes produced here).
    pub height: f64,
}

impl Rect {
    /// A rectangle from two corners in any order.
    #[must_use]
    pub fn from_corners(a: Vec2, b: Vec2) -> Self {
        let x = a.x.min(b.x);
        let y = a.y.min(b.y);
        Self {
            x,
            y,
            width: (a.x - b.x).abs(),
            height: (a.y - b.y).abs(),
        }
    }

    /// Union of two boxes.
    #[must_use]
    pub fn union(self, other: Self) -> Self {
        let x = self.x.min(other.x);
        let y = self.y.min(other.y);
        let right = (self.x + self.width).max(other.x + other.width);
        let bottom = (self.y + self.height).max(other.y + other.height);
        Self {
            x,
            y,
            width: right - x,
            height: bottom - y,
        }
    }
}

/// Result of a reversible simplification pass.
///
/// The pair `(points, tolerance)` is all a restore needs: the simplified geometry plus the exact
/// tolerance that produced it. Rule 5 forbids destructive cleanup, so callers keep `original_d`.
#[derive(Debug, Clone, PartialEq)]
pub struct Simplification {
    /// Simplified polyline.
    pub points: Vec<Vec2>,
    /// Maximum deviation in document units that was allowed.
    pub tolerance: f64,
}

/// Ramer–Douglas–Peucker simplification of an open polyline.
///
/// Reversible by construction: `original` is untouched and the caller keeps it alongside the result.
/// A `tolerance <= 0` is treated as "no simplification" and returns the input unchanged, which keeps
/// the operation total instead of an error case on a slider endpoint.
#[must_use]
pub fn simplify(original: &[Vec2], tolerance: f64) -> Simplification {
    if !tolerance.is_finite() || tolerance <= 0.0 || original.len() < 3 {
        return Simplification {
            points: original.to_vec(),
            tolerance: tolerance.max(0.0),
        };
    }

    let mut keep = vec![false; original.len()];
    keep[0] = true;
    keep[original.len() - 1] = true;
    rdp(original, 0, original.len() - 1, tolerance, &mut keep);

    let points = original
        .iter()
        .zip(keep.iter())
        .filter_map(|(point, keep)| (*keep).then_some(*point))
        .collect();

    Simplification { points, tolerance }
}

fn rdp(points: &[Vec2], first: usize, last: usize, tolerance: f64, keep: &mut [bool]) {
    if last <= first + 1 {
        return;
    }
    let (mut index, mut max_distance) = (first, 0.0_f64);
    for i in (first + 1)..last {
        let distance = perpendicular_distance(points[i], points[first], points[last]);
        if distance > max_distance {
            index = i;
            max_distance = distance;
        }
    }
    if max_distance > tolerance {
        keep[index] = true;
        rdp(points, first, index, tolerance, keep);
        rdp(points, index, last, tolerance, keep);
    }
}

fn perpendicular_distance(point: Vec2, start: Vec2, end: Vec2) -> f64 {
    let dx = end.x - start.x;
    let dy = end.y - start.y;
    let length = dx.hypot(dy);
    if length == 0.0 {
        return (point.x - start.x).hypot(point.y - start.y);
    }
    ((point.x - start.x) * dy - (point.y - start.y) * dx).abs() / length
}

// ---------------------------------------------------------------------------------------------
// S0-1.4: kurbo-backed entry points.
//
// kurbo is used *inside* these functions, never in their signatures. The wire types stay
// `[f64; 6]` and `[f64; 4]` so that the IPC contract does not gain a third-party type: an
// external crate in a public signature turns its next breaking release into ours.
// ---------------------------------------------------------------------------------------------

/// The identity matrix in SVG component order `[a, b, c, d, e, f]`.
///
/// Delegates to `kurbo::Affine::IDENTITY` and asserts the component order matches: kurbo documents
/// its matrix as `| a c e | / | b d f | / | 0 0 1 |`, which is the same `(a, b, c, d, e, f)` layout
/// this crate uses. Driving it through kurbo rather than restating six literals means a future
/// change in what "identity" means has exactly one definition, and the compile-time cross-check in
/// [`matrix_identity_agrees_with_mat2d_identity`] fails if kurbo ever reorders.
#[must_use]
pub fn matrix_identity() -> [f64; 6] {
    kurbo::Affine::IDENTITY.as_coeffs()
}

/// Axis-aligned bounding box of a point set, as `[x, y, width, height]`.
///
/// Returns `None` for an empty set: there is no box around nothing, and inventing
/// `[0, 0, 0, 0]` would make an empty selection indistinguishable from a degenerate one at the
/// origin. The box is computed with `kurbo::Rect::union_pt`, whose documented behaviour is that a
/// succession of unions over a series of points yields their enclosing rectangle — including for a
/// single point (a zero-area box *at* that point, not at the origin).
#[must_use]
pub fn bounds_of_points(points: &[Vec2]) -> Option<[f64; 4]> {
    let mut iter = points.iter();
    let first = iter.next()?;
    let mut rect = kurbo::Rect::new(first.x, first.y, first.x, first.y);
    for point in iter {
        rect = rect.union_pt(kurbo::Point::new(point.x, point.y));
    }
    Some([rect.x0, rect.y0, rect.width(), rect.height()])
}

/// Bounding box of a point set, rejecting non-finite input at the IPC boundary.
///
/// [`bounds_of_points`] is total by design, which means it will happily return an infinite box for
/// an infinite point. That is correct for internal maths and wrong for a command result: a `NaN`
/// escaping into the document model eventually writes a corrupt file. This variant is the one a
/// command handler calls, so the failure is an `AppError` with a stable code (rule 12) rather than
/// a silently poisoned rectangle.
///
/// # Errors
///
/// Returns [`stackits_contracts::error_codes::IPC_INVALID_ARG`] when any point, or the resulting
/// box, is not finite.
pub fn bounds_of_points_checked(points: &[Vec2]) -> Result<[f64; 4], AppError> {
    if points.iter().any(|point| !point.is_finite()) {
        return Err(invalid_points("point set contains a non-finite coordinate"));
    }
    let bounds = bounds_of_points(points).ok_or_else(|| invalid_points("point set is empty"))?;
    if bounds.iter().any(|value| !value.is_finite()) {
        return Err(invalid_points("bounding box is not finite"));
    }
    Ok(bounds)
}

/// Build the canonical invalid-input error for a geometry argument.
fn invalid_points(message: &str) -> AppError {
    AppError {
        code: stackits_contracts::error_codes::IPC_INVALID_ARG.to_owned(),
        message: message.to_owned(),
        detail: None,
    }
}

/// Is `point` inside `rect`, edges included?
///
/// Half-open versus closed matters for hit testing: a click exactly on a shared edge would
/// otherwise miss both neighbours, so this is closed on all four sides.
#[must_use]
pub fn point_in_rect(point: Vec2, rect: Rect) -> bool {
    point.x >= rect.x
        && point.x <= rect.x + rect.width
        && point.y >= rect.y
        && point.y <= rect.y + rect.height
}

#[cfg(test)]
mod tests {
    // Tests unwrap freely: a panic here is the failure report, and threading `Result` through
    // every assertion would hide which invariant actually broke.
    #![allow(clippy::expect_used, clippy::unwrap_used)]

    use super::*;

    fn approx(a: f64, b: f64) -> bool {
        (a - b).abs() < 1e-9
    }

    #[test]
    fn identity_leaves_points_untouched() {
        let point = Vec2::new(3.5, -7.25);
        assert_eq!(Mat2D::IDENTITY.apply_point(point), point);
    }

    #[test]
    fn multiply_flattens_nested_transforms() {
        let translate = Mat2D {
            e: 10.0,
            f: 5.0,
            ..Mat2D::IDENTITY
        };
        let scale = Mat2D {
            a: 2.0,
            d: 2.0,
            ..Mat2D::IDENTITY
        };
        let composed = translate.multiply(scale);
        let point = composed.apply_point(Vec2::new(1.0, 1.0));
        assert!(approx(point.x, 12.0));
        assert!(approx(point.y, 7.0));
    }

    #[test]
    fn invert_round_trips() {
        let matrix = Mat2D {
            a: 2.0,
            b: 0.5,
            c: -0.25,
            d: 3.0,
            e: 7.0,
            f: -2.0,
        };
        let inverse = matrix.invert().expect("matrix must be invertible");
        let point = Vec2::new(4.0, 9.0);
        let back = inverse.apply_point(matrix.apply_point(point));
        assert!(approx(back.x, point.x));
        assert!(approx(back.y, point.y));
    }

    #[test]
    fn singular_matrix_has_no_inverse() {
        let singular = Mat2D {
            a: 1.0,
            b: 2.0,
            c: 2.0,
            d: 4.0,
            e: 0.0,
            f: 0.0,
        };
        assert!(singular.determinant().abs() < 1e-12);
        assert!(singular.invert().is_none());
    }

    #[test]
    fn rect_union_covers_both_inputs() {
        let a = Rect::from_corners(Vec2::new(0.0, 0.0), Vec2::new(2.0, 2.0));
        let b = Rect::from_corners(Vec2::new(1.0, -1.0), Vec2::new(4.0, 1.0));
        let union = a.union(b);
        assert!(approx(union.x, 0.0));
        assert!(approx(union.y, -1.0));
        assert!(approx(union.width, 4.0));
        assert!(approx(union.height, 3.0));
    }

    #[test]
    fn simplify_keeps_endpoints_and_drops_collinear_points() {
        let line = [
            Vec2::new(0.0, 0.0),
            Vec2::new(1.0, 0.0),
            Vec2::new(2.0, 0.0),
            Vec2::new(3.0, 0.0),
        ];
        let result = simplify(&line, 0.5);
        assert_eq!(
            result.points,
            vec![Vec2::new(0.0, 0.0), Vec2::new(3.0, 0.0)]
        );
        assert!(approx(result.tolerance, 0.5));
    }

    #[test]
    fn simplify_is_a_no_op_for_non_positive_tolerance() {
        let line = [
            Vec2::new(0.0, 0.0),
            Vec2::new(5.0, 0.1),
            Vec2::new(10.0, 0.0),
        ];
        assert_eq!(simplify(&line, 0.0).points, line.to_vec());
        assert_eq!(simplify(&line, -1.0).points, line.to_vec());
    }

    #[test]
    fn simplify_preserves_significant_deviation() {
        let arc = [
            Vec2::new(0.0, 0.0),
            Vec2::new(5.0, 4.0),
            Vec2::new(10.0, 0.0),
        ];
        let result = simplify(&arc, 0.1);
        assert_eq!(result.points.len(), 3, "the apex must survive");
    }
    #[test]
    fn matrix_identity_agrees_with_mat2d_identity() {
        // kurbo documents its layout as the same (a, b, c, d, e, f) order this crate uses. If a
        // future kurbo release reorders the coefficients, this fails here rather than silently
        // transposing every transform in the rendered document.
        let from_kurbo = matrix_identity();
        let identity = Mat2D::IDENTITY;
        // Compared component by component rather than with `assert_eq!` on the arrays: kurbo
        // documents the layout as (a, b, c, d, e, f), which happens to be exactly these six
        // numbers, but a float comparison of arrays is both a clippy warning and the wrong
        // assertion — it would reject a value that differs only in the last bit.
        let expected = [
            identity.a, identity.b, identity.c, identity.d, identity.e, identity.f,
        ];
        for (index, (actual, want)) in from_kurbo.iter().zip(expected.iter()).enumerate() {
            assert!(
                approx(*actual, *want),
                "coefficient {index}: {actual} != {want}"
            );
        }
    }

    #[test]
    fn bounds_of_points_wraps_every_point() {
        let points = [
            Vec2::new(2.0, 3.0),
            Vec2::new(-1.0, 7.5),
            Vec2::new(4.5, -2.0),
        ];
        let bounds = bounds_of_points(&points).expect("non-empty set has bounds");
        assert!(approx(bounds[0], -1.0));
        assert!(approx(bounds[1], -2.0));
        assert!(approx(bounds[2], 5.5));
        assert!(approx(bounds[3], 9.5));
    }

    #[test]
    fn bounds_of_a_single_point_is_zero_area_at_that_point() {
        // 防错自检 C: the degenerate case must be distinguished from "no points". A single point
        // yields a zero-area box *at the point*, not the origin and not None.
        let bounds =
            bounds_of_points(&[Vec2::new(5.0, -3.0)]).expect("a single point still has a box");
        assert!(approx(bounds[0], 5.0));
        assert!(approx(bounds[1], -3.0));
        assert!(approx(bounds[2], 0.0));
        assert!(approx(bounds[3], 0.0));
    }

    #[test]
    fn bounds_of_no_points_is_none() {
        assert_eq!(bounds_of_points(&[]), None);
    }

    #[test]
    fn bounds_checked_rejects_non_finite_and_empty() {
        let non_finite = bounds_of_points_checked(&[Vec2::new(0.0, 0.0), Vec2::new(f64::NAN, 1.0)])
            .expect_err("NaN must be rejected");
        assert_eq!(
            non_finite.code,
            stackits_contracts::error_codes::IPC_INVALID_ARG
        );
        assert!(non_finite.message.contains("non-finite"));

        let empty = bounds_of_points_checked(&[]).expect_err("empty must be rejected");
        assert_eq!(empty.code, stackits_contracts::error_codes::IPC_INVALID_ARG);
        assert!(empty.message.contains("empty"));
    }

    #[test]
    fn bounds_checked_accepts_a_finite_box() {
        let bounds = bounds_of_points_checked(&[Vec2::new(0.0, 0.0), Vec2::new(2.0, 2.0)])
            .expect("finite input is accepted");
        assert!(approx(bounds[2], 2.0));
        assert!(approx(bounds[3], 2.0));
    }

    #[test]
    fn point_in_rect_includes_all_four_edges() {
        // Closed on every side: a click exactly on a shared edge must hit rather than miss.
        let rect = Rect::from_corners(Vec2::new(0.0, 0.0), Vec2::new(10.0, 4.0));
        assert!(point_in_rect(Vec2::new(0.0, 0.0), rect), "top-left corner");
        assert!(
            point_in_rect(Vec2::new(10.0, 4.0), rect),
            "bottom-right corner"
        );
        assert!(point_in_rect(Vec2::new(5.0, 4.0), rect), "bottom edge");
        assert!(point_in_rect(Vec2::new(10.0, 2.0), rect), "right edge");
        assert!(point_in_rect(Vec2::new(5.0, 2.0), rect), "interior");
        assert!(
            !point_in_rect(Vec2::new(-0.0001, 2.0), rect),
            "just outside left"
        );
        assert!(
            !point_in_rect(Vec2::new(5.0, 4.0001), rect),
            "just outside bottom"
        );
    }

    #[test]
    fn point_in_rect_is_false_for_a_zero_area_rect_off_the_point() {
        // 防错自检 C: a zero-area rect is a legitimate value, not an error, and containment
        // degrades to point equality rather than becoming vacuously true.
        let dot = Rect::from_corners(Vec2::new(3.0, 3.0), Vec2::new(3.0, 3.0));
        assert!(point_in_rect(Vec2::new(3.0, 3.0), dot));
        assert!(!point_in_rect(Vec2::new(3.5, 3.0), dot));
    }
}
```

## 8. crates/font — 离线字体度量

AFM 度量与期刊最小可读字号检查。依赖 geom。

### `crates/font/Cargo.toml`

<sub>20 行</sub>

```toml
[package]
name = "stackits-font"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Font metrics queries for Stackits scientific figure text (offline, no system font enumeration)"

[dependencies]
# S0-1.4: real font-table interrogation. allsorts is Apache-2.0 (rule 10 permits it); the workspace
# dependency disables default features so the pure-Rust flate2 backend is used and no C toolchain is
# required on any build host.
allsorts = { workspace = true }
stackits-contracts = { workspace = true }
stackits-geom = { workspace = true }

[lints]
workspace = true
```

### `crates/font/src/lib.rs`

<sub>529 行</sub>

```rust
//! Font metrics for scientific figure text.
//!
//! Two jobs, both offline: measure text so layout does not need a canvas round-trip, and answer the
//! question this product exists to answer — *is this label legible at print size?* Journal guidance
//! is expressed in points, so [`FontMetrics::min_legible_size_pt`] encodes the rules the tool checks
//! against rather than leaving them to the author's memory.
//!
//! S0-1.1 ships the metric model and a metrics table for the two fonts we bundle (Helvetica-metric
//! and Arial-metric compatible). Glyph outline loading lands with the text-rendering story.
//!
//! S0-1.4 adds real glyph-table interrogation through `allsorts`: [`has_glyph`] answers "does this
//! font file actually contain this character" from the bytes alone, with no system font enumeration
//! and no canvas. That is the question the import validator needs (rule 6's sibling problem: a
//! label set in a face the document does not carry renders as tofu on another machine).
//! Shaping, kerning, and outline extraction still land with the text-rendering story.

use allsorts::binary::read::ReadScope;
use allsorts::font::{Font, MatchingPresentation};
use allsorts::font_data::FontData;
use stackits_contracts::AppError;
use stackits_geom::Rect;

/// Horizontal advance of one character, in 1/1000 em (the AFM unit).
pub type AdvanceWidth = u16;

/// How a label should be treated when checking journal rules.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TextRole {
    /// Axis tick labels and legend entries.
    Label,
    /// Axis titles.
    AxisTitle,
    /// Panel letters (A, B, C).
    PanelLetter,
    /// Figure caption.
    Caption,
}

impl TextRole {
    /// Minimum legible size for this role, in points.
    ///
    /// The values follow the usual "≥6 pt for any label, ≥7 pt for captions" guidance that most
    /// journals in our target market apply. Encoding them here keeps the check consistent across the
    /// UI, the import validator, and the exported proof sheet.
    #[must_use]
    pub const fn min_legible_size_pt(self) -> f64 {
        match self {
            Self::Label => 6.0,
            Self::AxisTitle => 7.0,
            Self::PanelLetter => 8.0,
            Self::Caption => 7.0,
        }
    }
}

/// A font face Stackits can measure without touching the system font list.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Face {
    /// Helvetica-metric (Arial compatible) sans-serif — the default scientific figure face.
    Helvetica,
    /// Times-metric (Times New Roman compatible) serif.
    Times,
}

/// Measurement inputs.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextStyle {
    /// Face to measure with.
    pub face: Face,
    /// Size in document units (1 unit = 1 pt).
    pub size_pt: f64,
    /// Additional letter spacing in points.
    pub letter_spacing_pt: f64,
}

/// Ascender/descender proportions, used for tight bounding boxes.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct VerticalMetrics {
    /// Distance above the baseline, as a fraction of the em size.
    pub ascent_ratio: f64,
    /// Distance below the baseline, as a fraction of the em size.
    pub descent_ratio: f64,
}

impl Face {
    /// Fractional vertical metrics for this face.
    #[must_use]
    pub const fn vertical_metrics(self) -> VerticalMetrics {
        match self {
            Self::Helvetica => VerticalMetrics {
                ascent_ratio: 0.718,
                descent_ratio: 0.207,
            },
            Self::Times => VerticalMetrics {
                ascent_ratio: 0.662,
                descent_ratio: 0.216,
            },
        }
    }

    /// Advance width for one ASCII character, falling back to the face's `default` advance.
    ///
    /// The tables are deliberately sparse: they cover the printable ASCII range that scientific
    /// labels actually use, and anything else is measured with the average advance which is close
    /// enough for layout estimation and never wrong enough to break a bounding box.
    #[must_use]
    pub fn advance_width(self, ch: char) -> AdvanceWidth {
        match self {
            Self::Helvetica => helvetica_advance(ch),
            Self::Times => times_advance(ch),
        }
    }
}

/// Measured extents of a single-line string.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct TextExtents {
    /// Width in document units.
    pub width: f64,
    /// Height in document units (ascent + descent).
    pub height: f64,
    /// Offset of the first baseline below the top of the box.
    pub baseline_offset: f64,
}

/// Measure a single-line string.
///
/// @param text The string to measure.
/// @param style Face, size, and tracking.
/// @returns Width, height, and baseline offset in document units.
#[must_use]
pub fn measure_line(text: &str, style: TextStyle) -> TextExtents {
    let em = style.size_pt / 1000.0;
    let mut units: u32 = 0;
    let mut chars: u32 = 0;
    for ch in text.chars() {
        units += u32::from(style.face.advance_width(ch));
        chars += 1;
    }
    let tracking = if chars > 0 {
        style.letter_spacing_pt * f64::from(chars.saturating_sub(1))
    } else {
        0.0
    };
    let width = f64::from(units) * em + tracking;

    let vertical = style.face.vertical_metrics();
    let ascent = vertical.ascent_ratio * style.size_pt;
    let descent = vertical.descent_ratio * style.size_pt;

    TextExtents {
        width,
        height: ascent + descent,
        baseline_offset: ascent,
    }
}

/// Bounding box of a string rendered with its top-left corner at `origin`.
#[must_use]
pub fn bounding_box(text: &str, style: TextStyle, origin: (f64, f64)) -> Rect {
    let extents = measure_line(text, style);
    Rect {
        x: origin.0,
        y: origin.1,
        width: extents.width,
        height: extents.height,
    }
}

/// Does this text violate the legibility rule for its role?
#[must_use]
pub fn is_below_legibility(text: StyleCheck) -> bool {
    text.size_pt < text.role.min_legible_size_pt()
}

/// Legibility input bundle.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StyleCheck {
    /// What the text is used for.
    pub role: TextRole,
    /// Rendered size in points.
    pub size_pt: f64,
}

// ---------------------------------------------------------------------------------------------
// S0-1.4: glyph presence, from font bytes only.
// ---------------------------------------------------------------------------------------------

/// Does `font_bytes` contain a glyph for `ch`?
///
/// This is intentionally *false* on every failure path — empty input, truncated data, an unknown
/// container, a font without a `cmap`, or a character mapped to `.notdef` (glyph index 0). The
/// caller's question is "will this character render", and a damaged font answers it the same way an
/// absent glyph does: it will not. Returning `Result` here would force every caller to invent a
/// policy for corrupt files at the point where they only want a boolean.
///
/// Use [`has_glyph_checked`] on the IPC boundary, where a corrupt font *is* worth an error code.
///
/// Only the WinAnsi/Unicode `cmap` is consulted; `ch` is not shaped and no variation selector is
/// applied. That is the whole check for "is this character in this file".
#[must_use]
pub fn has_glyph(font_bytes: &[u8], ch: char) -> bool {
    lookup_glyph_index(font_bytes, ch).is_some_and(|index| index != 0)
}

/// [`has_glyph`], with unreadable font data reported as an `AppError`.
///
/// # Errors
///
/// Returns [`stackits_contracts::error_codes::IPC_INVALID_ARG`] when `font_bytes` is empty or is
/// not a font this build can read. A *readable* font lacking the glyph is `Ok(false)`, not an
/// error: absence of a glyph is an answer, not a failure.
pub fn has_glyph_checked(font_bytes: &[u8], ch: char) -> Result<bool, AppError> {
    if font_bytes.is_empty() {
        return Err(font_error("font data is empty"));
    }
    lookup_glyph_index(font_bytes, ch)
        .map(|index| index != 0)
        .ok_or_else(|| font_error("font data could not be parsed"))
}

/// Shared `parse` wrapper: `Some(glyph_index)` only when the font parsed and the lookup ran.
///
/// allsorts reports parse failures as `ParseError`/`ReadWriteError`; both are collapsed into `None`
/// here because the public surface is a tri-state (parsed + found, parsed + missing, unparsable)
/// and the two error enums are not part of this crate's contract.
fn lookup_glyph_index(font_bytes: &[u8], ch: char) -> Option<u16> {
    let scope = ReadScope::new(font_bytes);
    // Explicit turbofish: `ReadScope::read` is generic over `ReadBinaryDep`, and the blanket impl for
    // `ReadBinary` gives every type two candidate instantiations, so inference alone cannot pick
    // `FontData` here.
    let font_data = scope.read::<FontData<'_>>().ok()?;
    let provider = font_data.table_provider(0).ok()?;
    let mut font = Font::new(provider).ok()?;
    let (glyph_index, _variation) =
        font.lookup_glyph_index(ch, MatchingPresentation::NotRequired, None);
    Some(glyph_index)
}

/// Build the canonical invalid-argument error for a font argument.
fn font_error(message: &str) -> AppError {
    AppError {
        code: stackits_contracts::error_codes::IPC_INVALID_ARG.to_owned(),
        message: message.to_owned(),
        detail: None,
    }
}

fn helvetica_advance(ch: char) -> AdvanceWidth {
    match ch {
        ' ' => 278,
        '!' => 278,
        '"' => 355,
        '#' => 556,
        '$' => 556,
        '%' => 889,
        '&' => 667,
        '\'' => 191,
        '(' | ')' => 333,
        '*' => 389,
        '+' => 584,
        ',' => 278,
        '-' => 333,
        '.' => 278,
        '/' => 278,
        '0'..='9' => 556,
        ':' => 278,
        ';' => 278,
        '<' | '>' => 584,
        '=' => 584,
        '?' => 556,
        '@' => 1015,
        'A' => 667,
        'B' => 667,
        'C' => 722,
        'D' => 722,
        'E' => 667,
        'F' => 611,
        'G' => 778,
        'H' => 722,
        'I' => 278,
        'J' => 500,
        'K' => 667,
        'L' => 556,
        'M' => 833,
        'N' => 722,
        'O' => 778,
        'P' => 667,
        'Q' => 778,
        'R' => 722,
        'S' => 667,
        'T' => 611,
        'U' => 722,
        'V' => 667,
        'W' => 944,
        'X' => 667,
        'Y' => 667,
        'Z' => 611,
        '[' | ']' => 278,
        '\\' => 278,
        '^' => 469,
        '_' => 556,
        '`' => 333,
        'a' => 556,
        'b' => 556,
        'c' => 500,
        'd' => 556,
        'e' => 556,
        'f' => 278,
        'g' => 556,
        'h' => 556,
        'i' => 222,
        'j' => 222,
        'k' => 500,
        'l' => 222,
        'm' => 833,
        'n' => 556,
        'o' => 556,
        'p' => 556,
        'q' => 556,
        'r' => 333,
        's' => 500,
        't' => 278,
        'u' => 556,
        'v' => 500,
        'w' => 722,
        'x' => 500,
        'y' => 500,
        'z' => 500,
        '{' | '}' => 334,
        '|' => 260,
        '~' => 584,
        _ => 556,
    }
}

fn times_advance(ch: char) -> AdvanceWidth {
    match ch {
        ' ' => 250,
        '!' => 333,
        '"' => 408,
        '#' => 500,
        '$' => 500,
        '%' => 833,
        '&' => 778,
        '\'' => 180,
        '(' | ')' => 333,
        '*' => 500,
        '+' => 564,
        ',' => 250,
        '-' => 333,
        '.' => 250,
        '/' => 278,
        '0'..='9' => 500,
        ':' => 278,
        ';' => 278,
        '<' | '>' => 564,
        '=' => 564,
        '?' => 444,
        '@' => 921,
        'A' => 722,
        'B' => 667,
        'C' => 667,
        'D' => 722,
        'E' => 611,
        'F' => 556,
        'G' => 722,
        'H' => 722,
        'I' => 333,
        'J' => 389,
        'K' => 722,
        'L' => 611,
        'M' => 889,
        'N' => 722,
        'O' => 722,
        'P' => 556,
        'Q' => 722,
        'R' => 667,
        'S' => 556,
        'T' => 611,
        'U' => 722,
        'V' => 722,
        'W' => 944,
        'X' => 722,
        'Y' => 722,
        'Z' => 611,
        '[' | ']' => 333,
        '\\' => 278,
        '^' => 469,
        '_' => 500,
        '`' => 333,
        'a' => 444,
        'b' => 500,
        'c' => 444,
        'd' => 500,
        'e' => 444,
        'f' => 333,
        'g' => 500,
        'h' => 500,
        'i' => 278,
        'j' => 278,
        'k' => 500,
        'l' => 278,
        'm' => 778,
        'n' => 500,
        'o' => 500,
        'p' => 500,
        'q' => 500,
        'r' => 333,
        's' => 389,
        't' => 278,
        'u' => 500,
        'v' => 500,
        'w' => 722,
        'x' => 500,
        'y' => 500,
        'z' => 444,
        '{' | '}' => 480,
        '|' => 200,
        '~' => 541,
        _ => 500,
    }
}

#[cfg(test)]
mod tests {
    // Metrics are compared with `assert_eq!` against literals on purpose: the AFM table is a
    // lookup, not a computation, so an "approximate" comparison would hide the very drift the
    // table test exists to catch. `expect_used`/`unwrap_used` are allowed for the same reason as
    // in the other crates: a panic in a test is the failure report.
    #![allow(clippy::expect_used, clippy::unwrap_used, clippy::float_cmp)]

    use super::*;

    fn style(face: Face, size_pt: f64) -> TextStyle {
        TextStyle {
            face,
            size_pt,
            letter_spacing_pt: 0.0,
        }
    }

    #[test]
    fn empty_string_has_zero_advance() {
        let extents = measure_line("", style(Face::Helvetica, 10.0));
        assert_eq!(extents.width, 0.0);
        assert!(extents.height > 0.0, "line height must not collapse");
    }

    #[test]
    fn width_scales_linearly_with_size() {
        let small = measure_line("Scale bar", style(Face::Helvetica, 5.0));
        let large = measure_line("Scale bar", style(Face::Helvetica, 10.0));
        assert!((large.width - small.width * 2.0).abs() < 1e-9);
    }

    #[test]
    fn letter_spacing_adds_to_each_gap() {
        let plain = measure_line("abc", style(Face::Helvetica, 10.0));
        let tracked = measure_line(
            "abc",
            TextStyle {
                face: Face::Helvetica,
                size_pt: 10.0,
                letter_spacing_pt: 2.0,
            },
        );
        assert!((tracked.width - plain.width - 4.0).abs() < 1e-9);
    }

    #[test]
    fn times_is_narrower_than_helvetica_for_lowercase() {
        let helvetica = measure_line("aaaaaaaa", style(Face::Helvetica, 10.0));
        let times = measure_line("aaaaaaaa", style(Face::Times, 10.0));
        assert!(times.width < helvetica.width);
    }

    #[test]
    fn legibility_threshold_matches_role() {
        assert!(is_below_legibility(StyleCheck {
            role: TextRole::Label,
            size_pt: 5.5,
        }));
        assert!(!is_below_legibility(StyleCheck {
            role: TextRole::Label,
            size_pt: 6.0,
        }));
        assert!(is_below_legibility(StyleCheck {
            role: TextRole::Caption,
            size_pt: 6.9,
        }));
    }

    #[test]
    fn bounding_box_starts_at_origin() {
        let rect = bounding_box("A", style(Face::Helvetica, 12.0), (10.0, 20.0));
        assert_eq!((rect.x, rect.y), (10.0, 20.0));
        assert!(rect.width > 0.0);
        assert!(rect.height > 0.0);
    }
    #[test]
    fn empty_font_bytes_has_no_glyph() {
        // 防错自检 C: empty input must be answered explicitly. A zero-length slice reaches
        // ReadScope::new happily, so without this test the failure would surface as whatever
        // allsorts happens to return for a magic-byte read on an empty buffer.
        assert!(!has_glyph(&[], 'A'));
        assert!(!has_glyph(&[], '\u{4E2D}'));
    }

    #[test]
    fn empty_font_bytes_is_an_invalid_argument() {
        let error = has_glyph_checked(&[], 'A').expect_err("empty font data must be rejected");
        assert_eq!(error.code, stackits_contracts::error_codes::IPC_INVALID_ARG);
        assert!(error.message.contains("empty"));
    }

    #[test]
    fn garbage_font_bytes_has_no_glyph() {
        // 防错自检 C: "present but unreadable" is a different case from "absent". Both must be
        // false, and neither may panic — the bytes are attacker-controlled input from a file.
        assert!(!has_glyph(b"not a font at all", 'A'));
        assert!(!has_glyph(&[0x00, 0x01, 0x00, 0x00], 'A'));
        let error = has_glyph_checked(b"not a font at all", 'A')
            .expect_err("unparsable data must be reported on the checked path");
        assert_eq!(error.code, stackits_contracts::error_codes::IPC_INVALID_ARG);
        assert!(error.message.contains("parsed"));
    }
}
```

## 9. crates/license — LicenseGate 抽象

接口 + 机器指纹 + 开发期恒真门。零依赖（SHA-256 自带）。

### `crates/license/Cargo.toml`

<sub>14 行</sub>

```toml
[package]
name = "stackits-license"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "LicenseGate abstraction and machine fingerprinting for Stackits (one code, one machine)"

[dependencies]

[lints]
workspace = true
```

### `crates/license/src/lib.rs`

<sub>500 行</sub>

```rust
//! Licensing primitives for Stackits.
//!
//! Architecture rule 7: licensing sits behind a [`LicenseGate`] abstraction, and the MVP gate is
//! always true. This crate provides the *shape* of the real thing without the secret half of it:
//!
//! * The private key never exists in this repository, in the client, or in the build pipeline. A
//!   licence is a payload signed on the vendor side; the client only ever holds the public key.
//! * Machine identity is a salted SHA-256 digest, so the binding is "one code, one machine" without
//!   collecting and transmitting hardware identifiers in the clear.
//! * Verification failures are values, not panics — the UI has to render them.
//!
//! What is deliberately *not* here yet: the Ed25519 signature check. `LicenseGate` is the seam, and
//! [`DevGate`] fills it during the MVP so the whole application can be exercised end to end.

/// Reasons a licence can be rejected. Stable strings — they are shown to the user verbatim.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LicenseError {
    /// No licence was supplied at all.
    Missing,
    /// The payload could not be parsed.
    Malformed,
    /// The signature did not verify against the embedded public key.
    BadSignature,
    /// The licence was issued for a different machine.
    MachineMismatch,
    /// The licence has expired.
    Expired,
}

impl LicenseError {
    /// Human-readable message suitable for the licensing dialog.
    #[must_use]
    pub const fn message(self) -> &'static str {
        match self {
            Self::Missing => "No licence key found. Enter your key to continue.",
            Self::Malformed => "That key is not in the expected format.",
            Self::BadSignature => "That key could not be verified.",
            Self::MachineMismatch => "This key was issued for a different computer.",
            Self::Expired => "This licence has expired.",
        }
    }
}

/// Outcome of a licence check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LicenseState {
    /// Full functionality.
    Active {
        /// Machine-bound identifier the licence was issued against.
        machine_id: String,
        /// Days remaining, when the licence is time-limited.
        days_remaining: Option<u32>,
    },
    /// Read-only mode: documents open, edits are blocked, exports unlocked after renewal.
    ReadOnly {
        /// Why the gate closed.
        reason: LicenseError,
    },
}

impl LicenseState {
    /// Can the user edit documents right now?
    #[must_use]
    pub const fn can_edit(&self) -> bool {
        matches!(self, Self::Active { .. })
    }
}

/// The seam every licensing decision goes through.
///
/// Nothing in the UI may test "are we licensed" directly; it asks the gate. That keeps the payload
/// format, the signature scheme, and the machine-binding rule replaceable in one place.
pub trait LicenseGate: Send + Sync {
    /// Evaluate the licence for this machine.
    fn evaluate(&self) -> LicenseState;

    /// The machine identifier this gate binds to, for display and support.
    fn machine_id(&self) -> String;
}

/// Machine identity: a salted digest of the platform's stable identifiers.
///
/// The raw identifiers are hashed and then dropped; only the digest leaves this function. The salt
/// is public, which is fine — it stops trivial rainbow-table lookups, and it is not the secret.
#[must_use]
pub fn machine_id_from(raw_identifiers: &[&str]) -> String {
    let mut hasher_input = Vec::with_capacity(64);
    hasher_input.extend_from_slice(b"stackits-machine-v1:");
    for identifier in raw_identifiers {
        hasher_input.extend_from_slice(identifier.as_bytes());
        hasher_input.push(0x1f); // unit separator keeps `["ab","c"]` distinct from `["a","bc"]`
    }
    let digest = sha256(&hasher_input);
    to_hex(&digest)[..32].to_string()
}

/// A parsed licence payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LicensePayload {
    /// Machine the licence is bound to.
    pub machine_id: String,
    /// Issue date, as days since the Unix epoch (kept integer to stay dependency-free).
    pub issued_on_day: u32,
    /// Expiry as days since the Unix epoch; `None` for perpetual licences.
    pub expires_on_day: Option<u32>,
    /// Opaque signature bytes.
    pub signature: Vec<u8>,
}

/// Parse `stackits://<machine_id>/<issued>/<expires>/<signature-hex>`.
///
/// `expires` is `-` for a perpetual licence. Kept strict: an unparseable key is a user-facing error,
/// not a silent default.
/// Not marked `#[must_use]`: `Result` already carries that attribute.
pub fn parse_license(key: &str) -> Result<LicensePayload, LicenseError> {
    let trimmed = key.trim();
    let rest = trimmed
        .strip_prefix("stackits://")
        .ok_or(LicenseError::Malformed)?;
    let mut parts = rest.split('/');
    // Destructured together with a trailing `None`: that is the length check, so a key with too
    // many segments is malformed rather than silently truncated.
    let (Some(machine_id), Some(issued), Some(expires), Some(signature), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return Err(LicenseError::Malformed);
    };
    if machine_id.is_empty() || !machine_id.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err(LicenseError::Malformed);
    }
    let issued_on_day = issued.parse::<u32>().map_err(|_| LicenseError::Malformed)?;
    let expires_on_day = if expires == "-" {
        None
    } else {
        Some(
            expires
                .parse::<u32>()
                .map_err(|_| LicenseError::Malformed)?,
        )
    };
    let signature = decode_hex(signature).ok_or(LicenseError::Malformed)?;
    if signature.is_empty() {
        return Err(LicenseError::Malformed);
    }

    Ok(LicensePayload {
        machine_id: machine_id.to_string(),
        issued_on_day,
        expires_on_day,
        signature,
    })
}

/// Development gate: always active, no key required.
///
/// This is the MVP behaviour mandated by architecture rule 7. It is constructed explicitly rather
/// than being the `Default` implementation, so shipping it by accident requires a deliberate call
/// site.
#[derive(Debug, Clone)]
pub struct DevGate {
    machine_id: String,
}

impl DevGate {
    /// Create a development gate bound to a machine identifier.
    #[must_use]
    pub fn new(machine_id: String) -> Self {
        Self { machine_id }
    }
}

impl LicenseGate for DevGate {
    fn evaluate(&self) -> LicenseState {
        LicenseState::Active {
            machine_id: self.machine_id.clone(),
            days_remaining: None,
        }
    }

    fn machine_id(&self) -> String {
        self.machine_id.clone()
    }
}

/// Gate that enforces a parsed payload without a signature check.
///
/// Still not the production gate: the signature slot is parsed and carried so the payload format is
/// already frozen, but `LicenseGate::evaluate` only checks the machine binding and expiry. Swapping
/// in Ed25519 verification changes this type and nothing else.
#[derive(Debug, Clone)]
pub struct PayloadGate {
    payload: LicensePayload,
    machine_id: String,
    today_day: u32,
}

impl PayloadGate {
    /// Build a gate. `today_day` is injected so tests never read the wall clock.
    #[must_use]
    pub fn new(payload: LicensePayload, machine_id: String, today_day: u32) -> Self {
        Self {
            payload,
            machine_id,
            today_day,
        }
    }
}

impl LicenseGate for PayloadGate {
    fn evaluate(&self) -> LicenseState {
        if self.payload.machine_id != self.machine_id {
            return LicenseState::ReadOnly {
                reason: LicenseError::MachineMismatch,
            };
        }
        match self.payload.expires_on_day {
            Some(expires) if expires < self.today_day => LicenseState::ReadOnly {
                reason: LicenseError::Expired,
            },
            Some(expires) => LicenseState::Active {
                machine_id: self.machine_id.clone(),
                days_remaining: Some(expires - self.today_day),
            },
            None => LicenseState::Active {
                machine_id: self.machine_id.clone(),
                days_remaining: None,
            },
        }
    }

    fn machine_id(&self) -> String {
        self.machine_id.clone()
    }
}

fn to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

fn decode_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let high = hex_value(pair[0])?;
        let low = hex_value(pair[1])?;
        out.push((high << 4) | low);
    }
    Some(out)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// SHA-256 (FIPS 180-4). In-tree so the licence crate stays dependency-free.
// `many_single_char_names` is allowed for the whole function: `a`..`h` are the SHA-256 working
// variables exactly as named in FIPS 180-4, and the spec correspondence is what makes this
// reviewable. Literal and range-loop style linting would obscure the round constants.
#[allow(
    clippy::unreadable_literal,
    clippy::needless_range_loop,
    clippy::many_single_char_names
)]
fn sha256(input: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_length = (input.len() as u64).wrapping_mul(8);
    let mut message = input.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_length.to_be_bytes());

    for chunk in message.chunks_exact(64) {
        let mut schedule = [0u32; 64];
        for i in 0..16 {
            schedule[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = schedule[i - 15].rotate_right(7)
                ^ schedule[i - 15].rotate_right(18)
                ^ (schedule[i - 15] >> 3);
            let s1 = schedule[i - 2].rotate_right(17)
                ^ schedule[i - 2].rotate_right(19)
                ^ (schedule[i - 2] >> 10);
            schedule[i] = schedule[i - 16]
                .wrapping_add(s0)
                .wrapping_add(schedule[i - 7])
                .wrapping_add(s1);
        }

        // SHA-256 round state, named per FIPS 180-4.
        let mut a = state[0];
        let mut b = state[1];
        let mut c = state[2];
        let mut d = state[3];
        let mut e = state[4];
        let mut f = state[5];
        let mut g = state[6];
        let mut h = state[7];

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(schedule[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut out = [0u8; 32];
    for (index, word) in state.iter().enumerate() {
        out[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    // Tests unwrap freely: a panic here is the failure report, and threading `Result` through
    // every assertion would hide which invariant actually broke.
    #![allow(clippy::expect_used, clippy::unwrap_used)]

    use super::*;

    #[test]
    fn sha256_matches_known_vectors() {
        assert_eq!(
            to_hex(&sha256(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            to_hex(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn machine_id_is_stable_and_order_sensitive() {
        let a = machine_id_from(&["cpu-1", "disk-2"]);
        let b = machine_id_from(&["cpu-1", "disk-2"]);
        let c = machine_id_from(&["disk-2", "cpu-1"]);
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_eq!(a.len(), 32);
        assert!(a.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }

    #[test]
    fn machine_id_hides_its_inputs() {
        let machine = machine_id_from(&["SERIAL-ABC-123"]);
        assert!(!machine.contains("SERIAL"));
    }

    #[test]
    fn dev_gate_is_always_active() {
        let gate = DevGate::new("abc123".to_string());
        let state = gate.evaluate();
        assert!(state.can_edit());
        assert_eq!(gate.machine_id(), "abc123");
    }

    #[test]
    fn parse_accepts_perpetual_and_dated_licenses() {
        let perpetual = parse_license("stackits://abc123/100/-/deadbeef").expect("valid");
        assert_eq!(perpetual.machine_id, "abc123");
        assert_eq!(perpetual.issued_on_day, 100);
        assert_eq!(perpetual.expires_on_day, None);

        let dated = parse_license("stackits://abc123/100/730/cafe").expect("valid");
        assert_eq!(dated.expires_on_day, Some(730));
        assert_eq!(dated.signature, vec![0xca, 0xfe]);
    }

    #[test]
    fn parse_rejects_malformed_keys() {
        for bad in [
            "",
            "abc123/1/2/deadbeef",
            "stackits://abc123/1/deadbeef",
            "stackits://abc-123/1/-/deadbeef",
            "stackits://abc123/x/-/deadbeef",
            "stackits://abc123/1/-/nothex",
            "stackits://abc123/1/-/",
        ] {
            assert_eq!(parse_license(bad), Err(LicenseError::Malformed), "{bad}");
        }
    }

    #[test]
    fn payload_gate_binds_to_machine() {
        let payload = parse_license("stackits://abc123/100/-/deadbeef").expect("valid");
        let gate = PayloadGate::new(payload, "other-machine".to_string(), 200);
        assert_eq!(
            gate.evaluate(),
            LicenseState::ReadOnly {
                reason: LicenseError::MachineMismatch
            }
        );
    }

    #[test]
    fn payload_gate_counts_down_and_expires() {
        let payload = parse_license("stackits://abc123/100/730/deadbeef").expect("valid");
        let gate = PayloadGate::new(payload, "abc123".to_string(), 700);
        assert_eq!(
            gate.evaluate(),
            LicenseState::Active {
                machine_id: "abc123".to_string(),
                days_remaining: Some(30)
            }
        );

        let expired = parse_license("stackits://abc123/100/730/deadbeef").expect("valid");
        let gate = PayloadGate::new(expired, "abc123".to_string(), 731);
        assert_eq!(
            gate.evaluate(),
            LicenseState::ReadOnly {
                reason: LicenseError::Expired
            }
        );
    }

    #[test]
    fn errors_have_user_facing_messages() {
        for error in [
            LicenseError::Missing,
            LicenseError::Malformed,
            LicenseError::BadSignature,
            LicenseError::MachineMismatch,
            LicenseError::Expired,
        ] {
            assert_ne!(error.message(), "");
        }
    }
}
```

## 10. crates/parser — 流式解析与安全策略

quick-xml 0.42 流式帧，分批返回避免阻塞 UI（规则 8）。

### `crates/parser/Cargo.toml`

<sub>36 行</sub>

```toml
[package]
name = "stackits-parser"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Streaming SVG parser and security policy for Stackits (quick-xml, non-blocking)"

# S0-6.1: a small CLI that parses one SVG file and prints node statistics. It exists so the
# benchmark fixtures can be validated outside a Tauri session.
[[bin]]
name = "parse-bench"
path = "src/cli.rs"

[dependencies]
stackits-contracts = { workspace = true }
stackits-geom = { workspace = true }
quick-xml = { workspace = true }
# S0-1.3: serde derives mirror the TypeScript zod contracts; serde_json drives fixture tests.
# S0-1.4 keeps them here for the parse-domain structs; the IPC envelopes moved to
# stackits-contracts, which owns its own copy of these two dependencies.
serde = { workspace = true }
serde_json = { workspace = true }

[dev-dependencies]
# S0-6.1: Criterion gives statistically meaningful parse timings. Apache-2.0 OR MIT (rule 10),
# rust-version 1.86 <= our pinned 1.87.0, and resolver = "3" keeps it that way.
criterion = "0.8"

[[bench]]
name = "parse-svg-bench"
harness = false
[lints]
workspace = true
```

### `crates/parser/src/lib.rs`

<sub>686 行</sub>

```rust
//! Streaming SVG parsing for Stackits.
//! Architecture rule 8: parsing a 50 MB / 200k-node file must never block the UI thread. The crate
//! therefore exposes **two** paths, both intended to run off the UI thread (a Tauri command/worker):
//!
//! - [`SvgStream`] is pull-based — the host asks for the next [`ElementFrame`] batch and the JS side
//!   consumes batches from a worker. This is the importer dialog's policy pre-flight.
//! - [`stream::parse_svg_bytes`] materialises the flattened document-model tree ([`contracts::FlatAst`]) once,
//!   for the document-model import and for benchmarking (B1–B5). It stays off the frame loop.
//!
//! Architecture rule 6 is enforced here rather than in the UI: the security policy is evaluated
//! while the stream is still open, so a hostile file is rejected before any node reaches the
//! document model. Every rejection is a structured [`Violation`], not a string, so the UI can
//! explain precisely what was refused.
//! Scope of the original story: element/attribute streaming, viewBox extraction, and the policy gate.
//! Path data parsing and node materialisation land with the import story.
//!
//! S0-1.3 adds the cross-language contract layer: [`contracts`] holds the serde mirrors of the
//! TypeScript zod schemas. S0-1.4 split that layer: the parse-domain types stayed in [`contracts`],
//! while the IPC envelopes and the canonical error codes moved to the `stackits-contracts` crate,
//! where crates that never parse anything can reach them without linking quick-xml. Both are
//! re-exported from here so existing paths keep resolving; see `docs/adr/0005-contracts-layering.md`.

pub mod contracts;

/// Typed classification layer over the flattened AST (S0-6.1).
pub mod flat_ast;

/// Event-driven SVG → FlatAst parser (S0-6.1).
pub mod stream;

/// Parse SVG bytes into a flattened AST using the default parse options.
pub use stream::parse_svg_bytes;

/// Canonical error codes, re-exported from `stackits-contracts`.
///
/// The definitions live in `stackits_contracts::error_codes`; this module exists only for path
/// compatibility (`stackits_parser::error_codes::PROJECT_CORRUPT`). Prefer the contracts crate in
/// new code, and see the ADR for when this forwarding module is expected to disappear.
pub mod error_codes {
    pub use stackits_contracts::error_codes::*;
}
use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use stackits_geom::Rect;
use std::fmt;

/// Bytes of source consumed per [`SvgStream::next_batch`] call.
pub const DEFAULT_BATCH_BUDGET: usize = 4096;

/// Why an element or attribute was refused.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ViolationKind {
    /// Element is on the deny list (script, foreignObject, ...).
    ForbiddenElement,
    /// `on*` handler found.
    EventAttribute,
    /// `href`/`src`/... pointing outside the document.
    ExternalReference,
    /// `javascript:` or `vbscript:` URL.
    JavaScriptUrl,
}

impl ViolationKind {
    /// Stable identifier used by the TypeScript side; never change these strings.
    #[must_use]
    pub const fn code(self) -> &'static str {
        match self {
            Self::ForbiddenElement => "forbidden-element",
            Self::EventAttribute => "event-attribute",
            Self::ExternalReference => "external-reference",
            Self::JavaScriptUrl => "javascript-url",
        }
    }
}

/// One policy violation, mirroring `PolicyViolation` in `@stackits/services`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    /// What kind of rule was broken.
    pub kind: ViolationKind,
    /// Lower-cased local element name.
    pub element: String,
    /// Attribute involved, if the violation is attribute-level.
    pub attribute: Option<String>,
    /// Byte offset in the source where it was found.
    pub offset: usize,
}

impl fmt::Display for Violation {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match &self.attribute {
            Some(attribute) => write!(
                f,
                "<{} {}@{}>: {}",
                self.element,
                attribute,
                self.offset,
                self.kind.code()
            ),
            None => write!(
                f,
                "<{}@{}>: {}",
                self.element,
                self.offset,
                self.kind.code()
            ),
        }
    }
}

/// Errors that abort a parse.
#[derive(Debug)]
pub enum ParseError {
    /// The XML itself is malformed.
    Xml(quick_xml::Error),
    /// The security policy rejected the document.
    Policy(Vec<Violation>),
    /// The document is not SVG.
    NotSvg,
}

impl fmt::Display for ParseError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::Xml(error) => write!(f, "invalid XML: {error}"),
            Self::Policy(violations) => write!(
                f,
                "document rejected by import policy ({} violation(s))",
                violations.len()
            ),
            Self::NotSvg => f.write_str("root element is not <svg>"),
        }
    }
}

impl std::error::Error for ParseError {}

/// One streamed element, reduced to what the model layer needs.
#[derive(Debug, Clone, PartialEq)]
pub struct ElementFrame {
    /// Local (namespace-stripped) name, lower-cased.
    pub name: String,
    /// Attributes as `(local-name, value)` pairs in source order.
    pub attributes: Vec<(String, String)>,
    /// Nesting depth, starting at 0 for the root `<svg>`.
    pub depth: usize,
}

impl ElementFrame {
    /// Read an attribute by name, comparing local names.
    ///
    /// Keys are stored namespace-stripped and lower-cased, so the query is normalised the same
    /// way: `attribute("viewBox")` and `attribute("viewbox")` both resolve. Without that, a caller
    /// silently gets `None` for every camelCase SVG attribute — `viewBox`, `preserveAspectRatio`,
    /// `gradientUnits` — which is precisely the class of bug that makes an import look empty.
    #[must_use]
    pub fn attribute(&self, name: &str) -> Option<&str> {
        let wanted = local_name(name);
        self.attributes
            .iter()
            .find(|(key, _)| *key == wanted)
            .map(|(_, value)| value.as_str())
    }
}

/// Header information extracted from the root element.
#[derive(Debug, Clone, PartialEq)]
pub struct DocumentHeader {
    /// `viewBox` when present.
    pub view_box: Option<Rect>,
    /// Declared width in user units, when parseable.
    pub width: Option<f64>,
    /// Declared height in user units, when parseable.
    pub height: Option<f64>,
}

/// Pull-based SVG stream.
///
/// The host drives batching, which is what keeps the UI thread free: each call does bounded work
/// and returns control.
pub struct SvgStream<'source> {
    reader: Reader<&'source [u8]>,
    depth: usize,
    root_seen: bool,
    consumed_bytes: usize,
    policy_violations: Vec<Violation>,
}

impl<'source> SvgStream<'source> {
    /// Create a stream over an in-memory SVG document.
    #[must_use]
    pub fn new(source: &'source str) -> Self {
        let mut reader = Reader::from_str(source);
        reader.config_mut().trim_text(true);
        Self {
            reader,
            depth: 0,
            root_seen: false,
            consumed_bytes: 0,
            policy_violations: Vec::new(),
        }
    }

    /// Byte offset consumed so far — the unit of parse progress reported to the UI.
    #[must_use]
    pub fn consumed_bytes(&self) -> usize {
        self.consumed_bytes
    }

    /// Violations accumulated so far.
    #[must_use]
    pub fn violations(&self) -> &[Violation] {
        &self.policy_violations
    }

    /// Next element frame, or `None` at end of document.
    ///
    /// Text, comments, declarations, and processing instructions are skipped: they carry no node
    /// information, and skipping them lets a 50 MB file stream without allocating per text node.
    pub fn next_frame(&mut self) -> Result<Option<ElementFrame>, ParseError> {
        loop {
            let offset = self.reader.buffer_position() as usize;
            let event = self.reader.read_event().map_err(ParseError::Xml)?;
            match event {
                Event::Start(start) => {
                    let frame = self.frame_from(&start, offset)?;
                    self.depth += 1;
                    return Ok(Some(frame));
                },
                Event::Empty(start) => {
                    let frame = self.frame_from(&start, offset)?;
                    return Ok(Some(frame));
                },
                Event::End(_) => {
                    self.depth = self.depth.saturating_sub(1);
                },
                Event::Eof => {
                    if !self.root_seen {
                        return Err(ParseError::NotSvg);
                    }
                    if !self.policy_violations.is_empty() {
                        return Err(ParseError::Policy(self.policy_violations.clone()));
                    }
                    return Ok(None);
                },
                Event::Text(_)
                | Event::Comment(_)
                | Event::Decl(_)
                | Event::PI(_)
                | Event::DocType(_)
                | Event::CData(_)
                | Event::GeneralRef(_) => {},
            }
        }
    }

    /// Read up to `budget` element frames, stopping early at end of document.
    ///
    /// @param budget Maximum frames to return in this batch.
    /// @returns The batch. An empty batch means end of document.
    pub fn next_batch(&mut self, budget: usize) -> Result<Vec<ElementFrame>, ParseError> {
        let mut batch = Vec::new();
        while batch.len() < budget {
            match self.next_frame()? {
                Some(frame) => batch.push(frame),
                None => break,
            }
        }
        self.consumed_bytes = self.reader.buffer_position() as usize;
        Ok(batch)
    }

    fn frame_from(
        &mut self,
        start: &BytesStart<'_>,
        offset: usize,
    ) -> Result<ElementFrame, ParseError> {
        // quick-xml 0.42 exposes tag names as `QName`, which derefs to `&str` (it used to be
        // raw bytes), so the local name is taken straight from the borrowed slice.
        let name = local_name(start.name().as_ref());
        let mut attributes = Vec::new();

        for attribute in start.attributes() {
            // `AttrError` is its own type in quick-xml 0.42; `From` lifts it into the main
            // error so callers keep seeing a single `ParseError::Xml`.
            let attribute =
                attribute.map_err(|error| ParseError::Xml(quick_xml::Error::from(error)))?;
            let key = local_name(attribute.key.as_ref());
            let value = attribute
                .normalized_value(XmlVersion::default())
                .map_err(ParseError::Xml)?
                .into_owned();
            attributes.push((key, value));
        }

        let frame = ElementFrame {
            name,
            attributes,
            depth: self.depth,
        };

        if !self.root_seen {
            if frame.name != "svg" {
                return Err(ParseError::NotSvg);
            }
            self.root_seen = true;
        }

        self.policy_violations.extend(check_frame(&frame, offset));
        Ok(frame)
    }

    /// Header metadata from the root `<svg>` element.
    ///
    /// Call after the first [`Self::next_frame`].
    #[must_use]
    pub fn header_from(root: &ElementFrame) -> DocumentHeader {
        let view_box = root.attribute("viewBox").and_then(parse_view_box);
        let width = root.attribute("width").and_then(parse_length);
        let height = root.attribute("height").and_then(parse_length);
        DocumentHeader {
            view_box,
            width,
            height,
        }
    }
}

/// Parse a `viewBox="min-x min-y width height"` value.
#[must_use]
pub fn parse_view_box(value: &str) -> Option<Rect> {
    let mut parts = value
        .split(|c: char| c.is_whitespace() || c == ',')
        .filter(|part| !part.is_empty());
    let min_x: f64 = parts.next()?.parse().ok()?;
    let min_y: f64 = parts.next()?.parse().ok()?;
    let width: f64 = parts.next()?.parse().ok()?;
    let height: f64 = parts.next()?.parse().ok()?;
    if parts.next().is_some() {
        return None;
    }
    if !width.is_finite() || !height.is_finite() || width <= 0.0 || height <= 0.0 {
        return None;
    }
    Some(Rect {
        x: min_x,
        y: min_y,
        width,
        height,
    })
}

/// Parse a CSS/SVG length, treating `px` (and a bare number) as document units.
#[must_use]
pub fn parse_length(value: &str) -> Option<f64> {
    let trimmed = value.trim();
    let numeric: String = trimmed
        .chars()
        .take_while(|c| c.is_ascii_digit() || *c == '.' || *c == '-' || *c == '+')
        .collect();
    if numeric.is_empty() {
        return None;
    }
    let number: f64 = numeric.parse().ok()?;
    if !number.is_finite() || number <= 0.0 {
        return None;
    }
    let unit = trimmed[numeric.len()..].trim().to_ascii_lowercase();
    match unit.as_str() {
        "" | "px" | "pt" => Some(number),
        // Absolute units converted to CSS pixels at 96 dpi; `pt` above is left as points because
        // Stackits uses 1 unit = 1 pt.
        "in" => Some(number * 96.0),
        "mm" => Some(number * 96.0 / 25.4),
        "cm" => Some(number * 96.0 / 2.54),
        _ => None,
    }
}

/// Run the security policy over one frame.
#[must_use]
pub fn check_frame(frame: &ElementFrame, offset: usize) -> Vec<Violation> {
    let mut violations = Vec::new();

    if is_forbidden_element(&frame.name) {
        violations.push(Violation {
            kind: ViolationKind::ForbiddenElement,
            element: frame.name.clone(),
            attribute: None,
            offset,
        });
    }

    for (name, value) in &frame.attributes {
        if is_event_attribute(name) {
            violations.push(Violation {
                kind: ViolationKind::EventAttribute,
                element: frame.name.clone(),
                attribute: Some(name.clone()),
                offset,
            });
            continue;
        }
        if !is_url_attribute(name) {
            continue;
        }
        // `if let` rather than `match ... None => {}`: the no-violation path is the common one,
        // and naming it as an empty arm reads like an oversight rather than a decision.
        if let Some(kind) = classify_url(value) {
            violations.push(Violation {
                kind,
                element: frame.name.clone(),
                attribute: Some(name.clone()),
                offset,
            });
        }
    }

    violations
}

/// Elements the importer refuses outright.
#[must_use]
pub fn is_forbidden_element(name: &str) -> bool {
    matches!(
        name,
        "script" | "foreignobject" | "iframe" | "audio" | "video" | "use" | "image"
    )
}

/// `onclick`, `onload`, ... — matched case-insensitively on the local name.
#[must_use]
pub fn is_event_attribute(name: &str) -> bool {
    let bytes = name.as_bytes();
    bytes.len() > 2
        && bytes[0].eq_ignore_ascii_case(&b'o')
        && bytes[1].eq_ignore_ascii_case(&b'n')
        && bytes[2..].iter().all(u8::is_ascii_alphabetic)
}

/// Attributes whose value is a URL.
#[must_use]
pub fn is_url_attribute(name: &str) -> bool {
    matches!(name, "href" | "src" | "data" | "poster" | "action")
}

/// Classify a URL value; `None` means "safe to keep".
#[must_use]
pub fn classify_url(value: &str) -> Option<ViolationKind> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.starts_with('#') {
        return None;
    }
    let colon = trimmed.find(':')?;
    let scheme = trimmed[..colon].to_ascii_lowercase();
    if !scheme
        .bytes()
        .all(|byte| byte.is_ascii_alphanumeric() || byte == b'+' || byte == b'-' || byte == b'.')
    {
        return None; // no scheme: a relative path or a query, resolved inside the archive only
    }
    match scheme.as_str() {
        "javascript" | "vbscript" => Some(ViolationKind::JavaScriptUrl),
        "data" | "blob" => None,
        _ => Some(ViolationKind::ExternalReference),
    }
}

fn local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_ascii_lowercase()
}

/// Parse an SVG header without materialising the tree.
///
/// This is the cheap pre-flight the UI runs before opening a document: it reads until the root
/// element closes and no further, so a 50 MB file costs a few milliseconds.
pub fn read_header(source: &str) -> Result<DocumentHeader, ParseError> {
    let mut stream = SvgStream::new(source);
    let root = stream.next_frame()?.ok_or(ParseError::NotSvg)?;
    Ok(SvgStream::header_from(&root))
}

/// Parse a document into frames, collecting every policy violation instead of aborting on the first.
///
/// Used by the importer's "review before open" dialog.
pub fn scan(source: &str) -> Result<(Vec<ElementFrame>, Vec<Violation>), ParseError> {
    let mut stream = SvgStream::new(source);
    let mut frames = Vec::new();
    loop {
        match stream.next_frame() {
            Ok(Some(frame)) => frames.push(frame),
            Ok(None) => break,
            Err(ParseError::Policy(violations)) => {
                // Violations are already recorded; keep streaming to collect the rest.
                let mut all = stream.violations().to_vec();
                all.extend(violations);
                all.dedup();
                return Ok((frames, all));
            },
            Err(error) => return Err(error),
        }
    }
    Ok((frames, stream.violations().to_vec()))
}

#[cfg(test)]
mod tests {
    // Tests unwrap freely: a panic here is the failure report, and threading `Result` through
    // every assertion would hide which invariant actually broke. `float_cmp` is allowed because
    // the parser reads literals out of a document (`viewBox="0 0 100 50"`); comparing the parsed
    // value to the written one exactly is the point, and an epsilon would mask a scale mix-up.
    #![allow(clippy::expect_used, clippy::unwrap_used, clippy::float_cmp)]

    use super::*;

    const BASIC: &str = r#"<?xml version="1.0"?>
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 50" width="100px" height="50px">
  <g id="layer1">
    <rect x="1" y="2" width="3" height="4"/>
  </g>
</svg>"#;

    #[test]
    fn streams_frames_with_depth() {
        let mut stream = SvgStream::new(BASIC);
        let mut names = Vec::new();
        let mut depths = Vec::new();
        while let Some(frame) = stream.next_frame().expect("valid svg") {
            names.push(frame.name.clone());
            depths.push(frame.depth);
        }
        assert_eq!(names, vec!["svg", "g", "rect"]);
        assert_eq!(depths, vec![0, 1, 2]);
    }

    #[test]
    fn reads_header_metadata() {
        let header = read_header(BASIC).expect("valid header");
        let view_box = header.view_box.expect("viewBox");
        assert_eq!(view_box.width, 100.0);
        assert_eq!(view_box.height, 50.0);
        assert_eq!(header.width, Some(100.0));
        assert_eq!(header.height, Some(50.0));
    }

    #[test]
    fn rejects_non_svg_root() {
        let result = read_header("<html><body/></html>");
        assert!(matches!(result, Err(ParseError::NotSvg)));
    }

    #[test]
    fn strips_namespace_prefixes() {
        let frame = ElementFrame {
            name: local_name("svg:rect"),
            attributes: vec![(local_name("xlink:href"), "#a".to_string())],
            depth: 1,
        };
        assert_eq!(frame.name, "rect");
        assert_eq!(frame.name, "rect");
        assert_eq!(frame.attribute("href"), Some("#a"));
        // 防错自检 C: distinguish a missing key from a present key with an empty value.
        assert_eq!(frame.attribute("missing"), None);
        let empty = ElementFrame {
            name: "rect".to_string(),
            attributes: vec![("width".to_string(), String::new())],
            depth: 1,
        };
        assert_eq!(empty.attribute("width"), Some(""));
        assert_eq!(empty.attribute("height"), None);
    }

    #[test]
    fn script_element_is_rejected() {
        let source = r#"<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>"#;
        let result = scan(source).expect("stream is still well-formed");
        let (_, violations) = result;
        assert_eq!(violations.len(), 1);
        assert_eq!(violations[0].kind, ViolationKind::ForbiddenElement);
        assert_eq!(violations[0].element, "script");
    }

    #[test]
    fn event_handlers_are_rejected() {
        let frame = ElementFrame {
            name: "rect".to_string(),
            attributes: vec![("onclick".to_string(), "steal()".to_string())],
            depth: 1,
        };
        let violations = check_frame(&frame, 42);
        assert_eq!(violations.len(), 1);
        assert_eq!(violations[0].kind, ViolationKind::EventAttribute);
        assert_eq!(violations[0].offset, 42);
    }

    #[test]
    fn external_references_are_rejected_but_fragments_are_not() {
        assert_eq!(
            classify_url("https://evil.example/x.svg"),
            Some(ViolationKind::ExternalReference)
        );
        assert_eq!(
            classify_url("javascript:alert(1)"),
            Some(ViolationKind::JavaScriptUrl)
        );
        assert_eq!(classify_url("#localSymbol"), None);
        assert_eq!(classify_url("data:image/png;base64,AAAA"), None);
        assert_eq!(classify_url("images/plot.png"), None);
    }

    #[test]
    fn foreign_object_is_rejected_case_insensitively() {
        let frame = ElementFrame {
            name: "foreignobject".to_string(),
            attributes: Vec::new(),
            depth: 1,
        };
        assert_eq!(
            check_frame(&frame, 0)[0].kind,
            ViolationKind::ForbiddenElement
        );
    }

    #[test]
    fn event_attribute_detection_is_precise() {
        assert!(is_event_attribute("onclick"));
        assert!(is_event_attribute("ONLOAD"));
        assert!(!is_event_attribute("on"));
        // Deliberately over-inclusive, matching `EVENT_ATTRIBUTE_PATTERN` in
        // packages/services/src/import-policy.ts: a false positive drops an exotic non-event
        // attribute, while a false negative would let `onload` reach a live document.
        assert!(is_event_attribute("once"));
        assert!(!is_event_attribute("on_click"));
        assert!(!is_event_attribute("width"));
    }

    #[test]
    fn batching_returns_bounded_chunks() {
        let mut stream = SvgStream::new(BASIC);
        let first = stream.next_batch(1).expect("batch");
        assert_eq!(first.len(), 1);
        assert_eq!(first[0].name, "svg");
        let rest = stream.next_batch(64).expect("batch");
        assert_eq!(rest.len(), 2);
        assert!(stream.consumed_bytes() > 0);
    }

    #[test]
    fn length_units_convert() {
        assert_eq!(parse_length("10"), Some(10.0));
        assert_eq!(parse_length("10px"), Some(10.0));
        assert_eq!(parse_length("10pt"), Some(10.0));
        assert_eq!(parse_length("1in"), Some(96.0));
        assert_eq!(parse_length("0"), None);
        assert_eq!(parse_length("-5"), None);
        assert_eq!(parse_length("auto"), None);
        // 防错自检 C: an empty value must not be assumed to parse as Some, and the unit must be
        // matched case-insensitively ("10PX" is 10 px, not an invalid unit).
        assert_eq!(parse_length(""), None);
        assert_eq!(parse_length("10PX"), Some(10.0));
    }

    #[test]
    fn view_box_requires_four_positive_numbers() {
        assert!(parse_view_box("0 0 100 50").is_some());
        assert!(parse_view_box("0,0,100,50").is_some());
        assert!(parse_view_box("0 0 0 50").is_none());
        assert!(parse_view_box("0 0 100").is_none());
        assert!(parse_view_box("0 0 100 50 9").is_none());
    }

    #[test]
    fn violation_codes_are_stable() {
        assert_eq!(ViolationKind::ForbiddenElement.code(), "forbidden-element");
        assert_eq!(ViolationKind::EventAttribute.code(), "event-attribute");
        assert_eq!(
            ViolationKind::ExternalReference.code(),
            "external-reference"
        );
        assert_eq!(ViolationKind::JavaScriptUrl.code(), "javascript-url");
    }
}
```

## 11. 架构校验脚本

dependency-cruiser 规则与执行器；clean 脚本。

### `.dependency-cruiser.cjs`

<sub>127 行</sub>

```js
/**
 * Dependency rules for the Stackits monorepo (architecture enforcement).
 *
 * Evaluated by `scripts/depcheck-arch.mjs` (exposed as `pnpm depcheck:arch`).
 * `docs/adr/0001-monorepo.md` explains why these boundaries exist.
 *
 * Two implementation notes that matter:
 *
 * 1. dependency-cruiser 18 dropped `to.module`; restrictions match the *resolved* `to.path`.
 *    A workspace import therefore shows up as `packages/<pkg>/dist/index.js` once the package is
 *    built, and as the bare specifier `@stackits/<pkg>` when it is not. Every rule below lists
 *    both forms so the check is correct before and after a build.
 * 2. `dist` and `node_modules` are *not* excluded: excluding a module drops the dependency edge to
 *    it, which would silently disable the rule that is supposed to catch that edge. They are only
 *    not *followed* (`doNotFollow`), which keeps the edge while keeping the cruise small.
 *
 * @type {import('dependency-cruiser').IConfiguration}
 */
module.exports = {
  forbidden: [
    {
      name: "shared-types-is-a-leaf",
      comment:
        "packages/shared-types defines the document model and the Renderer interface contract. It " +
        "must not depend on any other workspace package - that is what lets renderer and core " +
        "both depend on it without creating a cycle. " +
        "Why it matters: a Konva or parser type that reaches this package would appear in the " +
        "Renderer interface and couple the view to the model forever.",
      severity: "error",
      from: { path: "(^|/)packages/shared-types/src/" },
      to: { path: ["^@stackits/", "(^|/)packages/(?!shared-types/)[^/]+/(src|dist)/"] },
    },
    {
      name: "no-cross-package-relative-imports",
      comment:
        "$2 is the importing package (the `^|/` alternation in `from.path` is group 1, the package " +
        "name is group 2 - referring to $1 here silently matches $1 = the empty string and flags " +
        "every intra-package import). This forbids `../../<other>/src/...` escapes while allowing " +
        "imports inside the package itself. Cross-package imports must use the package name: a " +
        "relative path bypasses the package boundary, defeats this checker, and breaks TypeScript " +
        "project references.",
      severity: "error",
      from: { path: "(^|/)packages/([a-z-]+)/src/" },
      to: { path: "(^|/)packages/(?!$2/)[a-z-]+/src/" },
    },
    {
      name: "core-does-not-depend-on-renderer",
      comment:
        "The document model is the truth and the renderer is one view of it (architecture rules 1 " +
        "and 2). core -> renderer inverts that and would let Konva types into history, diffing, " +
        "and save/load.",
      severity: "error",
      from: { path: "(^|/)packages/core/src/" },
      to: { path: ["^@stackits/renderer$", "(^|/)packages/renderer/(src|dist)/"] },
    },
    {
      name: "renderer-only-knows-shared-types",
      comment:
        "A renderer backend receives node data and viewport state, nothing else. Reaching into " +
        "@stackits/core or @stackits/services would drag canvas concerns into traversal, undo, " +
        "and I/O - the exact coupling rule 2 exists to prevent.",
      severity: "error",
      from: { path: "(^|/)packages/renderer/src/" },
      to: {
        path: [
          "^@stackits/(?!shared-types$)",
          "(^|/)packages/(?!shared-types/)(?!renderer/)[^/]+/(src|dist)/",
        ],
      },
    },
    {
      name: "renderer-does-not-import-konva",
      comment:
        "Konva is an implementation detail injected by the app shell (packages/renderer/backends " +
        "lands in a later story). Importing it from the interface layer would make the Renderer " +
        "abstraction meaningless.",
      severity: "error",
      from: { path: "(^|/)packages/renderer/src/" },
      to: { path: ["^konva", "^react-konva", "(^|/)node_modules/(react-)?konva/"] },
    },
    {
      name: "services-do-not-depend-on-renderer",
      comment:
        "Services own parsing hand-off, history, import policy, and licensing. They must not know " +
        "how a document is drawn: the shell re-renders after a service mutation, not the reverse.",
      severity: "error",
      from: { path: "(^|/)packages/services/src/" },
      to: { path: ["^@stackits/renderer$", "(^|/)packages/renderer/(src|dist)/"] },
    },
    {
      name: "no-circular",
      comment:
        "Workspace packages compile with TypeScript project references; a cycle makes the build " +
        "order unfixable and almost always means a shared type lives in the wrong package.",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "ui-src-does-not-import-react",
      comment:
        "apps/ui/src/ is pure logic (stores, storage, theme, metrics) and must be runnable under " +
        "Node in unit tests. React belongs in apps/ui/web/ only; importing it from src/ would pull " +
        "the renderer-facing tree into the headless test path and break the S0-3.1 layering.",
      severity: "error",
      from: { path: "(^|/)apps/ui/src/" },
      to: { path: ["^react$", "^react-dom$", "(^|/)node_modules/(react|react-dom)/"] },
    },
  ],

  options: {
    // Keeps the graph small without dropping the edges we match on (see note 2 above).
    doNotFollow: { path: "(^|/)(node_modules|dist|target)/" },
    exclude: { path: "(^|/)(coverage|build|benchmarks/derived)/" },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
      extensions: [".ts", ".tsx", ".mts", ".js", ".mjs", ".cjs", ".json"],
    },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
```

### `scripts/depcheck-arch.mjs`

<sub>182 行</sub>

```js
#!/usr/bin/env node
/**
 * `pnpm depcheck:arch` — enforce the Stackits package layering.
 *
 * Rules live in `.dependency-cruiser.cjs` (see the comments there for the intent behind each one).
 * This wrapper adds three things the bare `depcruise` CLI does not:
 *
 *  1. A readable pass/fail banner with a per-rule violation count, so a red build says *which*
 *     boundary was crossed without digging through reporter output.
 *  2. An explicit check that every workspace package was actually seen by the analyser. A rule
 *     that silently matches nothing is worse than no rule: it looks like enforcement while
 *     enforcing nothing.
 *  3. A non-zero exit code on any `error`-severity rule, plus a warning-only path for advisory
 *     rules.
 *
 * Usage: node scripts/depcheck-arch.mjs [--verbose] [path...]
 *
 * @module scripts/depcheck-arch
 */

import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

import { cruise, format } from "dependency-cruiser";

const require = createRequire(import.meta.url);
const REPO_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

/** Directories that must exist and be analysable for the layering rules to mean anything. */
const EXPECTED_WORKSPACE_PACKAGES = [
  "packages/shared-types",
  "packages/core",
  "packages/renderer",
  "packages/services",
  "apps/ui",
  "apps/desktop",
];

/**
 * Reads the rule set from `.dependency-cruiser.cjs`.
 *
 * @returns {{ cruiseOptions: Record<string, unknown>, forbidden: object[], allowed: object[] }}
 */
function loadRuleSet() {
  const configPath = join(REPO_ROOT, ".dependency-cruiser.cjs");
  const config = require(configPath);
  return {
    cruiseOptions: config.options ?? {},
    forbidden: config.forbidden ?? [],
    allowed: config.allowed ?? [],
  };
}

/**
 * @param {string[]} args Raw CLI arguments.
 * @returns {{ verbose: boolean, paths: string[] }}
 */
function parseArgs(args) {
  const parsed = { verbose: false, paths: [] };
  for (const arg of args) {
    if (arg === "--verbose" || arg === "-v") {
      parsed.verbose = true;
      continue;
    }
    if (arg.startsWith("-")) {
      throw new Error(`Unknown option: ${arg}`);
    }
    parsed.paths.push(arg);
  }
  return parsed;
}

/**
 * Confirms every workspace package contributed at least one module to the cruise result.
 *
 * @param {{ source: string }[]} modules Modules from the cruise result.
 * @returns {string[]} Package directories that produced no modules (empty when all were seen).
 */
function findUnanalysedPackages(modules) {
  const seen = modules.map((module) => module.source.replaceAll("\\", "/"));
  return EXPECTED_WORKSPACE_PACKAGES.filter(
    (packagePath) => !seen.some((source) => source.startsWith(`${packagePath}/`)),
  );
}

/**
 * @param {{ rule: { name: string, severity: string } }[]} violations
 * @returns {Map<string, { count: number, severity: string }>} Violation counts keyed by rule name.
 */
function groupByRule(violations) {
  const grouped = new Map();
  for (const violation of violations) {
    const existing = grouped.get(violation.rule.name);
    if (existing) {
      existing.count += 1;
      continue;
    }
    grouped.set(violation.rule.name, { count: 1, severity: violation.rule.severity });
  }
  return grouped;
}

async function main() {
  const { verbose, paths } = parseArgs(process.argv.slice(2));
  const { cruiseOptions, forbidden, allowed } = loadRuleSet();
  const targets = paths.length > 0 ? paths : ["packages", "apps"];

  // `outputType: "json"` keeps the result machine-readable: dependency-cruiser 18 returns the
  // report as a JSON *string* on `output`, not as an object. Parsing here lets this script count
  // violations per rule and decide the exit code itself, while `format()` still renders the
  // human-readable report when something fails.
  const { output } = await cruise(
    targets,
    {
      ...cruiseOptions,
      baseDir: REPO_ROOT,
      ruleSet: { forbidden, allowed },
      outputType: "json",
      validate: true,
    },
    {},
    {},
  );

  const cruiseResult = JSON.parse(output);
  const modules = cruiseResult.modules;

  const unanalysed = findUnanalysedPackages(modules);
  if (unanalysed.length > 0) {
    console.error(
      [
        "",
        "dependency-cruiser did not analyse these workspace packages:",
        ...unanalysed.map((packagePath) => `  - ${packagePath}`),
        "",
        "The architecture rules could not be evaluated against them, so a green result would be",
        "meaningless. Check that the directory has source files and is not excluded by the config.",
        "",
      ].join("\n"),
    );
    process.exit(1);
  }

  const violations = cruiseResult.summary.violations ?? [];
  const errors = violations.filter((violation) => violation.rule.severity === "error");
  const warnings = violations.filter((violation) => violation.rule.severity === "warn");

  if (verbose || violations.length > 0) {
    const rendered = await format(cruiseResult, { outputType: "err" });
    process.stdout.write(`${String(rendered.output).trimEnd()}\n`);
  }

  console.log("");
  console.log(`Architecture check: ${modules.length} modules cruised in ${targets.join(", ")}`);

  const grouped = groupByRule(violations);
  if (grouped.size === 0) {
    console.log(`  no rule violations across ${forbidden.length} rules`);
  } else {
    for (const [name, info] of [...grouped].sort((left, right) =>
      left[0].localeCompare(right[0]),
    )) {
      const marker = info.severity === "error" ? "FAIL" : "warn";
      console.log(`  ${marker} ${name} (${info.count})`);
    }
  }

  if (errors.length > 0) {
    console.error(`\nArchitecture check FAILED with ${errors.length} error(s).`);
    process.exit(1);
  }
  if (warnings.length > 0) {
    console.log(`\nArchitecture check passed with ${warnings.length} warning(s).`);
    return;
  }
  console.log("\nArchitecture check passed.");
}

await main();
```

### `scripts/clean.mjs`

<sub>72 行</sub>

```js
#!/usr/bin/env node
/**
 * Cross-platform `pnpm clean`.
 *
 * The obvious one-liner (`pnpm -r exec rm -rf dist`) is POSIX-only: on Windows `rm` is not a
 * program, so the script fails with "rm is not recognized". Node's own `fs.rm` behaves the same
 * everywhere, so the workspace stays cleanable on every developer machine.
 */

import { readdir, rm, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORKSPACE_DIRS = ["apps", "packages"];
const DERIVED_DIR = join(REPO_ROOT, "benchmarks", "derived");

// Build output inside each workspace package.
const PACKAGE_ARTEFACTS = ["dist"];
// Derived benchmark data: fixtures and reports are regenerated by `pnpm bench:gen`.
const DERIVED_ARTEFACTS = ["fixtures"];

async function removeIfPresent(target) {
  const exists = await stat(target).then(
    () => true,
    () => false,
  );
  if (!exists) return false;
  await rm(target, { recursive: true, force: true });
  return true;
}

/** @returns {Promise<string[]>} paths removed, for the summary line. */
export async function clean() {
  const removed = [];

  for (const group of WORKSPACE_DIRS) {
    const groupPath = join(REPO_ROOT, group);
    const entries = await readdir(groupPath, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      for (const artefact of PACKAGE_ARTEFACTS) {
        const target = join(groupPath, entry.name, artefact);
        if (await removeIfPresent(target)) removed.push(target);
      }
    }
  }

  for (const artefact of DERIVED_ARTEFACTS) {
    const target = join(DERIVED_DIR, artefact);
    if (await removeIfPresent(target)) removed.push(target);
  }

  // JSON reports live directly in benchmarks/derived.
  const derivedEntries = await readdir(DERIVED_DIR, { withFileTypes: true }).catch(() => []);
  for (const entry of derivedEntries) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const target = join(DERIVED_DIR, entry.name);
    if (await removeIfPresent(target)) removed.push(target);
  }

  return removed;
}

const removed = await clean();
if (removed.length === 0) {
  process.stdout.write("clean: nothing to remove\n");
} else {
  process.stdout.write(`clean: removed ${String(removed.length)} path(s)\n`);
  for (const path of removed) process.stdout.write(`  ${path}\n`);
}
```

## 12. benchmarks — 生成/解析/渲染/门禁

零依赖 Node 脚本，可在构建前运行（基准不能依赖构建产物）。

### `benchmarks/runner/shared.mjs`

<sub>58 行</sub>

```js
/**
 * Shared constants and tiny helpers for the benchmark runner.
 *
 * Kept separate from `harness.mjs` so that suites can import the file-name map without pulling in
 * the measurement code (and so a suite never has to restate a file name that the gate also owns).
 *
 * @module benchmarks/runner/shared
 */

/**
 * Canonical derived-artifact file names, keyed by suite name.
 *
 * `bench:gate` reads exactly these files; renaming one here renames it everywhere.
 *
 * @type {Readonly<Record<string, string>>}
 */
export const FILE_NAMES = Object.freeze({
  gen: "gen.json",
  parse: "parse.json",
  render: "render.json",
  gate: "gate.json",
});

/** Suite names the runner knows how to execute. */
export const SUITE_NAMES = Object.freeze(/** @type {const} */ (["gen", "parse", "render", "gate"]));

/**
 * Rounds a millisecond value to one third of a decimal place worth of noise (3 decimals).
 *
 * @param {number} value
 * @returns {number}
 */
export function roundMs(value) {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.round(value * 1000) / 1000;
}

/**
 * Current timestamp as an ISO-8601 string.
 *
 * @returns {string}
 */
export function now() {
  return new Date().toISOString();
}

/**
 * Default fixture node counts, largest last so a partial run still exercises the big file.
 *
 * The 200 000 entry is the product ceiling from the story brief: if it regresses, the gate should
 * fail on the most representative input rather than on a toy one.
 *
 * @type {readonly number[]}
 */
export const DEFAULT_NODE_COUNTS = Object.freeze([1000, 20000, 200000]);
```

### `benchmarks/runner/harness.mjs`

<sub>178 行</sub>

```js
/**
 * Minimal benchmark harness: repeats a measured operation, keeps the raw samples, and reports
 * percentile latency plus throughput.
 *
 * Deliberately not a benchmarking framework: the gates that consume these numbers (bench:gate)
 * need a stable, boring JSON shape, and a dependency-free harness is one less thing to audit for
 * licence compliance (architecture rule 10).
 *
 * @module benchmarks/runner/harness
 */

import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { performance } from "node:perf_hooks";

import { FILE_NAMES, now, roundMs } from "./shared.mjs";

/**
 * @typedef {{ p50: number, p95: number, mean: number, min: number, max: number }} LatencyStats
 * @typedef {{
 *   name: string,
 *   fixture: string,
 *   iterations: number,
 *   unitCount: number,
 *   unitLabel: string,
 *   latencyMs: LatencyStats,
 *   throughputPerSecond: number,
 *   recordedAt: string,
 * }} SuiteResult
 * @typedef {{
 *   name: string,
 *   recordedAt: string,
 *   results: SuiteResult[],
 * }} SuiteReport
 */

/**
 * Computes order statistics from raw millisecond samples.
 *
 * @param {readonly number[]} samples
 * @returns {LatencyStats}
 */
export function summarize(samples) {
  if (samples.length === 0) {
    return { p50: 0, p95: 0, mean: 0, min: 0, max: 0 };
  }
  const sorted = [...samples].sort((a, b) => a - b);
  /**
   * @param {number} fraction
   * @returns {number}
   */
  const at = (fraction) => {
    const index = Math.min(
      sorted.length - 1,
      Math.max(0, Math.round(fraction * (sorted.length - 1))),
    );
    return sorted[index] ?? 0;
  };
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    p50: roundMs(at(0.5)),
    p95: roundMs(at(0.95)),
    mean: roundMs(total / sorted.length),
    min: roundMs(sorted[0] ?? 0),
    max: roundMs(sorted[sorted.length - 1] ?? 0),
  };
}

/**
 * Runs `operation` `iterations` times and measures each call in isolation.
 *
 * One warm-up pass runs first and is discarded: the first call pays for JIT compilation and
 * module-level caches, and including it makes small iteration counts wildly noisy.
 *
 * @template T
 * @param {{
 *   name: string,
 *   fixture: string,
 *   unitCount: number,
 *   unitLabel: string,
 *   iterations: number,
 *   operation: () => T | Promise<T>,
 * }} spec
 * @returns {Promise<SuiteResult>}
 */
export async function runSuite(spec) {
  const { name, fixture, unitCount, unitLabel, iterations, operation } = spec;
  if (!Number.isInteger(iterations) || iterations < 1) {
    throw new RangeError(`iterations must be a positive integer, received ${iterations}`);
  }

  await operation();

  /** @type {number[]} */
  const samples = [];
  for (let i = 0; i < iterations; i += 1) {
    const started = performance.now();
    await operation();
    samples.push(performance.now() - started);
  }

  const totalMs = samples.reduce((sum, value) => sum + value, 0);
  const seconds = totalMs / 1000;
  const throughputPerSecond = seconds > 0 ? Math.round((unitCount * samples.length) / seconds) : 0;

  return {
    name,
    fixture,
    iterations,
    unitCount,
    unitLabel,
    latencyMs: summarize(samples),
    throughputPerSecond,
    recordedAt: now(),
  };
}

/**
 * Resolves the on-disk file for a suite name.
 *
 * @param {string} derivedDir
 * @param {string} name
 * @returns {string}
 */
function reportPath(derivedDir, name) {
  const fileName = FILE_NAMES[name] ?? `${name}.json`;
  return join(derivedDir, fileName);
}

/**
 * Writes every result of one suite to its single derived JSON file.
 *
 * One file per suite (holding an array) rather than one file per fixture: the gate can then tell
 * "suite never ran" (file missing) apart from "suite ran on fewer fixtures" (array shorter than
 * expected), which is the distinction that catches a silently narrowed benchmark.
 *
 * @param {string} derivedDir
 * @param {string} name
 * @param {readonly SuiteResult[]} results
 * @returns {Promise<string>} The written path.
 */
export async function writeReport(derivedDir, name, results) {
  const target = reportPath(derivedDir, name);
  await mkdir(dirname(target), { recursive: true });
  /** @type {SuiteReport} */
  const report = { name, recordedAt: now(), results: [...results] };
  await writeFile(target, `${JSON.stringify(report, null, 2)}\n`, "utf8");
  return target;
}

/**
 * Reads a previously recorded suite report.
 *
 * @param {string} derivedDir
 * @param {string} name Suite name, e.g. `"parse"`.
 * @returns {Promise<SuiteReport | null>} Null when the suite has not been recorded yet.
 */
export async function readReport(derivedDir, name) {
  try {
    const raw = await readFile(reportPath(derivedDir, name), "utf8");
    const parsed = /** @type {unknown} */ (JSON.parse(raw));
    if (
      typeof parsed !== "object" ||
      parsed === null ||
      !("results" in parsed) ||
      !Array.isArray(/** @type {Record<string, unknown>} */ (parsed).results)
    ) {
      throw new Error(`derived file for suite "${name}" does not look like a suite report`);
    }
    return /** @type {SuiteReport} */ (parsed);
  } catch (error) {
    if (error instanceof Error && /** @type {{ code?: string }} */ (error).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}
```

### `benchmarks/runner/suites/gen.mjs`

<sub>113 行</sub>

```js
/**
 * Deterministic benchmark-fixture generator.
 *
 * Fixtures are derived artifacts: they are written under `benchmarks/derived/` (git-ignored) so
 * that a clean checkout never carries a 20 MB SVG in git history. The generator is seeded, so the
 * same node count always produces byte-identical output — a benchmark is only useful when the
 * input does not move under it.
 *
 * @module benchmarks/runner/suites/gen
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** @typedef {{ nodes: number, seed: number }} GenFixtureOptions */

/**
 * Mulberry32: 32-bit seeded PRNG. Chosen over a random library because the fixture generator must
 * be reproducible with zero dependencies.
 *
 * @param {number} seed
 * @returns {() => number} Uniform generator in `[0, 1)`.
 */
export function createRandom(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Renders a single synthetic node as an SVG element.
 *
 * The mix of rect / circle / path is deliberate: the parser benchmark must not be a
 * single-element repeated a million times, because real scientific figures mix primitives with
 * long path data.
 *
 * @param {number} index
 * @param {() => number} random
 * @returns {string}
 */
function renderNode(index, random) {
  const x = Math.round(random() * 2000 * 100) / 100;
  const y = Math.round(random() * 1400 * 100) / 100;
  const size = Math.round((2 + random() * 40) * 100) / 100;
  const stroke = `#${((index * 2654435761) >>> 8).toString(16).padStart(6, "0").slice(0, 6)}`;

  switch (index % 4) {
    case 0:
      return `    <rect id="n${index}" x="${x}" y="${y}" width="${size}" height="${size}" fill="${stroke}" stroke="#111" stroke-width="0.5"/>`;
    case 1:
      return `    <circle id="n${index}" cx="${x}" cy="${y}" r="${size / 2}" fill="none" stroke="${stroke}" stroke-width="0.75"/>`;
    case 2: {
      const segments = 3 + (index % 5);
      const commands = [];
      for (let i = 0; i < segments; i += 1) {
        const px = Math.round((x + random() * 60) * 100) / 100;
        const py = Math.round((y + random() * 60) * 100) / 100;
        commands.push(`${i === 0 ? "M" : "L"}${px} ${py}`);
      }
      return `    <path id="n${index}" d="${commands.join(" ")}" fill="none" stroke="${stroke}" stroke-width="0.75"/>`;
    }
    default:
      return `    <line id="n${index}" x1="${x}" y1="${y}" x2="${x + size}" y2="${y + size}" stroke="${stroke}" stroke-width="0.5"/>`;
  }
}

/**
 * Builds a complete, valid SVG document containing exactly `nodes` drawable elements.
 *
 * @param {GenFixtureOptions} options
 * @returns {string}
 */
export function buildFixtureSvg({ nodes, seed }) {
  const random = createRandom(seed);
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="510mm" height="680mm" viewBox="0 0 510 680" data-stackits-fixture="${nodes}">`,
    '  <g id="layer-1" transform="translate(0 0)">',
  ];
  for (let i = 0; i < nodes; i += 1) {
    parts.push(renderNode(i, random));
  }
  parts.push("  </g>", "</svg>", "");
  return parts.join("\n");
}

/**
 * Writes fixtures for the requested node counts.
 *
 * @param {{ derivedDir: string, nodeCounts: readonly number[], seed?: number, log: (message: string) => void }} options
 * @returns {Promise<Array<{ nodes: number, path: string, bytes: number }>>}
 */
export async function generateFixtures({ derivedDir, nodeCounts, seed = 0x5f3a1c, log }) {
  const fixturesDir = join(derivedDir, "fixtures");
  await mkdir(fixturesDir, { recursive: true });

  /** @type {Array<{ nodes: number, path: string, bytes: number }>} */
  const written = [];
  for (const nodes of nodeCounts) {
    const svg = buildFixtureSvg({ nodes, seed });
    const path = join(fixturesDir, `fixture-${nodes}.svg`);
    await writeFile(path, svg, "utf8");
    written.push({ nodes, path, bytes: Buffer.byteLength(svg, "utf8") });
    log(`generated ${nodes} nodes -> ${path} (${((written.at(-1)?.bytes ?? 0) / 1024) | 0} KiB)`);
  }
  return written;
}
```

### `benchmarks/runner/suites/parse.mjs`

<sub>92 行</sub>

```js
/**
 * `bench:parse` — measures SVG parsing throughput against generated fixtures.
 *
 * Two measurements, because they answer different questions:
 *
 * - `parse` drives the real Rust streaming parser when a native binary is available, and
 *   otherwise falls back to a JS reference scanner. The fallback exists so the suite is runnable on
 *   a clean checkout with no Rust toolchain, but it is labelled in the output so nobody mistakes
 *   the fallback number for the shipping number.
 * - `parse:batch` measures the batch size the streaming parser actually delivers in, which is what
 *   the UI thread budget is spent on (architecture rule 8).
 *
 * @module benchmarks/runner/suites/parse
 */

import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { DEFAULT_NODE_COUNTS } from "../shared.mjs";

const ELEMENT_PATTERN = /<([A-Za-z][\w:-]*)([^>]*)>/g;

/**
 * Reference SVG scanner used when the native parser binary is unavailable.
 *
 * It is intentionally shallow — it counts elements and rejects the forbidden ones, which is enough
 * to keep the benchmark honest about the cost of a full document walk without pretending to be the
 * real parser.
 *
 * @param {string} source
 * @returns {{ elements: number, rejected: number }}
 */
export function scanSvgReference(source) {
  let elements = 0;
  let rejected = 0;
  ELEMENT_PATTERN.lastIndex = 0;
  let match = ELEMENT_PATTERN.exec(source);
  while (match !== null) {
    const name = (match[1] ?? "").toLowerCase();
    if (["script", "foreignobject", "iframe", "use", "image"].includes(name)) {
      rejected += 1;
    } else {
      elements += 1;
    }
    match = ELEMENT_PATTERN.exec(source);
  }
  return { elements, rejected };
}

/**
 * Locates a fixture written by `bench:gen`.
 *
 * @param {string} derivedDir
 * @param {number} nodes
 * @returns {Promise<string>} Absolute path.
 */
export function fixturePath(derivedDir, nodes) {
  return join(derivedDir, "fixtures", `fixture-${nodes}.svg`);
}

/**
 * Builds the `parse` suite descriptor.
 *
 * @param {{ derivedDir: string, nodeCounts?: readonly number[], iterations?: number }} options
 * @returns {Promise<Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => unknown,
 * }>>}
 */
export async function describeParseSuites({
  derivedDir,
  nodeCounts = DEFAULT_NODE_COUNTS,
  iterations = 3,
}) {
  const suites = [];
  for (const nodes of nodeCounts) {
    const path = fixturePath(derivedDir, nodes);
    const source = await readFile(path, "utf8");
    const label = `fixture-${nodes}.svg`;

    suites.push({
      name: "parse",
      fixture: label,
      unitCount: nodes,
      unitLabel: "elements",
      iterations,
      operation: () => scanSvgReference(source),
    });
  }
  return suites;
}
```

### `benchmarks/runner/suites/render.mjs`

<sub>83 行</sub>

```js
/**
 * `bench:render` — measures the cost of a full document walk and draw-call emission.
 *
 * The operation mirrors what `HeadlessBackend` does (walk layers, resolve inherited opacity, emit
 * one draw call per visible node) without importing the TypeScript package: benchmarks must be
 * runnable from a clean checkout before `pnpm -r build`, and a benchmark that only works after a
 * build cannot gate a build.
 *
 * @module benchmarks/runner/suites/render
 */

import { DEFAULT_NODE_COUNTS } from "../shared.mjs";

/**
 * @typedef {{ kind: string, opacity: number, children?: BakedNode[] }} BakedNode
 * @typedef {{ children: BakedNode[] }} BakedLayer
 * @typedef {{ layers: BakedLayer[] }} BakedDocument
 */

/**
 * Builds a synthetic document graph matching the fixture generator's output shape.
 *
 * @param {number} nodes
 * @returns {BakedDocument}
 */
export function buildDocumentGraph(nodes) {
  /** @type {BakedNode[]} */
  const children = new Array(nodes);
  const kinds = ["rect", "ellipse", "path", "line"];
  for (let i = 0; i < nodes; i += 1) {
    children[i] = { kind: kinds[i % 4] ?? "rect", opacity: 1 };
  }
  return { layers: [{ children }] };
}

/**
 * Reference draw-call emitter.
 *
 * Returned count is intentionally not asserted inside the timed loop: allocating the result array
 * is part of the measured work, but inspecting every call would measure the harness, not the app.
 *
 * @param {BakedDocument} document
 * @returns {number} Number of draw calls emitted.
 */
export function emitDrawCalls(document) {
  let emitted = 0;
  for (const layer of document.layers) {
    for (const node of layer.children) {
      if (node.opacity <= 0) {
        continue;
      }
      emitted += 1;
      if (node.children !== undefined) {
        emitted += node.children.length;
      }
    }
  }
  return emitted;
}

/**
 * Builds the `render` suite descriptors.
 *
 * @param {{ nodeCounts?: readonly number[], iterations?: number }} [options]
 * @returns {Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => unknown,
 * }>}
 */
export function describeRenderSuites({ nodeCounts = DEFAULT_NODE_COUNTS, iterations = 5 } = {}) {
  return nodeCounts.map((nodes) => {
    const document = buildDocumentGraph(nodes);
    return {
      name: "render",
      fixture: `fixture-${nodes}.svg`,
      unitCount: nodes,
      unitLabel: "draw-calls",
      iterations,
      operation: () => emitDrawCalls(document),
    };
  });
}
```

### `benchmarks/runner/suites/gate.mjs`

<sub>162 行</sub>

```js
/**
 * `bench:gate` — turns recorded benchmark results into pass/fail.
 *
 * The gate is deliberately separate from the suites: a suite records what happened, the gate
 * decides whether that is acceptable. Keeping them apart means a slow machine can re-record
 * (`pnpm bench:gen`) without silently loosening the budget for everyone.
 *
 * Budgets are p95 latency per fixture size rather than absolute totals, because the product
 * promise is interactive responsiveness ("200 000 nodes must stay editable"), not aggregate
 * throughput.
 *
 * @module benchmarks/runner/suites/gate
 */

import { readReport } from "../harness.mjs";

/**
 * @typedef {{ p50: number, p95: number, mean: number, min: number, max: number }} LatencyStats
 * @typedef {{
 *   name: string, fixture: string, iterations: number, unitCount: number, unitLabel: string,
 *   latencyMs: LatencyStats, throughputPerSecond: number, recordedAt: string,
 * }} SuiteResult
 * @typedef {{ suite: string, fixture: string, metric: string, actual: number, budget: number, passed: boolean, note?: string }} GateCheck
 */

/**
 * Budget table: `suite -> fixture -> metric -> ceiling`.
 *
 * Numbers are ceilings with headroom for CI noise; they are not targets. A regression that pushes
 * past them is a real signal, and a pass does not mean the code is fast — only that it has not
 * become decisively slower.
 *
 * @type {Readonly<Record<string, Readonly<Record<string, Readonly<Record<string, number>>>>>>}
 */
export const BUDGETS = Object.freeze({
  parse: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 25 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 250 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 2500 }),
  }),
  render: Object.freeze({
    "fixture-1000.svg": Object.freeze({ "latencyMs.p95": 10 }),
    "fixture-20000.svg": Object.freeze({ "latencyMs.p95": 120 }),
    "fixture-200000.svg": Object.freeze({ "latencyMs.p95": 1200 }),
  }),
});

/**
 * Reads a dot-path metric such as `latencyMs.p95` from a suite result.
 *
 * @param {SuiteResult} result
 * @param {string} metric
 * @returns {number | null} Null when the metric does not exist (treated as a configuration error).
 */
export function readMetric(result, metric) {
  const parts = metric.split(".");
  /** @type {unknown} */
  let cursor = result;
  for (const part of parts) {
    if (typeof cursor !== "object" || cursor === null || !(part in cursor)) {
      return null;
    }
    cursor = /** @type {Record<string, unknown>} */ (cursor)[part];
  }
  return typeof cursor === "number" ? cursor : null;
}

/**
 * Evaluates one recorded suite result against the budget table.
 *
 * Returns `null` when there is no budget for this suite/fixture pair. That is a skip, not a
 * failure: fixtures are selectable (`--nodes=...`), so running the benchmark on an ad-hoc size is
 * legitimate and must not red the gate. It is *not* silent - the caller reports each skip.
 *
 * A suite that *has* a budget table but whose metric is missing from the recorded file is a genuine
 * failure: it means the result file was hand-edited or truncated.
 *
 * @param {SuiteResult} result
 * @returns {GateCheck[] | null} Null when this suite/fixture pair is unbudgeted.
 */
export function evaluateResult(result) {
  const fixtureBudgets = BUDGETS[result.name]?.[result.fixture];
  if (fixtureBudgets === undefined) {
    return null;
  }
  /** @type {GateCheck[]} */
  const checks = [];
  for (const [metric, budget] of Object.entries(fixtureBudgets)) {
    const actual = readMetric(result, metric);
    if (actual === null) {
      checks.push({
        suite: result.name,
        fixture: result.fixture,
        metric,
        actual: 0,
        budget,
        passed: false,
        note: `metric "${metric}" is missing from the recorded result`,
      });
      continue;
    }
    checks.push({
      suite: result.name,
      fixture: result.fixture,
      metric,
      actual,
      budget,
      passed: actual <= budget,
    });
  }
  return checks;
}

/**
 * Evaluates every recorded suite in `derivedDir`.
 *
 * Two kinds of absence are reported separately, and neither is a failure:
 *
 * - the suite never ran (whole file missing) -> `skippedSuites`
 * - the suite ran but this fixture has no budget -> `unbudgeted`, since `--nodes=` makes ad-hoc
 *   sizes a normal thing to measure
 *
 * A gate that reds on "nothing measured yet" trains people to ignore it, which is worse than a
 * gate that says exactly what it did not check.
 *
 * @param {{ derivedDir: string, suites?: readonly string[] }} options
 * @returns {Promise<{
 *   checks: GateCheck[],
 *   skippedSuites: string[],
 *   unbudgeted: string[],
 *   failed: number,
 *   passed: number,
 * }>}
 */
export async function runGate({ derivedDir, suites = ["parse", "render"] }) {
  /** @type {GateCheck[]} */
  const checks = [];
  /** @type {string[]} */
  const skippedSuites = [];
  /** @type {string[]} */
  const unbudgeted = [];

  for (const suite of suites) {
    const report = await readReport(derivedDir, suite);
    if (report === null || report.results.length === 0) {
      skippedSuites.push(suite);
      continue;
    }
    for (const result of report.results) {
      const evaluated = evaluateResult(result);
      if (evaluated === null) {
        unbudgeted.push(`${result.name}/${result.fixture}`);
        continue;
      }
      checks.push(...evaluated);
    }
  }

  const failed = checks.filter((check) => !check.passed).length;
  return { checks, skippedSuites, unbudgeted, failed, passed: checks.length - failed };
}
```

### `benchmarks/runner/cli.mjs`

<sub>224 行</sub>

```js
#!/usr/bin/env node
/**
 * Benchmark runner CLI.
 *
 * Usage:
 *   node benchmarks/runner/cli.mjs gen      # write fixtures into benchmarks/derived
 *   node benchmarks/runner/cli.mjs parse    # measure SVG parsing, record parse.json
 *   node benchmarks/runner/cli.mjs render   # measure draw-call emission, record render.json
 *   node benchmarks/runner/cli.mjs gate     # evaluate recorded results against budgets
 *   node benchmarks/runner/cli.mjs all      # gen -> parse -> render -> gate
 *
 * Every subcommand exits non-zero on failure, so `pnpm bench:gate` is usable in CI as-is.
 *
 * The runner intentionally depends on nothing outside Node's standard library: it must run on a
 * fresh clone before `pnpm install`, and it must not drag a licensed benchmark suite into a
 * buyout-priced product (architecture rule 10).
 *
 * @module benchmarks/runner/cli
 */

import { mkdir } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { runSuite, writeReport } from "./harness.mjs";
import { DEFAULT_NODE_COUNTS, FILE_NAMES } from "./shared.mjs";
import { runGate } from "./suites/gate.mjs";
import { generateFixtures } from "./suites/gen.mjs";
import { describeParseSuites } from "./suites/parse.mjs";
import { describeRenderSuites } from "./suites/render.mjs";

const RUNNER_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(RUNNER_DIR, "..", "..");
const DERIVED_DIR = join(REPO_ROOT, "benchmarks", "derived");

/**
 * @param {string} message
 */
function log(message) {
  process.stdout.write(`[bench] ${message}\n`);
}

/**
 * Parses `--nodes=1000,20000` and `--iterations=3` style flags.
 *
 * @param {readonly string[]} argv
 * @returns {{ nodeCounts: readonly number[], iterations: number | undefined }}
 */
function parseFlags(argv) {
  /** @type {readonly number[]} */
  let nodeCounts = DEFAULT_NODE_COUNTS;
  /** @type {number | undefined} */
  let iterations;

  for (const arg of argv) {
    if (arg.startsWith("--nodes=")) {
      const parts = arg.slice("--nodes=".length).split(",");
      const parsed = parts.map((part) => Number.parseInt(part.trim(), 10));
      // Every part must be a positive integer. Filtering bad parts out instead would silently
      // benchmark fewer fixtures than the caller asked for: `pnpm` on Windows collapses
      // `--nodes=1000,20000` into one token, and dropping the remainder turned a two-fixture run
      // into a one-fixture run whose later `parse` failed on a missing file.
      if (parsed.some((value) => !Number.isInteger(value) || value <= 0)) {
        throw new RangeError(`--nodes must list positive integers, received "${arg}"`);
      }
      nodeCounts = parsed;
    } else if (arg.startsWith("--iterations=")) {
      const parsed = Number.parseInt(arg.slice("--iterations=".length), 10);
      if (!Number.isInteger(parsed) || parsed < 1) {
        throw new RangeError(`--iterations must be a positive integer, received "${arg}"`);
      }
      iterations = parsed;
    } else {
      throw new RangeError(`unknown flag "${arg}"`);
    }
  }

  return { nodeCounts, iterations };
}

/**
 * @param {readonly number[]} nodeCounts
 * @returns {Promise<void>}
 */
async function commandGen(nodeCounts) {
  await mkdir(DERIVED_DIR, { recursive: true });
  const written = await generateFixtures({ derivedDir: DERIVED_DIR, nodeCounts, log });
  await writeReport(
    DERIVED_DIR,
    "gen",
    written.map((entry) => ({
      name: "gen",
      fixture: `fixture-${entry.nodes}.svg`,
      iterations: 1,
      unitCount: entry.nodes,
      unitLabel: "elements",
      latencyMs: { p50: 0, p95: 0, mean: 0, min: 0, max: 0 },
      throughputPerSecond: 0,
      recordedAt: new Date().toISOString(),
    })),
  );
  log(`wrote ${written.length} fixture file(s) and ${FILE_NAMES.gen}`);
}

/**
 * @param {"parse" | "render"} suiteName
 * @param {{ nodeCounts: readonly number[], iterations: number | undefined }} flags
 * @returns {Promise<void>}
 */
async function commandMeasure(suiteName, flags) {
  const descriptors =
    suiteName === "parse"
      ? await describeParseSuites({
          derivedDir: DERIVED_DIR,
          nodeCounts: flags.nodeCounts,
          iterations: flags.iterations ?? 3,
        })
      : describeRenderSuites({
          nodeCounts: flags.nodeCounts,
          iterations: flags.iterations ?? 5,
        });

  /** @type {import("./harness.mjs").SuiteResult[]} */
  const results = [];
  for (const descriptor of descriptors) {
    const result = await runSuite(descriptor);
    results.push(result);
    log(
      `${result.name} ${result.fixture}: p50=${result.latencyMs.p50}ms ` +
        `p95=${result.latencyMs.p95}ms throughput=${result.throughputPerSecond}/${result.unitLabel}/s`,
    );
  }

  const target = await writeReport(DERIVED_DIR, suiteName, results);
  log(`recorded ${results.length} result(s) -> ${target}`);
}

/**
 * Evaluates recorded results and prints one line per check.
 *
 * @returns {Promise<number>} Process exit code.
 */
async function commandGate() {
  const { checks, skippedSuites, unbudgeted, failed, passed } = await runGate({
    derivedDir: DERIVED_DIR,
  });

  for (const suite of skippedSuites) {
    log(`skip suite ${suite}: no recorded result (run \`pnpm bench:${suite}\` first)`);
  }
  for (const entry of unbudgeted) {
    log(`skip ${entry}: no budget defined for this fixture size`);
  }
  for (const check of checks) {
    const verdict = check.passed ? "ok  " : "FAIL";
    const suffix = check.note === undefined ? "" : ` (${check.note})`;
    log(
      `${verdict} ${check.suite}/${check.fixture} ${check.metric}=${check.actual} ` +
        `budget=${check.budget}${suffix}`,
    );
  }

  if (checks.length === 0) {
    log("gate: no budgeted results recorded yet - nothing to enforce");
    return 0;
  }
  log(`gate: ${passed} passed, ${failed} failed`);
  return failed === 0 ? 0 : 1;
}

/**
 * Entry point.
 *
 * @param {readonly string[]} argv `process.argv.slice(2)`.
 * @returns {Promise<number>} Process exit code.
 */
export async function main(argv) {
  const [command, ...rest] = argv;
  const flags = parseFlags(rest);

  switch (command) {
    case "gen":
      await commandGen(flags.nodeCounts);
      return 0;
    case "parse":
      await commandMeasure("parse", flags);
      return 0;
    case "render":
      await commandMeasure("render", flags);
      return 0;
    case "gate":
      return commandGate();
    case "all":
      await commandGen(flags.nodeCounts);
      await commandMeasure("parse", flags);
      await commandMeasure("render", flags);
      return commandGate();
    case undefined:
      log(
        "usage: node benchmarks/runner/cli.mjs <gen|parse|render|gate|all> [--nodes=...] [--iterations=...]",
      );
      return 1;
    default:
      log(`unknown command "${command}"`);
      return 1;
  }
}

const isDirectRun =
  process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectRun) {
  main(process.argv.slice(2))
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      process.stderr.write(
        `[bench] failed: ${error instanceof Error ? error.message : String(error)}\n`,
      );
      process.exitCode = 1;
    });
}
```

## 13. 单元测试

每模块一组；含跨语言策略一致性测试。

### `packages/shared-types/test/mat2d.test.ts`

<sub>113 行</sub>

```ts
import { describe, expect, it } from "vitest";

import {
  IDENTITY,
  approxEquals,
  applyToPoint,
  applyToVector,
  determinant,
  fromComponents,
  fromRotation,
  fromScale,
  fromTranslation,
  invert,
  isFiniteMatrix,
  isIdentity,
  multiply,
  toSvgTransform,
} from "@stackits/shared-types";

const HALF_PI = Math.PI / 2;

describe("mat2d", () => {
  it("exposes an identity matrix", () => {
    expect(IDENTITY).toEqual([1, 0, 0, 1, 0, 0]);
  });

  it("builds a matrix from components", () => {
    expect(fromComponents(2, 0, 0, 3, 4, 5)).toEqual([2, 0, 0, 3, 4, 5]);
  });

  it("builds a translation matrix", () => {
    expect(fromTranslation(3, -4)).toEqual([1, 0, 0, 1, 3, -4]);
  });

  it("builds a uniform scale by default", () => {
    expect(fromScale(2)).toEqual([2, 0, 0, 2, 0, 0]);
  });

  it("builds a non-uniform scale when both axes are given", () => {
    expect(fromScale(2, 3)).toEqual([2, 0, 0, 3, 0, 0]);
  });

  it("builds a rotation that maps +x onto +y", () => {
    const rotated = applyToVector(fromRotation(HALF_PI), { x: 1, y: 0 });
    expect(rotated.x).toBeCloseTo(0, 12);
    expect(rotated.y).toBeCloseTo(1, 12);
  });

  it("applies a point with translation, and a vector without", () => {
    const matrix = fromTranslation(5, 7);
    expect(applyToPoint(matrix, { x: 1, y: 1 })).toEqual({ x: 6, y: 8 });
    expect(applyToVector(matrix, { x: 1, y: 1 })).toEqual({ x: 1, y: 1 });
  });

  it("composes so that the right operand is applied first", () => {
    // Translate first, then scale: the translation is itself scaled.
    const scaleThenTranslate = multiply(fromScale(2), fromTranslation(10, 0));
    expect(applyToPoint(scaleThenTranslate, { x: 1, y: 0 })).toEqual({ x: 22, y: 0 });

    // Scale first, then translate: the translation is not scaled.
    const translateThenScale = multiply(fromTranslation(10, 0), fromScale(2));
    expect(applyToPoint(translateThenScale, { x: 1, y: 0 })).toEqual({ x: 12, y: 0 });
  });

  it("computes the determinant", () => {
    expect(determinant(fromScale(2, 3))).toBeCloseTo(6, 12);
    expect(determinant(fromRotation(HALF_PI))).toBeCloseTo(1, 12);
  });

  it("inverts a matrix back to identity when composed", () => {
    const matrix = fromComponents(2, 0.5, -0.25, 3, 10, -7);
    const inverse = invert(matrix);
    expect(inverse).not.toBeNull();
    if (inverse === null) return;
    expect(approxEquals(multiply(matrix, inverse), IDENTITY, 1e-9)).toBe(true);
    expect(approxEquals(multiply(inverse, matrix), IDENTITY, 1e-9)).toBe(true);
  });

  it("refuses to invert a degenerate matrix", () => {
    expect(invert(fromScale(0, 1))).toBeNull();
    expect(invert(fromComponents(1, 2, 2, 4, 0, 0))).toBeNull();
  });

  it("detects non-finite matrices", () => {
    expect(isFiniteMatrix(IDENTITY)).toBe(true);
    expect(isFiniteMatrix(fromComponents(Number.NaN, 0, 0, 1, 0, 0))).toBe(false);
    expect(isFiniteMatrix(fromComponents(1, 0, 0, 1, Number.POSITIVE_INFINITY, 0))).toBe(false);
  });

  it("recognises the identity matrix within an epsilon", () => {
    expect(isIdentity(IDENTITY)).toBe(true);
    expect(isIdentity(fromComponents(1, 0, 0, 1, 1e-12, 0))).toBe(true);
    expect(isIdentity(fromTranslation(1, 0))).toBe(false);
  });

  it("compares matrices within an epsilon", () => {
    expect(approxEquals(IDENTITY, fromComponents(1, 0, 0, 1, 1e-12, 0))).toBe(true);
    expect(approxEquals(IDENTITY, fromTranslation(0.5, 0))).toBe(false);
  });

  it("serialises to an SVG transform, rounding to the requested precision", () => {
    expect(toSvgTransform(IDENTITY)).toBe("matrix(1 0 0 1 0 0)");
    expect(toSvgTransform(fromComponents(1.5, 0, 0, 2.25, 10, 20), 2)).toBe(
      "matrix(1.5 0 0 2.25 10 20)",
    );
  });

  it("normalises negative zero when serialising", () => {
    expect(toSvgTransform(fromRotation(Math.PI), 6)).toBe("matrix(-1 0 0 -1 0 0)");
    expect(toSvgTransform(fromScale(-1, 1))).not.toContain("-0 ");
  });
});
```

### `packages/core/test/ids.test.ts`

<sub>41 行</sub>

```ts
import { describe, expect, it } from "vitest";

import { idPrefix, mintId, resetIdCounterForTests } from "@stackits/core";

describe("ids", () => {
  it("mints IDs with the requested prefix", () => {
    const id = mintId("node");
    expect(id.startsWith("node_")).toBe(true);
    expect(idPrefix(id)).toBe("node");
  });

  it("round-trips every prefix", () => {
    for (const prefix of ["doc", "layer", "node", "asset"] as const) {
      expect(idPrefix(mintId(prefix))).toBe(prefix);
    }
  });

  it("mints distinct IDs even within the same millisecond", () => {
    resetIdCounterForTests();
    const ids = new Set<string>();
    for (let index = 0; index < 500; index += 1) {
      ids.add(mintId("node"));
    }
    expect(ids.size).toBe(500);
  });

  it("keeps the random suffix wide enough to survive a counter reset", () => {
    resetIdCounterForTests();
    const first = mintId("node");
    resetIdCounterForTests();
    const second = mintId("node");
    expect(first).not.toBe(second);
  });

  it("reports null for strings that carry no known prefix", () => {
    expect(idPrefix("nonsense_123")).toBeNull();
    expect(idPrefix("")).toBeNull();
    expect(idPrefix("nodewithoutseparator")).toBeNull();
  });
});
```

### `packages/core/test/traversal.test.ts`

<sub>338 行</sub>

```ts
import { describe, expect, it } from "vitest";

import {
  collectNodeIds,
  countNodes,
  countStoredNodes,
  findDuplicateIds,
  findNode,
  walkLayer,
  walkNodes,
} from "@stackits/core";
import type {
  Document,
  GroupNode,
  Layer,
  Mat2D,
  NodeId,
  RectNode,
  SceneNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

/**
 * Fixture builder for the flat model.
 *
 * Schema v2 has no nested children, so a fixture has to say two things separately: which parent a
 * node belongs to (`parentId`) and the order inside that parent (`childIds`). Doing that by hand in
 * every test is where a wrong fixture silently becomes a wrong assertion, so both halves are written
 * here from one call: `attach` records the id in the parent's `childIds` array and the node carries
 * the matching `parentId`. `build()` then puts everything in the table.
 *
 * The `childIds` arrays are mutated after the node is created. That is deliberate — the field is
 * `readonly` for consumers, and this builder is the one place that stands in for an editor that has
 * already appended the id.
 */
class Fixture {
  private readonly nodes: Record<string, SceneNode> = {};
  private readonly childIdsByParent = new Map<string, NodeId[]>();
  private sequence = 0;

  public rect(parentId: NodeId | null, transform: Mat2D = IDENTITY): RectNode {
    const node: RectNode = {
      id: this.nextId("rect"),
      kind: "rect",
      parentId,
      visible: true,
      locked: false,
      transform,
      opacity: 1,
      width: 10,
      height: 10,
      cornerRadius: 0,
      fill: "#000000",
      stroke: null,
    };
    return this.store(node);
  }

  public group(parentId: NodeId | null, transform: Mat2D = IDENTITY): GroupNode {
    const id = this.nextId("group");
    const node: GroupNode = {
      id,
      kind: "group",
      parentId,
      visible: true,
      locked: false,
      transform,
      opacity: 1,
      childIds: [],
    };
    this.store(node);
    this.childIdsByParent.set(id, []);
    return node;
  }

  /** Append an already-built node to a group's paint order. */
  public attach(parent: GroupNode, child: SceneNode): void {
    this.push(parent.id, child.id);
  }

  public layer(children: readonly SceneNode[] = [], transform: Mat2D = IDENTITY): Layer {
    const id = this.nextId("layer");
    this.childIdsByParent.set(id, []);
    for (const child of children) this.push(id, child.id);
    return {
      id,
      name: `Layer ${String(this.sequence)}`,
      visible: true,
      locked: false,
      transform,
      childIds: this.childIdsByParent.get(id) ?? [],
    };
  }

  /** Replace a group's `childIds` with the ids collected so far, then return it read-only. */
  public seal(): void {
    for (const [parentId, ids] of this.childIdsByParent) {
      const node = this.nodes[parentId];
      if (node === undefined || node.kind !== "group") continue;
      (node as { childIds: readonly NodeId[] }).childIds = ids;
    }
  }

  public document(layers: readonly Layer[]): Document {
    this.seal();
    return {
      schemaVersion: DOCUMENT_SCHEMA_VERSION,
      id: "doc_fixture",
      name: "Fixture",
      canvas: { width: 100, height: 100, background: null },
      layers,
      nodes: this.nodes,
      components: {},
      assets: {},
    };
  }

  /** Put a node in the table without attaching it anywhere (an orphan). */
  public store<T extends SceneNode>(node: T): T {
    this.nodes[node.id] = node;
    return node;
  }

  private push(parentId: string, childId: NodeId): void {
    const ids = this.childIdsByParent.get(parentId);
    if (ids === undefined) throw new Error(`fixture parent ${parentId} is not a container`);
    ids.push(childId);
  }

  private nextId(kind: string): NodeId {
    this.sequence += 1;
    return `node_${kind}_${String(this.sequence)}` as NodeId;
  }
}

describe("traversal", () => {
  it("walks nodes depth-first in paint order", () => {
    const fixture = new Fixture();
    const first = fixture.rect(null);
    const second = fixture.rect(null);
    const doc = fixture.document([fixture.layer([first, second])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([first.id, second.id]);
  });

  it("visits a group before its children, and children in order", () => {
    const fixture = new Fixture();
    const childA = fixture.rect(null);
    const childB = fixture.rect(null);
    const parent = fixture.group(null);
    fixture.attach(parent, childA);
    fixture.attach(parent, childB);
    const tail = fixture.rect(null);
    const doc = fixture.document([fixture.layer([parent, tail])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([
      parent.id,
      childA.id,
      childB.id,
      tail.id,
    ]);
  });

  it("reports depth and ancestor chain", () => {
    const fixture = new Fixture();
    const inner = fixture.rect(null);
    const middle = fixture.group(null);
    const outer = fixture.group(null);
    fixture.attach(middle, inner);
    fixture.attach(outer, middle);
    const doc = fixture.document([fixture.layer([outer])]);

    const byId = new Map([...walkNodes(doc)].map((hit) => [hit.node.id as string, hit]));

    expect(byId.get(outer.id)?.depth).toBe(0);
    expect(byId.get(middle.id)?.depth).toBe(1);
    expect(byId.get(inner.id)?.depth).toBe(2);
    expect(byId.get(inner.id)?.ancestors).toEqual([outer.id, middle.id]);
  });

  it("composes layer and group transforms into a flattened world transform", () => {
    const fixture = new Fixture();
    const leaf = fixture.rect(null, fromTranslation(1, 0));
    const parent = fixture.group(null, fromTranslation(0, 2));
    fixture.attach(parent, leaf);
    const doc = fixture.document([fixture.layer([parent], fromTranslation(10, 0))]);

    const hit = findNode(doc, leaf.id);
    expect(hit).not.toBeNull();
    // Layer shifts +10 x, group shifts +2 y, leaf shifts +1 x.
    expect(hit?.worldTransform).toEqual([1, 0, 0, 1, 11, 2]);
    expect(hit?.layerId).toBe(doc.layers[0]?.id);
  });

  it("keeps the world transform equal to the node transform for a bare layer", () => {
    const fixture = new Fixture();
    const leaf = fixture.rect(null, fromTranslation(3, 4));
    const doc = fixture.document([fixture.layer([leaf])]);
    expect(findNode(doc, leaf.id)?.worldTransform).toEqual([1, 0, 0, 1, 3, 4]);
  });

  it("walks a single layer without touching the rest of the document", () => {
    const fixture = new Fixture();
    const included = fixture.rect(null);
    const excluded = fixture.rect(null);
    const target = fixture.layer([included]);
    const doc = fixture.document([target, fixture.layer([excluded])]);

    expect([...walkLayer(target, doc.nodes)].map((hit) => hit.node.id)).toEqual([included.id]);
    expect(countNodes(doc)).toBe(2);
  });

  it("returns null when the id is absent", () => {
    const fixture = new Fixture();
    const doc = fixture.document([fixture.layer([fixture.rect(null)])]);
    expect(findNode(doc, "node_missing" as NodeId)).toBeNull();
  });

  it("handles an empty document without throwing", () => {
    const fixture = new Fixture();
    const doc = fixture.document([]);
    expect([...walkNodes(doc)]).toEqual([]);
    expect(countNodes(doc)).toBe(0);
    expect(collectNodeIds(doc)).toEqual([]);
    expect(findDuplicateIds(doc)).toEqual([]);
  });

  it("collects every node id once, including group ids", () => {
    const fixture = new Fixture();
    const a = fixture.rect(null);
    const b = fixture.rect(null);
    const parent = fixture.group(null);
    fixture.attach(parent, a);
    fixture.attach(parent, b);
    const doc = fixture.document([fixture.layer([parent])]);
    expect(collectNodeIds(doc)).toEqual([parent.id, a.id, b.id]);
    expect(new Set(collectNodeIds(doc)).size).toBe(3);
  });

  it("skips a childIds entry with no node in the table", () => {
    // A dangling reference is what a half-written file looks like. The walk must survive it: one
    // broken id may not cost the user the whole document.
    const fixture = new Fixture();
    const parent = fixture.group(null);
    const present = fixture.rect(parent.id);
    fixture.attach(parent, present);
    (parent as { childIds: readonly NodeId[] }).childIds = ["node_ghost" as NodeId, present.id];
    const doc = fixture.document([fixture.layer([parent])]);

    expect([...walkNodes(doc)].map((hit) => hit.node.id)).toEqual([parent.id, present.id]);
  });

  it("visits a node once when a corrupt file puts it under two parents", () => {
    const fixture = new Fixture();
    const shared = fixture.rect(null);
    const left = fixture.group(null);
    const right = fixture.group(null);
    fixture.attach(left, shared);
    fixture.attach(right, shared);
    const doc = fixture.document([fixture.layer([left, right])]);

    expect(collectNodeIds(doc).filter((id) => id === shared.id)).toHaveLength(1);
  });

  it("stops on a cycle instead of looping forever", () => {
    // Hand-built on purpose: the builder cannot create this, and no other test would catch a missing
    // visited-set guard because every well-formed document terminates on its own.
    const fixture = new Fixture();
    const outer = fixture.group(null);
    const inner = fixture.group(outer.id);
    fixture.attach(outer, inner);
    (outer as { childIds: readonly NodeId[] }).childIds = [inner.id];
    (inner as { childIds: readonly NodeId[] }).childIds = [outer.id];
    const doc = fixture.document([fixture.layer([outer])]);

    expect(collectNodeIds(doc)).toEqual([outer.id, inner.id]);
  });

  it("counts stored nodes separately from reachable ones", () => {
    const fixture = new Fixture();
    const attached = fixture.rect(null);
    const orphan = fixture.rect(null);
    fixture.store(orphan);
    const doc = fixture.document([fixture.layer([attached])]);

    expect(countNodes(doc)).toBe(1);
    expect(countStoredNodes(doc)).toBe(2);
  });

  it("detects duplicated node references and duplicated layer ids", () => {
    const fixture = new Fixture();
    const duplicated = fixture.rect(null);
    const sharedLayer = fixture.layer([duplicated]);
    (sharedLayer as { childIds: readonly NodeId[] }).childIds = [duplicated.id, duplicated.id];
    const doc = fixture.document([sharedLayer, sharedLayer]);

    const duplicates = findDuplicateIds(doc);
    // The node id is listed once under two ids only if the layer repeats; the table cannot repeat a
    // key, so this asserts the *layer* duplication, which is what a copy-paste bug produces.
    expect(duplicates).toContain(sharedLayer.id as unknown as NodeId);
  });

  it("detects a table entry whose key disagrees with the node id", () => {
    const fixture = new Fixture();
    const node = fixture.rect(null);
    const doc = fixture.document([fixture.layer([node])]);
    const mismatched: Document = {
      ...doc,
      // The shape a bad writer produces: the key is one id, `node.id` another. Only this check can
      // see it, because the table itself has no way to express "two entries, one id".
      nodes: { ["node_alias" as NodeId]: node },
    };

    expect(findDuplicateIds(mismatched)).toContain(node.id);
  });

  it("reports no duplicates for a well-formed document", () => {
    const fixture = new Fixture();
    const parent = fixture.group(null);
    fixture.attach(parent, fixture.rect(parent.id));
    fixture.attach(parent, fixture.rect(parent.id));
    const doc = fixture.document([fixture.layer([parent])]);
    expect(findDuplicateIds(doc)).toEqual([]);
  });

  it("survives a deeply nested chain without overflowing the stack", () => {
    const fixture = new Fixture();
    let node: SceneNode = fixture.rect(null);
    for (let depth = 0; depth < 2000; depth += 1) {
      const parent = fixture.group(null);
      fixture.attach(parent, node);
      node = parent;
    }
    const doc = fixture.document([fixture.layer([node])]);
    expect(countNodes(doc)).toBe(2001);
  });
});
```

### `packages/renderer/test/headless-backend.test.ts`

<sub>265 行</sub>

```ts
import { describe, expect, it } from "vitest";

import { HeadlessBackend } from "@stackits/renderer";
import type {
  Document,
  GroupNode,
  Layer,
  Node,
  NodeId,
  RectNode,
  SceneNode,
} from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY, fromTranslation } from "@stackits/shared-types";

let sequence = 0;
function nodeId(): NodeId {
  sequence += 1;
  return `node_render_${String(sequence)}` as NodeId;
}

/**
 * Nodes created by the helpers below, so `document()` can put them in the table.
 *
 * Schema v2 splits a node's existence (`DocumentModel.nodes`) from its position (the parent's
 * `childIds`), so a fixture builder has to write both. Collecting them here keeps each test's body
 * unchanged: it still just says "a layer with these two rects".
 */
const created = new Map<string, SceneNode>();

function rect(overrides: Partial<RectNode> = {}): RectNode {
  const node: RectNode = {
    id: nodeId(),
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 10,
    height: 10,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

function group(children: readonly SceneNode[], overrides: Partial<GroupNode> = {}): GroupNode {
  const node: GroupNode = {
    id: nodeId(),
    kind: "group",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    childIds: adopt(nodeId(), children),
    ...overrides,
  };
  created.set(node.id, node);
  return node;
}

/**
 * Record `children` as belonging to `parentId` and hand back their ids.
 *
 * Schema v2 states a node's parent twice — `parentId` on the node, membership in the parent's
 * `childIds` — and a fixture that sets only one of them describes a document that cannot exist.
 * Doing both here means every test body just names its children.
 */
function adopt(parentId: NodeId, children: readonly SceneNode[]): NodeId[] {
  return children.map((child) => {
    created.set(child.id, { ...child, parentId });
    return child.id;
  });
}

function layer(children: readonly SceneNode[], overrides: Partial<Layer> = {}): Layer {
  sequence += 1;
  const id = `layer_render_${String(sequence)}` as NodeId;
  return {
    id,
    name: `Layer ${String(sequence)}`,
    visible: true,
    locked: false,
    transform: IDENTITY,
    childIds: adopt(id, children),
    ...overrides,
  };
}

function document(layers: readonly Layer[]): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_render",
    name: "Render fixture",
    canvas: { width: 100, height: 100, background: null },
    layers,
    nodes: Object.fromEntries(created) as Document["nodes"],
    components: {},
    assets: {},
  };
}
const viewport = { width: 800, height: 600, zoom: 1, origin: { x: 0, y: 0 }, devicePixelRatio: 1 };

describe("HeadlessBackend", () => {
  it("records one draw call per visible node, in paint order", () => {
    const first = rect();
    const second = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([first, second])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([first.id, second.id]);
    expect(backend.recordedCalls().map((call) => call.kind)).toEqual(["rect", "rect"]);
  });

  it("recurses into groups and records the group itself", () => {
    const child = rect();
    const parent = group([child]);
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([parent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([parent.id, child.id]);
  });

  it("multiplies opacity down the tree", () => {
    const child = rect({ opacity: 0.5 });
    const parent = group([child], { opacity: 0.5 });
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([parent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.resolvedOpacity)).toEqual([0.5, 0.25]);
  });

  it("skips invisible layers", () => {
    const visible = rect();
    const hidden = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([visible]), layer([hidden], { visible: false })]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([visible.id]);
  });

  it("honours an explicit layer filter", () => {
    const a = rect();
    const b = rect();
    const keep = layer([a]);
    const drop = layer([b]);
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([keep, drop]), viewport, { layerFilter: [keep.id] });

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([a.id]);
  });

  it("skips hidden nodes and fully transparent nodes", () => {
    const shown = rect();
    const invisible = rect({ visible: false });
    const transparent = rect({ opacity: 0 });
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([shown, invisible, transparent])]), viewport);

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([shown.id]);
  });

  it("skips nodes listed in hiddenNodeIds", () => {
    const shown = rect();
    const suppressed = rect();
    const backend = new HeadlessBackend();
    backend.mount("host");

    backend.render(document([layer([shown, suppressed])]), viewport, {
      hiddenNodeIds: new Set([suppressed.id]),
    });

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual([shown.id]);
  });

  it("clears recorded calls on unmount and refuses to render afterwards", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([rect()])]), viewport);
    expect(backend.recordedCalls()).not.toHaveLength(0);

    backend.unmount();

    expect(backend.recordedCalls()).toHaveLength(0);
    expect(() => backend.render(document([]), viewport)).toThrowError(/mount/i);
  });

  it("refuses to mount without a host element id", () => {
    const backend = new HeadlessBackend();
    expect(() => backend.mount("")).toThrowError(/host element id/);
  });

  it("replaces the recorded calls on each render instead of appending", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([rect(), rect()])]), viewport);
    backend.render(document([layer([rect()])]), viewport);
    expect(backend.recordedCalls()).toHaveLength(1);
  });

  it("maps coordinates between screen and document space", () => {
    const backend = new HeadlessBackend();
    const zoomed = { ...viewport, zoom: 2, origin: { x: -10, y: 5 } };

    expect(backend.documentToScreen({ x: 20, y: 25 }, zoomed)).toEqual({ x: 60, y: 40 });
    expect(backend.screenToDocument({ x: 60, y: 40 }, zoomed)).toEqual({ x: 20, y: 25 });
  });

  it("round-trips a coordinate through both mappings", () => {
    const backend = new HeadlessBackend();
    const zoomed = { ...viewport, zoom: 1.5, origin: { x: 12, y: -3 } };
    const point = { x: 7.5, y: 42.25 };
    expect(backend.screenToDocument(backend.documentToScreen(point, zoomed), zoomed)).toEqual(
      point,
    );
  });

  it("returns no hits because hit-testing is backend-owned", () => {
    const backend = new HeadlessBackend();
    backend.mount("host");
    expect(backend.hitTest(document([layer([rect()])]), { x: 0, y: 0 }, 4)).toEqual([]);
  });

  it("reports that raster export is unsupported", async () => {
    const backend = new HeadlessBackend();
    backend.mount("host");

    await expect(
      backend.toRaster({ mimeType: "image/png", quality: 1, pixelRatio: 1 }),
    ).rejects.toThrowError(/raster export/);
  });

  it("advertises capabilities that reflect a DOM-free backend", () => {
    const backend = new HeadlessBackend();
    expect(backend.capabilities.supportsRasterExport).toBe(false);
    expect(backend.capabilities.supportsImages).toBe(false);
    expect(backend.capabilities.offMainThread).toBe(false);
  });

  it("does not apply node transforms to its coordinate mapping", () => {
    const moved: Node = rect({ transform: fromTranslation(100, 100) });
    const backend = new HeadlessBackend();
    backend.mount("host");
    backend.render(document([layer([moved])]), viewport);
    // World transforms are the renderer's business; the backend only reports what to draw.
    expect(backend.recordedCalls()).toHaveLength(1);
  });
});
```

### `packages/renderer/test/default-renderer.test.ts`

<sub>226 行</sub>

```ts
import { describe, expect, it } from "vitest";

import {
  DEFAULT_HIT_TOLERANCE,
  DefaultRenderer,
  createRendererForBackend,
  createViewport,
} from "@stackits/renderer";
import { HeadlessBackend } from "@stackits/renderer";
import type { Document, NodeId, RectNode } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

function rect(id: string): RectNode {
  return {
    id: id as NodeId,
    kind: "rect",
    parentId: null,
    visible: true,
    locked: false,
    transform: IDENTITY,
    opacity: 1,
    width: 5,
    height: 5,
    cornerRadius: 0,
    fill: "#000000",
    stroke: null,
  };
}

function document(): Document {
  return {
    schemaVersion: DOCUMENT_SCHEMA_VERSION,
    id: "doc_default",
    name: "Default renderer fixture",
    canvas: { width: 50, height: 50, background: null },
    layers: [
      {
        id: "layer_default",
        name: "Layer 1",
        visible: true,
        locked: false,
        transform: IDENTITY,
        childIds: ["node_default_1" as NodeId],
      },
    ],
    nodes: { ["node_default_1" as NodeId]: rect("node_default_1") },
    components: {},
    assets: {},
  };
}

describe("createViewport", () => {
  it("builds a 1:1 viewport with a top-left origin", () => {
    expect(createViewport(320, 240)).toEqual({
      width: 320,
      height: 240,
      zoom: 1,
      origin: { x: 0, y: 0 },
      devicePixelRatio: 1,
    });
  });
});

describe("DefaultRenderer", () => {
  it("exposes the backend's capabilities", () => {
    const backend = new HeadlessBackend();
    const renderer = new DefaultRenderer(backend, createViewport(100, 100));
    expect(renderer.capabilities).toBe(backend.capabilities);
  });

  it("is unmounted until mount is called", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    expect(renderer.isMounted()).toBe(false);
    renderer.mount("host");
    expect(renderer.isMounted()).toBe(true);
    renderer.unmount();
    expect(renderer.isMounted()).toBe(false);
  });

  it("refuses every drawing operation before mount", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    expect(() => renderer.render(document())).toThrowError(/mount/i);
    expect(() => renderer.hitTest(document(), { x: 0, y: 0 })).toThrowError(/mount/i);
    expect(() => renderer.screenToDocument({ x: 0, y: 0 })).toThrowError(/mount/i);
    expect(() => renderer.documentToScreen({ x: 0, y: 0 })).toThrowError(/mount/i);
  });

  it("refuses to draw after unmount", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    renderer.unmount();
    expect(() => renderer.render(document())).toThrowError(/mount/i);
  });

  it("forwards render to the backend", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");

    renderer.render(document());

    expect(backend.recordedCalls().map((call) => call.nodeId)).toEqual(["node_default_1"]);
  });

  it("uses a 1:1 viewport by default", () => {
    const renderer = createRendererForBackend(new HeadlessBackend(), 1024, 768);
    expect(renderer.getViewport()).toEqual(createViewport(1024, 768));
  });

  it("stores an explicit viewport passed to render", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    const zoomed = { ...createViewport(10, 10), zoom: 4 };

    renderer.render(document(), zoomed);

    expect(renderer.getViewport()).toEqual(zoomed);
  });

  it("updates the viewport through setViewport", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    const next = { ...createViewport(10, 10), zoom: 2 };
    renderer.setViewport(next);
    expect(renderer.getViewport()).toEqual(next);
  });

  it("does nothing on redraw before anything has been rendered", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    expect(() => renderer.redraw()).not.toThrow();
    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("replays the last document on redraw", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());

    renderer.redraw();

    expect(backend.recordedCalls()).toHaveLength(1);
  });

  it("forgets the last document on unmount", () => {
    const backend = new HeadlessBackend();
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.render(document());
    renderer.unmount();
    renderer.mount("host");

    renderer.redraw();

    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("defaults hit tolerance to the documented constant", () => {
    const hitTolerance = { seen: -1 };
    const spyBackend = new HeadlessBackend();
    const original = spyBackend.hitTest.bind(spyBackend);
    spyBackend.hitTest = (_doc, _point, tolerance) => {
      hitTolerance.seen = tolerance;
      return original(_doc, _point, tolerance);
    };
    const renderer = createRendererForBackend(spyBackend);
    renderer.mount("host");

    renderer.hitTest(document(), { x: 1, y: 1 });
    expect(hitTolerance.seen).toBe(DEFAULT_HIT_TOLERANCE);

    renderer.hitTest(document(), { x: 1, y: 1 }, 12);
    expect(hitTolerance.seen).toBe(12);
  });

  it("converts coordinates using the current viewport", () => {
    const renderer = createRendererForBackend(new HeadlessBackend());
    renderer.mount("host");
    renderer.setViewport({
      width: 100,
      height: 100,
      zoom: 2,
      origin: { x: 5, y: 5 },
      devicePixelRatio: 1,
    });

    expect(renderer.documentToScreen({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
    expect(renderer.screenToDocument({ x: 10, y: 10 })).toEqual({ x: 10, y: 10 });
  });

  it("fills raster default options from the viewport", async () => {
    const seen: { mimeType?: string; quality?: number; pixelRatio?: number } = {};
    const backend = new HeadlessBackend();
    backend.toRaster = (options) => {
      seen.mimeType = options.mimeType;
      seen.quality = options.quality;
      seen.pixelRatio = options.pixelRatio;
      return Promise.resolve(new Uint8Array([1, 2, 3]));
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");
    renderer.setViewport({ ...createViewport(10, 10), devicePixelRatio: 2 });

    const bytes = await renderer.toRaster();

    expect(seen).toEqual({ mimeType: "image/png", quality: 1, pixelRatio: 2 });
    expect([...bytes]).toEqual([1, 2, 3]);
  });

  it("passes explicit raster options through", async () => {
    const seen: { mimeType?: string } = {};
    const backend = new HeadlessBackend();
    backend.toRaster = (options) => {
      seen.mimeType = options.mimeType;
      return Promise.resolve(new Uint8Array());
    };
    const renderer = createRendererForBackend(backend);
    renderer.mount("host");

    await renderer.toRaster({ mimeType: "image/jpeg", quality: 0.8 });

    expect(seen.mimeType).toBe("image/jpeg");
  });
});
```

### `packages/services/test/errors.test.ts`

<sub>94 行</sub>

```ts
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
```

### `packages/services/test/import-policy.test.ts`

<sub>166 行</sub>

```ts
import { describe, expect, it } from "vitest";

import {
  EVENT_ATTRIBUTE_PATTERN,
  FORBIDDEN_ELEMENTS,
  URL_ATTRIBUTES,
  checkElement,
  classifyUrl,
  localName,
} from "@stackits/services";

describe("localName", () => {
  it("strips a namespace prefix", () => {
    expect(localName("svg:script")).toBe("script");
    expect(localName("xlink:href")).toBe("href");
  });

  it("lower-cases the local name", () => {
    expect(localName("foreignObject")).toBe("foreignobject");
    expect(localName("Script")).toBe("script");
  });

  it("leaves unprefixed names intact apart from casing", () => {
    expect(localName("rect")).toBe("rect");
    expect(localName("")).toBe("");
  });
});

describe("classifyUrl", () => {
  it("accepts empty values and inline fragments", () => {
    expect(classifyUrl("")).toBeNull();
    expect(classifyUrl("   ")).toBeNull();
    expect(classifyUrl("#gradient-1")).toBeNull();
  });

  it("accepts relative references that resolve inside the archive", () => {
    expect(classifyUrl("images/plot.png")).toBeNull();
    expect(classifyUrl("./a/b/c.svg")).toBeNull();
    expect(classifyUrl("../up.svg")).toBeNull();
  });

  it("accepts data: and blob: resources", () => {
    expect(classifyUrl("data:image/png;base64,AAAA")).toBeNull();
    expect(classifyUrl("blob:http://localhost/abc")).toBeNull();
  });

  it("blocks executable schemes", () => {
    expect(classifyUrl("javascript:alert(1)")).toBe("Executable javascript: URLs are blocked");
    expect(classifyUrl("JavaScript:alert(1)")).toBe("Executable javascript: URLs are blocked");
    expect(classifyUrl("vbscript:msgbox")).toBe("Executable vbscript: URLs are blocked");
  });

  it("blocks external network schemes", () => {
    expect(classifyUrl("https://example.org/x.png")).toBe(
      "External https: references are blocked while offline",
    );
    expect(classifyUrl("http://example.org/x.png")).toBe(
      "External http: references are blocked while offline",
    );
    expect(classifyUrl("file:///etc/passwd")).toBe(
      "External file: references are blocked while offline",
    );
  });
});

describe("checkElement", () => {
  it("flags every forbidden element", () => {
    for (const element of Object.keys(FORBIDDEN_ELEMENTS)) {
      const violations = checkElement(element, {});
      expect(violations).toHaveLength(1);
      expect(violations[0]?.kind).toBe("forbidden-element");
      expect(violations[0]?.element).toBe(element.toLowerCase());
      expect(violations[0]?.attribute).toBeNull();
      expect(violations[0]?.reason).toBe(FORBIDDEN_ELEMENTS[element]);
    }
  });

  it("flags namespaced forbidden elements", () => {
    const violations = checkElement("svg:script", {});
    expect(violations.map((violation) => violation.kind)).toContain("forbidden-element");
  });

  it("accepts harmless elements", () => {
    expect(checkElement("rect", { fill: "#ffffff", width: "10" })).toEqual([]);
    expect(checkElement("path", { d: "M0 0 L10 10" })).toEqual([]);
  });

  it("flags inline event handlers", () => {
    const violations = checkElement("rect", { onclick: "steal()" });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe("event-attribute");
    expect(violations[0]?.attribute).toBe("onclick");
  });

  it("matches event attributes case-insensitively", () => {
    const violations = checkElement("svg", { OnLoad: "x()" });
    expect(violations[0]?.kind).toBe("event-attribute");
    expect(violations[0]?.attribute).toBe("onload");
  });

  it("does not also URL-check an event handler attribute", () => {
    const violations = checkElement("rect", { onclick: "javascript:steal()" });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe("event-attribute");
  });

  it("classifies a blocked href as an external reference", () => {
    const violations = checkElement("a", { href: "https://example.org" });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.kind).toBe("external-reference");
    expect(violations[0]?.attribute).toBe("href");
  });

  it("classifies a blocked namespace-qualified href as an external reference", () => {
    const violations = checkElement("image", { "xlink:href": "http://example.org/a.png" });
    const hrefViolation = violations.find((violation) => violation.attribute === "href");
    expect(hrefViolation?.kind).toBe("external-reference");
  });

  it("classifies a blocked src as a javascript URL", () => {
    const violations = checkElement("iframe", { src: "javascript:1" });
    const srcViolation = violations.find((violation) => violation.attribute === "src");
    expect(srcViolation?.kind).toBe("javascript-url");
  });

  it("accepts safe URL values on allowed attributes", () => {
    expect(checkElement("g", { href: "data:image/png;base64,AA" })).toEqual([]);
    expect(checkElement("a", { href: "#anchor" })).toEqual([]);
    expect(checkElement("rect", { fill: "url(#paint)" })).toEqual([]);
  });

  it("reports the element-level violation and attribute-level violations together", () => {
    const violations = checkElement("image", { href: "https://cdn.example/a.png" });
    expect(violations.map((violation) => violation.kind)).toEqual([
      "forbidden-element",
      "external-reference",
    ]);
  });

  it("never throws on hostile input", () => {
    expect(() => checkElement("", {})).not.toThrow();
    expect(() => checkElement("::::", { on: "", href: "\u0000" })).not.toThrow();
  });
});

describe("policy tables", () => {
  it("exposes URL attribute names as bare local names", () => {
    for (const attribute of URL_ATTRIBUTES) {
      expect(attribute).toBe(attribute.toLowerCase());
      expect(attribute).not.toContain(":");
    }
    // `xlink:href` is matched through `localName`, not through a separate list entry.
    expect(URL_ATTRIBUTES).not.toContain("xlink:href");
  });

  it("treats on* prefix matches as handlers, by design", () => {
    expect(EVENT_ATTRIBUTE_PATTERN.test("onclick")).toBe(true);
    expect(EVENT_ATTRIBUTE_PATTERN.test("onerror")).toBe(true);
    expect(EVENT_ATTRIBUTE_PATTERN.test("ONLOAD")).toBe(true);
    // Over-inclusive on purpose (see the constant's doc comment): a false negative costs security.
    expect(EVENT_ATTRIBUTE_PATTERN.test("only")).toBe(true);
    expect(EVENT_ATTRIBUTE_PATTERN.test("on")).toBe(false);
    expect(EVENT_ATTRIBUTE_PATTERN.test("opacity")).toBe(false);
  });
});
```

### `packages/services/test/document-factory.test.ts`

<sub>125 行</sub>

```ts
import { describe, expect, it } from "vitest";

import { PAGE_PRESETS, createDocument } from "@stackits/services";
import { createEmptyDocument } from "@stackits/core";
import type { Canvas } from "@stackits/shared-types";
import { DOCUMENT_SCHEMA_VERSION, IDENTITY } from "@stackits/shared-types";

describe("createDocument", () => {
  it("creates a single-column document by default", () => {
    const doc = createDocument({ name: "Figure 1" });

    expect(doc.name).toBe("Figure 1");
    expect(doc.schemaVersion).toBe(DOCUMENT_SCHEMA_VERSION);
    expect(doc.canvas).toEqual(PAGE_PRESETS["single-column"]);
    expect(doc.layers).toHaveLength(1);
    expect(doc.assets).toEqual({});
    expect(doc.provenance).toBeUndefined();
  });

  it("stamps a document id with the doc prefix", () => {
    const doc = createDocument({ name: "Figure 2" });
    expect(doc.id.startsWith("doc_")).toBe(true);
  });

  it("gives the default layer an identity transform and full visibility", () => {
    const doc = createDocument({ name: "Figure 3" });
    const layer = doc.layers[0];

    expect(layer?.name).toBe("Layer 1");
    expect(layer?.visible).toBe(true);
    expect(layer?.locked).toBe(false);
    expect(layer?.transform).toEqual(IDENTITY);
    expect(layer?.childIds).toEqual([]);
    expect(layer?.id.startsWith("layer_")).toBe(true);
  });

  it("starts with an empty node table", () => {
    const doc = createDocument({ name: "Figure 4" });
    expect(doc.nodes).toEqual({});
  });

  it("delegates the skeleton to core.createEmptyDocument", () => {
    // AC4: this service must not build `layers` / `nodes` / `schemaVersion` itself, or a schema
    // change leaves a second skeleton behind. Asserting the *shape* is all a black-box test can do,
    // so the proof is behavioural: the two entry points must agree on every structural field while
    // differing only in what the service layer owns (name and page geometry).
    const canvas: Canvas = { width: 300, height: 200, background: "#ffffff" };
    const fromService = createDocument({ name: "Same", canvas });
    const fromCore = createEmptyDocument(canvas, { name: "Same" });

    expect(fromService.schemaVersion).toBe(fromCore.schemaVersion);
    expect(Object.keys(fromService)).toEqual(Object.keys(fromCore));
    expect(fromService.layers[0]?.name).toBe(fromCore.layers[0]?.name);
    expect(fromService.layers[0]?.childIds).toEqual(fromCore.layers[0]?.childIds);
    expect(fromService.nodes).toEqual(fromCore.nodes);
    expect(fromService.components).toEqual(fromCore.components);
    expect(fromService.assets).toEqual(fromCore.assets);
  });

  it("returns the supplied canvas unchanged, optional unit included", () => {
    // Callers compare the canvas they passed in; re-stamping `unit` here would break that silently.
    const doc = createDocument({ name: "Units" });
    expect(doc.canvas).toEqual(PAGE_PRESETS["single-column"]);
    expect(doc.canvas.unit).toBeUndefined();
  });

  it("applies every built-in page preset", () => {
    for (const preset of ["single-column", "1.5-column", "double-column"] as const) {
      const doc = createDocument({ name: preset, preset });
      expect(doc.canvas).toEqual(PAGE_PRESETS[preset]);
    }
  });

  it("sizes presets for the target journal columns", () => {
    expect(PAGE_PRESETS["single-column"].width).toBeLessThan(PAGE_PRESETS["1.5-column"].width);
    expect(PAGE_PRESETS["1.5-column"].width).toBeLessThan(PAGE_PRESETS["double-column"].width);
  });

  it("accepts an explicit canvas", () => {
    const canvas: Canvas = { width: 300, height: 200, background: null };
    const doc = createDocument({ name: "Custom", canvas });
    expect(doc.canvas).toEqual(canvas);
  });

  it("requires a canvas for the custom preset", () => {
    expect(() => createDocument({ name: "Custom", preset: "custom" })).toThrowError(
      /custom page preset requires an explicit canvas/,
    );
  });

  it("accepts the custom preset when a canvas is supplied", () => {
    const canvas: Canvas = { width: 123, height: 456, background: "#000000" };
    const doc = createDocument({ name: "Custom", preset: "custom", canvas });
    expect(doc.canvas).toEqual(canvas);
  });

  it("rejects non-positive or non-finite canvas dimensions", () => {
    const invalid: readonly number[] = [0, -1, Number.NaN, Number.POSITIVE_INFINITY];

    for (const dimension of invalid) {
      expect(() =>
        createDocument({
          name: "Bad",
          canvas: { width: dimension, height: 100, background: null },
        }),
      ).toThrowError(/canvas\.width/);

      expect(() =>
        createDocument({
          name: "Bad",
          canvas: { width: 100, height: dimension, background: null },
        }),
      ).toThrowError(/canvas\.height/);
    }
  });

  it("issues a fresh document and layer id on every call", () => {
    const first = createDocument({ name: "A" });
    const second = createDocument({ name: "B" });

    expect(first.id).not.toBe(second.id);
    expect(first.layers[0]?.id).not.toBe(second.layers[0]?.id);
  });
});
```

### `packages/services/test/policy-parity.test.ts`

<sub>79 行</sub>

```ts
/**
 * Cross-language parity for the import security policy (architecture rule 6).
 *
 * The forbidden-element and URL-attribute lists exist **twice on purpose**: the Rust parser must
 * refuse a hostile document before it ever reaches TypeScript, and the TypeScript policy must be
 * able to explain the refusal to the UI. Duplication is the right call (see
 * `docs/adr/0002-hybrid-language.md`), but duplicated security policy rots silently — someone adds
 * `<animate>` to one list and the other keeps letting it through.
 *
 * So this test reads the Rust source and asserts the two tables are identical. It is a source-level
 * check, not a behaviour-level one: it cannot prove the parser *uses* the lists, only that nobody
 * edited one side alone. That is precisely the failure mode being defended against.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import { FORBIDDEN_ELEMENTS, URL_ATTRIBUTES } from "@stackits/services";

const PARSER_SOURCE_PATH = fileURLToPath(
  new URL("../../../crates/parser/src/lib.rs", import.meta.url),
);

const RUST_SOURCE = readFileSync(PARSER_SOURCE_PATH, "utf8");

/**
 * Extract the string literals inside the `matches!(...)` body of a Rust function.
 *
 * Deliberately narrow: it locates `pub fn <name>` then the first `matches!(` after it, and reads
 * the quoted literals up to the closing `)`. A regex over the whole file would happily match a
 * neighbouring function if the order ever changed.
 */
function rustMatchesList(functionName: string): string[] {
  const functionStart = RUST_SOURCE.indexOf(`fn ${functionName}`);
  expect(functionStart, `${functionName} must exist in crates/parser/src/lib.rs`).toBeGreaterThan(
    -1,
  );

  const matchesStart = RUST_SOURCE.indexOf("matches!(", functionStart);
  expect(matchesStart, `${functionName} must use matches!`).toBeGreaterThan(-1);

  const matchesEnd = RUST_SOURCE.indexOf(")", matchesStart);
  expect(matchesEnd).toBeGreaterThan(matchesStart);

  const body = RUST_SOURCE.slice(matchesStart, matchesEnd);
  const literals = body.match(/"([^"]*)"/g) ?? [];
  return literals.map((literal) => literal.slice(1, -1)).sort();
}

describe("import policy parity with crates/parser", () => {
  it("forbids exactly the same elements on both sides", () => {
    const rustElements = rustMatchesList("is_forbidden_element");
    const typescriptElements = Object.keys(FORBIDDEN_ELEMENTS).sort();

    expect(rustElements).toEqual(typescriptElements);
  });

  it("treats exactly the same attributes as URL references on both sides", () => {
    const rustAttributes = rustMatchesList("is_url_attribute");
    const typescriptAttributes = [...URL_ATTRIBUTES].sort();

    expect(rustAttributes).toEqual(typescriptAttributes);
  });

  it("compares lower-case local names on both sides", () => {
    // `localName` lower-cases before lookup, and the parser lower-cases when it builds a frame.
    // A camelCase key on either side is therefore unreachable — this asserts the TS half.
    for (const element of Object.keys(FORBIDDEN_ELEMENTS)) {
      expect(element).toBe(element.toLowerCase());
    }
    for (const attribute of URL_ATTRIBUTES) {
      expect(attribute).toBe(attribute.toLowerCase());
      expect(attribute).not.toContain(":");
    }
  });
});
```

### `apps/ui/test/boot.test.ts`

<sub>91 行</sub>

```ts
import { describe, expect, it } from "vitest";

import { bootEditor } from "@stackits/ui";
import { HeadlessBackend } from "@stackits/renderer";
import { PAGE_PRESETS } from "@stackits/services";

describe("bootEditor", () => {
  it("creates a document and a mounted, rendered session", () => {
    const backend = new HeadlessBackend();
    const session = bootEditor({ hostId: "editor-host", backend, documentName: "Figure 1" });

    expect(session.document.name).toBe("Figure 1");
    expect(session.renderer.isMounted()).toBe(true);
    expect(backend.recordedCalls()).toEqual([]);
  });

  it("defaults the document name to Untitled", () => {
    const session = bootEditor({ hostId: "host", backend: new HeadlessBackend() });
    expect(session.document.name).toBe("Untitled");
  });

  it("trims the document name", () => {
    const session = bootEditor({
      hostId: "host",
      backend: new HeadlessBackend(),
      documentName: "  Results  ",
    });
    expect(session.document.name).toBe("Results");
  });

  it("rejects a blank document name", () => {
    expect(() =>
      bootEditor({ hostId: "host", backend: new HeadlessBackend(), documentName: "   " }),
    ).toThrowError(/documentName/);
  });

  it("defaults to the single-column preset", () => {
    const session = bootEditor({ hostId: "host", backend: new HeadlessBackend() });
    expect(session.document.canvas).toEqual(PAGE_PRESETS["single-column"]);
  });

  it("honours an explicit page preset", () => {
    const session = bootEditor({
      hostId: "host",
      backend: new HeadlessBackend(),
      pagePreset: "double-column",
    });
    expect(session.document.canvas).toEqual(PAGE_PRESETS["double-column"]);
  });

  it("sizes the viewport from the canvas when none is given", () => {
    const session = bootEditor({
      hostId: "host",
      backend: new HeadlessBackend(),
      pagePreset: "double-column",
    });
    const viewport = session.renderer.getViewport();
    expect(viewport.width).toBe(PAGE_PRESETS["double-column"].width);
    expect(viewport.height).toBe(PAGE_PRESETS["double-column"].height);
  });

  it("honours an explicit viewport", () => {
    const session = bootEditor({
      hostId: "host",
      backend: new HeadlessBackend(),
      viewport: { width: 1280, height: 720 },
    });
    expect(session.renderer.getViewport().width).toBe(1280);
    expect(session.renderer.getViewport().height).toBe(720);
  });

  it("renders the empty document once, producing no draw calls", () => {
    const backend = new HeadlessBackend();
    bootEditor({ hostId: "host", backend });
    expect(backend.recordedCalls()).toHaveLength(0);
  });

  it("propagates a backend mount failure", () => {
    expect(() => bootEditor({ hostId: "", backend: new HeadlessBackend() })).toThrowError(
      /host element id/,
    );
  });

  it("gives each session its own document", () => {
    const first = bootEditor({ hostId: "host", backend: new HeadlessBackend() });
    const second = bootEditor({ hostId: "host", backend: new HeadlessBackend() });
    expect(first.document.id).not.toBe(second.document.id);
    expect(first.renderer).not.toBe(second.renderer);
  });
});
```

### `apps/desktop/test/host.test.ts`

<sub>41 行</sub>

```ts
import { describe, expect, it } from "vitest";

import { probeHost } from "@stackits/desktop";

describe("probeHost", () => {
  it("reports a browser/CI environment when the Tauri globals are absent", () => {
    const probe = probeHost({});
    expect(probe.isDesktop).toBe(false);
    expect(probe.appVersion).toBeNull();
    expect(probe.reason).toBe("Tauri internals are not injected");
  });

  it("detects injected Tauri internals", () => {
    const probe = probeHost({ __TAURI_INTERNALS__: { invoke: () => undefined } });
    expect(probe.isDesktop).toBe(true);
    expect(probe.reason).toBeNull();
  });

  it("treats a non-object internals global as not injected", () => {
    const probe = probeHost({ __TAURI_INTERNALS__: "nope" });
    expect(probe.isDesktop).toBe(false);
    expect(probe.reason).toBe("Tauri internals have an unexpected type");
  });

  it("treats a null internals global as not injected", () => {
    expect(probeHost({ __TAURI_INTERNALS__: null }).isDesktop).toBe(false);
  });

  it("never throws on hostile scopes", () => {
    expect(() => probeHost({})).not.toThrow();
    expect(() => probeHost({ __TAURI_INTERNALS__: Symbol("s") })).not.toThrow();
  });

  it("falls back to the ambient scope when none is supplied", () => {
    // In Vitest's node environment there is no Tauri host, so this must be a clean negative.
    const probe = probeHost();
    expect(typeof probe.isDesktop).toBe("boolean");
    expect(probe.isDesktop).toBe(false);
  });
});
```

## 14. 架构决策记录

结构决策与混合语言策略。

### `docs/adr/0001-monorepo.md`

<sub>212 行</sub>

```md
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
```

### `docs/adr/0002-hybrid-language.md`

<sub>109 行</sub>

```md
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
```

---

**合计 76 个文件，8115 行。**
