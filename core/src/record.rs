//! Record bodies: the layout and strict decoding (design section 4). Ported from the earlier core's
//! `record.rs`, its decoding half, plus building the body of a `hello` ([`hello`]) and of a `match`
//! ([`match_`]). Building the other kinds and outcome ids come with the slices that first need
//! them. Signatures are checked in [`crate::signature`].
//!
//! A body is a CBOR map (see [`crate::cbor`]). Keys 0 to 6 are the header and mean the same thing
//! in every kind; keys from 8 up are the kind's own fields. The layout of each key and kind is in
//! FORMAT.md section 4.
//!
//! A body of a kind this library does not interpret, or of another format version, still decodes
//! as far as the header: its remaining fields are kept as [`Content::Other`] (design section 10,
//! "Server does not yet understand the kind"). A known kind at version 1 must still carry a stamp
//! exactly when it is a grant or a request.

use std::fmt;

use sha2::{Digest, Sha256};

use crate::cbor::{self, CborError, Value};
use crate::ids::{BadPublicKey, MatchId, PlayerId, PublicKey, Tag};
use crate::journal::{self, RecordId};
use crate::layout::record::{
    self as layout, field, grant_side, grant_subject, header as key, kind as number,
};
use crate::terms::{self, Terms};

/// Which deployment a record was made for.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub struct Environment(pub u64);

impl Environment {
    /// Production.
    pub const PRODUCTION: Environment = Environment(layout::environment::PRODUCTION);
    /// User acceptance testing.
    pub const UAT: Environment = Environment(layout::environment::UAT);
    /// A developer's own stack.
    pub const DEVELOPMENT: Environment = Environment(layout::environment::DEVELOPMENT);
}

/// A stamp issued by the server (design section 8.3).
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub struct Stamp(pub [u8; layout::STAMP_LENGTH]);

impl fmt::Debug for Stamp {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "Stamp({})", crate::hex::encode(&self.0))
    }
}

/// The device's clock when it made the record, in milliseconds since the Unix epoch. Display only:
/// the type has no comparison or ordering operations (design section 4.2, "A decision based on a
/// device clock").
#[derive(Clone, Copy)]
pub struct ClockReading(u64);

impl ClockReading {
    /// From milliseconds since the Unix epoch.
    pub const fn from_unix_millis(millis: u64) -> ClockReading {
        ClockReading(millis)
    }

    /// Milliseconds since the Unix epoch, for display.
    pub const fn unix_millis(self) -> u64 {
        self.0
    }
}

impl fmt::Debug for ClockReading {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "ClockReading({})", self.0)
    }
}

/// Every kind the design names.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Kind {
    /// `hello`: introduces a key.
    Hello,
    /// `player`: creates an extra player.
    Player,
    /// `match`: creates a match.
    Match,
    /// `score`: a temporary score.
    Score,
    /// `result`: one party's signature on an outcome.
    Result,
    /// `ruling`: an official's decision.
    Ruling,
    /// `close` in section 4: closes a match.
    CloseMatch,
    /// `grant`: one party's signature on a grant.
    Grant,
    /// `attach-email`. Not interpreted, for now (FORMAT.md section 4).
    AttachEmail,
    /// `join`. Not interpreted, for now.
    Join,
    /// `same-person`.
    SamePerson,
    /// `name`. Not interpreted, for now.
    Name,
    /// `release`.
    Release,
    /// `revoke`.
    Revoke,
    /// `change-email`. Not interpreted, for now.
    ChangeEmail,
    /// `close` in section 8.3: closes an account. Not interpreted, for now.
    CloseAccount,
    /// `suspend`.
    Suspend,
    /// `reinstate`.
    Reinstate,
    /// `clear-name`.
    ClearName,
}

impl Kind {
    /// Every kind, in number order.
    pub const ALL: [Kind; 19] = [
        Kind::Hello,
        Kind::Player,
        Kind::Match,
        Kind::Score,
        Kind::Result,
        Kind::Ruling,
        Kind::CloseMatch,
        Kind::Grant,
        Kind::AttachEmail,
        Kind::Join,
        Kind::SamePerson,
        Kind::Name,
        Kind::Release,
        Kind::Revoke,
        Kind::ChangeEmail,
        Kind::CloseAccount,
        Kind::Suspend,
        Kind::Reinstate,
        Kind::ClearName,
    ];

    /// The number in the body.
    pub const fn number(self) -> u64 {
        match self {
            Kind::Hello => number::HELLO,
            Kind::Player => number::PLAYER,
            Kind::Match => number::MATCH,
            Kind::Score => number::SCORE,
            Kind::Result => number::RESULT,
            Kind::Ruling => number::RULING,
            Kind::CloseMatch => number::CLOSE_MATCH,
            Kind::Grant => number::GRANT,
            Kind::AttachEmail => number::ATTACH_EMAIL,
            Kind::Join => number::JOIN,
            Kind::SamePerson => number::SAME_PERSON,
            Kind::Name => number::NAME,
            Kind::Release => number::RELEASE,
            Kind::Revoke => number::REVOKE,
            Kind::ChangeEmail => number::CHANGE_EMAIL,
            Kind::CloseAccount => number::CLOSE_ACCOUNT,
            Kind::Suspend => number::SUSPEND,
            Kind::Reinstate => number::REINSTATE,
            Kind::ClearName => number::CLEAR_NAME,
        }
    }

    /// The kind with this number, if the design names one.
    pub fn from_number(value: u64) -> Option<Kind> {
        Kind::ALL.into_iter().find(|kind| kind.number() == value)
    }

    /// The name in code. The design calls both `CloseMatch` and `CloseAccount` "close".
    pub const fn name(self) -> &'static str {
        match self {
            Kind::Hello => "hello",
            Kind::Player => "player",
            Kind::Match => "match",
            Kind::Score => "score",
            Kind::Result => "result",
            Kind::Ruling => "ruling",
            Kind::CloseMatch => "close-match",
            Kind::Grant => "grant",
            Kind::AttachEmail => "attach-email",
            Kind::Join => "join",
            Kind::SamePerson => "same-person",
            Kind::Name => "name",
            Kind::Release => "release",
            Kind::Revoke => "revoke",
            Kind::ChangeEmail => "change-email",
            Kind::CloseAccount => "close-account",
            Kind::Suspend => "suspend",
            Kind::Reinstate => "reinstate",
            Kind::ClearName => "clear-name",
        }
    }

    /// Whether the kind is an identity request (design section 8.3).
    pub const fn is_request(self) -> bool {
        matches!(
            self,
            Kind::AttachEmail
                | Kind::Join
                | Kind::SamePerson
                | Kind::Name
                | Kind::Release
                | Kind::Revoke
                | Kind::ChangeEmail
                | Kind::CloseAccount
                | Kind::Suspend
                | Kind::Reinstate
                | Kind::ClearName
        )
    }

    /// Whether the kind carries a stamp: a grant and every request (design sections 4 and 8.3).
    pub const fn carries_stamp(self) -> bool {
        matches!(self, Kind::Grant) || self.is_request()
    }

    /// Whether this library decodes the kind's fields. The other five are kept as
    /// [`Content::Other`] because the design does not yet say what they hold (FORMAT.md section
    /// 4). That is temporary.
    pub const fn is_interpreted(self) -> bool {
        !matches!(
            self,
            Kind::AttachEmail | Kind::Join | Kind::Name | Kind::ChangeEmail | Kind::CloseAccount
        )
    }
}

/// The five fields every body starts with, and the two optional header fields.
#[derive(Clone, Debug)]
pub struct Header {
    /// The format version.
    pub format_version: u64,
    /// The kind number. [`Kind::from_number`] names it, if it is known.
    pub kind: u64,
    /// The environment.
    pub environment: Environment,
    /// The signer's public key.
    pub signer: PublicKey,
    /// The random value.
    pub random: [u8; layout::RANDOM_LENGTH],
    /// The device's clock, if the signer included it.
    pub clock: Option<ClockReading>,
    /// The stamp, in the kinds that carry one.
    pub stamp: Option<Stamp>,
}

/// The subject of a `result` or a `ruling`: what every side signs, and what the outcome id is
/// computed from.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Subject {
    /// The match.
    pub match_id: MatchId,
    /// The tags of the outcomes the signers had seen, oldest first.
    pub seen: Vec<Tag>,
    /// The result content. Opaque here; its layout is a product schema.
    pub content: Vec<u8>,
}

impl Subject {
    fn to_value(&self) -> Value {
        Value::Array(vec![
            id_value(self.match_id.as_bytes()),
            Value::Array(
                self.seen
                    .iter()
                    .map(|tag| id_value(tag.as_bytes()))
                    .collect(),
            ),
            Value::Bytes(self.content.clone()),
        ])
    }
}

/// The subject of a grant (design section 8.3): what both accounts sign.
///
/// An account is named by one of its players, because a record never holds an account id (design
/// sections 4.3 and 8.3, "Email proof").
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct GrantSubject {
    /// The player being granted.
    pub player: PlayerId,
    /// A player of the receiving account.
    pub receiver: PlayerId,
    /// A player of the account that leaves, if one does.
    pub leaver: Option<PlayerId>,
    /// The receiver's player that this one becomes the same as, if any.
    pub same_as: Option<PlayerId>,
    /// The random value chosen by whoever signs first.
    pub random: [u8; layout::RANDOM_LENGTH],
}

impl GrantSubject {
    fn to_value(&self) -> Value {
        let mut entries = vec![
            (grant_subject::PLAYER, id_value(self.player.as_bytes())),
            (grant_subject::RECEIVER, id_value(self.receiver.as_bytes())),
        ];
        if let Some(leaver) = &self.leaver {
            entries.push((grant_subject::LEAVER, id_value(leaver.as_bytes())));
        }
        if let Some(same_as) = &self.same_as {
            entries.push((grant_subject::SAME_AS, id_value(same_as.as_bytes())));
        }
        entries.push((grant_subject::RANDOM, id_value(&self.random)));
        Value::Map(entries)
    }
}

/// Which side of a grant a signature is for.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum GrantSide {
    /// The manager who gives the player.
    Giving,
    /// The account that receives it.
    Receiving,
}

/// The fields of a staff action: the account (or, for `clear-name`, the player) it acts on, the
/// staff member, and a reason code (design section 8.3, "Staff actions").
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StaffFields {
    /// For `suspend` and `reinstate`, the own player of the account. For `clear-name`, the player
    /// whose name is cleared.
    pub target: PlayerId,
    /// The staff member's own player.
    pub staff: PlayerId,
    /// The reason code. Its values are a parameter.
    pub reason: u64,
}

/// A body's fields after the header.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Content {
    /// `hello`.
    Hello,
    /// `player`.
    Player,
    /// `match`.
    Match {
        /// The two sides. One may have no players (an anonymous side); never both.
        sides: [Vec<PlayerId>; 2],
        /// The terms. Opaque here; their layout is a product schema.
        terms: Vec<u8>,
    },
    /// `score`.
    Score {
        /// The match.
        match_id: MatchId,
        /// n for game n. Any number is accepted; slot 0 has no value layout.
        slot: u64,
        /// The score. Opaque here.
        value: Vec<u8>,
        /// The `score` records this one replaces.
        replaces: Vec<RecordId>,
    },
    /// `result`.
    Result {
        /// What every side signs.
        subject: Subject,
        /// The player the signature is given for.
        player: PlayerId,
        /// The signer's earlier `result` records this one supersedes. Display only.
        supersedes: Vec<RecordId>,
    },
    /// `ruling`.
    Ruling {
        /// What the official decided.
        subject: Subject,
    },
    /// `close` for a match.
    CloseMatch {
        /// The match.
        match_id: MatchId,
        /// The tag of the official result when it was closed, if any.
        official: Option<Tag>,
    },
    /// `grant`.
    Grant {
        /// What both accounts sign.
        subject: GrantSubject,
        /// The side this signature is for.
        side: GrantSide,
    },
    /// `same-person`.
    SamePerson {
        /// One player.
        first: PlayerId,
        /// The other.
        second: PlayerId,
    },
    /// `release`.
    Release {
        /// The player the signer's account stops managing.
        player: PlayerId,
    },
    /// `revoke`.
    Revoke {
        /// The key that stops speaking for anything.
        key: PublicKey,
    },
    /// `suspend`.
    Suspend(StaffFields),
    /// `reinstate`.
    Reinstate(StaffFields),
    /// `clear-name`.
    ClearName(StaffFields),
    /// The fields of a kind this library does not interpret, or of a format version it does not
    /// know: every entry with a key above the header's, kept as it was.
    Other(Vec<(u64, Value)>),
}

impl Content {
    fn fields(&self) -> Vec<(u64, Value)> {
        let ids = |list: &[RecordId]| {
            Value::Array(list.iter().map(|id| id_value(id.as_bytes())).collect())
        };
        match self {
            Content::Hello | Content::Player => vec![],
            Content::Match { sides, terms } => vec![
                (
                    field::match_::SIDES,
                    Value::Array(
                        sides
                            .iter()
                            .map(|side| {
                                Value::Array(side.iter().map(|p| id_value(p.as_bytes())).collect())
                            })
                            .collect(),
                    ),
                ),
                (field::match_::TERMS, Value::Bytes(terms.clone())),
            ],
            Content::Score {
                match_id,
                slot,
                value,
                replaces,
            } => vec![
                (field::score::MATCH, id_value(match_id.as_bytes())),
                (field::score::SLOT, Value::Uint(*slot)),
                (field::score::VALUE, Value::Bytes(value.clone())),
                (field::score::REPLACES, ids(replaces)),
            ],
            Content::Result {
                subject,
                player,
                supersedes,
            } => vec![
                (field::result::SUBJECT, subject.to_value()),
                (field::result::PLAYER, id_value(player.as_bytes())),
                (field::result::SUPERSEDES, ids(supersedes)),
            ],
            Content::Ruling { subject } => vec![(field::ruling::SUBJECT, subject.to_value())],
            Content::CloseMatch { match_id, official } => {
                let mut fields = vec![(field::close_match::MATCH, id_value(match_id.as_bytes()))];
                if let Some(tag) = official {
                    fields.push((field::close_match::OFFICIAL, id_value(tag.as_bytes())));
                }
                fields
            }
            Content::Grant { subject, side } => vec![
                (field::grant::SUBJECT, subject.to_value()),
                (
                    field::grant::SIDE,
                    Value::Uint(match side {
                        GrantSide::Giving => grant_side::GIVING,
                        GrantSide::Receiving => grant_side::RECEIVING,
                    }),
                ),
            ],
            Content::SamePerson { first, second } => vec![
                (field::same_person::FIRST, id_value(first.as_bytes())),
                (field::same_person::SECOND, id_value(second.as_bytes())),
            ],
            Content::Release { player } => {
                vec![(field::release::PLAYER, id_value(player.as_bytes()))]
            }
            Content::Revoke { key } => vec![(field::revoke::KEY, id_value(key.as_bytes()))],
            Content::Suspend(staff) | Content::Reinstate(staff) | Content::ClearName(staff) => {
                vec![
                    (field::staff::ACCOUNT, id_value(staff.target.as_bytes())),
                    (field::staff::STAFF, id_value(staff.staff.as_bytes())),
                    (field::staff::REASON, Value::Uint(staff.reason)),
                ]
            }
            Content::Other(entries) => entries.clone(),
        }
    }
}

/// A decoded body: its header and the fields after it.
#[derive(Clone, Debug)]
pub struct Body {
    /// The header.
    pub header: Header,
    /// The fields after the header.
    pub content: Content,
}

fn id_value(bytes: &[u8]) -> Value {
    Value::Bytes(bytes.to_vec())
}

fn encode_body(header: &Header, content: &Content) -> Vec<u8> {
    let mut entries = vec![
        (key::FORMAT_VERSION, Value::Uint(header.format_version)),
        (key::KIND, Value::Uint(header.kind)),
        (key::ENVIRONMENT, Value::Uint(header.environment.0)),
        (key::SIGNER, id_value(header.signer.as_bytes())),
        (key::RANDOM, id_value(&header.random)),
    ];
    if let Some(clock) = header.clock {
        entries.push((key::CLOCK, Value::Uint(clock.0)));
    }
    if let Some(stamp) = header.stamp {
        entries.push((key::STAMP, id_value(&stamp.0)));
    }
    entries.extend(content.fields());
    cbor::encode(&Value::Map(entries))
}

/// The body of a `hello` record, ready for its signer to sign (design section 4, "Kinds defined at
/// this layer"). The caller gives the random value from its platform's random generator; the core
/// makes none and signs nothing (design section 4.4).
///
/// Refuses a signer the decoder would refuse (not 33 bytes, or a first byte other than 0x02 or
/// 0x03), and also one whose X is not on the curve, which the decoder accepts: no signature ever
/// verifies against such a key, so a body naming it could never become a record (FORMAT.md
/// section 4, "Building"). Any environment number and any clock reading are accepted, as the
/// decoder accepts them.
pub fn hello(
    signer: &[u8],
    environment: Environment,
    random: [u8; layout::RANDOM_LENGTH],
    clock: Option<ClockReading>,
) -> Result<Vec<u8>, BadPublicKey> {
    let header = built_header(Kind::Hello, signer, environment, random, clock)?;
    Ok(encode_body(&header, &Content::Hello))
}

/// The header of a body this core builds: format version 1, `kind`, the values given, and no
/// stamp. Refuses the signers [`hello`] refuses.
fn built_header(
    kind: Kind,
    signer: &[u8],
    environment: Environment,
    random: [u8; layout::RANDOM_LENGTH],
    clock: Option<ClockReading>,
) -> Result<Header, BadPublicKey> {
    let signer = PublicKey::from_sec1_compressed(signer)?;
    if p256::PublicKey::from_sec1_bytes(signer.as_bytes()).is_err() {
        return Err(BadPublicKey);
    }
    Ok(Header {
        format_version: layout::FORMAT_VERSION,
        kind: kind.number(),
        environment,
        signer,
        random,
        clock,
        stamp: None,
    })
}

/// Why a `match` body was not built.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum BadMatch {
    /// The signer is one [`hello`] refuses.
    Signer,
    /// Neither side has a player.
    NoPlayers,
    /// The terms are rated and a side has no player (design section 4, "Rated needs two sides").
    RatedWithAnEmptySide,
    /// The body would be longer than [`layout::MAX_BODY_LENGTH`], which the decoder refuses.
    TooLarge,
}

impl fmt::Display for BadMatch {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            BadMatch::Signer => write!(f, "{BadPublicKey}"),
            BadMatch::NoPlayers => write!(f, "a match needs a player on at least one side"),
            BadMatch::RatedWithAnEmptySide => {
                write!(f, "a rated match needs a player on both sides")
            }
            BadMatch::TooLarge => write!(
                f,
                "a match with these players is longer than {} bytes",
                layout::MAX_BODY_LENGTH
            ),
        }
    }
}

impl std::error::Error for BadMatch {}

impl From<BadPublicKey> for BadMatch {
    fn from(_: BadPublicKey) -> Self {
        BadMatch::Signer
    }
}

/// The body of a `match` record, ready for its signer to sign (design section 4, "Kinds defined
/// at this layer"): the header as [`hello`] writes it, then the two sides, each in the order
/// given, then the terms as [`terms::write`] writes them. Its record id is the match id.
///
/// Refuses the signers [`hello`] refuses; two empty sides, which the decoder refuses; rated
/// terms with an empty side, which an app never creates (design section 4, "Rated needs two
/// sides"); and a body longer than the decoder accepts. A player may appear more than once, on
/// one side or both, as the decoder accepts (FORMAT.md section 4, "Left to the layers above").
pub fn match_(
    signer: &[u8],
    environment: Environment,
    random: [u8; layout::RANDOM_LENGTH],
    clock: Option<ClockReading>,
    sides: [Vec<PlayerId>; 2],
    terms: Terms,
) -> Result<Vec<u8>, BadMatch> {
    let header = built_header(Kind::Match, signer, environment, random, clock)?;
    if sides.iter().all(Vec::is_empty) {
        return Err(BadMatch::NoPlayers);
    }
    if terms.rated && sides.iter().any(Vec::is_empty) {
        return Err(BadMatch::RatedWithAnEmptySide);
    }
    let body = encode_body(
        &header,
        &Content::Match {
            sides,
            terms: terms::write(terms),
        },
    );
    if body.len() > layout::MAX_BODY_LENGTH {
        return Err(BadMatch::TooLarge);
    }
    Ok(body)
}

/// Why bytes are not a record body.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Unreadable {
    /// The bytes are not a value of the CBOR profile.
    Cbor(CborError),
    /// The body is longer than [`layout::MAX_BODY_LENGTH`].
    TooLarge,
    /// The body is not a map.
    NotARecord,
    /// A required field is missing. Holds its key.
    MissingField(u64),
    /// A field this kind does not have. Holds its key.
    UnexpectedField(u64),
    /// A field of the wrong type, length or value. Holds its key.
    BadField(u64),
    /// The body re-encodes to different bytes. The strict decoder makes this unreachable; the
    /// check stays as a second guard that each value has one encoding (design section 4.1).
    NotCanonical,
}

impl fmt::Display for Unreadable {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Unreadable::Cbor(error) => write!(f, "not canonical CBOR: {error}"),
            Unreadable::TooLarge => write!(
                f,
                "the body is longer than {} bytes",
                layout::MAX_BODY_LENGTH
            ),
            Unreadable::NotARecord => write!(f, "not a record"),
            Unreadable::MissingField(key) => write!(f, "field {key} is missing"),
            Unreadable::UnexpectedField(key) => write!(f, "field {key} is not allowed here"),
            Unreadable::BadField(key) => write!(f, "field {key} is malformed"),
            Unreadable::NotCanonical => write!(f, "the body does not re-encode identically"),
        }
    }
}

impl std::error::Error for Unreadable {}

impl From<CborError> for Unreadable {
    fn from(error: CborError) -> Self {
        Unreadable::Cbor(error)
    }
}

/// Map entries, taken in ascending key order.
struct Fields {
    entries: std::iter::Peekable<std::vec::IntoIter<(u64, Value)>>,
}

impl Fields {
    fn optional(&mut self, wanted: u64) -> Option<Value> {
        self.entries
            .next_if(|(key, _)| *key == wanted)
            .map(|(_, value)| value)
    }

    /// Keys ascend, so an entry below the wanted key is one the layout does not have: it is
    /// reported as unexpected, not as the wanted key missing. The earlier core said missing.
    fn required(&mut self, wanted: u64) -> Result<Value, Unreadable> {
        match self.entries.peek() {
            Some((key, _)) if *key < wanted => Err(Unreadable::UnexpectedField(*key)),
            _ => self
                .optional(wanted)
                .ok_or(Unreadable::MissingField(wanted)),
        }
    }

    fn finish(mut self) -> Result<(), Unreadable> {
        match self.entries.next() {
            Some((key, _)) => Err(Unreadable::UnexpectedField(key)),
            None => Ok(()),
        }
    }

    fn rest(self) -> Vec<(u64, Value)> {
        self.entries.collect()
    }
}

fn uint(value: Value, key: u64) -> Result<u64, Unreadable> {
    match value {
        Value::Uint(n) => Ok(n),
        _ => Err(Unreadable::BadField(key)),
    }
}

fn bytes(value: Value, key: u64) -> Result<Vec<u8>, Unreadable> {
    match value {
        Value::Bytes(bytes) => Ok(bytes),
        _ => Err(Unreadable::BadField(key)),
    }
}

fn fixed<const N: usize>(value: Value, key: u64) -> Result<[u8; N], Unreadable> {
    bytes(value, key)?
        .try_into()
        .map_err(|_| Unreadable::BadField(key))
}

fn array(value: Value, key: u64) -> Result<Vec<Value>, Unreadable> {
    match value {
        Value::Array(items) => Ok(items),
        _ => Err(Unreadable::BadField(key)),
    }
}

fn player(value: Value, key: u64) -> Result<PlayerId, Unreadable> {
    Ok(PlayerId::from_bytes(fixed(value, key)?))
}

fn public_key(value: Value, key: u64) -> Result<PublicKey, Unreadable> {
    PublicKey::from_sec1_compressed(&bytes(value, key)?).map_err(|_| Unreadable::BadField(key))
}

fn record_ids(value: Value, key: u64) -> Result<Vec<RecordId>, Unreadable> {
    array(value, key)?
        .into_iter()
        .map(|item| Ok(RecordId::from_bytes(fixed(item, key)?)))
        .collect()
}

fn subject(value: Value, key: u64) -> Result<Subject, Unreadable> {
    let [match_id, seen, content]: [Value; 3] = array(value, key)?
        .try_into()
        .map_err(|_| Unreadable::BadField(key))?;
    Ok(Subject {
        match_id: MatchId::from_bytes(fixed(match_id, key)?),
        seen: array(seen, key)?
            .into_iter()
            .map(|tag| Ok(Tag::from_bytes(fixed(tag, key)?)))
            .collect::<Result<_, Unreadable>>()?,
        content: bytes(content, key)?,
    })
}

fn grant_subject_from(value: Value, key: u64) -> Result<GrantSubject, Unreadable> {
    let Value::Map(entries) = value else {
        return Err(Unreadable::BadField(key));
    };
    let mut fields = Fields {
        entries: entries.into_iter().peekable(),
    };
    let bad = |_| Unreadable::BadField(key);
    let subject = GrantSubject {
        player: player(fields.required(grant_subject::PLAYER).map_err(bad)?, key)?,
        receiver: player(fields.required(grant_subject::RECEIVER).map_err(bad)?, key)?,
        leaver: fields
            .optional(grant_subject::LEAVER)
            .map(|value| player(value, key))
            .transpose()?,
        same_as: fields
            .optional(grant_subject::SAME_AS)
            .map(|value| player(value, key))
            .transpose()?,
        random: fixed(fields.required(grant_subject::RANDOM).map_err(bad)?, key)?,
    };
    fields.finish().map_err(bad)?;
    Ok(subject)
}

fn staff(fields: &mut Fields) -> Result<StaffFields, Unreadable> {
    Ok(StaffFields {
        target: player(
            fields.required(field::staff::ACCOUNT)?,
            field::staff::ACCOUNT,
        )?,
        staff: player(fields.required(field::staff::STAFF)?, field::staff::STAFF)?,
        reason: uint(fields.required(field::staff::REASON)?, field::staff::REASON)?,
    })
}

fn decode_content(kind: Kind, fields: &mut Fields) -> Result<Content, Unreadable> {
    Ok(match kind {
        Kind::Hello => Content::Hello,
        Kind::Player => Content::Player,
        Kind::Match => {
            let sides_key = field::match_::SIDES;
            let sides: [Value; 2] = array(fields.required(sides_key)?, sides_key)?
                .try_into()
                .map_err(|_| Unreadable::BadField(sides_key))?;
            let [first, second] = sides.map(|side| {
                array(side, sides_key)?
                    .into_iter()
                    .map(|item| player(item, sides_key))
                    .collect::<Result<Vec<_>, _>>()
            });
            let sides = [first?, second?];
            // One side may be empty (an anonymous side); both may not.
            if sides.iter().all(Vec::is_empty) {
                return Err(Unreadable::BadField(sides_key));
            }
            Content::Match {
                sides,
                terms: bytes(fields.required(field::match_::TERMS)?, field::match_::TERMS)?,
            }
        }
        Kind::Score => Content::Score {
            match_id: MatchId::from_bytes(fixed(
                fields.required(field::score::MATCH)?,
                field::score::MATCH,
            )?),
            slot: uint(fields.required(field::score::SLOT)?, field::score::SLOT)?,
            value: bytes(fields.required(field::score::VALUE)?, field::score::VALUE)?,
            replaces: record_ids(
                fields.required(field::score::REPLACES)?,
                field::score::REPLACES,
            )?,
        },
        Kind::Result => Content::Result {
            subject: subject(
                fields.required(field::result::SUBJECT)?,
                field::result::SUBJECT,
            )?,
            player: player(
                fields.required(field::result::PLAYER)?,
                field::result::PLAYER,
            )?,
            supersedes: record_ids(
                fields.required(field::result::SUPERSEDES)?,
                field::result::SUPERSEDES,
            )?,
        },
        Kind::Ruling => Content::Ruling {
            subject: subject(
                fields.required(field::ruling::SUBJECT)?,
                field::ruling::SUBJECT,
            )?,
        },
        Kind::CloseMatch => Content::CloseMatch {
            match_id: MatchId::from_bytes(fixed(
                fields.required(field::close_match::MATCH)?,
                field::close_match::MATCH,
            )?),
            official: fields
                .optional(field::close_match::OFFICIAL)
                .map(|value| fixed(value, field::close_match::OFFICIAL).map(Tag::from_bytes))
                .transpose()?,
        },
        Kind::Grant => Content::Grant {
            subject: grant_subject_from(
                fields.required(field::grant::SUBJECT)?,
                field::grant::SUBJECT,
            )?,
            side: match uint(fields.required(field::grant::SIDE)?, field::grant::SIDE)? {
                grant_side::GIVING => GrantSide::Giving,
                grant_side::RECEIVING => GrantSide::Receiving,
                _ => return Err(Unreadable::BadField(field::grant::SIDE)),
            },
        },
        Kind::SamePerson => Content::SamePerson {
            first: player(
                fields.required(field::same_person::FIRST)?,
                field::same_person::FIRST,
            )?,
            second: player(
                fields.required(field::same_person::SECOND)?,
                field::same_person::SECOND,
            )?,
        },
        Kind::Release => Content::Release {
            player: player(
                fields.required(field::release::PLAYER)?,
                field::release::PLAYER,
            )?,
        },
        Kind::Revoke => Content::Revoke {
            key: public_key(fields.required(field::revoke::KEY)?, field::revoke::KEY)?,
        },
        Kind::Suspend => Content::Suspend(staff(fields)?),
        Kind::Reinstate => Content::Reinstate(staff(fields)?),
        Kind::ClearName => Content::ClearName(staff(fields)?),
        Kind::AttachEmail | Kind::Join | Kind::Name | Kind::ChangeEmail | Kind::CloseAccount => {
            unreachable!("kinds that are not interpreted are decoded as Content::Other")
        }
    })
}

/// The header up to and including the signer, the first four fields every body starts with.
#[derive(Clone, Copy, Debug)]
pub struct Opening {
    /// The format version.
    pub format_version: u64,
    /// The kind number.
    pub kind: u64,
    /// The environment.
    pub environment: Environment,
    /// The signer's public key.
    pub signer: PublicKey,
}

/// The first steps of strict decoding, up to and including the signer: the length, the CBOR
/// profile, a map, then keys 0 to 3 in order. Both [`decode`] and [`signer`] take these steps, so
/// they agree on where reading the signer ends.
fn open(body: &[u8]) -> Result<(Opening, Fields), Unreadable> {
    if body.len() > layout::MAX_BODY_LENGTH {
        return Err(Unreadable::TooLarge);
    }
    let Value::Map(entries) = cbor::decode(body)? else {
        return Err(Unreadable::NotARecord);
    };
    let mut fields = Fields {
        entries: entries.into_iter().peekable(),
    };
    let opening = Opening {
        format_version: uint(fields.required(key::FORMAT_VERSION)?, key::FORMAT_VERSION)?,
        kind: uint(fields.required(key::KIND)?, key::KIND)?,
        environment: Environment(uint(fields.required(key::ENVIRONMENT)?, key::ENVIRONMENT)?),
        signer: public_key(fields.required(key::SIGNER)?, key::SIGNER)?,
    };
    Ok((opening, fields))
}

/// The signer of a body that strict decoding reads as far as its signer, whether or not the rest
/// decodes: the body is within the length limit, is a value of the CBOR profile and a map, and its
/// keys 0 to 3 decode. `None` for any body that fails before that. Its key may have no point on the
/// curve, as [`decode`] accepts. This build's line for "where its signer could be read" (design
/// section 7, intake steps 1 and 4; FORMAT.md section 4, "Checking a record").
pub fn signer(body: &[u8]) -> Option<PublicKey> {
    open(body).ok().map(|(opening, _)| opening.signer)
}

/// The first four header fields of a body that strict decoding reads as far as its signer, as
/// for [`signer`]: the environment comes with it, so that a body for another environment can be
/// told apart even when a later field fails.
pub fn opening(body: &[u8]) -> Option<Opening> {
    open(body).ok().map(|(opening, _)| opening)
}

/// Decode a record body strictly (design section 4.1: one shape, one encoding).
pub fn decode(body: &[u8]) -> Result<Body, Unreadable> {
    let (opening, mut fields) = open(body)?;
    let header = Header {
        format_version: opening.format_version,
        kind: opening.kind,
        environment: opening.environment,
        signer: opening.signer,
        random: fixed(fields.required(key::RANDOM)?, key::RANDOM)?,
        clock: fields
            .optional(key::CLOCK)
            .map(|value| uint(value, key::CLOCK).map(ClockReading))
            .transpose()?,
        stamp: fields
            .optional(key::STAMP)
            .map(|value| fixed(value, key::STAMP).map(Stamp))
            .transpose()?,
    };
    let known =
        Kind::from_number(header.kind).filter(|_| header.format_version == layout::FORMAT_VERSION);
    if let Some(kind) = known {
        match (kind.carries_stamp(), header.stamp.is_some()) {
            (true, false) => return Err(Unreadable::MissingField(key::STAMP)),
            (false, true) => return Err(Unreadable::UnexpectedField(key::STAMP)),
            _ => {}
        }
    }
    let content = match known.filter(|kind| kind.is_interpreted()) {
        Some(kind) => {
            let content = decode_content(kind, &mut fields)?;
            fields.finish()?;
            content
        }
        None => Content::Other(fields.rest()),
    };
    if encode_body(&header, &content) != body {
        return Err(Unreadable::NotCanonical);
    }
    Ok(Body { header, content })
}

/// An account a record names, by one of its players or one of its keys. A record never holds an
/// account id, and which account a player or key belongs to takes the server's current state, so
/// intake works the account out (design section 7, intake step 4).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Party {
    /// The account that manages this player.
    Player(PlayerId),
    /// The account this key belongs to.
    Key(PublicKey),
}

/// What intake needs to know about a body: its id, how the sync decisions class its kind, its
/// signer, and the account it names besides its signer's (FORMAT.md section 4, "Reading").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Reading {
    /// The record id: the SHA-256 digest of the body.
    pub id: RecordId,
    /// The kind's class.
    pub kind: journal::Kind,
    /// The key that signed the record.
    pub signer: PublicKey,
    /// The account whose authority the record changes besides its signer's, if any: the account
    /// a `suspend` or `reinstate` is for, the account of the key a `revoke` names, or the account
    /// a handover leaves.
    pub affects: Option<Party>,
}

/// The record id of any bytes: their SHA-256 digest, with no label (FORMAT.md section 1). Nothing
/// is decoded, so intake can find a record it already holds before it can read it (design
/// section 7, step 2).
pub fn id(body: &[u8]) -> RecordId {
    RecordId::from_bytes(Sha256::digest(body).into())
}

/// Read a body: decode it strictly ([`decode`]), then class it. A body this build reads as
/// [`Content::Other`] (an unknown kind, another format version, or one of the five requests not
/// yet decoded) is [`journal::Kind::Unknown`]: the server can only make it wait (design section 7).
pub fn read(body: &[u8]) -> Result<Reading, Unreadable> {
    Ok(reading(body, &decode(body)?))
}

/// The reading of `body`, already decoded as `decoded`.
pub(crate) fn reading(body: &[u8], decoded: &Body) -> Reading {
    let Body { header, content } = decoded;
    let (kind, affects) = match content {
        Content::Score { .. } => (journal::Kind::Score, None),
        Content::Player => (journal::Kind::Player, None),
        Content::Grant { subject, .. } => (journal::Kind::Grant, subject.leaver.map(Party::Player)),
        Content::Suspend(fields) | Content::Reinstate(fields) => {
            (journal::Kind::Request, Some(Party::Player(fields.target)))
        }
        Content::Revoke { key } => (journal::Kind::Request, Some(Party::Key(*key))),
        Content::SamePerson { .. } | Content::Release { .. } | Content::ClearName(_) => {
            (journal::Kind::Request, None)
        }
        Content::Hello
        | Content::Match { .. }
        | Content::Result { .. }
        | Content::Ruling { .. }
        | Content::CloseMatch { .. } => (journal::Kind::Other, None),
        Content::Other(_) => (journal::Kind::Unknown, None),
    };
    Reading {
        id: id(body),
        kind,
        signer: header.signer,
        affects,
    }
}
