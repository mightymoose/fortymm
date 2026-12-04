//! The server's intake decision (design section 7, intake steps 1 to 4): for each record of a
//! parcel, in the parcel's order, whether it gets the answer the ledger already stored, is told
//! "retry later", or is stored now. Pure: the server reads the records, checks them, looks them up
//! and works out their accounts first, and stores what this decides afterwards. It is
//! `IntakeParcel` in `requirements/journal/ServerIntake.dfy`, and `tests/intake_vectors.rs`
//! replays the spec's cases against it.

use std::collections::{BTreeSet, HashMap};

use crate::ids::{AccountId, PublicKey};
use crate::journal::{Epoch, Kind, RecordId};

/// A record of a parcel, as intake sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    /// The record id. Two items with one id are copies of one record, since the id is the hash of
    /// its bytes. It is known even for a record that could not be decoded.
    pub id: RecordId,
    /// Whether the ledger held the record before this parcel.
    pub held: bool,
    /// Whether the record passed decoding and its signature check, and what the server could read
    /// of it.
    pub check: Check,
}

/// What came of decoding a record and checking its signature (design section 7, intake steps 1
/// and 3). A record that failed either carries no kind and no named accounts: the server cannot
/// tell that it is not a request, and cannot read which accounts it names.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Check {
    /// Decoded, and its signature verified.
    Passed(Checked),
    /// Failed decoding. `None` when its signer could not be read either.
    FailedDecode(Option<Signer>),
    /// Decoded, so its signer was read, but its signature did not verify.
    FailedSignature(Signer),
}

impl Check {
    /// Who signed the record, if the server could read it.
    pub fn signer(&self) -> Option<&Signer> {
        match self {
            Check::Passed(checked) => Some(&checked.signer),
            Check::FailedDecode(signer) => signer.as_ref(),
            Check::FailedSignature(signer) => Some(signer),
        }
    }
}

/// A record that passed decoding and its signature check.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Checked {
    /// The record's class.
    pub kind: Kind,
    /// Who signed it.
    pub signer: Signer,
    /// For a request or a signature on a grant, every account whose authority it changes besides
    /// its signer's: the account a staff `suspend`, `reinstate`, `revoke` or `close-account` is
    /// for, the account a handover leaves, the account a `join` becomes part of. Ignored for every
    /// other kind: an unknown kind's named accounts the server cannot read, and a score, player or
    /// other record changes no account's authority.
    pub names: BTreeSet<AccountId>,
}

/// The key that signed a record, and the account it belongs to.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Signer {
    /// The key that signed it.
    pub key: PublicKey,
    /// The account that key belongs to now. The server works it out once per parcel, so every
    /// item of one key carries the same account.
    pub account: AccountId,
}

/// What intake does with one record.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// Give the answer the ledger stored with it.
    Early,
    /// Answer "retry later" and store nothing.
    Retry,
    /// Spend one of its signer's budget and store it now.
    Store,
}

/// A request, a signature on a grant, or a kind the server does not know: held back, it makes
/// later requests and grant signatures wait, and the accounts it changes.
fn gated(kind: Kind) -> bool {
    matches!(kind, Kind::Request | Kind::Grant | Kind::Unknown)
}

/// What a request's judgment can rest on: held back, it makes later requests and grant
/// signatures wait. A held-back result, match or score makes nothing wait.
fn depended_on(kind: Kind) -> bool {
    gated(kind) || kind == Kind::Player
}

/// The outcome for each of `items`, in order (design section 7, intake steps 1 to 4).
///
/// `budget` is how many records each key may still have stored; a key it leaves out has none
/// left. `parcel_epoch` is the epoch the parcel carried, if any. A parcel that carries an epoch
/// other than `server_epoch`, lower or higher, has every record the ledger does not hold told
/// "retry later"; one that carries none is current.
///
/// A record the ledger holds, from before the parcel or stored from an earlier copy in it, gets
/// its stored answer, spending nothing, whether or not it passed its checks. Otherwise a record
/// that failed decoding or its signature check is told "retry later" and is held back like an
/// unknown kind: later requests and grant signatures wait, and so does its signer's account if
/// its signer could be read. A record that passed is told "retry later" when the parcel is stale,
/// its kind is unknown, its signer has no budget left, an earlier request, grant signature, player
/// record, unknown kind or failed record was told "retry later" and it is a request or grant
/// signature, or an earlier request, grant signature, unknown kind or failed record changing its
/// account was told "retry later". Otherwise it is stored.
pub fn intake(
    items: &[Item],
    budget: &HashMap<PublicKey, u32>,
    parcel_epoch: Option<Epoch>,
    server_epoch: Epoch,
) -> Vec<Outcome> {
    let stale = parcel_epoch.is_some_and(|e| e != server_epoch);
    // A stale parcel is judged as if a record before its first had been told "retry later".
    let mut retried = stale;
    let mut waiting: BTreeSet<AccountId> = BTreeSet::new();
    let mut left = budget.clone();
    let mut stored: BTreeSet<RecordId> = BTreeSet::new();
    items
        .iter()
        .map(|item| {
            if item.held || stored.contains(&item.id) {
                return Outcome::Early;
            }
            let checked = match &item.check {
                Check::Passed(checked) => checked,
                // Held back like an unknown kind: it may be a request, and which accounts it
                // names cannot be read.
                failed => {
                    retried = true;
                    waiting.extend(failed.signer().map(|s| s.account));
                    return Outcome::Retry;
                }
            };
            let signer = &checked.signer;
            let remaining = left.get(&signer.key).copied().unwrap_or(0);
            if stale
                || checked.kind == Kind::Unknown
                || (retried && gated(checked.kind))
                || waiting.contains(&signer.account)
                || remaining == 0
            {
                retried |= depended_on(checked.kind);
                if gated(checked.kind) {
                    waiting.insert(signer.account);
                    if checked.kind != Kind::Unknown {
                        waiting.extend(checked.names.iter().copied());
                    }
                }
                Outcome::Retry
            } else {
                left.insert(signer.key, remaining - 1);
                stored.insert(item.id);
                Outcome::Store
            }
        })
        .collect()
}
