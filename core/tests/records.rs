//! Record bodies (FORMAT.md section 4) against a case file, `vectors/records.json`, and against the
//! earlier core's own vectors.
//!
//! The case file is written by `build` below from plain CBOR values, not by the code under test:
//! each case's expected result comes from how the generator built it. A body that reads is
//! described by which content it decodes to and by its fields keyed by their numbers
//! (`fields_by_key`, a second copy of the layout written out here), so a field read from the wrong
//! key or into the wrong place shows. A second reader built on `ciborium-ll` reads the same fields
//! from every body. The wrong versions are the decoder with one mistake each; every one must
//! disagree with the case file often enough to show the cases can tell. The floors make sure
//! every kind number and every reason a body is refused is there in numbers.
//!
//! A body that decodes also states the reading `record::read` should give, worked out by
//! `reading_of` from its plain CBOR values, with the id hashed here. The wrong versions of `read`
//! change one thing in its reading each.
//!
//! The earlier core's vector file is copied unchanged as `vectors/earlier-core.json`. Its bodies
//! are checked against the values that file states, not against this generator.

use std::collections::BTreeMap;

use ciborium_ll::{Decoder, Header as CborHeader};
use fortymm_core::cbor::{self, CborError, Value};
use fortymm_core::record::{self, Body, Content, Kind, Unreadable};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};

const PATH: &str = "vectors/records.json";
const EARLIER: &str = "vectors/earlier-core.json";
const FLOOR: usize = 20;
const LIMIT: usize = 4096;

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn below(&mut self, bound: usize) -> usize {
        (self.next() % bound as u64) as usize
    }

    fn chance(&mut self, one_in: usize) -> bool {
        self.below(one_in) == 0
    }

    fn bytes(&mut self, count: usize) -> Vec<u8> {
        (0..count).map(|_| self.next() as u8).collect()
    }
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&text[i..i + 2], 16).unwrap())
        .collect()
}

/// Real compressed P-256 keys, from fixed scalars.
fn keys() -> Vec<Vec<u8>> {
    (1..=12u8)
        .map(|fill| {
            let secret = p256::SecretKey::from_bytes(&[fill; 32].into()).expect("a valid scalar");
            secret
                .public_key()
                .to_encoded_point(true)
                .as_bytes()
                .to_vec()
        })
        .collect()
}

// The layout, written out a second time from FORMAT.md section 4.
const HELLO: u64 = 1;
const PLAYER: u64 = 2;
const MATCH: u64 = 3;
const SCORE: u64 = 4;
const RESULT: u64 = 5;
const RULING: u64 = 6;
const CLOSE_MATCH: u64 = 7;
const GRANT: u64 = 8;
const SAME_PERSON: u64 = 18;
const RELEASE: u64 = 20;
const REVOKE: u64 = 21;
const SUSPEND: u64 = 24;
const REINSTATE: u64 = 25;
const CLEAR_NAME: u64 = 26;
const NOT_INTERPRETED: [u64; 5] = [16, 17, 19, 22, 23];
const INTERPRETED: [u64; 14] = [
    HELLO,
    PLAYER,
    MATCH,
    SCORE,
    RESULT,
    RULING,
    CLOSE_MATCH,
    GRANT,
    SAME_PERSON,
    RELEASE,
    REVOKE,
    SUSPEND,
    REINSTATE,
    CLEAR_NAME,
];

fn carries_stamp(kind: u64) -> bool {
    kind == GRANT || kind >= 16
}

/// The highest key a kind's own fields may use, or 7 for a kind with none.
fn last_key(kind: u64) -> u64 {
    match kind {
        HELLO | PLAYER => 7,
        RULING | RELEASE | REVOKE => 8,
        MATCH | CLOSE_MATCH | GRANT | SAME_PERSON => 9,
        RESULT | SUSPEND | REINSTATE | CLEAR_NAME => 10,
        SCORE => 11,
        _ => unreachable!("only interpreted kinds have a last key"),
    }
}

/// The content each interpreted kind decodes to.
fn content_name(kind: u64) -> &'static str {
    match kind {
        HELLO => "hello",
        PLAYER => "player",
        MATCH => "match",
        SCORE => "score",
        RESULT => "result",
        RULING => "ruling",
        CLOSE_MATCH => "close-match",
        GRANT => "grant",
        SAME_PERSON => "same-person",
        RELEASE => "release",
        REVOKE => "revoke",
        SUSPEND => "suspend",
        REINSTATE => "reinstate",
        CLEAR_NAME => "clear-name",
        _ => "other",
    }
}

fn id(rng: &mut Rng) -> Value {
    Value::Bytes(rng.bytes(32))
}

fn ids(rng: &mut Rng, most: usize) -> Value {
    Value::Array((0..rng.below(most + 1)).map(|_| id(rng)).collect())
}

fn subject(rng: &mut Rng) -> Value {
    let seen = (0..rng.below(4))
        .map(|_| Value::Bytes(rng.bytes(8)))
        .collect();
    let length = rng.below(12);
    Value::Array(vec![
        id(rng),
        Value::Array(seen),
        Value::Bytes(rng.bytes(length)),
    ])
}

fn any_value(rng: &mut Rng, depth: usize) -> Value {
    match rng.below(if depth > 2 { 2 } else { 4 }) {
        0 => Value::Uint(rng.next() >> rng.below(64)),
        1 => {
            let length = rng.below(40);
            Value::Bytes(rng.bytes(length))
        }
        2 => Value::Array(
            (0..rng.below(4))
                .map(|_| any_value(rng, depth + 1))
                .collect(),
        ),
        _ => {
            let mut key = rng.next() % 4;
            let mut entries = Vec::new();
            for _ in 0..rng.below(4) {
                entries.push((key, any_value(rng, depth + 1)));
                key += 1 + rng.next() % 5;
            }
            Value::Map(entries)
        }
    }
}

/// The fields of an interpreted kind, in key order.
fn kind_fields(rng: &mut Rng, kind: u64, keys: &[Vec<u8>]) -> Vec<(u64, Value)> {
    let staff = |rng: &mut Rng| {
        vec![
            (8, id(rng)),
            (9, id(rng)),
            (10, Value::Uint(rng.next() % 300)),
        ]
    };
    match kind {
        HELLO | PLAYER => vec![],
        MATCH => {
            let mut sides = [ids(rng, 3), ids(rng, 3)];
            if sides.iter().all(|side| *side == Value::Array(vec![])) {
                sides[rng.below(2)] = Value::Array(vec![id(rng)]);
            }
            let length = rng.below(12);
            vec![
                (8, Value::Array(sides.to_vec())),
                (9, Value::Bytes(rng.bytes(length))),
            ]
        }
        SCORE => {
            let length = rng.below(10);
            vec![
                (8, id(rng)),
                (9, Value::Uint(rng.next() % 9)),
                (10, Value::Bytes(rng.bytes(length))),
                (11, ids(rng, 2)),
            ]
        }
        RESULT => vec![(8, subject(rng)), (9, id(rng)), (10, ids(rng, 2))],
        RULING => vec![(8, subject(rng))],
        CLOSE_MATCH => {
            let mut fields = vec![(8, id(rng))];
            if rng.chance(2) {
                fields.push((9, Value::Bytes(rng.bytes(8))));
            }
            fields
        }
        GRANT => {
            let mut inner = vec![(0, id(rng)), (1, id(rng))];
            if rng.chance(2) {
                inner.push((2, id(rng)));
            }
            if rng.chance(2) {
                inner.push((3, id(rng)));
            }
            inner.push((4, Value::Bytes(rng.bytes(8))));
            vec![(8, Value::Map(inner)), (9, Value::Uint(1 + rng.next() % 2))]
        }
        SAME_PERSON => vec![(8, id(rng)), (9, id(rng))],
        RELEASE => vec![(8, id(rng))],
        REVOKE => vec![(8, Value::Bytes(keys[rng.below(keys.len())].clone()))],
        SUSPEND | REINSTATE | CLEAR_NAME => staff(rng),
        _ => unreachable!("only interpreted kinds have fields"),
    }
}

/// Entries for a kind this build does not interpret: anything, keyed from 7 up.
fn other_fields(rng: &mut Rng) -> Vec<(u64, Value)> {
    let mut key = 7 + rng.next() % 3;
    let mut entries = Vec::new();
    for _ in 0..rng.below(5) {
        entries.push((key, any_value(rng, 0)));
        key += 1 + rng.next() % 4;
    }
    entries
}

/// A valid body's map entries.
fn body_entries(rng: &mut Rng, version: u64, kind: u64, keys: &[Vec<u8>]) -> Vec<(u64, Value)> {
    let interpreted = version == 1 && INTERPRETED.contains(&kind);
    let environment = [1, 2, 3, 7][rng.below(4)];
    let mut entries = vec![
        (0, Value::Uint(version)),
        (1, Value::Uint(kind)),
        (2, Value::Uint(environment)),
        (3, Value::Bytes(keys[rng.below(keys.len())].clone())),
        (4, Value::Bytes(rng.bytes(8))),
    ];
    if rng.chance(3) {
        entries.push((
            5,
            Value::Uint(1_700_000_000_000 + rng.next() % 100_000_000_000),
        ));
    }
    let known = INTERPRETED.contains(&kind) || NOT_INTERPRETED.contains(&kind);
    let stamp = if version == 1 && known {
        carries_stamp(kind)
    } else {
        rng.chance(2)
    };
    if stamp {
        entries.push((6, Value::Bytes(rng.bytes(8))));
    }
    if interpreted {
        entries.extend(kind_fields(rng, kind, keys));
    } else {
        entries.extend(other_fields(rng));
    }
    entries
}

fn raw(value: &Value) -> Json {
    match value {
        Value::Uint(n) => json!(n),
        Value::Bytes(bytes) => json!(hex(bytes)),
        Value::Array(items) => Json::Array(items.iter().map(raw).collect()),
        Value::Map(entries) => Json::Object(
            entries
                .iter()
                .map(|(key, value)| (key.to_string(), raw(value)))
                .collect(),
        ),
    }
}

fn readable(name: &str, entries: &[(u64, Value)]) -> Json {
    json!({"content": name, "fields": raw(&Value::Map(entries.to_vec()))})
}

fn unreadable(reason: Unreadable) -> Json {
    json!({"unreadable": format!("{reason:?}")})
}

/// A case. A body that decodes also has the reading it should give (`reading_of`).
fn case(name: String, body: &[u8], expected: Json) -> Json {
    if expected.get("content").is_some() {
        json!({"name": name, "body": hex(body), "expected": expected, "reading": reading_of(body)})
    } else {
        json!({"name": name, "body": hex(body), "expected": expected})
    }
}

/// How the sync decisions class each kind at format version 1 (FORMAT.md section 4, "Reading"),
/// written out a second time. Every other kind number, the five requests not decoded among them,
/// is unknown.
fn class_of(kind: u64) -> &'static str {
    match kind {
        SCORE => "score",
        PLAYER => "player",
        GRANT => "grant",
        SAME_PERSON | RELEASE | REVOKE | SUSPEND | REINSTATE | CLEAR_NAME => "request",
        HELLO | MATCH | RESULT | RULING | CLOSE_MATCH => "other",
        _ => "unknown",
    }
}

/// The reading a body that decodes should give, worked out from its plain CBOR values: the
/// SHA-256 of the body, taken here, the key at key 3, the class of its kind, and the account it
/// names. A `suspend` or `reinstate` names one by the player at key 8, a `revoke` by the key at
/// key 8, and a handover by the player at key 2 of its subject.
fn reading_of(body: &[u8]) -> Json {
    let Ok(Value::Map(entries)) = cbor::decode(body) else {
        unreachable!("a body that decodes is a map")
    };
    let at = |key: u64| &entries.iter().find(|(k, _)| *k == key).unwrap().1;
    let uint = |key: u64| match at(key) {
        Value::Uint(n) => *n,
        _ => unreachable!("keys 0 and 1 are numbers"),
    };
    let bytes = |value: &Value| match value {
        Value::Bytes(bytes) => hex(bytes),
        _ => unreachable!("an id or key is bytes"),
    };
    let kind = if uint(0) == 1 { uint(1) } else { u64::MAX };
    let affects = match kind {
        SUSPEND | REINSTATE => json!({"player": bytes(at(8))}),
        REVOKE => json!({"key": bytes(at(8))}),
        GRANT => match at(8) {
            Value::Map(subject) => subject
                .iter()
                .find(|(key, _)| *key == 2)
                .map_or(Json::Null, |(_, leaver)| json!({"player": bytes(leaver)})),
            _ => unreachable!("a grant subject is a map"),
        },
        _ => Json::Null,
    };
    json!({
        "id": hex(&Sha256::digest(body)),
        "signer": bytes(at(3)),
        "kind": class_of(kind),
        "affects": affects,
    })
}

fn encoded(entries: &[(u64, Value)]) -> Vec<u8> {
    cbor::encode(&Value::Map(entries.to_vec()))
}

/// A valid `match` body, its terms padded until the body is `length` bytes long.
fn match_body_of_length(length: usize) -> Vec<u8> {
    let keys = keys();
    (0..length)
        .map(|terms| {
            encoded(&[
                (0, Value::Uint(1)),
                (1, Value::Uint(MATCH)),
                (2, Value::Uint(1)),
                (3, Value::Bytes(keys[0].clone())),
                (4, Value::Bytes(vec![7; 8])),
                (
                    8,
                    Value::Array(vec![
                        Value::Array(vec![Value::Bytes(vec![1; 32])]),
                        Value::Array(vec![]),
                    ]),
                ),
                (9, Value::Bytes(vec![0; terms])),
            ])
        })
        .find(|body| body.len() == length)
        .expect("some terms length gives exactly this body length")
}

fn tags(rng: &mut Rng) -> Value {
    Value::Array(
        (0..1 + rng.below(3))
            .map(|_| Value::Bytes(rng.bytes(8)))
            .collect(),
    )
}

fn some_ids(rng: &mut Rng) -> Value {
    Value::Array((0..1 + rng.below(3)).map(|_| id(rng)).collect())
}

/// A valid body with the clock, every optional field and at least one item in every list, so
/// every place a field can go wrong is there.
fn full_entries(rng: &mut Rng, kind: u64, keys: &[Vec<u8>]) -> Vec<(u64, Value)> {
    let mut entries = vec![
        (0, Value::Uint(1)),
        (1, Value::Uint(kind)),
        (2, Value::Uint(1)),
        (3, Value::Bytes(keys[rng.below(keys.len())].clone())),
        (4, Value::Bytes(rng.bytes(8))),
        (
            5,
            Value::Uint(1_700_000_000_000 + rng.next() % 100_000_000_000),
        ),
    ];
    if carries_stamp(kind) {
        entries.push((6, Value::Bytes(rng.bytes(8))));
    }
    let subject =
        |rng: &mut Rng| Value::Array(vec![id(rng), tags(rng), Value::Bytes(rng.bytes(5))]);
    entries.extend(match kind {
        MATCH => vec![
            (8, Value::Array(vec![some_ids(rng), some_ids(rng)])),
            (9, Value::Bytes(rng.bytes(4))),
        ],
        SCORE => vec![
            (8, id(rng)),
            (9, Value::Uint(rng.next() % 9)),
            (10, Value::Bytes(rng.bytes(3))),
            (11, some_ids(rng)),
        ],
        RESULT => vec![(8, subject(rng)), (9, id(rng)), (10, some_ids(rng))],
        RULING => vec![(8, subject(rng))],
        CLOSE_MATCH => vec![(8, id(rng)), (9, Value::Bytes(rng.bytes(8)))],
        GRANT => vec![
            (
                8,
                Value::Map(vec![
                    (0, id(rng)),
                    (1, id(rng)),
                    (2, id(rng)),
                    (3, id(rng)),
                    (4, Value::Bytes(rng.bytes(8))),
                ]),
            ),
            (9, Value::Uint(1 + rng.next() % 2)),
        ],
        _ => kind_fields(rng, kind, keys),
    });
    entries
}

/// A step into a field: an array item by position, or a map entry by key.
#[derive(Clone, Copy)]
enum Step {
    At(usize),
    Key(u64),
}

fn path_name(steps: &[Step]) -> String {
    steps
        .iter()
        .map(|step| match step {
            Step::At(i) => format!(".{i}"),
            Step::Key(k) => format!(".k{k}"),
        })
        .collect()
}

fn place<'a>(entries: &'a mut [(u64, Value)], key: u64, steps: &[Step]) -> &'a mut Value {
    let mut value = &mut entries
        .iter_mut()
        .find(|(k, _)| *k == key)
        .expect("the key is in the body")
        .1;
    for step in steps {
        value = match (value, step) {
            (Value::Array(items), Step::At(i)) => &mut items[*i],
            (Value::Map(inner), Step::Key(k)) => {
                &mut inner
                    .iter_mut()
                    .find(|(e, _)| e == k)
                    .expect("the inner key is there")
                    .1
            }
            _ => unreachable!("the steps follow the layout"),
        };
    }
    value
}

/// Every byte string of fixed length in a full body of this kind: its key, where it sits inside
/// that field, and its length.
fn fixed_places(kind: u64) -> Vec<(u64, Vec<Step>, usize)> {
    use Step::{At, Key};
    let mut places = vec![(3, vec![], 33), (4, vec![], 8)];
    if carries_stamp(kind) {
        places.push((6, vec![], 8));
    }
    places.extend(match kind {
        HELLO | PLAYER => vec![],
        MATCH => vec![(8, vec![At(0), At(0)], 32), (8, vec![At(1), At(0)], 32)],
        SCORE => vec![(8, vec![], 32), (11, vec![At(0)], 32)],
        RESULT => vec![
            (8, vec![At(0)], 32),
            (8, vec![At(1), At(0)], 8),
            (9, vec![], 32),
            (10, vec![At(0)], 32),
        ],
        RULING => vec![(8, vec![At(0)], 32), (8, vec![At(1), At(0)], 8)],
        CLOSE_MATCH => vec![(8, vec![], 32), (9, vec![], 8)],
        GRANT => vec![
            (8, vec![Key(0)], 32),
            (8, vec![Key(1)], 32),
            (8, vec![Key(2)], 32),
            (8, vec![Key(3)], 32),
            (8, vec![Key(4)], 8),
        ],
        SAME_PERSON | SUSPEND | REINSTATE | CLEAR_NAME => {
            vec![(8, vec![], 32), (9, vec![], 32)]
        }
        RELEASE => vec![(8, vec![], 32)],
        REVOKE => vec![(8, vec![], 33)],
        _ => unreachable!("only interpreted kinds have places"),
    });
    places
}

/// The keys a kind's body must have.
fn required_keys(kind: u64) -> Vec<u64> {
    let mut keys = vec![0, 1, 2, 3, 4];
    if carries_stamp(kind) {
        keys.push(6);
    }
    keys.extend((8..=last_key(kind)).filter(|key| !(kind == CLOSE_MATCH && *key == 9)));
    keys
}

/// Every key a kind's body may have.
fn every_key(kind: u64) -> Vec<u64> {
    let mut keys = required_keys(kind);
    keys.push(5);
    if kind == CLOSE_MATCH {
        keys.push(9);
    }
    keys.sort();
    keys
}

fn with_entry(mut entries: Vec<(u64, Value)>, key: u64, value: Value) -> Vec<(u64, Value)> {
    entries.push((key, value));
    entries.sort_by_key(|(key, _)| *key);
    entries
}

fn without(entries: &[(u64, Value)], key: u64) -> Vec<(u64, Value)> {
    entries.iter().filter(|(k, _)| *k != key).cloned().collect()
}

fn swap_type(value: &Value) -> Value {
    match value {
        Value::Uint(_) => Value::Bytes(vec![]),
        _ => Value::Uint(0),
    }
}

/// The cases added for the review of the first version of the case file: every field of every
/// kind missing, of the wrong type and of the wrong length; values out of range; stamps; a stray
/// key 7; and format versions other than 1 and 2.
fn every_field_cases(rng: &mut Rng, keys: &[Vec<u8>], cases: &mut Vec<Json>) {
    for &kind in &INTERPRETED {
        for missing in required_keys(kind) {
            let entries = full_entries(rng, kind, keys);
            cases.push(case(
                format!("kind-{kind}-missing-{missing}-all"),
                &encoded(&without(&entries, missing)),
                unreadable(Unreadable::MissingField(missing)),
            ));
        }
        for key in every_key(kind) {
            let mut entries = full_entries(rng, kind, keys);
            let value = place(&mut entries, key, &[]);
            *value = swap_type(value);
            cases.push(case(
                format!("kind-{kind}-bad-{key}-all"),
                &encoded(&entries),
                unreadable(Unreadable::BadField(key)),
            ));
        }
        for (key, steps, length) in fixed_places(kind) {
            for wrong in [length - 1, length + 1] {
                let mut entries = full_entries(rng, kind, keys);
                let value = place(&mut entries, key, &steps);
                let Value::Bytes(bytes) = value else {
                    unreachable!("a fixed place holds bytes")
                };
                bytes.resize(wrong, 0x02);
                cases.push(case(
                    format!("kind-{kind}-length-{key}{}-{wrong}", path_name(&steps)),
                    &encoded(&entries),
                    unreadable(Unreadable::BadField(key)),
                ));
            }
        }
        let mut entries = full_entries(rng, kind, keys);
        if let Value::Bytes(signer) = place(&mut entries, 3, &[]) {
            signer[0] = 0x04;
        }
        cases.push(case(
            format!("kind-{kind}-signer-prefix"),
            &encoded(&entries),
            unreadable(Unreadable::BadField(3)),
        ));
        for n in 0..3 {
            let entries = with_entry(body_entries(rng, 1, kind, keys), 7, Value::Uint(0));
            cases.push(case(
                format!("kind-{kind}-stray-7-{n}"),
                &encoded(&entries),
                unreadable(Unreadable::UnexpectedField(7)),
            ));
            let entries = body_entries(rng, 1, kind, keys);
            if !carries_stamp(kind) && n > 0 {
                let stamped = with_entry(entries, 6, Value::Bytes(rng.bytes(8)));
                cases.push(case(
                    format!("kind-{kind}-stamp-not-allowed-{n}"),
                    &encoded(&stamped),
                    unreadable(Unreadable::UnexpectedField(6)),
                ));
            }
        }
    }
    for kind in STAMPED.into_iter().chain(NOT_INTERPRETED) {
        for n in 0..FLOOR {
            let entries = body_entries(rng, 1, kind, keys);
            cases.push(case(
                format!("kind-{kind}-stamp-missing-{n}"),
                &encoded(&without(&entries, 6)),
                unreadable(Unreadable::MissingField(6)),
            ));
        }
    }
    for n in 0..3 {
        let mut entries = full_entries(rng, REVOKE, keys);
        if let Value::Bytes(key) = place(&mut entries, 8, &[]) {
            key[0] = [0x00, 0x04, 0x05][n];
        }
        cases.push(case(
            format!("revoke-key-prefix-{n}"),
            &encoded(&entries),
            unreadable(Unreadable::BadField(8)),
        ));
    }
    for n in 0..24 {
        let mut entries = full_entries(rng, GRANT, keys);
        *place(&mut entries, 9, &[]) = Value::Uint([0, 3, 4, 255, u64::MAX][rng.below(5)]);
        cases.push(case(
            format!("grant-side-{n}"),
            &encoded(&entries),
            unreadable(Unreadable::BadField(9)),
        ));
    }
    for n in 0..24 {
        let mut entries = body_entries(rng, 1, MATCH, keys);
        *place(&mut entries, 8, &[]) = Value::Array(vec![Value::Array(vec![]); 2]);
        cases.push(case(
            format!("match-both-sides-empty-{n}"),
            &encoded(&entries),
            unreadable(Unreadable::BadField(8)),
        ));
    }
    for n in 0..6 {
        let mut entries = full_entries(rng, MATCH, keys);
        let count = [0, 1, 3][n % 3];
        *place(&mut entries, 8, &[]) = Value::Array((0..count).map(|_| some_ids(rng)).collect());
        cases.push(case(
            format!("match-sides-count-{count}-{n}"),
            &encoded(&entries),
            unreadable(Unreadable::BadField(8)),
        ));
    }
    for kind in [RESULT, RULING] {
        for n in 0..6 {
            let mut entries = full_entries(rng, kind, keys);
            let Value::Array(parts) = place(&mut entries, 8, &[]) else {
                unreachable!("a subject is an array")
            };
            if n % 2 == 0 {
                parts.pop();
            } else {
                parts.push(Value::Bytes(vec![]));
            }
            cases.push(case(
                format!("kind-{kind}-subject-count-{}-{n}", parts.len()),
                &encoded(&entries),
                unreadable(Unreadable::BadField(8)),
            ));
        }
    }
    for inner in [0, 1, 4] {
        for n in 0..8 {
            let mut entries = full_entries(rng, GRANT, keys);
            let Value::Map(subject) = place(&mut entries, 8, &[]) else {
                unreachable!("a grant subject is a map")
            };
            subject.retain(|(k, _)| *k != inner);
            cases.push(case(
                format!("grant-subject-missing-{inner}-{n}"),
                &encoded(&entries),
                unreadable(Unreadable::BadField(8)),
            ));
        }
    }
    for n in 0..24 {
        let mut entries = body_entries(rng, 1, GRANT, keys);
        let Value::Map(subject) = place(&mut entries, 8, &[]) else {
            unreachable!("a grant subject is a map")
        };
        subject.push((5 + rng.next() % 3, Value::Uint(0)));
        cases.push(case(
            format!("grant-subject-extra-{n}"),
            &encoded(&entries),
            unreadable(Unreadable::BadField(8)),
        ));
    }
    let above_2 = [3, 4, 23, 24, 255, 256, 65_536, u64::MAX];
    for (label, versions) in [("0", &[0][..]), ("above-2", &above_2[..])] {
        for n in 0..24 {
            let version = versions[rng.below(versions.len())];
            let kind = INTERPRETED[rng.below(INTERPRETED.len())];
            // Half are laid out as version 1 would be, so reading them as version 1 would work.
            let mut entries = if rng.chance(2) {
                body_entries(rng, 1, kind, keys)
            } else {
                body_entries(rng, version, kind, keys)
            };
            entries[0].1 = Value::Uint(version);
            cases.push(case(
                format!("format-version-{label}-{n}"),
                &encoded(&entries),
                readable("other", &entries),
            ));
        }
    }
    two_fault_cases(rng, keys, cases);
}

/// Every place inside a field where a value of one type goes: the fixed-length places, a match's
/// two sides, and a subject's seen list and content.
fn nested_places(kind: u64) -> Vec<(u64, Vec<Step>)> {
    use Step::At;
    let mut places: Vec<(u64, Vec<Step>)> = fixed_places(kind)
        .into_iter()
        .filter(|(_, steps, _)| !steps.is_empty())
        .map(|(key, steps, _)| (key, steps))
        .collect();
    places.extend(match kind {
        MATCH => vec![(8, vec![At(0)]), (8, vec![At(1)])],
        RESULT | RULING => vec![(8, vec![At(1)]), (8, vec![At(2)])],
        _ => vec![],
    });
    places
}

/// The cases added for the second review: a value of the wrong type inside a field; bodies with
/// two faults, where the first in key order must be the one reported; bodies over the limit that
/// are not records at all; and faulty headers on bodies read as `Content::Other`.
fn two_fault_cases(rng: &mut Rng, keys: &[Vec<u8>], cases: &mut Vec<Json>) {
    for &kind in &INTERPRETED {
        for (key, steps) in nested_places(kind) {
            let mut entries = full_entries(rng, kind, keys);
            let value = place(&mut entries, key, &steps);
            *value = swap_type(value);
            cases.push(case(
                format!("kind-{kind}-nested-type-{key}{}", path_name(&steps)),
                &encoded(&entries),
                unreadable(Unreadable::BadField(key)),
            ));
        }
        if matches!(kind, HELLO | PLAYER) {
            continue;
        }
        for n in 0..3 {
            let mut entries = full_entries(rng, kind, keys);
            let what = if n == 0 {
                let value = place(&mut entries, 8, &[]);
                *value = swap_type(value);
                "bad-8"
            } else {
                let last = *required_keys(kind).last().unwrap();
                entries.retain(|(key, _)| *key != last);
                "missing-last"
            };
            let (name, entries, reason) = if carries_stamp(kind) {
                (
                    "stamp-missing",
                    without(&entries, 6),
                    Unreadable::MissingField(6),
                )
            } else {
                let stamped = with_entry(entries, 6, Value::Bytes(rng.bytes(8)));
                ("stamp-not-allowed", stamped, Unreadable::UnexpectedField(6))
            };
            cases.push(case(
                format!("kind-{kind}-{name}-and-{what}-{n}"),
                &encoded(&entries),
                unreadable(reason),
            ));
        }
    }
    for n in 0..24 {
        let mut entries = body_entries(rng, 1, MATCH, keys);
        *place(&mut entries, 8, &[]) = Value::Array(vec![Value::Array(vec![]); 2]);
        if n % 2 == 0 {
            entries.retain(|(key, _)| *key != 9);
        } else {
            *place(&mut entries, 9, &[]) = Value::Uint(0);
        }
        cases.push(case(
            format!("match-both-sides-empty-and-terms-{n}"),
            &encoded(&entries),
            unreadable(Unreadable::BadField(8)),
        ));
    }
    for n in 0..24 {
        let length = LIMIT + 1 + rng.below(40);
        let body = match n % 3 {
            0 => vec![0; length],
            1 => cbor::encode(&Value::Bytes(rng.bytes(length))),
            _ => rng.bytes(length),
        };
        cases.push(case(
            format!("over-the-limit-not-a-record-{n}"),
            &body,
            unreadable(Unreadable::TooLarge),
        ));
    }
    for key in [0, 2, 3, 4, 5, 6] {
        let count = if matches!(key, 5 | 6) { 24 } else { 3 };
        for n in 0..count {
            let (version, kind) = match n % 3 {
                0 => (1, [0, 9, 15, 27, 1000][rng.below(5)]),
                1 => (1, NOT_INTERPRETED[rng.below(NOT_INTERPRETED.len())]),
                _ => (2, INTERPRETED[rng.below(INTERPRETED.len())]),
            };
            let mut entries = body_entries(rng, version, kind, keys);
            let bad = match key {
                5 => Value::Bytes(rng.bytes(8)),
                6 if n % 2 == 0 => {
                    let length = 7 + 2 * rng.below(2);
                    Value::Bytes(rng.bytes(length))
                }
                6 => Value::Uint(rng.next()),
                0 => Value::Bytes(vec![1]),
                _ => swap_type(&entries[key as usize].1),
            };
            entries.retain(|(k, _)| *k != key);
            let entries = with_entry(entries, key, bad);
            cases.push(case(
                format!("other-bad-{key}-{n}"),
                &encoded(&entries),
                unreadable(Unreadable::BadField(key)),
            ));
        }
    }
}

/// Bodies that decode although a later layer may refuse them (FORMAT.md section 4, "Left to the
/// layers above").
fn beyond_the_decoder_cases(rng: &mut Rng, keys: &[Vec<u8>], cases: &mut Vec<Json>) {
    for n in 0..3 {
        let mut entries = body_entries(rng, 1, SAME_PERSON, keys);
        let first = place(&mut entries, 8, &[]).clone();
        *place(&mut entries, 9, &[]) = first;
        cases.push(case(
            format!("same-person-one-player-twice-{n}"),
            &encoded(&entries),
            readable(content_name(SAME_PERSON), &entries),
        ));

        let mut entries = body_entries(rng, 1, MATCH, keys);
        let player = id(rng);
        *place(&mut entries, 8, &[]) = Value::Array(vec![
            Value::Array(vec![player.clone()]),
            Value::Array(vec![id(rng), player]),
        ]);
        cases.push(case(
            format!("match-player-on-both-sides-{n}"),
            &encoded(&entries),
            readable(content_name(MATCH), &entries),
        ));

        for (kind, key, name) in [
            (SCORE, 11, "score-replaces"),
            (RESULT, 10, "result-supersedes"),
        ] {
            let mut entries = body_entries(rng, 1, kind, keys);
            let repeated = id(rng);
            *place(&mut entries, key, &[]) = Value::Array(vec![repeated.clone(), repeated]);
            cases.push(case(
                format!("{name}-repeated-id-{n}"),
                &encoded(&entries),
                readable(content_name(kind), &entries),
            ));
        }

        let entries = full_entries(rng, GRANT, keys);
        cases.push(case(
            format!("grant-leaver-and-same-as-{n}"),
            &encoded(&entries),
            readable(content_name(GRANT), &entries),
        ));
    }
}

/// More `hello` bodies, so building one (tests/hello.rs) is checked on every edge: both key
/// parities, every environment number the generator uses, no clock, the smallest and largest
/// clock, and a clock on each side of every boundary where its CBOR head grows. Then environments
/// on each side of those boundaries and of 2^53, up to the largest, each with no clock, clock 0,
/// and clocks past 2^53 that a JS number or an f64 cannot hold exactly. Then each value at a CBOR
/// head boundary in at least 20 bodies. Added after every other case, so none of those changed;
/// each group after the one before, for the same reason.
fn hello_cases(rng: &mut Rng, keys: &[Vec<u8>], cases: &mut Vec<Json>) {
    let parity =
        |first: u8| -> Vec<&Vec<u8>> { keys.iter().filter(|key| key[0] == first).collect() };
    let by_parity = [parity(0x02), parity(0x03)];
    let ordinary = 1_700_000_000_000 + rng.next() % 100_000_000_000;
    let clocks = [None, Some(0), Some(u64::MAX), Some(ordinary)];
    let boundaries = [
        23,
        24,
        255,
        256,
        65_535,
        65_536,
        4_294_967_295,
        4_294_967_296,
    ];
    let mut plans: Vec<(u64, Option<u64>)> = Vec::new();
    for environment in [1, 2, 3, 7] {
        for clock in clocks {
            plans.push((environment, clock));
        }
    }
    for (n, clock) in boundaries.into_iter().enumerate() {
        plans.push(([1, 2, 3, 7][n % 4], Some(clock)));
    }
    let large_environments = [
        0,
        24,
        255,
        256,
        65_536,
        4_294_967_295,
        4_294_967_296,
        (1 << 53) - 1,
        1 << 53,
        u64::MAX - 1,
        u64::MAX,
    ];
    for environment in large_environments {
        for clock in [None, Some(0), Some((1 << 53) + 1), Some(u64::MAX - 1)] {
            plans.push((environment, clock));
        }
    }
    // Each value at a boundary where a CBOR head grows, as the environment and as the clock, in
    // enough bodies that a writer wrong at that one value is caught at least 20 times.
    for value in boundaries {
        for clock in [
            None,
            Some(0),
            Some(value),
            Some((1 << 53) + 1),
            Some(u64::MAX),
        ] {
            plans.push((value, clock));
        }
        for environment in [0, 1, 2, 3, 7] {
            plans.push((environment, Some(value)));
        }
    }
    let mut n = 0;
    for (environment, clock) in plans {
        for signers in &by_parity {
            let mut entries = vec![
                (0, Value::Uint(1)),
                (1, Value::Uint(HELLO)),
                (2, Value::Uint(environment)),
                (3, Value::Bytes(signers[rng.below(signers.len())].clone())),
                (4, Value::Bytes(rng.bytes(8))),
            ];
            if let Some(clock) = clock {
                entries.push((5, Value::Uint(clock)));
            }
            cases.push(case(
                format!("hello-{n}"),
                &encoded(&entries),
                readable(content_name(HELLO), &entries),
            ));
            n += 1;
        }
    }
}

/// Grants with and without an account that leaves, on each side; a handover whose account that
/// leaves is named by the receiver's player; and `suspend` and `reinstate` naming the staff
/// member's own account or giving reason 0. Each still names the account the reading says.
fn reading_edge_cases(rng: &mut Rng, keys: &[Vec<u8>], cases: &mut Vec<Json>) {
    for n in 0..FLOOR {
        for side in [1, 2] {
            for (name, leaver) in [("handover", true), ("not-handover", false)] {
                let mut entries = body_entries(rng, 1, GRANT, keys);
                *place(&mut entries, 9, &[]) = Value::Uint(side);
                let Value::Map(subject) = place(&mut entries, 8, &[]) else {
                    unreachable!("a grant subject is a map")
                };
                subject.retain(|(key, _)| *key != 2);
                if leaver {
                    subject.insert(2, (2, id(rng)));
                }
                cases.push(case(
                    format!("grant-{name}-side-{side}-{n}"),
                    &encoded(&entries),
                    readable(content_name(GRANT), &entries),
                ));
            }
        }

        let mut entries = body_entries(rng, 1, GRANT, keys);
        let Value::Map(subject) = place(&mut entries, 8, &[]) else {
            unreachable!("a grant subject is a map")
        };
        subject.retain(|(key, _)| *key != 2);
        let receiver = subject[1].1.clone();
        subject.insert(2, (2, receiver));
        cases.push(case(
            format!("grant-leaver-is-receiver-{n}"),
            &encoded(&entries),
            readable(content_name(GRANT), &entries),
        ));

        for kind in [SUSPEND, REINSTATE] {
            let mut entries = body_entries(rng, 1, kind, keys);
            let target = place(&mut entries, 8, &[]).clone();
            *place(&mut entries, 9, &[]) = target;
            cases.push(case(
                format!("kind-{kind}-staff-is-target-{n}"),
                &encoded(&entries),
                readable(content_name(kind), &entries),
            ));

            let mut entries = body_entries(rng, 1, kind, keys);
            *place(&mut entries, 10, &[]) = Value::Uint(0);
            cases.push(case(
                format!("kind-{kind}-reason-0-{n}"),
                &encoded(&entries),
                readable(content_name(kind), &entries),
            ));
        }
    }
}

fn build() -> Json {
    let keys = keys();
    let mut rng = Rng(2026);
    let mut cases = Vec::new();
    let all_kinds: Vec<u64> = INTERPRETED
        .iter()
        .chain(&NOT_INTERPRETED)
        .copied()
        .collect();
    for &kind in &all_kinds {
        for n in 0..24 {
            let entries = body_entries(&mut rng, 1, kind, &keys);
            let name = if INTERPRETED.contains(&kind) {
                content_name(kind)
            } else {
                "other"
            };
            cases.push(case(
                format!("kind-{kind}-{n}"),
                &encoded(&entries),
                readable(name, &entries),
            ));
        }
    }
    for n in 0..24 {
        let kind = [0, 9, 12, 15, 27, 31, 64, 200, 1000, u64::MAX][rng.below(10)];
        let entries = body_entries(&mut rng, 1, kind, &keys);
        cases.push(case(
            format!("unknown-kind-{n}"),
            &encoded(&entries),
            readable("other", &entries),
        ));
    }
    for n in 0..24 {
        let kind = all_kinds[rng.below(all_kinds.len())];
        let entries = body_entries(&mut rng, 2, kind, &keys);
        cases.push(case(
            format!("format-version-2-{n}"),
            &encoded(&entries),
            readable("other", &entries),
        ));
    }
    for &kind in &INTERPRETED {
        for n in 0..3 {
            let entries = body_entries(&mut rng, 1, kind, &keys);
            let required: Vec<u64> = entries
                .iter()
                .map(|(key, _)| *key)
                .filter(|key| *key != 5 && !(kind == CLOSE_MATCH && *key == 9))
                .collect();
            let missing = required[rng.below(required.len())];
            let without: Vec<_> = entries
                .iter()
                .filter(|(key, _)| *key != missing)
                .cloned()
                .collect();
            cases.push(case(
                format!("kind-{kind}-missing-{missing}-{n}"),
                &encoded(&without),
                unreadable(Unreadable::MissingField(missing)),
            ));

            let entries = body_entries(&mut rng, 1, kind, &keys);
            let at = rng.below(entries.len());
            let mut bad = entries.clone();
            bad[at].1 = match bad[at].1 {
                Value::Uint(_) => Value::Bytes(vec![]),
                _ => Value::Uint(0),
            };
            cases.push(case(
                format!("kind-{kind}-bad-{}-{n}", bad[at].0),
                &encoded(&bad),
                unreadable(Unreadable::BadField(bad[at].0)),
            ));

            let mut extra = body_entries(&mut rng, 1, kind, &keys);
            let key = last_key(kind) + 1;
            extra.push((key, Value::Uint(0)));
            cases.push(case(
                format!("kind-{kind}-extra-{key}-{n}"),
                &encoded(&extra),
                unreadable(Unreadable::UnexpectedField(key)),
            ));
        }
        if !carries_stamp(kind) {
            let mut stamped = body_entries(&mut rng, 1, kind, &keys);
            let at = stamped
                .iter()
                .position(|(key, _)| *key > 6)
                .unwrap_or(stamped.len());
            stamped.insert(at, (6, Value::Bytes(rng.bytes(8))));
            cases.push(case(
                format!("kind-{kind}-stamp-not-allowed"),
                &encoded(&stamped),
                unreadable(Unreadable::UnexpectedField(6)),
            ));
        }
    }
    for n in 0..24 {
        let value = [
            Value::Uint(rng.next()),
            Value::Bytes(rng.bytes(5)),
            Value::Array(vec![Value::Uint(0)]),
        ][rng.below(3)]
        .clone();
        cases.push(case(
            format!("not-a-map-{n}"),
            &cbor::encode(&value),
            unreadable(Unreadable::NotARecord),
        ));
    }
    for n in 0..24 {
        let kind = INTERPRETED[rng.below(INTERPRETED.len())];
        let body = encoded(&body_entries(&mut rng, 1, kind, &keys));
        // Key 0 is the byte after the map head; written as 0x18 0x00 it is one byte too long.
        let longer = [&body[..1], &[0x18, 0x00], &body[2..]].concat();
        cases.push(case(
            format!("not-shortest-{n}"),
            &longer,
            unreadable(Unreadable::Cbor(CborError::NotShortest)),
        ));
    }
    for n in 0..12 {
        let kind = INTERPRETED[rng.below(INTERPRETED.len())];
        let mut body = encoded(&body_entries(&mut rng, 1, kind, &keys));
        body.push(0x00);
        cases.push(case(
            format!("trailing-byte-{n}"),
            &body,
            unreadable(Unreadable::Cbor(CborError::TrailingBytes)),
        ));
        let mut body = encoded(&body_entries(&mut rng, 1, kind, &keys));
        body.truncate(body.len() - 1 - rng.below(5));
        cases.push(case(
            format!("truncated-{n}"),
            &body,
            unreadable(Unreadable::Cbor(CborError::Truncated)),
        ));
    }
    for n in 0..24 {
        let body = match_body_of_length(LIMIT + 1 + rng.below(40));
        cases.push(case(
            format!("over-the-limit-{n}"),
            &body,
            unreadable(Unreadable::TooLarge),
        ));
    }
    every_field_cases(&mut rng, &keys, &mut cases);
    beyond_the_decoder_cases(&mut rng, &keys, &mut cases);
    reading_edge_cases(&mut rng, &keys, &mut cases);
    hello_cases(&mut rng, &keys, &mut cases);
    json!({
        "about": "Record bodies and how each decodes (core/FORMAT.md section 4). Written by \
                  core/tests/records.rs from plain CBOR values; the expected result of each case \
                  comes from how it was built, and a body that decodes also states its reading (section 4, \
                  \"Reading\"). Hex is lower case.",
        "cases": cases,
    })
}

fn rendered() -> String {
    let mut text = serde_json::to_string_pretty(&build()).unwrap();
    text.push('\n');
    text
}

/// A decoded body's fields keyed by their numbers: the layout written out a second time.
fn fields_by_key(body: &Body) -> Json {
    let id = |bytes: &[u8]| Value::Bytes(bytes.to_vec());
    let subject = |subject: &record::Subject| {
        Value::Array(vec![
            id(subject.match_id.as_bytes()),
            Value::Array(subject.seen.iter().map(|tag| id(tag.as_bytes())).collect()),
            Value::Bytes(subject.content.clone()),
        ])
    };
    let record_ids = |list: &[fortymm_core::RecordId]| {
        Value::Array(list.iter().map(|record| id(record.as_bytes())).collect())
    };
    let header = &body.header;
    let mut entries = vec![
        (0, Value::Uint(header.format_version)),
        (1, Value::Uint(header.kind)),
        (2, Value::Uint(header.environment.0)),
        (3, id(header.signer.as_bytes())),
        (4, id(&header.random)),
    ];
    if let Some(clock) = header.clock {
        entries.push((5, Value::Uint(clock.unix_millis())));
    }
    if let Some(stamp) = header.stamp {
        entries.push((6, id(&stamp.0)));
    }
    let staff = |staff: &record::StaffFields| {
        vec![
            (8, id(staff.target.as_bytes())),
            (9, id(staff.staff.as_bytes())),
            (10, Value::Uint(staff.reason)),
        ]
    };
    entries.extend(match &body.content {
        Content::Hello | Content::Player => vec![],
        Content::Match { sides, terms } => vec![
            (
                8,
                Value::Array(
                    sides
                        .iter()
                        .map(|side| Value::Array(side.iter().map(|p| id(p.as_bytes())).collect()))
                        .collect(),
                ),
            ),
            (9, Value::Bytes(terms.clone())),
        ],
        Content::Score {
            match_id,
            slot,
            value,
            replaces,
        } => vec![
            (8, id(match_id.as_bytes())),
            (9, Value::Uint(*slot)),
            (10, Value::Bytes(value.clone())),
            (11, record_ids(replaces)),
        ],
        Content::Result {
            subject: s,
            player,
            supersedes,
        } => vec![
            (8, subject(s)),
            (9, id(player.as_bytes())),
            (10, record_ids(supersedes)),
        ],
        Content::Ruling { subject: s } => vec![(8, subject(s))],
        Content::CloseMatch { match_id, official } => {
            let mut fields = vec![(8, id(match_id.as_bytes()))];
            fields.extend(official.map(|tag| (9, id(tag.as_bytes()))));
            fields
        }
        Content::Grant { subject: s, side } => {
            let mut inner = vec![(0, id(s.player.as_bytes())), (1, id(s.receiver.as_bytes()))];
            inner.extend(s.leaver.map(|p| (2, id(p.as_bytes()))));
            inner.extend(s.same_as.map(|p| (3, id(p.as_bytes()))));
            inner.push((4, id(&s.random)));
            let side = match side {
                record::GrantSide::Giving => 1,
                record::GrantSide::Receiving => 2,
            };
            vec![(8, Value::Map(inner)), (9, Value::Uint(side))]
        }
        Content::SamePerson { first, second } => {
            vec![(8, id(first.as_bytes())), (9, id(second.as_bytes()))]
        }
        Content::Release { player } => vec![(8, id(player.as_bytes()))],
        Content::Revoke { key } => vec![(8, id(key.as_bytes()))],
        Content::Suspend(fields) | Content::Reinstate(fields) | Content::ClearName(fields) => {
            staff(fields)
        }
        Content::Other(rest) => rest.clone(),
    });
    raw(&Value::Map(entries))
}

fn name_of(content: &Content) -> &'static str {
    match content {
        Content::Hello => "hello",
        Content::Player => "player",
        Content::Match { .. } => "match",
        Content::Score { .. } => "score",
        Content::Result { .. } => "result",
        Content::Ruling { .. } => "ruling",
        Content::CloseMatch { .. } => "close-match",
        Content::Grant { .. } => "grant",
        Content::SamePerson { .. } => "same-person",
        Content::Release { .. } => "release",
        Content::Revoke { .. } => "revoke",
        Content::Suspend(_) => "suspend",
        Content::Reinstate(_) => "reinstate",
        Content::ClearName(_) => "clear-name",
        Content::Other(_) => "other",
    }
}

fn outcome(result: Result<Body, Unreadable>) -> Json {
    match result {
        Ok(body) => json!({"content": name_of(&body.content), "fields": fields_by_key(&body)}),
        Err(reason) => unreadable(reason),
    }
}

/// The second reader: `ciborium-ll` reads the heads, and nothing here checks that they are
/// shortest or that keys ascend. `None` when the bytes are not one whole value of these types.
fn second_reader(bytes: &[u8]) -> Option<Value> {
    fn item(decoder: &mut Decoder<&[u8]>, depth: usize) -> Option<Value> {
        if depth > 32 {
            return None;
        }
        Some(match decoder.pull().ok()? {
            CborHeader::Positive(n) => Value::Uint(n),
            CborHeader::Bytes(Some(length)) => {
                let mut bytes = vec![0; length];
                ciborium_io::Read::read_exact(decoder, &mut bytes).ok()?;
                Value::Bytes(bytes)
            }
            CborHeader::Array(Some(count)) => Value::Array(
                (0..count)
                    .map(|_| item(decoder, depth + 1))
                    .collect::<Option<_>>()?,
            ),
            CborHeader::Map(Some(count)) => Value::Map(
                (0..count)
                    .map(|_| match decoder.pull().ok()? {
                        CborHeader::Positive(key) => Some((key, item(decoder, depth + 1)?)),
                        _ => None,
                    })
                    .collect::<Option<_>>()?,
            ),
            _ => return None,
        })
    }
    if bytes.len() > 1 << 20 {
        return None;
    }
    let mut decoder = Decoder::from(bytes);
    let value = item(&mut decoder, 0)?;
    (decoder.offset() == bytes.len()).then_some(value)
}

fn file_cases() -> Vec<(String, Vec<u8>, Json)> {
    let file: Json =
        serde_json::from_str(&std::fs::read_to_string(PATH).expect("vectors/records.json exists"))
            .unwrap();
    file["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| {
            (
                case["name"].as_str().unwrap().to_string(),
                unhex(case["body"].as_str().unwrap()),
                case["expected"].clone(),
            )
        })
        .collect()
}

/// How many cases `decode` gets wrong.
fn disagreements(decode: impl Fn(&[u8]) -> Json) -> usize {
    disagreements_among(&file_cases(), "", decode)
}

/// How many of the cases whose name contains `part` `decode` gets wrong.
fn disagreements_among(
    cases: &[(String, Vec<u8>, Json)],
    part: &str,
    decode: impl Fn(&[u8]) -> Json,
) -> usize {
    cases
        .iter()
        .filter(|(name, body, expected)| name.contains(part) && decode(body) != *expected)
        .count()
}

/// The kind number in a body, read by the second reader.
fn kind_in(body: &[u8]) -> Option<u64> {
    match second_reader(body)? {
        Value::Map(entries) => entries.into_iter().find_map(|(key, value)| match value {
            Value::Uint(kind) if key == 1 => Some(kind),
            _ => None,
        }),
        _ => None,
    }
}

/// Whether a refused body counts as this kind's, for a wrong version that changes the reason for
/// one kind and key. A body refused at key 1 has no readable kind number, so it counts for every
/// kind.
fn is_of(body: &[u8], kind: u64, key: u64) -> bool {
    key == 1 || kind_in(body) == Some(kind)
}

/// What a decoder that reads this version as version 1 would give: the body decoded with key 0
/// set to 1, then key 0 put back in what it reports.
fn read_as_version_1(body: &[u8], version: u64) -> Json {
    let mut result = decode_again(body, |entries| entries[0].1 = Value::Uint(1))
        .unwrap_or_else(|| outcome(record::decode(body)));
    if let Some(fields) = result.get_mut("fields") {
        fields["0"] = json!(version);
    }
    result
}

/// The decoder with a body put back through the second reader and re-encoded, as a lax decoder
/// would.
fn decode_again(bytes: &[u8], change: impl Fn(&mut Vec<(u64, Value)>)) -> Option<Json> {
    let Some(Value::Map(mut entries)) = second_reader(bytes) else {
        return None;
    };
    change(&mut entries);
    Some(outcome(record::decode(&encoded(&entries))))
}

#[test]
fn records_file_matches() {
    let expected = std::fs::read_to_string(PATH).expect("vectors/records.json exists");
    assert!(
        expected == rendered(),
        "vectors/records.json differs from what the generator produces. Before the first release, \
         regenerate it: ./bin/mise run core:test -- --test records -- --ignored regenerate"
    );
}

#[test]
#[ignore = "writes vectors/records.json"]
fn regenerate() {
    std::fs::write(PATH, rendered()).unwrap();
}

#[test]
fn every_case_decodes_as_the_file_says() {
    let wrong: Vec<String> = file_cases()
        .into_iter()
        .filter(|(_, body, expected)| outcome(record::decode(body)) != *expected)
        .map(|(name, _, _)| name)
        .collect();
    assert_eq!(wrong, Vec::<String>::new());
}

#[test]
fn the_second_reader_reads_the_same_fields_from_every_readable_case() {
    let wrong: Vec<String> = file_cases()
        .into_iter()
        .filter_map(|(name, body, _)| {
            let decoded = record::decode(&body).ok()?;
            let second = second_reader(&body).map(|value| raw(&value));
            (second != Some(fields_by_key(&decoded))).then_some(name)
        })
        .collect();
    assert_eq!(wrong, Vec::<String>::new());
}

#[test]
fn a_body_of_exactly_the_limit_decodes() {
    assert!(record::decode(&match_body_of_length(LIMIT)).is_ok());
}

#[test]
fn a_body_one_byte_over_the_limit_is_too_large() {
    assert_eq!(
        record::decode(&match_body_of_length(LIMIT + 1)).err(),
        Some(Unreadable::TooLarge)
    );
}

#[test]
fn every_known_kind_number_is_in_the_cases_at_least_the_floor() {
    let mut counts: BTreeMap<u64, usize> = Kind::ALL.iter().map(|k| (k.number(), 0)).collect();
    for (_, body, expected) in file_cases() {
        if expected.get("content").is_some()
            && let Ok(decoded) = record::decode(&body)
            && decoded.header.format_version == 1
            && let Some(count) = counts.get_mut(&decoded.header.kind)
        {
            *count += 1;
        }
    }
    let short: Vec<_> = counts.into_iter().filter(|(_, n)| *n < FLOOR).collect();
    assert_eq!(short, vec![]);
}

#[test]
fn unknown_kinds_and_other_format_versions_are_in_the_cases_at_least_the_floor() {
    let mut counts = BTreeMap::from([
        ("unknown kind", 0),
        ("version 0", 0),
        ("version 2", 0),
        ("version above 2", 0),
    ]);
    for (_, body, _) in file_cases() {
        if let Ok(decoded) = record::decode(&body) {
            let group = match decoded.header.format_version {
                0 => "version 0",
                1 if Kind::from_number(decoded.header.kind).is_none() => "unknown kind",
                1 => continue,
                2 => "version 2",
                _ => "version above 2",
            };
            *counts.get_mut(group).unwrap() += 1;
        }
    }
    let short: Vec<_> = counts.into_iter().filter(|(_, n)| *n < FLOOR).collect();
    assert_eq!(short, vec![]);
}

#[test]
fn every_refusal_reason_is_in_the_cases_at_least_the_floor() {
    let reasons = [
        "Cbor",
        "TooLarge",
        "NotARecord",
        "MissingField",
        "UnexpectedField",
        "BadField",
    ];
    let cases = file_cases();
    let short: Vec<(&str, usize)> = reasons
        .iter()
        .map(|reason| {
            let count = cases
                .iter()
                .filter(|(_, _, expected)| {
                    expected["unreadable"]
                        .as_str()
                        .is_some_and(|text| text.starts_with(reason))
                })
                .count();
            (*reason, count)
        })
        .filter(|(_, count)| *count < FLOOR)
        .collect();
    assert_eq!(short, vec![]);
}

#[test]
fn the_cases_catch_reading_an_unknown_kind_as_an_error() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Ok(decoded) if Kind::from_number(decoded.header.kind).is_none() => {
            unreadable(Unreadable::BadField(1))
        }
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_reading_format_version_2_as_an_error() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Ok(decoded) if decoded.header.format_version != 1 => unreadable(Unreadable::BadField(0)),
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_accepting_a_body_that_is_not_canonical() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::Cbor(CborError::NotShortest)) => {
            decode_again(body, |_| {}).unwrap_or_else(|| outcome(record::decode(body)))
        }
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_accepting_an_extra_key_on_a_known_kind() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::UnexpectedField(key)) if key >= 8 => {
            decode_again(body, |entries| entries.retain(|(k, _)| *k != key))
                .unwrap_or_else(|| outcome(record::decode(body)))
        }
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_accepting_a_body_over_the_limit() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::TooLarge) => json!({"content": "accepted over the limit"}),
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

const STAMPED: [u64; 7] = [
    GRANT,
    SAME_PERSON,
    RELEASE,
    REVOKE,
    SUSPEND,
    REINSTATE,
    CLEAR_NAME,
];

#[test]
fn the_cases_catch_any_stamped_kind_going_without_its_stamp() {
    let cases = file_cases();
    let uncaught: Vec<u64> = STAMPED
        .into_iter()
        .chain(NOT_INTERPRETED)
        .filter(|&kind| {
            let wrong = |body: &[u8]| match record::decode(body) {
                Err(Unreadable::MissingField(6)) if kind_in(body) == Some(kind) => {
                    decode_again(body, |entries| {
                        entries.push((6, Value::Bytes(vec![0; 8])));
                        entries.sort_by_key(|(key, _)| *key);
                    })
                    .unwrap_or_else(|| outcome(record::decode(body)))
                }
                result => outcome(result),
            };
            disagreements_among(&cases, "", wrong) < FLOOR
        })
        .collect();
    assert_eq!(uncaught, Vec::<u64>::new());
}

#[test]
fn the_cases_catch_calling_a_missing_stamp_malformed() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::MissingField(6)) => unreadable(Unreadable::BadField(6)),
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_calling_an_unwanted_stamp_malformed() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::UnexpectedField(6)) => unreadable(Unreadable::BadField(6)),
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_reading_format_version_0_as_version_1() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Ok(decoded) if decoded.header.format_version == 0 => read_as_version_1(body, 0),
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_reading_a_format_version_above_2_as_version_1() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Ok(decoded) if decoded.header.format_version > 2 => {
            read_as_version_1(body, decoded.header.format_version)
        }
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_reporting_any_malformed_field_under_another_key() {
    let cases = file_cases();
    let uncaught: Vec<(u64, u64)> = INTERPRETED
        .iter()
        .flat_map(|&kind| every_key(kind).into_iter().map(move |key| (kind, key)))
        .filter(|&(kind, key)| {
            let wrong = |body: &[u8]| match record::decode(body) {
                Err(Unreadable::BadField(k)) if k == key && is_of(body, kind, key) => {
                    unreadable(Unreadable::BadField(key + 100))
                }
                result => outcome(result),
            };
            disagreements_among(&cases, "", wrong) == 0
        })
        .collect();
    assert_eq!(uncaught, vec![]);
}

#[test]
fn the_cases_catch_reporting_any_missing_field_under_another_key() {
    let cases = file_cases();
    let uncaught: Vec<(u64, u64)> = INTERPRETED
        .iter()
        .flat_map(|&kind| required_keys(kind).into_iter().map(move |key| (kind, key)))
        .filter(|&(kind, key)| {
            let wrong = |body: &[u8]| match record::decode(body) {
                Err(Unreadable::MissingField(k)) if k == key && is_of(body, kind, key) => {
                    unreadable(Unreadable::MissingField(key + 100))
                }
                result => outcome(result),
            };
            disagreements_among(&cases, "", wrong) == 0
        })
        .collect();
    assert_eq!(uncaught, vec![]);
}

/// A decoder that leaves a malformed field to the re-encode check.
fn leaves_bad_fields_to_the_re_encode_check(body: &[u8]) -> Json {
    match record::decode(body) {
        Err(Unreadable::BadField(_)) => unreadable(Unreadable::NotCanonical),
        result => outcome(result),
    }
}

#[test]
fn the_cases_catch_leaving_a_wrong_length_anywhere_to_the_re_encode_check() {
    let cases = file_cases();
    let uncaught: Vec<String> = INTERPRETED
        .iter()
        .flat_map(|&kind| {
            fixed_places(kind).into_iter().map(move |(key, steps, _)| {
                format!("kind-{kind}-length-{key}{}-", path_name(&steps))
            })
        })
        .filter(|part| {
            disagreements_among(&cases, part, leaves_bad_fields_to_the_re_encode_check) < 2
        })
        .collect();
    assert_eq!(uncaught, Vec::<String>::new());
}

#[test]
fn the_cases_catch_leaving_a_wrong_type_inside_any_field_to_the_re_encode_check() {
    let cases = file_cases();
    let uncaught: Vec<String> = INTERPRETED
        .iter()
        .flat_map(|&kind| {
            nested_places(kind).into_iter().map(move |(key, steps)| {
                format!("kind-{kind}-nested-type-{key}{}", path_name(&steps))
            })
        })
        .filter(|part| {
            disagreements_among(&cases, part, leaves_bad_fields_to_the_re_encode_check) == 0
        })
        .collect();
    assert_eq!(uncaught, Vec::<String>::new());
}

#[test]
fn the_cases_catch_checking_the_stamp_after_the_kind_s_fields() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::MissingField(6)) => decode_again(body, |entries| {
            entries.push((6, Value::Bytes(vec![0; 8])));
            entries.sort_by_key(|(key, _)| *key);
        })
        .unwrap_or_else(|| outcome(record::decode(body))),
        Err(Unreadable::UnexpectedField(6)) => {
            decode_again(body, |entries| entries.retain(|(key, _)| *key != 6))
                .unwrap_or_else(|| outcome(record::decode(body)))
        }
        result => outcome(result),
    };
    let cases = file_cases();
    let caught = disagreements_among(&cases, "stamp-missing-and-", wrong)
        + disagreements_among(&cases, "stamp-not-allowed-and-", wrong);
    assert!(caught >= FLOOR);
}

#[test]
fn the_cases_catch_reading_a_match_s_terms_before_checking_its_sides() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::BadField(8)) => decode_again(body, |entries| {
            if let Some((_, sides)) = entries.iter_mut().find(|(key, _)| *key == 8) {
                *sides = Value::Array(vec![Value::Array(vec![Value::Bytes(vec![1; 32])]); 2]);
            }
        })
        .unwrap_or_else(|| outcome(record::decode(body))),
        result => outcome(result),
    };
    assert!(disagreements_among(&file_cases(), "both-sides-empty-and-terms", wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_reading_a_body_before_checking_its_length() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::TooLarge) => match cbor::decode(body) {
            Err(error) => unreadable(Unreadable::Cbor(error)),
            Ok(Value::Map(_)) => unreadable(Unreadable::TooLarge),
            Ok(_) => unreadable(Unreadable::NotARecord),
        },
        result => outcome(result),
    };
    assert!(disagreements_among(&file_cases(), "over-the-limit-not-a-record", wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_skipping_the_clock_check_on_a_body_read_as_other() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::BadField(5)) => json!({"content": "other"}),
        result => outcome(result),
    };
    assert!(disagreements_among(&file_cases(), "other-bad-5-", wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_skipping_the_stamp_check_on_a_body_read_as_other() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::BadField(6)) => json!({"content": "other"}),
        result => outcome(result),
    };
    assert!(disagreements_among(&file_cases(), "other-bad-6-", wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_reading_any_other_grant_side_as_receiving() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::BadField(9)) => decode_again(body, |entries| {
            entries.retain(|(key, _)| *key != 9);
            entries.push((9, Value::Uint(2)));
        })
        .unwrap_or_else(|| outcome(record::decode(body))),
        result => outcome(result),
    };
    assert!(disagreements_among(&file_cases(), "grant-side-", wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_accepting_a_match_with_both_sides_empty() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::BadField(8)) => json!({"content": "match"}),
        result => outcome(result),
    };
    assert!(disagreements_among(&file_cases(), "both-sides-empty", wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_calling_a_match_with_both_sides_empty_missing_its_sides() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::BadField(8)) => unreadable(Unreadable::MissingField(8)),
        result => outcome(result),
    };
    assert!(disagreements_among(&file_cases(), "both-sides-empty", wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_accepting_an_extra_key_in_a_grant_subject() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::BadField(8)) => decode_again(body, |entries| {
            if let Some((_, Value::Map(subject))) = entries.iter_mut().find(|(key, _)| *key == 8) {
                subject.retain(|(key, _)| *key <= 4);
            }
        })
        .unwrap_or_else(|| outcome(record::decode(body))),
        result => outcome(result),
    };
    assert!(disagreements_among(&file_cases(), "grant-subject-extra", wrong) >= FLOOR);
}

#[test]
fn the_cases_catch_naming_a_grant_subject_s_missing_key_in_place_of_the_subject() {
    let cases = file_cases();
    let uncaught: Vec<u64> = [0, 1, 4]
        .into_iter()
        .filter(|&inner| {
            let wrong = |body: &[u8]| match record::decode(body) {
                Err(Unreadable::BadField(8)) => unreadable(Unreadable::MissingField(inner)),
                result => outcome(result),
            };
            let part = format!("grant-subject-missing-{inner}-");
            disagreements_among(&cases, &part, wrong) < 8
        })
        .collect();
    assert_eq!(uncaught, Vec::<u64>::new());
}

#[test]
fn the_cases_catch_the_earlier_core_s_reason_for_a_stray_key_7() {
    let wrong = |body: &[u8]| match record::decode(body) {
        Err(Unreadable::UnexpectedField(7))
            if kind_in(body)
                .is_some_and(|kind| INTERPRETED.contains(&kind) && last_key(kind) >= 8) =>
        {
            unreadable(Unreadable::MissingField(8))
        }
        result => outcome(result),
    };
    assert!(disagreements(wrong) >= FLOOR);
}

fn earlier() -> Json {
    serde_json::from_str(
        &std::fs::read_to_string(EARLIER).expect("vectors/earlier-core.json exists"),
    )
    .unwrap()
}

/// What the earlier core's vector file states about a body, in its own field names.
fn earlier_fields(body: &Body) -> BTreeMap<&'static str, Json> {
    let header = &body.header;
    let kind = Kind::from_number(header.kind);
    let mut fields = BTreeMap::from([
        ("format_version", json!(header.format_version)),
        ("kind", json!(header.kind)),
        ("kind_name", json!(kind.map(Kind::name))),
        ("environment", json!(header.environment.0)),
        ("signer", json!(hex(header.signer.as_bytes()))),
        ("random", json!(hex(&header.random))),
        ("clock", json!(header.clock.map(|c| c.unix_millis()))),
        (
            "interpreted",
            json!(!matches!(body.content, Content::Other(_))),
        ),
    ]);
    match &body.content {
        Content::Match { sides, terms } => {
            let sides: Vec<Vec<String>> = sides
                .iter()
                .map(|side| side.iter().map(|p| hex(p.as_bytes())).collect())
                .collect();
            fields.insert("sides", json!(sides));
            fields.insert("terms", json!(hex(terms)));
        }
        Content::Score {
            match_id,
            slot,
            value,
            replaces,
        } => {
            fields.insert("scored_match", json!(hex(match_id.as_bytes())));
            fields.insert("slot", json!(slot));
            fields.insert("value", json!(hex(value)));
            let replaces: Vec<String> = replaces.iter().map(|r| hex(r.as_bytes())).collect();
            fields.insert("replaces", json!(replaces));
        }
        Content::Result { subject, .. } | Content::Ruling { subject } => {
            let value = Value::Array(vec![
                Value::Bytes(subject.match_id.as_bytes().to_vec()),
                Value::Array(
                    subject
                        .seen
                        .iter()
                        .map(|tag| Value::Bytes(tag.as_bytes().to_vec()))
                        .collect(),
                ),
                Value::Bytes(subject.content.clone()),
            ]);
            fields.insert("subject", json!(hex(&cbor::encode(&value))));
        }
        _ => {}
    }
    fields
}

const EARLIER_SECTIONS: [&str; 3] = ["records", "made_records", "made_hellos"];

#[test]
fn every_earlier_core_body_decodes_to_what_its_file_states() {
    let file = earlier();
    let mut wrong = Vec::new();
    for section in EARLIER_SECTIONS {
        for entry in file[section].as_array().unwrap() {
            let name = format!("{section}/{}", entry["name"].as_str().unwrap());
            let Ok(body) = record::decode(&unhex(entry["body"].as_str().unwrap())) else {
                wrong.push(format!("{name}: does not decode"));
                continue;
            };
            for (field, value) in earlier_fields(&body) {
                if let Some(stated) = entry.get(field)
                    && *stated != value
                {
                    wrong.push(format!("{name}: {field}"));
                }
            }
        }
    }
    assert_eq!(wrong, Vec::<String>::new());
}

#[test]
fn the_second_reader_reads_the_same_fields_from_every_earlier_core_body() {
    let file = earlier();
    let wrong: Vec<String> = EARLIER_SECTIONS
        .iter()
        .flat_map(|section| file[section].as_array().unwrap().clone())
        .filter_map(|entry| {
            let body = unhex(entry["body"].as_str().unwrap());
            let decoded = record::decode(&body).ok()?;
            let second = second_reader(&body).map(|value| raw(&value));
            (second != Some(fields_by_key(&decoded))).then(|| entry["name"].to_string())
        })
        .collect();
    assert_eq!(wrong, Vec::<String>::new());
}

/// The earlier core's invalid records whose fault is in the body, each with the reason the
/// earlier core gives. Its vector file states no reasons, so these come from running the earlier
/// core's `Record::from_parts` on each body. The other four are faults in the signature or the
/// standalone form, which this slice does not read. This decoder's reasons differ from the
/// earlier core's only for a stray key below a wanted one (FORMAT.md section 4), and none of the
/// twelve is that.
const EARLIER_BODY_FAULTS: [(&str, Unreadable); 12] = [
    (
        "integer-not-shortest",
        Unreadable::Cbor(CborError::NotShortest),
    ),
    (
        "trailing-byte-in-body",
        Unreadable::Cbor(CborError::TrailingBytes),
    ),
    ("signer-not-compressed", Unreadable::BadField(3)),
    ("random-value-missing", Unreadable::MissingField(4)),
    ("random-value-wrong-length", Unreadable::BadField(4)),
    (
        "unexpected-field-in-known-kind",
        Unreadable::UnexpectedField(8),
    ),
    ("stamp-missing-on-request", Unreadable::MissingField(6)),
    ("stamp-on-kind-without-one", Unreadable::UnexpectedField(6)),
    (
        "text-string-in-body",
        Unreadable::Cbor(CborError::UnsupportedType(3)),
    ),
    (
        "float-in-body",
        Unreadable::Cbor(CborError::UnsupportedType(7)),
    ),
    (
        "keys-out-of-order",
        Unreadable::Cbor(CborError::KeysNotAscending),
    ),
    ("match-both-sides-empty", Unreadable::BadField(8)),
];

/// The faults for which `decode` does not give the earlier core's reason.
fn earlier_faults_with_another_reason(
    decode: impl Fn(&[u8]) -> Result<Body, Unreadable>,
) -> Vec<&'static str> {
    let file = earlier();
    let entries = file["invalid_records"].as_array().unwrap();
    EARLIER_BODY_FAULTS
        .into_iter()
        .filter(|(name, reason)| {
            let entry = entries.iter().find(|e| e["name"] == *name);
            let body = entry.and_then(|e| match cbor::decode(&unhex(e["record"].as_str()?)) {
                Ok(Value::Array(parts)) => match parts.first() {
                    Some(Value::Bytes(body)) => Some(body.clone()),
                    _ => None,
                },
                _ => None,
            });
            !body.is_some_and(|body| decode(&body).err() == Some(*reason))
        })
        .map(|(name, _)| name)
        .collect()
}

#[test]
fn every_earlier_core_body_fault_is_refused_for_the_earlier_core_s_reason() {
    assert_eq!(
        earlier_faults_with_another_reason(record::decode),
        Vec::<&str>::new()
    );
}

#[test]
fn the_earlier_core_faults_catch_a_decoder_that_refuses_each_for_another_reason() {
    let another = |body: &[u8]| {
        record::decode(body).map_err(|reason| match reason {
            Unreadable::MissingField(key) => Unreadable::BadField(key),
            Unreadable::BadField(key) | Unreadable::UnexpectedField(key) => {
                Unreadable::MissingField(key)
            }
            _ => Unreadable::NotARecord,
        })
    };
    assert_eq!(
        earlier_faults_with_another_reason(another).len(),
        EARLIER_BODY_FAULTS.len()
    );
}

// Reading (FORMAT.md section 4, "Reading"): the class of each body's kind, its id, its signer and
// the account it names, against the reading the generator worked out without `read`.

fn reading(result: Result<record::Reading, Unreadable>) -> Json {
    let party = |party: record::Party| match party {
        record::Party::Player(player) => json!({"player": hex(player.as_bytes())}),
        record::Party::Key(key) => json!({"key": hex(key.as_bytes())}),
    };
    match result {
        Ok(read) => json!({
            "id": hex(read.id.as_bytes()),
            "signer": hex(read.signer.as_bytes()),
            "kind": format!("{:?}", read.kind).to_lowercase(),
            "affects": read.affects.map_or(Json::Null, party),
        }),
        Err(reason) => unreadable(reason),
    }
}

/// Each case's body and the reading it should give: the generator's reading for a body that
/// decodes, and for one that does not, the same refusal as decoding.
fn reading_cases() -> Vec<(String, Vec<u8>, Json)> {
    let file: Json =
        serde_json::from_str(&std::fs::read_to_string(PATH).expect("vectors/records.json exists"))
            .unwrap();
    file["cases"]
        .as_array()
        .unwrap()
        .iter()
        .map(|case| {
            (
                case["name"].as_str().unwrap().to_string(),
                unhex(case["body"].as_str().unwrap()),
                case.get("reading").unwrap_or(&case["expected"]).clone(),
            )
        })
        .collect()
}

/// How many cases a wrong version of `read`, given each body and the real reading, gets wrong
/// among the bodies whose kind number is `kind` (any kind for `None`).
fn misreadings(kind: Option<u64>, change: impl Fn(&[u8], &mut Json)) -> usize {
    reading_cases()
        .into_iter()
        .filter(|(_, body, expected)| {
            let mut wrong = reading(record::read(body));
            if wrong.get("kind").is_some() && kind.is_none_or(|kind| kind_in(body) == Some(kind)) {
                change(body, &mut wrong);
            }
            wrong != *expected
        })
        .count()
}

/// A player id from a decoded body's content, as the reading writes an account.
fn player_in(body: &[u8], pick: impl Fn(&Content) -> Option<fortymm_core::PlayerId>) -> Json {
    let content = record::decode(body).expect("the body decodes").content;
    pick(&content).map_or(
        Json::Null,
        |player| json!({"player": hex(player.as_bytes())}),
    )
}

const FIVE: [u64; 5] = NOT_INTERPRETED;
const CLASSES: [&str; 6] = ["score", "request", "grant", "player", "other", "unknown"];

#[test]
fn every_case_reads_as_the_file_says() {
    let wrong: Vec<String> = reading_cases()
        .into_iter()
        .filter(|(_, body, expected)| reading(record::read(body)) != *expected)
        .map(|(name, _, _)| name)
        .collect();
    assert_eq!(wrong, Vec::<String>::new());
}

#[test]
fn every_class_is_in_the_cases_at_least_the_floor() {
    let short: Vec<&str> = CLASSES
        .into_iter()
        .filter(|class| {
            reading_cases()
                .iter()
                .filter(|(_, _, expected)| expected["kind"] == *class)
                .count()
                < FLOOR
        })
        .collect();
    assert_eq!(short, Vec::<&str>::new());
}

#[test]
fn every_kind_that_names_an_account_is_in_the_cases_at_least_the_floor() {
    let short: Vec<u64> = [SUSPEND, REINSTATE, REVOKE, GRANT]
        .into_iter()
        .filter(|&kind| {
            reading_cases()
                .iter()
                .filter(|(_, body, expected)| {
                    !expected["affects"].is_null() && kind_in(body) == Some(kind)
                })
                .count()
                < FLOOR
        })
        .collect();
    assert_eq!(short, Vec::<u64>::new());
}

#[test]
fn handovers_on_each_side_are_in_the_cases_at_least_the_floor() {
    let short: Vec<u64> = [1, 2]
        .into_iter()
        .filter(|&side| {
            reading_cases()
                .iter()
                .filter(|(_, body, expected)| {
                    !expected["affects"].is_null()
                        && matches!(
                            record::decode(body).map(|body| body.content),
                            Ok(Content::Grant { side: record_side, .. })
                                if (record_side == record::GrantSide::Giving) == (side == 1)
                        )
                })
                .count()
                < FLOOR
        })
        .collect();
    assert_eq!(short, Vec::<u64>::new());
}

#[test]
fn the_cases_catch_a_score_request_grant_or_player_read_as_other() {
    let uncaught: Vec<&str> = ["score", "request", "grant", "player"]
        .into_iter()
        .filter(|class| {
            misreadings(None, |_, wrong| {
                if wrong["kind"] == *class {
                    wrong["kind"] = json!("other");
                }
            }) < FLOOR
        })
        .collect();
    assert_eq!(uncaught, Vec::<&str>::new());
}

#[test]
fn the_cases_catch_dropping_the_account_a_suspend_reinstate_revoke_or_handover_names() {
    let uncaught: Vec<u64> = [SUSPEND, REINSTATE, REVOKE, GRANT]
        .into_iter()
        .filter(|&kind| misreadings(Some(kind), |_, wrong| wrong["affects"] = Json::Null) < FLOOR)
        .collect();
    assert_eq!(uncaught, Vec::<u64>::new());
}

#[test]
fn the_cases_catch_a_grant_that_is_not_a_handover_naming_an_account() {
    let caught = misreadings(Some(GRANT), |body, wrong| {
        if wrong["affects"].is_null() {
            wrong["affects"] = player_in(body, |content| match content {
                Content::Grant { subject, .. } => Some(subject.receiver),
                _ => None,
            });
        }
    });
    assert!(caught >= FLOOR);
}

#[test]
fn the_cases_catch_naming_the_staff_member_s_account_on_a_suspend() {
    let caught = misreadings(Some(SUSPEND), |body, wrong| {
        wrong["affects"] = player_in(body, |content| match content {
            Content::Suspend(fields) => Some(fields.staff),
            _ => None,
        });
    });
    assert!(caught >= FLOOR);
}

#[test]
fn the_cases_catch_naming_the_receiver_s_account_on_a_handover() {
    let caught = misreadings(Some(GRANT), |body, wrong| {
        if !wrong["affects"].is_null() {
            wrong["affects"] = player_in(body, |content| match content {
                Content::Grant { subject, .. } => Some(subject.receiver),
                _ => None,
            });
        }
    });
    assert!(caught >= FLOOR);
}

#[test]
fn the_cases_catch_a_clear_name_release_or_same_person_naming_an_account() {
    let uncaught: Vec<u64> = [CLEAR_NAME, RELEASE, SAME_PERSON]
        .into_iter()
        .filter(|&kind| {
            misreadings(Some(kind), |body, wrong| {
                wrong["affects"] = player_in(body, |content| match content {
                    Content::ClearName(fields) => Some(fields.target),
                    Content::Release { player } => Some(*player),
                    Content::SamePerson { first, .. } => Some(*first),
                    _ => None,
                });
            }) < FLOOR
        })
        .collect();
    assert_eq!(uncaught, Vec::<u64>::new());
}

#[test]
fn the_cases_catch_a_hello_match_result_ruling_or_close_match_read_as_a_request() {
    let uncaught: Vec<u64> = [HELLO, MATCH, RESULT, RULING, CLOSE_MATCH]
        .into_iter()
        .filter(|&kind| {
            misreadings(Some(kind), |_, wrong| {
                if wrong["kind"] == "other" {
                    wrong["kind"] = json!("request");
                }
            }) < FLOOR
        })
        .collect();
    assert_eq!(uncaught, Vec::<u64>::new());
}

#[test]
fn the_cases_catch_any_of_the_five_requests_not_decoded_read_as_anything_but_unknown() {
    let uncaught: Vec<(u64, &str)> = FIVE
        .into_iter()
        .flat_map(|kind| CLASSES[..5].iter().map(move |&class| (kind, class)))
        .filter(|&(kind, class)| {
            misreadings(Some(kind), |_, wrong| {
                if wrong["kind"] == "unknown" {
                    wrong["kind"] = json!(class);
                }
            }) < FLOOR
        })
        .collect();
    assert_eq!(uncaught, Vec::<(u64, &str)>::new());
}

#[test]
fn the_cases_catch_an_id_hashed_with_a_label() {
    let caught = misreadings(None, |body, wrong| {
        let mut hasher = Sha256::new();
        hasher.update(b"fortymm.record.v1\0");
        hasher.update(body);
        wrong["id"] = json!(hex(&hasher.finalize()));
    });
    assert!(caught >= FLOOR);
}

#[test]
fn the_cases_catch_an_id_of_the_body_without_its_last_byte() {
    let caught = misreadings(None, |body, wrong| {
        wrong["id"] = json!(hex(&Sha256::digest(&body[..body.len() - 1])));
    });
    assert!(caught >= FLOOR);
}

#[test]
fn the_cases_catch_a_signer_with_its_other_prefix() {
    let caught = misreadings(None, |_, wrong| {
        let mut signer = unhex(wrong["signer"].as_str().unwrap());
        signer[0] ^= 0x01;
        wrong["signer"] = json!(hex(&signer));
    });
    assert!(caught >= FLOOR);
}

#[test]
fn the_cases_catch_taking_a_revoke_s_key_as_its_signer() {
    let caught = misreadings(Some(REVOKE), |_, wrong| {
        wrong["signer"] = wrong["affects"]["key"].clone();
    });
    assert!(caught >= FLOOR);
}
