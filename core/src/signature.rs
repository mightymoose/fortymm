//! Checking a record's signature (design section 4, "Algorithms"; FORMAT.md section 5): ECDSA over
//! P-256 with SHA-256, over the body bytes exactly, stored as 64 bytes, r then s.
//!
//! The arithmetic is RustCrypto's `p256`. It accepts both forms of s, so the low-s rule is checked
//! here. So is the key's first byte: `p256` also reads 0x05 followed by X (SEC1's "compact" form)
//! as a key, which would give one key a second encoding. The core never signs: no function here,
//! or anywhere in it, holds a private key or makes a signature. [`stored`] only rewrites a signature
//! a platform made into the form records store.

use p256::ecdsa::signature::Verifier;
use p256::ecdsa::{Signature, VerifyingKey};
use p256::elliptic_curve::scalar::IsHigh;

use crate::ids::PublicKey;

/// The size of a stored signature in bytes: r then s, each 32 bytes big-endian.
pub const LENGTH: usize = 64;

/// Whether `signature` is a good signature of `body` by `public_key`, a 33-byte compressed key.
///
/// No for a key whose first byte is not 0x02 or 0x03 or whose X has no point on the curve, for r
/// or s outside 1 to n - 1, and for s above (n - 1) / 2: a high s is refused, never changed, so
/// that a body has one valid stored signature per signing (FORMAT.md section 5, "Low S"). The
/// cheap checks come first, so malformed input costs no curve arithmetic.
pub fn verify(public_key: &[u8; PublicKey::LENGTH], body: &[u8], signature: &[u8; LENGTH]) -> bool {
    if !matches!(public_key[0], 0x02 | 0x03) {
        return false;
    }
    // Refuses r or s of zero, or of n or more.
    let Ok(signature) = Signature::from_slice(signature) else {
        return false;
    };
    if bool::from(signature.s().is_high()) {
        return false;
    }
    let Ok(key) = VerifyingKey::from_sec1_bytes(public_key) else {
        return false;
    };
    key.verify(body, &signature).is_ok()
}

/// Why bytes are not a signature [`stored`] can convert.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BadSignature;

impl core::fmt::Display for BadSignature {
    fn fmt(&self, f: &mut core::fmt::Formatter<'_>) -> core::fmt::Result {
        f.write_str("a signature is 64 bytes, r then s, each from 1 to n - 1")
    }
}

impl std::error::Error for BadSignature {}

/// The form a record stores of a signature a platform made (design section 4.4: each platform
/// returns signatures in its own format, and the core converts them before a record is assembled).
///
/// Takes the 64-byte r‖s form WebCrypto gives (IEEE P1363), the only one so far; other platforms'
/// forms come with those platforms. Refuses any other length, and an r or s of 0 or of n or more.
/// A high s is turned into n - s, the other valid form of the same signature, so the result is the
/// one form [`verify`] accepts (FORMAT.md section 5, "Low S"). Checks nothing about any key or
/// body: the caller verifies the record afterwards.
pub fn stored(signature: &[u8]) -> Result<[u8; LENGTH], BadSignature> {
    // Refuses a length other than 64, and r or s of zero, or of n or more.
    let signature = Signature::from_slice(signature).map_err(|_| BadSignature)?;
    let signature = signature.normalize_s().unwrap_or(signature);
    Ok(signature.to_bytes().into())
}
