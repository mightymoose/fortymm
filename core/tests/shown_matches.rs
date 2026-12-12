//! What a stored `match` record shows (`terms::shown`, FORMAT.md section 7, "Showing a match"):
//! its two sides, and its terms or none when they cannot be shown, against a case file,
//! `vectors/shown-matches.json`.
//!
//! The file is written by `build` below, not by the code under test. Every body is written with
//! `ciborium-ll`'s encoder, which shares no code with the core, and each case states what it
//! shows, which comes from how it was built: the sides it was given, and its terms when they are
//! version 1 terms written exactly as FORMAT.md section 7 lays them out and are not rated with an
//! empty side (design section 4, "Rated needs two sides"). Bodies of another kind, or that are no
//! record at all, show no match. The api replays the same file through the Python binding.
//!
//! Each test checks a whole set and fails listing every case that differs, one `differs:` line
//! each, so that `./bin/mise run core:shown-terms-mutants` can count how many distinct cases catch
//! each wrong version of `terms::shown` (mutants/shown-terms/).

use ciborium_ll::{Encoder, Header};
use fortymm_core::PlayerId;
use fortymm_core::record::{self, Content};
use fortymm_core::terms;
use p256::elliptic_curve::sec1::ToEncodedPoint;
use serde_json::{Value as Json, json};

const PATH: &str = "vectors/shown-matches.json";
const FLOOR: usize = 20;

// The layout, written out a second time from FORMAT.md sections 4 and 7.
const FORMAT_VERSION: u64 = 1;
const HELLO: u64 = 1;
const MATCH: u64 = 3;
const BEST_OF: [u64; 4] = [1, 3, 5, 7];

const SHOWN: &str = "shown";
const UNRATED_EMPTY: &str = "unrated-with-an-empty-side";
const RATED_EMPTY: &str = "rated-with-an-empty-side";
const ANOTHER_VERSION: &str = "another-version";
const DAMAGED: &str = "damaged";
const NOT_A_MATCH: &str = "not-a-match";

/// The groups of matches, each at least the floor.
const MATCH_GROUPS: [&str; 5] = [SHOWN, UNRATED_EMPTY, RATED_EMPTY, ANOTHER_VERSION, DAMAGED];

struct Rng(u64);

impl Rng {
    fn next(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn bytes<const N: usize>(&mut self) -> [u8; N] {
        std::array::from_fn(|_| self.next() as u8)
    }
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

/// A real compressed P-256 key, from a fixed scalar.
fn key(fill: u8) -> Vec<u8> {
    let secret = p256::SecretKey::from_bytes(&[fill; 32].into()).expect("a valid scalar");
    secret
        .public_key()
        .to_encoded_point(true)
        .as_bytes()
        .to_vec()
}

/// One item of a terms map, as it is written.
#[derive(Clone, Copy)]
enum Item {
    Uint(u64),
    /// An unsigned integer whose head is one size larger than its shortest.
    WideUint(u64),
    Text(&'static str),
}

/// The bytes of a terms map with these entries, in this order.
fn terms_map(entries: &[(u64, Item)]) -> Vec<u8> {
    let mut out = Vec::new();
    Encoder::from(&mut out)
        .push(Header::Map(Some(entries.len())))
        .expect("write");
    for (key, value) in entries {
        Encoder::from(&mut out)
            .push(Header::Positive(*key))
            .expect("write");
        match value {
            Item::Uint(n) => Encoder::from(&mut out)
                .push(Header::Positive(*n))
                .expect("write"),
            Item::WideUint(n) => {
                assert!(*n < 24, "only small numbers are widened here");
                out.extend([0x18, *n as u8]);
            }
            Item::Text(text) => Encoder::from(&mut out).text(text, None).expect("write"),
        }
    }
    out
}

/// Version 1 terms, as FORMAT.md section 7 lays them out.
fn version_1(best_of: u64, rated: bool) -> Vec<u8> {
    terms_map(&[
        (0, Item::Uint(1)),
        (1, Item::Uint(best_of)),
        (2, Item::Uint(u64::from(rated))),
    ])
}

/// The body of a match between `sides` with terms `terms`, signed by key `fill`.
fn match_body(rng: &mut Rng, fill: u8, sides: &[Vec<[u8; 32]>; 2], terms: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = Encoder::from(&mut out);
    encoder.push(Header::Map(Some(7))).expect("write");
    for (key, value) in [(0, FORMAT_VERSION), (1, MATCH), (2, 1)] {
        encoder.push(Header::Positive(key)).expect("write");
        encoder.push(Header::Positive(value)).expect("write");
    }
    encoder.push(Header::Positive(3)).expect("write");
    encoder.bytes(&key(fill), None).expect("write");
    encoder.push(Header::Positive(4)).expect("write");
    encoder.bytes(&rng.bytes::<8>(), None).expect("write");
    encoder.push(Header::Positive(8)).expect("write");
    encoder.push(Header::Array(Some(2))).expect("write");
    for side in sides {
        encoder
            .push(Header::Array(Some(side.len())))
            .expect("write");
        for player in side {
            encoder.bytes(player, None).expect("write");
        }
    }
    encoder.push(Header::Positive(9)).expect("write");
    encoder.bytes(terms, None).expect("write");
    out
}

/// The body of a `hello`, which is a record but no match.
fn hello_body(rng: &mut Rng) -> Vec<u8> {
    let mut out = Vec::new();
    let mut encoder = Encoder::from(&mut out);
    encoder.push(Header::Map(Some(5))).expect("write");
    for (key, value) in [(0, FORMAT_VERSION), (1, HELLO), (2, 1)] {
        encoder.push(Header::Positive(key)).expect("write");
        encoder.push(Header::Positive(value)).expect("write");
    }
    encoder.push(Header::Positive(3)).expect("write");
    encoder.bytes(&key(3), None).expect("write");
    encoder.push(Header::Positive(4)).expect("write");
    encoder.bytes(&rng.bytes::<8>(), None).expect("write");
    out
}

fn sides_of(rng: &mut Rng, sizes: (usize, usize)) -> [Vec<[u8; 32]>; 2] {
    [
        (0..sizes.0).map(|_| rng.bytes()).collect(),
        (0..sizes.1).map(|_| rng.bytes()).collect(),
    ]
}

fn sides_json(sides: &[Vec<[u8; 32]>; 2]) -> Json {
    json!(
        sides
            .iter()
            .map(|side| side.iter().map(|player| hex(player)).collect::<Vec<_>>())
            .collect::<Vec<_>>()
    )
}

/// A match case, signed by key `fill`: what it shows is its sides, and these terms or none.
fn a_match(
    name: String,
    group: &str,
    fill: u8,
    body: Vec<u8>,
    sides: &[Vec<[u8; 32]>; 2],
    terms: Option<(u64, bool)>,
) -> Json {
    let terms = terms.map_or(
        Json::Null,
        |(best_of, rated)| json!({ "best_of": best_of, "rated": rated }),
    );
    json!({
        "name": name,
        "group": group,
        "signer": hex(&key(fill)),
        "body": hex(&body),
        "shows": { "sides": sides_json(sides), "terms": terms },
    })
}

fn build() -> Vec<Json> {
    let mut rng = Rng(0x5307_7e12);
    let mut cases = Vec::new();

    // Every terms of version 1 between sides that both have players.
    for (fill, sizes) in [
        (1, (1, 1)),
        (2, (2, 2)),
        (3, (1, 2)),
        (4, (2, 1)),
        (5, (3, 1)),
    ] {
        for best_of in BEST_OF {
            for rated in [false, true] {
                let sides = sides_of(&mut rng, sizes);
                let body = match_body(&mut rng, fill, &sides, &version_1(best_of, rated));
                let name = format!(
                    "{}-v-{}-best-of-{best_of}-{}",
                    sizes.0,
                    sizes.1,
                    if rated { "rated" } else { "unrated" }
                );
                cases.push(a_match(
                    name,
                    SHOWN,
                    fill,
                    body,
                    &sides,
                    Some((best_of, rated)),
                ));
            }
        }
    }

    // One empty side, either one, against one to five players: shown unrated, never rated.
    for rated in [false, true] {
        let group = if rated { RATED_EMPTY } else { UNRATED_EMPTY };
        for empty in [0, 1] {
            for players in 1..=5 {
                for best_of in BEST_OF {
                    let sizes = if empty == 0 {
                        (0, players)
                    } else {
                        (players, 0)
                    };
                    let sides = sides_of(&mut rng, sizes);
                    let body = match_body(&mut rng, 6, &sides, &version_1(best_of, rated));
                    let name = format!("{}-v-{}-best-of-{best_of}", sizes.0, sizes.1);
                    let terms = (!rated).then_some((best_of, false));
                    cases.push(a_match(name, group, 6, body, &sides, terms));
                }
            }
        }
    }

    // Terms of another version, with version 1's fields or none.
    let versions = [0, 2, 3, 23, 24, 255, 256, 65_535, 65_536, u64::MAX];
    for version in versions {
        for with_fields in [true, false] {
            let terms = if with_fields {
                terms_map(&[
                    (0, Item::Uint(version)),
                    (1, Item::Uint(5)),
                    (2, Item::Uint(1)),
                ])
            } else {
                terms_map(&[(0, Item::Uint(version))])
            };
            let sides = sides_of(&mut rng, (1, 1));
            let body = match_body(&mut rng, 7, &sides, &terms);
            let name = format!(
                "version-{version}-{}",
                if with_fields { "with-fields" } else { "alone" }
            );
            cases.push(a_match(name, ANOTHER_VERSION, 7, body, &sides, None));
        }
    }

    // Terms that are no terms of any version, or version 1 terms not written as the layout says.
    let damaged: Vec<(&str, Vec<u8>)> = vec![
        ("empty", vec![]),
        ("a-number", vec![0x01]),
        ("an-empty-array", vec![0x80]),
        ("an-empty-map", vec![0xa0]),
        ("not-cbor", vec![0xff]),
        ("trailing-byte", [version_1(5, false), vec![0x00]].concat()),
        (
            "no-version",
            terms_map(&[(1, Item::Uint(5)), (2, Item::Uint(0))]),
        ),
        (
            "version-as-text",
            terms_map(&[(0, Item::Text("1")), (1, Item::Uint(5)), (2, Item::Uint(0))]),
        ),
        (
            "no-rated",
            terms_map(&[(0, Item::Uint(1)), (1, Item::Uint(5))]),
        ),
        (
            "no-best-of",
            terms_map(&[(0, Item::Uint(1)), (2, Item::Uint(0))]),
        ),
        (
            "rated-before-best-of",
            terms_map(&[(0, Item::Uint(1)), (2, Item::Uint(0)), (1, Item::Uint(5))]),
        ),
        (
            "an-extra-key",
            terms_map(&[
                (0, Item::Uint(1)),
                (1, Item::Uint(5)),
                (2, Item::Uint(0)),
                (3, Item::Uint(0)),
            ]),
        ),
        ("best-of-0", version_1(0, false)),
        ("best-of-2", version_1(2, false)),
        ("best-of-4", version_1(4, false)),
        ("best-of-9", version_1(9, true)),
        (
            "best-of-wide",
            terms_map(&[
                (0, Item::Uint(1)),
                (1, Item::WideUint(5)),
                (2, Item::Uint(0)),
            ]),
        ),
        (
            "rated-2",
            terms_map(&[(0, Item::Uint(1)), (1, Item::Uint(5)), (2, Item::Uint(2))]),
        ),
        (
            "rated-255",
            terms_map(&[(0, Item::Uint(1)), (1, Item::Uint(5)), (2, Item::Uint(255))]),
        ),
        (
            "rated-as-text",
            terms_map(&[
                (0, Item::Uint(1)),
                (1, Item::Uint(5)),
                (2, Item::Text("yes")),
            ]),
        ),
    ];
    for (name, terms) in damaged {
        let sides = sides_of(&mut rng, (1, 1));
        let body = match_body(&mut rng, 8, &sides, &terms);
        cases.push(a_match(name.to_owned(), DAMAGED, 8, body, &sides, None));
    }

    // Bodies that show no match.
    let others: Vec<(&str, Vec<u8>)> = vec![
        ("a-hello", hello_body(&mut rng)),
        ("empty", vec![]),
        ("a-number", vec![0x01]),
        ("an-empty-map", vec![0xa0]),
    ];
    for (name, body) in others {
        cases.push(json!({
            "name": name,
            "group": NOT_A_MATCH,
            "body": hex(&body),
            "shows": Json::Null,
        }));
    }

    cases
}

fn rendered() -> String {
    let file = json!({
        "about": "What a stored match record shows (core/FORMAT.md section 7, \"Showing a match\"). \
                  Written by core/tests/shown_matches.rs, each body with ciborium-ll, apart from \
                  the core. \"shows\" gives the match's two sides (player ids) and its terms, or \
                  null terms when they cannot be shown: another version, damaged, or rated with \
                  an empty side. It is null for a body that is no match. Each match also states its signer. Hex is lower case.",
        "cases": build(),
    });
    serde_json::to_string_pretty(&file).expect("json") + "\n"
}

struct Case {
    name: String,
    group: String,
    body: Vec<u8>,
    shows: Json,
}

fn file_cases() -> Vec<Case> {
    let text = std::fs::read_to_string(PATH).expect("vectors/shown-matches.json exists");
    let file: Json = serde_json::from_str(&text).expect("json");
    file["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .map(|case| Case {
            name: case["name"].as_str().expect("name").to_owned(),
            group: case["group"].as_str().expect("group").to_owned(),
            body: unhex(case["body"].as_str().expect("body")),
            shows: case["shows"].clone(),
        })
        .collect()
}

/// What the core shows for `body`, in the file's form.
fn shown(body: &[u8]) -> Json {
    let Ok(decoded) = record::decode(body) else {
        return Json::Null;
    };
    let Content::Match { sides, terms } = decoded.content else {
        return Json::Null;
    };
    let terms = terms::shown(&sides, &terms).map_or(
        Json::Null,
        |terms| json!({ "best_of": terms.best_of.games(), "rated": terms.rated }),
    );
    let sides: [Vec<[u8; 32]>; 2] = sides.map(|side| {
        side.iter()
            .map(|player: &PlayerId| *player.as_bytes())
            .collect()
    });
    json!({ "sides": sides_json(&sides), "terms": terms })
}

fn report(differ: &[String]) -> String {
    let lines: Vec<String> = differ
        .iter()
        .map(|name| format!("differs: {name}"))
        .collect();
    format!("{} cases differ:\n{}", differ.len(), lines.join("\n"))
}

fn differing(group: Option<&str>, holds: impl Fn(&Case) -> bool) -> Vec<String> {
    file_cases()
        .into_iter()
        .filter(|case| group.is_none_or(|group| case.group == group))
        .filter(|case| !holds(case))
        .map(|case| format!("{}/{}", case.group, case.name))
        .collect()
}

#[test]
fn shown_matches_file_matches() {
    let expected = std::fs::read_to_string(PATH).expect("vectors/shown-matches.json exists");
    assert!(
        expected == rendered(),
        "vectors/shown-matches.json differs from what the generator produces. Regenerate it: \
         ./bin/mise run core:test -- --test shown_matches -- --ignored regenerate"
    );
}

#[test]
#[ignore = "writes vectors/shown-matches.json"]
fn regenerate() {
    std::fs::write(PATH, rendered()).unwrap();
}

#[test]
fn each_case_shows_what_the_file_says() {
    let differ = differing(None, |case| shown(&case.body) == case.shows);
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn each_match_group_has_at_least_the_floor() {
    let cases = file_cases();
    let short: Vec<&str> = MATCH_GROUPS
        .into_iter()
        .filter(|group| cases.iter().filter(|case| case.group == *group).count() < FLOOR)
        .collect();
    assert!(short.is_empty(), "groups under {FLOOR} cases: {short:?}");
}

#[test]
fn every_match_case_decodes_as_a_match() {
    let differ = differing(None, |case| {
        let is_match = record::decode(&case.body)
            .is_ok_and(|decoded| matches!(decoded.content, Content::Match { .. }));
        is_match == (case.group != NOT_A_MATCH)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}
