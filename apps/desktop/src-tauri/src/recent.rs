//! Recent-file list persistence.
//!
//! The list is stored as a small JSON document in the platform app-data directory rather than in
//! the webview's `localStorage`, for two reasons: the menu bar is built in Rust and needs the list
//! before the webview has loaded, and app-data survives a webview cache clear, which is exactly
//! when a user most wants their history back.
//!
//! Everything here is written to be testable without a Tauri app handle: [`push_recent`] and
//! [`load_from`] / [`save_to`] take plain paths and plain vectors.

use std::fs;
use std::io;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Maximum number of entries kept. The menu is a convenience, not a history browser.
pub const MAX_RECENT: usize = 10;

/// File name of the store inside the app-data directory.
pub const RECENT_FILE: &str = "recent-files.json";

/// On-disk shape of the recent-files store.
///
/// `version` exists so that a future change to the layout can be detected instead of silently
/// misinterpreted. A file with an unknown version is treated as empty rather than migrated, since
/// the only cost is a lost convenience list.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct RecentFiles {
    /// Layout version. Currently always [`RECENT_VERSION`].
    pub version: u32,
    /// Paths, most recent first.
    pub paths: Vec<String>,
}

/// Current on-disk layout version.
pub const RECENT_VERSION: u32 = 1;

impl RecentFiles {
    /// An empty store.
    #[must_use]
    pub fn empty() -> Self {
        Self {
            version: RECENT_VERSION,
            paths: Vec::new(),
        }
    }
}

impl Default for RecentFiles {
    fn default() -> Self {
        Self::empty()
    }
}

/// Insert `path` at the front of `paths`, de-duplicating and truncating.
///
/// De-duplication is case-insensitive on Windows and macOS and case-sensitive elsewhere, because
/// `C:\Fig\A.svg` and `C:\fig\a.svg` are the same file there but `~/Fig/a.svg` and `~/fig/a.svg`
/// are not on Linux. Comparing `file_name` case-sensitively everywhere would produce the visible
/// bug of a file appearing twice in the menu; being too aggressive would only ever *hide* a
/// duplicate, which is the failure mode we prefer.
///
/// Returns `true` when the list changed, so the caller can skip rebuilding the menu.
pub fn push_recent(paths: &mut Vec<String>, path: &str) -> bool {
    let candidate = path.trim();
    if candidate.is_empty() {
        return false;
    }
    let before = paths.clone();

    let same_file = |other: &str| -> bool {
        if cfg!(any(windows, target_os = "macos")) {
            other.eq_ignore_ascii_case(candidate)
        } else {
            other == candidate
        }
    };

    paths.retain(|existing| !same_file(existing));
    paths.insert(0, candidate.to_string());
    paths.truncate(MAX_RECENT);
    *paths != before
}

/// Remove entries that no longer exist on disk.
///
/// Called when the menu is rebuilt, so a deleted file stops being offered. Paths that cannot be
/// stat'ed for reasons other than absence (a disconnected network share, a permission error) are
/// kept: hiding a file because a drive is temporarily unavailable is worse than showing a dead
/// entry once.
#[must_use]
pub fn prune_missing(paths: Vec<String>) -> Vec<String> {
    paths
        .into_iter()
        .filter(|path| match fs::metadata(path) {
            Ok(_) => true,
            Err(error) => error.kind() != io::ErrorKind::NotFound,
        })
        .collect()
}

/// Path of the store inside `app_data_dir`.
#[must_use]
pub fn store_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(RECENT_FILE)
}

/// Read the store from `path`, treating every failure as "no recent files".
///
/// This is deliberate: the recent list is a convenience, and a corrupt JSON file must never stop
/// the editor from starting. The caller cannot distinguish "absent" from "unreadable", and does
/// not need to — the next save overwrites it.
#[must_use]
pub fn load_from(path: &Path) -> RecentFiles {
    let Ok(text) = fs::read_to_string(path) else {
        return RecentFiles::empty();
    };
    let Ok(parsed) = serde_json::from_str::<RecentFiles>(&text) else {
        return RecentFiles::empty();
    };
    if parsed.version != RECENT_VERSION {
        return RecentFiles::empty();
    }
    let mut paths = parsed.paths;
    paths.truncate(MAX_RECENT);
    RecentFiles {
        version: RECENT_VERSION,
        paths,
    }
}

/// Write `files` to `path`, creating the parent directory when needed.
///
/// # Errors
///
/// Propagates filesystem errors; the caller decides whether a failed write is worth surfacing.
pub fn save_to(path: &Path, files: &RecentFiles) -> io::Result<()> {
    if let Some(parent) = path.parent() {
        fs::create_dir_all(parent)?;
    }
    let text = serde_json::to_string_pretty(files).map_err(io::Error::other)?;
    fs::write(path, format!("{text}\n"))
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn push_inserts_at_front_and_skips_blank() {
        let mut paths = Vec::new();
        assert!(push_recent(&mut paths, "/a.svg"));
        assert!(push_recent(&mut paths, "/b.svg"));
        assert_eq!(paths, vec!["/b.svg".to_string(), "/a.svg".to_string()]);
        assert!(!push_recent(&mut paths, "   "));
        assert_eq!(paths.len(), 2);
    }

    #[test]
    fn push_moves_existing_entry_to_front_without_duplicating() {
        // The entry exists but is not first: pushing it must reorder, which counts as a change.
        let mut paths = vec!["/b.svg".to_string(), "/a.svg".to_string()];
        assert!(push_recent(&mut paths, "/a.svg"));
        assert_eq!(paths, vec!["/a.svg".to_string(), "/b.svg".to_string()]);
    }

    #[test]
    fn push_truncates_to_max_recent() {
        let mut paths = Vec::new();
        for index in 0..(MAX_RECENT + 5) {
            push_recent(&mut paths, &format!("/f{index}.svg"));
        }
        assert_eq!(paths.len(), MAX_RECENT);
        assert_eq!(paths.first().map(String::as_str), Some("/f14.svg"));
        assert_eq!(paths.last().map(String::as_str), Some("/f5.svg"));
    }

    #[test]
    fn push_reports_no_change_when_path_is_already_first() {
        let mut paths = vec!["/a.svg".to_string()];
        assert!(!push_recent(&mut paths, "/a.svg"));
    }

    #[test]
    fn rounds_trip_through_disk() {
        let dir = std::env::temp_dir().join(format!("stackits-recent-{}", std::process::id()));
        let path = store_path(&dir);
        let files = RecentFiles {
            version: RECENT_VERSION,
            paths: vec!["/x.svg".to_string(), "/y.stackits".to_string()],
        };
        save_to(&path, &files).unwrap();
        assert_eq!(load_from(&path), files);
        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn load_treats_missing_and_corrupt_files_as_empty() {
        let dir = std::env::temp_dir().join(format!("stackits-recent-bad-{}", std::process::id()));
        let path = store_path(&dir);
        assert_eq!(load_from(&path), RecentFiles::empty());

        fs::create_dir_all(&dir).unwrap();
        fs::write(&path, "{not json").unwrap();
        assert_eq!(load_from(&path), RecentFiles::empty());

        // A future layout must not be read as if it were the current one.
        fs::write(&path, r#"{"version": 99, "paths": ["/a.svg"]}"#).unwrap();
        assert_eq!(load_from(&path), RecentFiles::empty());

        fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn prune_drops_only_absent_paths() {
        let dir = std::env::temp_dir().join(format!("stackits-prune-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let present = dir.join("present.svg");
        fs::write(&present, "<svg/>").unwrap();
        let missing = dir.join("missing.svg");

        let kept = prune_missing(vec![
            present.to_string_lossy().into_owned(),
            missing.to_string_lossy().into_owned(),
        ]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept.first().map(String::as_str), present.to_str());

        fs::remove_dir_all(&dir).unwrap();
    }
}
