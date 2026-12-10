//! Typed classification layer over the flattened AST (S0-6.1).
//!
//! The wire shape of [`crate::contracts::FlatNode`] and [`crate::contracts::FlatAst`] is owned by `contracts.rs`, which is the Rust
//! mirror of `packages/shared-types/src/contracts/parse.ts` (architecture rule 11: the TypeScript
//! zod schema is the single source of truth). This module deliberately does **not** duplicate those
//! structs. It adds the [`crate::flat_ast::NodeKind`] classification the Story asks for as a *derived view*: a node's
//! `kind` string stays lossless on the wire (`foreignObject`, `linearGradient`, ...), while
//! [`crate::flat_ast::NodeKind`] answers the coarse "what kind of shape is this?" question for later stories.
//!
//! Keeping the string on the wire and the enum in Rust avoids a contract break: changing
//! `FlatNode::kind` to an enum would collapse every element outside the 15 known tags into `other`,
//! which would erase exactly the information S0-6.2's cleanup pass needs. See the Story's design
//! notes and the confirmed decision recorded there.

pub use crate::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, ParseStats, SecurityReport,
    StrippedItem,
};

/// Coarse classification of a flattened node, derived from its lower-cased local element name.
///
/// The fifteen known tags mirror the Story's `NodeKind` enumeration. Every other SVG element —
/// including `foreignObject`, `linearGradient`, `clipPath` and vendor-prefixed dialect tags — maps
/// to [`Self::Other`] **without** being rejected; the original tag name remains in
/// [`FlatNode::kind`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum NodeKind {
    /// `<svg>` document root.
    Svg,
    /// `<g>` grouping node.
    G,
    /// `<path>` arbitrary path data.
    Path,
    /// `<text>` text node.
    Text,
    /// `<rect>` rectangle.
    Rect,
    /// `<circle>` circle.
    Circle,
    /// `<ellipse>` ellipse.
    Ellipse,
    /// `<line>` straight line.
    Line,
    /// `<polygon>` closed polyline.
    Polygon,
    /// `<polyline>` open polyline.
    Polyline,
    /// `<use>` reference to a reusable element.
    Use,
    /// `<image>` raster image.
    Image,
    /// `<defs>` definitions container.
    Defs,
    /// `<tspan>` text span.
    Tspan,
    /// Any element outside the fifteen known tags.
    Other,
}

impl NodeKind {
    /// Every variant, in declaration order. Useful for exhaustive tests and mapping tables.
    pub const ALL: [Self; 15] = [
        Self::Svg,
        Self::G,
        Self::Path,
        Self::Text,
        Self::Rect,
        Self::Circle,
        Self::Ellipse,
        Self::Line,
        Self::Polygon,
        Self::Polyline,
        Self::Use,
        Self::Image,
        Self::Defs,
        Self::Tspan,
        Self::Other,
    ];

    /// Classify a lower-cased local element name. Unknown names map to [`Self::Other`].
    ///
    /// The function lower-cases its input defensively: callers normally pass [`FlatNode::kind`],
    /// which is already normalised, but an adapter handing over a raw tag such as `"foreignObject"`
    /// still gets a deterministic answer.
    #[must_use]
    pub fn from_local_name(name: &str) -> Self {
        match name.to_ascii_lowercase().as_str() {
            "svg" => Self::Svg,
            "g" => Self::G,
            "path" => Self::Path,
            "text" => Self::Text,
            "rect" => Self::Rect,
            "circle" => Self::Circle,
            "ellipse" => Self::Ellipse,
            "line" => Self::Line,
            "polygon" => Self::Polygon,
            "polyline" => Self::Polyline,
            "use" => Self::Use,
            "image" => Self::Image,
            "defs" => Self::Defs,
            "tspan" => Self::Tspan,
            _ => Self::Other,
        }
    }

    /// Stable lowercase name of this classification. `Other` has no single tag name, hence `""`.
    #[must_use]
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Svg => "svg",
            Self::G => "g",
            Self::Path => "path",
            Self::Text => "text",
            Self::Rect => "rect",
            Self::Circle => "circle",
            Self::Ellipse => "ellipse",
            Self::Line => "line",
            Self::Polygon => "polygon",
            Self::Polyline => "polyline",
            Self::Use => "use",
            Self::Image => "image",
            Self::Defs => "defs",
            Self::Tspan => "tspan",
            Self::Other => "",
        }
    }
}

impl FlatNode {
    /// Derived classification of this node, without consuming or rewriting its wire `kind`.
    #[must_use]
    pub fn node_kind(&self) -> NodeKind {
        NodeKind::from_local_name(&self.kind)
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    #[test]
    fn every_known_tag_classifies_to_its_variant() {
        for kind in NodeKind::ALL {
            if kind == NodeKind::Other {
                continue;
            }
            assert_eq!(NodeKind::from_local_name(kind.as_str()), kind);
        }
    }

    #[test]
    fn unknown_and_camel_case_tags_are_other_but_keep_their_string() {
        assert_eq!(NodeKind::from_local_name("lineargradient"), NodeKind::Other);
        assert_eq!(NodeKind::from_local_name("foreignObject"), NodeKind::Other);
        let node = FlatNode {
            id: 1,
            parent: -1,
            kind: "foreignobject".to_string(),
            attrs: Vec::new(),
            children: Vec::new(),
            text: None,
        };
        assert_eq!(node.node_kind(), NodeKind::Other);
        assert_eq!(node.kind, "foreignobject");
    }
}
