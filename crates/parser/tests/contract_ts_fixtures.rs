//! Read the TypeScript-authored contract fixtures (S0-1.3).
//!
//! `packages/shared-types/test/contracts.test.ts` writes committed JSON samples that were first
//! validated by the zod schemas. This test deserializes each one into the corresponding serde
//! mirror. Because every mirror uses `deny_unknown_fields`, a renamed or removed Rust field fails
//! here: serde reports the unexpected/missing key instead of silently dropping it.
//!
//! Failures are test failures, not panics with a stack trace to decode: each `expect` message names
//! the fixture file and the serde error, which is enough to find the diverging field immediately.
// `panic!` is the assertion mechanism here: a fixture that fails to deserialize makes the test
// fail with the fixture name and the serde error, which is the report a developer needs.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]
use std::fs;
use std::path::{Path, PathBuf};

use serde_json::json;
// S0-1.4: envelopes live in stackits-contracts, parse types in stackits-parser. This test is the
// only place where a TypeScript-authored fixture is deserialized by Rust, so it must name both.
use stackits_contracts::{
    AppError, AppInfo, ByteRange, EchoArgs, EchoResult, Encoding, FixturePayload, IpcRequest,
    IpcResponse, Manifest, ProjectFrameHeader, SaveFrameMeta, TransferMode,
};
use stackits_parser::contracts::{
    Diagnostic, DiagnosticLevel, FlatAst, FlatNode, ParseOptions, ParseProgress, ParseStats,
    ParseSvgRequest, ParseSvgResponse, SecurityReport, StrippedItem,
};

fn repo_root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
        .canonicalize()
        .expect("repository root must resolve")
}

fn fixture_dir() -> PathBuf {
    repo_root()
        .join("packages")
        .join("shared-types")
        .join("src")
        .join("contracts")
        .join("__fixtures__")
        .join("ts")
}

fn load(name: &str) -> serde_json::Value {
    let path = fixture_dir().join(format!("{name}.json"));
    let text =
        fs::read_to_string(&path).unwrap_or_else(|error| panic!("{}: {error}", path.display()));
    serde_json::from_str(&text).unwrap_or_else(|error| panic!("{}: {error}", path.display()))
}

fn deserialize<T: serde::de::DeserializeOwned>(name: &str) -> T {
    let value = load(name);
    serde_json::from_value(value).unwrap_or_else(|error| panic!("{name}.json: {error}"))
}

#[test]
fn parse_options_roundtrip() {
    let full: ParseOptions = deserialize("parse-options");
    assert!(full.strip_external);
    assert!(!full.strip_scripts);
    assert_eq!(full.max_nodes, Some(200_000));

    let minimal: ParseOptions = deserialize("parse-options-minimal");
    assert!(!minimal.strip_external);
    assert!(!minimal.strip_scripts);
    assert_eq!(minimal.max_nodes, None);
}

#[test]
fn parse_stats_roundtrip() {
    let stats: ParseStats = deserialize("parse-stats");
    assert_eq!(stats.node_count, 42);
    assert_eq!(stats.max_depth, 7);
    assert!((stats.duration_ms - 12.5).abs() < f64::EPSILON);
}

#[test]
fn parse_command_contracts_roundtrip() {
    let request: ParseSvgRequest = deserialize("parse-svg-request");
    assert_eq!(request.path, "C:\\data\\figures\\panel.svg");
    let options = request.options.expect("options present in this fixture");
    assert!(options.strip_external);
    assert!(options.strip_scripts);

    let response: ParseSvgResponse = deserialize("parse-svg-response");
    assert_eq!(response.ast.nodes.len(), 1);
    assert_eq!(response.stats.node_count, 1);

    let progress: ParseProgress = deserialize("parse-progress");
    assert_eq!(progress.processed_nodes, 4096);
    assert_eq!(progress.total_nodes, 200_000);
    assert!(!progress.done);
}

#[test]
fn diagnostics_roundtrip() {
    let full: Diagnostic = deserialize("diagnostic");
    assert_eq!(full.level, DiagnosticLevel::Warn);
    assert_eq!(full.code, "PARSE_USE_CYCLE");
    assert_eq!(full.node_id, Some(17));
    assert_eq!(full.line, Some(23));

    let minimal: Diagnostic = deserialize("diagnostic-minimal");
    assert_eq!(minimal.node_id, None);
    assert_eq!(minimal.line, None);
}

#[test]
fn security_contracts_roundtrip() {
    let stripped: StrippedItem = deserialize("stripped-item");
    assert_eq!(stripped.node_id, Some(3));
    assert_eq!(stripped.what, "foreignObject");

    let report: SecurityReport = deserialize("security-report");
    assert_eq!(report.stripped.len(), 1);
    assert_eq!(report.warnings, vec!["external reference removed"]);
}

#[test]
fn flat_nodes_roundtrip() {
    let node: FlatNode = deserialize("flat-node");
    assert_eq!(node.id, 1);
    assert_eq!(node.parent, -1);
    assert_eq!(node.text, None);
    assert_eq!(
        node.attrs,
        vec![("viewBox".to_owned(), "0 0 100 50".to_owned())]
    );

    let text: FlatNode = deserialize("flat-node-with-text");
    assert_eq!(text.text, Some("Fig. 1".to_owned()));
}

#[test]
fn flat_ast_roundtrip() {
    let ast: FlatAst = deserialize("flat-ast");
    assert_eq!(ast.nodes.len(), 2);
    assert_eq!(ast.root_ids, vec![1]);
    assert_eq!(ast.diagnostics.len(), 1);
    assert_eq!(ast.security.stripped.len(), 1);
}

#[test]
fn app_errors_roundtrip() {
    let full: AppError = deserialize("app-error");
    assert_eq!(full.code, "IPC_INVALID_ARG");
    assert!(full.detail.is_some());

    let minimal: AppError = deserialize("app-error-minimal");
    assert_eq!(minimal.code, "LICENSE_NOT_IMPLEMENTED");
    assert_eq!(minimal.detail, None);
}

#[test]
fn ipc_envelopes_roundtrip() {
    let request: IpcRequest<FixturePayload> = deserialize("ipc-request");
    assert_eq!(request.encoding, Encoding::Json);
    assert_eq!(request.transfer_mode, Some(TransferMode::Inline));
    assert_eq!(request.payload.value, 7);

    let ok: IpcResponse<FixturePayload> = deserialize("ipc-response-ok");
    match ok {
        IpcResponse::Success(success) => {
            assert!(success.ok);
            assert_eq!(success.data.value, 7);
        },
        IpcResponse::Failure(_) => panic!("ipc-response-ok.json must use the success branch"),
    }

    let error: IpcResponse<FixturePayload> = deserialize("ipc-response-error");
    match error {
        IpcResponse::Failure(failure) => {
            assert!(!failure.ok);
            assert_eq!(failure.error.code, "PARSE_INVALID_XML");
        },
        IpcResponse::Success(_) => panic!("ipc-response-error.json must use the failure branch"),
    }
}

#[test]
fn ipc_substrate_roundtrip() {
    // AC6 (S0-2.2): the four substrate shapes cross in both directions. `deny_unknown_fields` is
    // what makes a camelCase drift fail here rather than silently deserialising to a default.
    let info: AppInfo = deserialize("app-info");
    assert_eq!(info.name, "Stackits");
    assert_eq!(info.version, "0.1.0");

    // 防错自检 C: `null` is a legitimate echo payload, not a missing one. Deserialising it as
    // `Some(...)`-shaped data would lose the distinction, so assert the value literally.
    let null_args: EchoArgs = deserialize("echo-args-null");
    assert_eq!(null_args.payload, serde_json::Value::Null);

    let null_result: EchoResult = deserialize("echo-result-null");
    assert_eq!(null_result.payload, serde_json::Value::Null);

    let nested: EchoArgs = deserialize("echo-args-nested");
    assert_eq!(nested.payload["empty"], json!({}));
    assert_eq!(nested.payload["list"], json!([1, 2, 3]));
    assert_eq!(
        nested.payload["deep"]["a"]["b"]["c"],
        json!([null, true, "x"])
    );
}

/// S0-4.2: the framing contracts travel as a `[u32 metaLen][JSON meta][raw body]` byte payload.
/// A one-sided camelCase/field rename must fail here, not silently produce a zero-length range.
#[test]
fn project_frame_contracts_roundtrip() {
    let header: ProjectFrameHeader = deserialize("project-frame-header");
    assert_eq!(
        header.manifest,
        Manifest {
            format_version: 1,
            document_id: "doc-fixture".to_owned(),
            created_at: "2026-12-18T00:00:00.000Z".to_owned(),
            app_version: "0.0.0-test".to_owned(),
            asset_count: 1,
        }
    );
    assert_eq!(header.document_byte_length, 128);
    assert_eq!(
        header.assets,
        vec![ByteRange {
            id: "asset-0".to_owned(),
            mime_type: "image/png".to_owned(),
            offset: 128,
            length: 64,
        }]
    );
    assert_eq!(
        header.original_svg.as_ref().map(|range| range.length),
        Some(256)
    );

    let meta: SaveFrameMeta = deserialize("save-frame-meta");
    assert_eq!(meta.path, "C:\\Users\\中文\\实验.stackits");
    assert_eq!(meta.header, header);
}
