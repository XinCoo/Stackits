/**
 * Deterministic benchmark-fixture generator.
 *
 * Fixtures are derived artifacts: they are written under `benchmarks/derived/` (git-ignored) so
 * that a clean checkout never carries a 20 MB SVG in git history. The generator is seeded, so the
 * same node count always produces byte-identical output — a benchmark is only useful when the
 * input does not move under it.
 *
 * @module benchmarks/runner/suites/gen
 */

import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

/** @typedef {{ nodes: number, seed: number }} GenFixtureOptions */

/**
 * Mulberry32: 32-bit seeded PRNG. Chosen over a random library because the fixture generator must
 * be reproducible with zero dependencies.
 *
 * @param {number} seed
 * @returns {() => number} Uniform generator in `[0, 1)`.
 */
export function createRandom(seed) {
  let state = seed >>> 0;
  return function next() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Renders a single synthetic node as an SVG element.
 *
 * The mix of rect / circle / path is deliberate: the parser benchmark must not be a
 * single-element repeated a million times, because real scientific figures mix primitives with
 * long path data.
 *
 * @param {number} index
 * @param {() => number} random
 * @returns {string}
 */
function renderNode(index, random) {
  const x = Math.round(random() * 2000 * 100) / 100;
  const y = Math.round(random() * 1400 * 100) / 100;
  const size = Math.round((2 + random() * 40) * 100) / 100;
  const stroke = `#${((index * 2654435761) >>> 8).toString(16).padStart(6, "0").slice(0, 6)}`;

  switch (index % 4) {
    case 0:
      return `    <rect id="n${index}" x="${x}" y="${y}" width="${size}" height="${size}" fill="${stroke}" stroke="#111" stroke-width="0.5"/>`;
    case 1:
      return `    <circle id="n${index}" cx="${x}" cy="${y}" r="${size / 2}" fill="none" stroke="${stroke}" stroke-width="0.75"/>`;
    case 2: {
      const segments = 3 + (index % 5);
      const commands = [];
      for (let i = 0; i < segments; i += 1) {
        const px = Math.round((x + random() * 60) * 100) / 100;
        const py = Math.round((y + random() * 60) * 100) / 100;
        commands.push(`${i === 0 ? "M" : "L"}${px} ${py}`);
      }
      return `    <path id="n${index}" d="${commands.join(" ")}" fill="none" stroke="${stroke}" stroke-width="0.75"/>`;
    }
    default:
      return `    <line id="n${index}" x1="${x}" y1="${y}" x2="${x + size}" y2="${y + size}" stroke="${stroke}" stroke-width="0.5"/>`;
  }
}

/**
 * Builds a complete, valid SVG document containing exactly `nodes` drawable elements.
 *
 * @param {GenFixtureOptions} options
 * @returns {string}
 */
export function buildFixtureSvg({ nodes, seed }) {
  const random = createRandom(seed);
  const parts = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="510mm" height="680mm" viewBox="0 0 510 680" data-stackits-fixture="${nodes}">`,
    '  <g id="layer-1" transform="translate(0 0)">',
  ];
  for (let i = 0; i < nodes; i += 1) {
    parts.push(renderNode(i, random));
  }
  parts.push("  </g>", "</svg>", "");
  return parts.join("\n");
}

/**
 * Writes fixtures for the requested node counts.
 *
 * @param {{ derivedDir: string, nodeCounts: readonly number[], seed?: number, log: (message: string) => void }} options
 * @returns {Promise<Array<{ nodes: number, path: string, bytes: number }>>}
 */
export async function generateFixtures({ derivedDir, nodeCounts, seed = 0x5f3a1c, log }) {
  const fixturesDir = join(derivedDir, "fixtures");
  await mkdir(fixturesDir, { recursive: true });

  /** @type {Array<{ nodes: number, path: string, bytes: number }>} */
  const written = [];
  for (const nodes of nodeCounts) {
    const svg = buildFixtureSvg({ nodes, seed });
    const path = join(fixturesDir, `fixture-${nodes}.svg`);
    await writeFile(path, svg, "utf8");
    written.push({ nodes, path, bytes: Buffer.byteLength(svg, "utf8") });
    log(`generated ${nodes} nodes -> ${path} (${((written.at(-1)?.bytes ?? 0) / 1024) | 0} KiB)`);
  }
  return written;
}
