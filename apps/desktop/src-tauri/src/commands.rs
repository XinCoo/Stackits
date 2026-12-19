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
use std::time::Instant;

use serde::Serialize;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::errors::{app_error, error_codes};
use crate::events::{MenuEventPayload, MENU_EVENT};
use crate::menu::{self, MenuAction};
use crate::paths;
use crate::project_io;
use crate::recent;
use crate::state::AppState;
use stackits_contracts::ProjectFrameHeader;
use stackits_geom::Vec2;
use stackits_parser::contracts::{AppError, ParseOptions, ParseStats, ParseSvgResponse};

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

/// Parse a local `.svg` file into a flat AST on the host's blocking pool (S0-6.2).
///
/// The frontend never reads SVG bytes itself: Rust owns the streaming parser and the security
/// policy (architecture rules 6 and 8). Because this command moves the whole `FlatAst` in one
/// JSON envelope, the TypeScript side must slice it into document-model batches without blocking
/// the UI thread. The host side is `spawn_blocking`, so the parse itself cannot produce a Long Task.
///
/// # Errors
///
/// * `IPC_INVALID_ARG` when the path is blank or does not name an `.svg` file.
/// * `PROJECT_IO` when the file cannot be read or the blocking task is cancelled.
/// * Every parse error carries a stable `PARSE_*` code from `stackits-contracts`.
#[tauri::command]
pub async fn parse_svg_file(
    path: String,
    options: Option<ParseOptions>,
) -> Result<ParseSvgResponse, AppError> {
    let resolved = paths::validate_open_path(Some(path))?;
    if paths::extension_of(&resolved.to_string_lossy()).as_deref() != Some("svg") {
        return Err(app_error(
            error_codes::IPC_INVALID_ARG,
            "parse_svg_file requires an .svg path (use load_stackits_file for .stackits)",
        ));
    }

    let options = options.unwrap_or(ParseOptions {
        strip_external: false,
        strip_scripts: false,
        max_nodes: None,
    });

    tauri::async_runtime::spawn_blocking(move || -> Result<ParseSvgResponse, AppError> {
        let bytes = std::fs::read(&resolved).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("cannot read {}: {error}", resolved.display()),
            )
        })?;
        let started = Instant::now();
        let ast = stackits_parser::parse_svg_bytes(&bytes, &options)?;
        let node_count = ast.nodes.len() as u64;
        let mut parent_of: std::collections::HashMap<u64, i64> =
            std::collections::HashMap::with_capacity(ast.nodes.len());
        for node in &ast.nodes {
            parent_of.insert(node.id, node.parent);
        }
        let mut max_depth = 0_u64;
        for node in &ast.nodes {
            let mut depth = 0_u64;
            let mut cursor = node.parent;
            while cursor >= 0 && depth <= node_count {
                depth += 1;
                let Some(parent) = parent_of.get(&(cursor as u64)) else {
                    break;
                };
                cursor = *parent;
            }
            max_depth = max_depth.max(depth);
        }
        let stats = ParseStats {
            node_count,
            max_depth,
            duration_ms: started.elapsed().as_secs_f64() * 1000.0,
        };
        Ok(ParseSvgResponse { ast, stats })
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("parse task failed: {error}"),
        )
    })?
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

/// Save a `.stackits` container.
///
/// The large document is the *whole* invoke payload (raw bytes): putting it inside `{ bytes }`
/// would make `@tauri-apps/api` JSON-encode it as a number array. Metadata (path + frame header)
/// travels in a `[u32 LE metaLen][UTF-8 JSON meta][body]` prefix inside that same payload, so no
/// HTTP header ever has to carry a non-ASCII Windows path. ZIP work runs on the blocking pool.
#[tauri::command]
pub async fn save_stackits_file(request: Request<'_>) -> Result<(), AppError> {
    let framed = match request.body() {
        InvokeBody::Raw(bytes) => bytes.clone(),
        InvokeBody::Json(_) => {
            return Err(app_error(
                error_codes::IPC_INVALID_ARG,
                "save_stackits_file requires a raw byte body",
            ));
        },
    };
    let meta = project_io::decode_save_meta(&framed)?;
    let path = meta.path;
    let header = meta.header;
    let raw = meta.body;

    let document_end = header.document_byte_length;
    if document_end > raw.len() {
        return Err(app_error(
            error_codes::PROJECT_INVALID_ARCHIVE,
            "documentByteLength exceeds the raw body",
        ));
    }
    let mut ranges: Vec<(String, usize, usize)> = Vec::with_capacity(header.assets.len() + 1);
    for range in &header.assets {
        let end = range.offset.checked_add(range.length).ok_or_else(|| {
            app_error(error_codes::PROJECT_INVALID_ARCHIVE, "asset range overflow")
        })?;
        if range.offset < document_end || end > raw.len() {
            return Err(app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                format!("asset range {} is outside the raw body", range.id),
            ));
        }
        ranges.push((range.id.clone(), range.offset, end));
    }
    if let Some(range) = &header.original_svg {
        let end = range.offset.checked_add(range.length).ok_or_else(|| {
            app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                "original.svg range overflow",
            )
        })?;
        if range.offset < document_end || end > raw.len() {
            return Err(app_error(
                error_codes::PROJECT_INVALID_ARCHIVE,
                "original.svg range is outside the raw body",
            ));
        }
        ranges.push((range.id.clone(), range.offset, end));
    }

    let manifest_text = serde_json::to_vec(&header.manifest).map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("manifest encode failed: {error}"),
        )
    })?;
    let mut entries: Vec<project_io::ZipEntry> = vec![
        project_io::ZipEntry {
            name: "manifest.json".to_owned(),
            bytes: manifest_text,
        },
        project_io::ZipEntry {
            name: "document.json".to_owned(),
            bytes: raw[..document_end].to_vec(),
        },
    ];
    for (index, (id, start, end)) in ranges.iter().enumerate() {
        let name = if id == "original.svg" {
            "original.svg".to_owned()
        } else {
            format!("assets/{index}")
        };
        entries.push(project_io::ZipEntry {
            name,
            bytes: raw[*start..*end].to_vec(),
        });
    }

    tauri::async_runtime::spawn_blocking(move || -> Result<(), AppError> {
        let archive = project_io::write_zip(&entries)?;
        std::fs::write(&path, archive).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("cannot write {path}: {error}"),
            )
        })
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("save task failed: {error}"),
        )
    })??;
    Ok(())
}

/// Load a `.stackits` container and return one framed `ArrayBuffer` to the frontend.
#[tauri::command]
pub async fn load_stackits_file(path: String) -> Result<Response, AppError> {
    let frame = tauri::async_runtime::spawn_blocking(move || -> Result<Vec<u8>, AppError> {
        let bytes = std::fs::read(&path).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("cannot read {path}: {error}"),
            )
        })?;
        let entries = project_io::read_zip(&bytes)?;
        let manifest = project_io::parse_manifest(project_io::entry(&entries, "manifest.json")?)?;
        let document = project_io::entry(&entries, "document.json")?.to_vec();
        let assets: Vec<Vec<u8>> = entries
            .iter()
            .filter(|entry| entry.name.starts_with("assets/"))
            .map(|entry| entry.bytes.clone())
            .collect();
        // `filter` keeps central-directory order, which is the order the ranges were built in.
        let original = project_io::entry(&entries, "original.svg")
            .ok()
            .map(<[u8]>::to_vec);
        let (document_len, asset_ranges, original_range) =
            project_io::body_ranges(document.len(), &assets, original.as_deref());
        let header = ProjectFrameHeader {
            manifest,
            document_byte_length: document_len,
            assets: asset_ranges,
            original_svg: original_range,
        };
        let mut body = document;
        for asset in assets {
            body.extend_from_slice(&asset);
        }
        if let Some(original) = original {
            body.extend_from_slice(&original);
        }
        project_io::encode_frame(&header, &body)
    })
    .await
    .map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("load task failed: {error}"),
        )
    })??;
    Ok(Response::new(frame))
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
