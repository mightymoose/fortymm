//! Checking one record (`check::check`, FORMAT.md section 4, "Checking a record"), against the
//! cases in vectors/signed-records.json.
//!
//! No expected answer comes from the core. Each case states only how it was made: the
//! records.json case its body came from, the key its script wrote over the signer, what its
//! signature is (made by that script's own ECDSA, which shares nothing with the core), and the
//! environment to check it in. records.json states how each source body decodes, or why it does
//! not, as its generator built it. This file combines those facts a second time, in plain code:
//! the id is SHA-256 over the bytes, a signer's account is SHA-256 over the label and the key, and
//! the signer of a body that fails after key 3 is read with `ciborium-ll`.
//!
//! Each test checks a whole set and fails listing every case that differs, one `differs:` line
//! each, so that `./bin/mise run core:record-check-mutants` can count how many distinct cases
//! catch each wrong version (mutants/record-check/).

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs;
use std::panic::{self, AssertUnwindSafe};

use ciborium_ll::{Decoder, Header};
use fortymm_core::check::{self, Failure, Report};
use fortymm_core::record::{self, Environment};
use fortymm_core::{AccountId, Check, Checked, Kind, PlayerId, PublicKey, RecordId, Signer};
use serde_json::Value as Json;
use sha2::{Digest, Sha256};

const RECORDS: &str = "vectors/records.json";
const SIGNED: &str = "vectors/signed-records.json";
const FLOOR: usize = 20;

fn read_json(path: &str) -> Json {
    serde_json::from_str(&fs::read_to_string(path).expect(path)).expect(path)
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).expect("hex"))
        .collect()
}

fn sha256(parts: &[&[u8]]) -> [u8; 32] {
    let mut hasher = Sha256::new();
    for part in parts {
        hasher.update(part);
    }
    hasher.finalize().into()
}

/// A key's account, computed here: SHA-256 over the account label and the key (FORMAT.md
/// section 1).
fn account_of(key: &[u8]) -> AccountId {
    AccountId::from_bytes(sha256(&[b"fortymm.account.v1\0", key]))
}

fn signer_of(key: &[u8]) -> Signer {
    Signer {
        key: PublicKey::from_sec1_compressed(key).expect("a compressed key"),
        account: account_of(key),
    }
}

/// The account the tests' map gives a named player: any value will do, so long as the core gives
/// back this one.
fn mapped_account(player: &[u8]) -> AccountId {
    AccountId::from_bytes(sha256(&[b"an account in the test map", player]))
}

/// How records.json says the source body decodes.
enum Source {
    /// It decodes: its environment, its class, and the party it names.
    Reads {
        environment: u64,
        /// Its kind number, field 1 as records.json states it.
        number: u64,
        kind: Kind,
        names: Named,
    },
    /// It does not, for this reason (as `{:?}` writes it).
    Unreadable(String),
}

/// The party a source body names.
enum Named {
    Nobody,
    Key(Vec<u8>),
    Player(Vec<u8>),
}

struct Case {
    name: String,
    body: Vec<u8>,
    signature: [u8; 64],
    environment: u64,
    /// The key the script wrote over the signer, if it wrote one.
    signer: Option<Vec<u8>>,
    made: String,
    source: Source,
    /// The byte the script wrote over the signer's first, if it wrote one: no compressed key
    /// starts with it, so decoding fails at key 3.
    signer_first_byte: Option<u8>,
}

fn class(name: &str) -> Kind {
    match name {
        "score" => Kind::Score,
        "request" => Kind::Request,
        "grant" => Kind::Grant,
        "player" => Kind::Player,
        "other" => Kind::Other,
        "unknown" => Kind::Unknown,
        other => panic!("not a class: {other}"),
    }
}

fn cases() -> Vec<Case> {
    let records = read_json(RECORDS);
    let sources: HashMap<&str, &Json> = records["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .map(|case| (case["name"].as_str().expect("name"), case))
        .collect();
    read_json(SIGNED)["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .map(|case| {
            let source = sources[case["source"].as_str().expect("source")];
            let source = match source.get("reading") {
                Some(reading) => Source::Reads {
                    environment: source["expected"]["fields"]["2"]
                        .as_u64()
                        .expect("environment"),
                    number: source["expected"]["fields"]["1"]
                        .as_u64()
                        .expect("kind number"),
                    kind: class(reading["kind"].as_str().expect("kind")),
                    names: match &reading["affects"] {
                        Json::Null => Named::Nobody,
                        Json::Object(party) => match (party.get("key"), party.get("player")) {
                            (Some(key), None) => Named::Key(unhex(key.as_str().expect("hex"))),
                            (None, Some(player)) => {
                                Named::Player(unhex(player.as_str().expect("hex")))
                            }
                            _ => panic!("a party is a key or a player"),
                        },
                        other => panic!("not a party: {other}"),
                    },
                },
                None => Source::Unreadable(
                    source["expected"]["unreadable"]
                        .as_str()
                        .expect("unreadable")
                        .to_owned(),
                ),
            };
            Case {
                name: case["name"].as_str().expect("name").to_owned(),
                body: unhex(case["body"].as_str().expect("body")),
                signature: unhex(case["signature"].as_str().expect("signature"))
                    .try_into()
                    .expect("64 bytes"),
                environment: case["environment"].as_u64().expect("environment"),
                signer: case["signer"].as_str().map(unhex),
                made: case["made"].as_str().expect("made").to_owned(),
                source,
                signer_first_byte: case
                    .get("signer_first_byte")
                    .map(|byte| u8::try_from(byte.as_u64().expect("a byte")).expect("a byte")),
            }
        })
        .collect()
}

/// The key a failing reason names, if it names one.
fn reason_key(reason: &str) -> Option<u64> {
    let (name, rest) = reason.split_once('(')?;
    matches!(name, "MissingField" | "UnexpectedField" | "BadField")
        .then(|| rest.trim_end_matches(')').parse().expect("a key"))
}

/// Whether strict decoding gets past key 3 before the reason it fails for: the reason names a key
/// above 3. A reason naming no key (the length, the CBOR, not a map) comes before key 0.
fn signer_read(reason: &str) -> bool {
    reason_key(reason).is_some_and(|key| key > 3)
}

/// The environment at key 2 and the signer at key 3, read with `ciborium-ll`, of a body whose keys
/// 0 to 3 decode: a map whose first three entries are unsigned integers under keys 0, 1 and 2,
/// then key 3.
fn header_by_ciborium(body: &[u8]) -> (u64, Vec<u8>) {
    let mut decoder = Decoder::from(body);
    assert!(matches!(decoder.pull().expect("map"), Header::Map(Some(_))));
    let mut environment = 0;
    for expected in 0..3 {
        assert_eq!(
            decoder.pull().expect("key"),
            Header::Positive(expected),
            "key {expected}"
        );
        let Header::Positive(value) = decoder.pull().expect("value") else {
            panic!("key {expected} is an unsigned integer")
        };
        environment = value;
    }
    assert_eq!(decoder.pull().expect("key"), Header::Positive(3));
    assert_eq!(decoder.pull().expect("signer"), Header::Bytes(Some(33)));
    let mut key = vec![0; 33];
    ciborium_io::Read::read_exact(&mut decoder, &mut key).expect("33 bytes");
    (environment, key)
}

/// Every named player in the cases, mapped to its test account.
fn full_map(cases: &[Case]) -> HashMap<PlayerId, AccountId> {
    cases
        .iter()
        .filter_map(|case| match &case.source {
            Source::Reads {
                names: Named::Player(player),
                ..
            } => Some((
                PlayerId::from_bytes(player.clone().try_into().expect("32 bytes")),
                mapped_account(player),
            )),
            _ => None,
        })
        .collect()
}

/// What the check must give, worked out from the case's facts. `mapped` says whether the map
/// holds the named players.
fn expected(case: &Case, mapped: bool) -> Report {
    let id = RecordId::from_bytes(sha256(&[&case.body]));
    let fail = |check, failure, kind_number| Report {
        id,
        check,
        failure: Some(failure),
        unresolved: vec![],
        kind_number,
    };
    if case.signer_first_byte.is_some() {
        return fail(
            Check::FailedDecode(None),
            Failure::Unreadable(record::Unreadable::BadField(3)),
            None,
        );
    }
    match &case.source {
        Source::Unreadable(reason) if signer_read(reason) => {
            // The environment is checked as soon as the signer is read.
            let (environment, key) = header_by_ciborium(&case.body);
            let failure = if environment == case.environment {
                Failure::Unreadable(unreadable(reason))
            } else {
                Failure::Environment(Environment(environment))
            };
            fail(Check::FailedDecode(Some(signer_of(&key))), failure, None)
        }
        Source::Unreadable(reason) => fail(
            Check::FailedDecode(None),
            Failure::Unreadable(unreadable(reason)),
            None,
        ),
        Source::Reads {
            environment,
            number,
            kind,
            names,
        } => {
            let key = case
                .signer
                .as_ref()
                .expect("a decoding body's signer is replaced");
            let signer = signer_of(key);
            if case.environment != *environment {
                return fail(
                    Check::FailedDecode(Some(signer)),
                    Failure::Environment(Environment(*environment)),
                    Some(*number),
                );
            }
            if case.made != "good" {
                return fail(
                    Check::FailedSignature(signer),
                    Failure::Signature,
                    Some(*number),
                );
            }
            let (names, unresolved) = match names {
                Named::Nobody => (BTreeSet::new(), vec![]),
                Named::Key(key) => (BTreeSet::from([account_of(key)]), vec![]),
                Named::Player(player) if mapped => {
                    (BTreeSet::from([mapped_account(player)]), vec![])
                }
                Named::Player(player) => (
                    BTreeSet::new(),
                    vec![PlayerId::from_bytes(
                        player.clone().try_into().expect("32 bytes"),
                    )],
                ),
            };
            Report {
                id,
                check: Check::Passed(Checked {
                    kind: *kind,
                    signer,
                    names,
                }),
                failure: None,
                unresolved,
                kind_number: Some(*number),
            }
        }
    }
}

/// The reason records.json states, as the core's value: matched against how `{:?}` writes each.
fn unreadable(reason: &str) -> record::Unreadable {
    use fortymm_core::cbor::CborError;
    use record::Unreadable as U;
    let candidates = [
        U::TooLarge,
        U::NotARecord,
        U::NotCanonical,
        U::Cbor(CborError::NotShortest),
        U::Cbor(CborError::TrailingBytes),
        U::Cbor(CborError::Truncated),
    ];
    if let Some(key) = reason_key(reason) {
        return match reason.split_once('(').expect("a reason with a key").0 {
            "MissingField" => U::MissingField(key),
            "UnexpectedField" => U::UnexpectedField(key),
            _ => U::BadField(key),
        };
    }
    candidates
        .into_iter()
        .find(|candidate| format!("{candidate:?}") == reason)
        .unwrap_or_else(|| panic!("a reason this test does not know: {reason}"))
}

/// The check of a case, with a panic read as a report no case expects.
fn run(case: &Case, players: &HashMap<PlayerId, AccountId>) -> Option<Report> {
    panic::catch_unwind(AssertUnwindSafe(|| {
        check::check(
            &case.body,
            &case.signature,
            Environment(case.environment),
            players,
        )
    }))
    .ok()
}

fn report(differ: &[String]) -> String {
    let lines: Vec<String> = differ
        .iter()
        .map(|name| format!("differs: {name}"))
        .collect();
    format!("{} cases differ:\n{}", differ.len(), lines.join("\n"))
}

fn differing(cases: &[&Case], holds: impl Fn(&Case) -> bool) -> Vec<String> {
    cases
        .iter()
        .filter(|case| !holds(case))
        .map(|case| case.name.clone())
        .collect()
}

/// The groups the cases fall in, worked out from their facts.
fn groups(cases: &[Case]) -> BTreeMap<String, Vec<&Case>> {
    let mut groups: BTreeMap<String, Vec<&Case>> = BTreeMap::new();
    let mut put = |group: String, case| groups.entry(group).or_default().push(case);
    for case in cases {
        if let Some(byte) = case.signer_first_byte {
            put("signer with a bad first byte".to_owned(), case);
            put(format!("signer with first byte {byte}"), case);
            put("fails decoding, signer not read".to_owned(), case);
            put("first fault at key 3".to_owned(), case);
            continue;
        }
        match &case.source {
            Source::Unreadable(reason) => {
                if signer_read(reason) && header_by_ciborium(&case.body).0 != case.environment {
                    put("fails after key 3, another environment".to_owned(), case);
                }
                put(
                    if signer_read(reason) {
                        "fails decoding, signer read".to_owned()
                    } else {
                        "fails decoding, signer not read".to_owned()
                    },
                    case,
                );
                if reason == "TooLarge" {
                    put("over the size limit".to_owned(), case);
                }
                // The line: each key at or before 3, and every later key, on its own.
                match reason_key(reason) {
                    Some(key) if key <= 3 => put(format!("first fault at key {key}"), case),
                    Some(key) => {
                        put(format!("first fault at key {key}"), case);
                        put("first fault after key 3".to_owned(), case);
                    }
                    None => {}
                }
            }
            Source::Reads {
                environment,
                kind,
                names,
                ..
            } => {
                if case.environment != *environment {
                    put("wrong environment".to_owned(), case);
                    if case.environment < *environment {
                        put("wrong environment, below the record's".to_owned(), case);
                    }
                    let differ = case.environment ^ *environment;
                    if differ >> 32 != 0 && differ & 0xffff_ffff == 0 {
                        put("wrong environment, high bits only".to_owned(), case);
                    }
                    if case.made != "good" {
                        put("wrong environment, bad signature".to_owned(), case);
                    }
                    continue;
                }
                let good = case.made == "good";
                if *kind == Kind::Unknown {
                    put(
                        if good {
                            "unknown kind, good signature".to_owned()
                        } else {
                            "unknown kind, bad signature".to_owned()
                        },
                        case,
                    );
                }
                if good {
                    put("passes".to_owned(), case);
                    if matches!(names, Named::Player(_)) {
                        put("passes, naming a player".to_owned(), case);
                    }
                    if matches!(names, Named::Key(_)) {
                        put("passes, naming a key".to_owned(), case);
                    }
                } else {
                    let group = match case.made.as_str() {
                        "other-key" => "decodes, signature by another key",
                        "other-body" => "signature good for a different body",
                        "high-s" => "signature with a high s",
                        "off-curve" => "signer off the curve",
                        other => panic!("a decoding body is not made {other}"),
                    };
                    put(group.to_owned(), case);
                }
            }
        }
    }
    groups
}

const GROUPS: [&str; 23] = [
    "signer with a bad first byte",
    "fails after key 3, another environment",
    "wrong environment, below the record's",
    "wrong environment, high bits only",
    "passes",
    "passes, naming a player",
    "passes, naming a key",
    "fails decoding, signer read",
    "fails decoding, signer not read",
    "decodes, signature by another key",
    "signature good for a different body",
    "signature with a high s",
    "signer off the curve",
    "wrong environment",
    "wrong environment, bad signature",
    "unknown kind, good signature",
    "unknown kind, bad signature",
    "over the size limit",
    "first fault at key 0",
    "first fault at key 1",
    "first fault at key 2",
    "first fault at key 3",
    "first fault after key 3",
];

#[test]
fn every_group_has_at_least_20_cases() {
    let cases = cases();
    let groups = groups(&cases);
    for (group, members) in &groups {
        eprintln!("{group}: {}", members.len());
    }
    let short: Vec<String> = GROUPS
        .iter()
        .map(|group| (group, groups.get(*group).map_or(0, Vec::len)))
        .filter(|(_, count)| *count < FLOOR)
        .map(|(group, count)| format!("{group}: {count}"))
        .collect();
    assert!(short.is_empty(), "groups under {FLOOR}: {short:?}");
}

#[test]
fn the_case_file_has_one_case_per_decoding_body_and_kind_of_signature() {
    // Every records.json case gives one signed case, and every decoding one six more (the good
    // signature in four other environments, one bad signature in its own and in another), and
    // every tenth decoding one a signer with a bad first byte, so the file cannot quietly shrink.
    let records = read_json(RECORDS)["cases"].as_array().expect("cases").len();
    let decoding = read_json(RECORDS)["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .filter(|case| case.get("reading").is_some())
        .count();
    assert_eq!(
        cases().len(),
        records + 6 * decoding + decoding.div_ceil(10)
    );
}

#[test]
fn every_case_has_the_id_of_its_bytes() {
    let cases = cases();
    let map = full_map(&cases);
    let all: Vec<&Case> = cases.iter().collect();
    let differ = differing(&all, |case| {
        run(case, &map).map(|r| r.id) == Some(RecordId::from_bytes(sha256(&[&case.body])))
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// One test per group, so a failure names the group.
fn check_group(group: &str) {
    let cases = cases();
    let map = full_map(&cases);
    let groups = groups(&cases);
    let members = groups.get(group).cloned().unwrap_or_default();
    let differ = differing(&members, |case| {
        run(case, &map) == Some(expected(case, true))
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn passes() {
    check_group("passes");
}

#[test]
fn fails_decoding_with_its_signer_read() {
    check_group("fails decoding, signer read");
}

#[test]
fn fails_decoding_with_its_signer_not_read() {
    check_group("fails decoding, signer not read");
}

#[test]
fn decodes_but_its_signature_is_by_another_key() {
    check_group("decodes, signature by another key");
}

#[test]
fn its_signature_is_good_for_a_different_body() {
    check_group("signature good for a different body");
}

#[test]
fn its_signature_has_a_high_s() {
    check_group("signature with a high s");
}

#[test]
fn its_signer_is_off_the_curve() {
    check_group("signer off the curve");
}

#[test]
fn it_was_made_for_another_environment() {
    check_group("wrong environment");
}

#[test]
fn it_was_made_for_another_environment_and_its_signature_is_bad() {
    check_group("wrong environment, bad signature");
}

#[test]
fn its_kind_is_unknown_and_its_signature_good() {
    check_group("unknown kind, good signature");
}

#[test]
fn its_kind_is_unknown_and_its_signature_bad() {
    check_group("unknown kind, bad signature");
}

#[test]
fn it_is_over_the_size_limit() {
    check_group("over the size limit");
}

#[test]
fn its_signer_has_a_first_byte_no_compressed_key_has() {
    check_group("signer with a bad first byte");
}

#[test]
fn it_fails_after_its_signer_and_was_made_for_another_environment() {
    check_group("fails after key 3, another environment");
}

#[test]
fn it_was_made_for_an_environment_above_the_server_s() {
    check_group("wrong environment, below the record's");
}

#[test]
fn it_was_made_for_an_environment_differing_only_in_high_bits() {
    check_group("wrong environment, high bits only");
}

#[test]
fn the_signer_is_read_exactly_when_decoding_gets_past_key_3() {
    let cases = cases();
    let failing: Vec<&Case> = cases
        .iter()
        .filter(|case| {
            case.signer_first_byte.is_some() || matches!(case.source, Source::Unreadable(_))
        })
        .collect();
    let differ = differing(&failing, |case| {
        let wanted = match &case.source {
            Source::Unreadable(reason) if case.signer_first_byte.is_none() => {
                signer_read(reason).then(|| header_by_ciborium(&case.body).1)
            }
            _ => None,
        };
        panic::catch_unwind(|| record::signer(&case.body))
            .ok()
            .map(|key| key.map(|key| key.as_bytes().to_vec()))
            == Some(wanted)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn a_named_player_missing_from_the_map_is_reported_and_its_account_left_out() {
    let cases = cases();
    let groups = groups(&cases);
    let members = groups
        .get("passes, naming a player")
        .cloned()
        .unwrap_or_default();
    let none = HashMap::new();
    let differ = differing(&members, |case| {
        run(case, &none) == Some(expected(case, false))
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_case_gets_its_check_with_an_empty_map() {
    // With no players known, only records naming a player change; every other answer stays.
    let cases = cases();
    let none = HashMap::new();
    let all: Vec<&Case> = cases.iter().collect();
    let differ = differing(&all, |case| run(case, &none) == Some(expected(case, false)));
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_case_gives_the_kind_number_its_source_states() {
    let cases = cases();
    let map = full_map(&cases);
    let all: Vec<&Case> = cases.iter().collect();
    let differ = differing(&all, |case| {
        run(case, &map).map(|r| r.kind_number) == Some(expected(case, true).kind_number)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}
