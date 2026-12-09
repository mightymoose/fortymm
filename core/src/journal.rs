//! The journal's sync decisions (design section 5, "Backlogs" and "A new epoch"): which held
//! records a sync cycle sends, and how the server's reply changes the journal. Pure: the host
//! keeps the journal and does the sending.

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
    Holds,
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

/// One record's answer in a parcels reply (design section 7, "Answers").
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReplyAnswer {
    /// The server stored the record with this answer.
    Answered(Answer),
    /// The server stored nothing, so a later delivery of the record is judged afresh.
    RetryLater,
}

/// The journal after a reply.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Applied {
    /// The entries, in the same journal order.
    pub entries: Vec<Entry>,
    /// The highest epoch the journal has seen, now the reply's or a higher one.
    pub epoch: Epoch,
    /// The records whose answer could not be used, so the fault can be reported: those the reply
    /// could change and gave an answer their kind never gets, in journal order.
    pub unusable: Vec<RecordId>,
}

/// Whether the server gives `kind` the answer `answer`. A kind this app does not know takes any
/// answer, because the server knows the kind and judges it by that.
fn fits(kind: Kind, answer: Answer) -> bool {
    match kind {
        Kind::Request => matches!(answer, Answer::Applied | Answer::Refused(_)),
        Kind::Grant => matches!(answer, Answer::Holds | Answer::Refused(_)),
        Kind::Score | Kind::Player | Kind::Other => answer == Answer::Holds,
        Kind::Unknown => true,
    }
}

/// The journal `entries` at `epoch` (none if it has never heard one) after a reply answered in
/// `reply_epoch`. A reply from a lower epoch comes from a cycle that overlapped a new epoch and
/// is ignored whole. A higher epoch first returns every record to held in its place, because the
/// server may have lost what it acknowledged. Then a held record takes the first answer naming it
/// that fits its kind. With none, an answer its kind never gets still says the server holds it, so
/// it is acknowledged with no answer kept and is not sent again. "Retry later" changes nothing,
/// and a record that is no longer held never changes within an epoch.
pub fn apply_reply(
    entries: &[Entry],
    epoch: Option<Epoch>,
    reply_epoch: Epoch,
    reply: &[(RecordId, ReplyAnswer)],
) -> Applied {
    if let Some(journal_epoch) = epoch
        && reply_epoch < journal_epoch
    {
        return Applied {
            entries: entries.to_vec(),
            epoch: journal_epoch,
            unusable: Vec::new(),
        };
    }
    let reset = epoch != Some(reply_epoch);
    let answers = |id: RecordId| {
        reply.iter().filter_map(move |&(named, a)| match a {
            ReplyAnswer::Answered(answer) if named == id => Some(answer),
            _ => None,
        })
    };
    let seen: Vec<Entry> = entries
        .iter()
        .map(|&e| {
            if reset {
                Entry {
                    state: State::Held,
                    ..e
                }
            } else {
                e
            }
        })
        .collect();
    let unusable = seen
        .iter()
        .filter(|e| e.state == State::Held && answers(e.id).any(|a| !fits(e.kind, a)))
        .map(|e| e.id)
        .collect();
    let entries = seen
        .into_iter()
        .map(|e| {
            if e.state != State::Held {
                return e;
            }
            let state = match answers(e.id).find(|&a| fits(e.kind, a)) {
                Some(answer) => State::Acknowledged(answer),
                None if answers(e.id).next().is_some() => State::AcknowledgedNoAnswer,
                None => State::Held,
            };
            Entry { state, ..e }
        })
        .collect();
    Applied {
        entries,
        epoch: reply_epoch,
        unusable,
    }
}

/// The journal after hearing the server's epoch from a pull.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Seen {
    /// The entries, in the same journal order.
    pub entries: Vec<Entry>,
    /// The highest epoch the journal has seen, now `seen` or a higher one.
    pub epoch: Epoch,
}

/// The journal `entries` at `epoch` (none if it has never heard one) after a pull carried the
/// server's epoch `seen`. A higher one than the journal's starts a new epoch: every record goes
/// back to held in its place, its stored answer dropped, because it described a ledger that may no
/// longer exist. Any other changes nothing. A journal that has never heard an epoch takes the one
/// it sees.
pub fn see_epoch(entries: &[Entry], epoch: Option<Epoch>, seen: Epoch) -> Seen {
    match epoch {
        Some(journal_epoch) if journal_epoch >= seen => Seen {
            entries: entries.to_vec(),
            epoch: journal_epoch,
        },
        _ => Seen {
            entries: entries
                .iter()
                .map(|&e| Entry {
                    state: State::Held,
                    ..e
                })
                .collect(),
            epoch: seen,
        },
    }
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
            entry(1, Kind::Other, State::Acknowledged(Answer::Holds)),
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

    fn acked(n: u8, kind: Kind, answer: Answer) -> Entry {
        entry(n, kind, State::Acknowledged(answer))
    }

    fn answered(n: u8, answer: Answer) -> (RecordId, ReplyAnswer) {
        (id(n), ReplyAnswer::Answered(answer))
    }

    fn witness_reply() -> Vec<(RecordId, ReplyAnswer)> {
        vec![
            answered(3, Answer::Applied),
            (id(4), ReplyAnswer::RetryLater),
            answered(1, Answer::Refused(2)),
            answered(5, Answer::Refused(7)),
            answered(2, Answer::Applied),
        ]
    }

    fn same_epoch(entries: &[Entry], reply: &[(RecordId, ReplyAnswer)]) -> Applied {
        apply_reply(entries, Some(Epoch(1)), Epoch(1), reply)
    }

    #[test]
    fn a_reply_acknowledges_the_records_its_answers_fit() {
        assert_eq!(
            same_epoch(&witness(), &witness_reply()).entries,
            vec![
                acked(1, Kind::Other, Answer::Holds),
                entry(2, Kind::Score, State::AcknowledgedNoAnswer),
                acked(3, Kind::Request, Answer::Applied),
                held(4, Kind::Other),
                acked(5, Kind::Grant, Answer::Refused(7)),
                held(6, Kind::Score),
            ]
        );
    }

    #[test]
    fn a_reply_lists_the_held_records_it_gave_an_answer_their_kind_never_gets() {
        assert_eq!(same_epoch(&witness(), &witness_reply()).unusable, ids(&[2]));
    }

    fn epoch_journal() -> Vec<Entry> {
        vec![
            acked(1, Kind::Request, Answer::Applied),
            acked(2, Kind::Other, Answer::Holds),
            held(3, Kind::Score),
        ]
    }

    #[test]
    fn a_higher_epoch_returns_every_record_to_held_before_its_answers_apply() {
        assert_eq!(
            apply_reply(
                &epoch_journal(),
                Some(Epoch(1)),
                Epoch(2),
                &[answered(1, Answer::Refused(4))]
            ),
            Applied {
                entries: vec![
                    acked(1, Kind::Request, Answer::Refused(4)),
                    held(2, Kind::Other),
                    held(3, Kind::Score),
                ],
                epoch: Epoch(2),
                unusable: vec![],
            }
        );
    }

    #[test]
    fn a_reply_from_a_lower_epoch_changes_nothing() {
        assert_eq!(
            apply_reply(
                &epoch_journal(),
                Some(Epoch(2)),
                Epoch(1),
                &[answered(2, Answer::Holds)]
            ),
            Applied {
                entries: epoch_journal(),
                epoch: Epoch(2),
                unusable: vec![],
            }
        );
    }

    #[test]
    fn an_unknown_kind_takes_whatever_the_server_answers() {
        let journal = [
            held(1, Kind::Score),
            held(2, Kind::Unknown),
            held(3, Kind::Unknown),
            held(4, Kind::Unknown),
        ];
        let reply = [
            answered(2, Answer::Applied),
            answered(3, Answer::Holds),
            answered(4, Answer::Refused(1)),
        ];
        assert_eq!(
            same_epoch(&journal, &reply).entries,
            vec![
                held(1, Kind::Score),
                acked(2, Kind::Unknown, Answer::Applied),
                acked(3, Kind::Unknown, Answer::Holds),
                acked(4, Kind::Unknown, Answer::Refused(1)),
            ]
        );
    }

    #[test]
    fn a_fitting_answer_before_a_wrong_kind_one_is_kept_and_listed() {
        let reply = [answered(1, Answer::Applied), answered(1, Answer::Holds)];
        assert_eq!(
            same_epoch(&[held(1, Kind::Request)], &reply),
            Applied {
                entries: vec![acked(1, Kind::Request, Answer::Applied)],
                epoch: Epoch(1),
                unusable: ids(&[1]),
            }
        );
    }

    #[test]
    fn a_fitting_answer_after_a_wrong_kind_one_is_kept_and_listed() {
        let reply = [answered(1, Answer::Holds), answered(1, Answer::Refused(3))];
        assert_eq!(
            same_epoch(&[held(1, Kind::Request)], &reply),
            Applied {
                entries: vec![acked(1, Kind::Request, Answer::Refused(3))],
                epoch: Epoch(1),
                unusable: ids(&[1]),
            }
        );
    }

    #[test]
    fn a_higher_epoch_returns_a_record_acknowledged_with_no_answer_to_held() {
        let journal = [entry(1, Kind::Score, State::AcknowledgedNoAnswer)];
        assert_eq!(
            apply_reply(&journal, Some(Epoch(1)), Epoch(2), &[]).entries,
            vec![held(1, Kind::Score)]
        );
    }

    #[test]
    fn a_journal_that_never_heard_an_epoch_takes_the_first_reply_s() {
        assert_eq!(
            apply_reply(&[held(1, Kind::Score)], None, Epoch(1), &[]).epoch,
            Epoch(1)
        );
    }
}
