//! Build script for the Stackits desktop shell.
//!
//! `tauri_build::build()` reads `tauri.conf.json`, embeds the icon set as a Windows resource,
//! generates the permission schemas referenced by `capabilities/main.json`, and writes the
//! `tauri::generate_context!` inputs. Without it the crate fails to link on Windows with a missing
//! `icon.ico` error and the capability schema path does not exist.

fn main() {
    tauri_build::build();
}
