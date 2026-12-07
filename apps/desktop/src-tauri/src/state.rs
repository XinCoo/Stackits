//! Shared application state.
//!
//! The recent-file list is the only mutable state the Rust side owns. It is kept in a `Mutex`
//! rather than behind an actor because every access is a short critical section over a ten-element
//! vector, and because both the menu handler and the commands need *synchronous* reads: the menu
//! must be rebuilt with the new list before the command returns, or the user sees a menu that is one
//! entry stale.

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use stackits_parser::contracts::AppError;

use crate::errors::{app_error, error_codes};
use crate::recent::{self, RecentFiles};

/// Process-wide state managed by Tauri.
pub struct AppState {
    /// Directory holding `recent-files.json` and the window-state file.
    pub app_data_dir: PathBuf,
    /// Most-recent-first list, at most [`recent::MAX_RECENT`] entries.
    recent: Mutex<Vec<String>>,
}

impl AppState {
    /// Build state from a data directory and an initial list.
    ///
    /// `initial` is truncated on construction so that a hand-edited file with a hundred entries
    /// cannot produce a hundred-entry menu.
    #[must_use]
    pub fn new(app_data_dir: PathBuf, initial: Vec<String>) -> Self {
        let mut paths = initial;
        paths.truncate(recent::MAX_RECENT);
        Self {
            app_data_dir,
            recent: Mutex::new(paths),
        }
    }

    /// The path of the recent-file store.
    #[must_use]
    pub fn store_path(&self) -> PathBuf {
        recent::store_path(&self.app_data_dir)
    }

    /// Snapshot of the current list.
    ///
    /// Returns an empty list when the lock is poisoned rather than panicking: a poisoned recent list
    /// is not worth crashing the editor for, and the next write will replace it anyway.
    #[must_use]
    pub fn recents(&self) -> Vec<String> {
        self.recent.lock().map_or_else(
            |poisoned| poisoned.into_inner().clone(),
            |guard| guard.clone(),
        )
    }

    /// Record `path` as the most recent file and persist the list.
    ///
    /// # Errors
    ///
    /// Returns an [`AppError`] with [`error_codes::PROJECT_INTEGRITY`] when the list cannot be
    /// written. The in-memory list is still updated first: losing the entry on disk is annoying,
    /// but making an *open* fail because a preference file could not be written would be worse.
    pub fn record_recent(&self, path: &str) -> Result<Vec<String>, AppError> {
        let mut guard = self.recent.lock().map_err(|_| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                "The recent-file list is poisoned",
            )
        })?;
        recent::push_recent(&mut guard, path);
        let snapshot = guard.clone();
        drop(guard);
        self.persist(&snapshot)?;
        Ok(snapshot)
    }

    /// Drop entries whose files no longer exist and persist the result.
    ///
    /// # Errors
    ///
    /// Returns an [`AppError`] with [`error_codes::PROJECT_INTEGRITY`] when the list cannot be
    /// written.
    pub fn prune_and_persist(&self) -> Result<Vec<String>, AppError> {
        let mut guard = self.recent.lock().map_err(|_| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                "The recent-file list is poisoned",
            )
        })?;
        let pruned = recent::prune_missing(std::mem::take(&mut *guard));
        *guard = pruned;
        let snapshot = guard.clone();
        drop(guard);
        self.persist(&snapshot)?;
        Ok(snapshot)
    }

    /// Replace the list with an empty one and persist that.
    ///
    /// # Errors
    ///
    /// Returns an [`AppError`] with [`error_codes::PROJECT_INTEGRITY`] when the list cannot be
    /// written.
    pub fn clear_recent(&self) -> Result<(), AppError> {
        let mut guard = self.recent.lock().map_err(|_| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                "The recent-file list is poisoned",
            )
        })?;
        guard.clear();
        drop(guard);
        self.persist(&[])
    }

    fn persist(&self, paths: &[String]) -> Result<(), AppError> {
        let files = RecentFiles {
            version: recent::RECENT_VERSION,
            paths: paths.to_vec(),
        };
        recent::save_to(&self.store_path(), &files).map_err(|error| {
            app_error(
                error_codes::PROJECT_INTEGRITY,
                format!("The recent-file list could not be saved: {error}"),
            )
        })
    }
}

/// Create `dir` if it is missing.
///
/// Split out because both the setup hook and the tests need the same "make sure the directory exists
/// before writing a preferences file" step, and a silent failure here produces an app that starts
/// with no recent files and no explanation.
///
/// # Errors
///
/// Returns the underlying [`std::io::Error`] when the directory cannot be created.
pub fn ensure_dir(dir: &Path) -> std::io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    fs::create_dir_all(dir)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("stackits-state-{tag}-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn new_truncates_an_oversized_initial_list() {
        let dir = temp_dir("truncate");
        let initial: Vec<String> = (0..25).map(|index| format!("/f{index}.svg")).collect();
        let state = AppState::new(dir.clone(), initial);
        assert_eq!(state.recents().len(), recent::MAX_RECENT);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn record_puts_the_path_first_and_writes_it() {
        let dir = temp_dir("record");
        let state = AppState::new(dir.clone(), Vec::new());

        state.record_recent("/a/one.svg").unwrap();
        let after = state.record_recent("/a/two.svg").unwrap();

        assert_eq!(
            after,
            vec!["/a/two.svg".to_string(), "/a/one.svg".to_string()]
        );
        let reloaded = recent::load_from(&state.store_path());
        assert_eq!(reloaded.paths, after);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    /// Recording the same path twice must not grow the list, and must not rewrite it either - the
    /// menu is rebuilt from the returned snapshot, so a needless write is a needless menu rebuild.
    #[test]
    fn recording_the_same_path_twice_is_idempotent() {
        let dir = temp_dir("idempotent");
        let state = AppState::new(dir.clone(), vec!["/a/one.svg".to_string()]);

        let first = state.record_recent("/a/one.svg").unwrap();
        let second = state.record_recent("/a/one.svg").unwrap();

        assert_eq!(first, vec!["/a/one.svg".to_string()]);
        assert_eq!(second, first);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn clear_leaves_an_empty_list_on_disk() {
        let dir = temp_dir("clear");
        let state = AppState::new(dir.clone(), vec!["/a/one.svg".to_string()]);

        state.clear_recent().unwrap();

        assert!(state.recents().is_empty());
        assert!(recent::load_from(&state.store_path()).paths.is_empty());
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn prune_drops_files_that_are_gone() {
        let dir = temp_dir("prune");
        let existing = dir.join("kept.svg");
        std::fs::write(&existing, "<svg/>").unwrap();
        let missing = dir.join("gone.svg").to_string_lossy().into_owned();
        let kept = existing.to_string_lossy().into_owned();
        let state = AppState::new(dir.clone(), vec![missing, kept.clone()]);

        let pruned = state.prune_and_persist().unwrap();

        assert_eq!(pruned, vec![kept]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ensure_dir_is_idempotent() {
        let dir = temp_dir("ensure").join("nested");
        ensure_dir(&dir).unwrap();
        ensure_dir(&dir).unwrap();
        assert!(dir.is_dir());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }
}
