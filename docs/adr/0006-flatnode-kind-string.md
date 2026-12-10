# ADR 0006 — `FlatNode.kind` stays a string; `NodeKind` is a derived Rust view

- **Status:** Accepted (S0-6.1)
- **Supersedes:** nothing. **Relates to:** ADR 0003 (namespace local-name normalisation), ADR 0005
  (contract layering).

## Context

Story S0-6.1 asks for a `NodeKind` enum covering `svg / g / path / text / rect / circle / ellipse /
line / polygon / polyline / use / image / defs / tspan / other`, while the frozen cross-language
contract has `FlatNode.kind: z.string().min(1)` (Rust mirror: `pub kind: String`). The contract was
frozen in S0-1.3 and is validated bidirectionally by fixtures (`__fixtures__/rust/` and
`__fixtures__/ts/`); changing its wire shape would be a breaking change across both languages and
every stored fixture.

There is a second, stronger reason to keep the string. The enum has exactly fifteen known tags and
one catch-all. Mapping `linearGradient`, `foreignObject`, `clipPath` and vendor dialect tags to
`other` discards the only information that distinguishes them. That is exactly the information the
S0-6.2 security/cleanup pass needs (防错自检 B), and architecture rule 5 requires cleanup to be
non-destructive and reversible — so the original local name must survive into the document model.

## Decision

1. **The wire shape does not change.** `FlatNode.kind` remains a lower-cased local-name `String` in
   both `packages/shared-types/src/contracts/parse.ts` and `crates/parser/src/contracts.rs`.
   Element names are lower-cased and prefix-stripped (`<foreignObject>` → `"foreignobject"`) to
   match the existing fixtures and `local_name()` behaviour.
2. **The enum is a derived view, not a transport type.** `crates/parser/src/flat_ast.rs` defines
   `NodeKind` (15 variants incl. `Other`) with `from_local_name(&str)`, `as_str()`, `ALL`, and an
   extension `FlatNode::node_kind() -> NodeKind`. Unknown names map to `Other` **without** being
   rejected; the original tag stays in `kind`.
3. **Attribute keys keep their source case.** Element `kind` is lower-cased, but attribute keys are
   prefix-stripped only (`viewBox` stays `"viewBox"`, `xlink:href` becomes `"href"`). This is the
   contract that 防错自检 A/B tests pin, and it is consistent with ADR 0003's local-name rule for
   namespaces.

## Consequences

- No TS schema, Rust serde mirror, or fixture changes are required for S0-6.1; only two new stable
  error codes (`PARSE_EMPTY_INPUT`, `PARSE_NOT_SVG`) are added symmetrically to the TS source and
  Rust mirror, and are covered by the existing parity test.
- Consumers that need a coarse tag classification call `node.node_kind()`; consumers that need the
  original tag (cleanup/security) read `node.kind`.
- A future story may promote `NodeKind` to a first-class contract field only via an explicit,
  bidirectional fixture migration — never by silently changing the `kind` field's type.
