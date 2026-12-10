//! Criterion benchmark over the B1–B5 parser fixtures (S0-6.1).
//!
//! Fixture SVGs are intentionally not committed (see `benchmarks/files/manifest.json` and
//! `.gitignore`): regenerate them with `pnpm bench:gen` before running this benchmark. Missing
//! files are skipped, so a fresh clone still builds and the JSON report records what was measured.
//!
//! Two numbers are produced per fixture:
//!
//! - a Criterion distribution (`target/criterion/...`), for statistics and regression comparison;
//! - a single warm-run wall time in `benchmarks/derived/parse-bench.json`, for the Story's
//!   `B5 50 MiB < 3000 ms` acceptance check and its 1.5x CI warning line.

use std::fs;
use std::hint::black_box;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

use criterion::Criterion;
use serde_json::{json, Value};
use stackits_parser::stream::{default_parse_options, parse_svg_bytes};

/// Hard budget from the Story for B5 (50 MiB / 200k nodes).
const BUDGET_MS: f64 = 3000.0;
/// CI warns at 1.5x the budget.
const WARN_FACTOR: f64 = 1.5;

/// One fixture from `benchmarks/files/manifest.json`.
struct BenchCase {
    /// Stable fixture id (B1..B5), used as the Criterion benchmark id.
    id: String,
    /// Absolute path to the generated SVG.
    path: PathBuf,
}

/// Locate the workspace root from the crate manifest (no reliance on the current directory).
fn workspace_root() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("..")
        .join("..")
}

/// Read the manifest and return the fixtures that are actually present on disk.
fn available_cases(root: &Path) -> Vec<BenchCase> {
    let manifest_path = root.join("benchmarks").join("files").join("manifest.json");
    let raw = match fs::read_to_string(&manifest_path) {
        Ok(raw) => raw,
        Err(error) => {
            eprintln!("bench: cannot read {}: {error}", manifest_path.display());
            return Vec::new();
        },
    };
    let manifest: Value = match serde_json::from_str(&raw) {
        Ok(manifest) => manifest,
        Err(error) => {
            eprintln!("bench: invalid manifest: {error}");
            return Vec::new();
        },
    };
    let Some(files) = manifest.get("files").and_then(Value::as_array) else {
        return Vec::new();
    };
    files
        .iter()
        .filter_map(|entry| {
            let id = entry.get("id")?.as_str()?.to_owned();
            let name = entry.get("file")?.as_str()?;
            let path = root.join("benchmarks").join("files").join(name);
            if !path.is_file() {
                eprintln!("bench: {} is missing, skipping", path.display());
                return None;
            }
            Some(BenchCase { id, path })
        })
        .collect()
}

/// One measured fixture, written into the JSON report.
#[derive(serde::Serialize)]
struct CaseReport {
    /// Fixture id.
    id: String,
    /// Fixture file name (not the absolute path, which is machine-specific).
    file: String,
    /// Input size in bytes.
    bytes: u64,
    /// Nodes in the flattened AST.
    nodes: usize,
    /// Root node count (normally 1).
    root_ids: usize,
    /// Deepest nesting level.
    max_depth: u64,
    /// Wall clock milliseconds for one parse.
    elapsed_ms: f64,
}

/// Depth of a node, walking `parent` links (IDs are 1-based indices).
fn depth_of(nodes: &[stackits_parser::contracts::FlatNode], index: usize) -> u64 {
    let mut depth = 0;
    let mut parent = nodes.get(index).map_or(-1, |node| node.parent);
    while parent >= 0 {
        depth += 1;
        parent = nodes
            .get((parent - 1) as usize)
            .map_or(-1, |node| node.parent);
    }
    depth
}

fn main() {
    let root = workspace_root();
    let cases = available_cases(&root);
    let opts = default_parse_options();

    let mut criterion: Criterion = Criterion::default()
        .sample_size(10)
        .warm_up_time(Duration::from_millis(300))
        .measurement_time(Duration::from_millis(1200))
        .configure_from_args();

    let mut reports = Vec::new();
    for case in &cases {
        let bytes = match fs::read(&case.path) {
            Ok(bytes) => bytes,
            Err(error) => {
                eprintln!("bench: cannot read {}: {error}", case.path.display());
                continue;
            },
        };
        criterion.bench_function(&case.id, |bench| {
            bench.iter(|| {
                let result = parse_svg_bytes(black_box(&bytes), black_box(&opts));
                black_box(result.ok());
            });
        });

        let started = Instant::now();
        let ast = parse_svg_bytes(&bytes, &opts).unwrap_or_else(|error| {
            panic!("{} failed with {}: {}", case.id, error.code, error.message)
        });
        let elapsed = started.elapsed();
        let max_depth = (0..ast.nodes.len())
            .map(|index| depth_of(&ast.nodes, index))
            .max()
            .unwrap_or(0);
        reports.push(CaseReport {
            id: case.id.clone(),
            file: case
                .path
                .file_name()
                .map_or_else(String::new, |name| name.to_string_lossy().into_owned()),
            bytes: bytes.len() as u64,
            nodes: ast.nodes.len(),
            root_ids: ast.root_ids.len(),
            max_depth,
            elapsed_ms: elapsed.as_secs_f64() * 1000.0,
        });
    }
    criterion.final_summary();

    let mut warnings = Vec::new();
    for report in &reports {
        if report.elapsed_ms > BUDGET_MS * WARN_FACTOR {
            warnings.push(format!(
                "{} took {:.1} ms, above the {:.0} ms warning line",
                report.id,
                report.elapsed_ms,
                BUDGET_MS * WARN_FACTOR
            ));
        }
    }
    let report_value = json!({
        "schemaVersion": 1,
        "budgetMs": BUDGET_MS,
        "warnMs": BUDGET_MS * WARN_FACTOR,
        "cases": reports,
        "warnings": warnings,
    });
    let output = root
        .join("benchmarks")
        .join("derived")
        .join("parse-bench.json");
    if let Some(parent) = output.parent() {
        if let Err(error) = fs::create_dir_all(parent) {
            eprintln!("bench: cannot create {}: {error}", parent.display());
        }
    }
    match serde_json::to_string_pretty(&report_value) {
        Ok(text) => {
            if let Err(error) = fs::write(&output, format!("{text}\n")) {
                eprintln!("bench: cannot write {}: {error}", output.display());
            } else {
                println!("bench: wrote {}", output.display());
            }
        },
        Err(error) => eprintln!("bench: cannot serialize report: {error}"),
    }
    for warning in &warnings {
        eprintln!("bench: WARNING: {warning}");
    }
}
