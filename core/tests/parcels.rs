//! The parcel's byte form (FORMAT.md section 6) against answers that do not come from the core:
//! the earlier core's parcels and checksums (`vectors/earlier-core.json`), and the cases
//! `vectors/parcels.py` writes to `vectors/parcels.json` with a plain implementation of its own.
//!
//! Each test checks a whole set and fails listing every case that differs, one `differs:` line
//! each, so that `./bin/mise run core:parcel-mutants` can count how many distinct cases catch each
//! wrong version of the code (mutants/parcel/).

use std::fs;
use std::sync::OnceLock;
use std::thread;

use fortymm_core::parcel::{self, Damaged, PackError, Parcel, Record};
use serde_json::Value as Json;

/// FORMAT.md's limits, written out so that changing the core's fails these tests.
const MAX_PARCEL_LENGTH: usize = 1_048_576;
const MAX_BODY_LENGTH: usize = 4096;
const MIN_CASES: usize = 20;

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).expect("hex"))
        .collect()
}

fn json(path: &str) -> Json {
    serde_json::from_str(&fs::read_to_string(path).expect(path)).expect(path)
}

fn generated() -> &'static Json {
    static CASES: OnceLock<Json> = OnceLock::new();
    CASES.get_or_init(|| json("vectors/parcels.json"))
}

fn earlier() -> &'static Json {
    static CASES: OnceLock<Json> = OnceLock::new();
    CASES.get_or_init(|| json("vectors/earlier-core.json"))
}

/// A case from parcels.json: the parcel, and its bytes unless pack must refuse it.
struct Case {
    name: String,
    group: String,
    parcel: Parcel,
    bytes: Option<Vec<u8>>,
}

fn record(body: Vec<u8>, signature: Vec<u8>) -> Record {
    Record {
        body,
        signature: signature.try_into().expect("64 bytes"),
    }
}

fn cases() -> Vec<Case> {
    generated()["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .map(|case| Case {
            name: case["name"].as_str().expect("name").to_owned(),
            group: case["group"].as_str().expect("group").to_owned(),
            parcel: Parcel {
                environment: case["environment"].as_u64().expect("environment"),
                records: case["records"]
                    .as_array()
                    .expect("records")
                    .iter()
                    .map(|r| {
                        record(
                            unhex(r["body"].as_str().expect("body")),
                            unhex(r["signature"].as_str().expect("signature")),
                        )
                    })
                    .collect(),
            },
            bytes: case["parcel"].as_str().map(unhex),
        })
        .collect()
}

fn good() -> Vec<Case> {
    cases().into_iter().filter(|c| c.bytes.is_some()).collect()
}

fn in_group(prefix: &str) -> Vec<Case> {
    cases()
        .into_iter()
        .filter(|c| c.group.starts_with(prefix))
        .collect()
}

/// A CBOR head read by hand, for the earlier core's standalone records: (major, argument, length).
fn head(bytes: &[u8]) -> (u8, usize, usize) {
    let (major, info) = (bytes[0] >> 5, usize::from(bytes[0] & 31));
    match info {
        0..=23 => (major, info, 1),
        24 => (major, usize::from(bytes[1]), 2),
        25 => (major, usize::from(bytes[1]) << 8 | usize::from(bytes[2]), 3),
        _ => panic!("a standalone record this test does not read"),
    }
}

/// The earlier core's standalone record, the CBOR array [body, signature].
fn standalone(bytes: &[u8]) -> Record {
    if head(bytes) != (4, 2, 1) {
        panic!("not a standalone record");
    }
    let mut at = 1;
    let mut next = || {
        let (major, length, size) = head(&bytes[at..]);
        if major != 2 {
            panic!("not a byte string");
        }
        at += size + length;
        bytes[at - length..at].to_vec()
    };
    let (body, signature) = (next(), next());
    record(body, signature)
}

/// The earlier core's parcels: name, parcel, bytes.
fn earlier_parcels() -> Vec<(String, Parcel, Vec<u8>)> {
    earlier()["parcels"]
        .as_array()
        .expect("parcels")
        .iter()
        .map(|p| {
            (
                p["name"].as_str().expect("name").to_owned(),
                Parcel {
                    environment: p["environment"].as_u64().expect("environment"),
                    records: p["records"]
                        .as_array()
                        .expect("records")
                        .iter()
                        .map(|r| standalone(&unhex(r.as_str().expect("record"))))
                        .collect(),
                },
                unhex(p["binary"].as_str().expect("binary")),
            )
        })
        .collect()
}

/// Fails, as one case named `name` that differs, unless `ok`.
fn holds(name: &str, ok: bool) {
    assert!(ok, "{}", report(&[name.to_owned()]));
}

fn report(differ: &[String]) -> String {
    let lines: Vec<String> = differ
        .iter()
        .map(|name| format!("differs: {name}"))
        .collect();
    format!("{} cases differ:\n{}", differ.len(), lines.join("\n"))
}

/// The names of the cases that pack to other bytes than the plain implementation's.
fn packing_differently(cases: &[Case]) -> Vec<String> {
    cases
        .iter()
        .filter(|c| parcel::pack(&c.parcel).ok() != c.bytes)
        .map(|c| c.name.clone())
        .collect()
}

/// The names of the cases whose parcel does not come back whole and in order from pack then
/// unpack.
fn not_round_tripping(cases: &[Case]) -> Vec<String> {
    cases
        .iter()
        .filter(|c| {
            parcel::pack(&c.parcel).map(|bytes| parcel::unpack(&bytes)) != Ok(Ok(c.parcel.clone()))
        })
        .map(|c| c.name.clone())
        .collect()
}

// The earlier core ---------------------------------------------------------------------------

#[test]
fn the_earlier_core_s_parcels_unpack_to_its_records() {
    let differ: Vec<String> = earlier_parcels()
        .into_iter()
        .filter(|(_, parcel, bytes)| parcel::unpack(bytes) != Ok(parcel.clone()))
        .map(|(name, ..)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn the_earlier_core_s_records_pack_to_its_bytes() {
    let differ: Vec<String> = earlier_parcels()
        .into_iter()
        .filter(|(_, parcel, bytes)| parcel::pack(parcel).as_ref() != Ok(bytes))
        .map(|(name, ..)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn the_checksum_gives_the_earlier_core_s_values() {
    let differ: Vec<String> = earlier()["checksums"]
        .as_array()
        .expect("checksums")
        .iter()
        .filter(|c| {
            format!(
                "{:08x}",
                parcel::checksum(&unhex(c["input"].as_str().expect("input")))
            ) != c["checksum"].as_str().expect("checksum")
        })
        .map(|c| format!("checksum of {}", c["input"]))
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

// Packing and unpacking the generated cases ---------------------------------------------------

#[test]
fn every_parcel_packs_to_the_plain_implementation_s_bytes() {
    let differ = packing_differently(&good());
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_parcel_s_bytes_unpack_to_its_environment_and_records_in_order() {
    let differ: Vec<String> = good()
        .into_iter()
        .filter(|c| parcel::unpack(c.bytes.as_ref().expect("bytes")) != Ok(c.parcel.clone()))
        .map(|c| c.name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_parcel_round_trips_through_pack_and_unpack() {
    let differ = not_round_tripping(&good());
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// Every group of good cases that the task asks for, each with at least MIN_CASES cases.
const GROUPS: [&str; 9] = [
    "empty",
    "one-record",
    "many-records",
    "largest-body",
    "not-understood",
    "environment-1",
    "environment-2",
    "environment-3",
    "environment-unknown",
];

#[test]
fn every_group_has_enough_cases() {
    let cases = cases();
    let short: Vec<String> = GROUPS
        .iter()
        .chain(&REFUSED_GROUPS)
        .filter(|group| cases.iter().filter(|c| c.group == **group).count() < MIN_CASES)
        .map(|group| group.to_string())
        .collect();
    assert!(short.is_empty(), "{}", report(&short));
}

#[test]
fn every_body_in_the_largest_body_group_is_the_largest_body() {
    let differ: Vec<String> = in_group("largest-body")
        .into_iter()
        .filter(|c| c.parcel.records[0].body.len() != MAX_BODY_LENGTH)
        .map(|c| c.name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// Groups of parcels pack must refuse, each holding one body that is not a map of the profile
/// or is too long.
const REFUSED_GROUPS: [&str; 8] = [
    "refused-not-cbor",
    "refused-not-a-map",
    "refused-not-shortest",
    "refused-unsorted-keys",
    "refused-indefinite-length",
    "refused-other-types",
    "refused-negative-integer",
    "refused-body-too-long",
];

fn packing(group: &str) -> Vec<String> {
    in_group(group)
        .into_iter()
        .filter(|c| parcel::pack(&c.parcel).is_ok())
        .map(|c| c.name)
        .collect()
}

#[test]
fn pack_refuses_every_body_with_a_negative_integer_at_any_depth() {
    let differ = packing("refused-negative-integer");
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn pack_refuses_every_body_that_is_not_cbor() {
    let differ = packing("refused-not-cbor");
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn pack_refuses_every_body_that_is_not_a_map() {
    let differ = packing("refused-not-a-map");
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn pack_refuses_every_body_outside_the_profile() {
    let differ: Vec<String> = [
        "refused-not-shortest",
        "refused-unsorted-keys",
        "refused-indefinite-length",
        "refused-other-types",
    ]
    .into_iter()
    .flat_map(packing)
    .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn pack_refuses_every_body_longer_than_the_largest_body() {
    let differ = packing("refused-body-too-long");
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn bytes_with_a_good_checksum_that_are_not_a_parcel_are_damaged() {
    let damaged = generated()["damaged"].as_array().expect("damaged");
    let differ: Vec<String> = damaged
        .iter()
        .filter(|d| parcel::unpack(&unhex(d["bytes"].as_str().expect("bytes"))) != Err(Damaged))
        .map(|d| d["name"].as_str().expect("name").to_owned())
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn there_are_enough_damaged_byte_strings() {
    let enough = generated()["damaged"].as_array().expect("damaged").len() >= MIN_CASES;
    holds("enough damaged byte strings", enough);
}

// The longest parcel --------------------------------------------------------------------------

/// Records whose parcel is `length` bytes long, worked out by hand: no table (each body's one
/// byte string differs), environment 2, bodies `{0: 1, 8: <n bytes>}`.
fn records_for(length: usize) -> Vec<Record> {
    // A body {0: 1, 8: n bytes} with a two-byte length (n of 256 or more) is n + 7 bytes, and its
    // record takes 1 (array head) + body + 2 + 64 (signature). The parcel adds 1 (version) + 1
    // (array) + 1 (environment 2) + 1 (empty table) + 2 (a count of 24 to 255) + 4 (checksum).
    let per = |body: usize| 1 + body + 2 + 64;
    let mut left = length - 10;
    let mut bodies = Vec::new();
    while left > 0 {
        let body = if left >= per(MAX_BODY_LENGTH) + per(263) {
            MAX_BODY_LENGTH
        } else {
            left - per(0)
        };
        if !(263..=MAX_BODY_LENGTH).contains(&body) {
            panic!("records_for cannot reach {length} bytes with bodies of 263 to 4,096 bytes");
        }
        bodies.push(body);
        left -= per(body);
    }
    if !(24..=255).contains(&bodies.len()) {
        panic!("records_for assumes a count of 24 to 255 records");
    }
    bodies
        .into_iter()
        .enumerate()
        .map(|(i, length)| {
            let n = length - 7;
            let mut body = vec![0xa2, 0x00, 0x01, 0x08, 0x59, (n >> 8) as u8, n as u8];
            body.extend((0..n).map(|j| (j * 13 + (j >> 8)) as u8));
            body[7..11].copy_from_slice(&(i as u32).to_be_bytes());
            record(body, vec![i as u8; 64])
        })
        .collect()
}

fn longest_parcel(length: usize) -> Parcel {
    Parcel {
        environment: 2,
        records: records_for(length),
    }
}

#[test]
fn a_parcel_of_the_longest_length_packs() {
    let length = parcel::pack(&longest_parcel(MAX_PARCEL_LENGTH)).map(|bytes| bytes.len());
    holds("the longest parcel packs", length == Ok(MAX_PARCEL_LENGTH));
}

#[test]
fn a_parcel_one_byte_longer_is_refused() {
    let packed = parcel::pack(&longest_parcel(MAX_PARCEL_LENGTH + 1));
    holds(
        "one byte past the longest parcel",
        packed == Err(PackError::TooLong),
    );
}

#[test]
fn a_parcel_of_the_longest_length_round_trips() {
    let parcel = longest_parcel(MAX_PARCEL_LENGTH);
    let again = parcel::pack(&parcel).map(|bytes| parcel::unpack(&bytes));
    holds("the longest parcel round trip", again == Ok(Ok(parcel)));
}

#[test]
fn bytes_longer_than_the_longest_parcel_are_damaged() {
    // A byte added inside the longest parcel; if it does not pack, there is nothing to lengthen and
    // the case fails.
    let longer = parcel::pack(&longest_parcel(MAX_PARCEL_LENGTH)).map(|mut bytes| {
        bytes.insert(20, 0);
        bytes
    });
    holds(
        "bytes past the longest parcel",
        longer.is_ok_and(|bytes| parcel::unpack(&bytes) == Err(Damaged)),
    );
}

// The bodies' total ------------------------------------------------------------------------

/// A head in its shortest form, written by hand.
fn hand_head(major: u8, argument: usize) -> Vec<u8> {
    let top = major << 5;
    match argument {
        0..=23 => vec![top | argument as u8],
        24..=0xff => vec![top | 24, argument as u8],
        0x100..=0xffff => vec![top | 25, (argument >> 8) as u8, argument as u8],
        _ => {
            let mut head = vec![top | 26];
            head.extend((argument as u32).to_be_bytes());
            head
        }
    }
}

/// Records whose bodies come to `total` bytes, as a parcel's bodies would after unpacking, and
/// the parcel's bytes written by hand. Most bodies are `{8: S}`, `body` bytes long, with the one
/// string S shared, so it is stored once and each is written as `{8: reference 0}`. The rest is
/// one body `{9: T}`, T written out, and empty maps, to make up the total exactly.
fn bodies_coming_to(body: usize, total: usize) -> (Parcel, Vec<u8>) {
    let shared_length = (0..body)
        .rev()
        .find(|&l| 2 + hand_head(2, l).len() + l == body)
        .unwrap_or_else(|| panic!("no {{8: S}} body is {body} bytes long"));
    let shared: Vec<u8> = (0..shared_length).map(|i| (i * 11 + 5) as u8).collect();
    let mut long = vec![0xa1, 0x08];
    long.extend(hand_head(2, shared_length));
    long.extend(&shared);
    let count = total / body;
    let mut rest = total - count * body;
    // (body, how the parcel writes it)
    let mut bodies: Vec<(Vec<u8>, Vec<u8>)> = vec![(long, vec![0xa1, 0x08, 0x20]); count];
    if rest > 2 {
        let length = (0..rest)
            .rev()
            .find(|&l| 2 + hand_head(2, l).len() + l <= rest)
            .expect("a filler");
        let mut filler = vec![0xa1, 0x09];
        filler.extend(hand_head(2, length));
        filler.extend(std::iter::repeat_n(0xee, length));
        rest -= filler.len();
        bodies.push((filler.clone(), filler));
    }
    bodies.extend(std::iter::repeat_n((vec![0xa0], vec![0xa0]), rest));

    let mut bytes = vec![0x01, 0x83, 0x02, 0x81];
    bytes.extend(hand_head(2, shared_length));
    bytes.extend(&shared);
    bytes.extend(hand_head(4, bodies.len()));
    let mut records = Vec::new();
    for (i, (body, written)) in bodies.into_iter().enumerate() {
        let signature = vec![i as u8; 64];
        bytes.push(0x82);
        bytes.extend(&written);
        bytes.extend([0x58, 0x40]);
        bytes.extend(&signature);
        records.push(record(body, signature));
    }
    bytes.extend(parcel::checksum(&bytes).to_be_bytes());
    let parcel = Parcel {
        environment: 2,
        records,
    };
    (parcel, bytes)
}

/// The length of the shared bodies in each case: from the largest body down to small ones, so
/// the cases run from 256 bodies to several thousand.
const SHARED_BODY_LENGTHS: [usize; 24] = [
    4096, 4095, 4094, 4000, 3500, 3000, 2500, 2049, 2048, 2047, 1500, 1024, 1000, 777, 600, 512,
    500, 400, 300, 257, 256, 200, 150, 120,
];

const MAX_BODIES_LENGTH: usize = 1_048_576;

/// The cases where `wrong` holds of the parcel and bytes whose bodies come to `total`.
fn totals_where(what: &str, total: usize, wrong: impl Fn(&Parcel, &[u8]) -> bool) -> Vec<String> {
    SHARED_BODY_LENGTHS
        .iter()
        .filter(|&&body| {
            let (parcel, bytes) = bodies_coming_to(body, total);
            wrong(&parcel, &bytes)
        })
        .map(|body| format!("{what}, bodies of {body} bytes"))
        .collect()
}

#[test]
fn bodies_coming_to_exactly_the_cap_pack_to_the_bytes_written_by_hand() {
    let differ = totals_where("pack at the cap", MAX_BODIES_LENGTH, |parcel, bytes| {
        parcel::pack(parcel).as_deref() != Ok(bytes)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn bodies_coming_to_one_byte_over_the_cap_are_refused_by_pack() {
    let differ = totals_where("pack over the cap", MAX_BODIES_LENGTH + 1, |parcel, _| {
        parcel::pack(parcel) != Err(PackError::BodiesTooLong)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn bodies_coming_to_exactly_the_cap_unpack() {
    let differ = totals_where("unpack at the cap", MAX_BODIES_LENGTH, |parcel, bytes| {
        parcel::unpack(bytes).as_ref() != Ok(parcel)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn bodies_coming_to_one_byte_over_the_cap_are_damaged() {
    let differ = totals_where("unpack over the cap", MAX_BODIES_LENGTH + 1, |_, bytes| {
        parcel::unpack(bytes) != Err(Damaged)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

// Damage -------------------------------------------------------------------------------------

/// Every parcel the damage tests change, by name, with its bytes.
fn damage_parcels() -> Vec<(String, Parcel, Vec<u8>)> {
    let names: Vec<&str> = generated()["damage"]
        .as_array()
        .expect("damage")
        .iter()
        .map(|n| n.as_str().expect("name"))
        .collect();
    good()
        .into_iter()
        .filter(|c| names.contains(&c.name.as_str()))
        .map(|c| (c.name, c.parcel, c.bytes.expect("bytes")))
        .collect()
}

/// Every single-byte substitution, deletion and insertion, and every truncation, of `bytes`,
/// each with a name saying what changed.
fn changes(name: &str, bytes: &[u8]) -> Vec<(String, Vec<u8>)> {
    let mut out = Vec::new();
    for at in 0..bytes.len() {
        for value in 0..=255u8 {
            if value != bytes[at] {
                let mut changed = bytes.to_vec();
                changed[at] = value;
                out.push((format!("{name}: byte {at} set to {value:02x}"), changed));
            }
        }
        let mut deleted = bytes.to_vec();
        deleted.remove(at);
        out.push((format!("{name}: byte {at} deleted"), deleted));
        out.push((format!("{name}: cut to {at} bytes"), bytes[..at].to_vec()));
    }
    for at in 0..=bytes.len() {
        for value in 0..=255u8 {
            let mut inserted = bytes.to_vec();
            inserted.insert(at, value);
            out.push((format!("{name}: {value:02x} inserted at {at}"), inserted));
        }
    }
    out
}

/// Parcels with changes that unpack to a different parcel, each with those changes; and how many
/// changes were tried.
type DamageResults = (Vec<(String, Vec<String>)>, usize);

/// For each parcel with a change that unpacks to something other than the original or Damaged,
/// its name and those changes; and how many changes were tried in all.
fn damage_results() -> &'static DamageResults {
    static RESULTS: OnceLock<DamageResults> = OnceLock::new();
    RESULTS.get_or_init(|| {
        let parcels = damage_parcels();
        let results: Vec<(Vec<String>, usize)> = thread::scope(|scope| {
            let handles: Vec<_> = parcels
                .iter()
                .map(|(name, parcel, bytes)| {
                    scope.spawn(move || {
                        let changed = changes(name, bytes);
                        let tried = changed.len();
                        let wrong = changed
                            .into_iter()
                            .filter(|(_, bytes)| match parcel::unpack(bytes) {
                                Err(Damaged) => false,
                                Ok(unpacked) => unpacked != *parcel,
                            })
                            .map(|(what, _)| what)
                            .collect();
                        (wrong, tried)
                    })
                })
                .collect();
            handles
                .into_iter()
                .map(|h| h.join().expect("thread"))
                .collect()
        });
        let tried = results.iter().map(|(_, n)| n).sum();
        let wrong = parcels
            .iter()
            .zip(results)
            .filter(|(_, (w, _))| !w.is_empty())
            .map(|((name, ..), (w, _))| (name.clone(), w))
            .collect();
        println!(
            "damage: {} parcels, {tried} changed parcels tried",
            parcels.len()
        );
        (wrong, tried)
    })
}

/// Each parcel with a change that unpacks to a different parcel is one case that differs; the
/// message shows the first few such changes of each.
#[test]
fn every_single_byte_change_unpacks_to_the_original_or_damaged() {
    let (wrong, _) = damage_results();
    let names: Vec<String> = wrong.iter().map(|(name, _)| name.clone()).collect();
    let examples: Vec<String> = wrong
        .iter()
        .flat_map(|(_, changes)| changes.iter().take(3).cloned())
        .collect();
    assert!(
        wrong.is_empty(),
        "{}\nfor example:\n{}",
        report(&names),
        examples.join("\n")
    );
}

#[test]
fn the_damage_tests_change_enough_parcels() {
    let distinct: std::collections::BTreeSet<Vec<u8>> = damage_parcels()
        .into_iter()
        .map(|(.., bytes)| bytes)
        .collect();
    holds(
        "enough distinct damage parcels",
        distinct.len() >= MIN_CASES,
    );
}

#[test]
fn the_unchanged_damage_parcels_unpack() {
    let differ: Vec<String> = damage_parcels()
        .into_iter()
        .filter(|(_, parcel, bytes)| parcel::unpack(bytes) != Ok(parcel.clone()))
        .map(|(name, ..)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}
