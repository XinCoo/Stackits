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

  // Playwright's `page.evaluate` callbacks run in the browser and legitimately reference
  // `window`, while the surrounding runner file is Node. Scope browser globals to the one
  // suite that contains such callbacks rather than widening the whole Node config.
  {
    files: ["benchmarks/runner/suites/render-live.mjs"],
    languageOptions: {
      globals: { ...globals.node, ...globals.browser },
    },
  },

  prettier,
);
