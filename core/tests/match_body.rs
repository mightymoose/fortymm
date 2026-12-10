//! Building the body of a `match` (`record::match_`, FORMAT.md section 4, "Building"), against a
//! case file, `vectors/match-bodies.json`.
//!
//! The file is written by `build` below. Each case states what a match is built from: the
//! environment, signer, random value, clock, two sides and terms. A case that builds also states
//! its bytes, written here with `ciborium-ll`'s encoder, which shares no code with the core, and
//! its record id, hashed here with `sha2`. A case that is refused states why. The refusals are the
//! design's (section 4, "Rated needs two sides"): no player on either side, and rated terms with
//! an empty side; and a body longer than the decoder accepts, and a signer `hello` refuses.
//!
//! Each test checks a whole set and fails listing every case that differs, one `differs:` line
//! each, so that `./bin/mise run core:match-mutants` can count how many distinct cases catch each
//! wrong version of the builder (mutants/match/). A build that panics counts as differing.

use std::panic::{self, AssertUnwindSafe};

use ciborium_ll::{Encoder, Header};
use fortymm_core::PlayerId;
use fortymm_core::record::{self, BadMatch, ClockReading, Content, Environment};
use fortymm_core::terms::{self, BestOf, Terms};
use p256::elliptic_curve::sec1::ToEncodedPoint;
use serde_json::{Value as Json, json};
use sha2::{Digest, Sha256};

const PATH: &str = "vectors/match-bodies.json";
const FLOOR: usize = 20;
const LIMIT: usize = 4096;

// The layout, written out a second time from FORMAT.md sections 4 and 7.
const FORMAT_VERSION: u64 = 1;
const MATCH: u64 = 3;
const BEST_OF: [u64; 4] = [1, 3, 5, 7];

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

/// Real compressed P-256 keys, from fixed scalars, of both parities.
fn keys() -> Vec<[u8; 33]> {
    (1..=12u8)
        .map(|fill| {
            let secret = p256::SecretKey::from_bytes(&[fill; 32].into()).expect("a valid scalar");
            secret
                .public_key()
                .to_encoded_point(true)
                .as_bytes()
                .try_into()
                .expect("33 bytes")
        })
        .collect()
}

/// What a match is built from.
#[derive(Clone)]
struct Inputs {
    environment: u64,
    signer: Vec<u8>,
    random: [u8; 8],
    clock: Option<u64>,
    sides: [Vec<[u8; 32]>; 2],
    best_of: u64,
    rated: bool,
}

/// The bytes `ciborium-ll` writes for the body these inputs make, terms included.
fn written(inputs: &Inputs) -> Vec<u8> {
    let mut terms = Vec::new();
    let mut encoder = Encoder::from(&mut terms);
    for header in [
        Header::Map(Some(3)),
        Header::Positive(0),
        Header::Positive(1),
        Header::Positive(1),
        Header::Positive(inputs.best_of),
        Header::Positive(2),
        Header::Positive(u64::from(inputs.rated)),
    ] {
        encoder.push(header).expect("write");
    }

    let mut out = Vec::new();
    let mut encoder = Encoder::from(&mut out);
    let fields = 7 + usize::from(inputs.clock.is_some());
    encoder.push(Header::Map(Some(fields))).expect("write");
    for (key, value) in [(0, FORMAT_VERSION), (1, MATCH), (2, inputs.environment)] {
        encoder.push(Header::Positive(key)).expect("write");
        encoder.push(Header::Positive(value)).expect("write");
    }
    encoder.push(Header::Positive(3)).expect("write");
    encoder.bytes(&inputs.signer, None).expect("write");
    encoder.push(Header::Positive(4)).expect("write");
    encoder.bytes(&inputs.random, None).expect("write");
    if let Some(clock) = inputs.clock {
        encoder.push(Header::Positive(5)).expect("write");
        encoder.push(Header::Positive(clock)).expect("write");
    }
    encoder.push(Header::Positive(8)).expect("write");
    encoder.push(Header::Array(Some(2))).expect("write");
    for side in &inputs.sides {
        encoder
            .push(Header::Array(Some(side.len())))
            .expect("write");
        for player in side {
            encoder.bytes(player, None).expect("write");
        }
    }
    encoder.push(Header::Positive(9)).expect("write");
    encoder.bytes(&terms, None).expect("write");
    out
}

fn inputs_json(inputs: &Inputs) -> Json {
    let side = |side: &Vec<[u8; 32]>| side.iter().map(|player| hex(player)).collect::<Vec<_>>();
    let mut fields = json!({
        "environment": inputs.environment,
        "signer": hex(&inputs.signer),
        "random": hex(&inputs.random),
        "sides": [side(&inputs.sides[0]), side(&inputs.sides[1])],
        "best_of": inputs.best_of,
        "rated": inputs.rated,
    });
    if let Some(clock) = inputs.clock {
        fields["clock"] = json!(clock);
    }
    fields
}

fn good(name: String, inputs: &Inputs) -> Json {
    let body = written(inputs);
    assert!(body.len() <= LIMIT, "{name} is a good case over the limit");
    json!({
        "name": name,
        "inputs": inputs_json(inputs),
        "body": hex(&body),
        "id": hex(&Sha256::digest(&body)),
    })
}

fn refused(name: String, inputs: &Inputs, reason: &str) -> Json {
    json!({"name": name, "inputs": inputs_json(inputs), "refused": reason})
}

/// Environments and clocks on each side of the boundaries where a CBOR head grows, and past what
/// a JS number holds exactly.
const ENVIRONMENTS: [u64; 10] = [
    1,
    2,
    3,
    0,
    24,
    256,
    65_536,
    4_294_967_296,
    (1 << 53) + 1,
    u64::MAX,
];
const CLOCKS: [Option<u64>; 9] = [
    None,
    Some(0),
    Some(1_765_000_000_000),
    Some(23),
    Some(255),
    Some(65_535),
    Some(4_294_967_295),
    Some((1 << 53) + 1),
    Some(u64::MAX),
];

/// The players on each side, by count. Sides of 23 and 24 are each side of the boundary where
/// an array's head grows.
const SHAPES: [(usize, usize); 12] = [
    (1, 1),
    (2, 2),
    (1, 2),
    (2, 1),
    (3, 3),
    (23, 24),
    (1, 0),
    (0, 1),
    (2, 0),
    (0, 2),
    (24, 0),
    (0, 23),
];

struct Maker {
    rng: Rng,
    keys: Vec<[u8; 33]>,
    n: usize,
}

impl Maker {
    fn inputs(&mut self, shape: (usize, usize), best_of: u64, rated: bool) -> Inputs {
        let at = self.n;
        self.n += 1;
        let mut side = |count: usize| (0..count).map(|_| self.rng.bytes()).collect();
        let sides = [side(shape.0), side(shape.1)];
        Inputs {
            environment: ENVIRONMENTS[at % ENVIRONMENTS.len()],
            signer: self.keys[at % self.keys.len()].to_vec(),
            random: self.rng.bytes(),
            clock: CLOCKS[at % CLOCKS.len()],
            sides,
            best_of,
            rated,
        }
    }
}

type Way = ((usize, usize), u64, Option<u64>);

/// The longest body any match fits in, and the shortest any is refused for, each with every way
/// to make a body of that length: a shape, an environment and a clock. A length depends on how
/// many players each side has, not on who they are. The signer, random value and terms are of
/// fixed lengths, so not every length can be made; with this layout the limit itself cannot.
fn edges_of_the_limit() -> [(usize, Vec<Way>); 2] {
    let ways = ways_near_the_limit();
    let longest = ways
        .iter()
        .map(|(length, _)| *length)
        .filter(|length| *length <= LIMIT)
        .max()
        .expect("some match fits");
    let shortest = ways
        .iter()
        .map(|(length, _)| *length)
        .filter(|length| *length > LIMIT)
        .min()
        .expect("some match is too large");
    [longest, shortest].map(|edge| {
        let of_edge = ways
            .iter()
            .filter(|(length, _)| *length == edge)
            .map(|(_, way)| *way)
            .collect();
        (edge, of_edge)
    })
}

fn ways_near_the_limit() -> Vec<(usize, Way)> {
    let mut ways = Vec::new();
    for players in 110..=125 {
        for split in [0, 1, 23, 24, players / 2, players - 1, players] {
            let shape = (split, players - split);
            for environment in ENVIRONMENTS {
                for clock in CLOCKS {
                    let inputs = Inputs {
                        environment,
                        signer: vec![0x02; 33],
                        random: [0; 8],
                        clock,
                        sides: [vec![[0; 32]; shape.0], vec![[0; 32]; shape.1]],
                        best_of: 1,
                        rated: false,
                    };
                    let way = (written(&inputs).len(), (shape, environment, clock));
                    if !ways.contains(&way) {
                        ways.push(way);
                    }
                }
            }
        }
    }
    ways
}

fn build() -> Json {
    let mut maker = Maker {
        rng: Rng(20_261_210),
        keys: keys(),
        n: 0,
    };
    let mut cases = Vec::new();

    // Every shape with every terms its sides allow, twice over.
    for round in 0..2 {
        for shape in SHAPES {
            for best_of in BEST_OF {
                for rated in [false, true] {
                    let inputs = maker.inputs(shape, best_of, rated);
                    let name = format!(
                        "{}-v-{}-best-of-{best_of}-{}-{round}",
                        shape.0,
                        shape.1,
                        if rated { "rated" } else { "unrated" }
                    );
                    if rated && (shape.0 == 0 || shape.1 == 0) {
                        cases.push(refused(name, &inputs, "rated-with-an-empty-side"));
                    } else {
                        cases.push(good(name, &inputs));
                    }
                }
            }
        }
    }

    // One player named twice: on both sides, and twice on one side.
    for n in 0..FLOOR {
        let mut inputs = maker.inputs((1, 2), BEST_OF[n % 4], n % 2 == 0);
        inputs.sides[1][n % 2] = inputs.sides[0][0];
        cases.push(good(format!("player-on-both-sides-{n}"), &inputs));

        let mut inputs = maker.inputs((2, 1), BEST_OF[n % 4], n % 2 == 1);
        let side = n % 2;
        inputs.sides = if side == 0 {
            [inputs.sides[0].clone(), inputs.sides[1].clone()]
        } else {
            [inputs.sides[1].clone(), inputs.sides[0].clone()]
        };
        inputs.sides[side][1] = inputs.sides[side][0];
        cases.push(good(
            format!("player-twice-on-side-{}-{n}", side + 1),
            &inputs,
        ));
    }

    // No player on either side.
    for n in 0..24 {
        let mut inputs = maker.inputs((0, 0), BEST_OF[n % 4], n % 2 == 0);
        inputs.sides = [vec![], vec![]];
        cases.push(refused(format!("no-players-{n}"), &inputs, "no-players"));
    }

    // The longest bodies any match fits in, which build, and the shortest any is refused for.
    let [longest, shortest] = edges_of_the_limit();
    for ((length, ways), reason) in [(longest, None), (shortest, Some("too-large"))] {
        for n in 0..24 {
            let (shape, environment, clock) = ways[n % ways.len()];
            let both_sides = shape.0 > 0 && shape.1 > 0;
            let inputs = Inputs {
                environment,
                clock,
                ..maker.inputs(shape, BEST_OF[n % 4], both_sides && n % 2 == 0)
            };
            let name = format!("length-{length}-{}-v-{}-{n}", shape.0, shape.1);
            cases.push(match reason {
                None => good(name, &inputs),
                Some(reason) => refused(name, &inputs, reason),
            });
        }
    }

    // Far over the limit.
    for n in 0..FLOOR {
        let inputs = maker.inputs((150 + n, n), BEST_OF[n % 4], n > 0);
        cases.push(refused(format!("far-too-large-{n}"), &inputs, "too-large"));
    }

    // Signers `hello` refuses: another first byte, another length.
    for n in 0..24 {
        let mut inputs = maker.inputs((1, 1), BEST_OF[n % 4], n % 2 == 0);
        match n % 4 {
            0 => inputs.signer[0] = 0x04,
            1 => inputs.signer[0] = [0x00, 0x01, 0x05, 0xff][n / 4 % 4],
            2 => inputs.signer.truncate(32),
            _ => inputs.signer.push(0),
        }
        cases.push(refused(format!("bad-signer-{n}"), &inputs, "signer"));
    }

    json!({
        "about": "Match bodies and what each is built from (core/FORMAT.md section 4, \
                  \"Building\"). Written by core/tests/match_body.rs: each body with ciborium-ll, \
                  apart from the core, and each id with sha2. A case that is refused states why \
                  instead. Hex is lower case.",
        "cases": cases,
    })
}

fn rendered() -> String {
    let mut text = serde_json::to_string_pretty(&build()).unwrap();
    text.push('\n');
    text
}

/// A case as the file gives it.
struct Case {
    name: String,
    inputs: Inputs,
    /// The body and the record id, or the reason it is refused.
    expected: Result<(Vec<u8>, Vec<u8>), String>,
}

fn file_cases() -> Vec<Case> {
    let file: Json = serde_json::from_str(&std::fs::read_to_string(PATH).expect(PATH)).expect(PATH);
    file["cases"]
        .as_array()
        .expect("cases")
        .iter()
        .map(|case| {
            let stated = &case["inputs"];
            let side = |side: &Json| {
                side.as_array()
                    .expect("a side")
                    .iter()
                    .map(|player| {
                        unhex(player.as_str().expect("hex"))
                            .try_into()
                            .expect("32 bytes")
                    })
                    .collect()
            };
            let inputs = Inputs {
                environment: stated["environment"].as_u64().expect("environment"),
                signer: unhex(stated["signer"].as_str().expect("signer")),
                random: unhex(stated["random"].as_str().expect("random"))
                    .try_into()
                    .expect("8 bytes"),
                clock: stated
                    .get("clock")
                    .map(|clock| clock.as_u64().expect("clock")),
                sides: [side(&stated["sides"][0]), side(&stated["sides"][1])],
                best_of: stated["best_of"].as_u64().expect("best of"),
                rated: stated["rated"].as_bool().expect("rated"),
            };
            let expected = match case.get("refused") {
                Some(reason) => Err(reason.as_str().expect("a reason").to_owned()),
                None => Ok((
                    unhex(case["body"].as_str().expect("body")),
                    unhex(case["id"].as_str().expect("id")),
                )),
            };
            Case {
                name: case["name"].as_str().expect("name").to_owned(),
                inputs,
                expected,
            }
        })
        .collect()
}

fn good_cases() -> Vec<Case> {
    file_cases()
        .into_iter()
        .filter(|case| case.expected.is_ok())
        .collect()
}

fn refused_cases() -> Vec<Case> {
    file_cases()
        .into_iter()
        .filter(|case| case.expected.is_err())
        .collect()
}

fn the_terms(inputs: &Inputs) -> Terms {
    Terms {
        best_of: BestOf::from_games(inputs.best_of).expect("a case's best of is one of the four"),
        rated: inputs.rated,
    }
}

/// Build from a case's inputs, with a panic read as `None`.
fn built(inputs: &Inputs) -> Option<Result<Vec<u8>, BadMatch>> {
    panic::catch_unwind(AssertUnwindSafe(|| {
        record::match_(
            &inputs.signer,
            Environment(inputs.environment),
            inputs.random,
            inputs.clock.map(ClockReading::from_unix_millis),
            inputs
                .sides
                .clone()
                .map(|side| side.into_iter().map(PlayerId::from_bytes).collect()),
            the_terms(inputs),
        )
    }))
    .ok()
}

fn body(case: &Case) -> Option<Vec<u8>> {
    built(&case.inputs)?.ok()
}

/// How the file names each reason.
fn reason_name(reason: BadMatch) -> &'static str {
    match reason {
        BadMatch::Signer => "signer",
        BadMatch::NoPlayers => "no-players",
        BadMatch::RatedWithAnEmptySide => "rated-with-an-empty-side",
        BadMatch::TooLarge => "too-large",
    }
}

fn differing(cases: &[Case], holds: impl Fn(&Case) -> bool) -> Vec<String> {
    cases
        .iter()
        .filter(|case| !holds(case))
        .map(|case| case.name.clone())
        .collect()
}

fn report(differ: &[String]) -> String {
    let lines: Vec<String> = differ
        .iter()
        .map(|name| format!("differs: {name}"))
        .collect();
    format!("{} cases differ:\n{}", differ.len(), lines.join("\n"))
}

#[test]
fn match_bodies_file_matches() {
    let expected = std::fs::read_to_string(PATH).expect("vectors/match-bodies.json exists");
    assert!(
        expected == rendered(),
        "vectors/match-bodies.json differs from what the generator produces. Before the first \
         release, regenerate it: ./bin/mise run core:test -- --test match_body -- --ignored \
         regenerate"
    );
}

#[test]
#[ignore = "writes vectors/match-bodies.json"]
fn regenerate() {
    std::fs::write(PATH, rendered()).unwrap();
}

#[test]
fn building_each_good_case_gives_its_bytes() {
    let differ = differing(&good_cases(), |case| {
        body(case).as_ref() == case.expected.as_ref().ok().map(|(bytes, _)| bytes)
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_built_body_has_the_record_id_the_case_states() {
    let differ = differing(&good_cases(), |case| {
        body(case).is_some_and(|body| {
            case.expected
                .as_ref()
                .is_ok_and(|(_, id)| record::id(&body).as_bytes().as_slice() == id.as_slice())
        })
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_built_body_decodes_to_the_sides_it_was_given() {
    let differ = differing(&good_cases(), |case| {
        body(case).is_some_and(|body| {
            record::decode(&body).is_ok_and(|decoded| match decoded.content {
                Content::Match { sides, .. } => {
                    sides.map(|side| side.iter().map(|p| *p.as_bytes()).collect::<Vec<_>>())
                        == case.inputs.sides
                }
                _ => false,
            })
        })
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn every_built_body_decodes_to_terms_that_read_as_the_terms_it_was_given() {
    let differ = differing(&good_cases(), |case| {
        body(case).is_some_and(|body| {
            record::decode(&body).is_ok_and(|decoded| match decoded.content {
                Content::Match { terms, .. } => terms::read(&terms) == Ok(the_terms(&case.inputs)),
                _ => false,
            })
        })
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn each_refused_case_is_refused_for_the_reason_it_states() {
    let differ = differing(&refused_cases(), |case| {
        built(&case.inputs).is_some_and(|result| {
            result.is_err_and(|reason| {
                case.expected.as_ref().err() == Some(&reason_name(reason).to_owned())
            })
        })
    });
    assert!(differ.is_empty(), "{}", report(&differ));
}

#[test]
fn each_reason_is_in_the_refused_cases_at_least_the_floor() {
    let refused = refused_cases();
    let short: Vec<&str> = [
        BadMatch::Signer,
        BadMatch::NoPlayers,
        BadMatch::RatedWithAnEmptySide,
        BadMatch::TooLarge,
    ]
    .map(reason_name)
    .into_iter()
    .filter(|name| {
        refused
            .iter()
            .filter(|case| {
                case.expected
                    .as_ref()
                    .err()
                    .is_some_and(|reason| reason == name)
            })
            .count()
            < FLOOR
    })
    .collect();
    assert!(
        short.is_empty(),
        "fewer than {FLOOR} cases refused for: {short:?}"
    );
}

#[test]
fn the_cases_have_each_edge_at_least_the_floor() {
    let good = good_cases();
    let refused = refused_cases();
    let [(longest, _), (shortest, _)] = edges_of_the_limit();
    let length = |case: &Case| written(&case.inputs).len();
    let count =
        |cases: &[Case], holds: &dyn Fn(&Case) -> bool| cases.iter().filter(|c| holds(c)).count();
    let short: Vec<&str> = [
        (
            "a good case with no player on the first side",
            count(&good, &|c| c.inputs.sides[0].is_empty()),
        ),
        (
            "a good case with no player on the second side",
            count(&good, &|c| c.inputs.sides[1].is_empty()),
        ),
        ("a rated good case", count(&good, &|c| c.inputs.rated)),
        (
            "an unrated good case with both sides",
            count(&good, &|c| {
                !c.inputs.rated && c.inputs.sides.iter().all(|s| !s.is_empty())
            }),
        ),
        (
            "a good case with a side of 2 or more",
            count(&good, &|c| c.inputs.sides.iter().any(|s| s.len() >= 2)),
        ),
        (
            "a good case with a player on both sides",
            count(&good, &|c| {
                c.inputs.sides[0]
                    .iter()
                    .any(|p| c.inputs.sides[1].contains(p))
            }),
        ),
        (
            "a good case with a player twice on one side",
            count(&good, &|c| {
                c.inputs
                    .sides
                    .iter()
                    .any(|s| (1..s.len()).any(|at| s[..at].contains(&s[at])))
            }),
        ),
        (
            "a good case of the longest length any match fits in",
            count(&good, &|c| length(c) == longest),
        ),
        (
            "a refused case of the shortest length any match is refused for",
            count(&refused, &|c| length(c) == shortest),
        ),
        (
            "a rated refusal with no player on the first side",
            count(&refused, &|c| {
                c.inputs.rated && c.inputs.sides[0].is_empty() && !c.inputs.sides[1].is_empty()
            }),
        ),
        (
            "a rated refusal with no player on the second side",
            count(&refused, &|c| {
                c.inputs.rated && c.inputs.sides[1].is_empty() && !c.inputs.sides[0].is_empty()
            }),
        ),
        (
            "a good case with no clock",
            count(&good, &|c| c.inputs.clock.is_none()),
        ),
        (
            "a good case past 2^53",
            count(&good, &|c| {
                c.inputs.environment > 1 << 53 || c.inputs.clock.is_some_and(|t| t > 1 << 53)
            }),
        ),
    ]
    .into_iter()
    .filter(|(_, count)| *count < FLOOR)
    .map(|(what, _)| what)
    .collect();
    assert!(short.is_empty(), "fewer than {FLOOR} of: {short:?}");
}

#[test]
fn the_good_cases_have_every_terms_of_version_1() {
    let good = good_cases();
    let missing: Vec<(u64, bool)> = BEST_OF
        .into_iter()
        .flat_map(|best_of| [(best_of, false), (best_of, true)])
        .filter(|&(best_of, rated)| {
            !good
                .iter()
                .any(|case| case.inputs.best_of == best_of && case.inputs.rated == rated)
        })
        .collect();
    assert!(
        missing.is_empty(),
        "no good case has the terms: {missing:?}"
    );
}
