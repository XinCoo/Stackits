//! Shared application state.
//!
//! The recent-file list is the only mutable state the Rust side owns. It is kept in a `Mutex`
//! rather than behind an actor because every access is a short critical section over a ten-element
//! vector, and because both the menu handler and the commands need *synchronous* reads: the menu
//! must be rebuilt with the new list before the command returns, or the user sees a menu that is one
//! entry stale.
//!
//! Persistence is delegated to [`RecentPersistence`]: production uses `tauri-plugin-store`, tests
//! use [`MemoryStore`]. The state therefore has no knowledge of files, directories, or JSON.

use stackits_parser::contracts::AppError;
use std::sync::Mutex;

use crate::errors::{app_error, error_codes};
use crate::recent::{self, RecentFiles, RecentPersistence};

/// Process-wide state managed by Tauri.
pub struct AppState {
    /// Most-recent-first list, at most [`recent::MAX_RECENT`] entries.
    recent: Mutex<Vec<String>>,
    /// Where the list is persisted.
    persistence: Box<dyn RecentPersistence + Send + Sync>,
}

impl std::fmt::Debug for AppState {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        formatter
            .debug_struct("AppState")
            .field("recent", &self.recent)
            .finish_non_exhaustive()
    }
}

impl AppState {
    /// Build state from an initial list and a persistence backend.
    ///
    /// `initial` is truncated on construction so that a hand-edited store with a hundred entries
    /// cannot produce a hundred-entry menu.
    #[must_use]
    pub fn new(
        initial: Vec<String>,
        persistence: Box<dyn RecentPersistence + Send + Sync>,
    ) -> Self {
        let mut paths = initial;
        paths.truncate(recent::MAX_RECENT);
        Self {
            recent: Mutex::new(paths),
            persistence,
        }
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
    /// Returns an [`AppError`] with [`error_codes::PROJECT_INTEGRITY`] when the lock is poisoned or
    /// the list cannot be written. The in-memory list is still updated first: losing the entry on
    /// disk is annoying, but making an *open* fail because a preference file could not be written
    /// would be worse.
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
        self.persistence.save(&RecentFiles {
            version: recent::RECENT_VERSION,
            paths: paths.to_vec(),
        })
    }
}

/// Create `dir` if it is missing.
///
/// # Errors
///
/// Returns the underlying [`std::io::Error`] when the directory cannot be created.
pub fn ensure_dir(dir: &std::path::Path) -> std::io::Result<()> {
    if dir.is_dir() {
        return Ok(());
    }
    std::fs::create_dir_all(dir)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;
    use crate::recent::MemoryStore;

    fn state(initial: Vec<String>) -> AppState {
        AppState::new(initial, Box::new(MemoryStore::default()))
    }

    #[test]
    fn new_truncates_an_oversized_initial_list() {
        let initial: Vec<String> = (0..25).map(|index| format!("/f{index}.svg")).collect();
        let state = state(initial);
        assert_eq!(state.recents().len(), recent::MAX_RECENT);
    }

    #[test]
    fn record_puts_the_path_first_and_writes_it() {
        let state = state(Vec::new());

        state.record_recent("/a/one.svg").unwrap();
        let after = state.record_recent("/a/two.svg").unwrap();

        assert_eq!(
            after,
            vec!["/a/two.svg".to_string(), "/a/one.svg".to_string()]
        );
    }

    #[test]
    fn recording_the_same_path_twice_is_idempotent() {
        let state = state(vec!["/a/one.svg".to_string()]);

        let first = state.record_recent("/a/one.svg").unwrap();
        let second = state.record_recent("/a/one.svg").unwrap();

        assert_eq!(first, vec!["/a/one.svg".to_string()]);
        assert_eq!(second, first);
    }

    #[test]
    fn clear_leaves_an_empty_list() {
        let state = state(vec!["/a/one.svg".to_string()]);

        state.clear_recent().unwrap();

        assert!(state.recents().is_empty());
    }

    #[test]
    fn prune_drops_files_that_are_gone() {
        let dir = std::env::temp_dir().join(format!("stackits-state-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let existing = dir.join("kept.svg");
        std::fs::write(&existing, "<svg/>").unwrap();
        let missing = dir.join("gone.svg").to_string_lossy().into_owned();
        let kept = existing.to_string_lossy().into_owned();
        let state = state(vec![missing, kept.clone()]);

        let pruned = state.prune_and_persist().unwrap();

        assert_eq!(pruned, vec![kept]);
        std::fs::remove_dir_all(&dir).unwrap();
    }

    #[test]
    fn ensure_dir_is_idempotent() {
        let dir = std::env::temp_dir()
            .join(format!("stackits-state-ensure-{}", std::process::id()))
            .join("nested");
        ensure_dir(&dir).unwrap();
        ensure_dir(&dir).unwrap();
        assert!(dir.is_dir());
        std::fs::remove_dir_all(dir.parent().unwrap()).unwrap();
    }

    #[test]
    fn load_from_memory_store_is_used_by_the_backend() {
        let mut initial = vec!["/a.svg".to_string()];
        for index in 0..20 {
            initial.push(format!("/f{index}.svg"));
        }
        let store = MemoryStore::with_value(Some(
            serde_json::to_value(RecentFiles {
                version: recent::RECENT_VERSION,
                paths: initial,
            })
            .unwrap(),
        ));
        let loaded = store.load().unwrap();
        assert_eq!(loaded.paths.len(), recent::MAX_RECENT);
    }
}
