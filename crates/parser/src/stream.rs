//! Event-driven SVG → `FlatAst` parser (S0-6.1).
//!
//! This is the *document-model* path: it materialises a flattened tree using only the contract
//! types (architecture rule 1 — the renderer never sees this shape, and this shape never sees the
//! renderer). It is intentionally separate from the older pull-based [`crate::SvgStream`] frame
//! path, which remains the policy pre-flight used by the importer dialog.
//!
//! # State machine
//!
//! ```text
//! stack: Vec<node-index>      # open elements, innermost last
//! for each quick-xml event:
//!   Start/Empty -> resolve local names -> append FlatNode -> link to stack.last() as parent
//!   Start       -> push index                Empty -> do not push (self-closing)
//!   Text/CData/GeneralRef -> append decoded chars to stack.last().text (skip whitespace-only)
//!   End         -> stack.pop()
//!   Eof         -> finish; no root seen is PARSE_EMPTY_INPUT
//! ```
//!
//! IDs are 1-based and assigned in document order, so a node's `Vec` index is `id - 1`. That makes
//! parent/child linking O(1) and keeps IDs stable across saves (architecture rule 9).
//!
//! # Naming (防错自检 A/B)
//!
//! Element `kind` is the lower-cased local name (`svg`, `rect`), matching the frozen contract
//! fixtures. Attribute keys keep the **original case of the local name** (`viewBox`,
//! `preserveAspectRatio`) so the document model can round-trip camelCase SVG attributes, but the
//! namespace prefix is stripped (`xlink:href` → `href`) per ADR 0003. Prefixes are *not* otherwise
//! distinguished, so the security policy in S0-6.2 sees one canonical `href` key.

use quick_xml::events::{BytesStart, Event};
use quick_xml::{Reader, XmlVersion};
use serde_json::json;
use stackits_contracts::error_codes::{
    PARSE_EMPTY_INPUT, PARSE_INVALID_XML, PARSE_NOT_SVG, PARSE_TOO_LARGE,
};
use stackits_contracts::AppError;

use crate::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, SecurityReport, StrippedItem,
};
use crate::{check_frame, local_name, ElementFrame, ViolationKind};

/// Build an `AppError` with an optional structured detail payload.
fn app_error(
    code: &str,
    message: impl Into<String>,
    detail: Option<serde_json::Value>,
) -> AppError {
    AppError {
        code: code.to_string(),
        message: message.into(),
        detail,
    }
}

/// 1-based line and column (in bytes) for a byte offset in the source.
fn line_column(bytes: &[u8], offset: u64) -> (u64, u64) {
    let end = (offset as usize).min(bytes.len());
    let prefix = &bytes[..end];
    let line = prefix.iter().filter(|&&b| b == b'\n').count() as u64 + 1;
    let column = prefix
        .iter()
        .rposition(|&b| b == b'\n')
        .map_or(end as u64 + 1, |index| (end - index) as u64);
    (line, column)
}

/// Lower-cased, prefix-stripped local name of an element (matches the frozen `kind` fixtures).
fn element_local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_ascii_lowercase()
}

/// Prefix-stripped local name of an attribute, preserving the source case (防错自检 A).
fn attribute_local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_owned()
}

/// Copy one start-tag's attributes into an ordered `(name, value)` vector.
fn collect_attributes(start: &BytesStart<'_>) -> Result<Vec<(String, String)>, quick_xml::Error> {
    let mut attributes = Vec::new();
    for attribute in start.attributes() {
        let attribute = attribute?;
        let key = attribute_local_name(attribute.key.as_ref());
        let value = attribute
            .normalized_value(XmlVersion::default())?
            .into_owned();
        attributes.push((key, value));
    }
    Ok(attributes)
}

/// Decode one `Event::GeneralRef` payload into text.
///
/// Numeric references resolve to their character; the five predefined XML entities map to their
/// literal characters. An unknown named entity is kept verbatim (`&name;`) rather than dropped —
/// a document with a DTD-defined entity then stays lossless at this stage.
fn decode_general_ref(name: &str) -> Option<String> {
    if let Some(stripped) = name.strip_prefix('#') {
        let code = if let Some(hex) = stripped
            .strip_prefix('x')
            .or_else(|| stripped.strip_prefix('X'))
        {
            u32::from_str_radix(hex, 16).ok()
        } else {
            stripped.parse::<u32>().ok()
        }?;
        return char::from_u32(code).map(|c| c.to_string());
    }
    match name {
        "amp" => Some("&".to_string()),
        "lt" => Some("<".to_string()),
        "gt" => Some(">".to_string()),
        "quot" => Some("\"".to_string()),
        "apos" => Some("'".to_string()),
        _ => Some(format!("&{name};")),
    }
}

/// Append decoded text to the currently open node, skipping indentation-only whitespace.
fn append_text(nodes: &mut [FlatNode], stack: &[usize], text: &str) {
    if text.is_empty() {
        return;
    }
    let Some(&index) = stack.last() else {
        return;
    };
    if let Some(node) = nodes.get_mut(index) {
        let target = node.text.get_or_insert_with(String::new);
        target.push_str(text);
    }
}

/// Allocate one node and link it to its parent. Returns the node's `Vec` index.
fn push_node(
    nodes: &mut Vec<FlatNode>,
    root_ids: &mut Vec<u64>,
    stack: &[usize],
    kind: String,
    attrs: Vec<(String, String)>,
    max_nodes: Option<u64>,
) -> Result<usize, AppError> {
    if let Some(max) = max_nodes {
        if nodes.len() as u64 >= max {
            return Err(app_error(
                PARSE_TOO_LARGE,
                format!("node budget of {max} exceeded"),
                Some(json!({ "maxNodes": max, "nodeCount": nodes.len() })),
            ));
        }
    }
    let id = (nodes.len() + 1) as u64;
    let parent_index = stack.last().copied();
    let parent = parent_index.map_or(-1_i64, |index| (index + 1) as i64);
    if let Some(index) = parent_index {
        if let Some(node) = nodes.get_mut(index) {
            node.children.push(id);
        }
    } else {
        root_ids.push(id);
    }
    nodes.push(FlatNode {
        id,
        parent,
        kind,
        attrs,
        children: Vec::new(),
        text: None,
    });
    Ok(nodes.len() - 1)
}

/// Evaluate the S0-1.1/S0-6.1 security policy for one element on the FlatAst path.
///
/// This calls the very same [`check_frame`] helper used by [`crate::SvgStream`]; the two paths
/// must not grow separate copies of the deny-list logic (defence in depth, ADR 0002). Removals
/// are reported in `stripped`, non-removed risks in `diagnostics` + `warnings` so the UI can
/// prompt without ever re-implementing the filter (architecture rule 6).
///
/// Returns `(attributes_after_policy, skip_whole_subtree)`.
fn apply_policy(
    kind: &str,
    attrs: &[(String, String)],
    node_id: u64,
    offset: usize,
    depth: usize,
    opts: &ParseOptions,
    diagnostics: &mut Vec<Diagnostic>,
    stripped: &mut Vec<StrippedItem>,
    warnings: &mut Vec<String>,
) -> (Vec<(String, String)>, bool) {
    let frame = ElementFrame {
        name: kind.to_owned(),
        attributes: attrs
            .iter()
            .map(|(key, value)| (key.to_ascii_lowercase(), value.clone()))
            .collect(),
        depth,
    };
    let violations = check_frame(&frame, offset);
    if violations.is_empty() {
        return (attrs.to_vec(), false);
    }

    let mut kept = attrs.to_vec();
    let mut skip_subtree = false;
    for violation in violations {
        let removable = match violation.kind {
            ViolationKind::ForbiddenElement
            | ViolationKind::EventAttribute
            | ViolationKind::JavaScriptUrl => opts.strip_scripts,
            ViolationKind::ExternalReference => opts.strip_external,
        };
        let what = violation
            .attribute
            .clone()
            .unwrap_or_else(|| kind.to_owned());
        if removable {
            if violation.kind == ViolationKind::ForbiddenElement {
                skip_subtree = true;
            } else {
                kept.retain(|(key, _)| local_name(key) != what);
            }
            stripped.push(StrippedItem {
                node_id: Some(node_id),
                what,
                reason: violation.kind.code().to_owned(),
            });
        } else {
            diagnostics.push(Diagnostic {
                level: DiagnosticLevel::Warn,
                code: violation.kind.code().to_owned(),
                message: violation.to_string(),
                node_id: Some(node_id),
                line: None,
            });
        }
        warnings.push(violation.to_string());
    }
    (kept, skip_subtree)
}

/// Parse an SVG byte slice into a flattened AST.
///
/// The XML reader is pull-based and never materialises the whole source as DOM; the returned
/// `FlatAst` is the document-model representation the import story consumes. This function is
/// synchronous by design — the host invokes it from a worker/Tauri command thread, never the UI
/// thread (architecture rule 8).
///
/// The security policy is applied here as well as in [`crate::SvgStream`], through the same
/// [`check_frame`] helper. `strip_scripts` removes forbidden elements, event handlers and script
/// URLs; `strip_external` removes external references. When a switch is off the risky content is
/// kept but reported through `FlatAst::diagnostics` / `FlatAst::security`, so the caller can show
/// the risk prompt without parsing any message text.
///
/// # Errors
///
/// - `PARSE_EMPTY_INPUT` — no document element at all.
/// - `PARSE_NOT_SVG` — the document element is not `<svg>`.
/// - `PARSE_INVALID_XML` — malformed XML; `detail` carries 1-based `line`/`column`/`offset`.
/// - `PARSE_TOO_LARGE` — `opts.max_nodes` was exceeded; detail carries the budget and count.
pub fn parse_svg_bytes(bytes: &[u8], opts: &ParseOptions) -> Result<FlatAst, AppError> {
    let mut reader = Reader::from_reader(bytes);
    let mut nodes: Vec<FlatNode> = Vec::new();
    let mut root_ids: Vec<u64> = Vec::new();
    let mut stack: Vec<usize> = Vec::new();
    let mut root_seen = false;
    let mut diagnostics: Vec<Diagnostic> = Vec::new();
    let mut stripped: Vec<StrippedItem> = Vec::new();
    let mut warnings: Vec<String> = Vec::new();
    // Open elements still inside a subtree whose root was stripped. They must not create nodes
    // or disturb the parent stack; each matching End decrements until the subtree is closed.
    let mut skipping: usize = 0;

    loop {
        let event = reader.read_event().map_err(|error| {
            let offset = reader.error_position();
            let (line, column) = line_column(bytes, offset);
            app_error(
                PARSE_INVALID_XML,
                format!("invalid XML: {error}"),
                Some(json!({ "line": line, "column": column, "offset": offset })),
            )
        })?;
        let offset = reader.buffer_position();

        match event {
            Event::Start(start) => {
                if skipping > 0 {
                    skipping += 1;
                    continue;
                }
                let kind = element_local_name(start.name().as_ref());
                if !root_seen {
                    if kind != "svg" {
                        let (line, column) = line_column(bytes, reader.buffer_position());
                        return Err(app_error(
                            PARSE_NOT_SVG,
                            format!("expected <svg> root, found <{kind}>"),
                            Some(json!({ "line": line, "column": column })),
                        ));
                    }
                    root_seen = true;
                }
                let attrs = collect_attributes(&start).map_err(|error| {
                    let (line, column) = line_column(bytes, offset);
                    app_error(
                        PARSE_INVALID_XML,
                        format!("invalid attribute: {error}"),
                        Some(json!({ "line": line, "column": column, "offset": offset })),
                    )
                })?;
                let (attrs, skip_subtree) = apply_policy(
                    &kind,
                    &attrs,
                    (nodes.len() + 1) as u64,
                    offset as usize,
                    stack.len(),
                    opts,
                    &mut diagnostics,
                    &mut stripped,
                    &mut warnings,
                );
                if skip_subtree {
                    skipping = 1;
                    continue;
                }
                let index = push_node(
                    &mut nodes,
                    &mut root_ids,
                    &stack,
                    kind,
                    attrs,
                    opts.max_nodes,
                )?;
                stack.push(index);
            },
            Event::Empty(empty) => {
                if skipping > 0 {
                    continue;
                }
                let kind = element_local_name(empty.name().as_ref());
                if !root_seen {
                    if kind != "svg" {
                        let (line, column) = line_column(bytes, reader.buffer_position());
                        return Err(app_error(
                            PARSE_NOT_SVG,
                            format!("expected <svg> root, found <{kind}>"),
                            Some(json!({ "line": line, "column": column })),
                        ));
                    }
                    root_seen = true;
                }
                let attrs = collect_attributes(&empty).map_err(|error| {
                    let (line, column) = line_column(bytes, offset);
                    app_error(
                        PARSE_INVALID_XML,
                        format!("invalid attribute: {error}"),
                        Some(json!({ "line": line, "column": column, "offset": offset })),
                    )
                })?;
                let (attrs, _) = apply_policy(
                    &kind,
                    &attrs,
                    (nodes.len() + 1) as u64,
                    offset as usize,
                    stack.len(),
                    opts,
                    &mut diagnostics,
                    &mut stripped,
                    &mut warnings,
                );
                push_node(
                    &mut nodes,
                    &mut root_ids,
                    &stack,
                    kind,
                    attrs,
                    opts.max_nodes,
                )?;
            },
            Event::End(_) => {
                if skipping > 0 {
                    skipping -= 1;
                    continue;
                }
                stack.pop();
            },
            Event::Text(text) => {
                if skipping > 0 {
                    continue;
                }
                let decoded = text.xml10_content().into_owned();
                if !decoded.trim().is_empty() {
                    append_text(&mut nodes, &stack, &decoded);
                }
            },
            Event::CData(cdata) => {
                if skipping == 0 {
                    append_text(&mut nodes, &stack, cdata.into_inner().as_ref());
                }
            },
            Event::GeneralRef(reference) => {
                if skipping > 0 {
                    continue;
                }
                if let Some(decoded) = decode_general_ref(reference.as_ref()) {
                    append_text(&mut nodes, &stack, &decoded);
                }
            },
            Event::Comment(_) | Event::Decl(_) | Event::PI(_) | Event::DocType(_) => {},
            Event::Eof => break,
        }
    }

    if !root_seen {
        return Err(app_error(
            PARSE_EMPTY_INPUT,
            "document has no <svg> root element",
            Some(json!({ "line": 1, "column": 1 })),
        ));
    }

    Ok(FlatAst {
        nodes,
        root_ids,
        diagnostics,
        security: SecurityReport { stripped, warnings },
    })
}

/// Default parse options: no policy stripping, unlimited node budget.
#[must_use]
pub fn default_parse_options() -> ParseOptions {
    ParseOptions {
        strip_external: false,
        strip_scripts: false,
        max_nodes: None,
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    const SIMPLE: &str = r#"<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">
  <g id="layer">
    <rect x="1" y="2" width="3" height="4"/>
  </g>
  <text>Hello &amp; bye</text>
</svg>"#;

    #[test]
    fn parses_node_tree_and_parent_links() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes.len(), 4);
        assert_eq!(ast.root_ids, vec![1]);
        assert_eq!(ast.nodes[0].kind, "svg");
        assert_eq!(ast.nodes[0].children, vec![2, 4]);
        assert_eq!(ast.nodes[1].parent, 1);
        assert_eq!(ast.nodes[2].parent, 2);
        assert_eq!(ast.nodes[3].parent, 1);
        assert!(ast.security.stripped.is_empty());
        assert!(ast.diagnostics.is_empty());
    }

    #[test]
    fn preserves_attribute_order_and_camel_case() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        let attrs = &ast.nodes[0].attrs;
        let names: Vec<&str> = attrs.iter().map(|(key, _)| key.as_str()).collect();
        assert_eq!(names, vec!["xmlns", "viewBox"]);
        assert!(names.contains(&"viewBox"));
        assert!(!names.contains(&"viewbox"));
        assert_eq!(attrs[1].1, "0 0 10 10");
    }

    #[test]
    fn xlink_href_is_normalised_to_href() {
        // `<a>` is not on the deny list: a `<use>` here would be stripped by the security policy
        // and leave no attribute pair to inspect.
        let svg = "<svg xmlns:xlink=\"http://www.w3.org/1999/xlink\"><a xlink:href=\"#a\" href=\"#b\"/></svg>";
        let ast = parse_svg_bytes(svg.as_bytes(), &default_parse_options()).unwrap();
        let attrs = &ast.nodes[1].attrs;
        let names: Vec<&str> = attrs.iter().map(|(key, _)| key.as_str()).collect();
        // quick-xml filters the xmlns:* declaration out of `Attributes`; both href spellings
        // are normalised to the local name `href` (ADR 0003).
        assert_eq!(names, vec!["href", "href"]);
    }

    #[test]
    fn collects_text_with_entity_decoding() {
        let ast = parse_svg_bytes(SIMPLE.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes[3].text.as_deref(), Some("Hello & bye"));
    }

    #[test]
    fn invalid_xml_returns_structured_error_not_panic() {
        let error = parse_svg_bytes(b"<svg><rect></svg>", &default_parse_options()).unwrap_err();
        assert_eq!(error.code, PARSE_INVALID_XML);
        let detail = error.detail.expect("detail is present");
        assert!(detail.get("line").is_some());
        assert!(detail.get("column").is_some());
    }

    #[test]
    fn empty_and_non_svg_root_have_distinct_codes() {
        let empty = parse_svg_bytes(b"  \n ", &default_parse_options()).unwrap_err();
        assert_eq!(empty.code, PARSE_EMPTY_INPUT);
        let other = parse_svg_bytes(b"<html/>", &default_parse_options()).unwrap_err();
        assert_eq!(other.code, PARSE_NOT_SVG);
    }
    #[test]
    fn unknown_elements_are_kept_as_other() {
        // `foreignObject` is on the deny list and would be stripped; `<desc>`/`title` exercise
        // the same "unknown tag stays lossless" behaviour without a policy interaction.
        let svg = "<svg><linearGradient id=\"g\"/><desc><title/></desc></svg>";
        let ast = parse_svg_bytes(svg.as_bytes(), &default_parse_options()).unwrap();
        assert_eq!(ast.nodes.len(), 4);
        assert_eq!(ast.nodes[1].kind, "lineargradient");
        assert_eq!(ast.nodes[2].kind, "desc");
        assert_eq!(ast.nodes[3].kind, "title");
        for node in ast.nodes.iter().skip(1) {
            assert_eq!(node.node_kind(), crate::flat_ast::NodeKind::Other);
        }
        assert!(ast.diagnostics.is_empty());
    }

    #[test]
    fn max_nodes_is_enforced() {
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: false,
            max_nodes: Some(2),
        };
        let error = parse_svg_bytes(SIMPLE.as_bytes(), &opts).unwrap_err();
        assert_eq!(error.code, PARSE_TOO_LARGE);
        let detail = error.detail.as_ref().expect("detail is present");
        assert_eq!(detail["maxNodes"], serde_json::json!(2));
    }

    #[test]
    fn parse_svg_bytes_strips_scripts_and_reports_them() {
        let svg = "<svg><script>alert(1)</script><rect width=\"10\" height=\"10\"/></svg>";
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: true,
            max_nodes: None,
        };
        let ast = parse_svg_bytes(svg.as_bytes(), &opts).unwrap();
        assert_eq!(ast.nodes.len(), 2); // svg + rect; script subtree removed
        assert_eq!(ast.nodes[1].kind, "rect");
        assert_eq!(ast.security.stripped.len(), 1);
        assert_eq!(ast.security.stripped[0].what, "script");
        assert_eq!(ast.security.stripped[0].reason, "forbidden-element");
        assert_eq!(ast.security.warnings.len(), 1);
        assert!(ast.diagnostics.is_empty());
    }

    #[test]
    fn parse_svg_bytes_warns_instead_of_stripping_when_policy_off() {
        let svg = "<svg><script>alert(1)</script></svg>";
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: false,
            max_nodes: None,
        };
        let ast = parse_svg_bytes(svg.as_bytes(), &opts).unwrap();
        assert_eq!(ast.nodes.len(), 2);
        assert_eq!(ast.nodes[1].kind, "script");
        assert!(ast.security.stripped.is_empty());
        assert_eq!(ast.diagnostics.len(), 1);
        assert_eq!(ast.diagnostics[0].code, "forbidden-element");
        assert_eq!(ast.security.warnings.len(), 1);
    }

    #[test]
    fn parse_svg_bytes_strips_event_handlers_and_script_urls() {
        let svg = "<svg><a onclick=\"evil()\" width=\"10\" href=\"javascript:evil()\"/></svg>";
        let opts = ParseOptions {
            strip_external: false,
            strip_scripts: true,
            max_nodes: None,
        };
        let ast = parse_svg_bytes(svg.as_bytes(), &opts).unwrap();
        let attrs = &ast.nodes[1].attrs;
        assert!(attrs.iter().all(|(key, _)| key != "onclick"));
        assert!(attrs
            .iter()
            .all(|(_, value)| !value.contains("javascript:")));
        assert_eq!(ast.security.stripped.len(), 2);
    }

    #[test]
    fn parse_svg_bytes_strips_external_reference_when_enabled() {
        let svg = "<svg><a href=\"https://example.com/x.png\" width=\"10\" height=\"10\"/></svg>";
        let opts = ParseOptions {
            strip_external: true,
            strip_scripts: false,
            max_nodes: None,
        };
        let ast = parse_svg_bytes(svg.as_bytes(), &opts).unwrap();
        assert!(ast.nodes[1].attrs.iter().all(|(key, _)| key != "href"));
        assert_eq!(ast.security.stripped.len(), 1);
        assert_eq!(ast.security.stripped[0].reason, "external-reference");
    }
}
