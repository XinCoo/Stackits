//! Regenerate the Rust→TypeScript contract fixtures (S0-1.3).
//!
//! # Why fixtures are pre-generated and committed
//!
//! There are two honest options for cross-language fixtures:
//!
//! 1. **Write them at test time.** Simple, but it destroys the check. If a Rust field is renamed,
//!    the generator writes the new name and the TypeScript validator reads the new name — both
//!    sides "pass" while the contract has silently drifted. It also makes `cargo test` mutate the
//!    source tree, which is hostile to CI caches.
//! 2. **Pre-generate and commit them.** The fixtures are a frozen snapshot of the contract at a
//!    point in time. A one-sided change makes the *other* side's test fail, which is the entire
//!    point. Regeneration becomes an explicit, reviewable action that changes a `.json` file a
//!    human can see in the diff.
//!
//! This file implements option 2. It is `#[ignore]`d so a normal `cargo test` never rewrites the
//! snapshot. Regenerate deliberately with:
//!
//! ```text
//! cargo test -p stackits-parser --test contract_fixtures -- --ignored
//! ```
//!
//! and commit the resulting JSON together with the code change that required it.

// The generator uses expect() on purpose: a failure here means the fixture set is incomplete,
// and a panic is the clearest possible report. This file never runs in a normal `cargo test`.
#![allow(clippy::expect_used, clippy::unwrap_used)]

use std::fs;
use std::path::{Path, PathBuf};

use serde::Serialize;
use serde_json::json;
// S0-1.4: the parse-domain types stay in stackits-parser; the IPC envelopes come from the
// contracts crate. One generator writes both so a single command refreshes the whole snapshot.
use stackits_contracts::{
    AppError, AppInfo, ByteRange, EchoArgs, EchoResult, Encoding, FixturePayload, IpcFailure,
    IpcRequest, IpcResponse, IpcSuccess, Manifest, ProjectFrameHeader, SaveFrameMeta, TransferMode,
};
use stackits_parser::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, ParseProgress, ParseStats,
    ParseSvgRequest, ParseSvgResponse, SecurityReport, StrippedItem,
};

/// Repository root, derived from this integration test's manifest directory
/// (`crates/parser`). Going up two levels lands at the workspace root.
fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .canonicalize()
        .expect("repository root must be resolvable")
}

/// Directory that holds the Rust-authored snapshots.
fn fixture_dir() -> PathBuf {
    repo_root()
        .join("packages")
        .join("shared-types")
        .join("src")
        .join("contracts")
        .join("__fixtures__")
        .join("rust")
}

/// Write one JSON fixture, pretty-printed with two spaces to match Prettier's JSON style.
fn write_fixture<T: Serialize>(dir: &Path, name: &str, value: &T) {
    let mut text = serde_json::to_string_pretty(value).expect("contract value must serialize");
    text.push('\n');
    fs::write(dir.join(format!("{name}.json")), text).expect("fixture must be writable");
}

#[test]
// One long generator body is deliberate: the fixtures read as a single table of contract samples, and
// splitting it into helpers would separate each sample from the comment describing its edge case.
#[allow(clippy::too_many_lines)]
#[ignore = "fixtures are committed snapshots; run explicitly when the contract changes"]
fn generate_rust_contract_fixtures() {
    let dir = fixture_dir();
    fs::create_dir_all(&dir).expect("fixture directory must be creatable");

    // Each sample exercises the edge of its schema: optional fields both present and absent,
    // null vs missing, empty arrays, and both branches of the discriminated IPC union.
    write_fixture(
        &dir,
        "parse-options",
        &ParseOptions {
            strip_external: true,
            strip_scripts: false,
            max_nodes: Some(200_000),
        },
    );
    write_fixture(
        &dir,
        "parse-options-minimal",
        &ParseOptions {
            strip_external: false,
            strip_scripts: false,
            max_nodes: None,
        },
    );
    write_fixture(
        &dir,
        "parse-stats",
        &ParseStats {
            node_count: 42,
            max_depth: 7,
            duration_ms: 12.5,
        },
    );
    write_fixture(
        &dir,
        "parse-svg-request",
        &ParseSvgRequest {
            path: "C:\\data\\figures\\panel.svg".to_owned(),
            options: Some(ParseOptions {
                strip_external: true,
                strip_scripts: true,
                max_nodes: None,
            }),
        },
    );
    write_fixture(
        &dir,
        "parse-svg-response",
        &ParseSvgResponse {
            ast: FlatAst {
                nodes: vec![FlatNode {
                    id: 1,
                    parent: -1,
                    kind: "svg".to_owned(),
                    attrs: vec![],
                    children: vec![],
                    text: None,
                }],
                root_ids: vec![1],
                diagnostics: vec![],
                security: SecurityReport {
                    stripped: vec![],
                    warnings: vec![],
                },
            },
            stats: ParseStats {
                node_count: 1,
                max_depth: 0,
                duration_ms: 2.5,
            },
        },
    );
    write_fixture(
        &dir,
        "parse-progress",
        &ParseProgress {
            processed_nodes: 4096,
            total_nodes: 200_000,
            diagnostic_count: 3,
            done: false,
        },
    );
    write_fixture(
        &dir,
        "diagnostic",
        &Diagnostic {
            level: DiagnosticLevel::Warn,
            code: "PARSE_USE_CYCLE".to_owned(),
            message: "use chain contains a cycle".to_owned(),
            node_id: Some(17),
            line: Some(23),
        },
    );
    write_fixture(
        &dir,
        "diagnostic-minimal",
        &Diagnostic {
            level: DiagnosticLevel::Info,
            code: "PARSE_TOO_LARGE".to_owned(),
            message: "node budget reached".to_owned(),
            node_id: None,
            line: None,
        },
    );
    write_fixture(
        &dir,
        "stripped-item",
        &StrippedItem {
            node_id: Some(3),
            what: "foreignObject".to_owned(),
            reason: "arbitrary HTML is not allowed".to_owned(),
        },
    );
    write_fixture(
        &dir,
        "security-report",
        &SecurityReport {
            stripped: vec![StrippedItem {
                node_id: Some(3),
                what: "script".to_owned(),
                reason: "scripts are never allowed".to_owned(),
            }],
            warnings: vec!["external reference removed".to_owned()],
        },
    );
    write_fixture(
        &dir,
        "flat-node",
        &FlatNode {
            id: 1,
            parent: -1,
            kind: "svg".to_owned(),
            attrs: vec![("viewBox".to_owned(), "0 0 100 50".to_owned())],
            children: vec![2, 3],
            text: None,
        },
    );
    write_fixture(
        &dir,
        "flat-node-with-text",
        &FlatNode {
            id: 4,
            parent: 2,
            kind: "text".to_owned(),
            attrs: vec![],
            children: vec![],
            text: Some("Fig. 1".to_owned()),
        },
    );
    write_fixture(
        &dir,
        "flat-ast",
        &FlatAst {
            nodes: vec![
                FlatNode {
                    id: 1,
                    parent: -1,
                    kind: "svg".to_owned(),
                    attrs: vec![("viewBox".to_owned(), "0 0 100 50".to_owned())],
                    children: vec![2],
                    text: None,
                },
                FlatNode {
                    id: 2,
                    parent: 1,
                    kind: "rect".to_owned(),
                    attrs: vec![
                        ("x".to_owned(), "1".to_owned()),
                        ("width".to_owned(), "4".to_owned()),
                    ],
                    children: vec![],
                    text: None,
                },
            ],
            root_ids: vec![1],
            diagnostics: vec![Diagnostic {
                level: DiagnosticLevel::Warn,
                code: "PARSE_USE_CYCLE".to_owned(),
                message: "use chain contains a cycle".to_owned(),
                node_id: Some(2),
                line: None,
            }],
            security: SecurityReport {
                stripped: vec![StrippedItem {
                    node_id: None,
                    what: "script".to_owned(),
                    reason: "scripts are never allowed".to_owned(),
                }],
                warnings: vec![],
            },
        },
    );
    write_fixture(
        &dir,
        "app-error",
        &AppError {
            code: "IPC_INVALID_ARG".to_owned(),
            message: "payload is empty".to_owned(),
            detail: Some(json!({ "field": "payload" })),
        },
    );
    write_fixture(
        &dir,
        "app-info",
        &AppInfo {
            name: "Stackits".to_owned(),
            version: "0.1.0".to_owned(),
        },
    );
    write_fixture(
        &dir,
        "echo-args-null",
        &EchoArgs {
            payload: serde_json::Value::Null,
        },
    );
    write_fixture(
        &dir,
        "echo-args-nested",
        &EchoArgs {
            payload: json!({
                "empty": {},
                "list": [1, 2, 3],
                "deep": { "a": { "b": { "c": [null, true, "x"] } } },
            }),
        },
    );
    write_fixture(
        &dir,
        "echo-result-null",
        &EchoResult {
            payload: serde_json::Value::Null,
        },
    );
    write_fixture(
        &dir,
        "ipc-request",
        &IpcRequest {
            encoding: Encoding::Json,
            transfer_mode: Some(TransferMode::Inline),
            payload: FixturePayload { value: 7 },
        },
    );
    write_fixture(
        &dir,
        "ipc-response-ok",
        &IpcResponse::Success(IpcSuccess {
            ok: true,
            data: FixturePayload { value: 7 },
        }),
    );
    write_fixture(
        &dir,
        "ipc-response-error",
        &IpcResponse::<FixturePayload>::Failure(IpcFailure {
            ok: false,
            error: AppError {
                code: "PARSE_INVALID_XML".to_owned(),
                message: "unclosed tag".to_owned(),
                detail: Some(json!({ "line": 3 })),
            },
        }),
    );

    // S0-4.2: the .stackits framing contracts. One sample with an asset and an original SVG,
    // one minimal sample, so both optional branches are pinned on both sides.
    let frame_header = ProjectFrameHeader {
        manifest: Manifest {
            format_version: 1,
            document_id: "doc-fixture".to_owned(),
            created_at: "2026-12-18T00:00:00.000Z".to_owned(),
            app_version: "0.0.0-test".to_owned(),
            asset_count: 1,
        },
        document_byte_length: 128,
        assets: vec![ByteRange {
            id: "asset-0".to_owned(),
            mime_type: "image/png".to_owned(),
            offset: 128,
            length: 64,
        }],
        original_svg: Some(ByteRange {
            id: "original.svg".to_owned(),
            mime_type: "image/svg+xml".to_owned(),
            offset: 192,
            length: 256,
        }),
    };
    write_fixture(&dir, "project-frame-header", &frame_header);
    write_fixture(
        &dir,
        "save-frame-meta",
        &SaveFrameMeta {
            path: "C:\\Users\\中文\\实验.stackits".to_owned(),
            header: frame_header,
        },
    );
}
