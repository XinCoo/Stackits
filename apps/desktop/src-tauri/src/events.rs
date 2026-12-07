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
