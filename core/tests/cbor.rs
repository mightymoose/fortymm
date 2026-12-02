//! The strict decoder (FORMAT.md section 3) against a second reader built on `ciborium-ll`, which
//! reads CBOR heads and leaves every rule of the profile to `Rules` below, one rule at a time.
//!
//! The corpus is fixed by its seeds: random bytes, encoded random values, byte-level mutations of
//! those, and encodings with one deliberate flaw each. The wrong versions are the second reader
//! with one rule loosened; each must disagree with the decoder on enough of the corpus, which shows
//! the corpus can tell that mistake from the profile. The floors make sure every refusal reason
//! and every type of value is there in numbers.

use std::collections::HashMap;
use std::sync::OnceLock;

use ciborium_ll::{Decoder, Encoder, Header};
use fortymm_core::cbor::{self, CborError, Value};

const FLOOR: usize = 20;

/// FORMAT.md's limit, written here rather than taken from the crate, so the second reader checks
/// the depth rule on its own.
const MAX_DEPTH: usize = 16;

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

    fn bytes(&mut self, count: usize) -> Vec<u8> {
        (0..count).map(|_| self.next() as u8).collect()
    }
}

#[derive(Clone, Copy, PartialEq)]
enum Foreign {
    Negative,
    Text,
    Tag,
    Float,
    Simple,
}

#[derive(Clone, Copy, PartialEq)]
enum Keys {
    Rising,
    RepeatAllowed,
    FallingAllowed,
}

/// The profile's rules, each separately. `PROFILE` is the profile; a wrong version loosens one.
#[derive(Clone, Copy)]
struct Rules {
    shortest: bool,
    definite: bool,
    foreign: Option<Foreign>,
    keys: Keys,
    max_depth: usize,
    nothing_after: bool,
}

const PROFILE: Rules = Rules {
    shortest: true,
    definite: true,
    foreign: None,
    keys: Keys::Rising,
    max_depth: MAX_DEPTH,
    nothing_after: true,
};

/// Stands in for an item outside the profile that a loosened rule let through.
fn foreign_item() -> Value {
    Value::Array(vec![])
}

struct Second<'a> {
    input: &'a [u8],
    decoder: Decoder<&'a [u8]>,
    rules: Rules,
}

impl<'a> Second<'a> {
    fn pull(&mut self) -> Option<Header> {
        let start = self.decoder.offset();
        let header = self.decoder.pull().ok()?;
        if self.rules.shortest {
            let mut written = Vec::new();
            Encoder::from(&mut written).push(header).ok()?;
            if written != self.input[start..self.decoder.offset()] {
                return None;
            }
        }
        Some(header)
    }

    fn take(&mut self, length: usize) -> Option<Vec<u8>> {
        if length > self.input.len() - self.decoder.offset() {
            return None;
        }
        let mut bytes = vec![0; length];
        ciborium_io::Read::read_exact(&mut self.decoder, &mut bytes).ok()?;
        Some(bytes)
    }

    fn at_break(&mut self) -> Option<bool> {
        let header = self.pull()?;
        if header == Header::Break {
            return Some(true);
        }
        self.decoder.push(header);
        Some(false)
    }

    fn key(&mut self, previous: Option<u64>) -> Option<u64> {
        let Header::Positive(key) = self.pull()? else {
            return None;
        };
        let fits = match (previous, self.rules.keys) {
            (None, _) => true,
            (Some(p), Keys::Rising) => key > p,
            (Some(p), Keys::RepeatAllowed) => key >= p,
            (Some(p), Keys::FallingAllowed) => key != p,
        };
        fits.then_some(key)
    }

    fn item(&mut self, depth: usize) -> Option<Value> {
        if depth > self.rules.max_depth {
            return None;
        }
        let indefinite = !self.rules.definite;
        let foreign = self.rules.foreign;
        match self.pull()? {
            Header::Positive(n) => Some(Value::Uint(n)),
            Header::Bytes(Some(length)) => Some(Value::Bytes(self.take(length)?)),
            Header::Array(Some(count)) => {
                let mut items = Vec::new();
                for _ in 0..count {
                    items.push(self.item(depth + 1)?);
                }
                Some(Value::Array(items))
            }
            Header::Map(Some(count)) => {
                let mut entries: Vec<(u64, Value)> = Vec::new();
                for _ in 0..count {
                    let key = self.key(entries.last().map(|e| e.0))?;
                    entries.push((key, self.item(depth + 1)?));
                }
                Some(Value::Map(entries))
            }
            Header::Bytes(None) if indefinite => {
                let mut bytes = Vec::new();
                while !self.at_break()? {
                    let Header::Bytes(Some(length)) = self.pull()? else {
                        return None;
                    };
                    bytes.extend(self.take(length)?);
                }
                Some(Value::Bytes(bytes))
            }
            Header::Array(None) if indefinite => {
                let mut items = Vec::new();
                while !self.at_break()? {
                    items.push(self.item(depth + 1)?);
                }
                Some(Value::Array(items))
            }
            Header::Map(None) if indefinite => {
                let mut entries: Vec<(u64, Value)> = Vec::new();
                while !self.at_break()? {
                    let key = self.key(entries.last().map(|e| e.0))?;
                    entries.push((key, self.item(depth + 1)?));
                }
                Some(Value::Map(entries))
            }
            Header::Negative(_) if foreign == Some(Foreign::Negative) => Some(foreign_item()),
            Header::Text(Some(length)) if foreign == Some(Foreign::Text) => {
                self.take(length)?;
                Some(foreign_item())
            }
            Header::Tag(_) if foreign == Some(Foreign::Tag) => {
                self.item(depth)?;
                Some(foreign_item())
            }
            Header::Float(_) if foreign == Some(Foreign::Float) => Some(foreign_item()),
            Header::Simple(_) if foreign == Some(Foreign::Simple) => Some(foreign_item()),
            _ => None,
        }
    }
}

/// What the second reader makes of `input` under `rules`: the value, or `None` for refused.
fn second(input: &[u8], rules: Rules) -> Option<Value> {
    let mut reader = Second {
        input,
        decoder: Decoder::from(input),
        rules,
    };
    let value = reader.item(0)?;
    let filled = reader.decoder.offset() == input.len();
    (filled || !rules.nothing_after).then_some(value)
}

/// A random value, often shaped like a record body: integer-keyed maps holding 8-, 32- and
/// 33-byte strings. Some are chains of arrays around the nesting limit.
fn random_value(rng: &mut Rng, depth: usize) -> Value {
    if depth == 0 && rng.below(20) == 0 {
        let chain = MAX_DEPTH - 2 + rng.below(4);
        return (0..chain).fold(Value::Uint(rng.next() % 30), |v, _| Value::Array(vec![v]));
    }
    match rng.below(if depth > 3 { 2 } else { 4 }) {
        0 => Value::Uint(match rng.below(5) {
            0 => rng.next() % 24,
            1 => rng.next() % 256,
            2 => rng.next() % 65_536,
            3 => rng.next() % (1 << 32),
            _ => rng.next(),
        }),
        1 => {
            let length = [8, 32, 33, rng.below(40)][rng.below(4)];
            Value::Bytes(rng.bytes(length))
        }
        2 => Value::Array(
            (0..rng.below(5))
                .map(|_| random_value(rng, depth + 1))
                .collect(),
        ),
        _ => {
            let mut key = rng.next() % 3;
            let mut entries = Vec::new();
            for _ in 0..rng.below(6) {
                entries.push((key, random_value(rng, depth + 1)));
                key += 1 + rng.next() % if rng.below(4) == 0 { 300 } else { 3 };
            }
            Value::Map(entries)
        }
    }
}

/// One deliberate departure from the profile, written into an otherwise canonical encoding.
#[derive(Clone, Copy)]
enum Flaw {
    LongerHead,
    Indefinite,
    Foreign(Foreign),
    RepeatedKey,
    FallingKeys,
    Trailing,
    OneTooDeep,
}

const FLAWS: [Flaw; 11] = [
    Flaw::LongerHead,
    Flaw::Indefinite,
    Flaw::Foreign(Foreign::Negative),
    Flaw::Foreign(Foreign::Text),
    Flaw::Foreign(Foreign::Tag),
    Flaw::Foreign(Foreign::Float),
    Flaw::Foreign(Foreign::Simple),
    Flaw::RepeatedKey,
    Flaw::FallingKeys,
    Flaw::Trailing,
    Flaw::OneTooDeep,
];

fn head(out: &mut Vec<u8>, major: u8, argument: u64, longer: bool) {
    let top = major << 5;
    let size = match argument {
        0..24 => 0,
        24..=0xff => 1,
        0x100..=0xffff => 2,
        0x1_0000..=0xffff_ffff => 3,
        _ => 4,
    } + usize::from(longer);
    match size.min(4) {
        0 => out.push(top | argument as u8),
        1 => out.extend([top | 24, argument as u8]),
        2 => out.extend([[top | 25].as_slice(), &(argument as u16).to_be_bytes()].concat()),
        3 => out.extend([[top | 26].as_slice(), &(argument as u32).to_be_bytes()].concat()),
        _ => out.extend([[top | 27].as_slice(), &argument.to_be_bytes()].concat()),
    }
}

/// How deep the deepest value inside `value` sits, `value` itself at 0. An empty array or map holds
/// nothing, so it adds no depth.
fn depth(value: &Value) -> usize {
    let below = |inner: &Value| 1 + depth(inner);
    match value {
        Value::Uint(_) | Value::Bytes(_) => 0,
        Value::Array(items) => items.iter().map(below).max().unwrap_or(0),
        Value::Map(entries) => entries.iter().map(|(_, v)| below(v)).max().unwrap_or(0),
    }
}

/// The nodes of `value` in encoding order, the order `write_flawed` counts them in.
fn preorder<'a>(value: &'a Value, out: &mut Vec<&'a Value>) {
    out.push(value);
    match value {
        Value::Uint(_) | Value::Bytes(_) => {}
        Value::Array(items) => items.iter().for_each(|item| preorder(item, out)),
        Value::Map(entries) => entries.iter().for_each(|(_, item)| preorder(item, out)),
    }
}

/// Whether `flaw` written at `node` departs from the profile.
fn takes(node: &Value, flaw: Flaw) -> bool {
    match (flaw, node) {
        (Flaw::LongerHead, Value::Uint(n)) => *n <= u64::from(u32::MAX),
        (Flaw::LongerHead | Flaw::Foreign(_), _) => true,
        (Flaw::Indefinite, Value::Uint(_)) => false,
        (Flaw::Indefinite, _) => true,
        (Flaw::RepeatedKey | Flaw::FallingKeys, Value::Map(entries)) => entries.len() >= 2,
        _ => false,
    }
}

/// Encode `value`, putting `flaw` at node number `at` in encoding order.
fn write_flawed(value: &Value, flaw: Flaw, at: &mut isize, out: &mut Vec<u8>) {
    let here = *at == 0;
    *at -= 1;
    let longer = here && matches!(flaw, Flaw::LongerHead);
    let indefinite = here && matches!(flaw, Flaw::Indefinite);
    if here && let Flaw::Foreign(kind) = flaw {
        out.extend(match kind {
            Foreign::Negative => vec![0x20],
            Foreign::Text => vec![0x61, b'a'],
            Foreign::Tag => vec![0xc2, 0x40],
            Foreign::Float => vec![0xf9, 0x3c, 0x00],
            Foreign::Simple => vec![0xf5],
        });
        return;
    }
    match value {
        Value::Uint(n) => head(out, 0, *n, longer),
        Value::Bytes(bytes) if indefinite => {
            out.push(0x5f);
            head(out, 2, bytes.len() as u64, false);
            out.extend(bytes);
            out.push(0xff);
        }
        Value::Bytes(bytes) => {
            head(out, 2, bytes.len() as u64, longer);
            out.extend(bytes);
        }
        Value::Array(items) => {
            if indefinite {
                out.push(0x9f);
            } else {
                head(out, 4, items.len() as u64, longer);
            }
            for item in items {
                write_flawed(item, flaw, at, out);
            }
            if indefinite {
                out.push(0xff);
            }
        }
        Value::Map(entries) => {
            let mut keys: Vec<u64> = entries.iter().map(|e| e.0).collect();
            if here && keys.len() >= 2 {
                match flaw {
                    Flaw::RepeatedKey => keys[1] = keys[0],
                    Flaw::FallingKeys => keys.swap(0, 1),
                    _ => {}
                }
            }
            if indefinite {
                out.push(0xbf);
            } else {
                head(out, 5, entries.len() as u64, longer);
            }
            for (key, (_, item)) in keys.into_iter().zip(entries) {
                head(out, 0, key, false);
                write_flawed(item, flaw, at, out);
            }
            if indefinite {
                out.push(0xff);
            }
        }
    }
}

/// `value` encoded with `flaw`, or `None` when no node of `value` can take it.
fn flawed(rng: &mut Rng, value: &Value, flaw: Flaw) -> Option<Vec<u8>> {
    match flaw {
        Flaw::Trailing => Some([cbor::encode(value), vec![rng.next() as u8]].concat()),
        Flaw::OneTooDeep => {
            let wraps = (MAX_DEPTH + 1).saturating_sub(depth(value));
            Some([vec![0x81; wraps], cbor::encode(value)].concat())
        }
        _ => {
            let mut nodes = Vec::new();
            preorder(value, &mut nodes);
            let places: Vec<usize> = (0..nodes.len())
                .filter(|&n| takes(nodes[n], flaw))
                .collect();
            if places.is_empty() {
                return None;
            }
            let mut out = Vec::new();
            let at = places[rng.below(places.len())];
            write_flawed(value, flaw, &mut (at as isize), &mut out);
            Some(out)
        }
    }
}

fn mutated(rng: &mut Rng, mut bytes: Vec<u8>) -> Vec<u8> {
    for _ in 0..1 + rng.below(3) {
        if bytes.is_empty() {
            break;
        }
        let at = rng.below(bytes.len());
        match rng.below(5) {
            0 => bytes[at] ^= 1 << rng.below(8),
            1 => bytes[at] = rng.next() as u8,
            2 => bytes.insert(at, rng.next() as u8),
            3 => {
                bytes.remove(at);
            }
            _ => bytes.truncate(at),
        }
    }
    bytes
}

struct Corpus {
    inputs: Vec<Vec<u8>>,
    /// Which of `inputs` are mutations of encoded values.
    mutations: std::ops::Range<usize>,
    /// Which of `inputs` carry one deliberate flaw.
    flawed: std::ops::Range<usize>,
}

fn corpus() -> &'static Corpus {
    static CORPUS: OnceLock<Corpus> = OnceLock::new();
    CORPUS.get_or_init(|| {
        let mut rng = Rng(42);
        let values: Vec<Value> = (0..20_000).map(|_| random_value(&mut rng, 0)).collect();
        let mut inputs: Vec<Vec<u8>> = (0..200_000)
            .map(|_| {
                let length = rng.below(64);
                rng.bytes(length)
            })
            .collect();
        inputs.extend(values.iter().map(cbor::encode));
        let start = inputs.len();
        for _ in 0..300_000 {
            let value = &values[rng.below(values.len())];
            inputs.push(mutated(&mut rng, cbor::encode(value)));
        }
        let mutations = start..inputs.len();
        for value in values.iter().take(5_000) {
            for flaw in FLAWS {
                inputs.extend(flawed(&mut rng, value, flaw));
            }
        }
        let flawed = mutations.end..inputs.len();
        Corpus {
            inputs,
            mutations,
            flawed,
        }
    })
}

fn wrong_version_disagreements(rules: Rules) -> usize {
    corpus()
        .inputs
        .iter()
        .filter(|input| second(input, rules).is_some() != cbor::decode(input).is_ok())
        .count()
}

#[test]
fn random_values_decode_to_themselves() {
    let mut rng = Rng(7);
    let wrong = (0..20_000)
        .map(|_| random_value(&mut rng, 0))
        .filter(|v| depth(v) <= MAX_DEPTH)
        .filter(|v| cbor::decode(&cbor::encode(v)).as_ref() != Ok(v))
        .count();
    assert_eq!(wrong, 0);
}

#[test]
fn decoding_any_input_fails_or_re_encodes_to_the_same_bytes() {
    let wrong: Vec<&Vec<u8>> = corpus()
        .inputs
        .iter()
        .filter(|input| cbor::decode(input).is_ok_and(|v| cbor::encode(&v) != **input))
        .take(5)
        .collect();
    assert_eq!(wrong, Vec::<&Vec<u8>>::new());
}

#[test]
fn the_decoder_agrees_with_the_second_reader_on_every_input() {
    let wrong: Vec<&Vec<u8>> = corpus()
        .inputs
        .iter()
        .filter(|input| cbor::decode(input).ok() != second(input, PROFILE))
        .take(5)
        .collect();
    assert_eq!(wrong, Vec::<&Vec<u8>>::new());
}

#[test]
fn the_corpus_catches_accepting_a_longer_head_than_needed() {
    assert!(
        wrong_version_disagreements(Rules {
            shortest: false,
            ..PROFILE
        }) >= FLOOR
    );
}

#[test]
fn the_corpus_catches_accepting_a_repeated_key() {
    assert!(
        wrong_version_disagreements(Rules {
            keys: Keys::RepeatAllowed,
            ..PROFILE
        }) >= FLOOR
    );
}

#[test]
fn the_corpus_catches_accepting_falling_keys() {
    assert!(
        wrong_version_disagreements(Rules {
            keys: Keys::FallingAllowed,
            ..PROFILE
        }) >= FLOOR
    );
}

#[test]
fn the_corpus_catches_accepting_an_indefinite_length() {
    assert!(
        wrong_version_disagreements(Rules {
            definite: false,
            ..PROFILE
        }) >= FLOOR
    );
}

fn accepting(foreign: Foreign) -> usize {
    wrong_version_disagreements(Rules {
        foreign: Some(foreign),
        ..PROFILE
    })
}

#[test]
fn the_corpus_catches_accepting_a_negative_integer() {
    assert!(accepting(Foreign::Negative) >= FLOOR);
}

#[test]
fn the_corpus_catches_accepting_text() {
    assert!(accepting(Foreign::Text) >= FLOOR);
}

#[test]
fn the_corpus_catches_accepting_a_tag() {
    assert!(accepting(Foreign::Tag) >= FLOOR);
}

#[test]
fn the_corpus_catches_accepting_a_float() {
    assert!(accepting(Foreign::Float) >= FLOOR);
}

#[test]
fn the_corpus_catches_accepting_a_simple_value() {
    assert!(accepting(Foreign::Simple) >= FLOOR);
}

#[test]
fn the_corpus_catches_accepting_trailing_bytes() {
    assert!(
        wrong_version_disagreements(Rules {
            nothing_after: false,
            ..PROFILE
        }) >= FLOOR
    );
}

#[test]
fn the_corpus_catches_a_depth_limit_one_too_high() {
    assert!(
        wrong_version_disagreements(Rules {
            max_depth: MAX_DEPTH + 1,
            ..PROFILE
        }) >= FLOOR
    );
}

#[test]
fn every_refusal_reason_is_in_the_corpus_at_least_the_floor() {
    let mut counts: HashMap<CborError, usize> = HashMap::new();
    for input in &corpus().inputs {
        if let Err(error) = cbor::decode(input) {
            *counts.entry(error).or_default() += 1;
        }
    }
    let reasons = [
        CborError::Truncated,
        CborError::TrailingBytes,
        CborError::UnsupportedType(1),
        CborError::UnsupportedType(3),
        CborError::UnsupportedType(6),
        CborError::UnsupportedType(7),
        CborError::NotShortest,
        CborError::IndefiniteLength,
        CborError::KeyNotUint,
        CborError::KeysNotAscending,
        CborError::TooDeep,
    ];
    let short: Vec<(CborError, usize)> = reasons
        .into_iter()
        .map(|r| (r, counts.get(&r).copied().unwrap_or(0)))
        .filter(|(_, n)| *n < FLOOR)
        .collect();
    assert_eq!(short, vec![]);
}

#[test]
fn every_type_of_value_is_accepted_at_least_the_floor() {
    let mut counts = [0usize; 4];
    for input in &corpus().inputs {
        match cbor::decode(input) {
            Ok(Value::Uint(_)) => counts[0] += 1,
            Ok(Value::Bytes(_)) => counts[1] += 1,
            Ok(Value::Array(_)) => counts[2] += 1,
            Ok(Value::Map(_)) => counts[3] += 1,
            Err(_) => {}
        }
    }
    assert!(
        counts.iter().all(|n| *n >= FLOOR),
        "uint, bytes, array, map: {counts:?}"
    );
}

#[test]
fn some_mutated_values_still_decode() {
    let corpus = corpus();
    let decoded = corpus.inputs[corpus.mutations.clone()]
        .iter()
        .filter(|input| cbor::decode(input).is_ok())
        .count();
    assert!(decoded > 1_000, "only {decoded} mutated values decoded");
}

#[test]
fn every_flawed_input_breaks_the_profile() {
    let corpus = corpus();
    let accepted = corpus.inputs[corpus.flawed.clone()]
        .iter()
        .filter(|input| second(input, PROFILE).is_some())
        .count();
    assert_eq!(accepted, 0);
}
