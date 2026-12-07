//! Signature checking and the record id of any bytes (FORMAT.md sections 1 and 5), against
//! published vectors kept in vectors/published/ (its README says where each came from).
//!
//! Every expected answer comes from those files, or from a stated change to one of their cases
//! whose answer does not depend on the code: a signature with s replaced by n - s, a body or
//! signature with one bit flipped, another key or another first byte for the key. Two generated
//! sets are the exceptions, each labelled where it is used: vectors/off-curve-keys.json and
//! vectors/boundary-signatures.json, whose answers come from their own scripts' checks, made
//! independently of the core and checked against the published vectors first.
//!
//! Each test checks a whole set and fails listing every case that differs, one `differs:` line
//! each, so that `./bin/mise run core:signature-mutants` can count how many distinct cases catch
//! each wrong version of the code (mutants/signature/, mutants/record-id/).

use std::fs;

use fortymm_core::{record, signature};
use serde_json::Value as Json;

const WYCHEPROOF: &str = "vectors/published/wycheproof";
const NIST: &str = "vectors/published/nist";

/// The order of the P-256 group (SEC 2 version 2, section 2.4.2; FIPS 186-5).
const N: [u8; 32] = bytes32("ffffffff00000000ffffffffffffffffbce6faada7179e84f3b9cac2fc632551");
/// (n - 1) / 2, the largest low s.
const HALF_N: [u8; 32] =
    bytes32("7fffffff800000007fffffffffffffffde737d56d38bcf4279dce5617e3192a8");

const fn bytes32(text: &str) -> [u8; 32] {
    let text = text.as_bytes();
    let mut out = [0; 32];
    let mut i = 0;
    while i < 32 {
        out[i] = nibble(text[2 * i]) << 4 | nibble(text[2 * i + 1]);
        i += 1;
    }
    out
}

const fn nibble(c: u8) -> u8 {
    match c {
        b'0'..=b'9' => c - b'0',
        b'a'..=b'f' => c - b'a' + 10,
        _ => panic!("not lower-case hex"),
    }
}

fn unhex(text: &str) -> Vec<u8> {
    assert!(text.len().is_multiple_of(2), "odd hex length");
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex"))
        .collect()
}

fn read_json(path: &str) -> Json {
    serde_json::from_str(&fs::read_to_string(path).expect(path)).expect(path)
}

/// One check: the key, body and signature, and a name to report it by.
#[derive(Clone)]
struct Case {
    name: String,
    key: [u8; 33],
    body: Vec<u8>,
    signature: [u8; 64],
}

impl Case {
    fn r(&self) -> [u8; 32] {
        self.signature[..32].try_into().unwrap()
    }

    fn s(&self) -> [u8; 32] {
        self.signature[32..].try_into().unwrap()
    }

    /// Whether s is above (n - 1) / 2. Arrays of equal length compare as big-endian numbers.
    fn high_s(&self) -> bool {
        self.s() > HALF_N
    }

    /// The same case with s replaced by n - s: the other valid form of the same signature.
    fn other_s(&self, why: &str) -> Case {
        let s = self.s();
        let mut out = [0u8; 32];
        let mut borrow = 0i16;
        for i in (0..32).rev() {
            let mut d = N[i] as i16 - s[i] as i16 - borrow;
            borrow = (d < 0) as i16;
            if d < 0 {
                d += 256;
            }
            out[i] = d as u8;
        }
        assert_eq!(borrow, 0, "s is above n");
        let mut case = self.clone();
        case.signature[32..].copy_from_slice(&out);
        case.name = format!("{} ({why})", self.name);
        case
    }
}

/// The P-256 key of a Wycheproof group in its 33-byte compressed form: 0x02 for an even Y, 0x03
/// for an odd one, then X (SEC 1 version 2, section 2.3.3).
fn compressed(uncompressed: &str) -> [u8; 33] {
    let point = unhex(uncompressed);
    assert_eq!(
        (point.len(), point[0]),
        (65, 4),
        "not an uncompressed point"
    );
    let mut key = [0u8; 33];
    key[0] = 2 + (point[64] & 1);
    key[1..].copy_from_slice(&point[1..33]);
    key
}

/// The Wycheproof signature cases with 64-byte signatures, each with its result ("valid" or
/// "invalid") and the index of its key group.
fn published() -> Vec<(Case, String, usize)> {
    let file = read_json(&format!(
        "{WYCHEPROOF}/ecdsa_secp256r1_sha256_p1363_test.json"
    ));
    let mut out = Vec::new();
    for (index, group) in file["testGroups"].as_array().unwrap().iter().enumerate() {
        assert_eq!(group["sha"], "SHA-256");
        let key = compressed(group["publicKey"]["uncompressed"].as_str().unwrap());
        for test in group["tests"].as_array().unwrap() {
            let signature = unhex(test["sig"].as_str().unwrap());
            let Ok(signature) = <[u8; 64]>::try_from(signature) else {
                continue;
            };
            let case = Case {
                name: format!("wycheproof {}", test["tcId"]),
                key,
                body: unhex(test["msg"].as_str().unwrap()),
                signature,
            };
            out.push((case, test["result"].as_str().unwrap().to_owned(), index));
        }
    }
    out
}

/// Published valid signatures with a low s, with their group index.
fn good_with_group() -> Vec<(Case, usize)> {
    published()
        .into_iter()
        .filter(|(case, result, _)| result == "valid" && !case.high_s())
        .map(|(case, _, group)| (case, group))
        .collect()
}

fn good() -> Vec<Case> {
    good_with_group()
        .into_iter()
        .map(|(case, _)| case)
        .collect()
}

/// Published valid signatures with a high s: ECDSA accepts them, the core refuses them.
fn published_high_s() -> Vec<Case> {
    published()
        .into_iter()
        .filter(|(case, result, _)| result == "valid" && case.high_s())
        .map(|(case, _, _)| case)
        .collect()
}

fn published_invalid() -> Vec<Case> {
    published()
        .into_iter()
        .filter(|(_, result, _)| result == "invalid")
        .map(|(case, _, _)| case)
        .collect()
}

fn r_or_s_zero_or_too_large() -> Vec<Case> {
    let zero = [0u8; 32];
    published_invalid()
        .into_iter()
        .filter(|case| [case.r(), case.s()].iter().any(|v| *v == zero || *v >= N))
        .collect()
}

fn changed_body() -> Vec<Case> {
    good()
        .into_iter()
        .enumerate()
        .map(|(i, mut case)| {
            if case.body.is_empty() {
                case.body.push(0);
                case.name += " (a byte added to its empty body)";
            } else {
                let bit = i * 13 % (case.body.len() * 8);
                case.body[bit / 8] ^= 1 << (bit % 8);
                case.name += &format!(" (body bit {bit} flipped)");
            }
            case
        })
        .collect()
}

fn changed_signature() -> Vec<Case> {
    good()
        .into_iter()
        .enumerate()
        .map(|(i, mut case)| {
            let bit = i * 37 % 512;
            case.signature[bit / 8] ^= 1 << (bit % 8);
            case.name += &format!(" (signature bit {bit} flipped)");
            case
        })
        .collect()
}

/// Each good signature against the key of the next group whose key differs.
fn wrong_key() -> Vec<Case> {
    let good = good_with_group();
    let mut keys: Vec<(usize, [u8; 33])> = good.iter().map(|(c, g)| (*g, c.key)).collect();
    keys.dedup();
    good.into_iter()
        .map(|(mut case, group)| {
            let (_, other) = keys
                .iter()
                .cycle()
                .skip_while(|(g, _)| *g != group)
                .find(|(_, key)| *key != case.key)
                .copied()
                .unwrap();
            case.key = other;
            case.name += " (another group's key)";
            case
        })
        .collect()
}

/// A good case's body and signature with each of `keys` in place of its key.
fn with_keys(keys: Vec<(String, [u8; 33])>) -> Vec<Case> {
    let good = good();
    keys.into_iter()
        .enumerate()
        .map(|(i, (name, key))| {
            let mut case = good[i % good.len()].clone();
            case.name = format!("{name} with {}", case.name);
            case.key = key;
            case
        })
        .collect()
}

/// The seven compressed points Wycheproof publishes as invalid: no point on the curve.
fn published_off_curve() -> Vec<Case> {
    let file = read_json(&format!("{WYCHEPROOF}/ecdh_secp256r1_ecpoint_test.json"));
    let mut keys = Vec::new();
    for group in file["testGroups"].as_array().unwrap() {
        for test in group["tests"].as_array().unwrap() {
            let public = unhex(test["public"].as_str().unwrap());
            if let (Ok(key), "invalid") = (
                <[u8; 33]>::try_from(public),
                test["result"].as_str().unwrap(),
            ) {
                keys.push((format!("wycheproof point {}", test["tcId"]), key));
            }
        }
    }
    with_keys(keys)
}

/// The generated keys with no point (vectors/off-curve-keys.json).
fn generated_off_curve() -> Vec<Case> {
    let file = read_json("vectors/off-curve-keys.json");
    let keys = file["keys"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            assert_eq!(entry["on_curve"], false);
            let key = unhex(entry["public_key"].as_str().unwrap())
                .try_into()
                .unwrap();
            (entry["name"].as_str().unwrap().to_owned(), key)
        })
        .collect();
    with_keys(keys)
}

/// The names of the cases where `verify` does not give `expected`.
fn differing(cases: &[Case], expected: bool) -> Vec<String> {
    cases
        .iter()
        .filter(|c| signature::verify(&c.key, &c.body, &c.signature) != expected)
        .map(|c| c.name.clone())
        .collect()
}

fn report(differ: &[String]) -> String {
    let lines: Vec<String> = differ
        .iter()
        .map(|name| format!("differs: {name}"))
        .collect();
    format!("{} cases differ:\n{}", differ.len(), lines.join("\n"))
}

fn key_parity_flipped() -> Vec<Case> {
    with_first_byte_of(|case, _| case.key[0] ^ 1)
}

/// First bytes that are not a compressed key's, in turn: no point, two others, uncompressed, and
/// the hybrid forms.
fn other_first_bytes() -> Vec<Case> {
    with_first_byte(|i| [0x00, 0x01, 0x04, 0x06, 0x07, 0xff][i % 6])
}

/// Each good signature with its key's first byte replaced by `first(index)`.
fn with_first_byte(first: impl Fn(usize) -> u8) -> Vec<Case> {
    with_first_byte_of(|_, i| first(i))
}

/// Each good signature with its key's first byte replaced by `first(case, index)`.
fn with_first_byte_of(first: impl Fn(&Case, usize) -> u8) -> Vec<Case> {
    good()
        .into_iter()
        .enumerate()
        .map(|(i, mut case)| {
            case.key[0] = first(&case, i);
            case.name += &format!(" (key's first byte {:#04x})", case.key[0]);
            case
        })
        .collect()
}

/// The generated signatures at the edges of the low-s rule (vectors/boundary-signatures.json):
/// each entry's high form, and its low form.
fn boundary() -> Vec<(Case, Case)> {
    let file = read_json("vectors/boundary-signatures.json");
    file["signatures"]
        .as_array()
        .unwrap()
        .iter()
        .map(|entry| {
            let field = |name: &str| unhex(entry[name].as_str().unwrap());
            let case = |form: &str| Case {
                name: format!("{} ({form})", entry["name"].as_str().unwrap()),
                key: field("public_key").try_into().unwrap(),
                body: field("body"),
                signature: field(&format!("{form}_signature")).try_into().unwrap(),
            };
            (case("high_s"), case("low_s"))
        })
        .collect()
}

/// Each generated low-s signature over its long body with one bit changed after the first 64
/// bytes.
fn changed_late_in_a_long_body() -> Vec<Case> {
    boundary()
        .into_iter()
        .enumerate()
        .map(|(i, (_, mut case))| {
            let bit = 64 * 8 + i * 29 % ((case.body.len() - 64) * 8);
            case.body[bit / 8] ^= 1 << (bit % 8);
            case.name += &format!(" (body bit {bit} flipped)");
            case
        })
        .collect()
}

// --- Signatures ----------------------------------------------------------------------------------

#[test]
fn published_good_signatures_verify() {
    let differ = differing(&good(), true);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn published_signatures_with_a_high_s_are_refused() {
    let differ = differing(&published_high_s(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn the_low_s_form_of_each_published_high_s_signature_verifies() {
    let cases: Vec<Case> = published_high_s()
        .iter()
        .map(|c| c.other_s("s made low"))
        .collect();
    let differ = differing(&cases, true);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn the_high_s_form_of_each_good_signature_is_refused() {
    let cases: Vec<Case> = good().iter().map(|c| c.other_s("s made high")).collect();
    let differ = differing(&cases, false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn published_invalid_signatures_are_refused() {
    let differ = differing(&published_invalid(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn signatures_with_r_or_s_zero_or_too_large_are_refused() {
    let differ = differing(&r_or_s_zero_or_too_large(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_good_signature_over_a_changed_body_is_refused() {
    let differ = differing(&changed_body(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_changed_signature_is_refused() {
    let differ = differing(&changed_signature(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_good_signature_with_the_wrong_key_is_refused() {
    let differ = differing(&wrong_key(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// The same X with the other first byte is the other point with that X: another key.
#[test]
fn a_good_signature_with_the_key_s_other_parity_is_refused() {
    let differ = differing(&key_parity_flipped(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// 0x05 then X is SEC1's compact form of the same point, which the format does not allow.
#[test]
fn a_good_signature_with_its_key_in_compact_form_is_refused() {
    let differ = differing(&with_first_byte(|_| 0x05), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_good_signature_with_its_key_s_first_byte_not_2_or_3_is_refused() {
    let differ = differing(&other_first_bytes(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// Generated: vectors/boundary-signatures.json.
#[test]
fn generated_signatures_with_the_smallest_or_largest_high_s_are_refused() {
    let cases: Vec<Case> = boundary().into_iter().map(|(high, _)| high).collect();
    let differ = differing(&cases, false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// Generated: vectors/boundary-signatures.json. Their low forms have s = (n - 1) / 2 or 1.
#[test]
fn generated_signatures_with_the_largest_or_smallest_low_s_verify() {
    let cases: Vec<Case> = boundary().into_iter().map(|(_, low)| low).collect();
    let differ = differing(&cases, true);
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// Generated: vectors/boundary-signatures.json, whose bodies are 227 bytes or more.
#[test]
fn a_good_signature_over_a_long_body_changed_after_its_first_64_bytes_is_refused() {
    let differ = differing(&changed_late_in_a_long_body(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// Generated: the separate check in vectors/off-curve-keys.py says each key has no point. This
/// asks `p256` too, so a wrong entry in the file fails here and not only through `verify`.
#[test]
fn generated_keys_with_no_point_have_none_for_p256_either() {
    let points: Vec<String> = generated_off_curve()
        .into_iter()
        .filter(|case| p256::PublicKey::from_sec1_bytes(&case.key).is_ok())
        .map(|case| case.name)
        .collect();
    assert!(points.is_empty(), "{}", report(&points));
}

#[test]
fn published_keys_with_no_point_verify_nothing() {
    let differ = differing(&published_off_curve(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn generated_keys_with_no_point_verify_nothing() {
    let differ = differing(&generated_off_curve(), false);
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// How many cases each set has, so a smaller file or a narrower filter cannot quietly weaken a
/// test. The published keys with no point are all Wycheproof has: seven.
#[test]
fn every_set_has_its_cases() {
    let sizes = [
        ("good", good().len(), 20),
        ("published high s", published_high_s().len(), 20),
        ("published invalid", published_invalid().len(), 20),
        (
            "r or s zero or too large",
            r_or_s_zero_or_too_large().len(),
            20,
        ),
        ("changed body", changed_body().len(), 20),
        ("changed signature", changed_signature().len(), 20),
        ("wrong key", wrong_key().len(), 20),
        ("key parity flipped", key_parity_flipped().len(), 20),
        ("other first bytes", other_first_bytes().len(), 20),
        ("generated boundary signatures", boundary().len(), 20),
        ("signatures of other lengths", other_lengths().len(), 20),
        (
            "changed late in a long body",
            changed_late_in_a_long_body().len(),
            20,
        ),
        (
            "published keys with no point",
            published_off_curve().len(),
            7,
        ),
        (
            "generated keys with no point",
            generated_off_curve().len(),
            20,
        ),
        ("nist", nist().len(), 20),
        ("decoding records", decoding_records().len(), 20),
    ];
    // Shown with `cargo test --test signatures every_set -- --nocapture`.
    for (name, n, _) in sizes {
        println!("{n:5} {name}");
    }
    let short: Vec<_> = sizes.iter().filter(|(_, n, least)| n < least).collect();
    assert!(
        short.is_empty(),
        "sets with too few cases: {short:?} (all: {sizes:?})"
    );
}

// --- Record ids ----------------------------------------------------------------------------------

/// NIST's SHA-256 messages and digests, short and long.
fn nist() -> Vec<(String, Vec<u8>, Vec<u8>)> {
    let mut out = Vec::new();
    for file in ["SHA256ShortMsg.rsp", "SHA256LongMsg.rsp"] {
        let text = fs::read_to_string(format!("{NIST}/{file}")).expect(file);
        let mut length = None;
        let mut message = None;
        for line in text.lines().map(str::trim) {
            if let Some(bits) = line.strip_prefix("Len = ") {
                length = Some(bits.parse::<usize>().unwrap() / 8);
            } else if let Some(hex) = line.strip_prefix("Msg = ") {
                let mut bytes = unhex(hex);
                bytes.truncate(length.unwrap());
                message = Some(bytes);
            } else if let Some(hex) = line.strip_prefix("MD = ") {
                let name = format!("{file} {} bytes", length.unwrap());
                out.push((name, message.take().unwrap(), unhex(hex)));
            }
        }
    }
    out
}

/// The bodies in vectors/records.json that decode, with the id the file states for each.
fn decoding_records() -> Vec<(String, Vec<u8>, Vec<u8>)> {
    let file = read_json("vectors/records.json");
    file["cases"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|case| case.get("reading").is_some())
        .map(|case| {
            (
                case["name"].as_str().unwrap().to_owned(),
                unhex(case["body"].as_str().unwrap()),
                unhex(case["reading"]["id"].as_str().unwrap()),
            )
        })
        .collect()
}

#[test]
fn the_record_id_of_any_bytes_is_their_published_sha_256() {
    let differ: Vec<String> = nist()
        .into_iter()
        .filter(|(_, message, digest)| record::id(message).as_bytes()[..] != digest[..])
        .map(|(name, _, _)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// So the test above checks bytes that do not decode, as intake needs.
#[test]
fn no_published_sha_256_message_decodes_as_a_record() {
    let decoding: Vec<String> = nist()
        .into_iter()
        .filter(|(_, message, _)| record::decode(message).is_ok())
        .map(|(name, _, _)| name)
        .collect();
    assert!(decoding.is_empty(), "{decoding:?}");
}

/// `record::read` takes its id from `record::id`, so comparing the two would prove nothing. The
/// ids in records.json were hashed by its generator (tests/records.rs) with `sha2` directly.
#[test]
fn the_record_id_of_a_body_that_decodes_is_the_one_its_vector_states() {
    let differ: Vec<String> = decoding_records()
        .into_iter()
        .filter(|(_, body, id)| record::id(body).as_bytes()[..] != id[..])
        .map(|(name, _, _)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

// Converting a platform's signature to the stored form (signature::stored). The expected stored
// form of each published signature comes from the file and the n - s arithmetic above, never from
// the code: the same r, and s if it is at most (n - 1) / 2, else n - s.

/// The stored form a signature must convert to, worked out here.
fn expected_stored(case: &Case) -> [u8; 64] {
    if case.high_s() {
        case.other_s("expected").signature
    } else {
        case.signature
    }
}

/// The names of the cases whose conversion is not `expected(case)`.
fn converting_differs(
    cases: &[Case],
    expected: impl Fn(&Case) -> Result<[u8; 64], signature::BadSignature>,
) -> Vec<String> {
    cases
        .iter()
        .filter(|c| signature::stored(&c.signature) != expected(c))
        .map(|c| c.name.clone())
        .collect()
}

#[test]
fn a_published_signature_with_a_low_s_is_stored_unchanged() {
    let differ = converting_differs(&good(), |c| Ok(c.signature));
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_published_signature_with_a_high_s_is_stored_with_n_minus_s() {
    let differ = converting_differs(&published_high_s(), |c| Ok(expected_stored(c)));
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_good_signature_made_high_is_stored_low_again() {
    let cases: Vec<Case> = good().iter().map(|c| c.other_s("s made high")).collect();
    let differ = converting_differs(&cases, |c| Ok(expected_stored(c)));
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_published_valid_signature_verifies_once_stored() {
    let cases: Vec<Case> = published()
        .into_iter()
        .filter(|(_, result, _)| result == "valid")
        .map(|(case, _, _)| case)
        .collect();
    let differ: Vec<String> = cases
        .iter()
        .filter(|c| match signature::stored(&c.signature) {
            Ok(stored) => !signature::verify(&c.key, &c.body, &stored),
            Err(_) => true,
        })
        .map(|c| c.name.clone())
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_signature_with_r_or_s_zero_or_too_large_is_not_stored() {
    let differ = converting_differs(&r_or_s_zero_or_too_large(), |_| {
        Err(signature::BadSignature)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_published_invalid_signature_never_verifies_once_stored() {
    let differ: Vec<String> = published_invalid()
        .iter()
        .filter(|c| {
            signature::stored(&c.signature)
                .is_ok_and(|stored| signature::verify(&c.key, &c.body, &stored))
        })
        .map(|c| c.name.clone())
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// Published signatures cut short or made longer: every length but 64.
fn other_lengths() -> Vec<(String, Vec<u8>)> {
    let file = read_json(&format!(
        "{WYCHEPROOF}/ecdsa_secp256r1_sha256_p1363_test.json"
    ));
    let mut out = Vec::new();
    for group in file["testGroups"].as_array().unwrap() {
        for test in group["tests"].as_array().unwrap() {
            let signature = unhex(test["sig"].as_str().unwrap());
            if signature.len() != 64 {
                out.push((
                    format!("wycheproof {} ({} bytes)", test["tcId"], signature.len()),
                    signature,
                ));
            }
        }
    }
    for (i, case) in good().iter().enumerate().take(20) {
        let cut = i % 64;
        out.push((
            format!("{} (cut to {cut} bytes)", case.name),
            case.signature[..cut].to_vec(),
        ));
        let mut longer = case.signature.to_vec();
        longer.push(i as u8);
        out.push((format!("{} (a byte added)", case.name), longer));
    }
    out
}

#[test]
fn a_signature_of_any_length_but_64_is_not_stored() {
    let differ: Vec<String> = other_lengths()
        .into_iter()
        .filter(|(_, bytes)| signature::stored(bytes) != Err(signature::BadSignature))
        .map(|(name, _)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}
