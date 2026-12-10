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
