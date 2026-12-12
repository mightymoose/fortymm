//! A temporary score's value (`score_value::write` and `score_value::read`, FORMAT.md section 8),
//! against a case file, `vectors/score-values.json`.
//!
//! The case file is written by `cases` below, not by the code under test. Every case is built
//! from items written with `ciborium-ll`'s encoder, which shares no code with the core, or from
//! bytes written out by hand where the profile refuses them, and each states what reading it must
//! give, which comes from how it was built. The group "good" holds the cleared value and the
//! points of every pair of a list of numbers on each side of the sizes a CBOR head can take, with
//! the bytes `write` must make for each.
//!
//! Each test checks a whole set and fails listing every case that differs, one `differs:` line
//! each, so that `./bin/mise run core:score-value-mutants` can count how many distinct cases catch
//! each wrong version of `src/score_value.rs` (mutants/score-value/).

use std::collections::BTreeMap;

use ciborium_ll::{Encoder, Header};
use fortymm_core::score_value::{self, ScoreValue, Unreadable};
use serde_json::{Value as Json, json};

const PATH: &str = "vectors/score-values.json";
const FLOOR: usize = 20;
const GOOD: &str = "good";

/// The largest number of points, written out a second time.
const MAX_POINTS: u64 = u32::MAX as u64;

/// Points for the good group: every ordered pair of these is a good value. Numbers a game is
/// often won with, and each side of every head size up to the largest number of points.
const POINTS: [u64; 12] = [
    0, 1, 9, 11, 13, 23, 24, 255, 256, 65_535, 65_536, MAX_POINTS,
];

/// Points the other groups are built from.
const SAMPLES: [(u64, u64); 12] = [
    (11, 9),
    (9, 11),
    (11, 0),
    (0, 11),
    (0, 0),
    (12, 10),
    (10, 12),
    (15, 13),
    (23, 24),
    (255, 256),
    (65_536, 65_535),
    (MAX_POINTS, MAX_POINTS),
];

/// Numbers past the largest number of points.
const TOO_MANY: [u64; 4] = [MAX_POINTS + 1, MAX_POINTS + 2, 1 << 40, u64::MAX];

/// Numbers on each side of every size a CBOR head can take, and the largest.
const BOUNDARIES: [u64; 9] = [
    23,
    24,
    255,
    256,
    65_535,
    65_536,
    u32::MAX as u64,
    u32::MAX as u64 + 1,
    u64::MAX,
];

/// An item of a case, as it is written.
#[derive(Clone)]
enum Item {
    Uint(u64),
    /// An unsigned integer whose head is one size larger than its shortest.
    WideUint(u64),
    Bytes(Vec<u8>),
    Array(Vec<Item>),
    /// An array whose count's head is one size larger than its shortest.
    WideArray(Vec<Item>),
    IndefiniteArray(Vec<Item>),
    Map(Vec<(Item, Item)>),
    /// A map whose count's head is one size larger than its shortest.
    WideMap(Vec<(Item, Item)>),
    IndefiniteMap(Vec<(Item, Item)>),
    Negative(u64),
    Text(&'static str),
    Float(f64),
    Simple(u8),
    Tagged(u64, Box<Item>),
}

use Item::*;

fn put(out: &mut Vec<u8>, item: &Item) {
    fn head(out: &mut Vec<u8>, header: Header) {
        Encoder::from(&mut *out).push(header).expect("write");
    }
    fn entries(out: &mut Vec<u8>, entries: &[(Item, Item)]) {
        for (key, value) in entries {
            put(out, key);
            put(out, value);
        }
    }
    fn items(out: &mut Vec<u8>, items: &[Item]) {
        for item in items {
            put(out, item);
        }
    }
    match item {
        Uint(n) => head(out, Header::Positive(*n)),
        WideUint(n) => wide(out, 0, *n),
        Bytes(bytes) => Encoder::from(&mut *out).bytes(bytes, None).expect("write"),
        Array(list) => {
            head(out, Header::Array(Some(list.len())));
            items(out, list);
        }
        WideArray(list) => {
            wide(out, 4, list.len() as u64);
            items(out, list);
        }
        IndefiniteArray(list) => {
            head(out, Header::Array(None));
            items(out, list);
            head(out, Header::Break);
        }
        Map(map) => {
            head(out, Header::Map(Some(map.len())));
            entries(out, map);
        }
        WideMap(map) => {
            wide(out, 5, map.len() as u64);
            entries(out, map);
        }
        IndefiniteMap(map) => {
            head(out, Header::Map(None));
            entries(out, map);
            head(out, Header::Break);
        }
        Negative(n) => head(out, Header::Negative(*n)),
        Text(text) => Encoder::from(&mut *out).text(text, None).expect("write"),
        Float(x) => head(out, Header::Float(*x)),
        Simple(n) => head(out, Header::Simple(*n)),
        Tagged(tag, item) => {
            head(out, Header::Tag(*tag));
            put(out, item);
        }
    }
}

/// A head of major type `major` for `n`, one size larger than its shortest, written by hand:
/// `ciborium-ll` writes only the shortest.
fn wide(out: &mut Vec<u8>, major: u8, n: u64) {
    let top = major << 5;
    match n {
        0..=23 => out.extend([top | 24, n as u8]),
        24..=0xff => {
            out.push(top | 25);
            out.extend((n as u16).to_be_bytes());
        }
        0x100..=0xffff => {
            out.push(top | 26);
            out.extend((n as u32).to_be_bytes());
        }
        0x1_0000..=0xffff_ffff => {
            out.push(top | 27);
            out.extend(n.to_be_bytes());
        }
        _ => panic!("{n} has no wider head"),
    }
}

fn written(item: &Item) -> Vec<u8> {
    let mut out = Vec::new();
    put(&mut out, item);
    out
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn unhex(text: &str) -> Vec<u8> {
    (0..text.len())
        .step_by(2)
        .map(|at| u8::from_str_radix(&text[at..at + 2], 16).expect("hex"))
        .collect()
}

/// The map of a value with these entries.
fn entries(pairs: &[(u64, Item)]) -> Vec<(Item, Item)> {
    pairs
        .iter()
        .map(|(key, value)| (Uint(*key), value.clone()))
        .collect()
}

/// A value's map with these points.
fn points_map(version: u64, first: u64, second: u64) -> Vec<(Item, Item)> {
    entries(&[
        (0, Uint(version)),
        (1, Array(vec![Uint(first), Uint(second)])),
    ])
}

/// A cleared value's map.
fn cleared_map(version: u64) -> Vec<(Item, Item)> {
    entries(&[(0, Uint(version))])
}

fn label(first: u64, second: u64) -> String {
    format!("{first}-{second}")
}

/// Items that are values of the profile but not unsigned integers, made from `n`.
fn not_numbers(n: u64) -> Vec<(&'static str, Item)> {
    vec![
        ("bytes", Bytes(vec![n as u8])),
        ("empty-bytes", Bytes(vec![])),
        ("array", Array(vec![Uint(n)])),
        ("map", Map(entries(&[(0, Uint(n))]))),
    ]
}

/// What reading a case must give.
#[derive(Clone, PartialEq)]
enum Expected {
    Points(u64, u64),
    Cleared,
    AnotherVersion(u64),
    Damaged,
}

impl Expected {
    fn json(&self) -> Json {
        match self {
            Expected::Points(first, second) => json!({"points": [first, second]}),
            Expected::Cleared => json!("cleared"),
            Expected::AnotherVersion(version) => json!({"another_version": version}),
            Expected::Damaged => json!("damaged"),
        }
    }
}

struct Case {
    name: String,
    group: &'static str,
    bytes: Vec<u8>,
    expected: Expected,
}

/// Every case, in the order the file lists them. Bytes that two cases share are listed once,
/// under the first, and must be expected to read the same.
fn cases() -> Vec<Case> {
    let mut all: Vec<Case> = Vec::new();
    let mut add = |group: &'static str, name: String, bytes: Vec<u8>, expected: Expected| {
        if let Some(earlier) = all.iter().find(|case| case.bytes == bytes) {
            assert!(
                earlier.expected == expected,
                "{name} has the bytes of {} and another expected reading",
                earlier.name
            );
            return;
        }
        all.push(Case {
            name: format!("{group}/{name}"),
            group,
            bytes,
            expected,
        });
    };

    add(
        GOOD,
        "cleared".into(),
        written(&Map(cleared_map(1))),
        Expected::Cleared,
    );
    for first in POINTS {
        for second in POINTS {
            add(
                GOOD,
                label(first, second),
                written(&Map(points_map(1, first, second))),
                Expected::Points(first, second),
            );
        }
    }

    let versions: Vec<u64> = [0, 2, 3].into_iter().chain(BOUNDARIES).collect();
    for &version in &versions {
        let shapes = [
            ("version-1-points", points_map(version, 11, 9)),
            ("nothing-else", cleared_map(version)),
            (
                "an-extra-key",
                entries(&[
                    (0, Uint(version)),
                    (1, Array(vec![Uint(11), Uint(9)])),
                    (2, Uint(0)),
                ]),
            ),
            (
                "points-version-1-refuses",
                entries(&[
                    (0, Uint(version)),
                    (1, Array(vec![Uint(11), Uint(9), Uint(7)])),
                ]),
            ),
        ];
        for (shape, map) in shapes {
            add(
                "another-version",
                format!("version-{version}-{shape}"),
                written(&Map(map)),
                Expected::AnotherVersion(version),
            );
        }
    }

    // Another version, in bytes the profile refuses: damaged, not another version.
    for &version in &[0, 2, 3, 24, 255, 256, u32::MAX as u64 + 1, u64::MAX] {
        let shapes: [(&str, Vec<u8>); 4] = [
            (
                "a-point-as-text",
                written(&Map(entries(&[
                    (0, Uint(version)),
                    (1, Array(vec![Text("11"), Uint(9)])),
                ]))),
            ),
            (
                "a-negative-point",
                written(&Map(entries(&[
                    (0, Uint(version)),
                    (1, Array(vec![Uint(11), Negative(8)])),
                ]))),
            ),
            ("a-byte-after", {
                let mut bytes = written(&Map(points_map(version, 11, 9)));
                bytes.push(0);
                bytes
            }),
            (
                "an-indefinite-map",
                written(&IndefiniteMap(points_map(version, 11, 9))),
            ),
        ];
        for (shape, bytes) in shapes {
            add(
                "another-version-outside-the-profile",
                format!("version-{version}-{shape}"),
                bytes,
                Expected::Damaged,
            );
        }
    }

    for (first, second) in SAMPLES {
        for (kind, item) in not_numbers(1) {
            let map = entries(&[(0, item), (1, Array(vec![Uint(first), Uint(second)]))]);
            add(
                "version-not-a-number",
                format!("{}-version-{kind}", label(first, second)),
                written(&Map(map)),
                Expected::Damaged,
            );
        }
    }
    for (kind, item) in not_numbers(1) {
        add(
            "version-not-a-number",
            format!("cleared-version-{kind}"),
            written(&Map(entries(&[(0, item)]))),
            Expected::Damaged,
        );
    }

    add(
        "no-version",
        "empty-map".into(),
        written(&Map(vec![])),
        Expected::Damaged,
    );
    for (first, second) in SAMPLES {
        let points = Array(vec![Uint(first), Uint(second)]);
        let name = label(first, second);
        add(
            "no-version",
            name.clone(),
            written(&Map(entries(&[(1, points.clone())]))),
            Expected::Damaged,
        );
        add(
            "no-version",
            format!("{name}-and-key-2"),
            written(&Map(entries(&[(1, points), (2, Uint(1))]))),
            Expected::Damaged,
        );
    }
    for key in [1, 2, 3, 24] {
        add(
            "no-version",
            format!("key-{key}-holding-1"),
            written(&Map(entries(&[(key, Uint(1))]))),
            Expected::Damaged,
        );
    }

    for (first, second) in SAMPLES {
        let name = label(first, second);
        let shapes = [
            ("a-number", Uint(first)),
            ("bytes", Bytes(vec![first as u8, second as u8])),
            ("empty-bytes", Bytes(vec![])),
            (
                "a-map",
                Map(entries(&[(0, Uint(first)), (1, Uint(second))])),
            ),
        ];
        for (shape, item) in shapes {
            add(
                "points-not-an-array",
                format!("{name}-points-as-{shape}"),
                written(&Map(entries(&[(0, Uint(1)), (1, item)]))),
                Expected::Damaged,
            );
        }
    }

    for (first, second) in SAMPLES {
        let name = label(first, second);
        let shapes: [(&str, Vec<Item>); 4] = [
            ("none", vec![]),
            ("the-first-alone", vec![Uint(first)]),
            ("a-third", vec![Uint(first), Uint(second), Uint(first)]),
            (
                "a-third-and-fourth",
                vec![Uint(first), Uint(second), Uint(0), Uint(0)],
            ),
        ];
        for (shape, points) in shapes {
            add(
                "points-wrong-count",
                format!("{name}-{shape}"),
                written(&Map(entries(&[(0, Uint(1)), (1, Array(points))]))),
                Expected::Damaged,
            );
        }
        add(
            "points-wrong-count",
            format!("{name}-the-second-alone"),
            written(&Map(entries(&[
                (0, Uint(1)),
                (1, Array(vec![Uint(second)])),
            ]))),
            Expected::Damaged,
        );
    }

    for (first, second) in SAMPLES {
        let name = label(first, second);
        for (kind, item) in not_numbers(first) {
            add(
                "point-not-a-number",
                format!("{name}-first-{kind}"),
                written(&Map(entries(&[
                    (0, Uint(1)),
                    (1, Array(vec![item, Uint(second)])),
                ]))),
                Expected::Damaged,
            );
        }
        for (kind, item) in not_numbers(second) {
            add(
                "point-not-a-number",
                format!("{name}-second-{kind}"),
                written(&Map(entries(&[
                    (0, Uint(1)),
                    (1, Array(vec![Uint(first), item])),
                ]))),
                Expected::Damaged,
            );
        }
    }

    for (first, second) in SAMPLES {
        for too_many in TOO_MANY {
            add(
                "points-out-of-range",
                format!("{first}-{too_many}-for-{second}"),
                written(&Map(points_map(1, first, too_many))),
                Expected::Damaged,
            );
            add(
                "points-out-of-range",
                format!("{too_many}-for-{first}-{second}"),
                written(&Map(points_map(1, too_many, second))),
                Expected::Damaged,
            );
        }
    }
    for too_many in TOO_MANY {
        add(
            "points-out-of-range",
            format!("both-{too_many}"),
            written(&Map(points_map(1, too_many, too_many))),
            Expected::Damaged,
        );
    }

    for key in [2, 3, 23, 24, u64::MAX] {
        for (first, second) in SAMPLES {
            let mut map = points_map(1, first, second);
            map.push((Uint(key), Uint(0)));
            add(
                "extra-key",
                format!("{}-and-key-{key}", label(first, second)),
                written(&Map(map)),
                Expected::Damaged,
            );
        }
        let mut map = cleared_map(1);
        map.push((Uint(key), Uint(0)));
        add(
            "extra-key",
            format!("cleared-and-key-{key}"),
            written(&Map(map)),
            Expected::Damaged,
        );
    }

    for (first, second) in SAMPLES {
        let points = Array(vec![Uint(first), Uint(second)]);
        let name = label(first, second);
        let maps = [
            ("points-first", vec![(1, points.clone()), (0, Uint(1))]),
            (
                "version-twice",
                vec![(0, Uint(1)), (0, Uint(1)), (1, points.clone())],
            ),
            (
                "points-twice",
                vec![(0, Uint(1)), (1, points.clone()), (1, points.clone())],
            ),
        ];
        for (shape, pairs) in maps {
            add(
                "keys-not-ascending",
                format!("{name}-{shape}"),
                written(&Map(entries(&pairs))),
                Expected::Damaged,
            );
        }
    }
    add(
        "keys-not-ascending",
        "cleared-version-twice".into(),
        written(&Map(entries(&[(0, Uint(1)), (0, Uint(1))]))),
        Expected::Damaged,
    );

    for (first, second) in SAMPLES {
        let name = label(first, second);
        let points = Array(vec![Uint(first), Uint(second)]);
        let shapes = [
            (
                "version",
                Map(entries(&[(0, WideUint(1)), (1, points.clone())])),
            ),
            (
                "first-point",
                Map(entries(&[
                    (0, Uint(1)),
                    (1, Array(vec![WideUint(first), Uint(second)])),
                ])),
            ),
            (
                "second-point",
                Map(entries(&[
                    (0, Uint(1)),
                    (1, Array(vec![Uint(first), WideUint(second)])),
                ])),
            ),
            (
                "points-count",
                Map(entries(&[
                    (0, Uint(1)),
                    (1, WideArray(vec![Uint(first), Uint(second)])),
                ])),
            ),
            ("map-count", WideMap(points_map(1, first, second))),
            (
                "a-key",
                Map(vec![(Uint(0), Uint(1)), (WideUint(1), points.clone())]),
            ),
        ];
        for (what, item) in shapes {
            add(
                "not-shortest",
                format!("{name}-wide-{what}"),
                written(&item),
                Expected::Damaged,
            );
        }
    }
    add(
        "not-shortest",
        "cleared-wide-version".into(),
        written(&Map(entries(&[(0, WideUint(1))]))),
        Expected::Damaged,
    );
    add(
        "not-shortest",
        "cleared-wide-map-count".into(),
        written(&WideMap(cleared_map(1))),
        Expected::Damaged,
    );

    for (first, second) in SAMPLES {
        let name = label(first, second);
        let with_points = |points: Item| Map(entries(&[(0, Uint(1)), (1, points)]));
        let shapes = [
            (
                "negative-version",
                Map(entries(&[
                    (0, Negative(0)),
                    (1, Array(vec![Uint(first), Uint(second)])),
                ])),
            ),
            (
                "negative-first-point",
                with_points(Array(vec![Negative(first), Uint(second)])),
            ),
            (
                "negative-second-point",
                with_points(Array(vec![Uint(first), Negative(second)])),
            ),
            (
                "a-point-as-text",
                with_points(Array(vec![Text("11"), Uint(second)])),
            ),
            (
                "a-point-as-a-float",
                with_points(Array(vec![Uint(first), Float(second as f64)])),
            ),
            (
                "a-point-as-a-simple-value",
                with_points(Array(vec![Simple(20), Uint(second)])),
            ),
            (
                "tagged-points",
                with_points(Tagged(24, Box::new(Array(vec![Uint(first), Uint(second)])))),
            ),
            (
                "indefinite-points",
                with_points(IndefiniteArray(vec![Uint(first), Uint(second)])),
            ),
            (
                "tagged",
                Tagged(24, Box::new(Map(points_map(1, first, second)))),
            ),
            (
                "indefinite-map",
                IndefiniteMap(points_map(1, first, second)),
            ),
            (
                "text-key",
                Map(vec![
                    (Uint(0), Uint(1)),
                    (Text("points"), Array(vec![Uint(first), Uint(second)])),
                ]),
            ),
        ];
        for (what, item) in shapes {
            add(
                "outside-the-profile",
                format!("{name}-{what}"),
                written(&item),
                Expected::Damaged,
            );
        }
    }
    add(
        "outside-the-profile",
        "cleared-indefinite-map".into(),
        written(&IndefiniteMap(cleared_map(1))),
        Expected::Damaged,
    );
    add(
        "outside-the-profile",
        "cleared-points-null".into(),
        written(&Map(entries(&[(0, Uint(1)), (1, Simple(22))]))),
        Expected::Damaged,
    );

    add("not-a-map", "empty".into(), vec![], Expected::Damaged);
    add(
        "not-a-map",
        "the-number-1".into(),
        written(&Uint(1)),
        Expected::Damaged,
    );
    add(
        "not-a-map",
        "cleared-as-an-array".into(),
        written(&Array(vec![Uint(1)])),
        Expected::Damaged,
    );
    for (first, second) in SAMPLES {
        let name = label(first, second);
        let good = written(&Map(points_map(1, first, second)));
        add(
            "not-a-map",
            format!("{name}-as-an-array"),
            written(&Array(vec![
                Uint(1),
                Array(vec![Uint(first), Uint(second)]),
            ])),
            Expected::Damaged,
        );
        add(
            "not-a-map",
            format!("{name}-as-the-points-alone"),
            written(&Array(vec![Uint(first), Uint(second)])),
            Expected::Damaged,
        );
        add(
            "not-a-map",
            format!("{name}-in-a-byte-string"),
            written(&Bytes(good)),
            Expected::Damaged,
        );
    }

    let goods: Vec<(String, Vec<u8>)> = SAMPLES
        .iter()
        .map(|&(first, second)| {
            (
                label(first, second),
                written(&Map(points_map(1, first, second))),
            )
        })
        .chain([("cleared".to_owned(), written(&Map(cleared_map(1))))])
        .collect();
    for (name, good) in &goods {
        add(
            "trailing-bytes",
            format!("{name}-then-0"),
            [good.clone(), vec![0]].concat(),
            Expected::Damaged,
        );
        add(
            "trailing-bytes",
            format!("{name}-then-ff"),
            [good.clone(), vec![0xff]].concat(),
            Expected::Damaged,
        );
        add(
            "trailing-bytes",
            format!("{name}-twice"),
            [good.clone(), good.clone()].concat(),
            Expected::Damaged,
        );
    }

    for (name, good) in &goods {
        for length in 1..good.len() {
            add(
                "truncated",
                format!("{name}-first-{length}-bytes"),
                good[..length].to_vec(),
                Expected::Damaged,
            );
        }
    }
    // A value of another version, cut short, is damaged: a version is read only from a whole map.
    for &version in &versions {
        let whole = written(&Map(points_map(version, 11, 9)));
        for length in 1..whole.len() {
            add(
                "truncated",
                format!("version-{version}-first-{length}-bytes"),
                whole[..length].to_vec(),
                Expected::Damaged,
            );
        }
    }

    all
}

fn rendered() -> String {
    let cases: Vec<Json> = cases()
        .iter()
        .map(|case| {
            json!({
                "name": case.name,
                "group": case.group,
                "bytes": hex(&case.bytes),
                "expected": case.expected.json(),
            })
        })
        .collect();
    let file = json!({
        "about": "A temporary score's value, layout version 1 (core/FORMAT.md section 8). Written \
                  by core/tests/score_value.rs. Each case gives bytes and what reading them must \
                  give: the points (first side, then second side), cleared, another layout \
                  version, or damaged. The group \"good\" holds the cleared value and the points \
                  of every pair of a list of numbers, and its bytes are what writing each value \
                  must make.",
        "cases": cases,
    });
    serde_json::to_string_pretty(&file).expect("json") + "\n"
}

/// The cases as the file states them: name, group, bytes, expected reading.
fn file_cases() -> Vec<(String, String, Vec<u8>, Json)> {
    let text = std::fs::read_to_string(PATH).expect("vectors/score-values.json exists");
    let file: Json = serde_json::from_str(&text).expect("json");
    file["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .map(|case| {
            (
                case["name"].as_str().expect("name").to_owned(),
                case["group"].as_str().expect("group").to_owned(),
                unhex(case["bytes"].as_str().expect("bytes")),
                case["expected"].clone(),
            )
        })
        .collect()
}

fn reading(bytes: &[u8]) -> Json {
    match score_value::read(bytes) {
        Ok(ScoreValue::Points { first, second }) => {
            Expected::Points(u64::from(first), u64::from(second)).json()
        }
        Ok(ScoreValue::Cleared) => Expected::Cleared.json(),
        Err(Unreadable::AnotherVersion(version)) => Expected::AnotherVersion(version).json(),
        Err(Unreadable::Damaged) => Expected::Damaged.json(),
    }
}

/// The value a good case states.
fn stated(expected: &Json) -> ScoreValue {
    if expected == "cleared" {
        return ScoreValue::Cleared;
    }
    let points = expected["points"].as_array().expect("points");
    let side = |at: usize| u32::try_from(points[at].as_u64().expect("a number")).expect("fits");
    ScoreValue::Points {
        first: side(0),
        second: side(1),
    }
}

fn report(differ: &[String]) -> String {
    let lines: Vec<String> = differ
        .iter()
        .map(|name| format!("differs: {name}"))
        .collect();
    format!("{} cases differ:\n{}", differ.len(), lines.join("\n"))
}

#[test]
fn score_values_file_matches() {
    let expected = std::fs::read_to_string(PATH).expect("vectors/score-values.json exists");
    assert!(
        expected == rendered(),
        "vectors/score-values.json differs from what the generator produces. Released vectors are \
         never edited; a change here is a new layout version. To write it the first time: \
         ./bin/mise run core:test -- --test score_value -- --ignored regenerate"
    );
}

#[test]
#[ignore = "writes vectors/score-values.json"]
fn regenerate() {
    std::fs::write(PATH, rendered()).unwrap();
}

#[test]
fn every_case_reads_as_the_file_says() {
    let differ: Vec<String> = file_cases()
        .into_iter()
        .filter(|(_, _, bytes, expected)| reading(bytes) != *expected)
        .map(|(name, ..)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_good_case_is_what_writing_its_value_makes() {
    let differ: Vec<String> = file_cases()
        .into_iter()
        .filter(|(_, group, ..)| group == GOOD)
        .filter(|(_, _, bytes, expected)| score_value::write(stated(expected)) != *bytes)
        .map(|(name, ..)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

/// The two examples FORMAT.md gives, written out by hand.
#[test]
fn the_examples_in_format_md() {
    let examples = [
        (
            "11-9",
            ScoreValue::Points {
                first: 11,
                second: 9,
            },
            vec![0xa2, 0x00, 0x01, 0x01, 0x82, 0x0b, 0x09],
        ),
        ("cleared", ScoreValue::Cleared, vec![0xa1, 0x00, 0x01]),
    ];
    let differ: Vec<String> = examples
        .into_iter()
        .filter(|(_, value, bytes)| {
            score_value::write(*value) != *bytes || score_value::read(bytes) != Ok(*value)
        })
        .map(|(name, ..)| format!("example/{name}"))
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn the_good_cases_are_cleared_and_every_pair_of_points() {
    let stated: Vec<Json> = file_cases()
        .into_iter()
        .filter(|(_, group, ..)| group == GOOD)
        .map(|(.., expected)| expected)
        .collect();
    let every: Vec<Json> = std::iter::once(Expected::Cleared.json())
        .chain(POINTS.iter().flat_map(|&first| {
            POINTS
                .iter()
                .map(move |&second| Expected::Points(first, second).json())
        }))
        .collect();
    assert_eq!(stated, every);
}

#[test]
fn every_other_group_has_enough_cases() {
    let mut counts: BTreeMap<String, usize> = BTreeMap::new();
    for (_, group, ..) in file_cases() {
        *counts.entry(group).or_default() += 1;
    }
    let short: Vec<(String, usize)> = counts
        .into_iter()
        .filter(|(group, count)| group != GOOD && *count < FLOOR)
        .collect();
    assert_eq!(short, Vec::<(String, usize)>::new());
}
