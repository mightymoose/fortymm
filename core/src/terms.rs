//! A `match` record's terms (FORMAT.md section 7): the settings both sides agree to play under.
//!
//! The primitives carry terms as opaque bytes (design section 4, "Match terms"), so a record
//! decodes whatever its terms hold. This is the product layout of those bytes, with its own
//! version: [`write`] makes them and [`read`] reads them, and [`shown`] gives the terms a match
//! is shown with. Whatever reads writes back to the same bytes.

use crate::PlayerId;
use crate::cbor::{self, Value};
use crate::layout::terms as layout;

/// How long a match is: the most games it can take.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum BestOf {
    /// One game.
    One,
    /// Three games.
    Three,
    /// Five games.
    Five,
    /// Seven games.
    Seven,
}

impl BestOf {
    /// Every length, shortest first.
    pub const ALL: [BestOf; 4] = [BestOf::One, BestOf::Three, BestOf::Five, BestOf::Seven];

    /// The most games the match can take.
    pub fn games(self) -> u64 {
        match self {
            BestOf::One => layout::BEST_OF[0],
            BestOf::Three => layout::BEST_OF[1],
            BestOf::Five => layout::BEST_OF[2],
            BestOf::Seven => layout::BEST_OF[3],
        }
    }

    /// The length that takes at most `games` games, if there is one.
    pub fn from_games(games: u64) -> Option<BestOf> {
        BestOf::ALL
            .into_iter()
            .find(|best_of| best_of.games() == games)
    }
}

/// A match's terms, layout version 1.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Terms {
    /// How long the match is.
    pub best_of: BestOf,
    /// Whether the match is rated.
    pub rated: bool,
}

/// Why bytes give no terms.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Unreadable {
    /// Terms of another layout version, which this build cannot show. Holds that version.
    AnotherVersion(u64),
    /// Not terms of any version: not a map of the CBOR profile, a map without a version, or
    /// version 1 terms that are not exactly what [`write`] makes.
    Damaged,
}

/// The bytes of `terms`.
pub fn write(terms: Terms) -> Vec<u8> {
    let rated = if terms.rated {
        layout::rated::YES
    } else {
        layout::rated::NO
    };
    cbor::encode(&Value::Map(vec![
        (layout::key::VERSION, Value::Uint(layout::VERSION)),
        (layout::key::BEST_OF, Value::Uint(terms.best_of.games())),
        (layout::key::RATED, Value::Uint(rated)),
    ]))
}

/// The terms `bytes` hold.
///
/// The version is read first: bytes that are a map of the profile whose key 0 is a number other
/// than 1 are [`Unreadable::AnotherVersion`], whatever else the map holds.
pub fn read(bytes: &[u8]) -> Result<Terms, Unreadable> {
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
    let [
        _,
        (layout::key::BEST_OF, Value::Uint(games)),
        (layout::key::RATED, Value::Uint(rated)),
    ] = entries.as_slice()
    else {
        return Err(Unreadable::Damaged);
    };
    let best_of = BestOf::from_games(*games).ok_or(Unreadable::Damaged)?;
    let rated = match *rated {
        layout::rated::NO => false,
        layout::rated::YES => true,
        _ => return Err(Unreadable::Damaged),
    };
    Ok(Terms { best_of, rated })
}

/// The terms a match between `sides` is shown with (design section 4, "Rated needs two sides"):
/// those `bytes` hold, or `None` when they cannot be shown. That is terms of another layout
/// version, damaged terms, and rated terms with a side that has no players: an app never creates
/// such a match, but a record may still hold one, and it is never rated.
pub fn shown(sides: &[Vec<PlayerId>; 2], bytes: &[u8]) -> Option<Terms> {
    let terms = read(bytes).ok()?;
    if terms.rated && sides.iter().any(Vec::is_empty) {
        return None;
    }
    Some(terms)
}
