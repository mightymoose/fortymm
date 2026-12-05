//! Checking one record as it arrives (design section 7, intake steps 1 and 3): its bytes and its
//! 64-byte signature become its record id and the [`Check`] that [`crate::intake`] takes, with
//! what the server needs to log a failure. The server calls it for each record of a parcel that
//! the ledger does not already hold; a device calls it for each record it takes in (design
//! section 5.3, `intake`). FORMAT.md section 4, "Checking a record".
//!
//! The steps, in the design's order: the id is the hash of the bytes, whatever they hold; then the
//! body is decoded strictly and its environment checked (step 1); then its signature (step 3). A
//! record that fails one step is not taken to the next, so a body that does not decode costs no
//! curve arithmetic.

use std::collections::{BTreeSet, HashMap};
use std::fmt;

use crate::ids::{AccountId, PlayerId, PublicKey};
use crate::intake::{Check, Checked, Signer};
use crate::journal::RecordId;
use crate::record::{self, Environment, Party, Unreadable};
use crate::signature;

/// Why a record failed its check, for the server's log (design section 7, intake step 1: "why the
/// record failed, and its id and signer where they could be read").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Failure {
    /// The bytes are not a record body (step 1).
    Unreadable(Unreadable),
    /// The body was made for another environment (step 1). Holds the record's. Given whenever
    /// strict decoding reads as far as the signer, whether or not the rest decodes.
    Environment(Environment),
    /// The body decodes in this environment, but its signature is not a good one by its signer
    /// (step 3).
    Signature,
}

impl fmt::Display for Failure {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Failure::Unreadable(reason) => write!(f, "does not decode: {reason}"),
            Failure::Environment(Environment(number)) => {
                write!(f, "made for environment {number}")
            }
            Failure::Signature => write!(f, "its signature does not verify"),
        }
    }
}

/// What came of checking one record.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Report {
    /// The record id: the hash of the bytes, whether or not they decode.
    pub id: RecordId,
    /// What intake takes.
    pub check: Check,
    /// Why it failed, or `None` when it passed. A record of a kind this build does not know
    /// passes when its signature is good, yet intake still answers it "retry later", and the
    /// design has the server log that too (section 7, intake step 1): the server logs a passed
    /// check whose kind is unknown, as a kind it does not know.
    pub failure: Option<Failure>,
    /// The players the record names whose account `players` did not give, in the order the body
    /// names them. Their accounts are left out of the check's names, so they are not held back
    /// (FORMAT.md section 4, "Checking a record"). Empty for a record that failed.
    pub unresolved: Vec<PlayerId>,
    /// The body's kind number (key 1, FORMAT.md section 4), when the body decodes strictly,
    /// whatever its environment or signature; `None` when it does not decode. The server stores
    /// it with the record, so no second reader of the bytes is needed.
    pub kind_number: Option<u64>,
}

/// Who signed: the key, and its account. For now every key is its own account.
fn signer(key: PublicKey) -> Signer {
    Signer {
        key,
        account: key.account_id(),
    }
}

/// Check one record: `body` its bytes, `signature` its stored signature (r then s), `environment`
/// the one this server or device runs in, and `players` the account of each player the caller
/// knows.
///
/// - A body that does not decode fails decoding, with its signer if strict decoding read as far as
///   it ([`record::signer`]).
/// - A body made for another environment fails decoding, with its signer. The environment is
///   checked as soon as strict decoding reaches the signer, so the reason given is the environment
///   even when a later field fails too.
/// - A body whose signature is not a good one by its signer fails its signature check. That
///   includes a signer with no point on the curve and a signature with a high s.
/// - Otherwise it passes, with its class, its signer, and the accounts it names: the account of
///   the key a `revoke` names, and the account `players` gives for the player a `suspend` or
///   `reinstate` is for or a handover's account that leaves. A kind this build does not know
///   passes too when its signature is good, and names nothing.
pub fn check(
    body: &[u8],
    signature: &[u8; signature::LENGTH],
    environment: Environment,
    players: &HashMap<PlayerId, AccountId>,
) -> Report {
    let id = record::id(body);
    let failed = |check, failure, kind_number| Report {
        id,
        check,
        failure: Some(failure),
        unresolved: vec![],
        kind_number,
    };
    let decoded = match record::decode(body) {
        Ok(decoded) => decoded,
        Err(reason) => {
            // The design checks the environment first (step 1), so a body that decodes as far as
            // its signer, for another environment, is logged as that whatever fails later.
            let failure = match record::opening(body) {
                Some(opening) if opening.environment != environment => {
                    Failure::Environment(opening.environment)
                }
                _ => Failure::Unreadable(reason),
            };
            return failed(
                Check::FailedDecode(record::signer(body).map(signer)),
                failure,
                None,
            );
        }
    };
    let reading = record::reading(body, &decoded);
    let signed_by = signer(reading.signer);
    if decoded.header.environment != environment {
        return failed(
            Check::FailedDecode(Some(signed_by)),
            Failure::Environment(decoded.header.environment),
            Some(decoded.header.kind),
        );
    }
    if !signature::verify(reading.signer.as_bytes(), body, signature) {
        return failed(
            Check::FailedSignature(signed_by),
            Failure::Signature,
            Some(decoded.header.kind),
        );
    }
    let mut names = BTreeSet::new();
    let mut unresolved = vec![];
    match reading.affects {
        Some(Party::Key(key)) => {
            names.insert(key.account_id());
        }
        Some(Party::Player(player)) => match players.get(&player) {
            Some(account) => {
                names.insert(*account);
            }
            None => unresolved.push(player),
        },
        None => {}
    }
    Report {
        id,
        check: Check::Passed(Checked {
            kind: reading.kind,
            signer: signed_by,
            names,
        }),
        failure: None,
        unresolved,
        kind_number: Some(decoded.header.kind),
    }
}
