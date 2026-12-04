//! Building the body of a `hello` (`record::hello`, FORMAT.md section 4, "Building"), against the
//! `hello` cases in vectors/records.json.
//!
//! Those bodies are written by tests/records.rs from plain CBOR values, not by the builder, and
//! each states its fields. The expected bytes of a build are the case's body. That body comes from
//! the core's own CBOR writer, which the builder uses too, so a further test writes every case's
//! fields again with `ciborium-ll`'s writer, which shares no code with the core, and requires the
//! same bytes. Refused signers are the case keys with another first byte or another length, and
//! the generated keys with no point in vectors/off-curve-keys.json (whose answers come from that
//! file's own script; FORMAT.md section 5).
//!
//! Each test checks a whole set and fails listing every case that differs, one `differs:` line
//! each, so that `./bin/mise run core:hello-mutants` can count how many distinct cases catch each
//! wrong version of the builder (mutants/hello/, mutants/hello-cbor/). A build that panics counts
//! as differing.

use std::fs;
use std::panic::{self, AssertUnwindSafe};

use ciborium_ll::{Encoder, Header};
use fortymm_core::record::{self, ClockReading, Content, Environment};
use serde_json::Value as Json;

const RECORDS: &str = "vectors/records.json";
const OFF_CURVE: &str = "vectors/off-curve-keys.json";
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

/// A `hello` case: its body, and the fields it states.
struct Case {
    name: String,
    body: Vec<u8>,
    /// The stated fields, by key, as the case file gives them.
    fields: Vec<(u64, Json)>,
    environment: u64,
    signer: Vec<u8>,
    random: [u8; 8],
    clock: Option<u64>,
    /// The record id the case file states, which its generator hashed itself.
    id: Vec<u8>,
}

fn cases() -> Vec<Case> {
    read_json(RECORDS)["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .filter(|case| case["expected"]["content"] == "hello")
        .map(|case| {
            let stated = case["expected"]["fields"].as_object().expect("fields");
            let mut fields: Vec<(u64, Json)> = stated
                .iter()
                .map(|(key, value)| (key.parse().expect("a numeric key"), value.clone()))
                .collect();
            fields.sort_by_key(|(key, _)| *key);
            Case {
                name: case["name"].as_str().expect("name").to_owned(),
                body: unhex(case["body"].as_str().expect("body")),
                fields,
                environment: stated["2"].as_u64().expect("environment"),
                signer: unhex(stated["3"].as_str().expect("signer")),
                random: unhex(stated["4"].as_str().expect("random"))
                    .try_into()
                    .expect("8 bytes"),
                clock: stated.get("5").map(|clock| clock.as_u64().expect("clock")),
                id: unhex(case["reading"]["id"].as_str().expect("id")),
            }
        })
        .collect()
}

/// Build a body, with a panic read as a refusal of a kind no caller expects.
fn build(
    signer: &[u8],
    environment: u64,
    random: [u8; 8],
    clock: Option<u64>,
) -> Option<Result<Vec<u8>, fortymm_core::BadPublicKey>> {
    panic::catch_unwind(AssertUnwindSafe(|| {
        record::hello(
            signer,
            Environment(environment),
            random,
            clock.map(ClockReading::from_unix_millis),
        )
    }))
    .ok()
}

fn built(case: &Case) -> Option<Vec<u8>> {
    build(&case.signer, case.environment, case.random, case.clock)?.ok()
}

/// The names of the cases for which `holds` is false.
fn differing<T>(
    cases: &[T],
    name: impl Fn(&T) -> String,
    holds: impl Fn(&T) -> bool,
) -> Vec<String> {
    cases.iter().filter(|c| !holds(c)).map(name).collect()
}

fn report(differ: &[String]) -> String {
    let lines: Vec<String> = differ
        .iter()
        .map(|name| format!("differs: {name}"))
        .collect();
    format!("{} cases differ:\n{}", differ.len(), lines.join("\n"))
}

/// A case's fields written by `ciborium-ll`'s encoder: a map, each key an unsigned integer, each
/// value an unsigned integer (a JSON number) or a byte string (JSON hex).
fn written_by_ciborium(fields: &[(u64, Json)]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = Encoder::from(&mut out);
    encoder
        .push(Header::Map(Some(fields.len())))
        .expect("write");
    for (key, value) in fields {
        encoder.push(Header::Positive(*key)).expect("write");
        match value {
            Json::Number(n) => encoder
                .push(Header::Positive(n.as_u64().expect("a uint")))
                .expect("write"),
            Json::String(hex) => encoder.bytes(&unhex(hex), None).expect("write"),
            other => panic!("a hello field is a uint or bytes, not {other}"),
        }
    }
    out
}

/// A signer that is refused, named for the report.
struct Refused {
    name: String,
    signer: Vec<u8>,
    random: [u8; 8],
}

fn refused(signer: &Refused) -> bool {
    matches!(build(&signer.signer, 1, signer.random, None), Some(Err(_)))
}

/// Each case's signer with every first byte but 0x02 and 0x03 that a mistake could let through.
fn other_first_bytes() -> Vec<Refused> {
    cases()
        .iter()
        .flat_map(|case| {
            [0x00, 0x01, 0x04, 0x05, 0x06, 0x07, 0xff].map(|first| {
                let mut signer = case.signer.clone();
                signer[0] = first;
                Refused {
                    name: format!("{} first byte {first:#04x}", case.name),
                    signer,
                    random: case.random,
                }
            })
        })
        .collect()
}

/// Each case's signer one byte short, one byte long, empty, and in its 65-byte uncompressed form.
fn other_lengths() -> Vec<Refused> {
    cases()
        .iter()
        .flat_map(|case| {
            let short = case.signer[..32].to_vec();
            let long = [case.signer.as_slice(), &[0]].concat();
            let uncompressed = p256::PublicKey::from_sec1_bytes(&case.signer)
                .map(|key| {
                    use p256::elliptic_curve::sec1::ToEncodedPoint;
                    key.to_encoded_point(false).as_bytes().to_vec()
                })
                .expect("a case's signer is a point");
            [
                ("32 bytes", short),
                ("34 bytes", long),
                ("empty", vec![]),
                ("uncompressed", uncompressed),
            ]
            .map(|(what, signer)| Refused {
                name: format!("{} signer {what}", case.name),
                signer,
                random: case.random,
            })
        })
        .collect()
}

/// The generated keys with no point (vectors/off-curve-keys.json): the right length and first
/// byte, so only the curve check refuses them.
fn off_curve() -> Vec<Refused> {
    read_json(OFF_CURVE)["keys"]
        .as_array()
        .expect("keys")
        .iter()
        .filter(|entry| entry["on_curve"] == false)
        .map(|entry| Refused {
            name: entry["name"].as_str().expect("name").to_owned(),
            signer: unhex(entry["public_key"].as_str().expect("key")),
            random: [7; 8],
        })
        .collect()
}

fn name(case: &Case) -> String {
    case.name.clone()
}

fn refused_name(signer: &Refused) -> String {
    signer.name.clone()
}

#[test]
fn there_are_at_least_the_floor_of_hello_cases() {
    assert!(cases().len() >= FLOOR, "{} hello cases", cases().len());
}

#[test]
fn the_hello_cases_cover_every_edge() {
    let cases = cases();
    let has = |what: &str, holds: &dyn Fn(&Case) -> bool| -> Option<String> {
        (!cases.iter().any(holds)).then(|| what.to_owned())
    };
    let missing: Vec<String> = [
        has("a signer starting 0x02", &|c| c.signer[0] == 0x02),
        has("a signer starting 0x03", &|c| c.signer[0] == 0x03),
        has("no clock", &|c| c.clock.is_none()),
        has("clock 0", &|c| c.clock == Some(0)),
        has("the largest clock", &|c| c.clock == Some(u64::MAX)),
        has("environment 1", &|c| c.environment == 1),
        has("environment 2", &|c| c.environment == 2),
        has("environment 3", &|c| c.environment == 3),
        has("an environment the core does not name", &|c| {
            c.environment > 3
        }),
        has("environment 0", &|c| c.environment == 0),
        has("an environment past 2^53", &|c| c.environment > 1 << 53),
        has("the largest environment", &|c| c.environment == u64::MAX),
        has("a clock past 2^53 below the largest", &|c| {
            c.clock
                .is_some_and(|clock| clock > 1 << 53 && clock < u64::MAX)
        }),
    ]
    .into_iter()
    .flatten()
    .collect();
    assert!(missing.is_empty(), "no hello case has: {missing:?}");
}

#[test]
fn ciborium_writes_every_hello_case_to_its_bytes() {
    let differ = differing(&cases(), name, |c| written_by_ciborium(&c.fields) == c.body);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn building_from_each_cases_fields_gives_its_bytes() {
    let differ = differing(&cases(), name, |c| built(c).as_ref() == Some(&c.body));
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_built_body_decodes_as_a_hello() {
    let differ = differing(&cases(), name, |c| {
        built(c).is_some_and(|body| {
            record::decode(&body).is_ok_and(|decoded| decoded.content == Content::Hello)
        })
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_built_body_reads_with_the_same_signer() {
    let differ = differing(&cases(), name, |c| {
        built(c).is_some_and(|body| {
            record::read(&body)
                .is_ok_and(|reading| reading.signer.as_bytes() == c.signer.as_slice())
        })
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_built_body_reads_with_the_record_id_of_its_bytes() {
    let differ = differing(&cases(), name, |c| {
        built(c).is_some_and(|body| {
            record::read(&body).is_ok_and(|reading| reading.id == record::id(&body))
        })
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_built_body_has_the_record_id_the_case_states() {
    let differ = differing(&cases(), name, |c| {
        built(c).is_some_and(|body| record::id(&body).as_bytes().as_slice() == c.id.as_slice())
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn there_are_at_least_the_floor_of_signers_with_another_first_byte() {
    assert!(other_first_bytes().len() >= FLOOR);
}

#[test]
fn a_signer_with_another_first_byte_is_refused() {
    let differ = differing(&other_first_bytes(), refused_name, refused);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn there_are_at_least_the_floor_of_signers_of_another_length() {
    assert!(other_lengths().len() >= FLOOR);
}

#[test]
fn a_signer_of_another_length_is_refused() {
    let differ = differing(&other_lengths(), refused_name, refused);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn there_are_at_least_the_floor_of_signers_with_no_point() {
    assert!(off_curve().len() >= FLOOR);
}

#[test]
fn a_signer_with_no_point_is_refused() {
    let differ = differing(&off_curve(), refused_name, refused);
    assert!(differ.is_empty(), "{}", report(&differ));
}
