//! File-dialog plumbing: extension policy and path validation.
//!
//! The dialog itself is opened from [`crate::commands`]; everything that can be decided without a
//! running dialog lives here so it can be unit-tested: which extensions are acceptable for which
//! action, how an OS-supplied path is normalised, and how a *missing* path is reported.
//!
//! The last point is 防错自检 C for this story. A path arriving from a dialog can be `None`
//! (user cancelled), an empty string (some platforms return `""` for an unnamed save), a path whose
//! parent does not exist (save into a deleted folder), or a path with the wrong extension. Each is
//! a distinct error with its own message; none of them may be reported as success.

use std::path::{Path, PathBuf};

use stackits_parser::contracts::AppError;
use stackits_parser::error_codes::{IPC_INVALID_ARG, PROJECT_CORRUPT};

use crate::errors::app_error;

/// Extensions accepted by "Open".
pub const OPEN_EXTENSIONS: [&str; 2] = ["svg", "stackits"];

/// Extension written by "Save".
///
/// `.stackits` is the project container. Saving a bare `.svg` is a later export feature, not a
/// document save, so it is deliberately absent here.
pub const SAVE_EXTENSION: &str = "stackits";

/// Dialog filter for "Open".
///
/// One filter with both extensions is deliberate: separate "SVG" and "Stackits" filters make the
/// user choose a category before they can see their file, and the two are routinely confused.
#[must_use]
pub fn open_filter() -> (&'static str, Vec<&'static str>) {
    ("Figures", OPEN_EXTENSIONS.to_vec())
}

/// Dialog filter for "Save As".
#[must_use]
pub fn save_filter() -> (&'static str, Vec<&'static str>) {
    ("Stackits project", vec![SAVE_EXTENSION])
}

/// Lower-cased extension of `path`, or `None` when it has none.
#[must_use]
pub fn extension_of(path: &str) -> Option<String> {
    Path::new(path)
        .extension()
        .and_then(|extension| extension.to_str())
        .map(str::to_ascii_lowercase)
}

/// True when `path` is acceptable input for "Open".
#[must_use]
pub fn is_openable(path: &str) -> bool {
    extension_of(path).is_some_and(|extension| OPEN_EXTENSIONS.contains(&extension.as_str()))
}

/// Return `path` with the save extension appended when it has none.
///
/// A path that already ends in `.stackits` is returned unchanged, and so is a path with a
/// *different* extension: rewriting `figure.svg` to `figure.svg.stackits` because the user typed a
/// name the dialog did not expect is worse than honouring what they typed, and the filter already
/// makes the intended extension the default.
#[must_use]
pub fn with_save_extension(path: &str) -> PathBuf {
    let candidate = Path::new(path);
    match candidate.extension() {
        None => candidate.with_extension(SAVE_EXTENSION),
        Some(_) => candidate.to_path_buf(),
    }
}

/// Validate a path that came back from an "open" dialog.
///
/// # Errors
///
/// * [`ErrorCode::IpcInvalidArg`] when the dialog returned nothing (cancelled) or a blank string.
/// * [`ErrorCode::IpcInvalidArg`] when the extension is not one of [`OPEN_EXTENSIONS`].
/// * [`ErrorCode::ProjectCorrupt`] when the file is absent — the user picked it from a list, so its
///   disappearance is a real condition worth a distinct code rather than a generic failure.
pub fn validate_open_path(path: Option<String>) -> Result<PathBuf, AppError> {
    let raw = path.ok_or_else(|| cancelled_error("open"))?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(blank_path_error("open"));
    }
    if !is_openable(trimmed) {
        return Err(unsupported_extension_error(trimmed));
    }
    let normalised = PathBuf::from(trimmed);
    if !normalised.is_file() {
        return Err(app_error(
            PROJECT_CORRUPT,
            format!("The file does not exist: {}", normalised.display()),
        ));
    }
    Ok(normalised)
}

/// Validate a path that came back from a "save" dialog.
///
/// # Errors
///
/// * [`ErrorCode::IpcInvalidArg`] when the dialog was cancelled or returned a blank name.
/// * [`ErrorCode::IpcInvalidArg`] when the parent directory does not exist, because the write would
///   otherwise fail later with a message the user cannot act on.
pub fn validate_save_path(path: Option<String>) -> Result<PathBuf, AppError> {
    let raw = path.ok_or_else(|| cancelled_error("save"))?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(blank_path_error("save"));
    }
    let with_extension = with_save_extension(trimmed);
    match with_extension.parent() {
        Some(parent) if parent.as_os_str().is_empty() || parent.is_dir() => Ok(with_extension),
        Some(parent) => Err(app_error(
            IPC_INVALID_ARG,
            format!("The folder does not exist: {}", parent.display()),
        )),
        None => Err(app_error(
            IPC_INVALID_ARG,
            format!("The path has no folder: {trimmed}"),
        )),
    }
}

/// Normalise a path handed to us by the OS or by the frontend for the recent list.
///
/// Returns `None` for blank input rather than a `PathBuf` of `""`, so callers cannot accidentally
/// push an empty entry.
#[must_use]
pub fn normalise_for_recent(path: &str) -> Option<String> {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return None;
    }
    Some(trimmed.to_string())
}

fn cancelled_error(action: &str) -> AppError {
    app_error(IPC_INVALID_ARG, format!("No {action} path was selected"))
}

fn blank_path_error(action: &str) -> AppError {
    app_error(
        IPC_INVALID_ARG,
        format!("The {action} dialog returned an empty path"),
    )
}

fn unsupported_extension_error(path: &str) -> AppError {
    app_error(
        IPC_INVALID_ARG,
        format!("Only .svg and .stackits files can be opened: {path}"),
    )
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn extension_is_lower_cased() {
        assert_eq!(extension_of("/a/B.SVG"), Some("svg".to_string()));
        assert_eq!(extension_of("/a/no-extension"), None);
        assert_eq!(extension_of(".hidden"), None);
    }

    #[test]
    fn openable_accepts_only_known_extensions() {
        assert!(is_openable("/a/figure.svg"));
        assert!(is_openable("/a/figure.STACKITS"));
        assert!(!is_openable("/a/figure.png"));
        assert!(!is_openable("/a/figure"));
    }

    #[test]
    fn save_extension_is_added_only_when_absent() {
        assert_eq!(
            with_save_extension("/a/figure"),
            PathBuf::from("/a/figure.stackits")
        );
        assert_eq!(
            with_save_extension("/a/figure.stackits"),
            PathBuf::from("/a/figure.stackits")
        );
        // A typed extension wins over the default; see the doc comment for why.
        assert_eq!(
            with_save_extension("/a/figure.svg"),
            PathBuf::from("/a/figure.svg")
        );
    }

    /// 防错自检 C: a missing selection, a blank string and a bad extension are three different
    /// errors, and none of them may be mistaken for success.
    #[test]
    fn open_rejects_missing_blank_and_unknown_paths() {
        let cancelled = validate_open_path(None).unwrap_err();
        assert_eq!(cancelled.code, IPC_INVALID_ARG);
        assert!(cancelled.message.contains("No open path"));

        let blank = validate_open_path(Some("   ".to_string())).unwrap_err();
        assert_eq!(blank.code, IPC_INVALID_ARG);
        assert!(blank.message.contains("empty path"));

        let wrong = validate_open_path(Some("/a/figure.png".to_string())).unwrap_err();
        assert!(wrong.message.contains("Only .svg and .stackits"));
    }

    #[test]
    fn open_reports_a_missing_file_with_its_own_code() {
        let missing = validate_open_path(Some("/definitely/not/here.svg".to_string())).unwrap_err();
        assert_eq!(missing.code, PROJECT_CORRUPT);
        assert!(missing.message.contains("does not exist"));
    }

    #[test]
    fn open_accepts_an_existing_file() {
        let dir = std::env::temp_dir().join(format!("stackits-open-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = dir.join("figure.svg");
        std::fs::write(&file, "<svg/>").unwrap();

        let accepted = validate_open_path(Some(file.to_string_lossy().into_owned())).unwrap();
        assert_eq!(accepted, file);

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn save_rejects_missing_and_blank_paths() {
        assert_eq!(validate_save_path(None).unwrap_err().code, IPC_INVALID_ARG);
        assert_eq!(
            validate_save_path(Some(String::new())).unwrap_err().code,
            IPC_INVALID_ARG
        );
    }

    #[test]
    fn save_rejects_a_folder_that_does_not_exist() {
        let error = validate_save_path(Some("/no/such/folder/figure".to_string())).unwrap_err();
        assert_eq!(error.code, IPC_INVALID_ARG);
        assert!(error.message.contains("does not exist"));
    }

    #[test]
    fn save_accepts_a_name_in_an_existing_folder() {
        let dir = std::env::temp_dir().join(format!("stackits-save-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let target = dir.join("figure").to_string_lossy().into_owned();

        let resolved = validate_save_path(Some(target)).unwrap();
        assert_eq!(resolved, dir.join("figure.stackits"));

        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn normalise_for_recent_drops_blank_input() {
        assert_eq!(normalise_for_recent("  "), None);
        assert_eq!(normalise_for_recent(" /a.svg "), Some("/a.svg".to_string()));
    }
}
