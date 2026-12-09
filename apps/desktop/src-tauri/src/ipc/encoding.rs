//! Payload encoding for IPC (S0-2.2).
//!
//! Three encodings are declared in the contract — `json`, `msgpack`, `bincode` — and exactly one is
//! implemented. That asymmetry is deliberate and is the whole point of this module:
//!
//! * `json` is complete. It goes through `serde_json`, which is already the fixture format, so a
//!   payload that round-trips in the contract tests round-trips here too.
//! * `msgpack` and `bincode` return [`IPC_ENCODING_NOT_IMPLEMENTED`] instead of falling back to
//!   JSON. A silent fallback would make the `encoding` field a lie: a caller that asks for msgpack
//!   and receives JSON bytes has no way to tell, and the bug would surface later as a misparse in
//!   whichever side first tries to decode with the codec it asked for.
//!
//! **M1 integration point.** Replace the two `Err` arms in [`encode`] and [`decode`] with real
//! codecs (`rmp-serde` for msgpack, `bincode` for bincode). The signatures are final: no call site
//! changes, only these two functions. Both crates are MIT/Apache-2.0, so architecture rule 10 holds
//! when they arrive.
//!
//! **Why bytes at all?** [`encode`] returns `Vec<u8>` rather than `String`. JSON is UTF-8 so the
//! string form would work today, but the signature is what the other two encodings need, and
//! changing it later would ripple through every call site for no benefit.

use serde::Serialize;
use stackits_contracts::{error_codes, Encoding};

use super::error::{app_error, AppResult};

/// Message attached to [`error_codes::IPC_ENCODING_NOT_IMPLEMENTED`].
///
/// One string, used by both directions, so a log line and a UI message cannot describe the same
/// gap differently.
pub const ENCODING_GAP: &str =
    "Only the 'json' IPC encoding is implemented in M1; msgpack and bincode are planned";

/// Serialise `value` with the requested wire encoding.
///
/// # Errors
///
/// * [`error_codes::IPC_ENCODING_NOT_IMPLEMENTED`] for `msgpack` / `bincode` — the codecs are
///   declared in the contract but not wired up (M1 integration point, see the module docs).
/// * [`error_codes::IPC_INVALID_ARG`] when `json` serialisation fails, which happens for a value
///   containing a map with non-string keys or a float that is NaN/infinite. Both are programming
///   mistakes in the caller's payload, not user conditions.
pub fn encode<T: Serialize + ?Sized>(encoding: Encoding, value: &T) -> AppResult<Vec<u8>> {
    match encoding {
        Encoding::Json => serde_json::to_vec(value).map_err(|error| {
            app_error(
                error_codes::IPC_INVALID_ARG,
                format!("The payload could not be encoded as json: {error}"),
            )
        }),
        Encoding::Msgpack | Encoding::Bincode => Err(app_error(
            error_codes::IPC_ENCODING_NOT_IMPLEMENTED,
            ENCODING_GAP,
        )),
    }
}

/// Deserialise `bytes` with the requested wire encoding.
///
/// # Errors
///
/// * [`error_codes::IPC_ENCODING_NOT_IMPLEMENTED`] for `msgpack` / `bincode`.
/// * [`error_codes::IPC_INVALID_ARG`] when the bytes are not valid UTF-8 JSON or do not match `T`.
///   A malformed payload is the caller's fault, and reporting it as a distinct code keeps it
///   distinguishable from "the codec is missing".
pub fn decode<T: serde::de::DeserializeOwned>(encoding: Encoding, bytes: &[u8]) -> AppResult<T> {
    match encoding {
        Encoding::Json => serde_json::from_slice(bytes).map_err(|error| {
            app_error(
                error_codes::IPC_INVALID_ARG,
                format!("The payload is not valid json for this command: {error}"),
            )
        }),
        Encoding::Msgpack | Encoding::Bincode => Err(app_error(
            error_codes::IPC_ENCODING_NOT_IMPLEMENTED,
            ENCODING_GAP,
        )),
    }
}

#[cfg(test)]
mod tests {
    #![allow(clippy::unwrap_used, clippy::expect_used)]

    use super::*;

    #[derive(Debug, PartialEq, serde::Serialize, serde::Deserialize)]
    #[serde(rename_all = "camelCase", deny_unknown_fields)]
    struct Sample {
        value: u32,
        label: String,
    }

    fn sample() -> Sample {
        Sample {
            value: 7,
            label: "seven".to_owned(),
        }
    }

    #[test]
    fn json_round_trips() {
        let bytes = encode(Encoding::Json, &sample()).unwrap();
        assert_eq!(bytes, br#"{"value":7,"label":"seven"}"#);
        let back: Sample = decode(Encoding::Json, &bytes).unwrap();
        assert_eq!(back, sample());
    }

    /// AC4: the two unimplemented codecs must fail with a stable code, not panic and not silently
    /// produce JSON. Asserting the code (rather than the message) is rule 12 in action.
    #[test]
    fn msgpack_and_bincode_report_the_not_implemented_code() {
        for encoding in [Encoding::Msgpack, Encoding::Bincode] {
            let error = encode(encoding, &sample()).expect_err("encoding must fail");
            assert_eq!(error.code, "IPC_ENCODING_NOT_IMPLEMENTED");
            assert_eq!(error.detail, None);

            let error = decode::<Sample>(encoding, b"whatever").expect_err("decoding must fail");
            assert_eq!(error.code, "IPC_ENCODING_NOT_IMPLEMENTED");
        }
    }

    /// A payload that cannot be represented in JSON is a caller bug, and it must surface as
    /// `IPC_INVALID_ARG` rather than as a panic or as `IPC_ENCODING_NOT_IMPLEMENTED` (which would
    /// send someone hunting for a missing codec).
    #[test]
    fn an_unencodable_payload_is_an_invalid_argument() {
        // A map whose keys are not strings has no JSON representation. Chosen over a NaN field on
        // purpose: serde_json silently turns NaN into `null` (pinned by the test below), so the
        // NaN version of this test would have asserted the opposite of what actually happens.
        let mut map: std::collections::BTreeMap<(i32, i32), &str> =
            std::collections::BTreeMap::new();
        map.insert((1, 2), "pair");

        let error = encode(Encoding::Json, &map).expect_err("tuple keys are not JSON keys");
        assert_eq!(error.code, "IPC_INVALID_ARG");
    }

    /// Pins a `serde_json` behaviour that would otherwise surprise a caller: a non-finite float is
    /// *not* an encode error, it becomes `null`. Asserted so nobody later "fixes" the codec by
    /// assuming the hostile case already failed upstream.
    #[test]
    fn a_non_finite_float_encodes_as_null_rather_than_failing() {
        #[derive(serde::Serialize)]
        struct NonFinite {
            value: f64,
        }
        let bytes = encode(Encoding::Json, &NonFinite { value: f64::NAN })
            .expect("serde_json maps NaN to null instead of erroring");
        assert_eq!(String::from_utf8(bytes).unwrap(), r#"{"value":null}"#);
    }

    /// 防错自检 C: malformed bytes must be an error, and an empty byte slice is the boundary case
    /// worth naming — it is what a truncated message actually looks like.
    #[test]
    fn malformed_and_empty_json_are_invalid_arguments() {
        for bytes in [&b""[..], &b"{"[..], &b"null"[..]] {
            let error = decode::<Sample>(Encoding::Json, bytes).expect_err("must not decode");
            assert_eq!(error.code, "IPC_INVALID_ARG");
            assert!(!error.message.is_empty());
        }
    }
}
