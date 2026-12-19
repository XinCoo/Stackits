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
pub mod project_io;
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
            // S0-4.2: raw-byte `.stackits` container I/O.
            commands::save_stackits_file,
            commands::load_stackits_file,
            // S0-6.2: host-side SVG parse on the blocking pool.
            commands::parse_svg_file,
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
