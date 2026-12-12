//! A `score` record's value (FORMAT.md section 8): one game's score, or that the game was cleared.
//!
//! The primitives carry the value as opaque bytes (design section 4, "Kinds defined at this
//! layer"), so a record decodes whatever its value holds. This is the product layout of those
//! bytes, with its own version: [`write()`] makes them and [`read()`] reads them. Whatever reads
//! writes back to the same bytes.
//!
//! Nothing here judges a score. Whether a game can end that way is the app's rule, not the
//! layout's (design section 12, "What a valid score is").

use crate::cbor::{self, Value};
use crate::layout::score_value as layout;

/// A temporary score for one game, layout version 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum ScoreValue {
    /// The game's points: the first side's, then the second side's, as the match record names
    /// the sides.
    Points {
        /// The first side's points.
        first: u32,
        /// The second side's points.
        second: u32,
    },
    /// The game has no score: an entry made in error was emptied.
    Cleared,
}

/// Why bytes give no value.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Unreadable {
    /// A value of another layout version, which this build cannot show. Holds that version.
    AnotherVersion(u64),
    /// Not a value of any version: not a map of the CBOR profile, a map without a version, or a
    /// version 1 value that is not exactly what [`write()`] makes.
    Damaged,
}

/// The bytes of `value`.
pub fn write(value: ScoreValue) -> Vec<u8> {
    let mut entries = vec![(layout::key::VERSION, Value::Uint(layout::VERSION))];
    if let ScoreValue::Points { first, second } = value {
        entries.push((
            layout::key::POINTS,
            Value::Array(vec![
                Value::Uint(u64::from(first)),
                Value::Uint(u64::from(second)),
            ]),
        ));
    }
    cbor::encode(&Value::Map(entries))
}

/// The value `bytes` hold.
///
/// The version is read first: bytes that are a map of the profile whose key 0 is a number other
/// than 1 are [`Unreadable::AnotherVersion`], whatever else the map holds.
pub fn read(bytes: &[u8]) -> Result<ScoreValue, Unreadable> {
    let Ok(Value::Map(entries)) = cbor::decode(bytes) else {
        return Err(Unreadable::Damaged);
    };
    match entries.first() {
        Some((layout::key::VERSION, Value::Uint(layout::VERSION))) => {}
        Some((layout::key::VERSION, Value::Uint(version))) => {
            return Err(Unreadable::AnotherVersion(*version));
        }
        _ => return Err(Unreadable::Damaged),
    }
    match entries.as_slice() {
        [_] => Ok(ScoreValue::Cleared),
        [_, (layout::key::POINTS, Value::Array(points))] => match points.as_slice() {
            [Value::Uint(first), Value::Uint(second)] => Ok(ScoreValue::Points {
                first: side(*first)?,
                second: side(*second)?,
            }),
            _ => Err(Unreadable::Damaged),
        },
        _ => Err(Unreadable::Damaged),
    }
}

/// One side's points, if they are within the layout's limit.
fn side(points: u64) -> Result<u32, Unreadable> {
    if points > layout::MAX_POINTS {
        return Err(Unreadable::Damaged);
    }
    Ok(points as u32)
}
