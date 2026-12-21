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
      name: "core-does-not-depend-on-ui",
      comment:
        "Core owns the document model and its editing commands (S1-1.2). Depending on the UI " +
        "would invert the layering: a pure, headless, Node-testable package must not reach the " +
        "React tree. Commands are factories in core precisely so apps/ui/src/stores can call them " +
        "without pulling a view layer into the model.",
      severity: "error",
      from: { path: "(^|/)packages/core/src/" },
      to: {
        path: ["^@stackits/ui$", "(^|/)apps/ui/(src|dist|web)/", "(^|/)packages/ui/(src|dist)/"],
      },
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
        "S0-5.2 decision A (ADR 0011) confines the Konva import to exactly one file: " +
        "packages/renderer/src/konva-backend.ts. `from.pathNot` is that single-file exception; " +
        "every other renderer source file still fails the build if it imports Konva, so the " +
        "Renderer abstraction cannot decay into a Konva-shaped interface by accident.",
      severity: "error",
      from: {
        path: "(^|/)packages/renderer/src/",
        pathNot: "(^|/)packages/renderer/src/konva-backend\\.ts$",
      },
      to: { path: ["^konva", "^react-konva", "(^|/)node_modules/(react-)?konva/"] },
    },
    {
      name: "renderer-does-not-import-pixi",
      comment:
        "S1-1.1 decision D3/ADR 0015 confines the PixiJS import to exactly one file: " +
        "packages/renderer/src/pixi-backend.ts. The same single-file exception pattern as the " +
        "Konva rule keeps every other renderer source free of a drawing-library type, which is " +
        "the whole point of architecture rule 2.",
      severity: "error",
      from: {
        path: "(^|/)packages/renderer/src/",
        pathNot: "(^|/)packages/renderer/src/pixi-backend\\.ts$",
      },
      to: { path: ["^pixi\\.js$", "^@pixi/", "(^|/)node_modules/pixi\\.js/"] },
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
