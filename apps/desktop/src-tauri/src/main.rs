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
