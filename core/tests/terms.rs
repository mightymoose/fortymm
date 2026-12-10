//! A match's terms (`terms::write` and `terms::read`, FORMAT.md section 7), against a case file,
//! `vectors/terms.json`.
//!
//! The case file is written by `cases` below, not by the code under test. Every case is built
//! from items written with `ciborium-ll`'s encoder, which shares no code with the core, or from
//! bytes written out by hand where the profile refuses them, and each states what reading it must
//! give, which comes from how it was built. Layout version 1 has eight terms, all of them in the
//! file, with the bytes `write` must make for each.
//!
//! Each test checks a whole set and fails listing every case that differs, one `differs:` line
//! each, so that `./bin/mise run core:terms-mutants` can count how many distinct cases catch each
//! wrong version of `src/terms.rs` (mutants/terms/).

use std::collections::BTreeMap;

use ciborium_ll::{Encoder, Header};
use fortymm_core::terms::{self, BestOf, Terms, Unreadable};
use serde_json::{Value as Json, json};

const PATH: &str = "vectors/terms.json";
const FLOOR: usize = 20;
const GOOD: &str = "good";

/// The lengths and their numbers, written out a second time.
const LENGTHS: [(u64, BestOf); 4] = [
    (1, BestOf::One),
    (3, BestOf::Three),
    (5, BestOf::Five),
    (7, BestOf::Seven),
];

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
    match item {
        Uint(n) => head(out, Header::Positive(*n)),
        WideUint(n) => wide(out, 0, *n),
        Bytes(bytes) => Encoder::from(&mut *out).bytes(bytes, None).expect("write"),
        Array(items) => {
            head(out, Header::Array(Some(items.len())));
            for item in items {
                put(out, item);
            }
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

/// The map of terms with these entries.
fn entries(pairs: &[(u64, Item)]) -> Vec<(Item, Item)> {
    pairs
        .iter()
        .map(|(key, value)| (Uint(*key), value.clone()))
        .collect()
}

fn terms_map(version: u64, best_of: u64, rated: u64) -> Vec<(Item, Item)> {
    entries(&[(0, Uint(version)), (1, Uint(best_of)), (2, Uint(rated))])
}

/// The eight terms of layout version 1: the number of games, and rated.
fn good_terms() -> Vec<(u64, bool)> {
    LENGTHS
        .iter()
        .flat_map(|(games, _)| [(*games, false), (*games, true)])
        .collect()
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
    Terms(u64, bool),
    AnotherVersion(u64),
    Damaged,
}

impl Expected {
    fn json(&self) -> Json {
        match self {
            Expected::Terms(games, rated) => json!({"terms": {"best_of": games, "rated": rated}}),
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
    let goods = good_terms();
    let label = |games: u64, rated: bool| {
        format!(
            "best-of-{games}-{}",
            if rated { "rated" } else { "not-rated" }
        )
    };

    for &(games, rated) in &goods {
        let bytes = written(&Map(terms_map(1, games, rated as u64)));
        add(
            GOOD,
            label(games, rated),
            bytes,
            Expected::Terms(games, rated),
        );
    }

    let versions: Vec<u64> = [0, 2, 3].into_iter().chain(BOUNDARIES).collect();
    for &version in &versions {
        let shapes = [
            ("version-1-fields", terms_map(version, 5, 1)),
            ("nothing-else", entries(&[(0, Uint(version))])),
            (
                "an-extra-key",
                entries(&[(0, Uint(version)), (1, Uint(5)), (2, Uint(1)), (3, Uint(0))]),
            ),
            ("fields-version-1-refuses", terms_map(version, 9, 2)),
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
                "rated-true",
                written(&Map(entries(&[
                    (0, Uint(version)),
                    (1, Uint(5)),
                    (2, Simple(21)),
                ]))),
            ),
            (
                "best-of-text",
                written(&Map(entries(&[
                    (0, Uint(version)),
                    (1, Text("5")),
                    (2, Uint(1)),
                ]))),
            ),
            ("a-byte-after", {
                let mut bytes = written(&Map(terms_map(version, 5, 1)));
                bytes.push(0);
                bytes
            }),
            (
                "an-indefinite-map",
                written(&IndefiniteMap(terms_map(version, 5, 1))),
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

    for &(games, rated) in &goods {
        for (kind, item) in not_numbers(1) {
            let map = entries(&[(0, item), (1, Uint(games)), (2, Uint(rated as u64))]);
            add(
                "version-not-a-number",
                format!("{}-version-{kind}", label(games, rated)),
                written(&Map(map)),
                Expected::Damaged,
            );
        }
    }

    add(
        "no-version",
        "empty-map".into(),
        written(&Map(vec![])),
        Expected::Damaged,
    );
    for &(games, rated) in &goods {
        let r = rated as u64;
        let name = label(games, rated);
        add(
            "no-version",
            name.clone(),
            written(&Map(entries(&[(1, Uint(games)), (2, Uint(r))]))),
            Expected::Damaged,
        );
        add(
            "no-version",
            format!("{name}-and-key-3"),
            written(&Map(entries(&[
                (1, Uint(games)),
                (2, Uint(r)),
                (3, Uint(1)),
            ]))),
            Expected::Damaged,
        );
        add(
            "no-version",
            format!("best-of-{games}-alone"),
            written(&Map(entries(&[(1, Uint(games))]))),
            Expected::Damaged,
        );
        add(
            "no-version",
            format!("rated-{r}-alone"),
            written(&Map(entries(&[(2, Uint(r))]))),
            Expected::Damaged,
        );
    }

    for &(games, rated) in &goods {
        let r = rated as u64;
        let missing = [
            ("no-best-of", entries(&[(0, Uint(1)), (2, Uint(r))])),
            ("no-rated", entries(&[(0, Uint(1)), (1, Uint(games))])),
            ("version-alone", entries(&[(0, Uint(1))])),
            (
                "no-rated-and-key-3",
                entries(&[(0, Uint(1)), (1, Uint(games)), (3, Uint(r))]),
            ),
            (
                "no-best-of-and-key-3",
                entries(&[(0, Uint(1)), (2, Uint(r)), (3, Uint(games))]),
            ),
            (
                "version-and-key-3",
                entries(&[(0, Uint(1)), (3, Uint(games + r))]),
            ),
        ];
        for (shape, map) in missing {
            add(
                "missing-field",
                format!("{shape}-from-{}", label(games, rated)),
                written(&Map(map)),
                Expected::Damaged,
            );
        }
    }

    let refused_lengths: Vec<u64> = (0..=64)
        .filter(|n| !LENGTHS.iter().any(|(games, _)| games == n))
        .chain(BOUNDARIES)
        .collect();
    for &games in &refused_lengths {
        for rated in [false, true] {
            add(
                "best-of-out-of-range",
                label(games, rated),
                written(&Map(terms_map(1, games, rated as u64))),
                Expected::Damaged,
            );
        }
    }

    for &(games, rated) in &goods {
        for (kind, item) in not_numbers(games) {
            let map = entries(&[(0, Uint(1)), (1, item), (2, Uint(rated as u64))]);
            add(
                "best-of-not-a-number",
                format!("{}-best-of-{kind}", label(games, rated)),
                written(&Map(map)),
                Expected::Damaged,
            );
        }
    }

    let refused_rated: Vec<u64> = (2..=24).chain(BOUNDARIES).collect();
    for (games, _) in LENGTHS {
        for &rated in &refused_rated {
            add(
                "rated-out-of-range",
                format!("best-of-{games}-rated-{rated}"),
                written(&Map(terms_map(1, games, rated))),
                Expected::Damaged,
            );
        }
    }

    for &(games, rated) in &goods {
        for (kind, item) in not_numbers(rated as u64) {
            let map = entries(&[(0, Uint(1)), (1, Uint(games)), (2, item)]);
            add(
                "rated-not-a-number",
                format!("{}-rated-{kind}", label(games, rated)),
                written(&Map(map)),
                Expected::Damaged,
            );
        }
    }

    for &(games, rated) in &goods {
        for key in [3, 4, 23, 24, u64::MAX] {
            let mut map = terms_map(1, games, rated as u64);
            map.push((Uint(key), Uint(0)));
            add(
                "extra-key",
                format!("{}-and-key-{key}", label(games, rated)),
                written(&Map(map)),
                Expected::Damaged,
            );
        }
    }

    for &(games, rated) in &goods {
        let values = [Uint(1), Uint(games), Uint(rated as u64)];
        let orders: [&[usize]; 8] = [
            &[0, 2, 1],
            &[1, 0, 2],
            &[1, 2, 0],
            &[2, 0, 1],
            &[2, 1, 0],
            &[0, 1, 1, 2],
            &[0, 1, 2, 2],
            &[0, 0, 1, 2],
        ];
        for order in orders {
            let map: Vec<(Item, Item)> = order
                .iter()
                .map(|&key| (Uint(key as u64), values[key].clone()))
                .collect();
            let keys: Vec<String> = order.iter().map(usize::to_string).collect();
            add(
                "keys-not-ascending",
                format!("{}-keys-{}", label(games, rated), keys.join("-")),
                written(&Map(map)),
                Expected::Damaged,
            );
        }
    }

    for &(games, rated) in &goods {
        let r = rated as u64;
        let name = label(games, rated);
        let shapes = [
            (
                "version",
                Map(entries(&[(0, WideUint(1)), (1, Uint(games)), (2, Uint(r))])),
            ),
            (
                "best-of",
                Map(entries(&[(0, Uint(1)), (1, WideUint(games)), (2, Uint(r))])),
            ),
            (
                "rated",
                Map(entries(&[(0, Uint(1)), (1, Uint(games)), (2, WideUint(r))])),
            ),
            ("map-count", WideMap(terms_map(1, games, r))),
            (
                "a-key",
                Map(vec![
                    (Uint(0), Uint(1)),
                    (WideUint(1), Uint(games)),
                    (Uint(2), Uint(r)),
                ]),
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

    for &(games, rated) in &goods {
        let r = rated as u64;
        let name = label(games, rated);
        let shapes = [
            (
                "rated-as-a-simple-value",
                Map(entries(&[
                    (0, Uint(1)),
                    (1, Uint(games)),
                    (2, Simple(20 + r as u8)),
                ])),
            ),
            (
                "negative-version",
                Map(entries(&[(0, Negative(0)), (1, Uint(games)), (2, Uint(r))])),
            ),
            (
                "negative-best-of",
                Map(entries(&[
                    (0, Uint(1)),
                    (1, Negative(games - 1)),
                    (2, Uint(r)),
                ])),
            ),
            (
                "negative-rated",
                Map(entries(&[(0, Uint(1)), (1, Uint(games)), (2, Negative(r))])),
            ),
            (
                "best-of-as-text",
                Map(entries(&[(0, Uint(1)), (1, Text("5")), (2, Uint(r))])),
            ),
            (
                "best-of-as-a-float",
                Map(entries(&[
                    (0, Uint(1)),
                    (1, Float(games as f64)),
                    (2, Uint(r)),
                ])),
            ),
            ("tagged", Tagged(24, Box::new(Map(terms_map(1, games, r))))),
            ("indefinite-map", IndefiniteMap(terms_map(1, games, r))),
            (
                "text-key",
                Map(vec![
                    (Uint(0), Uint(1)),
                    (Text("best of"), Uint(games)),
                    (Uint(2), Uint(r)),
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

    add("not-a-map", "empty".into(), vec![], Expected::Damaged);
    add(
        "not-a-map",
        "the-number-1".into(),
        written(&Uint(1)),
        Expected::Damaged,
    );
    for &(games, rated) in &goods {
        let r = rated as u64;
        let name = label(games, rated);
        let good = written(&Map(terms_map(1, games, r)));
        add(
            "not-a-map",
            format!("{name}-as-an-array"),
            written(&Array(vec![Uint(1), Uint(games), Uint(r)])),
            Expected::Damaged,
        );
        add(
            "not-a-map",
            format!("{name}-as-an-array-without-version"),
            written(&Array(vec![Uint(games), Uint(r)])),
            Expected::Damaged,
        );
        add(
            "not-a-map",
            format!("{name}-in-a-byte-string"),
            written(&Bytes(good)),
            Expected::Damaged,
        );
    }

    for &(games, rated) in &goods {
        let good = written(&Map(terms_map(1, games, rated as u64)));
        let name = label(games, rated);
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

    for &(games, rated) in &goods {
        let good = written(&Map(terms_map(1, games, rated as u64)));
        for length in 1..good.len() {
            add(
                "truncated",
                format!("{}-first-{length}-bytes", label(games, rated)),
                good[..length].to_vec(),
                Expected::Damaged,
            );
        }
    }
    // Terms of another version, cut short, are damaged: a version is read only from a whole map.
    for &version in &versions {
        let whole = written(&Map(terms_map(version, 5, 1)));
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
        "about": "A match's terms, layout version 1 (core/FORMAT.md section 7). Written by \
                  core/tests/terms.rs. Each case gives bytes and what reading them must give: \
                  the terms, another layout version, or damaged. The group \"good\" holds every \
                  terms of version 1, and its bytes are what writing those terms must make.",
        "cases": cases,
    });
    serde_json::to_string_pretty(&file).expect("json") + "\n"
}

/// The cases as the file states them: name, group, bytes, expected reading.
fn file_cases() -> Vec<(String, String, Vec<u8>, Json)> {
    let text = std::fs::read_to_string(PATH).expect("vectors/terms.json exists");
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

fn games_of(best_of: BestOf) -> u64 {
    LENGTHS
        .iter()
        .find(|(_, length)| *length == best_of)
        .map(|(games, _)| *games)
        .expect("every length is listed")
}

fn reading(bytes: &[u8]) -> Json {
    match terms::read(bytes) {
        Ok(terms) => Expected::Terms(games_of(terms.best_of), terms.rated).json(),
        Err(Unreadable::AnotherVersion(version)) => Expected::AnotherVersion(version).json(),
        Err(Unreadable::Damaged) => Expected::Damaged.json(),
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
fn terms_file_matches() {
    let expected = std::fs::read_to_string(PATH).expect("vectors/terms.json exists");
    assert!(
        expected == rendered(),
        "vectors/terms.json differs from what the generator produces. Before the first release, \
         regenerate it: ./bin/mise run core:test -- --test terms -- --ignored regenerate"
    );
}

#[test]
#[ignore = "writes vectors/terms.json"]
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
fn every_good_case_is_what_writing_its_terms_makes() {
    let differ: Vec<String> = file_cases()
        .into_iter()
        .filter(|(_, group, ..)| group == GOOD)
        .filter(|(_, _, bytes, expected)| {
            let stated = &expected["terms"];
            let games = stated["best_of"].as_u64().expect("best of");
            let (_, best_of) = LENGTHS
                .into_iter()
                .find(|(length, _)| *length == games)
                .expect("a length");
            let rated = stated["rated"].as_bool().expect("rated");
            terms::write(Terms { best_of, rated }) != *bytes
        })
        .map(|(name, ..)| name)
        .collect();
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn the_good_cases_are_every_terms_of_version_1() {
    let stated: Vec<Json> = file_cases()
        .into_iter()
        .filter(|(_, group, ..)| group == GOOD)
        .map(|(.., expected)| expected)
        .collect();
    let every: Vec<Json> = good_terms()
        .into_iter()
        .map(|(games, rated)| Expected::Terms(games, rated).json())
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
