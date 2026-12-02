//! The server's intake decision (design section 7, intake steps 2 and 4): for each record of a
//! parcel, in the parcel's order, whether it gets the answer the ledger already stored, is told
//! "retry later", or is stored now. Pure: the server reads the records, looks them up and works
//! out their accounts first, and stores what this decides afterwards. It is
//! `IntakeParcel` in `requirements/journal/ServerIntake.dfy`, and `tests/intake_vectors.rs`
//! replays the spec's cases against it.

use std::collections::{BTreeSet, HashMap};

use crate::ids::{AccountId, PublicKey};
use crate::journal::{Epoch, Kind, RecordId};

/// A record of a parcel, as intake sees it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Item {
    /// The record id. Two items with one id are copies of one record, since the id is the hash of
    /// its bytes.
    pub id: RecordId,
    /// The record's class.
    pub kind: Kind,
    /// The key that signed it.
    pub signer: PublicKey,
    /// The account that key belongs to now. The server works it out once per parcel, so every
    /// item of one signer carries the same account.
    pub account: AccountId,
    /// For a request or a signature on a grant, every account whose authority it changes besides
    /// its signer's: the account a staff `suspend`, `reinstate`, `revoke` or `close-account` is
    /// for, the account a handover leaves, the account a `join` becomes part of. Ignored for every
    /// other kind: an unknown kind's named accounts the server cannot read, and a score, player or
    /// other record changes no account's authority.
    pub names: BTreeSet<AccountId>,
    /// Whether the ledger held the record before this parcel.
    pub held: bool,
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

/// The outcome for each of `items`, in order (design section 7, intake steps 2 and 4).
///
/// `budget` is how many records each signer may still have stored; a signer it leaves out has
/// none left. `parcel_epoch` is the epoch the parcel carried, if any. A parcel that carries an
/// epoch other than `server_epoch`, lower or higher, has every record the ledger does not hold
/// told "retry later"; one that carries none is current.
///
/// A record the ledger holds, from before the parcel or stored from an earlier copy in it, gets
/// its stored answer, spending nothing. Otherwise it is told "retry later" when the parcel is
/// stale, its kind is unknown, its signer has no budget left, an earlier request, grant signature,
/// player record or unknown kind was told "retry later" and it is a request or grant signature,
/// or an earlier request, grant signature or unknown kind changing its account was told "retry
/// later". Otherwise it is stored.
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
            let remaining = left.get(&item.signer).copied().unwrap_or(0);
            if stale
                || item.kind == Kind::Unknown
                || (retried && gated(item.kind))
                || waiting.contains(&item.account)
                || remaining == 0
            {
                retried |= depended_on(item.kind);
                if gated(item.kind) {
                    waiting.insert(item.account);
                    if item.kind != Kind::Unknown {
                        waiting.extend(item.names.iter().copied());
                    }
                }
                Outcome::Retry
            } else {
                left.insert(item.signer, remaining - 1);
                stored.insert(item.id);
                Outcome::Store
            }
        })
        .collect()
}
