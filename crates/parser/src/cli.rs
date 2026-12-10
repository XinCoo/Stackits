//! `parse-bench` — a tiny CLI for validating one SVG fixture outside Tauri (S0-6.1).
//!
//! It exists so `pnpm bench:parse` and CI can ask "does this fixture parse, how many nodes did it
//! produce, and how long did it take?" without booting the desktop shell. The parsed
//! [`FlatAst`] is written to **stdout** as JSON; timing and node counts go to **stderr** so they
//! never pollute the machine-readable stream (S0-7.2 consumes stdout).
//!
//! # Arguments (防错自检 E)
//!
//! ```text
//! parse-bench --file=path/to.svg --encoding=json
//! parse-bench --file path/to.svg --encoding json
//! ```
//!
//! `--key=value` and `--key value` are both accepted. Any unknown flag, a missing value, an empty
//! value, a value that is itself a flag, or a duplicated key is a hard error — the parser never
//! silently swallows an argument the caller meant to pass. `--encoding` defaults to `json`, the
//! only supported encoding (mirrors the contract's `Encoding` enum).

use std::env;
use std::fs;
use std::process::ExitCode;

use stackits_parser::contracts::FlatAst;
use stackits_parser::stream::{default_parse_options, parse_svg_bytes};

/// Parsed command line. Kept as a struct so validation is one pure function.
#[derive(Debug, Clone, PartialEq, Eq)]
struct Args {
    /// Path to the SVG file to parse.
    file: String,
    /// Output encoding; only `json` is currently supported.
    encoding: String,
}

/// Store a value once, rejecting empty values, flag-looking values and duplicates.
fn set_once(slot: &mut Option<String>, value: &str, name: &str) -> Result<(), String> {
    if value.is_empty() {
        return Err(format!("{name} requires a non-empty value"));
    }
    if value.starts_with("--") {
        return Err(format!(
            "{name} requires a value (found another flag: {value})"
        ));
    }
    if slot.is_some() {
        return Err(format!("{name} was supplied more than once"));
    }
    *slot = Some(value.to_string());
    Ok(())
}

/// Parse and validate CLI arguments.
///
/// # Errors
///
/// Returns a human-readable message for: a missing value, an empty value, a flag used as a value,
/// an unknown flag, a duplicated key, a missing `--file`, or an unsupported `--encoding`.
fn parse_args(args: &[String]) -> Result<Args, String> {
    let mut file: Option<String> = None;
    let mut encoding: Option<String> = None;
    let mut index = 0;
    while index < args.len() {
        let arg = &args[index];
        if let Some(value) = arg.strip_prefix("--file=") {
            set_once(&mut file, value, "--file")?;
            index += 1;
            continue;
        }
        if arg == "--file" {
            let value = args
                .get(index + 1)
                .ok_or_else(|| "--file requires a value".to_string())?;
            set_once(&mut file, value, "--file")?;
            index += 2;
            continue;
        }
        if let Some(value) = arg.strip_prefix("--encoding=") {
            set_once(&mut encoding, value, "--encoding")?;
            index += 1;
            continue;
        }
        if arg == "--encoding" {
            let value = args
                .get(index + 1)
                .ok_or_else(|| "--encoding requires a value".to_string())?;
            set_once(&mut encoding, value, "--encoding")?;
            index += 2;
            continue;
        }
        return Err(format!("unknown argument: {arg}"));
    }

    let file = file.ok_or_else(|| "missing required argument: --file".to_string())?;
    let encoding = encoding.unwrap_or_else(|| "json".to_string());
    if encoding != "json" {
        return Err(format!(
            "unsupported encoding: {encoding} (only json is available)"
        ));
    }
    Ok(Args { file, encoding })
}

/// Serialise the AST to the requested encoding and write it to stdout.
///
/// # Errors
///
/// Returns `false` only if serde cannot serialise the AST (which should be impossible for the
/// contract types, but is handled so the CLI never prints a partial document).
fn emit(ast: &FlatAst, encoding: &str) -> bool {
    debug_assert_eq!(encoding, "json");
    match serde_json::to_string(ast) {
        Ok(json) => {
            println!("{json}");
            true
        },
        Err(error) => {
            eprintln!("parse-bench: cannot encode AST: {error}");
            false
        },
    }
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().skip(1).collect();
    let parsed = match parse_args(&args) {
        Ok(parsed) => parsed,
        Err(message) => {
            eprintln!("parse-bench: {message}");
            eprintln!(
                "usage: parse-bench --file=PATH [--encoding=json] | \\
                 parse-bench --file PATH [--encoding json]"
            );
            return ExitCode::FAILURE;
        },
    };

    let bytes = match fs::read(&parsed.file) {
        Ok(bytes) => bytes,
        Err(error) => {
            eprintln!("parse-bench: cannot read {}: {error}", parsed.file);
            return ExitCode::FAILURE;
        },
    };

    let started = std::time::Instant::now();
    let ast = match parse_svg_bytes(&bytes, &default_parse_options()) {
        Ok(ast) => ast,
        Err(error) => {
            eprintln!(
                "parse-bench: parse failed with code {}: {}",
                error.code, error.message
            );
            return ExitCode::FAILURE;
        },
    };
    let elapsed_ms = started.elapsed().as_secs_f64() * 1000.0;

    // stdout: the machine-readable FlatAst (Story requirement 5).
    if !emit(&ast, &parsed.encoding) {
        return ExitCode::FAILURE;
    }

    // stderr: human-readable diagnostics, never mixed into the JSON stream.
    eprintln!(
        "parse-bench: {} nodes, {} roots, {:.2} ms, encoding={}",
        ast.nodes.len(),
        ast.root_ids.len(),
        elapsed_ms,
        parsed.encoding
    );
    ExitCode::SUCCESS
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)]

    use super::*;

    fn args(values: &[&str]) -> Vec<String> {
        values.iter().map(|value| (*value).to_string()).collect()
    }

    #[test]
    fn accepts_equals_form() {
        assert_eq!(
            parse_args(&args(&["--file=B1.svg"])).unwrap(),
            Args {
                file: "B1.svg".to_string(),
                encoding: "json".to_string(),
            }
        );
    }

    #[test]
    fn accepts_separate_value_form() {
        assert_eq!(
            parse_args(&args(&["--file", "B2.svg"])).unwrap(),
            Args {
                file: "B2.svg".to_string(),
                encoding: "json".to_string(),
            }
        );
    }

    #[test]
    fn accepts_encoding_in_both_forms() {
        assert_eq!(
            parse_args(&args(&["--file=a.svg", "--encoding=json"]))
                .unwrap()
                .encoding,
            "json"
        );
        assert_eq!(
            parse_args(&args(&["--file", "a.svg", "--encoding", "json"]))
                .unwrap()
                .encoding,
            "json"
        );
    }

    #[test]
    fn rejects_missing_empty_unknown_and_duplicate() {
        assert!(parse_args(&[]).is_err());
        assert!(parse_args(&args(&["--file"])).is_err());
        assert!(parse_args(&args(&["--file="])).is_err());
        assert!(parse_args(&args(&["--file", ""])).is_err());
        assert!(parse_args(&args(&["--wat", "x"])).is_err());
        assert!(parse_args(&args(&["--file=a", "--file=b"])).is_err());
    }

    #[test]
    fn rejects_unsupported_missing_and_duplicate_encoding() {
        assert!(parse_args(&args(&["--file=a.svg", "--encoding=msgpack"])).is_err());
        assert!(parse_args(&args(&["--file=a.svg", "--encoding"])).is_err());
        assert!(parse_args(&args(&["--file=a.svg", "--encoding="])).is_err());
        assert!(parse_args(&args(&[
            "--file=a.svg",
            "--encoding=json",
            "--encoding=json"
        ]))
        .is_err());
    }

    #[test]
    fn rejects_flag_used_as_a_value() {
        assert!(parse_args(&args(&["--file", "--encoding=json"])).is_err());
    }

    #[test]
    fn rejects_a_bare_positional_argument() {
        assert_eq!(
            parse_args(&args(&["B1.svg"])).unwrap_err(),
            "unknown argument: B1.svg"
        );
    }
}
