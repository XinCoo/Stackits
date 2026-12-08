//! Recent-file list: pure list policy + a small persistence seam.
//!
//! Two concerns are deliberately separated:
//!
//! * the **policy** (deduplicate, cap at [`MAX_RECENT`], drop missing files) is plain data and is
//!   unit-tested without a Tauri runtime;
//! * the **storage** is behind [`RecentPersistence`], with [`MemoryStore`] for tests and
//!   [`PluginStore`] for the running app. `tauri-plugin-store` owns the on-disk JSON file under the
//!   app-data directory, so no `fs::write` appears in this crate any more.
//!
//! The store key is `"recent-files"` and the value is a [`RecentFiles`] document (`version` + paths).
//! A corrupt or unknown-version value is treated as an empty list rather than failing startup: the
//! recent list is a convenience, never a reason the editor cannot open.

use std::io;

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager, Runtime};
use tauri_plugin_store::StoreExt;

use crate::errors::{app_error, error_codes};
use stackits_parser::contracts::AppError;

/// Maximum number of entries kept. The menu is a convenience, not a history browser.
pub const MAX_RECENT: usize = 10;

/// Store key holding [`RecentFiles`] inside the `tauri-plugin-store` document.
pub const STORE_KEY: &str = "recent-files";

/// Store file name, resolved by the plugin under the app-data directory.
pub const STORE_FILE: &str = "stackits.json";

/// On-disk shape of the recent-files value.
///
/// `version` exists so that a future change to the layout can be detected instead of silently
/// misinterpreted. An unknown version is treated as empty rather than migrated, since the only cost
/// is a lost convenience list.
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
        .filter(|path| match std::fs::metadata(path) {
            Ok(_) => true,
            Err(error) => error.kind() != io::ErrorKind::NotFound,
        })
        .collect()
}

/// Decode a plugin-store value into [`RecentFiles`].
///
/// Missing keys, malformed JSON values and unknown versions all mean "no recent files", so a
/// corrupted preference file can never block startup.
#[must_use]
pub fn decode_value(value: Option<serde_json::Value>) -> RecentFiles {
    let Some(value) = value else {
        return RecentFiles::empty();
    };
    let Ok(mut parsed) = serde_json::from_value::<RecentFiles>(value) else {
        return RecentFiles::empty();
    };
    if parsed.version != RECENT_VERSION {
        return RecentFiles::empty();
    }
    parsed.paths.truncate(MAX_RECENT);
    RecentFiles {
        version: RECENT_VERSION,
        paths: parsed.paths,
    }
}

/// Persistence seam for the recent-file list.
///
/// The trait exists so [`crate::state::AppState`] can be unit-tested without a running Tauri app:
/// [`MemoryStore`] implements it in tests, [`PluginStore`] in production.
pub trait RecentPersistence {
    /// Load the stored list.
    ///
    /// # Errors
    ///
    /// Returns an [`AppError`] when the backing store cannot be read or opened.
    fn load(&self) -> Result<RecentFiles, AppError>;
    /// Persist the list.
    ///
    /// # Errors
    ///
    /// Returns an [`AppError`] with `PROJECT_INTEGRITY` when the write fails.
    fn save(&self, files: &RecentFiles) -> Result<(), AppError>;
}

/// In-memory implementation used by unit tests.
#[derive(Debug, Default)]
pub struct MemoryStore {
    /// Current value, held behind a mutex so `&self` is enough for the trait.
    value: std::sync::Mutex<Option<serde_json::Value>>,
}

impl MemoryStore {
    /// Create a store preloaded with a value (useful for corrupt-data tests).
    #[must_use]
    pub fn with_value(value: Option<serde_json::Value>) -> Self {
        Self {
            value: std::sync::Mutex::new(value),
        }
    }
}

impl RecentPersistence for MemoryStore {
    fn load(&self) -> Result<RecentFiles, AppError> {
        let guard = self.value.lock().map_err(|_| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                "The in-memory recent store is poisoned",
            )
        })?;
        Ok(decode_value(guard.clone()))
    }

    fn save(&self, files: &RecentFiles) -> Result<(), AppError> {
        let encoded = serde_json::to_value(files).map_err(|error| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                format!("The recent-file list could not be encoded: {error}"),
            )
        })?;
        let mut guard = self.value.lock().map_err(|_| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                "The in-memory recent store is poisoned",
            )
        })?;
        *guard = Some(encoded);
        Ok(())
    }
}

/// Production implementation backed by `tauri-plugin-store`.
pub struct PluginStore<R: Runtime> {
    /// Handle used to open the store; cloned from the app on every access.
    app: AppHandle<R>,
}

impl<R: Runtime> PluginStore<R> {
    /// Create a store wrapper from an app handle.
    #[must_use]
    pub fn new(app: AppHandle<R>) -> Self {
        Self { app }
    }
}

impl<R: Runtime> RecentPersistence for PluginStore<R> {
    fn load(&self) -> Result<RecentFiles, AppError> {
        let store = self.app.store(STORE_FILE).map_err(|error| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                format!("The recent-file store could not be opened: {error}"),
            )
        })?;
        Ok(decode_value(store.get(STORE_KEY)))
    }

    fn save(&self, files: &RecentFiles) -> Result<(), AppError> {
        let encoded = serde_json::to_value(files).map_err(|error| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                format!("The recent-file list could not be encoded: {error}"),
            )
        })?;
        let store = self.app.store(STORE_FILE).map_err(|error| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                format!("The recent-file store could not be opened: {error}"),
            )
        })?;
        store.set(STORE_KEY, encoded);
        store.save().map_err(|error| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                format!("The recent-file list could not be saved: {error}"),
            )
        })
    }
}

/// Build a plugin-backed store in the app-data directory, creating the data dir if needed.
///
/// Returns an [`AppError`] when the app-data directory cannot be created.
pub fn plugin_store<R: Runtime>(app: &AppHandle<R>) -> Result<PluginStore<R>, AppError> {
    let data_dir = app
        .path()
        .app_data_dir()
        .unwrap_or_else(|_| std::env::temp_dir().join("stackits"));
    std::fs::create_dir_all(&data_dir).map_err(|error| {
        app_error(
            error_codes::PROJECT_INTEGRITY,
            format!("Could not create {}: {error}", data_dir.display()),
        )
    })?;
    Ok(PluginStore::new(app.clone()))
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
    fn decode_value_handles_missing_corrupt_and_unknown_versions() {
        assert_eq!(decode_value(None), RecentFiles::empty());
        assert_eq!(
            decode_value(Some(serde_json::json!({"version": 1, "paths": ["/a.svg"]}))),
            RecentFiles {
                version: 1,
                paths: vec!["/a.svg".to_string()],
            }
        );
        assert_eq!(
            decode_value(Some(
                serde_json::json!({"version": 99, "paths": ["/a.svg"]})
            )),
            RecentFiles::empty()
        );
        assert_eq!(
            decode_value(Some(serde_json::json!({"unexpected": true}))),
            RecentFiles::empty()
        );
    }

    #[test]
    fn memory_store_round_trips() {
        let store = MemoryStore::default();
        let files = RecentFiles {
            version: RECENT_VERSION,
            paths: vec!["/x.svg".to_string(), "/y.stackits".to_string()],
        };
        store.save(&files).unwrap();
        assert_eq!(store.load().unwrap(), files);
    }

    #[test]
    fn prune_drops_only_absent_paths() {
        let dir = std::env::temp_dir().join(format!("stackits-prune-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let present = dir.join("present.svg");
        std::fs::write(&present, "<svg/>").unwrap();
        let missing = dir.join("missing.svg");

        let kept = prune_missing(vec![
            present.to_string_lossy().into_owned(),
            missing.to_string_lossy().into_owned(),
        ]);
        assert_eq!(kept.len(), 1);
        assert_eq!(kept.first().map(String::as_str), present.to_str());

        std::fs::remove_dir_all(&dir).unwrap();
    }
}
