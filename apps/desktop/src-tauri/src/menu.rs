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
