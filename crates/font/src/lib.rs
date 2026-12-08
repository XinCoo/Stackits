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
