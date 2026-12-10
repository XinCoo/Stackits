# Story S0-2.1 Tauri 2 初始化 — 完整交付文件

> 本文件由 `node scripts/bundle-story-s0-2-1.mjs` 从仓库实际文件生成，请勿手工编辑。
> crate 归属决策见 `docs/adr/0001-monorepo.md` 的 “Workspace membership (amended by S0-2.1)” 一节。

## 1. 应用 crate：清单与配置

### `apps/desktop/src-tauri/Cargo.toml`

```toml
[package]
name = "stackits-desktop"
version.workspace = true
edition.workspace = true
rust-version.workspace = true
license.workspace = true
publish.workspace = true
description = "Tauri 2 application shell for Stackits"

# `lib` + `bin` rather than a bare `main.rs`: the menu, the recent-files store and the path
# helpers are ordinary Rust that deserves unit tests, and integration tests can only reach a
# crate through its library target. `main.rs` stays a three-line shim.
[lib]
name = "stackits_desktop_lib"
crate-type = ["staticlib", "cdylib", "rlib"]

[[bin]]
name = "stackits-desktop"
path = "src/main.rs"

[build-dependencies]
tauri-build = { workspace = true }

[dependencies]
tauri = { workspace = true }
tauri-plugin-single-instance = { workspace = true }
tauri-plugin-dialog = { workspace = true }
tauri-plugin-fs = { workspace = true }
tauri-plugin-window-state = { workspace = true }
tauri-plugin-store = { workspace = true }
serde = { workspace = true }
serde_json = { workspace = true }
# S0-2.1: the app crate reuses the S0-1.3 contract types (architecture rule 12 - one error shape
# across the IPC boundary) and the frozen policy tables, so the parser is a dependency, not a copy.
stackits-parser = { workspace = true }
# S0-1.4: `geom_ping` / `font_ping` exist so the two new skeleton crates are proven callable from
# the host, not merely compiled. Both are MIT/Apache-2.0 (rule 10).
stackits-geom = { workspace = true }
stackits-font = { workspace = true }
# S0-2.2: the IPC substrate's Rust half needs the contract crate directly (it already reached the
# app through `stackits-parser`'s re-export) and the `tracing` facade for `source=rs` records.
stackits-contracts = { workspace = true }
tracing = { workspace = true }

[dev-dependencies]
# S0-1.4 (AC3): `tauri`'s `test` feature ships `MockRuntime`, which lets `tests/probes_ipc.rs` push
# a real `InvokeRequest` through the real dispatcher without opening a window. It is a
# dev-dependency so the feature never reaches the shipped binary.
tauri = { workspace = true, features = ["test"] }

[lints]
workspace = true
```

### `apps/desktop/src-tauri/build.rs`

```rust
//! Build script for the Stackits desktop shell.
//!
//! `tauri_build::build()` reads `tauri.conf.json`, embeds the icon set as a Windows resource,
//! generates the permission schemas referenced by `capabilities/main.json`, and writes the
//! `tauri::generate_context!` inputs. Without it the crate fails to link on Windows with a missing
//! `icon.ico` error and the capability schema path does not exist.

fn main() {
    tauri_build::build();
    embed_common_controls_manifest_in_test_binaries();
}

/// Embed the Common-Controls v6 side-by-side manifest into this crate's **test** binaries.
///
/// `tauri` imports `TaskDialogIndirect` from `comctl32.dll`. That export exists only in the
/// Common-Controls *v6* assembly, which Windows activates when the executable carries a manifest
/// requesting `Microsoft.Windows.Common-Controls` 6.0.0.0. `tauri_build::build()` embeds such a
/// manifest into the application binary, but nothing does the same for `target/debug/deps/*.exe`
/// test binaries, so every `cargo test` executable that touches `tauri` died during load with
/// STATUS_ENTRYPOINT_NOT_FOUND (0xC0000139) before `main` ran.
///
/// The linker directive is scoped to test targets, so the application binary keeps the manifest
/// its build script produced.
fn embed_common_controls_manifest_in_test_binaries() {
    let target_os = std::env::var("CARGO_CFG_TARGET_OS").unwrap_or_default();
    if target_os != "windows" {
        return;
    }

    let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/test-manifest.xml");
    println!("cargo:rerun-if-changed={}", manifest.display());
    println!("cargo:rustc-link-arg-tests=/MANIFEST:EMBED");
    println!(
        "cargo:rustc-link-arg-tests=/MANIFESTINPUT:{}",
        manifest.display()
    );
}
```

### `apps/desktop/src-tauri/tauri.conf.json`

```json
{
  "$schema": "https://schema.tauri.app/config/2",
  "productName": "Stackits",
  "version": "0.1.0",
  "identifier": "com.stackits.editor",
  "build": {
    "frontendDist": "../../ui/dist/web",
    "devUrl": "http://localhost:5183",
    "beforeDevCommand": "pnpm --filter @stackits/ui dev:web",
    "beforeBuildCommand": "pnpm -r build && pnpm --filter @stackits/ui build:web"
  },
  "app": {
    "windows": [
      {
        "label": "main",
        "title": "Stackits",
        "width": 1280,
        "height": 800,
        "minWidth": 960,
        "minHeight": 600,
        "resizable": true,
        "center": true
      }
    ],
    "security": {
      "csp": "default-src 'self'; img-src 'self' asset: http://asset.localhost data:; style-src 'self' 'unsafe-inline'; connect-src 'self' ipc: http://ipc.localhost"
    }
  },
  "bundle": {
    "active": true,
    "targets": "all",
    "icon": ["icons/32x32.png", "icons/128x128.png", "icons/icon.ico"],
    "category": "Productivity",
    "shortDescription": "Scientific figure editor for SVG",
    "longDescription": "Offline-first desktop SVG editor for scientific figures, with large-document performance and built-in journal conventions."
  }
}
```

### `apps/desktop/src-tauri/capabilities/main.json`

```json
{
  "$schema": "../gen/schemas/desktop-schema.json",
  "identifier": "main-capability",
  "description": "Permissions for the main Stackits editor window. The set is deliberately narrow: this story opens and saves files through the Rust dialog plugin (the user's own choice of path arrives as a trusted argument), so the webview needs no filesystem scope of its own beyond the app-specific directories.",
  "windows": ["main"],
  "permissions": [
    "core:default",
    "dialog:default",
    "fs:default",
    "store:default",
    {
      "identifier": "fs:scope",
      "allow": ["$APPDATA/**", "$APPLOCALDATA/**", "$APPCONFIG/**"],
      "deny": ["$APPLOCALDATA/EBWebView/**"]
    }
  ]
}
```

## 2. 应用 crate：入口与状态

### `apps/desktop/src-tauri/src/main.rs`

```rust
//! Binary entry point of the Stackits desktop shell.
//!
//! Everything of substance lives in the library target, because integration tests can only reach a
//! crate through its `lib`. This file is deliberately two lines of behaviour: call [`run`] and
//! report the failure if the platform refuses to start a window.
//!
//! `windows_subsystem = "windows"` is applied only to release builds: a debug build keeps the
//! console attached, which is where `eprintln!` diagnostics from the library show up on Windows.
//!
//! [`run`]: stackits_desktop_lib::run

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    if let Err(error) = stackits_desktop_lib::run() {
        eprintln!("Stackits failed to start: {error}");
        std::process::exit(1);
    }
}
```

### `apps/desktop/src-tauri/src/lib.rs`

```rust
//! Stackits desktop shell (S0-2.1).
//!
//! This crate owns everything the webview cannot: the native window, the menu bar, the file dialogs,
//! the recent-file list and the window geometry. It deliberately owns *no* document state — the
//! document model lives in TypeScript (`packages/shared-types`), and architecture rule 1 makes that
//! model the single source of truth. The shell's job is to hand paths and intentions to the frontend
//! and to keep the OS-level furniture in sync with them.
//!
//! Two structural choices are worth stating up front:
//!
//! * **The crate is a workspace member.** See `Cargo.toml` in this directory and ADR 0001's
//!   "Workspace membership" section: one lockfile, one `target/`, and `cargo clippy --workspace`
//!   covers the app crate too. It sits under `apps/` rather than `crates/` because it is an
//!   application, not one of the four reusable libraries.
//! * **Menu clicks are events, not commands.** [`commands::dispatch_menu_action`] emits
//!   [`events::MENU_EVENT`] and returns; only `Exit` acts in Rust. Anything else would need the
//!   document, and the document is on the other side of the IPC boundary.

pub mod commands;
pub mod errors;
pub mod events;
// S0-2.2: the IPC substrate. `ipc` holds the transport (codec, transfer plan, envelope commands);
// `logging` is the single owner of the log file both halves write to.
pub mod ipc;
pub mod logging;
pub mod menu;
pub mod paths;
pub mod recent;
pub mod state;
use tauri::{AppHandle, Manager, WindowEvent};
use tauri_plugin_window_state::{AppHandleExt, StateFlags, WindowExt};

use std::sync::Arc;

use crate::logging::{LogState, SharedSink};
use crate::menu::MenuAction;
use crate::recent::RecentPersistence;
use crate::state::AppState;
/// Identifier of the single application window, matching `tauri.conf.json`.
pub const MAIN_WINDOW_LABEL: &str = "main";

/// Flags handed to the window-state plugin.
///
/// `VISIBLE` is deliberately excluded. It is the one flag that can lock a user out: a window
/// remembered as hidden stays hidden on the next launch, with no way to bring it back from inside
/// the app. Position and size are restored; visibility is always decided by the OS.
const WINDOW_STATE_FLAGS: StateFlags = StateFlags::POSITION
    .union(StateFlags::SIZE)
    .union(StateFlags::MAXIMIZED)
    .union(StateFlags::FULLSCREEN)
    .union(StateFlags::DECORATIONS);

/// Load the recent list from the plugin store, dropping entries whose files are gone.
///
/// Pruning happens once at start-up rather than on every menu build: the list is a convenience, and
/// hitting the filesystem ten times to draw a menu is a cost paid on every menu rebuild. A store that
/// cannot be opened is reported below; it never blocks the launch.
fn load_recents(app: &AppHandle) -> AppState {
    let (stored, persistence): (
        recent::RecentFiles,
        Box<dyn recent::RecentPersistence + Send + Sync>,
    ) = match recent::plugin_store(app) {
        Ok(store) => {
            let loaded = store.load().unwrap_or_else(|error| {
                eprintln!("stackits: could not read the recent-file store: {error:?}");
                recent::RecentFiles::empty()
            });
            (loaded, Box::new(store))
        },
        Err(error) => {
            // The app-data directory cannot be created. Launch anyway with an in-memory list:
            // a broken preferences location must never keep the editor from opening.
            eprintln!("stackits: could not open the recent-file store: {error:?}");
            (
                recent::RecentFiles::empty(),
                Box::new(recent::MemoryStore::default()),
            )
        },
    };
    let pruned = recent::prune_missing(stored.paths);
    AppState::new(pruned, persistence)
}

/// Build and run the application.
///
/// # Errors
///
/// Returns the Tauri error when the runtime cannot be built — a missing `tauri.conf.json`, an
/// unreadable icon, or a webview that fails to initialise. These are packaging faults rather than
/// user conditions, so they abort the launch instead of showing a dialog.
pub fn run() -> tauri::Result<()> {
    let builder = tauri::Builder::default();

    // Single instance must be registered first: the plugin's own documentation says so, because it
    // takes over the run loop early to deliver the second invocation's arguments to the first.
    #[cfg(desktop)]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _argv, _cwd| {
        // 防错自检 (AC4): a second launch must *focus* the running window, not open another one.
        // `set_focus` alone is not enough on Windows when the window is minimised, so the helper
        // un-minimises first.
        crate::menu::focus_main_window(app);
    }));

    builder
        .plugin(
            tauri_plugin_window_state::Builder::default()
                .with_state_flags(WINDOW_STATE_FLAGS)
                .build(),
        )
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::default().build())
        .setup(|app| {
            // The store plugin is registered above, so `load_recents` can resolve AppData here.
            let handle = app.handle().clone();
            let state = load_recents(&handle);
            let recents = state.recents();
            app.manage(state);
            // S0-2.2: open the log file before anything else can log. A failure here must not
            // stop the launch - an offline-first editor has to open on a read-only disk - so the
            // error goes to stderr and the app continues with no file sink at all.
            let sink: Option<SharedSink> = match app.path().app_log_dir() {
                Ok(dir) => match crate::logging::LogSink::open(&dir) {
                    Ok(opened) => {
                        let shared = Arc::new(opened);
                        if let Err(error) = crate::logging::init_tracing(Arc::clone(&shared)) {
                            eprintln!(
                                "stackits: could not install the tracing subscriber: {error}"
                            );
                        }
                        Some(shared)
                    },
                    Err(error) => {
                        eprintln!(
                            "stackits: could not open the log file in {}: {error}",
                            dir.display()
                        );
                        None
                    },
                },
                Err(error) => {
                    eprintln!("stackits: could not resolve the app log directory: {error}");
                    None
                },
            };
            // Managed as `Option<SharedSink>` rather than as a bare sink so a launch whose log
            // directory failed still starts; the logging command then reports the gap by code
            // instead of panicking on missing state.
            app.manage(LogState::new(sink));

            let built = menu::build_menu(&handle, &recents)?;
            menu::install(&handle, built)?;

            if let Some(window) = app.get_webview_window(MAIN_WINDOW_LABEL) {
                // The plugin restores geometry on `RunEvent::Ready`; asking it explicitly here makes
                // the restore happen before the window is first painted, which avoids a visible jump
                // from the configured 1280x800 to the remembered size.
                let _ = window.restore_state(WINDOW_STATE_FLAGS);
                window.show()?;
            }
            Ok(())
        })
        .on_menu_event(|app, event| {
            if let Some(action) = MenuAction::from_id(event.id().0.as_str()) {
                commands::dispatch_menu_action(app, &action, event.id().0.as_str());
            }
        })
        .on_window_event(|window, event| {
            // Persist geometry when the last window closes, so a crash-free quit always remembers the
            // size the user left. The plugin also saves on exit; doing it here covers "closed the
            // window but the process stayed alive" paths on macOS.
            if matches!(event, WindowEvent::CloseRequested { .. }) {
                let _ = window.app_handle().save_window_state(WINDOW_STATE_FLAGS);
            }
        })
        .invoke_handler(tauri::generate_handler![
            commands::pick_open_file,
            commands::pick_save_file,
            commands::list_recent_files,
            commands::push_recent_file,
            commands::prune_recent_files,
            commands::clear_recent_files,
            commands::contract_probe,
            commands::open_svg_dialog,
            commands::save_stackits_dialog,
            commands::get_recent_files,
            commands::add_recent_file,
            commands::get_app_info,
            // S0-1.4: reachability probes for the two new skeleton crates.
            commands::geom_ping,
            commands::font_ping,
            // S0-2.2: the IPC substrate's own commands. They are what the frontend's transport talks
            // to before any business command exists; `get_app_info` above is the substrate's fourth
            // command and is re-exported by `ipc::commands` rather than registered twice.
            ipc::commands::ping,
            ipc::commands::echo,
            ipc::commands::echo_encoded,
            ipc::commands::log_error,
        ])
        .run(tauri::generate_context!())
}

#[cfg(test)]
mod tests {
    // The configuration checks parse an `include_str!` literal. `expect` is the assertion: a broken
    // `tauri.conf.json` should fail this test with the file name, not panic obscurely inside the
    // builder at launch time.
    #![allow(clippy::expect_used)]

    use super::*;

    /// The window label is duplicated in `tauri.conf.json` (as data) and here (as code). A mismatch
    /// silently produces an app whose state plugin and menu helpers cannot find the window, so pin
    /// the value in a test rather than in a comment.
    #[test]
    fn main_window_label_matches_the_config() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        let label = &config["app"]["windows"][0]["label"];
        assert_eq!(label, &serde_json::json!(MAIN_WINDOW_LABEL));
    }

    /// Same reasoning for the geometry: the story pins 1280x800 with a 960x600 minimum, and these
    /// numbers are the ones a designer signs off on.
    #[test]
    fn window_geometry_matches_the_story() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        let window = &config["app"]["windows"][0];
        assert_eq!(window["width"], serde_json::json!(1280));
        assert_eq!(window["height"], serde_json::json!(800));
        assert_eq!(window["minWidth"], serde_json::json!(960));
        assert_eq!(window["minHeight"], serde_json::json!(600));
        assert_eq!(window["title"], serde_json::json!("Stackits"));
    }

    /// 防错自检 A for this story: `tauri.conf.json` keys are camelCase (`frontendDist`,
    /// `minWidth`, `beforeDevCommand`). A lower-cased key is silently ignored by Tauri, which is the
    /// worst kind of failure - the app starts and the setting simply does not apply.
    #[test]
    fn config_uses_camel_case_keys() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        assert!(config["build"].get("frontendDist").is_some());
        assert!(config["build"].get("frontenddist").is_none());
        assert!(config["build"].get("beforeDevCommand").is_some());
        assert!(config["app"]["windows"][0].get("minWidth").is_some());
        assert!(config["app"]["windows"][0].get("minwidth").is_none());
    }

    /// `frontendDist` must point at the directory Vite actually writes, or the packaged app opens a
    /// blank window with no error. `dev` builds go to `dist/web` (see `apps/ui/vite.config.ts`).
    #[test]
    fn frontend_dist_points_at_the_vite_output() {
        let config: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json"))
            .expect("tauri.conf.json parses");
        assert_eq!(
            config["build"]["frontendDist"],
            serde_json::json!("../../ui/dist/web")
        );
    }

    /// No capability may open the whole home directory: that would make every later "the frontend
    /// only sees what it needs" claim false. See `capabilities/main.json`.
    #[test]
    fn capabilities_do_not_expose_the_home_directory() {
        let capability: serde_json::Value =
            serde_json::from_str(include_str!("../capabilities/main.json"))
                .expect("capabilities/main.json parses");
        let text = capability.to_string();
        assert!(!text.contains("$HOME"), "no wholesale home scoping: {text}");
        for scope in capability["permissions"].as_array().into_iter().flatten() {
            let entry = scope.to_string();
            assert!(
                !entry.contains("\"$HOME/**\""),
                "the home directory must not be opened wholesale"
            );
        }
    }
}
```

### `apps/desktop/src-tauri/src/state.rs`

```rust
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
```

### `apps/desktop/src-tauri/src/errors.rs`

```rust
//! The single error shape used across the Tauri boundary.
//!
//! Architecture rule 12: a cross-language error is a *stable code* plus a human-readable message,
//! and the frontend must never parse the message to decide what happened. There is therefore
//! exactly one error struct in the project — `stackits_parser::contracts::AppError`, the Rust mirror
//! of the TypeScript `AppErrorSchema` — and this module only supplies a constructor for it.
//!
//! Building a second error type here (a `thiserror` enum, a `Result<T, String>`) would be the
//! easiest way to drift from the contract: the frontend switch on `code` would silently stop
//! matching after the first rename. So every fallible Tauri command returns `Result<T, AppError>`.

use serde::Serialize;
use stackits_parser::contracts::AppError;

/// Re-exported so command modules import one path instead of two.
pub use stackits_parser::error_codes;

/// Build an [`AppError`] with no diagnostic payload.
///
/// `code` is expected to be one of the constants in [`error_codes`]. It is typed as `&str` rather
/// than an enum because the codes are a *string* contract with TypeScript; a Rust enum would need a
/// conversion at every call site and would tempt someone to add a variant that the TS table does
/// not have.
#[must_use]
pub fn app_error(code: &str, message: impl Into<String>) -> AppError {
    AppError {
        code: code.to_string(),
        message: message.into(),
        detail: None,
    }
}

/// Build an [`AppError`] carrying a structured, serialisable detail payload.
///
/// # Errors
///
/// Returns an `AppError` with [`error_codes::IPC_INVALID_ARG`] when `detail` cannot be serialised,
/// because a detail that cannot cross IPC is a programming mistake that must not be swallowed.
pub fn app_error_with_detail<D: Serialize>(
    code: &str,
    message: impl Into<String>,
    detail: &D,
) -> AppError {
    match serde_json::to_value(detail) {
        Ok(value) => AppError {
            code: code.to_string(),
            message: message.into(),
            detail: Some(value),
        },
        Err(error) => AppError {
            code: error_codes::IPC_INVALID_ARG.to_string(),
            message: format!("The error detail could not be serialised: {error}"),
            detail: None,
        },
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn builds_a_code_and_message() {
        let error = app_error(error_codes::IPC_INVALID_ARG, "bad argument");
        assert_eq!(error.code, "IPC_INVALID_ARG");
        assert_eq!(error.message, "bad argument");
        assert_eq!(error.detail, None);
    }

    /// The wire shape is what the frontend switches on, so assert it literally rather than trusting
    /// the derive: a renamed field here would break every TypeScript caller at runtime.
    #[test]
    fn serialises_to_the_contract_shape() {
        let error = app_error(error_codes::PROJECT_CORRUPT, "missing");
        let json = serde_json::to_value(&error).unwrap();
        assert_eq!(
            json,
            serde_json::json!({ "code": "PROJECT_CORRUPT", "message": "missing" })
        );
    }

    #[test]
    fn detail_is_kept_when_provided() {
        let error = app_error_with_detail(
            error_codes::PARSE_INVALID_XML,
            "bad xml",
            &serde_json::json!({ "line": 12 }),
        );
        assert_eq!(error.detail, Some(serde_json::json!({ "line": 12 })));
    }
}
```

## 3. 应用 crate：菜单、事件与命令

### `apps/desktop/src-tauri/src/menu.rs`

```rust
//! Menu bar construction and dispatch for the Stackits desktop shell.
//!
//! Two things here are easy to get wrong, so they are stated once:
//!
//! * **Ids are data, not labels.** Every item carries a stable id from [`menu_ids`]; the frontend
//!   switches on that id and never on the display text. Renaming "Save As" to "Save a Copy" must
//!   not break a single keystroke, and a translated menu must not either.
//! * **The recent-files submenu is rebuilt, not mutated.** Tauri menus are immutable once built;
//!   the only supported way to change one is to build a new menu and call `set_menu` again. So
//!   [`build_menu`] is a pure function of `(app, recents)` and the command that changes the recent
//!   list is responsible for calling it again.

use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, SubmenuBuilder};
use tauri::{AppHandle, Manager, Runtime};

/// Stable ids for every menu item. The frontend receives these verbatim.
pub mod menu_ids {
    /// File > Open.
    pub const FILE_OPEN: &str = "file.open";
    /// File > Open Recent > (n).
    pub const FILE_RECENT_PREFIX: &str = "file.recent.";
    /// File > Save.
    pub const FILE_SAVE: &str = "file.save";
    /// File > Save As.
    pub const FILE_SAVE_AS: &str = "file.save-as";
    /// File > Exit.
    pub const FILE_EXIT: &str = "file.exit";
    /// Edit > Undo.
    pub const EDIT_UNDO: &str = "edit.undo";
    /// Edit > Redo.
    pub const EDIT_REDO: &str = "edit.redo";
    /// View > Zoom In.
    pub const VIEW_ZOOM_IN: &str = "view.zoom-in";
    /// View > Zoom Out.
    pub const VIEW_ZOOM_OUT: &str = "view.zoom-out";
    /// View > Fit.
    pub const VIEW_ZOOM_FIT: &str = "view.zoom-fit";
    /// Help > About.
    pub const HELP_ABOUT: &str = "help.about";
}

/// What a menu event asks the application to do.
///
/// `Exit` is handled in Rust because it terminates the process; everything else is forwarded to
/// the webview, which owns the document and therefore owns undo, zoom and file state.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum MenuAction {
    /// Show the open dialog.
    Open,
    /// Open a specific recent path.
    OpenRecent(String),
    /// Save to the current path.
    Save,
    /// Show the save dialog.
    SaveAs,
    /// Quit.
    Exit,
    /// Undo the last command.
    Undo,
    /// Redo the last undone command.
    Redo,
    /// Zoom in one step.
    ZoomIn,
    /// Zoom out one step.
    ZoomOut,
    /// Fit the figure to the viewport.
    ZoomFit,
    /// Show the about dialog.
    About,
}

impl MenuAction {
    /// Parse a menu id into an action, or `None` when the id is unknown.
    ///
    /// The recent-file branch is the only one that carries data, and it is matched by prefix
    /// rather than by exact equality because the index varies with the list.
    #[must_use]
    pub fn from_id(id: &str) -> Option<Self> {
        if let Some(index) = id.strip_prefix(menu_ids::FILE_RECENT_PREFIX) {
            return Some(Self::OpenRecent(index.to_string()));
        }
        match id {
            menu_ids::FILE_OPEN => Some(Self::Open),
            menu_ids::FILE_SAVE => Some(Self::Save),
            menu_ids::FILE_SAVE_AS => Some(Self::SaveAs),
            menu_ids::FILE_EXIT => Some(Self::Exit),
            menu_ids::EDIT_UNDO => Some(Self::Undo),
            menu_ids::EDIT_REDO => Some(Self::Redo),
            menu_ids::VIEW_ZOOM_IN => Some(Self::ZoomIn),
            menu_ids::VIEW_ZOOM_OUT => Some(Self::ZoomOut),
            menu_ids::VIEW_ZOOM_FIT => Some(Self::ZoomFit),
            menu_ids::HELP_ABOUT => Some(Self::About),
            _ => None,
        }
    }

    /// Id of the recent entry this action refers to, when it is a recent-file action.
    #[must_use]
    pub fn recent_index(&self) -> Option<&str> {
        match self {
            Self::OpenRecent(index) => Some(index.as_str()),
            _ => None,
        }
    }
}

/// Build the full menu bar, including a recent-files submenu with `recents` entries.
///
/// The recent list is rendered in the order given; the caller is responsible for putting the most
/// recent file first (see `recent::push_recent`). An empty list is shown as a single disabled
/// "No recent files" item rather than an empty submenu, because an empty submenu collapses to
/// nothing on Windows and looks like a bug.
///
/// # Errors
///
/// Returns the underlying Tauri error when a menu item cannot be created, which in practice means
/// the window has already gone away.
pub fn build_menu<R: Runtime>(app: &AppHandle<R>, recents: &[String]) -> tauri::Result<Menu<R>> {
    let open = MenuItemBuilder::with_id(menu_ids::FILE_OPEN, "Open…")
        .accelerator("CmdOrCtrl+O")
        .build(app)?;
    let save = MenuItemBuilder::with_id(menu_ids::FILE_SAVE, "Save")
        .accelerator("CmdOrCtrl+S")
        .build(app)?;
    let save_as = MenuItemBuilder::with_id(menu_ids::FILE_SAVE_AS, "Save As…")
        .accelerator("CmdOrCtrl+Shift+S")
        .build(app)?;
    let exit = MenuItemBuilder::with_id(menu_ids::FILE_EXIT, "Exit")
        .accelerator("CmdOrCtrl+Q")
        .build(app)?;

    let file = SubmenuBuilder::new(app, "File")
        .item(&open)
        .separator()
        .item(&build_recent_submenu(app, recents)?)
        .separator()
        .item(&save)
        .item(&save_as)
        .separator()
        .item(&exit)
        .build()?;

    let undo = MenuItemBuilder::with_id(menu_ids::EDIT_UNDO, "Undo")
        .accelerator("CmdOrCtrl+Z")
        .build(app)?;
    let redo = MenuItemBuilder::with_id(menu_ids::EDIT_REDO, "Redo")
        .accelerator("CmdOrCtrl+Shift+Z")
        .build(app)?;
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&undo)
        .item(&redo)
        .build()?;

    let zoom_in = MenuItemBuilder::with_id(menu_ids::VIEW_ZOOM_IN, "Zoom In")
        .accelerator("CmdOrCtrl+Plus")
        .build(app)?;
    let zoom_out = MenuItemBuilder::with_id(menu_ids::VIEW_ZOOM_OUT, "Zoom Out")
        .accelerator("CmdOrCtrl+Minus")
        .build(app)?;
    let zoom_fit = MenuItemBuilder::with_id(menu_ids::VIEW_ZOOM_FIT, "Fit")
        .accelerator("CmdOrCtrl+0")
        .build(app)?;
    let view = SubmenuBuilder::new(app, "View")
        .item(&zoom_in)
        .item(&zoom_out)
        .separator()
        .item(&zoom_fit)
        .build()?;

    let about = MenuItemBuilder::with_id(menu_ids::HELP_ABOUT, "About Stackits").build(app)?;
    let help = SubmenuBuilder::new(app, "Help").item(&about).build()?;

    MenuBuilder::new(app)
        .items(&[&file, &edit_menu, &view, &help])
        .build()
}

/// Build the "Open Recent" submenu for a list of paths.
///
/// Labels are the file name plus the parent directory, because two figures called `figure.svg` in
/// different folders are indistinguishable by name alone — the exact confusion this list exists to
/// prevent.
fn build_recent_submenu<R: Runtime>(
    app: &AppHandle<R>,
    recents: &[String],
) -> tauri::Result<tauri::menu::Submenu<R>> {
    let mut builder = SubmenuBuilder::new(app, "Open Recent");
    if recents.is_empty() {
        let empty = MenuItemBuilder::with_id("file.recent.empty", "No recent files")
            .enabled(false)
            .build(app)?;
        builder = builder.item(&empty);
    } else {
        for (index, path) in recents.iter().enumerate() {
            let id = format!("{}{index}", menu_ids::FILE_RECENT_PREFIX);
            let item = MenuItemBuilder::with_id(id, recent_label(path)).build(app)?;
            builder = builder.item(&item);
        }
    }
    builder.build()
}

/// Human-readable menu label for a recent path: `name` in `dir`.
///
/// Falls back to the full path when either component is unavailable, so a label is never empty.
#[must_use]
pub fn recent_label(path: &str) -> String {
    let trimmed = path.trim();
    if trimmed.is_empty() {
        return String::from("(empty path)");
    }
    let normalized = trimmed.replace('\\', "/");
    let mut parts = normalized.rsplitn(2, '/');
    let name = parts.next().unwrap_or(trimmed);
    match parts.next() {
        Some(dir) if !dir.is_empty() => format!("{name}  —  {dir}"),
        _ => name.to_string(),
    }
}

/// Install `menu` as the application menu and return it.
///
/// # Errors
///
/// Propagates the Tauri error from `set_menu`.
pub fn install<R: Runtime>(app: &AppHandle<R>, menu: Menu<R>) -> tauri::Result<()> {
    app.set_menu(menu)?;
    Ok(())
}

/// Focus the main window if it exists, un-minimising it first.
///
/// Shared by the second-instance handler and by the "already running" path; a window that is
/// merely raised while minimised looks like nothing happened.
pub fn focus_main_window<R: Runtime>(app: &AppHandle<R>) {
    if let Some(window) = app.get_webview_window("main") {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
    }
}
```

### `apps/desktop/src-tauri/src/events.rs`

```rust
//! Menu events crossing into the webview.
//!
//! A menu click does not perform the action in Rust. It emits one event and returns, because the
//! action needs the document — undo, zoom, save — and the document lives in TypeScript (architecture
//! rule 1: the model is the single source of truth and the Rust side only owns the shell). The one
//! exception is `Exit`, which has nothing to do with the document.
//!
//! The payload is a small, stable shape rather than the raw menu id: the frontend should not have to
//! know that the id for "Save As" is `file.save-as`, and an id is a Tauri detail that could change
//! when a menu is rebuilt. `action` below is the contract; `id` rides along for logging.

use serde::{Deserialize, Serialize};

use crate::menu::MenuAction;

/// Event name the webview listens on.
///
/// The `stackits://` scheme keeps menu traffic distinguishable from plugin events when debugging,
/// and the double slash is deliberate — Tauri passes the name through verbatim.
pub const MENU_EVENT: &str = "stackits://menu";

/// Actions the menu can request from the frontend.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum MenuActionName {
    /// Show an open dialog (the frontend calls `pick_open_file`).
    Open,
    /// Open a path from the recent list; the path is in the payload.
    OpenRecent,
    /// Save the current document to its existing path.
    Save,
    /// Show a save dialog.
    SaveAs,
    /// Undo the last command.
    Undo,
    /// Redo the last undone command.
    Redo,
    /// Zoom in.
    ZoomIn,
    /// Zoom out.
    ZoomOut,
    /// Fit the page to the viewport.
    ZoomFit,
    /// Show the about box.
    About,
}

/// Payload delivered with [`MENU_EVENT`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct MenuEventPayload {
    /// Stable action name the frontend switches on.
    pub action: MenuActionName,
    /// The menu id that produced this event, for logging only.
    pub id: String,
    /// The file path, present only for [`MenuActionName::OpenRecent`].
    #[serde(skip_serializing_if = "Option::is_none", default)]
    pub path: Option<String>,
}

impl MenuEventPayload {
    /// Build a payload from a menu action.
    ///
    /// `Exit` is absent from [`MenuActionName`] because it never reaches the frontend — the shell
    /// quits directly — so the caller must handle it before calling this. That is expressed by
    /// returning `None` rather than by an unreachable arm.
    #[must_use]
    pub fn from_action(action: &MenuAction) -> Option<Self> {
        let (name, path) = match action {
            MenuAction::Open => (MenuActionName::Open, None),
            MenuAction::OpenRecent(path) => (MenuActionName::OpenRecent, Some(path.clone())),
            MenuAction::Save => (MenuActionName::Save, None),
            MenuAction::SaveAs => (MenuActionName::SaveAs, None),
            MenuAction::Undo => (MenuActionName::Undo, None),
            MenuAction::Redo => (MenuActionName::Redo, None),
            MenuAction::ZoomIn => (MenuActionName::ZoomIn, None),
            MenuAction::ZoomOut => (MenuActionName::ZoomOut, None),
            MenuAction::ZoomFit => (MenuActionName::ZoomFit, None),
            MenuAction::About => (MenuActionName::About, None),
            MenuAction::Exit => return None,
        };
        Some(Self {
            action: name,
            id: String::new(),
            path,
        })
    }

    /// Attach the originating menu id.
    #[must_use]
    pub fn with_id(mut self, id: impl Into<String>) -> Self {
        self.id = id.into();
        self
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    /// The action name is a wire value the frontend switches on. Assert the literal strings: a
    /// renamed variant must fail here rather than at runtime in the webview.
    #[test]
    fn action_names_use_kebab_case_on_the_wire() {
        let cases = [
            (MenuAction::Open, "open"),
            (MenuAction::Save, "save"),
            (MenuAction::SaveAs, "save-as"),
            (MenuAction::Undo, "undo"),
            (MenuAction::Redo, "redo"),
            (MenuAction::ZoomIn, "zoom-in"),
            (MenuAction::ZoomOut, "zoom-out"),
            (MenuAction::ZoomFit, "zoom-fit"),
            (MenuAction::About, "about"),
        ];
        for (action, expected) in cases {
            let payload = MenuEventPayload::from_action(&action).unwrap();
            let json = serde_json::to_value(&payload).unwrap();
            assert_eq!(
                json["action"],
                serde_json::json!(expected),
                "for {action:?}"
            );
        }
    }

    #[test]
    fn open_recent_carries_the_path_and_others_omit_it() {
        let recent = MenuEventPayload::from_action(&MenuAction::OpenRecent("/a/f.svg".to_string()))
            .unwrap()
            .with_id("file.recent.0");
        let json = serde_json::to_value(&recent).unwrap();
        assert_eq!(json["path"], serde_json::json!("/a/f.svg"));
        assert_eq!(json["id"], serde_json::json!("file.recent.0"));

        let open = MenuEventPayload::from_action(&MenuAction::Open).unwrap();
        let json = serde_json::to_value(&open).unwrap();
        assert!(json.get("path").is_none(), "path must be omitted, not null");
    }

    /// Exit is handled inside the shell, so it must not pretend to have a frontend action.
    #[test]
    fn exit_has_no_payload() {
        assert!(MenuEventPayload::from_action(&MenuAction::Exit).is_none());
    }

    #[test]
    fn payload_round_trips() {
        let payload = MenuEventPayload::from_action(&MenuAction::ZoomFit)
            .unwrap()
            .with_id("view.zoom-fit");
        let text = serde_json::to_string(&payload).unwrap();
        let parsed: MenuEventPayload = serde_json::from_str(&text).unwrap();
        assert_eq!(parsed, payload);
    }
}
```

### `apps/desktop/src-tauri/src/commands.rs`

```rust
//! Tauri commands called from the frontend.
//!
//! Every command returns `Result<T, AppError>` so the webview receives the S0-1.3 error shape
//! (architecture rule 12). Errors are *codes plus messages*; nothing here returns a bare `String`,
//! because the frontend would then have to pattern-match prose.
//!
//! The dialogs are blocking calls. Tauri documents `blocking_pick_file` / `blocking_save_file` as
//! "must NOT be used on the main thread", so the handler is `async` and the blocking call runs on
//! the async runtime's blocking pool via [`tauri::async_runtime::spawn_blocking`]. Calling it
//! directly inside a sync command would freeze the window for as long as the dialog is open.

// Tauri command handlers must take their arguments by value: the generated wrapper deserialises each
// argument into a fresh value, so `AppHandle`/`State` cannot be borrowed here. Signature-free of
// lints is not an option the framework offers.
#![allow(clippy::needless_pass_by_value)]

use std::path::PathBuf;

use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::errors::{app_error, error_codes};
use crate::events::{MenuEventPayload, MENU_EVENT};
use crate::menu::{self, MenuAction};
use crate::paths;
use crate::recent;
use crate::state::AppState;
use stackits_geom::Vec2;
use stackits_parser::contracts::AppError;

/// Entry in the recent list as seen by the frontend. Field names are camelCase at the IPC boundary.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct RecentFile {
    /// Path to the file, normalised by [`crate::paths::normalise_for_recent`].
    pub path: String,
    /// Human-readable name; the last path component.
    pub name: String,
}

/// Build a [`RecentFile`] from a stored path.
#[must_use]
pub fn recent_file_from_path(path: &str) -> RecentFile {
    let name = PathBuf::from(path).file_name().map_or_else(
        || path.to_string(),
        |name| name.to_string_lossy().into_owned(),
    );
    RecentFile {
        path: path.to_string(),
        name,
    }
}
/// Result of an "open" dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PickedFile {
    /// Absolute path the user chose.
    pub path: String,
    /// Lower-cased extension, always `"svg"` or `"stackits"` (validated before this is built).
    pub extension: String,
    /// True when the path was already the first recent entry and the list did not change.
    pub already_current: bool,
}

/// Result of a "save" dialog.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveTarget {
    /// Absolute path including the `.stackits` extension.
    pub path: String,
    /// True when the file already exists and the overwrite prompt was accepted.
    pub overwrote: bool,
}

/// Open a file dialog and return the chosen path.
///
/// The path is validated by [`paths::validate_open_path`] *after* the dialog closes, so a file that
/// vanished between listing and selection is reported as `PROJECT_CORRUPT` rather than handed to the
/// parser.
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the user cancels, the path is blank, or the extension is not `.svg` /
///   `.stackits`.
/// * `PROJECT_CORRUPT` when the chosen file no longer exists.
/// * `PROJECT_INTEGRITY` when the recent list cannot be persisted.
#[tauri::command]
pub async fn pick_open_file(app: AppHandle) -> Result<Option<PickedFile>, AppError> {
    let dialog = app.clone();
    let selection = tauri::async_runtime::spawn_blocking(move || {
        let (filter_name, extensions) = paths::open_filter();
        dialog
            .dialog()
            .file()
            .add_filter(filter_name, &extensions)
            .blocking_pick_file()
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::IPC_INVALID_ARG,
            format!("The open dialog failed: {error}"),
        )
    })?;

    let raw = match selection {
        None => return Ok(None),
        Some(file_path) => file_path
            .into_path()
            .map_err(|error| {
                app_error(
                    error_codes::IPC_INVALID_ARG,
                    format!("The selected path is not a local file: {error}"),
                )
            })?
            .to_string_lossy()
            .into_owned(),
    };

    let resolved = paths::validate_open_path(Some(raw))?;
    let extension = paths::extension_of(&resolved.to_string_lossy()).unwrap_or_default();

    let state = app.state::<AppState>();
    let before = state.recents();
    let after = state.record_recent(&resolved.to_string_lossy())?;
    let already_current = before == after;

    // The menu holds the recent list, so it has to be rebuilt with the new entry. Failure to rebuild
    // is not fatal: the file still opened, the list is just one entry stale until the next change.
    rebuild_menu(&app, &after);

    Ok(Some(PickedFile {
        path: resolved.to_string_lossy().into_owned(),
        extension,
        already_current,
    }))
}

/// Show a save dialog and return the target path.
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the user cancels, the name is blank, or the folder is gone.
#[tauri::command]
pub async fn pick_save_file(
    app: AppHandle,
    suggested_name: Option<String>,
) -> Result<Option<SaveTarget>, AppError> {
    let dialog = app.clone();
    let suggestion = suggested_name.filter(|name| !name.trim().is_empty());
    let selection = tauri::async_runtime::spawn_blocking(move || {
        let (filter_name, extensions) = paths::save_filter();
        let mut builder = dialog.dialog().file().add_filter(filter_name, &extensions);
        if let Some(name) = suggestion {
            builder = builder.set_file_name(name);
        }
        builder.blocking_save_file()
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::IPC_INVALID_ARG,
            format!("The save dialog failed: {error}"),
        )
    })?;

    let raw = match selection {
        None => return Ok(None),
        Some(file_path) => file_path
            .into_path()
            .map_err(|error| {
                app_error(
                    error_codes::IPC_INVALID_ARG,
                    format!("The selected path is not a local file: {error}"),
                )
            })?
            .to_string_lossy()
            .into_owned(),
    };

    let existed = std::path::Path::new(&raw).exists();
    let resolved = paths::validate_save_path(Some(raw))?;
    Ok(Some(SaveTarget {
        path: resolved.to_string_lossy().into_owned(),
        overwrote: existed,
    }))
}

/// Return the current recent-file list, most recent first.
#[tauri::command]
#[must_use]
pub fn list_recent_files(state: State<'_, AppState>) -> Vec<RecentFile> {
    state
        .recents()
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect()
}

/// Add `path` to the recent list (used when the frontend opens a file it remembers).
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the path is blank.
/// * `PROJECT_INTEGRITY` when the list cannot be persisted.
#[tauri::command]
pub fn push_recent_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<Vec<RecentFile>, AppError> {
    let normalised = paths::normalise_for_recent(&path)
        .ok_or_else(|| app_error(error_codes::IPC_INVALID_ARG, "The path is empty"))?;
    let updated = state.record_recent(&normalised)?;
    rebuild_menu(&app, &updated);
    Ok(updated
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect())
}

/// Drop recent entries whose files no longer exist.
///
/// # Errors
///
/// * `PROJECT_INTEGRITY` when the pruned list cannot be persisted.
#[tauri::command]
pub fn prune_recent_files(
    app: AppHandle,
    state: State<'_, AppState>,
) -> Result<Vec<RecentFile>, AppError> {
    let updated = state.prune_and_persist()?;
    rebuild_menu(&app, &updated);
    Ok(updated
        .iter()
        .map(|path| recent_file_from_path(path))
        .collect())
}

/// Empty the recent list.
///
/// # Errors
///
/// * `PROJECT_INTEGRITY` when the empty list cannot be persisted.
#[tauri::command]
pub fn clear_recent_files(app: AppHandle, state: State<'_, AppState>) -> Result<(), AppError> {
    state.clear_recent()?;
    rebuild_menu(&app, &[]);
    Ok(())
}

/// Open the SVG file dialog and return the path the user chose.
///
/// Cancelling returns `Ok(None)` rather than an error: the story's signature is
/// `open_svg_dialog() -> Option<PathBuf>`, and "the user changed their mind" is not a fault.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` when a chosen path is blank or has an unsupported extension, and
/// `PROJECT_CORRUPT` when the chosen file has disappeared.
#[tauri::command]
pub async fn open_svg_dialog(app: AppHandle) -> Result<Option<PathBuf>, AppError> {
    let Some(picked) = pick_open_file(app).await? else {
        return Ok(None);
    };
    Ok(Some(PathBuf::from(picked.path)))
}

/// Show the save dialog and return the path the user chose.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` when the user picks a blank path or a folder that does not exist.
#[tauri::command]
pub async fn save_stackits_dialog(
    app: AppHandle,
    suggested_name: Option<String>,
) -> Result<Option<PathBuf>, AppError> {
    let Some(target) = pick_save_file(app, suggested_name).await? else {
        return Ok(None);
    };
    Ok(Some(PathBuf::from(target.path)))
}

/// Return the recent list in the story's `Vec<RecentFile>` shape.
#[tauri::command]
#[must_use]
pub fn get_recent_files(state: State<'_, AppState>) -> Vec<RecentFile> {
    list_recent_files(state)
}

/// Add a path to the recent list.
///
/// # Errors
///
/// Returns `IPC_INVALID_ARG` for a blank path and `PROJECT_INTEGRITY` when persistence fails.
#[tauri::command]
pub fn add_recent_file(
    app: AppHandle,
    state: State<'_, AppState>,
    path: String,
) -> Result<(), AppError> {
    push_recent_file(app, state, path)?;
    Ok(())
}

/// Stable metadata the frontend can show in the About dialog.
#[tauri::command]
#[must_use]
pub fn get_app_info() -> AppInfo {
    AppInfo {
        name: "Stackits".to_string(),
        version: env!("CARGO_PKG_VERSION").to_string(),
    }
}
/// Re-exported from the contract crate: it crosses the IPC boundary, so `stackits-contracts` is
/// its declaring home (architecture rule 11), exactly as for `AppError`.
pub use stackits_contracts::AppInfo;

/// Report the shapes the frontend may rely on, so a contract drift is visible without reading code.
///
/// This is a small, stable probe rather than a general introspection API: it exists so the
/// frontend test suite can assert that the app crate is running the same contract version it was
/// built against.
#[tauri::command]
#[must_use]
pub fn contract_probe() -> serde_json::Value {
    serde_json::json!({
        "menuEvent": MENU_EVENT,
        "menuActions": [
            "open", "open-recent", "save", "save-as", "undo", "redo",
            "zoom-in", "zoom-out", "zoom-fit", "about"
        ],
        "openExtensions": paths::OPEN_EXTENSIONS,
        "saveExtension": paths::SAVE_EXTENSION,
        "maxRecent": recent::MAX_RECENT,
    })
}
/// Prove `stackits-geom` is callable from the host (S0-1.4).
///
/// The story asks for a command that returns `String`, so this is a probe rather than an API: it
/// exercises the two functions the crate is meant to be used through — the flattened identity matrix
/// (rule 3) and a point-set bounding box — and reports their results. A crate that compiles but
/// cannot be reached from the webview would pass `cargo build` and still be dead code.
#[tauri::command]
#[must_use]
pub fn geom_ping() -> String {
    let identity = stackits_geom::matrix_identity();
    let bounds = stackits_geom::bounds_of_points(&[Vec2::new(0.0, 0.0), Vec2::new(4.0, 2.0)]);
    let bounds_text = bounds.map_or_else(
        || "none".to_string(),
        |[x, y, width, height]| format!("x={x} y={y} w={width} h={height}"),
    );
    // Rendered from the slice rather than destructured into `a`..`f`: the six names would all be
    // single characters, which reads worse than the array order (rule 3 fixes that order as
    // a, b, c, d, e, f) and needs a lint exception to say so.
    let coefficients = identity
        .iter()
        .map(ToString::to_string)
        .collect::<Vec<_>>()
        .join(" ");
    format!("stackits-geom ok: identity=[{coefficients}] bounds=({bounds_text})")
}

/// Prove `stackits-font` is callable from the host (S0-1.4).
///
/// Uses the empty-byte path deliberately: it is the one branch that must answer without a font file,
/// so the probe stays hermetic and runs the same on every machine. The returned text states the
/// result rather than asserting it, because a probe is meant to be readable in a log.
#[tauri::command]
#[must_use]
pub fn font_ping() -> String {
    let has_a = stackits_font::has_glyph(&[], 'A');
    let checked = stackits_font::has_glyph_checked(&[], 'A');
    let checked_text = match checked {
        Ok(value) => format!("ok({value})"),
        Err(error) => format!("err({})", error.code),
    };
    format!("stackits-font ok: has_glyph(empty, 'A')={has_a} checked={checked_text}")
}

/// Rebuild the menu from `recents`, ignoring the error.
///
/// The menu is a view of the list; failing to refresh it leaves a stale menu, which is strictly
/// better than failing the command that the user actually asked for.
fn rebuild_menu(app: &AppHandle, recents: &[String]) {
    if let Ok(built) = menu::build_menu(app, recents) {
        let _ = menu::install(app, built);
    }
}

/// Handle a menu click: quit for `Exit`, otherwise emit [`MENU_EVENT`].
///
/// Exposed (not private) so the wiring in `lib.rs` stays a one-liner and so the mapping can be
/// unit-tested without a window.
pub fn dispatch_menu_action(app: &AppHandle, action: &MenuAction, id: &str) {
    if matches!(action, MenuAction::Exit) {
        app.exit(0);
        return;
    }
    let Some(payload) = MenuEventPayload::from_action(action).map(|payload| payload.with_id(id))
    else {
        return;
    };
    let _ = app.emit(MENU_EVENT, &payload);
}

/// Build the file path of the window-state file, for the About/debug panel.
#[must_use]
pub fn window_state_path(app: &AppHandle) -> Option<PathBuf> {
    app.path().app_data_dir().ok()
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[test]
    fn contract_probe_matches_the_path_module() {
        let probe = contract_probe();
        assert_eq!(probe["menuEvent"], serde_json::json!("stackits://menu"));
        assert_eq!(probe["saveExtension"], serde_json::json!("stackits"));
        assert_eq!(probe["maxRecent"], serde_json::json!(10));
        assert_eq!(
            probe["openExtensions"],
            serde_json::json!(["svg", "stackits"])
        );
    }

    #[test]
    fn picked_file_serialises_in_camel_case() {
        let file = PickedFile {
            path: "/a/f.svg".to_string(),
            extension: "svg".to_string(),
            already_current: true,
        };
        let json = serde_json::to_value(&file).unwrap();
        assert_eq!(json["alreadyCurrent"], serde_json::json!(true));
        assert!(json.get("already_current").is_none());
    }

    #[test]
    fn save_target_serialises_in_camel_case() {
        let target = SaveTarget {
            path: "/a/f.stackits".to_string(),
            overwrote: false,
        };
        let json = serde_json::to_value(&target).unwrap();
        assert_eq!(json["overwrote"], serde_json::json!(false));
        assert_eq!(json["path"], serde_json::json!("/a/f.stackits"));
    }

    #[test]
    fn recent_file_uses_the_file_name_as_label() {
        let entry = recent_file_from_path("C:\\figures\\panel-a.svg");
        assert_eq!(entry.path, "C:\\figures\\panel-a.svg");
        assert_eq!(entry.name, "panel-a.svg");
        let json = serde_json::to_value(&entry).unwrap();
        assert_eq!(json["path"], serde_json::json!("C:\\figures\\panel-a.svg"));
        assert_eq!(json["name"], serde_json::json!("panel-a.svg"));
    }
    #[test]
    fn geom_ping_reports_the_identity_and_the_bounds() {
        let text = geom_ping();
        assert!(text.starts_with("stackits-geom ok:"));
        assert!(text.contains("identity=[1 0 0 1 0 0]"), "got {text}");
        assert!(text.contains("w=4"), "got {text}");
        assert!(text.contains("h=2"), "got {text}");
    }

    #[test]
    fn font_ping_reports_no_glyph_for_empty_bytes() {
        let text = font_ping();
        assert!(text.starts_with("stackits-font ok:"));
        assert!(text.contains("has_glyph(empty, 'A')=false"), "got {text}");
        // The checked variant reports the stable code, never the message (rule 12).
        assert!(text.contains("err(IPC_INVALID_ARG)"), "got {text}");
    }
}
```

## 4. 应用 crate：最近文件与路径校验

### `apps/desktop/src-tauri/src/recent.rs`

```rust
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
```

### `apps/desktop/src-tauri/src/paths.rs`

```rust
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
```

## 5. 前端宿主（React 树 + 桥接）

### `apps/ui/web/index.html`

```html
<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Stackits</title>
    <link rel="stylesheet" href="./style.css" />
  </head>
  <body>
    <div id="app"></div>
    <script type="module" src="./main.tsx"></script>
  </body>
</html>
```

### `apps/ui/web/main.tsx`

```tsx
/**
 * Browser entry point for the Tauri webview (S0-2.1).
 *
 * Deliberately tiny: create the React root, render the placeholder shell, and report a fatal mount
 * failure in the one place a browser will show it. All host wiring lives in `./tauri-bridge.ts`, and
 * all editor wiring lives in `@stackits/ui`'s `bootEditor` — this file is the seam between them.
 */

import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { App } from "./App.js";
import "./style.css";

const container = document.getElementById("app");

if (container === null) {
  // The document has no mount point, which means `index.html` and this file disagree. Throwing here
  // is better than an empty window with no explanation.
  throw new Error("index.html is missing the #app mount point");
}

createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
```

### `apps/ui/web/App.tsx`

```tsx
/**
 * The application root (S0-3.1).
 *
 * Owns the two things that must exist exactly once per window and must survive a re-render: the store
 * bundle and the theme/media-query wiring. Everything visual below it is {@link AppShell}.
 *
 * ## Why the stores are created here and not in `main.tsx`
 *
 * `main.tsx` creates the React root; this component creates the session. Keeping them apart means a
 * test can mount `<App/>` on its own and get a complete, isolated editor — no shared module state, no
 * leaked `localStorage` subscription between files. The one thing `App` must not do is re-create the
 * bundle on a re-render, so it is built inside a lazy `useState` initialiser with no dependencies.
 *
 * ## StrictMode and the store lifetime
 *
 * React 18's `StrictMode` mounts, unmounts and remounts every component in development, which means
 * the effect that detaches persistence runs once before the "real" mount. `dispose()` only removes the
 * store's `subscribe` callback — it does not clear state — so the bundle keeps its document and its
 * persisted preferences across that cycle. Creating the bundle in a `useState` initialiser (rather
 * than in an effect) is what makes the second mount reuse the first mount's stores instead of
 * rebuilding them from `localStorage`.
 */

import { useEffect, useState } from "react";
import type { ReactElement } from "react";

import { HeadlessBackend } from "@stackits/renderer";
import { bootEditor, createEditorStores, probeStorage } from "@stackits/ui";
import type { EditorStores } from "@stackits/ui";

import { DebugPanel } from "./DebugPanel.js";
import { AppShell } from "./layout/AppShell.js";
import { EditorStoresProvider, WebThemeProvider } from "./stores-context.js";

/**
 * Build the store bundle once per mount.
 *
 * @returns The bundle, with persistence attached to `localStorage` when it is usable.
 */
function useStores(): EditorStores {
  const [stores] = useState<EditorStores>(() => {
    // `probeStorage` returns `null` when the webview refuses storage (private mode, a locked-down
    // profile); the stores then run in memory and the status bar says so. Passing `window.localStorage`
    // directly would throw a `SecurityError` at construction instead.
    const storage = probeStorage(typeof window === "undefined" ? null : window.localStorage);
    return createEditorStores({ storage });
  });

  // One session, created for its document — deliberately *not* mounted into the DOM. The canvas host
  // is a plain `div` in this story; S0-5.2 attaches the renderer to it. Booting here keeps the
  // renderer seam exercised on every launch, which is the only reason it earns its place.
  useEffect(() => {
    const session = bootEditor({
      hostId: "stackits-canvas",
      backend: new HeadlessBackend(),
      documentName: "Untitled",
      pagePreset: "single-column",
    });

    stores.open(session.document, null);

    return (): void => {
      session.renderer.unmount();
      stores.close();
      stores.dispose();
    };
  }, [stores]);

  return stores;
}

/** The editor application. */
export function App(): ReactElement {
  const stores = useStores();

  return (
    <EditorStoresProvider stores={stores}>
      <WebThemeProvider>
        <AppShell rightPanelExtra={<DebugPanel />} />
      </WebThemeProvider>
    </EditorStoresProvider>
  );
}
```

### `apps/ui/web/style.css`

```css
/*
 * Shell styles (S0-3.1).
 *
 * ## One input for theming
 *
 * `WebThemeProvider` resolves the preference (light / dark / system) in JS and writes the *resolved*
 * value to `data-theme` on `<html>`. So the rules below key off `[data-theme="dark"]` and nothing else;
 * there is deliberately no `@media (prefers-color-scheme: dark)` block in this file. A media query and
 * an explicit user choice are two sources for one value, and CSS cannot rank them -- which is how
 * "I picked light" ends up looking dark on a dark desktop.
 *
 * The pre-React state (before the provider's first effect) is the `:root` block, i.e. light. A single
 * frame of light before a dark preference applies is not worth a synchronous head script.
 *
 * ## Why the pane row is a grid
 *
 * The splitter owns two pixel columns and the canvas claims the rest via `minmax(0, 1fr)`. With flex
 * the canvas host would need an explicit `flex-basis` and would still be able to overflow the window
 * when both panes are at their maximum; a grid column with `minmax(0, ...)` cannot.
 */

:root {
  color-scheme: light;

  --bg: #f6f7f9;
  --panel: #ffffff;
  --panel-alt: #fbfcfd;
  --ink: #1c2430;
  --muted: #6b7684;
  --line: #d8dde4;
  --accent: #244a7a;
  --danger: #b3261e;
  --splitter: #e6e9ee;
  --splitter-active: #9fb4cd;
}

[data-theme="dark"] {
  color-scheme: dark;

  --bg: #14181d;
  --panel: #1c2229;
  --panel-alt: #191f25;
  --ink: #e6eaef;
  --muted: #98a2ae;
  --line: #2b333c;
  --accent: #6f9ad0;
  --danger: #ff8a80;
  --splitter: #262e37;
  --splitter-active: #4d6a8c;
}

* {
  box-sizing: border-box;
}

html,
body,
#app {
  height: 100%;
  margin: 0;
}

body {
  background: var(--bg);
  color: var(--ink);
  font-family:
    system-ui,
    -apple-system,
    "Segoe UI",
    sans-serif;
  font-size: 13px;
  /* The shell is the only scroll container in the app; the window itself never scrolls. */
  overflow: hidden;
}

.shell {
  display: flex;
  flex-direction: column;
  height: 100%;
  background: var(--bg);
  color: var(--ink);
}

/* ---- top bar ------------------------------------------------------------------------------ */

.shell__bar {
  display: flex;
  align-items: center;
  gap: 8px;
  flex: 0 0 auto;
  padding: 6px 12px;
  border-bottom: 1px solid var(--line);
  background: var(--panel);
}

.shell__title {
  font-weight: 600;
  letter-spacing: 0.02em;
}

.shell__doc {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  max-width: 40ch;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--muted);
}

.shell__dirty {
  color: var(--accent);
  font-weight: 700;
}

.shell__bar-group {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.shell__theme {
  margin-left: auto;
}

button {
  font: inherit;
  color: inherit;
  background: var(--panel);
  border: 1px solid var(--line);
  border-radius: 4px;
  padding: 3px 9px;
  cursor: pointer;
}

button:hover:not(:disabled) {
  border-color: var(--accent);
  color: var(--accent);
}

button:disabled {
  opacity: 0.5;
  cursor: default;
}

/* ---- three-pane row ---------------------------------------------------------------------- */

.shell__body {
  display: grid;
  /* Overridden inline from the store: `<left>px 5px minmax(0,1fr) 5px <right>px`. */
  grid-template-columns: 240px 5px minmax(0, 1fr) 5px 300px;
  flex: 1 1 auto;
  min-height: 0;
  /*
   * No `overflow: hidden` here: the splitters are 5px wide and a focus ring on them would be clipped.
   * The panes below clip their own content instead.
   */
}

.pane {
  display: flex;
  flex-direction: column;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  background: var(--panel);
}

.pane--left {
  border-right: 1px solid var(--line);
}

.pane--right {
  border-left: 1px solid var(--line);
  overflow-y: auto;
}

.pane--canvas {
  background: var(--bg);
  padding: 12px;
}

.pane__title {
  margin: 0;
  padding: 8px 12px;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
  border-bottom: 1px solid var(--line);
  background: var(--panel-alt);
}

.pane__hint {
  margin: 10px 12px;
  color: var(--muted);
}

.canvas-host {
  flex: 1 1 auto;
  display: grid;
  place-items: center;
  min-height: 0;
  border: 1px dashed var(--line);
  border-radius: 6px;
  background: var(--panel);
}

/* ---- splitter ---------------------------------------------------------------------------- */

.splitter {
  position: relative;
  cursor: col-resize;
  background: var(--splitter);
  /* A 5px target is thin; the hit area is widened with a pseudo-element rather than by growing the
     column, which would show as a visible gap. */
  touch-action: none;
  user-select: none;
}

.splitter::after {
  content: "";
  position: absolute;
  top: 0;
  bottom: 0;
  left: -3px;
  right: -3px;
}

.splitter:hover,
.splitter:focus-visible {
  background: var(--splitter-active);
  outline: none;
}

.splitter:focus-visible {
  box-shadow: inset 0 0 0 1px var(--accent);
}

/* ---- status bar -------------------------------------------------------------------------- */

.shell__status {
  display: flex;
  align-items: center;
  gap: 6px;
  flex: 0 0 auto;
  padding: 4px 12px;
  border-top: 1px solid var(--line);
  background: var(--panel);
  color: var(--muted);
  font-size: 11px;
}

.shell__sep {
  opacity: 0.5;
}

.shell__path {
  font-family: ui-monospace, "Cascadia Mono", monospace;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.shell__warning {
  color: var(--danger);
}

/* ---- IPC debug strip (S0-2.2, living in the right pane) ---------------------------------- */

.debug {
  border-top: 1px solid var(--line);
  background: var(--panel-alt);
  padding: 8px 12px;
  margin-top: 12px;
}

.debug__bar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.debug__title {
  margin: 0 6px 0 0;
  font-size: 11px;
  font-weight: 600;
  text-transform: uppercase;
  letter-spacing: 0.08em;
  color: var(--muted);
}

.debug__bar button {
  padding: 2px 8px;
  font-size: 11px;
}

.debug__muted {
  margin: 8px 0 0;
  color: var(--muted);
  font-size: 11px;
}

.debug__line {
  margin: 8px 0 0;
  font-size: 11px;
}

.debug__message {
  margin: 4px 0 0;
  color: var(--muted);
  font-size: 11px;
}

.debug__value {
  margin: 6px 0 0;
  padding: 8px;
  max-height: 20vh;
  overflow: auto;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--bg);
  font-family: ui-monospace, "Cascadia Mono", monospace;
  font-size: 11px;
  white-space: pre-wrap;
  word-break: break-all;
}

.debug__result--error .debug__line strong,
.debug__result--error code {
  color: var(--danger);
}
```

### `apps/ui/web/tsconfig.json`

```json
{
  "$schema": "https://json.schemastore.org/tsconfig",
  "//": "Type-check project for the browser bundle only. It is separate from the package tsconfig because the package is a NodeNext library with no DOM lib, while this tree is JSX + DOM. Vite transpiles; this file is what actually checks it, so it must stay in the gate list (`pnpm --filter @stackits/ui typecheck:web`).",
  "compilerOptions": {
    "target": "ES2022",
    "lib": ["ES2023", "DOM", "DOM.Iterable"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "types": ["vite/client"],

    "jsx": "react-jsx",
    "noEmit": true,
    "allowImportingTsExtensions": true,

    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noImplicitReturns": true,
    "noFallthroughCasesInSwitch": true,
    "noUnusedLocals": true,
    "noUnusedParameters": true,
    "useUnknownInCatchVariables": true,

    "isolatedModules": true,
    "verbatimModuleSyntax": true,
    "skipLibCheck": true,
    "forceConsistentCasingInFileNames": true,

    "baseUrl": ".",
    "paths": {
      "@stackits/shared-types": ["../../packages/shared-types/src/index.ts"],
      "@stackits/core": ["../../packages/core/src/index.ts"],
      "@stackits/renderer": ["../../packages/renderer/src/index.ts"],
      "@stackits/services": ["../../packages/services/src/index.ts"],
      "@stackits/ui": ["../src/index.ts"],
      "@stackits/desktop": ["../../desktop/src/index.ts"]
    }
  },
  "include": ["**/*.ts", "**/*.tsx"]
}
```

### `apps/ui/vite.config.ts`

```ts
/**
 * Vite configuration for the Tauri webview bundle (S0-2.1).
 *
 * Two choices worth stating:
 *
 * 1. `root` is `web/`, not the package root. `apps/ui` is a TypeScript library package whose
 *    `tsc -b` output is `dist/`; the browser bundle is a separate artefact produced by a separate
 *    tool. Keeping the browser entry in its own directory means `pnpm -r build` never tries to
 *    type-check JSX with a NodeNext config, and Vite never treats `dist/` as input.
 * 2. The `@stackits/*` aliases point at `src/`, mirroring `vitest.config.ts`. Without them
 *    `pnpm tauri dev` on a clean clone resolves the workspace packages through their `exports`
 *    field and fails until something has run `tsc -b`. The build gate is still `tsc -b`; the alias
 *    only removes an ordering requirement from the dev loop.
 * 3. `base: "./"` is what Tauri requires for a packaged build: the webview loads the bundle from
 *    a custom `tauri://` origin, so absolute `/assets/...` URLs would point at the filesystem root.
 *    Vite still produces relative asset URLs regardless of where the bundle is copied.
 */
import { fileURLToPath } from "node:url";

import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const fromRoot = (relativePath: string): string =>
  fileURLToPath(new URL(relativePath, import.meta.url));

/** Fixed so `tauri.conf.json`'s `devUrl` and `beforeDevCommand` cannot drift apart. */
const DEV_PORT = 5183;

export default defineConfig({
  base: "./",
  root: fromRoot("./web"),
  plugins: [react()],
  clearScreen: false,
  server: {
    port: DEV_PORT,
    // Tauri's devUrl is a fixed string; silently moving to 5184 would leave the webview blank.
    strictPort: true,
    // The webview loads from localhost, not from the Vite host; a cross-origin bind only helps
    // when debugging on a second device.
    host: "127.0.0.1",
    watch: {
      // `src-tauri` is watched by the Tauri CLI itself; watching it here would trigger a full
      // page reload for every Rust edit.
      ignored: ["**/src-tauri/**"],
    },
  },
  build: {
    outDir: fromRoot("./dist/web"),
    emptyOutDir: true,
    // WebView2 is evergreen and WKWebView tracks the OS; no legacy transpilation is needed.
    target: "es2022",
    sourcemap: true,
  },
  resolve: {
    alias: [
      {
        find: /^@stackits\/shared-types$/,
        replacement: fromRoot("../../packages/shared-types/src/index.ts"),
      },
      {
        find: /^@stackits\/core$/,
        replacement: fromRoot("../../packages/core/src/index.ts"),
      },
      {
        find: /^@stackits\/renderer$/,
        replacement: fromRoot("../../packages/renderer/src/index.ts"),
      },
      {
        find: /^@stackits\/services$/,
        replacement: fromRoot("../../packages/services/src/index.ts"),
      },
      { find: /^@stackits\/desktop$/, replacement: fromRoot("../desktop/src/index.ts") },
      { find: /^@stackits\/ui$/, replacement: fromRoot("./src/index.ts") },
    ],
  },
});
```

### `apps/ui/src/tauri-bridge.ts`

```ts
/**
 * The typed bridge between the React shell and the Rust host (S0-2.1).
 *
 * Three jobs, and nothing else:
 *
 * 1. **Detect the host.** `probeHost()` from `@stackits/desktop` already answers "is Tauri injecting
 *    its internals?", so the shell reuses that decision instead of inventing a second one. Opening
 *    the same bundle in a plain browser has to work (Vite dev without Tauri, and the future browser
 *    test harness), which means every call below has a non-host answer rather than an exception.
 * 2. **Name the commands and their result shapes.** These interfaces mirror the Rust structs in
 *    `apps/desktop/src-tauri/src/commands.rs` field for field. They are declared here rather than
 *    derived from the Rust source because a code generator is a bigger machine than one file of
 *    literal types; the contract test in `apps/desktop/test/bridge.test.ts` is what keeps them
 *    aligned, and `contract_probe` is the runtime cross-check.
 * 3. **Turn a rejected invoke into a typed error.** Business calls now go through
 *    `@stackits/services`'s `invokeCommand`, which normalises any rejection into an `AppIpcError`
 *    with a stable `code` (rule 12). The frontend branches on `code` and never parses `message`.
 *
 * ## Position in the IPC stack (S0-2.2)
 *
 * This module is the *business* half of the frontend's IPC surface; `packages/services/src/ipc/`
 * is the transport half:
 *
 * ```
 * App.tsx / DebugPanel.tsx
 *        │
 *        ├── @stackits/ui (this file)      business commands: dialogs, recents, menus, probes
 *        │        │
 *        │        └── invokeCommand()  ──┐
 *        │                              │
 *        └── @stackits/services/ipc ─────┤  substrate commands: ping, echo, getAppInfo, logError
 *                 │                     │
 *                 └── IpcTransport ─────┘
 *                          │  bound once, below, to @tauri-apps/api's invoke
 *                          ▼
 *              Rust: ipc::commands  /  crate::commands
 * ```
 *
 * The transport binding lives here rather than in `@stackits/services` because the services
 * package has to stay runnable in plain Node (see `ipc/invoke.ts`); the shell is the one module
 * that knows which runtime it is loaded into.
 */

import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

import { probeHost } from "@stackits/desktop";
import {
  getAppInfo as getAppInfoFromHost,
  invokeCommand,
  setIpcTransport,
  toAppIpcError,
} from "@stackits/services";
import { type AppError, type AppInfo } from "@stackits/shared-types";

/**
 * Bind the real runtime to the transport layer (S0-2.2).
 *
 * The services package deliberately does not import `@tauri-apps/api` (see `ipc/invoke.ts`), so the
 * shell performs the one binding at import time. `invoke` is left unadapted: its signature already
 * matches `IpcTransport`.
 */
setIpcTransport((command, args) => invoke<unknown>(command, args));

/** Result of the "open" command. Mirrors `commands::PickedFile`. */
export interface PickedFile {
  /** Absolute path the user chose. */
  readonly path: string;
  /** Lower-cased extension, always `svg` or `stackits`. */
  readonly extension: string;
  /** True when the path was already the first recent entry. */
  readonly alreadyCurrent: boolean;
}

/** Result of the "save" command. Mirrors `commands::SaveTarget`. */
export interface SaveTarget {
  /** Absolute path including the `.stackits` extension. */
  readonly path: string;
  /** True when the target already existed. */
  readonly overwrote: boolean;
}

// `AppError` is the S0-1.3 contract type, imported rather than restated: a second declaration
// would be a second truth for the error shape, which rule 11 forbids.

/** One recent entry. Mirrors `commands::RecentFile` (camelCase at the IPC boundary). */
export interface RecentFile {
  /** Normalised absolute path. */
  readonly path: string;
  /** Human-readable name, usually the last path component. */
  readonly name: string;
}

/**
 * Static host information.
 *
 * Re-exported from the contract rather than declared again: `get_app_info` answers with the
 * `stackits_contracts::AppInfo` struct, whose only truth is the zod schema in
 * `@stackits/shared-types/src/contracts/ipc.ts` (rule 11). A local interface here would be a second
 * declaration of the same wire shape — and the one that drifts first.
 */
export type { AppInfo } from "@stackits/shared-types";

/** Menu action names, matching `events::MenuActionName` on the Rust side. */
export type MenuActionName =
  | "open"
  | "open-recent"
  | "save"
  | "save-as"
  | "undo"
  | "redo"
  | "zoom-in"
  | "zoom-out"
  | "zoom-fit"
  | "about";

/** Payload of the `stackits://menu` event. Mirrors `events::MenuEventPayload`. */
export interface MenuEventPayload {
  readonly action: MenuActionName;
  readonly id: string;
  /** Present only for `open-recent`. */
  readonly path?: string;
}

/** Event name the Rust host emits for a menu click. */
export const MENU_EVENT = "stackits://menu";

/** True when the bundle is running inside the Tauri webview. */
export function isDesktopHost(): boolean {
  return probeHost().isDesktop;
}

/**
 * Narrow an unknown rejection to {@link AppError}.
 *
 * Tauri rejects with the serialised error value, so in practice this is always an object with a
 * `code`. The check exists because a transport failure (a command that does not exist, a webview
 * crash) rejects with a string instead, and pretending otherwise would hide that class of bug.
 *
 * Since S0-2.2 the normalisation itself lives in `@stackits/services` (`toAppIpcError`), which is
 * where every command call now routes. This wrapper keeps the narrower `AppError` result the rest
 * of the shell already consumes, so callers are not forced to know whether an error came from the
 * transport layer or from the host.
 */
export function toAppError(error: unknown): AppError {
  const normalised = toAppIpcError(error);
  return {
    code: normalised.code,
    message: normalised.message,
    ...(normalised.detail === undefined ? {} : { detail: normalised.detail }),
  };
}

/** Open the native file dialog. Resolves `null` in a plain browser. */
export async function pickOpenFile(): Promise<PickedFile | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<PickedFile>("pick_open_file");
}

/** Open the native save dialog. Resolves `null` in a plain browser. */
export async function pickSaveFile(suggestedName?: string): Promise<SaveTarget | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<SaveTarget>(
    "pick_save_file",
    suggestedName === undefined ? {} : { suggestedName },
  );
}

/** Read the recent-file list. Resolves `[]` in a plain browser. */
export async function listRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("list_recent_files");
}

/** Add a path to the recent list. Resolves `[]` in a plain browser. */
export async function pushRecentFile(path: string): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("push_recent_file", { path });
}

/** Drop entries whose files are gone. Resolves `[]` in a plain browser. */
export async function pruneRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("prune_recent_files");
}

/** Empty the recent list. No-op in a plain browser. */
export async function clearRecentFiles(): Promise<void> {
  if (!isDesktopHost()) return;
  await invokeCommand<null>("clear_recent_files");
}

/** Story-named open dialog. Resolves `null` in a plain browser or on cancel. */
export async function openSvgDialog(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string | null>("open_svg_dialog");
}

/** Story-named save dialog. Resolves `null` in a plain browser or on cancel. */
export async function saveStackitsDialog(suggestedName?: string): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string | null>("save_stackits_dialog", {
    suggestedName: suggestedName ?? null,
  });
}

/** Read recent files in the story's `Vec<RecentFile>` shape. */
export async function getRecentFiles(): Promise<RecentFile[]> {
  if (!isDesktopHost()) return [];
  return invokeCommand<RecentFile[]>("get_recent_files");
}

/** Add a path to the recent list; rejects with a stable `AppError` on failure. */
export async function addRecentFile(path: string): Promise<void> {
  if (!isDesktopHost()) return;
  await invokeCommand<null>("add_recent_file", { path });
}

/** Static host metadata for Help > About. */
export async function getAppInfo(): Promise<AppInfo | null> {
  if (!isDesktopHost()) return null;
  return getAppInfoFromHost();
}

/**
 * Subscribe to menu clicks.
 *
 * Resolves to an unsubscribe function even in a plain browser, so callers never branch on the host.
 */
export async function onMenuEvent(
  handler: (payload: MenuEventPayload) => void,
): Promise<UnlistenFn> {
  if (!isDesktopHost()) {
    return () => {
      // Nothing was subscribed; the returned shape stays stable for callers.
    };
  }
  return listen<MenuEventPayload>(MENU_EVENT, (event) => {
    handler(event.payload);
  });
}

/**
 * Call the `stackits-geom` reachability probe (S0-1.4).
 *
 * Resolves `null` in a plain browser, matching every other command here: the shell must not have to
 * ask whether a host exists before asking a question of it.
 */
export async function geomPing(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string>("geom_ping");
}

/** Call the `stackits-font` reachability probe (S0-1.4). Resolves `null` in a plain browser. */
export async function fontPing(): Promise<string | null> {
  if (!isDesktopHost()) return null;
  return invokeCommand<string>("font_ping");
}
```

### `apps/ui/src/index.ts`

```ts
/**
 * @stackits/ui
 *
 * Composition root for the editor shell. The only package permitted to depend on all others.
 *
 * What lives here is framework-free: the boot path, the host bridge, and the layout/store/theme logic
 * behind the React tree. The React components themselves live in `web/`, because this package is a
 * NodeNext library with `lib: ["ES2023"]` and no JSX — a `.tsx` here would need the package's whole
 * build story changed for one directory. The dependency direction is still one-way: `web/` imports
 * `@stackits/ui`, never the reverse.
 */

export * from "./boot.js";
export * from "./tauri-bridge.js";

export * from "./layout/metrics.js";
export * from "./theme.js";
export * from "./storage.js";

export * from "./stores/app-store.js";
export * from "./stores/document-store.js";
export * from "./stores/history-store.js";
export * from "./stores/editor-stores.js";

export * from "./shortcuts/bindings.js";
```

## 6. 前后端契约对齐测试

### `apps/ui/test/tauri-bridge.test.ts`

```ts
/**
 * Host-bridge contract tests (S0-2.1).
 *
 * `apps/ui/src/tauri-bridge.ts` declares the shape of every command result and of the menu event.
 * Those declarations are a mirror of Rust structs, and a mirror nobody checks is a second truth —
 * exactly what architecture rule 11 forbids. Two checks keep it honest:
 *
 * 1. the menu action names are read out of `apps/desktop/src-tauri/src/events.rs` as text and
 *    compared with the TypeScript union, so adding a menu item on one side only fails here;
 * 2. the command names invoked by the bridge are compared with the names registered in
 *    `tauri::generate_handler!`, so a renamed Rust command cannot ship a dead `invoke` call.
 *
 * The regexes below are the 防错自检 D case for this story: each has exactly the capture groups it
 * indexes, and every match is asserted non-empty, because a regex that silently matches nothing
 * would make both sides look equal.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  fontPing,
  geomPing,
  MENU_EVENT,
  toAppError,
  type MenuActionName,
} from "../src/tauri-bridge.js";

const REPO_ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const EVENTS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/events.rs`;
const COMMANDS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/commands.rs`;
const IPC_COMMANDS_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/ipc/commands.rs`;
const LIB_RS = `${REPO_ROOT}apps/desktop/src-tauri/src/lib.rs`;
const BRIDGE_TS = `${REPO_ROOT}apps/ui/src/tauri-bridge.ts`;

/**
 * Read a file as UTF-8 text.
 *
 * @param path - Absolute path to read.
 * @returns The file contents.
 */
function readText(path: string): string {
  return readFileSync(path, "utf8");
}

/**
 * Extract the kebab-case wire names from the Rust `MenuActionName` enum.
 *
 * The enum carries `#[serde(rename_all = "kebab-case")]`, so the variant identifier is the only
 * text needed: `ZoomIn` becomes `zoom-in` by serde's own rule, which the test re-implements rather
 * than trusting. One capture group, indexed at 1.
 *
 * @returns The lower-case kebab names in declaration order.
 */
function rustMenuActionNames(): string[] {
  const source = readText(EVENTS_RS);
  const block = /pub enum MenuActionName\s*\{([\s\S]*?)\n\}/.exec(source);
  expect(block, "MenuActionName enum should exist in events.rs").not.toBeNull();
  const body = block?.[1] ?? "";
  const names: string[] = [];
  const variant = /^\s*([A-Z][A-Za-z0-9]*)\s*,/gm;
  for (const match of body.matchAll(variant)) {
    const identifier = match[1];
    if (identifier === undefined) continue;
    names.push(identifier.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase());
  }
  expect(names.length, "MenuActionName should declare at least one variant").toBeGreaterThan(0);
  return names;
}

/**
 * Extract the command names registered with `tauri::generate_handler!`.
 *
 * @returns The command identifiers in registration order.
 */
function registeredCommands(): string[] {
  const source = readText(LIB_RS);
  const handler = /generate_handler!\s*\[([\s\S]*?)\]/.exec(source);
  expect(handler, "the builder should call generate_handler!").not.toBeNull();
  const body = handler?.[1] ?? "";
  const names = body
    .split(",")
    .map((entry) => entry.trim())
    // Entries are written as `commands::pick_open_file`; only the final segment is the command name.
    .map((entry) => entry.split("::").at(-1) ?? "")
    .filter((entry) => entry.length > 0);
  expect(names.length, "at least one command should be registered").toBeGreaterThan(0);
  return names;
}

/**
 * Extract the command names the bridge actually invokes.
 *
 * Since S0-2.2 the bridge reaches the host two ways, and both count:
 *
 * * `invoke<T>("name")` — the raw Tauri call, now used only to bind the transport itself;
 * * `invokeCommand<T>("name")` — the shell's business calls, which route through
 *   `@stackits/services`'s transport.
 *
 * Matching only the first form would have found zero commands after the rewire and made the
 * registration check pass vacuously — the exact failure 防错自检 D warns about. The `[^>]*` in each
 * pattern is a single capture group (index 1) holding the command name.
 *
 * @returns The identifiers passed to either call form.
 */
function invokedCommands(): string[] {
  const source = readText(BRIDGE_TS);
  const names: string[] = [];
  const call = /(?:invokeCommand|invoke)<[^>]*>\(\s*"([a-z0-9_]+)"/g;
  for (const match of source.matchAll(call)) {
    const name = match[1];
    if (name !== undefined) names.push(name);
  }
  expect(names.length, "the bridge should invoke at least one command").toBeGreaterThan(0);
  return names;
}

describe("menu event contract", () => {
  it("uses the same action names as the Rust enum", () => {
    // The union in the bridge is the compile-time list; this literal keeps the test honest when
    // someone edits the type without editing the Rust side.
    const typescriptNames: MenuActionName[] = [
      "open",
      "open-recent",
      "save",
      "save-as",
      "undo",
      "redo",
      "zoom-in",
      "zoom-out",
      "zoom-fit",
      "about",
    ];

    expect(rustMenuActionNames()).toEqual(typescriptNames);
  });

  it("emits on the event name the frontend listens to", () => {
    expect(readText(EVENTS_RS)).toContain(`"${MENU_EVENT}"`);
    expect(MENU_EVENT).toBe("stackits://menu");
  });
});

describe("command registration", () => {
  it("registers every command the bridge invokes", () => {
    const registered = new Set(registeredCommands());
    const missing = invokedCommands().filter((name) => !registered.has(name));
    expect(missing).toEqual([]);
  });

  it("declares each invoked command in a Rust command module", () => {
    // Business commands live in `commands.rs`; the S0-2.2 substrate commands live in
    // `ipc/commands.rs`. Both are real modules of the same crate, so the check searches both
    // rather than forcing the substrate commands into an unrelated file.
    const sources = [readText(COMMANDS_RS), readText(IPC_COMMANDS_RS)];
    for (const name of invokedCommands()) {
      // Sync and async commands are both legal; what matters is the `pub fn` + name + `(` sequence.
      const declaration = new RegExp(`pub (?:async )?fn ${name}\\(`, "u");
      const found = sources.some((source) => declaration.test(source));
      expect(found, `${name} should be a #[tauri::command]`).toBe(true);
    }
  });
});

describe("toAppError", () => {
  it("passes a host error through with its code", () => {
    const error = toAppError({
      code: "PROJECT_CORRUPT",
      message: "The file does not exist: /tmp/a.svg",
    });

    expect(error.code).toBe("PROJECT_CORRUPT");
    expect(error.message).toContain("does not exist");
    expect("detail" in error).toBe(false);
  });

  it("keeps a detail payload when one is present", () => {
    const error = toAppError({
      code: "IPC_INVALID_ARG",
      message: "bad argument",
      detail: { field: "path" },
    });

    expect(error.detail).toEqual({ field: "path" });
  });

  it("falls back to IPC_INVALID_ARG for a transport-level string rejection", () => {
    // A command that does not exist rejects with a string, not with an AppError. Reporting it as
    // IPC_INVALID_ARG keeps rule 12 ("only stable codes") true even for that class of failure.
    const error = toAppError("command pick_open_file not found");

    expect(error.code).toBe("IPC_INVALID_ARG");
    expect(error.message).toBe("command pick_open_file not found");
  });

  it("does not invent a code for an unrecognised object", () => {
    const error = toAppError({ unexpected: true });

    expect(error.code).toBe("IPC_INVALID_ARG");
    expect(error.message).toBe("The host returned an unrecognised error");
  });
});

describe("crate probes (S0-1.4)", () => {
  it("are inert outside a host rather than throwing", async () => {
    // `invoke` is never reached when `probeHost()` says no, so the probes resolve `null` in a plain
    // browser. Asserting that keeps the "every command has a non-host answer" rule honest for the
    // two commands that return a bare string rather than a list.
    expect(await geomPing()).toBeNull();
    expect(await fontPing()).toBeNull();
  });
});
```

## 7. 工具链与 workspace 变更

### `rust-toolchain.toml`

```toml
# Pins the Rust toolchain for every contributor and for CI (V2.2 工具链 requirement).
#
# Why pin at all: `rust-version` in Cargo.toml is only a *declaration* — cargo checks it and then
# compiles with whatever rustc is on PATH. A pinned toolchain makes "compiles on my machine" mean
# the same thing everywhere, and it is what lets the MSRV-aware dependency choices below
# (Tauri 2.11.x rather than 2.13.x) stay valid.
#
# Why 1.87.0 specifically: it is the first stable release that carries every std API the crates
# already use (`u64::is_multiple_of`), and it keeps `[workspace.lints]` priority ordering and the
# Tauri 2.11 series' MSRV (1.77.2) comfortably satisfied.
#
# Upgrading: bump `channel` here and `rust-version` in Cargo.toml in the same commit, then run the
# full gate list — a toolchain bump that is not accompanied by a gate run is not a bump, it is a
# guess.
[toolchain]
channel = "1.87.0"
components = ["rustfmt", "clippy"]
# `minimal` covers rustc/cargo/std; rust-src and the docs are not needed to build or test.
profile = "minimal"
```

### `Cargo.toml`

```toml
[workspace]
resolver = "3"
# Resolver 3 is MSRV-aware: `cargo update` refuses to pick a version whose `rust-version` exceeds
# the workspace's. Without it, adding a Tauri dependency silently pulls `tauri-utils 2.11`,
# `wry 0.58` and `time 0.3.55`, all of which need rustc >= 1.88 - and the failure surfaces as an
# unreadable wall of "requires rustc 1.92" instead of "this version is too new for you". With it,
# cargo picks the newest version each dependency can actually compile under 1.87.0.
members = [
    "crates/contracts",
    "crates/parser",
    "crates/geom",
    "crates/font",
    "crates/license",
    "apps/desktop/src-tauri",
]
# S0-2.1: `default-members` keeps the reusable libraries as the *default* selection for bare
# `cargo test` / `cargo clippy` / `cargo build`. Adding the Tauri crate to `members` (above) puts it
# in one lockfile and one target directory, but the app crate pulls in the whole webview tree, so a
# routine `cargo test` on a library change must not compile it. `cargo metadata --no-deps` reports
# these under `workspace_default_members`. Note that an explicit `--workspace` selects *all*
# members and therefore still includes the app crate: that flag overrides `default-members` by
# Cargo's design, and `cargo build --workspace` is exactly the deliberate full-build path.
#
# S0-1.4 grew the library selection from four to five: `stackits-contracts` joined `members` and
# `default-members`, because it is now the bottom of the crate graph that the other four build on.
default-members = [
    "crates/contracts",
    "crates/parser",
    "crates/geom",
    "crates/font",
    "crates/license",
]
# S0-1.1 pinned this to exactly four crates so that `cargo build --workspace` could not silently
# grow. S0-2.1 restores the deferred Tauri host, and it is a member on purpose: one lockfile, one
# `target/` directory shared by every crate, and `cargo clippy --workspace` covering the app crate
# too. It is an *application* crate under `apps/`, not a library under `crates/` - the split is what
# keeps "four reusable libraries" readable at a glance. See ADR 0001, "Workspace membership".
#
# The app crate is only buildable with the Tauri CLI's environment present; it still compiles as a
# plain crate, which is what `cargo build --workspace` exercises here.
exclude = []

[workspace.package]
version = "0.1.0"
edition = "2021"
rust-version = "1.87"
license = "MIT OR Apache-2.0"
publish = false

[workspace.dependencies]
# S0-1.4: the bottom of the crate graph. Everything below depends on it, so it is declared first.
stackits-contracts = { path = "crates/contracts" }
stackits-geom = { path = "crates/geom" }
stackits-parser = { path = "crates/parser" }
stackits-font = { path = "crates/font" }
# Only the dependencies a sibling crate actually consumes live here. `stackits-license` is
# intentionally absent: nothing depends on it yet, and cargo warns about every unused workspace
# dependency. `stackits-parser` joined in S0-2.1, when the Tauri host started reusing the contract
# types - and S0-1.4 moved those shared types down into `stackits-contracts`. `stackits-font`
# joined in S0-1.4, when the desktop crate started calling it from the `font_ping` probe; the
# `geom_ping` probe is why `stackits-geom` is reachable from the app crate too.
# S0-1.1: quick-xml backs the streaming SVG parser in `stackits-parser`.
quick-xml = "0.42"
# S0-1.4 geometry: kurbo is Apache-2.0 OR MIT and carries the affine/rect/point maths that
# `stackits-geom` exposes under project-owned types.
kurbo = "0.13.1"
# S0-1.4 font metrics: allsorts is Apache-2.0 (architecture rule 10 permits it; the story records
# the rationale). Default features pull `flate2` with its C zlib backend, which would need a C
# toolchain on every build host; `flate2_rust` selects the pure-Rust backend instead.
allsorts = { version = "0.17.0", default-features = false, features = ["flate2_rust"] }
# serde/serde_json came with S0-1.3: serde derives power the cross-language contract structs and
# serde_json drives the bidirectional fixture tests. Both are MIT or Apache-2.0 licensed, so
# architecture rule 10 (no paid production dependency) still holds.
serde = { version = "1", features = ["derive"] }
serde_json = "1"
# S0-2.2: `tracing` is the structured event API the Rust half of the log file is written through.
# MIT (rule 10). Only the facade is needed: `logging.rs` implements `tracing::Subscriber` directly,
# so `tracing-subscriber` and `tracing-appender` are deliberately *not* dependencies - see that
# module's docs for why.
# `tracing` facade, MIT. 0.1 is the whole publishing line, so a caret range cannot cross a break.
tracing = "0.1"
# --- S0-2.1: the Tauri host -------------------------------------------------------------------
# Pinned to 2.11.x, not the 2.13.x that `"2"` would resolve to today. tauri 2.12+ raises its MSRV
# to 1.92, and this workspace pins 1.87.0 in `rust-toolchain.toml`. The whole point of a pinned
# toolchain is that `cargo build` either works everywhere or fails loudly here; letting cargo pick
# a version that needs a newer rustc would push that failure onto whoever builds next. All six
# crates below are MIT OR Apache-2.0 (architecture rule 10).
tauri = "2.11"
tauri-build = "2.6"
tauri-plugin-single-instance = "2.4"
tauri-plugin-dialog = "2.7"
tauri-plugin-fs = "2.5"
tauri-plugin-window-state = "2.4"
tauri-plugin-store = "2.4"
# Lint policy shared by every crate. Crates opt in with `[lints] workspace = true`.
# Warnings here are CI-visible; only correctness-level lints are denied so that a new
# pedantic suggestion in a future clippy release cannot turn the build red on its own.
[workspace.lints.rust]
unsafe_code = "forbid"
missing_docs = "warn"
rust_2018_idioms = { level = "warn", priority = -1 }
unreachable_pub = "warn"

[workspace.lints.clippy]
pedantic = { level = "warn", priority = -1 }
doc_markdown = "allow"
module_name_repetitions = "allow"
must_use_candidate = "allow"
missing_errors_doc = "allow"
missing_panics_doc = "allow"
cast_precision_loss = "allow"
cast_possible_truncation = "allow"
cast_sign_loss = "allow"
# AFM advance tables legitimately assign the same width to many glyphs (`' '` and `'!'` are both
# 278 units). Collapsing those arms into ranges would obscure the table against the AFM spec,
# which is the reference a reviewer checks character by character.
match_same_arms = "allow"
unwrap_used = "warn"
expect_used = "warn"
panic = "warn"

[profile.release]
opt-level = 3
lto = "thin"
codegen-units = 1
panic = "abort"
```

### `apps/desktop/package.json`

```json
{
  "name": "@stackits/desktop",
  "version": "0.0.0",
  "private": true,
  "description": "Tauri desktop host: Rust application crate in src-tauri/ plus the host-probe boundary",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean",
    "tauri": "tauri",
    "dev": "tauri dev",
    "build:app": "tauri build",
    "check:rust": "cargo check --manifest-path src-tauri/Cargo.toml"
  },
  "devDependencies": {
    "@tauri-apps/cli": "^2.13.0"
  }
}
```

### `apps/ui/package.json`

```json
{
  "name": "@stackits/ui",
  "version": "0.0.0",
  "private": true,
  "description": "Stackits editor shell (composition root; the React tree lives in web/)",
  "license": "MIT OR Apache-2.0",
  "type": "module",
  "main": "./dist/index.js",
  "types": "./dist/index.d.ts",
  "exports": {
    ".": {
      "types": "./dist/index.d.ts",
      "import": "./dist/index.js"
    }
  },
  "files": [
    "dist"
  ],
  "sideEffects": false,
  "scripts": {
    "build": "tsc -b",
    "clean": "tsc -b --clean",
    "dev:web": "vite --config vite.config.ts",
    "build:web": "vite build --config vite.config.ts",
    "typecheck:web": "tsc -p web/tsconfig.json --noEmit"
  },
  "dependencies": {
    "@stackits/core": "workspace:*",
    "@stackits/desktop": "workspace:*",
    "@stackits/renderer": "workspace:*",
    "@stackits/services": "workspace:*",
    "@stackits/shared-types": "workspace:*",
    "@tauri-apps/api": "^2.13.0",
    "react": "^18.3.1",
    "react-dom": "^18.3.1",
    "zustand": "^5.1.0"
  },
  "devDependencies": {
    "@testing-library/react": "^16.3.3",
    "@testing-library/user-event": "^14.6.14",
    "@types/react": "^18.3.32",
    "@types/react-dom": "^18.3.7",
    "@vitejs/plugin-react": "^5.2.0",
    "jsdom": "^27.4.0",
    "vite": "^8.4.1"
  }
}
```

## 8. 门禁配置与文档

### `eslint.config.mjs`

```js
// ESLint flat config (S0-1.1).
//
// Design notes:
// * `recommendedTypeChecked` rather than `strictTypeChecked`: the strict preset enables rules such
//   as `no-unnecessary-condition` whose verdicts shift with checker improvements, and a lint gate
//   that goes red on a dependency upgrade is a gate people learn to bypass.
// * The type-checked preset is scoped to `src`/`apps` TypeScript explicitly. `tseslint.configs.*`
//   entries carry no `files` key, so spreading one at the top level attaches the TypeScript parser
//   to `.cjs`/`.mjs` files no tsconfig covers, and ESLint then dies with "you have used a rule
//   which requires type information" instead of linting anything.
// * Test files are linted without type information on purpose. They live outside each package's
//   `tsconfig.json` include (so `tsc -b` never emits test code), which also means the type checker
//   has no project for them; `pnpm typecheck:tests` covers them via `tsconfig.test.json` instead.
// * Prettier owns formatting; `eslint-config-prettier` is last so the two never disagree.

import js from "@eslint/js";
import prettier from "eslint-config-prettier";
import globals from "globals";
import tseslint from "typescript-eslint";

/** Type-checked sources: production TypeScript only, including the JSX tree of the shell. */
const SOURCE_TS = [
  "packages/**/src/**/*.ts",
  "apps/**/src/**/*.ts",
  "apps/**/web/**/*.ts",
  "apps/**/web/**/*.tsx",
];

/** Re-scope a typescript-eslint preset to the checked sources. */
const forSources = (configs) => configs.map((config) => ({ ...config, files: SOURCE_TS }));

/** Re-scope a preset to test files, which are outside every package tsconfig. */
const forTests = (configs) => configs.map((config) => ({ ...config, files: ["**/test/**/*.ts"] }));

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/dist/**",
      "**/build/**",
      "**/coverage/**",
      "**/target/**",
      "benchmarks/derived/**",
      "**/*.d.ts",
    ],
  },

  // ---- JavaScript (scripts, benchmark runner, config files) -------------------------------
  {
    files: ["**/*.{js,mjs,cjs}"],
    ...js.configs.recommended,
    languageOptions: {
      ecmaVersion: 2023,
      sourceType: "module",
      globals: { ...globals.node },
    },
    rules: {
      ...js.configs.recommended.rules,
      "no-console": "off",
      eqeqeq: ["error", "always", { null: "ignore" }],
      "no-var": "error",
      "prefer-const": "error",
    },
  },

  // ---- TypeScript: parser for every .ts file, type information only for sources --------------
  // The base preset attaches the parser without asking for type information, so config files and
  // tests (which no package tsconfig covers) are still parseable. The type-checked preset is then
  // layered on top for production sources only.
  ...tseslint.configs.recommended.map((config) => ({ ...config, files: ["**/*.{ts,tsx}"] })),
  ...forSources(tseslint.configs.recommendedTypeChecked),
  {
    files: SOURCE_TS,
    languageOptions: {
      parserOptions: {
        projectService: true,
        tsconfigRootDir: import.meta.dirname,
      },
    },
    rules: {
      // Project rule: no `any` anywhere. `strict` alone still permits an explicit `any`.
      "@typescript-eslint/no-explicit-any": "error",
      "@typescript-eslint/no-unsafe-assignment": "error",
      "@typescript-eslint/no-unsafe-member-access": "error",
      "@typescript-eslint/no-unsafe-return": "error",
      "@typescript-eslint/no-unsafe-argument": "error",
      "@typescript-eslint/no-unsafe-call": "error",

      "@typescript-eslint/consistent-type-imports": [
        "error",
        { prefer: "type-imports", fixStyle: "separate-type-imports" },
      ],
      "@typescript-eslint/consistent-type-exports": "error",
      "@typescript-eslint/explicit-module-boundary-types": "error",
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": "error",
      "@typescript-eslint/switch-exhaustiveness-check": "error",
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
      "@typescript-eslint/no-non-null-assertion": "error",

      "no-console": "warn",
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },

  // ---- Test TypeScript (no type information available) ------------------------------------
  ...forTests(tseslint.configs.recommended),
  {
    files: ["**/test/**/*.ts"],
    rules: {
      // Tests narrow shapes production code already narrowed; restating it is noise.
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-explicit-any": "error",
      "no-console": "off",
      eqeqeq: ["error", "always", { null: "ignore" }],
    },
  },

  // ---- Miscellaneous repo scripts ---------------------------------------------------------
  {
    files: ["scripts/**/*.mjs", "**/*.config.ts", "vitest.config.ts"],
    rules: {
      "no-console": "off",
    },
  },

  prettier,
);
```

### `.gitignore`

```text
# Dependencies
node_modules/
.pnpm-store/
.pnpm-debug.log*

# Build output
dist/
build/
out/
*.tsbuildinfo

# Rust
target/
**/*.rs.bk
Cargo.lock.bak

# Tauri regenerates the permission schemas from the plugin manifests on every build.
apps/desktop/src-tauri/gen/schemas/

# Verification screenshots
#
# Local evidence for a story's ACs (window geometry, native dialogs). PNGs of a
# 1536x864 desktop are a few hundred KB each and say nothing a reviewer can grep,
# so they stay out of history; the story's delivery document carries the facts.
.shots/

# Benchmark corpus
#
# B1-B5 are reproducible from fixed seeds with `pnpm bench:gen`, so committing
# 5-50 MiB SVGs would bloat history for no gain. `manifest.json` IS tracked:
# any drift in the generator shows up there as a reviewable diff.
benchmarks/files/B1-matplotlib-multipanel.svg
benchmarks/files/B2-ai-path-explosion.svg
benchmarks/files/B3-inkscape-deep-nesting.svg
benchmarks/files/B4-katex-formulas.svg
benchmarks/files/B5-extreme-50mb.svg
benchmarks/files/real/

# Benchmark artifacts
benchmarks/derived/*.json
benchmarks/derived/fixtures/
benchmarks/derived/*.svg

# Test / coverage output
coverage/
playwright-report/
test-results/
.vitest/

# Editor / OS
.vscode/*
!.vscode/extensions.json
.idea/
*.swp
.DS_Store
Thumbs.db
desktop.ini

# Local secrets (never committed; rule 7)
.env
.env.*
!.env.example
*.pem
*.key

# Logs
*.log
npm-debug.log*
pnpm-debug.log*

# Scratch files used to pass a multi-line commit message to `git commit -F`
.git-msg*.txt
```

### `.prettierignore`

```text
node_modules
dist
build
coverage
target
benchmarks/derived
pnpm-lock.yaml
*.tsbuildinfo

# Generated review artefacts (scripts/bundle-story.mjs). Formatting them would rewrite the
# embedded file contents that are the whole point of the document.
docs/story-*-files.md

# Bidirectional contract fixtures are generated by the test suite with JSON.stringify;
# reformatting them here would be undone on the next `pnpm test` run.
packages/shared-types/src/contracts/__fixtures__

# Generated S0-1.3 review artefact (scripts/bundle-story-s0-1-3.mjs).
docs/story-S0-1.3-files.md

# Tauri regenerates these from the plugin manifests on every `tauri dev`/`tauri build`; they
# are inputs to the build, not sources, and their formatting is the CLI's business.
apps/desktop/src-tauri/gen/schemas

# AGENTS.md 第一节是【P0总纲】原文，要求逐字保留；Prettier 会在【…】标题后插入空行、
# 把列表重排，等于改写约束文本本身。这个文件由人工维护，不交给格式化工具。
AGENTS.md
```

### `docs/adr/0001-monorepo.md`

```markdown
# ADR 0001 — Monorepo layout and package boundaries

- Status: Accepted
- Date: 2026-12-06
- Deciders: Stackits core team
- Story: S0-1.1

## Context

Stackits is a desktop SVG editor with four constraints that pull the packaging in different
directions:

1. **Offline-first** — no service may be assumed at runtime, so every capability must ship in the
   binary. That rules out splitting functionality into separately-deployed services and makes the
   _process_ boundary, not the network boundary, the interesting one.
2. **50 MB / 200 000 nodes must stay fluid** — the expensive work (SVG scanning, geometry) has to
   live in Rust, which means the repo is polyglot and needs an explicit rule about which side owns
   what.
3. **The document model must survive the renderer** — the product must be able to swap or upgrade
   Konva without touching project files. This is only enforceable if the model is in a package that
   _cannot_ import the renderer.
4. **Buyout licensing** — the dependency surface must stay small and auditable, so a large
   "framework" package that bundles everything is a liability.

The alternative we rejected was a single `src/` tree with path aliases. It is simpler to start and
becomes unmaintainable the moment two areas need different tsconfig `lib` sets (Node-side services
vs DOM-side renderer) or different test environments.

## Decision

Use a pnpm workspace with **five TypeScript packages, two app shells, and four Rust crates**, with
dependency direction enforced by `dependency-cruiser` in CI.

```
apps/desktop          Tauri 2 shell — the only thing that may talk to the OS
apps/ui               React editor surface — composition root, may import everything
packages/shared-types Document model + Renderer interface contract — imports nothing
packages/core         Traversal, ids, transforms — imports shared-types only
packages/renderer     Renderer abstraction + backends — imports shared-types only
packages/services     Parsing hand-off, history, import policy, licensing — imports core + shared-types
crates/parser         quick-xml streaming SVG parse (Rust)
crates/geom           Mat2D, RDP simplification (Rust)
crates/font           Metric-compatible text measurement (Rust)
crates/license        LicenseGate evaluation + machine binding (Rust)
```

### The five rules, and the failure each one prevents

| Rule                                                    | Prevented failure                                                                                       |
| ------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `shared-types` imports no workspace package             | A Konva or parser type leaking into the document model, after which the model can never be extracted    |
| `core` must not import `renderer`                       | History/undo or save logic depending on canvas state; the renderer becomes load-bearing for persistence |
| `renderer` imports only `shared-types`                  | Canvas code reaching into traversal or I/O, making the renderer untestable in isolation                 |
| `services` must not import `renderer`                   | A service triggering a redraw directly, which desynchronises the model and the view                     |
| `apps/ui` may import all of the above, and nothing else | Any package importing an app shell, which would make the shell un-swappable and create cycles           |

`apps/ui` is deliberately _unconstrained_ by a rule rather than granted an exception: it is the
composition root, so "no rule" is the honest statement. `apps/desktop` is a placeholder in this
story (see below).

### Consequences of putting the document model in `shared-types`

The model had to move out of `core` because `renderer` may only import `shared-types` — the Renderer
interface needs `Document`/`Node` types, so those types must live where the renderer can see them
without importing `core`. `core` therefore holds _behaviour over the model_ (traversal, id minting),
not the model itself.

### Cross-package imports resolve through workspace links, not tsconfig paths

`paths` aliases would resolve any package from anywhere and would make the boundary check
meaningless — worse, the AC2 violation test (adding `core → renderer`) would still _compile_ under
aliases. Workspace protocol (`workspace:*`) plus `composite` project references means an undeclared
dependency fails the build, and `depcheck:arch` fails for the semantic reason as well.

### Builds use TypeScript project references

`tsc -b` at the root plus per-package `composite: true`. This gives incremental builds (important
once the model grows) and makes build order a property of the code rather than a script someone has
to remember to update.

## Rejected alternatives

- **Single package, one tsconfig.** Fastest to start; loses the ability to compile the Node-side
  services without DOM libs, and makes "the model cannot import the renderer" a convention instead
  of a check.
- **Nx or Turborepo.** Both bring a task graph we do not need yet (pnpm's topological order is
  sufficient for six packages) and add a licence and config surface to audit.
- **One crate for all Rust.** Would put quick-xml, geometry, and the license gate in one
  compilation unit, so the license crate could call into the parser; the four-crate split keeps
  `license` dependency-free on purpose (it must not be able to leak parser input into a signature
  check).
- **Tauri's `src-tauri` scaffold in this story.** `cargo build --workspace` must contain exactly the
  four crates, and a Tauri shell crate would pull in the whole Tauri dependency tree plus a
  `build.rs` before any story needs it. `apps/desktop` ships a typed host probe instead, and the
  Tauri crate arrives in the shell story.

## How this is enforced

- `pnpm depcheck:arch` — `scripts/depcheck-arch.mjs` runs dependency-cruiser over the real import
  graph and exits non-zero on any violation. It also fails if a workspace package produced _no_
  modules, so a rule cannot pass merely because it was never given anything to check.
- `pnpm -r build` — project references make an undeclared cross-package import a build error.
- `pnpm depcheck:arch` in `pnpm verify` — runs before `build` there, so a layering mistake is
  reported as a layering mistake instead of a confusing type error.

## Verification note

AC2 of S0-1.1 requires proving the check actually fires. The check was verified by temporarily
adding `import "@stackits/renderer";` to `packages/core/src/index.ts`, confirming
`depcheck:arch` exits 1 with `core-does-not-depend-on-renderer`, then removing the import and
confirming the check returns to green. A boundary rule that has never been observed failing is an
untested rule.

## Workspace membership (amended by S0-2.1)

S0-1.1 pinned `members` to exactly four crates and recorded the reason: `cargo build --workspace`
was the story's acceptance command, and a fifth member would have made that command mean something
it did not yet support. S0-2.1 pays that debt and changes the count, so the change is recorded here
rather than left visible only in `Cargo.toml`.

**Before (S0-1.1):** `crates/parser`, `crates/geom`, `crates/font`, `crates/license` — four
reusable libraries, no application crate.

**After (S0-2.1):** the same four, plus `apps/desktop/src-tauri` as a fifth member.

### Why the app crate is a member and not `exclude`d

The alternative — `exclude = ["apps/desktop/src-tauri"]` plus its own lockfile — was rejected on
three counts:

1. **One lockfile.** An excluded crate resolves its own dependency graph, so `tauri`'s transitive
   versions could drift from the ones the rest of the workspace builds against. The measured cost of
   that drift is not theoretical: resolving outside the workspace's MSRV-aware resolver is what
   pulled `tauri 2.13`, `tauri-utils 2.11`, `wry 0.58` and `time 0.3.55` — all requiring rustc
   ≥ 1.88 — into a workspace pinned to 1.87.0.
2. **One `target/`.** A separate crate root means a separate build directory and a cold rebuild of
   the shared Tauri tree on every switch.
3. **Coverage by the existing gates.** `cargo clippy --workspace --all-targets` and
   `cargo test --workspace` reach a member automatically; an excluded crate needs its own gate
   wiring, which is exactly the kind of second path that rots.

### Why it is still not under `crates/`

The four `crates/*` entries are **libraries** with no `main` and no Tauri dependency; they are the
parts of a future WASM/sidecar split that must stay framework-free. `apps/desktop/src-tauri` is an
**application**: it owns a window, a menu, and plugin registration, and nothing may depend on it.
Keeping it under `apps/` keeps that asymmetry readable from the directory listing alone.

### Consequences

- `cargo build --workspace` (AC5) now compiles the Tauri tree, so the pin in `rust-toolchain.toml`
  is load-bearing rather than decorative: without a pinned channel the workspace would not build on
  a machine whose default toolchain is older than 1.92.
- `resolver = "3"` in the root `Cargo.toml` is required, not stylistic. Resolver 2 does not consult
  `rust-version` when choosing versions, which is how the MSRV-incompatible set above got locked in
  the first place.
- The app crate depends on `stackits-parser`, not on a copy of its types: the IPC error shape and
  the frozen policy tables have exactly one definition (architecture rules 11 and 12).
- Adding a sixth member later (for example a CLI) requires no new decision — it is the same rule
  applied again: a member if it shares the dependency graph, under `apps/` if it is an application.

## Workspace membership, second amendment (S0-1.4)

S0-2.1 left the note above: a sixth _library_ member would be “the same rule applied again”. S0-1.4
is that case, and it changed one thing the note did not anticipate.

**Before (S0-2.1):** five members (`contracts` did not exist) — `crates/parser`, `crates/geom`,
`crates/font`, `crates/license`, `apps/desktop/src-tauri`; `default-members` held the four
libraries.

**After (S0-1.4):** six members — the same five plus `crates/contracts`; `default-members` holds
five libraries.

### Why `contracts` is a library at the _bottom_ of the graph

The alternative was to leave `AppError`, `Encoding`, `IpcRequest`/`IpcResponse` and the error-code
constants in `stackits-parser` and have `geom`/`font` depend on the parser. That is backwards: an
IPC envelope has nothing to do with XML, and a geometry crate that links a streaming XML parser so
it can return an error object is a dependency nobody would defend in review. Pulling the shared
types down into a crate with no opinion about XML is the smaller graph and the honest one.

The split is _partial_ on purpose: the parse-domain payloads (`FlatAst`, `FlatNode`, `Diagnostic`,
`ParseOptions`, `ParseStats`, `SecurityReport`, `StrippedItem`) stay in `stackits-parser`, because
they describe a parse result and only the parser can produce one. See ADR 0005 for that line and for
the M1 trigger that would move more of it.

### Why the `stackits_parser::` paths still resolve

S0-2.1's host code imports `stackits_parser::contracts::AppError` and
`stackits_parser::error_codes`. Moving the definitions without a forwarding layer would have forced
a single commit that touches every call site — and a partially-applied move of a _contract_ is
worse than either endpoint, because the two halves would disagree at runtime instead of at compile
time.

So `crates/parser/src/contracts.rs` re-exports the moved items and
`crates/parser/src/lib.rs` re-exports the error-code module. Both are transitional: the doc
comments say so, and `crates/parser/tests/contract_path_compat.rs` enforces that the re-export is a
re-export (type identity, not a look-alike wrapper). The paths can be deleted in M1 once every call
site has been repointed; until then they are the migration, not a second definition.

### Consequences

- `default-members` grew from four to five, so a bare `cargo test` now also runs the contract crate
  — which is correct: it has tests, and they are the cheapest ones in the workspace.
- The dependency graph gained one edge per library crate (`→ stackits-contracts`) and lost the
  _implied_ edge from `geom`/`font` to `stackits-parser` that the rejected option would have
  created. Net: fewer, narrower edges.
- `apps/desktop` gained `stackits-geom` and `stackits-font` as dependencies for the S0-1.4 probes.
  Those probes are the only reason the edges exist, and they are what makes the two skeleton crates
  more than dead code: `geom_ping` / `font_ping` are reachable from the webview, proven by test.
```

### `docs/adr/0003-namespace-localname.md`

```markdown
# ADR 0003 — Namespace prefixes are normalised to local names at parse time

- Status: Accepted
- Date: 2026-12-07
- Deciders: Stackits core team
- Story: retroactive for S0-6.x; cited by 防错自检 B in P0 总纲 V2.2

## Context

SVG in the wild is namespaced, and the prefixes are not stable:

- `xlink:href` was the only way to express a reference before SVG 2; SVG 2 allows a plain `href`.
  Both spellings appear in the same document family, sometimes in the same document.
- `xml:space="preserve"`, `xml:lang`, `xml:base` carry the reserved `xml` prefix.
- Illustrator and Inkscape add `i:extraneous`, `sodipodi:*`, `inkscape:*` and their own dialect
  attributes on the root element.
- Attribute prefixes are bound by `xmlns:*` declarations that may be redefined on any element, so
  "the prefix" is not a stable identifier across a tree — only the expanded `(namespace URI, local
name)` pair is.

Meanwhile the security policy (rule 6) has to answer "is this a reference to something outside the
document?" and the answer must not depend on which prefix the author's tool chose. A parser that
treats `xlink:href` as an unknown attribute would silently pass every Inkscape reference; a policy
that only looks for `href` would silently pass every legacy reference.

There is also the case problem (防错自检 A): SVG attribute names are camelCase (`viewBox`,
`preserveAspectRatio`, `gradientUnits`, `patternContentUnits`). A lookup that compares against a
lower-cased claim silently returns `None` for all of them, and the resulting import "looks empty"
rather than erroring.

## Decision

**The parser strips the namespace prefix and lower-cases the local name, once, at frame
construction.** Everything downstream sees a flat `(local-name, value)` pair.

In `crates/parser/src/lib.rs`:

```rust
fn local_name(qualified: &str) -> String {
    let local = qualified
        .rsplit_once(':')
        .map_or(qualified, |(_, local)| local);
    local.to_ascii_lowercase()
}
```

It is applied to element names (`crates/parser/src/lib.rs:258`, `let name = local_name(start.name().as_ref());`)
and to every attribute key (`crates/parser/src/lib.rs:266`, `let key = local_name(attribute.key.as_ref());`).

Lookup applies the same normalisation, so a caller may use either case:

```rust
pub fn attribute(&self, name: &str) -> Option<&str> {
    let wanted = local_name(name);
    self.attributes
        .iter()
        .find(|(key, _)| *key == wanted)
        .map(|(_, value)| value.as_str())
}
```

`SvgStream::header` therefore calls `root.attribute("viewBox")` and gets the value regardless of how
the source spelled it (`crates/parser/src/lib.rs:296`).

The policy runs on the normalised frame — `check_frame(&frame, offset)` — so `is_url_attribute`
matches `href` whether the source wrote `href` or `xlink:href`, and `is_forbidden_element` matches
`foreignObject` / `foreignobject` / `svg:foreignObject` alike.

### What this deliberately gives up

`xlink:href` and `href` become **indistinguishable** after parsing. That is accepted, because:

1. Both carry the same semantics (a reference), and the policy must treat them identically anyway.
2. Preserving the prefix would mean preserving the `xmlns:*` binding as well, since a prefix alone
   identifies nothing — a much larger model than M0 needs.
3. On export we write plain `href` (SVG 2), which is one fewer legacy surface to keep alive.

If a future feature genuinely needs the distinction — for example round-tripping an author's
original prefixes for "keep the SVG byte-identical" export — this ADR is the place to reopen, and the
condition for reopening is stated in 防错自检 B: **prefix distinction must come with an ADR update
and a test, not with a local hack.**

## Consequences

- **Case-insensitivity is a parser property, not a caller convention.** `packages/*` never has to
  remember `viewBox` vs `viewbox`; if it needs the canonical spelling on export, that is an export
  concern, not a lookup concern.
- **`strips_namespace_prefixes` locks the behaviour** (`crates/parser/src/lib.rs:532`): it builds
  `local_name("svg:rect")` and a `local_name("xlink:href")` attribute, then asserts
  `frame.name == "rect"` and `frame.attribute("href") == Some("#a")`. A future change that starts
  preserving prefixes fails this test before it can break the policy.
- **The TypeScript side must not re-derive prefixes.** `packages/services/src/import-policy.ts`
  matches on local names too; `packages/services/test/policy-parity.test.ts` cross-checks its
  `URL_ATTRIBUTES` / `FORBIDDEN_ELEMENTS` against the Rust constants, so the two lists cannot drift.
- **Dialect attributes survive as ordinary attributes.** `sodipodi:nodetypes` arrives as
  `nodetypes`. That is harmless — unknown attributes are carried, not interpreted — and it is why the
  document model must not assume its attribute map is a closed set.
- **Known gap, recorded honestly:** there is no test for `ElementFrame::attribute` on a _missing_ key
  or on a key present with an **empty** value (`<rect width="" />`). Both return `None` /
  `Some("")` respectively and both are the kind of thing 防错自检 C asks for. Tracked in
  `AGENTS.md` §3.6 as an open verification gap rather than claimed as covered.

## Attribute namespace flattening (amended by S0-2.1)

S0-2.1 revisited the `xlink:href` vs `href` decision while wiring the desktop shell. The ruling is
**unchanged**: the parser flattens both to the local name `href`, and the security policy treats them
identically. No prefix distinction was introduced in the Tauri command layer either — the shell only
sees paths chosen through the native dialog, so it never carries an SVG attribute across the IPC
boundary.

The trade-off is restated here because the desktop shell is the first consumer outside the parser:

- **Kept:** one `href` key, one policy branch, prefix-independent security (防错自检 B). The
  `xlink` prefix is bound by `xmlns:xlink`, which can be redefined per element; flattening avoids
  carrying a namespace-binding table into the document model.
- **Given up:** byte-for-byte round-trip of an author's prefixes. S0-2.1 does not export SVG, so
  nothing is lost yet. The M1 import/export story must not silently reintroduce the distinction.
- **Reopen condition (unchanged):** a feature that genuinely needs the original prefixes — e.g.
  "keep the SVG byte-identical" export — updates this ADR and adds a test first. A local hack in a
  command or adapter is not sufficient.
```

### `docs/dev-setup.md`

```markdown
# Developer setup

Everything Stackits needs to build, test, and benchmark locally. The goal is that a fresh clone
reaches a green `pnpm verify` plus `cargo test --workspace` without a conversation with whoever set
the repo up — including when that "whoever" is an AI agent reading this file.

- [1. Prerequisites](#1-prerequisites)
- [2. First run](#2-first-run)
- [3. Cargo and the network](#3-cargo-and-the-network)
- [4. Gates, and what each one catches](#4-gates-and-what-each-one-catches)
- [5. Benchmark corpus](#5-benchmark-corpus)
- [6. Large files and Git LFS](#6-large-files-and-git-lfs)
- [7. Browser-dependent checks](#7-browser-dependent-checks)
- [8. Troubleshooting](#8-troubleshooting)
- [9. Desktop shell (Tauri 2)](#9-desktop-shell-tauri-2)

## 1. Prerequisites

| Tool     | Version           | Notes                                                              |
| -------- | ----------------- | ------------------------------------------------------------------ |
| Node.js  | `>=22 <25`        | Enforced by `engines` in the root `package.json`                   |
| pnpm     | `12.26.0`         | Pinned by `packageManager`; run `corepack enable` once             |
| Rust     | `1.87.0` (pinned) | `rust-toolchain.toml`; `rust-version` in `Cargo.toml` is the same  |
| Git      | any recent        | `core.autocrlf` is neutralised by `.gitattributes` (see below)     |
| Git LFS  | optional          | Only needed once real (non-reproducible) benchmark samples arrive  |
| WebView2 | any recent        | Windows only: Tauri 2 renders in Edge WebView2, preinstalled on 11 |

Rust is a hard requirement even for front-end-only work: `pnpm verify` does not run cargo, but
`crates/*` and `apps/desktop/src-tauri` are workspace members, so any `cargo build --workspace`
(including CI's) compiles them — and the app crate pulls the whole Tauri dependency tree.

`rust-toolchain.toml` pins the channel to `1.87.0`, so rustup switches toolchains automatically
inside this checkout (`rustup show active-toolchain` prints
`... (overridden by rust-toolchain.toml)`. Do not "fix" a build by running
`cargo +stable`; the pin exists because Tauri 2.11's tree is not buildable on every rustc.

### Line endings

`.gitattributes` sets `* text=auto eol=lf`, and Prettier is configured with `endOfLine: "lf"`.
A Windows checkout therefore keeps LF in the working tree, and does **not** need
`core.autocrlf=input`. Do not add a `.gitattributes` line that reintroduces CRLF for a text type:
`pnpm format:check` will start failing on files nobody edited.

## 2. First run

```bash
corepack enable                 # once per machine; provides the pinned pnpm
pnpm install                    # installs the workspace, links @stackits/* packages
pnpm -r build                   # tsc -b across project references
pnpm verify                     # lint + format:check + depcheck:arch + build + test

cargo build --workspace         # the four library crates
cargo test --workspace
```

`pnpm bench:gen` additionally writes the B1–B5 benchmark corpus; it is not needed for a normal
build (see [section 5](#5-benchmark-corpus)).

## 3. Cargo and the network

This is the one area where local configurations legitimately differ between machines, so the
policy is explicit: **environment-specific network settings never go into the repository.**

### What the repository contains

`/.cargo/config.toml` holds machine-independent settings only — currently `[net] retry = 3`. It
deliberately contains no `[http] proxy`, no `[net] offline`, and no `NO_PROXY`. A committed
`proxy = ""` would silently disable a corporate proxy for every clone; committed proxy settings are
how a repository breaks networking on machines its authors never see.

### What your machine may need

If `cargo build` fails while fetching the registry with a connection or certificate error, and your
machine routes traffic through a local proxy that is not running, fix it **outside** the repo, in
either of these ways:

```toml
# ~/.cargo/config.toml  (user level — applies to all of your projects)

# (a) bypass the proxy entirely
[http]
proxy = ""

# (b) or point cargo at the proxy you actually use
# [http]
# proxy = "http://127.0.0.1:1080"
```

```bash
# ...or per shell, when the proxy is the problem only for this session
export NO_PROXY='*'          # bash / zsh
$env:NO_PROXY = "*"          # PowerShell
```

On Windows, `git` may hold its own proxy setting (`git config --global --get http.proxy`) that is
unrelated to cargo and to the system proxy; check it before blaming the network.

### What CI does

CI sets environment variables in the job, not in a committed file, and does **not** set
`NO_PROXY=*` — a runner behind a corporate proxy needs that proxy, and blanket-bypassing it would
turn a working pipeline into a mysterious failure:

```yaml
env:
  CARGO_NET_RETRY: 3
  CARGO_TERM_COLOR: always
```

## 4. Gates, and what each one catches

Run them individually while iterating; `pnpm verify` runs the TypeScript half in the order below.

| Command                                  | Catches                                                                  |
| ---------------------------------------- | ------------------------------------------------------------------------ |
| `pnpm lint`                              | ESLint, including `no-explicit-any` and type-aware unsafe-`any` flow     |
| `pnpm format:check`                      | Prettier drift (never fix by editing generated files — see below)        |
| `pnpm depcheck:arch`                     | Architecture-rule violations from `.dependency-cruiser.cjs`              |
| `pnpm -r build`                          | Type errors, and undeclared cross-package imports via project references |
| `pnpm test`                              | Vitest suites (unit + contract fixtures + parity checks)                 |
| `cargo fmt --all -- --check`             | Rust formatting                                                          |
| `cargo clippy --workspace --all-targets` | Rust lints; warnings are errors in the workspace lint table              |
| `cargo test --workspace`                 | Rust unit tests and the cross-language contract fixtures                 |

Two gates have generated inputs, and both are ignored by Prettier on purpose:

- `packages/shared-types/src/contracts/__fixtures__/` is rewritten by the test suite. Reformatting
  it would be undone by the next `pnpm test`, so `.prettierignore` excludes it.
- `docs/story-*-files.md` are generated review bundles (`pnpm bundle:story*`).

## 5. Benchmark corpus

`benchmarks/files/` holds the B1–B5 corpus. Every file is **synthetic and CC0-1.0**, generated from
fixed seeds by `benchmarks/files/generate.mjs`; `manifest.json` records the node count, byte size,
nesting depth, and SHA-256 of each.

```bash
pnpm bench:gen        # generate B1–B5, verify manifest.json, generate the runner fixtures
pnpm bench:parse      # parse throughput against budgets
pnpm bench:render     # draw-call emission against budgets
pnpm bench:gate       # evaluate recorded results; non-zero exit on a budget breach
```

The SVGs themselves are **not** committed — they are reproducible from seed, and 100 MiB of
regenerable markup would slow every clone for no review value. `manifest.json` _is_ committed: a
change in generator output then shows up as a small, reviewable diff rather than a binary blob.

## 6. Large files and Git LFS

Rule of thumb: **no file above a few MiB is committed unless it cannot be regenerated.**

- Generated benchmarks → reproduce with `pnpm bench:gen`; commit only `manifest.json`.
- Real-world samples (a licensed Matplotlib figure, a real Inkscape export) → not yet present. When
  one arrives, put it under `benchmarks/files/real/` (already git-ignored) and enable LFS _first_:
  `git lfs install`, then uncomment the `benchmarks/files/real/**` stanza at the bottom of
  `.gitattributes`, then `git add` the file. Turning LFS on after the file is in history requires a
  history rewrite.
- `docs/story-*-files.md` bundles are text and compress well; they are committed.

## 7. Browser-dependent checks

End-to-end tests (Playwright) and the browser smoke check for generated SVGs need a Chromium build.
Playwright resolves its browsers from `PLAYWRIGHT_BROWSERS_PATH` (default:
`%LOCALAPPDATA%\ms-playwright` on Windows, `~/Library/Caches/ms-playwright` on macOS,
`~/.cache/ms-playwright` on Linux). The revision directory name must match the revision the
installed Playwright expects — if a revision is missing, `npx playwright install chromium` fetches
exactly that one. Copying a differently-numbered revision directory into place "works" only until
the next upgrade; prefer the installer.

Opening a 30–50 MiB benchmark SVG in a browser takes several seconds and can exceed a navigation
timeout. That is the benchmark, not a parser failure — verify large-file correctness with the
non-visual path (parse it, count nodes) and keep browser checks to the small files.

## 8. Troubleshooting

| Symptom                                                       | Cause and fix                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `cargo` cannot reach the registry, `git`/`npm` work           | Dead local or `git config` proxy. Fix in `~/.cargo/config.toml` or `NO_PROXY` — **not** in the repo. See [section 3](#3-cargo-and-the-network).                                                                                                                                                                                                                                                                                                                                                                                |
| Every file shows as modified after cloning                    | `core.autocrlf=true` with a checkout predating `.gitattributes`; re-checkout (`git rm --cached -r . && git reset --hard`).                                                                                                                                                                                                                                                                                                                                                                                                     |
| `pnpm format:check` fails on `__fixtures__` or a story bundle | Those paths are excluded in `.prettierignore`; if the exclusion was lost, `pnpm test` and the bundle script regenerate them anyway.                                                                                                                                                                                                                                                                                                                                                                                            |
| `depcheck:arch` says a package produced no modules            | The package's `src/index.ts` is missing or the build has not run. The checker fails rather than passing vacuously.                                                                                                                                                                                                                                                                                                                                                                                                             |
| `pnpm -r build` fails on an import that `pnpm test` accepts   | Vitest aliases resolve to `src/`, the build resolves through project references. The import is undeclared — add it to `package.json`.                                                                                                                                                                                                                                                                                                                                                                                          |
| Rust tests fail with `unknown field` on a contract fixture    | A field was renamed on one side of the TS/Rust contract. Regenerate fixtures only after deciding which side is correct.                                                                                                                                                                                                                                                                                                                                                                                                        |
| `tauri` needs `rustc 1.92` but the pin says 1.87              | A dependency resolved past its MSRV (usually after a `Cargo.lock` reset). Keep the `2.11`-series pins in `[workspace.dependencies]`, or bump `channel` and `rust-version` together in one commit.                                                                                                                                                                                                                                                                                                                              |
| `tauri dev` opens a blank window                              | `frontendDist` (`../../ui/dist/web`) is missing: run `pnpm --filter @stackits/ui build:web`. In dev the `beforeDevCommand` starts Vite on port 5183 instead.                                                                                                                                                                                                                                                                                                                                                                   |
| Native menu does nothing                                      | The menu is built in Rust and clicks are emitted as `stackits://menu`; a frontend that never calls `onMenuEvent` looks "broken". See [section 9](#9-desktop-shell-tauri-2).                                                                                                                                                                                                                                                                                                                                                    |
| `cargo test` dies with `0xC0000139` before any test runs      | `STATUS_ENTRYPOINT_NOT_FOUND` on `TaskDialogIndirect`: `tauri` needs the Common-Controls **v6** assembly, which Windows activates only for an executable carrying a matching manifest, and `rustc` embeds that manifest into the app binary but not into `target/debug/deps/*.exe`. `apps/desktop/src-tauri/build.rs` now passes `cargo:rustc-link-arg-tests=/MANIFESTINPUT:tests/test-manifest.xml`. If you add a crate that also links `TaskDialogIndirect` and its tests fail the same way, copy that build-script snippet. |

## 9. Desktop shell (Tauri 2)

The Rust application crate is `apps/desktop/src-tauri` (package `stackits-desktop`), a workspace
member like the four libraries — see ADR 0001 § "Workspace membership" for why. The React tree lives
in `apps/ui/web/` and is built by Vite; `tsc -b` in `apps/ui` still compiles the package `src/` (the
headless parts), and `apps/ui/web/tsconfig.json` type-checks the JSX separately.

### Day to day

```bash
pnpm --filter @stackits/ui dev:web      # Vite only, on http://127.0.0.1:5183
pnpm --filter @stackits/desktop dev     # tauri dev: builds Rust, runs Vite via beforeDevCommand
pnpm --filter @stackits/desktop build:app   # production bundle
```

Three settings have to agree, and a mismatch produces a blank window with no error:

| Setting              | Lives in                    | Value                   |
| -------------------- | --------------------------- | ----------------------- |
| `build.devUrl`       | `src-tauri/tauri.conf.json` | `http://localhost:5183` |
| Vite `server.port`   | `apps/ui/vite.config.ts`    | `5183` (`strictPort`)   |
| `build.frontendDist` | `src-tauri/tauri.conf.json` | `../../ui/dist/web`     |

`devUrl` uses `localhost` while Vite binds `127.0.0.1`. That is intentional: Tauri parses `devUrl`
and connects to the host it names, and both resolve to the loopback interface — but if you change one,
change the other to match.

The built bundle is the input to `frontendDist`, so a release build needs `pnpm -r build &&
pnpm --filter @stackits/ui build:web` first; the `beforeBuildCommand` in `tauri.conf.json` does
exactly that, so `pnpm --filter @stackits/desktop build:app` is a single command.

### What the webview may call

`capabilities/main.json` grants `core:default`, `dialog:default`, `fs:default`, `store:default` and
an `fs:scope` limited to `$APPDATA`, `$APPLOCALDATA` and `$APPCONFIG` (with the WebView2 cache directory denied).
There is deliberately **no `$HOME` scope**: this story opens and saves through the Rust side, where
the path comes from a native dialog the user drove, so the webview does not need to read arbitrary
paths. `apps/desktop/src-tauri/src/lib.rs` has a test that fails if `$HOME` reappears in that file.

### Window state and recents

The window-state plugin writes `.window-state.json` into the **app config** directory (that is the
plugin's choice, not ours). The recent-files list is _not_ a hand-written JSON file: it lives in the
`tauri-plugin-store` store `recent-files.json`, also under the app config directory. The Rust side
talks to it through the `RecentPersistence` trait, so production uses the plugin and tests use
`MemoryStore` — no filesystem I/O in unit tests. Both are per-user, outside the repository. On the
Rust side, `cargo test -p stackits-desktop` covers menu ids, recent-list ordering, path validation,
store round-trips, and the `tauri.conf.json` window geometry.

## Windows 文件写入注意

PowerShell 的 Set-Content / Out-File 写 UTF-8 默认带 BOM 或破坏换行，会损坏源文件（S0-2.2 实际踩坑）。

正确做法（任选一）：

- PowerShell：`[System.IO.File]::WriteAllText($path, $content, [System.Text.UTF8Encoding]::new($false))`
- Node：`fs.writeFileSync(path, content, 'utf8')`
- Python：`Path(path).write_text(content, encoding='utf-8', newline='\n')`

禁止：`Set-Content -Encoding UTF8`（PS5 带 BOM）、`Out-File`（默认编码不可靠）。

`.editorconfig` 已强制 charset=utf-8、end_of_line=lf，编辑器兜底，但脚本写入仍需遵守上述规则。
```

## 9. 仅列出、不展开的文件

以下文件由工具生成或属于二进制资源，内容不重要，重要的是它们存在：

- `apps/desktop/src-tauri/icons/*.png`、`icon.ico`：由 Pillow 生成的占位图标集（见 ADR 0001 附录），
  `tauri-build` 要求 `icon.ico` 存在，否则构建脚本直接失败。
- `apps/desktop/src-tauri/gen/schemas/*.json`：Tauri 每次构建根据插件清单重新生成，已加入 `.gitignore`。
- `pnpm-lock.yaml`、`Cargo.lock`：锁文件，由 `pnpm install` 与 `cargo build` 维护。
