//! The core for browsers (`import { username } from 'fortymm-core-wasm'`).
//!
//! Bytes cross as `Uint8Array`s, numbers as numbers, and the journal's records as plain objects tagged by
//! a string field. A value of the wrong form throws an `Error` saying why.

use fortymm_core::{
    Answer, Applied, Batch, Entry, Epoch, Kind, PlayerId, PublicKey, RecordId, ReplyAnswer, State,
};
use serde::{Deserialize, Deserializer, Serialize, Serializer, de};
use wasm_bindgen::prelude::*;

/// A greeting, to prove the core builds into the web client.
#[wasm_bindgen]
pub fn hello_world() -> String {
    fortymm_core::hello_world().to_owned()
}

/// The 33-byte compressed form of a public key WebCrypto exported raw (65 bytes, uncompressed).
#[wasm_bindgen]
pub fn compress_public_key(uncompressed: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(PublicKey::from_sec1_uncompressed(uncompressed)?
        .as_bytes()
        .to_vec())
}

/// The account id of a 33-byte compressed public key.
#[wasm_bindgen]
pub fn account_id(public_key: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(PublicKey::from_sec1_compressed(public_key)?
        .account_id()
        .as_bytes()
        .to_vec())
}

/// The own player id of a 33-byte compressed public key.
#[wasm_bindgen]
pub fn own_player_id(public_key: &[u8]) -> Result<Vec<u8>, JsError> {
    Ok(PublicKey::from_sec1_compressed(public_key)?
        .own_player_id()
        .as_bytes()
        .to_vec())
}

/// The generated username of a 32-byte player id, with a suffix of `suffix_length` characters
/// (4 to 16).
#[wasm_bindgen]
pub fn username(player_id: &[u8], suffix_length: usize) -> Result<String, JsError> {
    let id: [u8; 32] = player_id
        .try_into()
        .map_err(|_| JsError::new("a player id is 32 bytes"))?;
    Ok(PlayerId::from_bytes(id).username(suffix_length)?)
}

/// A whole number from 0 to 2^53 - 1, or a bigint from 0 to 2^64 - 1, or an error naming `what`.
fn whole_or_bigint(value: JsValue, what: &str) -> Result<u64, JsError> {
    if value.is_bigint() {
        u64::try_from(value)
            .map_err(|_| JsError::new(&format!("{what} is a bigint from 0 to 2^64 - 1")))
    } else {
        whole(&value, 0.0, what)
    }
}

/// The body of a `hello` record, for the browser to sign with its own key: `signer` the 33-byte
/// compressed key, `environment` the environment number, `random` 8 bytes from
/// `crypto.getRandomValues`, and `clock` the device's clock in milliseconds since the Unix epoch,
/// or undefined or null to leave it out. The environment and the clock are each a whole number
/// from 0 to 2^53 - 1, or a bigint from 0 to 2^64 - 1. The core draws nothing and signs nothing.
/// Throws for a key that is not 33 bytes, does not start 0x02 or 0x03, or has no point on the
/// curve, and for any other input of the wrong form.
#[wasm_bindgen]
pub fn hello_body(
    signer: &[u8],
    environment: JsValue,
    random: &[u8],
    clock: JsValue,
) -> Result<Vec<u8>, JsError> {
    let environment = whole_or_bigint(environment, "an environment")?;
    let random = random
        .try_into()
        .map_err(|_| JsError::new("a random value is 8 bytes"))?;
    let clock = if clock.is_undefined() || clock.is_null() {
        None
    } else {
        Some(whole_or_bigint(clock, "a clock reading")?)
    };
    Ok(fortymm_core::record::hello(
        signer,
        fortymm_core::record::Environment(environment),
        random,
        clock.map(fortymm_core::record::ClockReading::from_unix_millis),
    )?)
}

/// A record id, which crosses as a 32-byte `Uint8Array`.
struct Id(RecordId);

impl<'de> Deserialize<'de> for Id {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        let bytes = serde_bytes::ByteBuf::deserialize(deserializer)?;
        let id: [u8; 32] = bytes.as_slice().try_into().map_err(|_| {
            de::Error::custom(format!("a record id is 32 bytes, not {}", bytes.len()))
        })?;
        Ok(Self(RecordId::from_bytes(id)))
    }
}

impl Serialize for Id {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_bytes(self.0.as_bytes())
    }
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "Kind", rename_all = "kebab-case")]
enum KindJs {
    Score,
    Request,
    Grant,
    Player,
    Other,
    Unknown,
}

/// `{ answer: 'holds' } | { answer: 'applied' } | { answer: 'refused', reason }`.
#[derive(Serialize, Deserialize)]
#[serde(tag = "answer", rename_all = "kebab-case")]
enum AnswerJs {
    Holds,
    Applied,
    Refused { reason: u32 },
}

impl From<AnswerJs> for Answer {
    fn from(answer: AnswerJs) -> Self {
        match answer {
            AnswerJs::Holds => Self::Holds,
            AnswerJs::Applied => Self::Applied,
            AnswerJs::Refused { reason } => Self::Refused(reason),
        }
    }
}

impl From<Answer> for AnswerJs {
    fn from(answer: Answer) -> Self {
        match answer {
            Answer::Holds => Self::Holds,
            Answer::Applied => Self::Applied,
            Answer::Refused(reason) => Self::Refused { reason },
        }
    }
}

/// `{ state: 'held' } | { state: 'acknowledged', answer } | { state: 'no-answer' }`.
#[derive(Serialize, Deserialize)]
#[serde(tag = "state", rename_all = "kebab-case")]
enum StateJs {
    Held,
    Acknowledged { answer: AnswerJs },
    NoAnswer,
}

impl From<StateJs> for State {
    fn from(state: StateJs) -> Self {
        match state {
            StateJs::Held => Self::Held,
            StateJs::Acknowledged { answer } => Self::Acknowledged(answer.into()),
            StateJs::NoAnswer => Self::AcknowledgedNoAnswer,
        }
    }
}

impl From<State> for StateJs {
    fn from(state: State) -> Self {
        match state {
            State::Held => Self::Held,
            State::Acknowledged(answer) => Self::Acknowledged {
                answer: answer.into(),
            },
            State::AcknowledgedNoAnswer => Self::NoAnswer,
        }
    }
}

/// `{ id, kind, state }`.
#[derive(Serialize, Deserialize)]
struct EntryJs {
    id: Id,
    #[serde(with = "KindJs")]
    kind: Kind,
    state: StateJs,
}

impl From<EntryJs> for Entry {
    fn from(entry: EntryJs) -> Self {
        Self {
            id: entry.id.0,
            kind: entry.kind,
            state: entry.state.into(),
        }
    }
}

impl From<Entry> for EntryJs {
    fn from(entry: Entry) -> Self {
        Self {
            id: Id(entry.id),
            kind: entry.kind,
            state: entry.state.into(),
        }
    }
}

/// An answer as `AnswerJs` tags it, or `{ answer: 'retry-later' }`.
#[derive(Deserialize)]
#[serde(tag = "answer", rename_all = "kebab-case")]
enum ReplyAnswerJs {
    Holds,
    Applied,
    Refused { reason: u32 },
    RetryLater,
}

impl From<ReplyAnswerJs> for ReplyAnswer {
    fn from(answer: ReplyAnswerJs) -> Self {
        match answer {
            ReplyAnswerJs::Holds => Self::Answered(Answer::Holds),
            ReplyAnswerJs::Applied => Self::Answered(Answer::Applied),
            ReplyAnswerJs::Refused { reason } => Self::Answered(Answer::Refused(reason)),
            ReplyAnswerJs::RetryLater => Self::RetryLater,
        }
    }
}

/// `{ id, answer }`.
#[derive(Deserialize)]
struct ReplyItemJs {
    id: Id,
    answer: ReplyAnswerJs,
}

#[derive(Serialize)]
struct BatchJs {
    ids: Vec<Id>,
    epoch: Option<u64>,
}

#[derive(Serialize)]
struct AppliedJs {
    entries: Vec<EntryJs>,
    epoch: u64,
    unusable: Vec<Id>,
}

/// The largest whole number a JS number holds exactly, 2^53 - 1.
const MAX_SAFE_INTEGER: f64 = 9_007_199_254_740_991.0;

/// A whole number from `min` to 2^53 - 1, or an error naming `what`.
fn whole(value: &JsValue, min: f64, what: &str) -> Result<u64, JsError> {
    match value.as_f64() {
        Some(n) if n.trunc() == n && (min..=MAX_SAFE_INTEGER).contains(&n) => Ok(n as u64),
        Some(n) => Err(JsError::new(&format!(
            "{what} is a whole number from {min} to 2^53 - 1, not {n}"
        ))),
        None => Err(JsError::new(&format!(
            "{what} is a whole number from {min} to 2^53 - 1, not {value:?}"
        ))),
    }
}

/// An epoch the server sent: its epochs start at 1.
fn server_epoch(value: &JsValue, what: &str) -> Result<Epoch, JsError> {
    whole(value, 1.0, what).map(Epoch)
}

/// The journal's epoch: `null` if it has never heard one.
fn journal_epoch(value: &JsValue) -> Result<Option<Epoch>, JsError> {
    if value.is_null() {
        Ok(None)
    } else {
        server_epoch(value, "the journal's epoch (or null)").map(Some)
    }
}

fn read_entries(value: JsValue) -> Result<Vec<Entry>, JsError> {
    let entries: Vec<EntryJs> = serde_wasm_bindgen::from_value(value)?;
    Ok(entries.into_iter().map(Entry::from).collect())
}

/// `value` as a plain JS value, with `None` as `null`.
fn to_js<T: Serialize>(value: &T) -> Result<JsValue, JsError> {
    Ok(value.serialize(&serde_wasm_bindgen::Serializer::new().serialize_missing_as_null(true))?)
}

/// The batch a sync cycle sends, `{ ids, epoch }`, from the journal's `entries` (in journal order,
/// each `{ id, kind, state }`) at `epoch` (`null` if it has never heard one), at most `limit`
/// records.
#[wasm_bindgen]
pub fn next_batch(entries: JsValue, epoch: JsValue, limit: JsValue) -> Result<JsValue, JsError> {
    let limit = whole(&limit, 0.0, "the limit")?;
    let Batch { ids, epoch } = fortymm_core::next_batch(
        &read_entries(entries)?,
        journal_epoch(&epoch)?,
        usize::try_from(limit).unwrap_or(usize::MAX),
    );
    to_js(&BatchJs {
        ids: ids.into_iter().map(Id).collect(),
        epoch: epoch.map(|e| e.0),
    })
}

/// The journal, `{ entries, epoch, unusable }`, after a reply answered in `reply_epoch` (from 1)
/// with `reply` (each `{ id, answer }`), from the journal's `entries` at `epoch` (`null` if it has
/// never heard one). `unusable` lists the records whose answer their kind never gets.
#[wasm_bindgen]
pub fn apply_reply(
    entries: JsValue,
    epoch: JsValue,
    reply_epoch: JsValue,
    reply: JsValue,
) -> Result<JsValue, JsError> {
    let reply_epoch = server_epoch(&reply_epoch, "a reply's epoch")?;
    let epoch = journal_epoch(&epoch)?;
    let entries = read_entries(entries)?;
    let reply: Vec<ReplyItemJs> = serde_wasm_bindgen::from_value(reply)?;
    let reply: Vec<_> = reply
        .into_iter()
        .map(|item| (item.id.0, item.answer.into()))
        .collect();
    let Applied {
        entries,
        epoch,
        unusable,
    } = fortymm_core::apply_reply(&entries, epoch, reply_epoch, &reply);
    to_js(&AppliedJs {
        entries: entries.into_iter().map(EntryJs::from).collect(),
        epoch: epoch.0,
        unusable: unusable.into_iter().map(Id).collect(),
    })
}

// ---------------------------------------------------------------------------------------------
// The parcel's byte form (core/src/parcel.rs). A record crosses as `{ body, signature }`, two
// `Uint8Array`s, neither of them read. The environment crosses as a `bigint`, because it may be
// any number up to 2^64 - 1.

#[derive(Deserialize, Serialize)]
struct RecordJs {
    #[serde(with = "serde_bytes")]
    body: Vec<u8>,
    #[serde(with = "serde_bytes")]
    signature: Vec<u8>,
}

#[derive(Serialize)]
struct ParcelJs {
    environment: u64,
    records: Vec<RecordJs>,
}

/// The bytes of a parcel of `records` (each `{ body, signature }`), in order, for
/// `environment`. Throws for a signature that is not 64 bytes, a body that is not a map of the
/// CBOR profile or is longer than 4,096 bytes, bodies that together come to more than 1 MiB, a
/// parcel that would be longer than 1 MiB, or an
/// environment that is not a `bigint` from 0 to 2^64 - 1.
#[wasm_bindgen]
pub fn pack(environment: JsValue, records: JsValue) -> Result<Vec<u8>, JsError> {
    // Checked here: a `u64` argument would take any bigint modulo 2^64.
    let environment = u64::try_from(environment)
        .map_err(|_| JsError::new("an environment is a bigint from 0 to 2^64 - 1"))?;
    let records: Vec<RecordJs> = serde_wasm_bindgen::from_value(records)?;
    let records = records
        .into_iter()
        .map(|RecordJs { body, signature }| {
            Ok(fortymm_core::parcel::Record {
                body,
                signature: signature
                    .try_into()
                    .map_err(|_| JsError::new("a signature is 64 bytes"))?,
            })
        })
        .collect::<Result<Vec<_>, JsError>>()?;
    Ok(fortymm_core::parcel::pack(&fortymm_core::parcel::Parcel {
        environment,
        records,
    })?)
}

/// The parcel in `bytes`, `{ environment, records }`, with the records (each
/// `{ body, signature }`) in order. Throws "damaged parcel" for bytes that are not a parcel.
#[wasm_bindgen]
pub fn unpack(bytes: &[u8]) -> Result<JsValue, JsError> {
    let parcel = fortymm_core::parcel::unpack(bytes)?;
    let parcel = ParcelJs {
        environment: parcel.environment,
        records: parcel
            .records
            .into_iter()
            .map(|record| RecordJs {
                body: record.body,
                signature: record.signature.to_vec(),
            })
            .collect(),
    };
    Ok(parcel.serialize(
        &serde_wasm_bindgen::Serializer::new().serialize_large_number_types_as_bigints(true),
    )?)
}
