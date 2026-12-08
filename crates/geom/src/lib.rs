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
