//! The journal's sync decisions (design section 5, "Backlogs" and "A new epoch"): which held
//! records a sync cycle sends. Pure: the host keeps the journal and does the sending.

use crate::ids::id;

id!(
    /// The id of a record in the journal.
    RecordId
);

/// What the sync decisions need to know about a record's kind.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// A temporary score. Nothing depends on one, so it is sent after everything else.
    Score,
    /// A request (design section 8.3).
    Request,
    /// One signature on a grant (design section 8.3, "Grants").
    Grant,
    /// A player.
    Player,
    /// Any other kind this app knows: a result, a match, and so on.
    Other,
    /// A kind this app does not know, taken in from a newer app. It is sent with everything that
    /// is not a temporary score.
    Unknown,
}

/// An answer the server stores with a record and gives again on every repeat (design section 7,
/// "Answers").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Answer {
    /// The server holds the record.
    Held,
    /// The server applied the request.
    Applied,
    /// The server refused the record, with this reason code.
    Refused(u32),
}

/// Where a record stands with the server.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    /// The server has not said it holds the record.
    Held,
    /// The server holds the record and gave this answer.
    Acknowledged(Answer),
    /// The server holds the record but gave an answer its kind never gets, so none is kept.
    AcknowledgedNoAnswer,
}

/// One record in the journal.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Entry {
    /// The record's id.
    pub id: RecordId,
    /// The record's kind.
    pub kind: Kind,
    /// Where the record stands with the server.
    pub state: State,
}

/// The server's epoch, a number that only ever goes up (design section 5, "A new epoch").
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct Epoch(pub u64);

/// What one sync cycle sends.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Batch {
    /// The records to send, in order.
    pub ids: Vec<RecordId>,
    /// The highest epoch the journal has seen, or none if it has never heard one.
    pub epoch: Option<Epoch>,
}

/// The batch a sync cycle sends from `entries`, which are in journal order: every held record
/// that is not a temporary score in journal order, then every held temporary score in journal
/// order, at most `limit` of them. Keeping journal order among everything but scores is what lets
/// a request follow the records it depends on.
pub fn next_batch(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let held = entries.iter().filter(|e| e.state == State::Held);
    let (scores, others): (Vec<&Entry>, Vec<&Entry>) = held.partition(|e| e.kind == Kind::Score);
    let ids = others
        .into_iter()
        .chain(scores)
        .take(limit)
        .map(|e| e.id)
        .collect();
    Batch { ids, epoch }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn id(n: u8) -> RecordId {
        RecordId::from_bytes([n; 32])
    }

    fn entry(n: u8, kind: Kind, state: State) -> Entry {
        Entry {
            id: id(n),
            kind,
            state,
        }
    }

    fn held(n: u8, kind: Kind) -> Entry {
        entry(n, kind, State::Held)
    }

    fn ids(ns: &[u8]) -> Vec<RecordId> {
        ns.iter().copied().map(id).collect()
    }

    fn witness() -> Vec<Entry> {
        vec![
            entry(1, Kind::Other, State::Acknowledged(Answer::Held)),
            held(2, Kind::Score),
            held(3, Kind::Request),
            held(4, Kind::Other),
            held(5, Kind::Grant),
            held(6, Kind::Score),
        ]
    }

    #[test]
    fn a_full_limit_sends_the_first_held_records_that_are_not_scores() {
        assert_eq!(next_batch(&witness(), None, 2).ids, ids(&[3, 4]));
    }

    #[test]
    fn a_roomy_limit_sends_every_held_record_with_scores_last() {
        assert_eq!(next_batch(&witness(), None, 9).ids, ids(&[3, 4, 5, 2, 6]));
    }

    #[test]
    fn an_unknown_kind_is_sent_before_a_score() {
        let journal = [
            held(1, Kind::Score),
            held(2, Kind::Unknown),
            held(3, Kind::Unknown),
            held(4, Kind::Unknown),
        ];
        assert_eq!(next_batch(&journal, None, 9).ids, ids(&[2, 3, 4, 1]));
    }

    #[test]
    fn a_record_acknowledged_with_no_answer_is_not_sent() {
        let journal = [
            entry(1, Kind::Score, State::AcknowledgedNoAnswer),
            held(2, Kind::Score),
        ];
        assert_eq!(next_batch(&journal, None, 9).ids, ids(&[2]));
    }

    #[test]
    fn a_limit_of_zero_sends_nothing() {
        assert_eq!(next_batch(&witness(), None, 0).ids, ids(&[]));
    }

    #[test]
    fn an_empty_journal_sends_nothing() {
        assert_eq!(next_batch(&[], None, 9).ids, ids(&[]));
    }

    #[test]
    fn a_journal_that_never_heard_an_epoch_sends_none() {
        assert_eq!(next_batch(&witness(), None, 9).epoch, None);
    }

    #[test]
    fn the_batch_carries_the_journal_s_epoch() {
        assert_eq!(
            next_batch(&witness(), Some(Epoch(3)), 9).epoch,
            Some(Epoch(3))
        );
    }
}
