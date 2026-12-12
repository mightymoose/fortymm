//! FortyMM shared core (design section 14): pure functions, the same on every platform. No input
//! or output, no keys, no clock and no random generator.
//!
//! So far it holds a key's computed ids ([`ids`]) and the generated username of a player
//! ([`username`]), which is all a device needs to show who it is with no server (design sections
//! 4, "Derived ids", and 8.4), and which held records a sync cycle sends and how a reply changes
//! the journal ([`journal`], design section 5), and the strict CBOR profile records are written
//! in ([`cbor`], design section 4, "Algorithms"), and how a record body decodes, what intake needs
//! from it and how to build the body of a `hello` ([`record`], design sections 4 and 7), and the
//! server's intake decision for a parcel ([`intake`], design section 7), and whether a record's
//! signature is good ([`signature`], design section 4), and what one record's bytes and signature
//! give that decision ([`check`], design section 7, intake steps 1 and 3), and how records are
//! packed into a parcel's bytes and unpacked again ([`parcel`], design section 6), and how a
//! match's terms are written, read and shown ([`terms`], design section 4, "Match terms"), and
//! how a temporary score's value is written and read ([`score_value`], design section 4, "Kinds
//! defined at this layer"). Every number and list in the format is in [`layout`] and is described
//! in FORMAT.md.

pub mod cbor;
pub mod check;
mod hex;
pub mod ids;
pub mod intake;
pub mod journal;
pub mod layout;
pub mod parcel;
pub mod record;
pub mod score_value;
pub mod signature;
pub mod terms;
pub mod username;

pub use ids::{AccountId, BadPublicKey, MatchId, PlayerId, PublicKey, Tag};
pub use intake::{Check, Checked, Item, Outcome, Signer, intake};
pub use journal::{
    Answer, Applied, Batch, Entry, Epoch, Kind, RecordId, ReplyAnswer, Seen, State, apply_reply,
    next_batch, see_epoch,
};
pub use username::BadSuffixLength;

/// A greeting, to prove the core builds into every host.
pub fn hello_world() -> &'static str {
    "Hello World"
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hello_world_greets_the_world() {
        assert_eq!(hello_world(), "Hello World");
    }
}
