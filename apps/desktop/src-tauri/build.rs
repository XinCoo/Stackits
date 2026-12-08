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
