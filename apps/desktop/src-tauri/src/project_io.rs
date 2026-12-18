//! Minimal ZIP container + raw byte frame for `.stackits` files (S0-4.2, ADR 0010).
//!
//! `zip` could not be fetched in the offline build environment, so this module implements the
//! small subset of the ZIP spec that the container needs: local headers, a central directory and
//! an EOCD record, with DEFLATE (method 8) via the already-locked `flate2` crate. No ZIP64: the
//! 50 MB design target is far below the 4 GiB ZIP32 limit, and exceeding it is a stable error
//! rather than a silent truncation.
//!
//! The large document is never JSON-encoded into an IPC argument. Save receives one raw byte
//! payload whose first four bytes give the length of a JSON `SaveFrameMeta` (path + frame header);
//! load returns one raw byte buffer whose first four bytes give the length of a `ProjectFrameHeader`.
//! Putting the save metadata in the body, rather than in HTTP headers, preserves non-ASCII Windows
//! paths. Frontend views slice the rest without copying (see `packages/core/src/model/project-io.ts`).

use std::io::{Read, Write};

use flate2::read::DeflateDecoder;
use flate2::write::DeflateEncoder;
use flate2::Compression;
use stackits_contracts::error_codes;
use stackits_contracts::{AppError, ByteRange, Manifest, ProjectFrameHeader, SaveFrameMeta};

/// One named entry in a `.stackits` archive.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ZipEntry {
    /// Archive path, e.g. `document.json` or `assets/0`.
    pub name: String,
    /// Uncompressed bytes.
    pub bytes: Vec<u8>,
}

fn app_error(code: &'static str, message: impl Into<String>) -> AppError {
    AppError {
        code: code.to_owned(),
        message: message.into(),
        detail: None,
    }
}

/// CRC-32 (IEEE 802.3) table. Computed once; `flate2` does not re-export its own table.
fn crc32(data: &[u8]) -> u32 {
    let mut table = [0u32; 256];
    for (index, slot) in table.iter_mut().enumerate() {
        let mut value = index as u32;
        for _ in 0..8 {
            value = if value & 1 != 0 {
                0xEDB8_8320 ^ (value >> 1)
            } else {
                value >> 1
            };
        }
        *slot = value;
    }
    let mut crc = 0xFFFF_FFFFu32;
    for byte in data {
        crc = table[((crc ^ u32::from(*byte)) & 0xFF) as usize] ^ (crc >> 8);
    }
    !crc
}

fn checked_u32(value: usize, what: &str) -> Result<u32, AppError> {
    u32::try_from(value).map_err(|_| {
        app_error(
            error_codes::PROJECT_IO,
            format!("{what} exceeds the 4 GiB ZIP32 limit"),
        )
    })
}

/// Write a DEFLATE-compressed ZIP archive. Entry order is preserved in the central directory.
pub fn write_zip(entries: &[ZipEntry]) -> Result<Vec<u8>, AppError> {
    let mut out: Vec<u8> = Vec::new();
    let mut central: Vec<u8> = Vec::new();

    for entry in entries {
        let name = entry.name.as_bytes();
        // The ZIP local/central headers store the name length as u16, not u32.
        let name_len = u16::try_from(name.len()).map_err(|_| {
            app_error(
                error_codes::PROJECT_IO,
                format!("ZIP entry name '{}' exceeds 65535 bytes", entry.name),
            )
        })?;
        let raw_len = checked_u32(entry.bytes.len(), "ZIP entry")?;

        let mut encoder = DeflateEncoder::new(Vec::new(), Compression::default());
        encoder.write_all(&entry.bytes).map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("deflate failed for {}: {error}", entry.name),
            )
        })?;
        let compressed = encoder.finish().map_err(|error| {
            app_error(
                error_codes::PROJECT_IO,
                format!("deflate finish failed for {}: {error}", entry.name),
            )
        })?;
        let compressed_len = checked_u32(compressed.len(), "deflated ZIP entry")?;
        let checksum = crc32(&entry.bytes);
        let offset = checked_u32(out.len(), "ZIP local header offset")?;

        // Local file header (signature, version, flags, method 8, zeroed time/date).
        out.extend_from_slice(&0x0403_4b50u32.to_le_bytes());
        out.extend_from_slice(&20u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&8u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(&checksum.to_le_bytes());
        out.extend_from_slice(&compressed_len.to_le_bytes());
        out.extend_from_slice(&raw_len.to_le_bytes());
        out.extend_from_slice(&name_len.to_le_bytes());
        out.extend_from_slice(&0u16.to_le_bytes());
        out.extend_from_slice(name);
        out.extend_from_slice(&compressed);

        // Central directory header.
        central.extend_from_slice(&0x0201_4b50u32.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&20u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&8u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes());
        central.extend_from_slice(&checksum.to_le_bytes());
        central.extend_from_slice(&compressed_len.to_le_bytes());
        central.extend_from_slice(&raw_len.to_le_bytes());
        central.extend_from_slice(&name_len.to_le_bytes());
        central.extend_from_slice(&0u16.to_le_bytes()); // extra
        central.extend_from_slice(&0u16.to_le_bytes()); // comment
        central.extend_from_slice(&0u16.to_le_bytes()); // disk
        central.extend_from_slice(&0u16.to_le_bytes()); // internal attrs
        central.extend_from_slice(&0u32.to_le_bytes()); // external attrs
        central.extend_from_slice(&offset.to_le_bytes());
        central.extend_from_slice(name);
    }

    let central_offset = checked_u32(out.len(), "ZIP central directory offset")?;
    let central_len = checked_u32(central.len(), "ZIP central directory")?;
    let count = checked_u32(entries.len(), "ZIP entry count")?;
    // EOCD stores the entry count as a u16; ZIP64 is deliberately out of scope.
    let count = u16::try_from(count).map_err(|_| {
        app_error(
            error_codes::PROJECT_IO,
            "ZIP entry count exceeds the 65535 EOCD limit (ZIP64 is not supported)",
        )
    })?;
    out.extend_from_slice(&central);
    out.extend_from_slice(&0x0605_4b50u32.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&count.to_le_bytes());
    out.extend_from_slice(&central_len.to_le_bytes());
    out.extend_from_slice(&central_offset.to_le_bytes());
    out.extend_from_slice(&0u16.to_le_bytes());
    Ok(out)
}

fn invalid(message: impl Into<String>) -> AppError {
    app_error(error_codes::PROJECT_INVALID_ARCHIVE, message)
}

/// Read a DEFLATE ZIP archive written by [`write_zip`] (also accepts method 0 / stored entries).
#[allow(clippy::too_many_lines)] // ZIP 字段校验逐条展开，拆分会牺牲错误定位
pub fn read_zip(bytes: &[u8]) -> Result<Vec<ZipEntry>, AppError> {
    if bytes.len() < 22 {
        return Err(invalid("ZIP archive is shorter than an EOCD record"));
    }
    // Find the EOCD from the end (a ZIP comment may follow it).
    let search_start = bytes.len() - 22;
    let mut eocd = None;
    for index in (0..=search_start).rev() {
        if bytes[index..index + 4] == 0x0605_4b50u32.to_le_bytes() {
            eocd = Some(index);
            break;
        }
    }
    let eocd = eocd.ok_or_else(|| invalid("ZIP end-of-central-directory record not found"))?;
    let cursor = |at: usize| -> Result<u32, AppError> {
        let slice: [u8; 4] = bytes
            .get(at..at + 4)
            .ok_or_else(|| invalid("truncated ZIP record"))?
            .try_into()
            .map_err(|_| invalid("truncated ZIP record"))?;
        Ok(u32::from_le_bytes(slice))
    };
    // EOCD entry counts are u16 (offsets 8 and 10); the u32 fields start at 12.
    let count = u16::from_le_bytes(
        bytes
            .get(eocd + 10..eocd + 12)
            .ok_or_else(|| invalid("truncated EOCD record"))?
            .try_into()
            .map_err(|_| invalid("truncated EOCD record"))?,
    ) as usize;
    let central_size = cursor(eocd + 12)? as usize;
    let central_offset = cursor(eocd + 16)? as usize;
    if central_offset
        .checked_add(central_size)
        .is_none_or(|end| end > eocd)
    {
        return Err(invalid("ZIP central directory overlaps the EOCD record"));
    }

    let mut central = &bytes[central_offset..central_offset + central_size];
    let mut entries = Vec::with_capacity(count);
    for _ in 0..count {
        if central.len() < 46 {
            return Err(invalid("truncated ZIP central directory header"));
        }
        let signature = u32::from_le_bytes(
            central[0..4]
                .try_into()
                .map_err(|_| invalid("bad signature"))?,
        );
        if signature != 0x0201_4b50 {
            return Err(invalid("unexpected ZIP central directory signature"));
        }
        let method = u16::from_le_bytes(
            central[10..12]
                .try_into()
                .map_err(|_| invalid("bad method"))?,
        );
        let name_len = u16::from_le_bytes(
            central[28..30]
                .try_into()
                .map_err(|_| invalid("bad name length"))?,
        ) as usize;
        let extra_len = u16::from_le_bytes(
            central[30..32]
                .try_into()
                .map_err(|_| invalid("bad extra length"))?,
        ) as usize;
        let comment_len = u16::from_le_bytes(
            central[32..34]
                .try_into()
                .map_err(|_| invalid("bad comment length"))?,
        ) as usize;
        let local_offset = u32::from_le_bytes(
            central[42..46]
                .try_into()
                .map_err(|_| invalid("bad local offset"))?,
        ) as usize;
        let name_end = 46usize
            .checked_add(name_len)
            .and_then(|value| value.checked_add(extra_len))
            .and_then(|value| value.checked_add(comment_len))
            .ok_or_else(|| invalid("ZIP entry lengths overflow"))?;
        if name_end > central.len() {
            return Err(invalid("ZIP entry name extends past the central directory"));
        }
        let name = String::from_utf8(central[46..46 + name_len].to_vec())
            .map_err(|_| invalid("ZIP entry name is not UTF-8"))?;
        central = &central[name_end..];

        if local_offset + 30 > bytes.len() {
            return Err(invalid("ZIP local header offset out of range"));
        }
        let local = &bytes[local_offset..];
        let local_sig = u32::from_le_bytes(
            local[0..4]
                .try_into()
                .map_err(|_| invalid("bad local signature"))?,
        );
        if local_sig != 0x0403_4b50 {
            return Err(invalid("unexpected ZIP local header signature"));
        }
        let local_name_len = u16::from_le_bytes(
            local[26..28]
                .try_into()
                .map_err(|_| invalid("bad local name length"))?,
        ) as usize;
        let local_extra_len = u16::from_le_bytes(
            local[28..30]
                .try_into()
                .map_err(|_| invalid("bad local extra length"))?,
        ) as usize;
        let compressed_len = u32::from_le_bytes(
            local[18..22]
                .try_into()
                .map_err(|_| invalid("bad compressed size"))?,
        ) as usize;
        let data_start = local_offset
            .checked_add(30)
            .and_then(|value| value.checked_add(local_name_len))
            .and_then(|value| value.checked_add(local_extra_len))
            .ok_or_else(|| invalid("ZIP data offset overflow"))?;
        let data_end = data_start
            .checked_add(compressed_len)
            .ok_or_else(|| invalid("ZIP data length overflow"))?;
        if data_end > bytes.len() {
            return Err(invalid("ZIP entry data extends past the archive"));
        }
        let compressed = &bytes[data_start..data_end];
        let raw = match method {
            0 => compressed.to_vec(),
            8 => {
                let mut decoder = DeflateDecoder::new(compressed);
                let mut buffer = Vec::new();
                decoder
                    .read_to_end(&mut buffer)
                    .map_err(|error| invalid(format!("deflate failed for {name}: {error}")))?;
                buffer
            },
            other => {
                return Err(invalid(format!(
                    "unsupported ZIP method {other} for {name}"
                )))
            },
        };
        let expected_crc =
            u32::from_le_bytes(local[14..18].try_into().map_err(|_| invalid("bad CRC"))?);
        if crc32(&raw) != expected_crc {
            return Err(invalid(format!("CRC mismatch for {name}")));
        }
        entries.push(ZipEntry { name, bytes: raw });
    }
    Ok(entries)
}

/// Find an entry by its exact archive path.
pub fn entry<'a>(entries: &'a [ZipEntry], name: &str) -> Result<&'a [u8], AppError> {
    entries
        .iter()
        .find(|entry| entry.name == name)
        .map(|entry| entry.bytes.as_slice())
        .ok_or_else(|| invalid(format!("missing ZIP entry {name}")))
}

/// Compute body ranges for a load frame. Offsets are relative to the body (after the 4-byte
/// length prefix and JSON header), matching `decodeFrameBuffer` in `@stackits/core`.
pub fn body_ranges(
    document_len: usize,
    assets: &[Vec<u8>],
    original_svg: Option<&[u8]>,
) -> (usize, Vec<ByteRange>, Option<ByteRange>) {
    let mut offset = document_len;
    let ranges: Vec<ByteRange> = assets
        .iter()
        .enumerate()
        .map(|(index, bytes)| {
            let range = ByteRange {
                id: format!("asset-{index}"),
                mime_type: "application/octet-stream".to_owned(),
                offset,
                length: bytes.len(),
            };
            offset += bytes.len();
            range
        })
        .collect();
    let original = original_svg.map(|bytes| {
        let range = ByteRange {
            id: "original.svg".to_owned(),
            mime_type: "image/svg+xml".to_owned(),
            offset,
            length: bytes.len(),
        };
        offset += bytes.len();
        range
    });
    (document_len, ranges, original)
}

/// Prefix a raw body with `[u32 LE header length][JSON header]`.
pub fn encode_frame(header: &ProjectFrameHeader, body: &[u8]) -> Result<Vec<u8>, AppError> {
    let json = serde_json::to_vec(header).map_err(|error| {
        app_error(
            error_codes::PROJECT_IO,
            format!("header encode failed: {error}"),
        )
    })?;
    let header_len = checked_u32(json.len(), "frame header")?;
    let mut out = Vec::with_capacity(4 + json.len() + body.len());
    out.extend_from_slice(&header_len.to_le_bytes());
    out.extend_from_slice(&json);
    out.extend_from_slice(body);
    Ok(out)
}

/// Decoded `[u32 LE metaLen][JSON meta][body]` save payload.
#[derive(Debug)]
pub struct SaveMeta {
    /// Destination path from the save dialog.
    pub path: String,
    /// How to slice `body`.
    pub header: ProjectFrameHeader,
    /// `document.json` + assets + optional original SVG, unframed.
    pub body: Vec<u8>,
}

/// Decode the raw save payload into its metadata and unframed body.
///
/// The prefix mirrors `encode_frame`: both directions use a little-endian `u32` length followed by
/// UTF-8 JSON, so neither side needs HTTP headers (which cannot carry non-ASCII Windows paths).
pub fn decode_save_meta(framed: &[u8]) -> Result<SaveMeta, AppError> {
    if framed.len() < 4 {
        return Err(invalid("save payload shorter than its length prefix"));
    }
    let meta_len = u32::from_le_bytes(
        framed[..4]
            .try_into()
            .map_err(|_| invalid("bad save payload length prefix"))?,
    ) as usize;
    let meta_end = meta_len
        .checked_add(4)
        .ok_or_else(|| invalid("save meta length overflow"))?;
    if meta_end > framed.len() {
        return Err(invalid("save meta length exceeds payload"));
    }
    let meta: SaveFrameMeta = serde_json::from_slice(&framed[4..meta_end]).map_err(|error| {
        app_error(
            error_codes::PROJECT_INVALID_ARCHIVE,
            format!("save metadata is malformed: {error}"),
        )
    })?;
    Ok(SaveMeta {
        path: meta.path,
        header: meta.header,
        body: framed[meta_end..].to_vec(),
    })
}

/// Read `manifest.json` and reject a container version this build cannot open.
pub fn parse_manifest(bytes: &[u8]) -> Result<Manifest, AppError> {
    let manifest: Manifest = serde_json::from_slice(bytes).map_err(|error| {
        app_error(
            error_codes::PROJECT_MANIFEST_UNSUPPORTED,
            format!("manifest.json is malformed: {error}"),
        )
    })?;
    if manifest.format_version != 1 {
        return Err(app_error(
            error_codes::PROJECT_MANIFEST_UNSUPPORTED,
            format!(
                "manifest formatVersion {} is not supported (expected 1)",
                manifest.format_version
            ),
        ));
    }
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used)] // 测试用 unwrap 让失败定位到具体断言
    use super::*;

    #[test]
    fn zip_round_trip_preserves_bytes_and_names() {
        let entries = vec![
            ZipEntry {
                name: "document.json".to_owned(),
                bytes: br#"{"schemaVersion":2}"#.to_vec(),
            },
            ZipEntry {
                name: "assets/0".to_owned(),
                bytes: vec![0u8, 1, 2, 255],
            },
        ];
        let archive = write_zip(&entries).unwrap();
        let back = read_zip(&archive).unwrap();
        assert_eq!(back, entries);
    }

    #[test]
    fn crc32_matches_the_standard_check_value() {
        assert_eq!(crc32(b"123456789"), 0xCBF4_3926);
    }

    #[test]
    fn corrupt_crc_is_rejected() {
        let mut archive = write_zip(&[ZipEntry {
            name: "document.json".to_owned(),
            bytes: b"hello".to_vec(),
        }])
        .unwrap();
        // Flip a byte in the compressed stream (past the 30-byte local header + name).
        let at = 30 + "document.json".len();
        archive[at] ^= 0xFF;
        let error = read_zip(&archive).unwrap_err();
        assert_eq!(error.code, error_codes::PROJECT_INVALID_ARCHIVE);
    }

    #[test]
    fn save_meta_round_trips_a_non_ascii_path() {
        let header = ProjectFrameHeader {
            manifest: Manifest {
                format_version: 1,
                document_id: "doc-1".to_owned(),
                created_at: "2026-12-18T00:00:00.000Z".to_owned(),
                app_version: "test".to_owned(),
                asset_count: 0,
            },
            document_byte_length: 4,
            assets: Vec::new(),
            original_svg: None,
        };
        let meta = SaveFrameMeta {
            path: "C:\\Users\\中文\\文档\\实验.stackits".to_owned(),
            header,
        };
        let json = serde_json::to_vec(&meta).unwrap();
        let mut framed = (json.len() as u32).to_le_bytes().to_vec();
        framed.extend_from_slice(&json);
        framed.extend_from_slice(&[1, 2, 3, 4, 5]);

        let decoded = decode_save_meta(&framed).unwrap();
        assert_eq!(decoded.path, meta.path);
        assert_eq!(decoded.header, meta.header);
        assert_eq!(decoded.body, vec![1, 2, 3, 4, 5]);
    }

    #[test]
    fn save_meta_rejects_a_truncated_prefix_and_an_oversized_length() {
        for framed in [vec![1, 2, 3], 0xFFFF_FFFFu32.to_le_bytes().to_vec()] {
            let error = decode_save_meta(&framed).unwrap_err();
            assert_eq!(error.code, error_codes::PROJECT_INVALID_ARCHIVE);
        }
    }

    #[test]
    fn manifest_rejects_an_unknown_format_version() {
        let bytes = br#"{"formatVersion":99,"documentId":"d","createdAt":"t","appVersion":"a","assetCount":0}"#;
        let error = parse_manifest(bytes).unwrap_err();
        assert_eq!(error.code, error_codes::PROJECT_MANIFEST_UNSUPPORTED);
    }
}
