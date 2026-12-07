# ADR 0004 — One name per concept: Story names win, historical names become type aliases

- Status: Accepted
- Date: 2026-12-07
- Deciders: Stackits core team
- Story: S0-1.2
- Supersedes: nothing. Extends ADR 0001 (package boundaries) with a naming rule.

## Context

S0-1.2 specified the shared-types surface by name: `Matrix`, `DocumentModel`, `SceneNode`,
`CanvasInfo`, `DocumentMeta`, `Unit`, `BlendMode`, `NodeStyle`, `ComponentNode`, and a `matrix.ts`
module holding `identity/fromSVGString/toSVGString/multiply/invert/applyToPoint/decompose`.

The repository had already shipped different names in S0-1.1 and S0-1.3:

| Concept       | Existing name | Existing home                           | References |
| ------------- | ------------- | --------------------------------------- | ---------- |
| affine matrix | `Mat2D`       | `packages/shared-types/src/mat2d.ts`    | 31         |
| document      | `Document`    | `packages/shared-types/src/document.ts` | 109        |
| any node      | `Node`        | `packages/shared-types/src/node.ts`     | 11         |
| page size     | `Canvas`      | `packages/shared-types/src/document.ts` | 3          |

Three options were on the table:

1. **Two modules, two names.** Add `matrix.ts` next to `mat2d.ts` and let both live. Rejected: two
   `multiply` implementations is exactly the ambiguity rule 1 and rule 3 exist to prevent, and
   S0-5.2 would have to choose an import path on every call site with no compiler help.
2. **Story names only, rename everything.** Delete `Mat2D`/`Document`/`Node`, rewrite 150+ call
   sites across five packages and three test files. Clean end state, but the diff buries the actual
   new behaviour (matrix parsing, decomposition, commands) under mechanical renames, and every one
   of those call sites is code that has no opinion about the question.
3. **Story names are canonical, historical names are type-level aliases.** One implementation in
   `matrix.ts`; `mat2d.ts` becomes a re-export shim declaring `type Mat2D = Matrix`. Same for
   `DocumentModel`/`Document`, `SceneNode`/`Node`, `CanvasInfo`/`Canvas`.

## Decision

Option 3. Concretely:

- `packages/shared-types/src/matrix.ts` is the **only** implementation of the affine matrix. Every
  name the Story requires (`Matrix`, `Point`, `identity`, `fromSVGString`, `toSVGString`, …) is
  declared there.
- `packages/shared-types/src/mat2d.ts` re-exports the module and declares `type Mat2D = Matrix`,
  `type Vec2 = Point`, plus the historical `toSvgTransform` (space-separated) next to the Story's
  `toSVGString` (comma-separated). No logic lives in the shim.
- `packages/shared-types/src/document.ts` declares `DocumentModel`, `CanvasInfo`, `SceneNode`,
  `ComponentNode`, `ComponentDefinition`, `NodeStyle`, `Unit`, `BlendMode`. `node.ts` re-exports it
  and holds `type Node = SceneNode`.
- `packages/shared-types/src/renderer.ts` declares `Viewport`, `Point`, `NodePatch`, `ExportOptions`,
  `Renderer`. `packages/renderer/src/renderer.ts` re-exports it, so the renderer package owns no
  types of its own and there is exactly one `Renderer` interface in the workspace.

An alias is a `type X = Y` declaration, never a second `interface`. A second interface would drift;
an alias cannot, because it is the same type.

## Consequences

**The aliases are not free.** They are the only place in the codebase where one concept has two
spellings, and a reader who finds `Mat2D` must know to look in `matrix.ts`. Both shim files carry a
header comment saying so, and the canonical declaration links back to the alias in its own doc
comment. The cost is bounded: the aliases are types only, they carry no behaviour, and they exist so
that rule 1 ("one source of truth") is enforceable by dependency-cruiser rather than by convention.

**New code uses the Story names.** `pnpm depcheck:arch` cannot distinguish `Mat2D` from `Matrix`, so
this is a review-time rule, recorded here and in AGENTS.md. Removing the aliases is a mechanical
codemod once the remaining call sites (core traversal, the headless backend, three test fixtures)
are touched for other reasons; no ADR is needed for that follow-up, only a `refactor:` commit.

**`Document` no longer shadows the DOM's `Document`.** The alias survives, but the canonical name is
`DocumentModel`, which is also what the IPC contract and the persistence layer call it. This matters
in `packages/shared-types`, which declares `lib: ["ES2023", "DOM"]` for `TextEncoder`; a type named
`Document` at module scope would have shadowed the global inside that package.

**`matrix.ts` is exempt from the "one module per concern" habit.** It holds construction,
arithmetic, SVG serialisation, SVG parsing and decomposition. They are one testable unit — every one
of them is a total function on six numbers — and splitting them would put `decompose` in a module
that has to import `multiply` from a sibling, which is how two implementations of a matrix start.

## Verification

- `packages/shared-types/test/matrix.test.ts` — 58 tests, normal and edge cases for every function in
  the Story's list, including invalid `fromSVGString` inputs, zero-scale `invert`, associativity,
  and `decompose` → `composeDecomposed` round-trips.
- `packages/shared-types/test/mat2d.test.ts` — the S0-1.1 suite still passes unchanged against the
  shim, which is the proof that the alias is a rename and not a behaviour change.
- `pnpm tsc -b` compiles all six projects; `pnpm depcheck:arch` still reports `core-does-not-depend-on-renderer`
  and `renderer-only-knows-shared-types` clean.
- AC3: `packages/shared-types/src/renderer.ts` contains no occurrence of `konva`; the word now
  appears only in prose outside the type layer (`apps/ui/src/boot.ts`).
