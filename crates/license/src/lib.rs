//! Licensing primitives for Stackits.
//!
//! Architecture rule 7: licensing sits behind a [`LicenseGate`] abstraction, and the MVP gate is
//! always true. This crate provides the *shape* of the real thing without the secret half of it:
//!
//! * The private key never exists in this repository, in the client, or in the build pipeline. A
//!   licence is a payload signed on the vendor side; the client only ever holds the public key.
//! * Machine identity is a salted SHA-256 digest, so the binding is "one code, one machine" without
//!   collecting and transmitting hardware identifiers in the clear.
//! * Verification failures are values, not panics — the UI has to render them.
//!
//! What is deliberately *not* here yet: the Ed25519 signature check. `LicenseGate` is the seam, and
//! [`DevGate`] fills it during the MVP so the whole application can be exercised end to end.

/// Reasons a licence can be rejected. Stable strings — they are shown to the user verbatim.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LicenseError {
    /// No licence was supplied at all.
    Missing,
    /// The payload could not be parsed.
    Malformed,
    /// The signature did not verify against the embedded public key.
    BadSignature,
    /// The licence was issued for a different machine.
    MachineMismatch,
    /// The licence has expired.
    Expired,
}

impl LicenseError {
    /// Human-readable message suitable for the licensing dialog.
    #[must_use]
    pub const fn message(self) -> &'static str {
        match self {
            Self::Missing => "No licence key found. Enter your key to continue.",
            Self::Malformed => "That key is not in the expected format.",
            Self::BadSignature => "That key could not be verified.",
            Self::MachineMismatch => "This key was issued for a different computer.",
            Self::Expired => "This licence has expired.",
        }
    }
}

/// Outcome of a licence check.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum LicenseState {
    /// Full functionality.
    Active {
        /// Machine-bound identifier the licence was issued against.
        machine_id: String,
        /// Days remaining, when the licence is time-limited.
        days_remaining: Option<u32>,
    },
    /// Read-only mode: documents open, edits are blocked, exports unlocked after renewal.
    ReadOnly {
        /// Why the gate closed.
        reason: LicenseError,
    },
}

impl LicenseState {
    /// Can the user edit documents right now?
    #[must_use]
    pub const fn can_edit(&self) -> bool {
        matches!(self, Self::Active { .. })
    }
}

/// The seam every licensing decision goes through.
///
/// Nothing in the UI may test "are we licensed" directly; it asks the gate. That keeps the payload
/// format, the signature scheme, and the machine-binding rule replaceable in one place.
pub trait LicenseGate: Send + Sync {
    /// Evaluate the licence for this machine.
    fn evaluate(&self) -> LicenseState;

    /// The machine identifier this gate binds to, for display and support.
    fn machine_id(&self) -> String;
}

/// Machine identity: a salted digest of the platform's stable identifiers.
///
/// The raw identifiers are hashed and then dropped; only the digest leaves this function. The salt
/// is public, which is fine — it stops trivial rainbow-table lookups, and it is not the secret.
#[must_use]
pub fn machine_id_from(raw_identifiers: &[&str]) -> String {
    let mut hasher_input = Vec::with_capacity(64);
    hasher_input.extend_from_slice(b"stackits-machine-v1:");
    for identifier in raw_identifiers {
        hasher_input.extend_from_slice(identifier.as_bytes());
        hasher_input.push(0x1f); // unit separator keeps `["ab","c"]` distinct from `["a","bc"]`
    }
    let digest = sha256(&hasher_input);
    to_hex(&digest)[..32].to_string()
}

/// A parsed licence payload.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LicensePayload {
    /// Machine the licence is bound to.
    pub machine_id: String,
    /// Issue date, as days since the Unix epoch (kept integer to stay dependency-free).
    pub issued_on_day: u32,
    /// Expiry as days since the Unix epoch; `None` for perpetual licences.
    pub expires_on_day: Option<u32>,
    /// Opaque signature bytes.
    pub signature: Vec<u8>,
}

/// Parse `stackits://<machine_id>/<issued>/<expires>/<signature-hex>`.
///
/// `expires` is `-` for a perpetual licence. Kept strict: an unparseable key is a user-facing error,
/// not a silent default.
/// Not marked `#[must_use]`: `Result` already carries that attribute.
pub fn parse_license(key: &str) -> Result<LicensePayload, LicenseError> {
    let trimmed = key.trim();
    let rest = trimmed
        .strip_prefix("stackits://")
        .ok_or(LicenseError::Malformed)?;
    let mut parts = rest.split('/');
    // Destructured together with a trailing `None`: that is the length check, so a key with too
    // many segments is malformed rather than silently truncated.
    let (Some(machine_id), Some(issued), Some(expires), Some(signature), None) = (
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
        parts.next(),
    ) else {
        return Err(LicenseError::Malformed);
    };
    if machine_id.is_empty() || !machine_id.bytes().all(|byte| byte.is_ascii_alphanumeric()) {
        return Err(LicenseError::Malformed);
    }
    let issued_on_day = issued.parse::<u32>().map_err(|_| LicenseError::Malformed)?;
    let expires_on_day = if expires == "-" {
        None
    } else {
        Some(
            expires
                .parse::<u32>()
                .map_err(|_| LicenseError::Malformed)?,
        )
    };
    let signature = decode_hex(signature).ok_or(LicenseError::Malformed)?;
    if signature.is_empty() {
        return Err(LicenseError::Malformed);
    }

    Ok(LicensePayload {
        machine_id: machine_id.to_string(),
        issued_on_day,
        expires_on_day,
        signature,
    })
}

/// Development gate: always active, no key required.
///
/// This is the MVP behaviour mandated by architecture rule 7. It is constructed explicitly rather
/// than being the `Default` implementation, so shipping it by accident requires a deliberate call
/// site.
#[derive(Debug, Clone)]
pub struct DevGate {
    machine_id: String,
}

impl DevGate {
    /// Create a development gate bound to a machine identifier.
    #[must_use]
    pub fn new(machine_id: String) -> Self {
        Self { machine_id }
    }
}

impl LicenseGate for DevGate {
    fn evaluate(&self) -> LicenseState {
        LicenseState::Active {
            machine_id: self.machine_id.clone(),
            days_remaining: None,
        }
    }

    fn machine_id(&self) -> String {
        self.machine_id.clone()
    }
}

/// Gate that enforces a parsed payload without a signature check.
///
/// Still not the production gate: the signature slot is parsed and carried so the payload format is
/// already frozen, but `LicenseGate::evaluate` only checks the machine binding and expiry. Swapping
/// in Ed25519 verification changes this type and nothing else.
#[derive(Debug, Clone)]
pub struct PayloadGate {
    payload: LicensePayload,
    machine_id: String,
    today_day: u32,
}

impl PayloadGate {
    /// Build a gate. `today_day` is injected so tests never read the wall clock.
    #[must_use]
    pub fn new(payload: LicensePayload, machine_id: String, today_day: u32) -> Self {
        Self {
            payload,
            machine_id,
            today_day,
        }
    }
}

impl LicenseGate for PayloadGate {
    fn evaluate(&self) -> LicenseState {
        if self.payload.machine_id != self.machine_id {
            return LicenseState::ReadOnly {
                reason: LicenseError::MachineMismatch,
            };
        }
        match self.payload.expires_on_day {
            Some(expires) if expires < self.today_day => LicenseState::ReadOnly {
                reason: LicenseError::Expired,
            },
            Some(expires) => LicenseState::Active {
                machine_id: self.machine_id.clone(),
                days_remaining: Some(expires - self.today_day),
            },
            None => LicenseState::Active {
                machine_id: self.machine_id.clone(),
                days_remaining: None,
            },
        }
    }

    fn machine_id(&self) -> String {
        self.machine_id.clone()
    }
}

fn to_hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(char::from(DIGITS[usize::from(byte >> 4)]));
        out.push(char::from(DIGITS[usize::from(byte & 0x0f)]));
    }
    out
}

fn decode_hex(text: &str) -> Option<Vec<u8>> {
    if !text.len().is_multiple_of(2) {
        return None;
    }
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let high = hex_value(pair[0])?;
        let low = hex_value(pair[1])?;
        out.push((high << 4) | low);
    }
    Some(out)
}

fn hex_value(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

/// SHA-256 (FIPS 180-4). In-tree so the licence crate stays dependency-free.
// `many_single_char_names` is allowed for the whole function: `a`..`h` are the SHA-256 working
// variables exactly as named in FIPS 180-4, and the spec correspondence is what makes this
// reviewable. Literal and range-loop style linting would obscure the round constants.
#[allow(
    clippy::unreadable_literal,
    clippy::needless_range_loop,
    clippy::many_single_char_names
)]
fn sha256(input: &[u8]) -> [u8; 32] {
    const K: [u32; 64] = [
        0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4,
        0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe,
        0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f,
        0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7,
        0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc,
        0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
        0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070, 0x19a4c116,
        0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
        0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7,
        0xc67178f2,
    ];

    let mut state: [u32; 8] = [
        0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab,
        0x5be0cd19,
    ];

    let bit_length = (input.len() as u64).wrapping_mul(8);
    let mut message = input.to_vec();
    message.push(0x80);
    while message.len() % 64 != 56 {
        message.push(0);
    }
    message.extend_from_slice(&bit_length.to_be_bytes());

    for chunk in message.chunks_exact(64) {
        let mut schedule = [0u32; 64];
        for i in 0..16 {
            schedule[i] = u32::from_be_bytes([
                chunk[i * 4],
                chunk[i * 4 + 1],
                chunk[i * 4 + 2],
                chunk[i * 4 + 3],
            ]);
        }
        for i in 16..64 {
            let s0 = schedule[i - 15].rotate_right(7)
                ^ schedule[i - 15].rotate_right(18)
                ^ (schedule[i - 15] >> 3);
            let s1 = schedule[i - 2].rotate_right(17)
                ^ schedule[i - 2].rotate_right(19)
                ^ (schedule[i - 2] >> 10);
            schedule[i] = schedule[i - 16]
                .wrapping_add(s0)
                .wrapping_add(schedule[i - 7])
                .wrapping_add(s1);
        }

        // SHA-256 round state, named per FIPS 180-4.
        let mut a = state[0];
        let mut b = state[1];
        let mut c = state[2];
        let mut d = state[3];
        let mut e = state[4];
        let mut f = state[5];
        let mut g = state[6];
        let mut h = state[7];

        for i in 0..64 {
            let s1 = e.rotate_right(6) ^ e.rotate_right(11) ^ e.rotate_right(25);
            let ch = (e & f) ^ (!e & g);
            let temp1 = h
                .wrapping_add(s1)
                .wrapping_add(ch)
                .wrapping_add(K[i])
                .wrapping_add(schedule[i]);
            let s0 = a.rotate_right(2) ^ a.rotate_right(13) ^ a.rotate_right(22);
            let maj = (a & b) ^ (a & c) ^ (b & c);
            let temp2 = s0.wrapping_add(maj);

            h = g;
            g = f;
            f = e;
            e = d.wrapping_add(temp1);
            d = c;
            c = b;
            b = a;
            a = temp1.wrapping_add(temp2);
        }

        state[0] = state[0].wrapping_add(a);
        state[1] = state[1].wrapping_add(b);
        state[2] = state[2].wrapping_add(c);
        state[3] = state[3].wrapping_add(d);
        state[4] = state[4].wrapping_add(e);
        state[5] = state[5].wrapping_add(f);
        state[6] = state[6].wrapping_add(g);
        state[7] = state[7].wrapping_add(h);
    }

    let mut out = [0u8; 32];
    for (index, word) in state.iter().enumerate() {
        out[index * 4..index * 4 + 4].copy_from_slice(&word.to_be_bytes());
    }
    out
}

#[cfg(test)]
mod tests {
    // Tests unwrap freely: a panic here is the failure report, and threading `Result` through
    // every assertion would hide which invariant actually broke.
    #![allow(clippy::expect_used, clippy::unwrap_used)]

    use super::*;

    #[test]
    fn sha256_matches_known_vectors() {
        assert_eq!(
            to_hex(&sha256(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            to_hex(&sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn machine_id_is_stable_and_order_sensitive() {
        let a = machine_id_from(&["cpu-1", "disk-2"]);
        let b = machine_id_from(&["cpu-1", "disk-2"]);
        let c = machine_id_from(&["disk-2", "cpu-1"]);
        assert_eq!(a, b);
        assert_ne!(a, c);
        assert_eq!(a.len(), 32);
        assert!(a.bytes().all(|byte| byte.is_ascii_hexdigit()));
    }

    #[test]
    fn machine_id_hides_its_inputs() {
        let machine = machine_id_from(&["SERIAL-ABC-123"]);
        assert!(!machine.contains("SERIAL"));
    }

    #[test]
    fn dev_gate_is_always_active() {
        let gate = DevGate::new("abc123".to_string());
        let state = gate.evaluate();
        assert!(state.can_edit());
        assert_eq!(gate.machine_id(), "abc123");
    }

    #[test]
    fn parse_accepts_perpetual_and_dated_licenses() {
        let perpetual = parse_license("stackits://abc123/100/-/deadbeef").expect("valid");
        assert_eq!(perpetual.machine_id, "abc123");
        assert_eq!(perpetual.issued_on_day, 100);
        assert_eq!(perpetual.expires_on_day, None);

        let dated = parse_license("stackits://abc123/100/730/cafe").expect("valid");
        assert_eq!(dated.expires_on_day, Some(730));
        assert_eq!(dated.signature, vec![0xca, 0xfe]);
    }

    #[test]
    fn parse_rejects_malformed_keys() {
        for bad in [
            "",
            "abc123/1/2/deadbeef",
            "stackits://abc123/1/deadbeef",
            "stackits://abc-123/1/-/deadbeef",
            "stackits://abc123/x/-/deadbeef",
            "stackits://abc123/1/-/nothex",
            "stackits://abc123/1/-/",
        ] {
            assert_eq!(parse_license(bad), Err(LicenseError::Malformed), "{bad}");
        }
    }

    #[test]
    fn payload_gate_binds_to_machine() {
        let payload = parse_license("stackits://abc123/100/-/deadbeef").expect("valid");
        let gate = PayloadGate::new(payload, "other-machine".to_string(), 200);
        assert_eq!(
            gate.evaluate(),
            LicenseState::ReadOnly {
                reason: LicenseError::MachineMismatch
            }
        );
    }

    #[test]
    fn payload_gate_counts_down_and_expires() {
        let payload = parse_license("stackits://abc123/100/730/deadbeef").expect("valid");
        let gate = PayloadGate::new(payload, "abc123".to_string(), 700);
        assert_eq!(
            gate.evaluate(),
            LicenseState::Active {
                machine_id: "abc123".to_string(),
                days_remaining: Some(30)
            }
        );

        let expired = parse_license("stackits://abc123/100/730/deadbeef").expect("valid");
        let gate = PayloadGate::new(expired, "abc123".to_string(), 731);
        assert_eq!(
            gate.evaluate(),
            LicenseState::ReadOnly {
                reason: LicenseError::Expired
            }
        );
    }

    #[test]
    fn errors_have_user_facing_messages() {
        for error in [
            LicenseError::Missing,
            LicenseError::Malformed,
            LicenseError::BadSignature,
            LicenseError::MachineMismatch,
            LicenseError::Expired,
        ] {
            assert_ne!(error.message(), "");
        }
    }
}
