/**
 * Live Chromium render benchmark (S0-7.2).
 *
 * Builds a dedicated Vite page that drives the REAL Konva backend through the public `Renderer`
 * facade (or the S1-1.1 PixiJS spike), launches headless Chromium with Playwright, and records four
 * metrics into `render-bench.json` / `render-bench-pixi.json`: first-frame latency, steady-frame
 * latency, single-node patch latency, and peak JS heap (CDP `Performance.getMetrics`, with
 * `performance.memory` as a cross-check). Both engines use the same page, document, viewport,
 * viewport culling and chunked incremental rendering — only the drawing library differs.
 *
 * The pure helpers (`percentile`, `buildReport`, `summarizeFrames`) are exported so the Node test
 * suite can validate the stats and the gate contract without launching a browser.
 *
 * @module benchmarks/runner/suites/render-live
 */
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

import { chromium } from "playwright";

import { summarize, writeReport } from "../harness.mjs";
import { now, roundMs } from "../shared.mjs";

const RUNNER_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(RUNNER_DIR, "..", "..", "..");
const PAGE_DIR = join(REPO_ROOT, "benchmarks", "render-page");
const DIST_DIR = join(REPO_ROOT, "benchmarks", "derived", "render-page-dist");

/** Fixture identity shared by the page, the report, and the gate budgets. */
export const FIXTURE_PREFIX = "fixture-200000";
/** Engines the runner knows; both share the same measurement path. */
export const RENDER_ENGINES = Object.freeze(["konva", "pixi"]);
/** Number of steady frames sampled after the first paint. */
export const FRAME_COUNT = 30;
/** Number of independent first-frame samples. */
export const FIRST_FRAME_ITERATIONS = 5;
/** Number of independent single-node patch samples. */
export const PATCH_ITERATIONS = 20;

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".png": "image/png",
});

/**
 * Nearest-rank percentile on raw millisecond samples. No capture groups, no DOM (防错自检 D).
 *
 * @param {readonly number[]} samples
 * @param {number} fraction 0..1
 * @returns {number}
 */
export function percentile(samples, fraction) {
  if (samples.length === 0) return 0;
  if (!Number.isFinite(fraction) || fraction < 0 || fraction > 1) {
    throw new RangeError(`fraction must be in [0,1], received ${String(fraction)}`);
  }
  const sorted = [...samples].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.round(fraction * (sorted.length - 1))),
  );
  return roundMs(sorted[index] ?? 0);
}

/**
 * Thin wrapper around the shared harness summariser so tests can import it from one place.
 *
 * @param {readonly number[]} samples
 * @returns {import("../harness.mjs").LatencyStats}
 */
export function summarizeFrames(samples) {
  return summarize(samples);
}

/**
 * Build the four gate-compatible `SuiteResult` rows.
 *
 * Each metric gets a distinct fixture name so the gate's `BUDGETS[suite][fixture][metric]` table
 * can assign a different ceiling per metric without changing a line of gate code. Memory uses a
 * named `peakMemoryBytes` field rather than overloading `latencyMs.p95`: `readMetric` already
 * walks arbitrary dot paths, so the semantic metric name costs nothing and keeps the JSON honest.
 *
 * @param {{
 *   firstFrameMs?: readonly number[],
 *   frameMs?: readonly number[],
 *   patchMs?: readonly number[],
 *   peakBytes?: number,
 *   nodeCount?: number,
 *   recordedAt?: string,
 *   engine?: string,
 * }} measurements
 * @returns {import("../harness.mjs").SuiteResult[]}
 */
export function buildReport({
  firstFrameMs = [],
  frameMs = [],
  patchMs = [],
  peakBytes = 0,
  nodeCount = 200000,
  recordedAt = now(),
  engine = "konva",
} = {}) {
  const frameStats = summarizeFrames(frameMs);
  const name = engine === "konva" ? "render-live" : `render-live-${engine}`;
  const prefix = engine === "konva" ? FIXTURE_PREFIX : `${FIXTURE_PREFIX}-${engine}`;
  const base = {
    name,
    unitCount: nodeCount,
    recordedAt,
  };
  return [
    {
      ...base,
      fixture: `${prefix}-first-frame`,
      iterations: firstFrameMs.length,
      unitLabel: "ms/first-frame",
      latencyMs: summarizeFrames(firstFrameMs),
      throughputPerSecond: 0,
    },
    {
      ...base,
      fixture: `${prefix}-steady-frame`,
      iterations: frameMs.length,
      unitLabel: "ms/frame",
      latencyMs: frameStats,
      throughputPerSecond: frameStats.mean > 0 ? Math.round(1000 / frameStats.mean) : 0,
    },
    {
      ...base,
      fixture: `${prefix}-patch`,
      iterations: patchMs.length,
      unitLabel: "ms/patch",
      latencyMs: summarizeFrames(patchMs),
      throughputPerSecond: 0,
    },
    {
      ...base,
      fixture: `${prefix}-peak-memory`,
      iterations: 1,
      unitLabel: "bytes/peak-heap",
      latencyMs: { p50: 0, p95: 0, mean: 0, min: 0, max: 0 },
      throughputPerSecond: 0,
      peakMemoryBytes: roundMs(peakBytes),
    },
  ];
}

/**
 * Build the benchmark page with the Vite CLI.
 *
 * Spawned rather than imported: the runner must stay importable on a fresh clone before
 * `pnpm install`, and only this suite pulls in `vite`/`playwright`.
 *
 * @param {(message: string) => void} log
 * @param {string} engine
 * @returns {Promise<void>}
 */
function buildPage(log, engine) {
  return new Promise((buildResolve, buildReject) => {
    const child = spawn(
      "pnpm",
      ["exec", "vite", "build", "--config", join(PAGE_DIR, "vite.config.mjs")],
      // On Windows pnpm is a .ps1/.cmd shim, not a bare executable: `shell: true` lets the OS
      // resolve it (POSIX ignores it). Without this, spawn fails with ENOENT.
      { cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"], shell: true },
    );
    let output = "";
    child.stdout.on("data", (chunk) => {
      output += String(chunk);
    });
    child.stderr.on("data", (chunk) => {
      output += String(chunk);
    });
    child.on("error", buildReject);
    child.on("close", (code) => {
      if (code === 0) {
        log(`built real-${engine} benchmark page`);
        buildResolve();
        return;
      }
      buildReject(new Error(`vite build failed (exit ${String(code)}):\n${output.slice(-4000)}`));
    });
  });
}

/**
 * Minimal static file server for the built page. Path traversal is rejected, not normalised away.
 *
 * @param {string} root
 * @returns {import("node:http").Server}
 */
function serveDirectory(root) {
  return createServer((request, response) => {
    void (async () => {
      try {
        const url = new URL(request.url ?? "/", "http://127.0.0.1");
        const pathname = decodeURIComponent(url.pathname === "/" ? "/index.html" : url.pathname);
        const target = resolve(root, `.${pathname}`);
        if (target !== root && !target.startsWith(root + sep)) {
          response.writeHead(403).end();
          return;
        }
        const info = await stat(target);
        if (!info.isFile()) {
          response.writeHead(404).end();
          return;
        }
        const body = await readFile(target);
        response.writeHead(200, {
          "content-type": MIME_TYPES[extname(target)] ?? "application/octet-stream",
        });
        response.end(body);
      } catch {
        response.writeHead(404).end();
      }
    })();
  });
}

/**
 * Read `JSHeapUsedSize` from CDP. Falls back to 0 when the metric is unavailable so a metric gap
 * never crashes the whole gate; the cross-check value is recorded separately in the report.
 *
 * @param {import("playwright").CDPSession} client
 * @returns {Promise<number>}
 */
async function heapBytes(client) {
  try {
    const { metrics } = await client.send("Performance.getMetrics");
    const entry = metrics.find((metric) => metric.name === "JSHeapUsedSize");
    return typeof entry?.value === "number" ? entry.value : 0;
  } catch {
    return 0;
  }
}

/**
 * Run the whole live benchmark and write `render-bench.json`.
 *
 * @param {{ derivedDir: string, log?: (message: string) => void, engine?: string }} options
 * @returns {Promise<{ results: import("../harness.mjs").SuiteResult[], target: string, crossCheckBytes: number }>}
 */
export async function runRenderLive({ derivedDir, log = () => {}, engine = "konva" }) {
  if (!RENDER_ENGINES.includes(engine)) {
    throw new RangeError(`unknown render engine "${engine}"`);
  }
  await buildPage(log, engine);

  const server = serveDirectory(DIST_DIR);
  const address = await new Promise((listenResolve, listenReject) => {
    server.once("error", listenReject);
    server.listen(0, "127.0.0.1", () => listenResolve(server.address()));
  });

  let browser;
  try {
    browser = await chromium.launch({
      headless: true,
      // SwiftShader is a software WebGL backend: it makes the Pixi run reproducible on CI machines
      // without a GPU, and is the exact condition the S1-1.1 decision rule is written against.
      args:
        engine === "pixi"
          ? [
              "--enable-precise-memory-info",
              "--use-gl=angle",
              "--use-angle=swiftshader",
              "--enable-unsafe-swiftshader",
            ]
          : ["--enable-precise-memory-info"],
    });
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    const client = await page.context().newCDPSession(page);
    await client.send("Performance.enable");

    /** @type {string[]} */
    const pageErrors = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));

    await page.goto(`http://127.0.0.1:${address.port}/?renderer=${engine}`, { waitUntil: "load" });
    await page.waitForFunction(() => window.__bench?.ready === true, null, { timeout: 180000 });

    const observed = await page.evaluate(() => ({
      kind: window.__bench.rendererKind,
      type: window.__bench.rendererType,
    }));
    if (observed.kind !== engine) {
      throw new Error(
        `renderer kind mismatch: requested ${engine}, page reported ${observed.kind}`,
      );
    }
    log(`${engine} renderer type: ${observed.type || "n/a"}`);

    const nodeCount = /** @type {number} */ (await page.evaluate(() => window.__bench.nodeCount));

    /** @type {number[]} */
    const firstFrameMs = [];
    /** @type {number[]} */
    const heapSamples = [];
    for (let i = 0; i < FIRST_FRAME_ITERATIONS; i += 1) {
      firstFrameMs.push(
        /** @type {number} */ (await page.evaluate(() => window.__bench.renderOnce())),
      );
      heapSamples.push(await heapBytes(client));
    }
    log(
      `${engine} first frame: p95=${percentile(firstFrameMs, 0.95)}ms ` +
        `over ${FIRST_FRAME_ITERATIONS} sample(s)`,
    );

    const frameMs = /** @type {number[]} */ (
      await page.evaluate((count) => window.__bench.steadyFrames(count), FRAME_COUNT)
    );
    log(
      `${engine} steady frame: p95=${percentile(frameMs, 0.95)}ms ` +
        `over ${frameMs.length} frame(s)`,
    );
    heapSamples.push(await heapBytes(client));

    /** @type {number[]} */
    const patchMs = [];
    for (let i = 0; i < PATCH_ITERATIONS; i += 1) {
      patchMs.push(/** @type {number} */ (await page.evaluate(() => window.__bench.patch())));
    }
    log(`${engine} patch: p95=${percentile(patchMs, 0.95)}ms over ${patchMs.length} sample(s)`);
    heapSamples.push(await heapBytes(client));

    if (pageErrors.length > 0) {
      throw new Error(`browser page error(s): ${pageErrors.join(" | ")}`);
    }

    const crossCheckBytes = /** @type {number} */ (
      await page.evaluate(() => window.__bench.heapBytes())
    );
    const peakBytes = Math.max(0, ...heapSamples);
    const results = buildReport({
      firstFrameMs,
      frameMs,
      patchMs,
      peakBytes,
      nodeCount,
      engine,
    });
    const suiteName = engine === "konva" ? "render-live" : `render-live-${engine}`;
    const target = await writeReport(derivedDir, suiteName, results);
    log(`recorded ${engine} live render metrics -> ${target} (peak heap ${peakBytes} bytes)`);
    return { results, target, crossCheckBytes };
  } finally {
    if (browser !== undefined) await browser.close();
    await new Promise((closeResolve) => server.close(() => closeResolve()));
  }
}
