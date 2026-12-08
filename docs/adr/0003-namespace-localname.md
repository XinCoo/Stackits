# ADR 0003 — Namespace prefixes are normalised to local names at parse time

- Status: Accepted
- Date: 2026-12-07
- Deciders: Stackits core team
- Story: retroactive for S0-6.x; cited by 防错自检 B in P0 总纲 V2.2

## Context

SVG in the wild is namespaced, and the prefixes are not stable:

- `xlink:href` was the only way to express a reference before SVG 2; SVG 2 allows a plain `href`.
  Both spellings appear in the same document family, sometimes in the same document.
- `xml:space="preserve"`, `xml:lang`, `xml:base` carry the reserved `xml` prefix.
- Illustrator and Inkscape add `i:extraneous`, `sodipodi:*`, `inkscape:*` and their own dialect
  attributes on the root element.
- Attribute prefixes are bound by `xmlns:*` declarations that may be redefined on any element, so
  "the prefix" is not a stable identifier across a tree — only the expanded `(namespace URI, local
name)` pair is.

Meanwhile the security policy (rule 6) has to answer "is this a reference to something outside the
document?" and the answer must not depend on which prefix the author's tool chose. A parser that
treats `xlink:href` as an unknown attribute would silently pass every Inkscape reference; a policy
that only looks for `href` would silently pass every legacy reference.

There is also the case problem (防错自检 A): SVG attribute names are camelCase (`viewBox`,
`preserveAspectRatio`, `gradientUnits`, `patternContentUnits`). A lookup that compares against a
lower-cased claim silently returns `None` for all of them, and the resulting import "looks empty"
rather than erroring.

## Decision

**The parser strips the namespace prefix and lower-cases the local name, once, at frame
construction.** Everything downstream sees a flat `(local-name, value)` pair.

In `crates/parser/src/lib.rs`:

```rust
fn local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_ascii_lowercase()
}
```

It is applied to element names (`crates/parser/src/lib.rs:258`, `let name = local_name(start.name().as_ref());`)
and to every attribute key (`crates/parser/src/lib.rs:266`, `let key = local_name(attribute.key.as_ref());`).

Lookup applies the same normalisation, so a caller may use either case:

```rust
pub fn attribute(&self, name: &str) -> Option<&str> {
    let wanted = local_name(name);
    self.attributes
        .iter()
        .find(|(key, _)| *key == wanted)
        .map(|(_, value)| value.as_str())
}
```

`SvgStream::header` therefore calls `root.attribute("viewBox")` and gets the value regardless of how
the source spelled it (`crates/parser/src/lib.rs:296`).

The policy runs on the normalised frame — `check_frame(&frame, offset)` — so `is_url_attribute`
matches `href` whether the source wrote `href` or `xlink:href`, and `is_forbidden_element` matches
`foreignObject` / `foreignobject` / `svg:foreignObject` alike.

### What this deliberately gives up

`xlink:href` and `href` become **indistinguishable** after parsing. That is accepted, because:

1. Both carry the same semantics (a reference), and the policy must treat them identically anyway.
2. Preserving the prefix would mean preserving the `xmlns:*` binding as well, since a prefix alone
   identifies nothing — a much larger model than M0 needs.
3. On export we write plain `href` (SVG 2), which is one fewer legacy surface to keep alive.

If a future feature genuinely needs the distinction — for example round-tripping an author's
original prefixes for "keep the SVG byte-identical" export — this ADR is the place to reopen, and the
condition for reopening is stated in 防错自检 B: **prefix distinction must come with an ADR update
and a test, not with a local hack.**

## Consequences

- **Case-insensitivity is a parser property, not a caller convention.** `packages/*` never has to
  remember `viewBox` vs `viewbox`; if it needs the canonical spelling on export, that is an export
  concern, not a lookup concern.
- **`strips_namespace_prefixes` locks the behaviour** (`crates/parser/src/lib.rs:532`): it builds
  `local_name("svg:rect")` and a `local_name("xlink:href")` attribute, then asserts
  `frame.name == "rect"` and `frame.attribute("href") == Some("#a")`. A future change that starts
  preserving prefixes fails this test before it can break the policy.
- **The TypeScript side must not re-derive prefixes.** `packages/services/src/import-policy.ts`
  matches on local names too; `packages/services/test/policy-parity.test.ts` cross-checks its
  `URL_ATTRIBUTES` / `FORBIDDEN_ELEMENTS` against the Rust constants, so the two lists cannot drift.
- **Dialect attributes survive as ordinary attributes.** `sodipodi:nodetypes` arrives as
  `nodetypes`. That is harmless — unknown attributes are carried, not interpreted — and it is why the
  document model must not assume its attribute map is a closed set.
- **Known gap, recorded honestly:** there is no test for `ElementFrame::attribute` on a _missing_ key
  or on a key present with an **empty** value (`<rect width="" />`). Both return `None` /
  `Some("")` respectively and both are the kind of thing 防错自检 C asks for. Tracked in
  `AGENTS.md` §3.6 as an open verification gap rather than claimed as covered.

## Attribute namespace flattening (amended by S0-2.1)

S0-2.1 revisited the `xlink:href` vs `href` decision while wiring the desktop shell. The ruling is
**unchanged**: the parser flattens both to the local name `href`, and the security policy treats them
identically. No prefix distinction was introduced in the Tauri command layer either — the shell only
sees paths chosen through the native dialog, so it never carries an SVG attribute across the IPC
boundary.

The trade-off is restated here because the desktop shell is the first consumer outside the parser:

- **Kept:** one `href` key, one policy branch, prefix-independent security (防错自检 B). The
  `xlink` prefix is bound by `xmlns:xlink`, which can be redefined per element; flattening avoids
  carrying a namespace-binding table into the document model.
- **Given up:** byte-for-byte round-trip of an author's prefixes. S0-2.1 does not export SVG, so
  nothing is lost yet. The M1 import/export story must not silently reintroduce the distinction.
- **Reopen condition (unchanged):** a feature that genuinely needs the original prefixes — e.g.
  "keep the SVG byte-identical" export — updates this ADR and adds a test first. A local hack in a
  command or adapter is not sufficient.
