/**
 * `bench:project` — measures a `.stackits` save→load cycle including deflate and disk I/O.
 *
 * The runner has no dependencies and runs from a clean checkout before `pnpm install`, so this
 * suite re-states the shipped algorithms in plain JavaScript, exactly like `patch.mjs`:
 *
 * - `packages/core/src/model/project-io.ts` framing (`[u32 len][JSON][body]`),
 * - `packages/core/src/model/node-table.ts` bucket view / flat record,
 * - `apps/desktop/src-tauri/src/project_io.rs` ZIP32 container (method 8 / DEFLATE).
 *
 * Rust's own ZIP writer/reader is verified byte-for-byte by
 * `project_io::tests::zip_round_trip_preserves_bytes_and_names`, and the TS/Rust framing parity is
 * exercised by `packages/core/test/project-io.test.ts`; this suite supplies the *time* evidence for
 * S0-4.2 AC2 on a 200 000-node document.
 *
 * @module benchmarks/runner/suites/project
 */

import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { deflateRawSync, inflateRawSync } from "node:zlib";

import { DEFAULT_NODE_COUNTS } from "../shared.mjs";

const BUCKET_COUNT = 512;

const u16 = (value) => {
  const buffer = Buffer.alloc(2);
  buffer.writeUInt16LE(value, 0);
  return buffer;
};
const u32 = (value) => {
  const buffer = Buffer.alloc(4);
  buffer.writeUInt32LE(value, 0);
  return buffer;
};

/** CRC-32 table, identical to `crc32` in `apps/desktop/src-tauri/src/project_io.rs`. */
const CRC_TABLE = Array.from({ length: 256 }, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit += 1) {
    value = value & 1 ? 0xedb8_8320 ^ (value >>> 1) : value >>> 1;
  }
  return value >>> 0;
});

/** @param {Buffer} data */
function crc32(data) {
  let crc = 0xffff_ffff;
  for (const byte of data) {
    crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  }
  return (crc ^ 0xffff_ffff) >>> 0;
}

/**
 * @param {{ name: string, bytes: Buffer }[]} entries
 * @returns {Buffer}
 */
function writeZip(entries) {
  const locals = [];
  /** @type {Buffer[]} */
  const central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.name, "utf8");
    if (name.length > 0xffff) throw new RangeError(`ZIP entry name too long: ${entry.name}`);
    const compressed = deflateRawSync(entry.bytes);
    const checksum = crc32(entry.bytes);
    const local = Buffer.concat([
      u32(0x0403_4b50),
      u16(20),
      u16(0),
      u16(8),
      u16(0),
      u16(0),
      u32(checksum),
      u32(compressed.length),
      u32(entry.bytes.length),
      u16(name.length),
      u16(0),
      name,
      compressed,
    ]);
    locals.push(local);
    central.push(
      Buffer.concat([
        u32(0x0201_4b50),
        u16(20),
        u16(20),
        u16(0),
        u16(8),
        u16(0),
        u16(0),
        u32(checksum),
        u32(compressed.length),
        u32(entry.bytes.length),
        u16(name.length),
        u16(0),
        u16(0),
        u16(0),
        u16(0),
        u32(0),
        u32(offset),
        name,
      ]),
    );
    offset += local.length;
  }
  const directory = Buffer.concat(central);
  const eocd = Buffer.concat([
    u32(0x0605_4b50),
    u16(0),
    u16(0),
    u16(entries.length),
    u16(entries.length),
    u32(directory.length),
    u32(offset),
    u16(0),
  ]);
  return Buffer.concat([...locals, directory, eocd]);
}

/**
 * @param {Buffer} bytes
 * @returns {Map<string, Buffer>}
 */
function readZip(bytes) {
  let eocd = -1;
  for (let index = bytes.length - 22; index >= 0; index -= 1) {
    if (bytes.readUInt32LE(index) === 0x0605_4b50) {
      eocd = index;
      break;
    }
  }
  if (eocd < 0) throw new Error("ZIP EOCD not found");
  const count = bytes.readUInt16LE(eocd + 10);
  const directory = bytes.subarray(
    bytes.readUInt32LE(eocd + 16),
    bytes.readUInt32LE(eocd + 16) + bytes.readUInt32LE(eocd + 12),
  );
  /** @type {Map<string, Buffer>} */
  const entries = new Map();
  let cursor = 0;
  for (let index = 0; index < count; index += 1) {
    if (directory.readUInt32LE(cursor) !== 0x0201_4b50)
      throw new Error("bad central directory signature");
    const nameLength = directory.readUInt16LE(cursor + 28);
    const name = directory.subarray(cursor + 46, cursor + 46 + nameLength).toString("utf8");
    const local = directory.readUInt32LE(cursor + 42);
    const localNameLength = bytes.readUInt16LE(local + 26);
    const localExtraLength = bytes.readUInt16LE(local + 28);
    const compressedLength = bytes.readUInt32LE(local + 18);
    const start = local + 30 + localNameLength + localExtraLength;
    const compressed = bytes.subarray(start, start + compressedLength);
    entries.set(name, inflateRawSync(compressed));
    cursor +=
      46 + nameLength + directory.readUInt16LE(cursor + 30) + directory.readUInt16LE(cursor + 32);
  }
  return entries;
}

/** @param {string} id */
function bucketIndex(id) {
  let hash = 0;
  for (let i = 0; i < id.length; i += 1) hash = (Math.imul(hash, 31) + id.charCodeAt(i)) | 0;
  return Math.abs(hash % BUCKET_COUNT);
}

/** @param {Record<string, any>} flat */
function createView(flat) {
  /** @type {Array<Record<string, any>>} */
  const buckets = Array.from({ length: BUCKET_COUNT }, () => ({}));
  for (const [id, node] of Object.entries(flat)) buckets[bucketIndex(id)][id] = node;
  return new Proxy(
    {},
    {
      get: (_t, property) =>
        typeof property === "string" ? buckets[bucketIndex(property)]?.[property] : undefined,
      ownKeys: () => buckets.flatMap((bucket) => Object.keys(bucket)),
      getOwnPropertyDescriptor: (_t, property) => {
        if (typeof property !== "string") return undefined;
        const node = buckets[bucketIndex(property)]?.[property];
        return node === undefined
          ? undefined
          : { configurable: true, enumerable: true, writable: false, value: node };
      },
    },
  );
}

/** @param {number} nodes */
function buildFlatDocument(nodes) {
  /** @type {Record<string, any>} */
  const flat = {};
  for (let i = 0; i < nodes; i += 1) {
    const id = `node_${i.toString(36).padStart(5, "0")}`;
    flat[id] = {
      id,
      kind: "rect",
      parentId: null,
      visible: true,
      locked: false,
      transform: [1, 0, 0, 1, i, i],
      opacity: 1,
      width: 10,
      height: 20,
      fill: "#ff0000",
    };
  }
  return flat;
}

/**
 * Build `project` suite descriptors.
 *
 * @param {{ derivedDir: string, nodeCounts?: readonly number[], iterations?: number }} options
 * @returns {Array<{
 *   name: string, fixture: string, unitCount: number, unitLabel: string, iterations: number,
 *   operation: () => Promise<unknown>,
 * }>}
 */
export function describeProjectSuites({
  derivedDir,
  nodeCounts = DEFAULT_NODE_COUNTS,
  iterations = 3,
}) {
  return nodeCounts.map((nodes) => {
    const flat = buildFlatDocument(nodes);
    const document = JSON.stringify(flat);
    const manifest = {
      formatVersion: 1,
      documentId: `bench-${nodes}`,
      createdAt: "2026-12-18T00:00:00.000Z",
      appVersion: "bench",
      assetCount: 0,
    };
    const path = join(derivedDir, `project-${nodes}.stackits`);
    return {
      name: "project",
      fixture: `fixture-${nodes}.svg`,
      unitCount: nodes,
      unitLabel: "nodes",
      iterations,
      operation: async () => {
        // Save: Proxy view → plain record → framed bytes → ZIP → disk.
        const plain = { ...createView(flat) };
        const body = Buffer.from(JSON.stringify(plain), "utf8");
        const headerJson = Buffer.from(
          JSON.stringify({
            manifest,
            documentByteLength: body.length,
            assets: [],
          }),
          "utf8",
        );
        const archive = writeZip([
          { name: "manifest.json", bytes: Buffer.from(JSON.stringify(manifest), "utf8") },
          {
            name: "document.json",
            bytes: Buffer.concat([u32(headerJson.length), headerJson, body]),
          },
        ]);
        await writeFile(path, archive);

        // Load: disk → ZIP → framed bytes → plain record → Proxy view.
        const entries = readZip(await readFile(path));
        const framed = entries.get("document.json");
        if (framed === undefined) throw new Error("document.json missing");
        const headerLength = framed.readUInt32LE(0);
        const parsedHeader = JSON.parse(framed.subarray(4, 4 + headerLength).toString("utf8"));
        const parsed = JSON.parse(framed.subarray(4 + headerLength).toString("utf8"));
        const view = createView(parsed);
        const firstId = Object.keys(parsed)[0];
        if (firstId === undefined || view[firstId]?.id !== firstId)
          throw new Error("hydrated node id mismatch");
        if (parsedHeader.documentByteLength !== framed.length - 4 - headerLength)
          throw new Error("documentByteLength mismatch");
        return document.length;
      },
    };
  });
}
