//! `next_batch`, `apply_reply` and `see_epoch` against the SyncDecisions Dafny spec:
//! core/vectors/journal.json
//! holds cases the compiled spec decided (requirements/oracle/vectors.py,
//! `./bin/mise run requirements:oracle-vectors`), and every case must give the same result here.
//! The wrong versions below show the cases are enough to catch each mistake they stand for.

use std::sync::LazyLock;

use fortymm_core::{
    Answer, Applied, Batch, Entry, Epoch, Kind, RecordId, ReplyAnswer, Seen, State, apply_reply,
    next_batch, see_epoch,
};
use serde_json::Value as Json;

const PATH: &str = "vectors/journal.json";

#[derive(Debug)]
struct Case {
    journal: Vec<Entry>,
    epoch: Option<Epoch>,
    limit: usize,
    expected: Batch,
}

type NextBatch = fn(&[Entry], Option<Epoch>, usize) -> Batch;

fn record_id(n: &Json) -> RecordId {
    let mut bytes = [0; 32];
    bytes[..8].copy_from_slice(&n.as_u64().unwrap().to_le_bytes());
    RecordId::from_bytes(bytes)
}

fn kind(name: &str) -> Kind {
    match name {
        "score" => Kind::Score,
        "request" => Kind::Request,
        "grant" => Kind::Grant,
        "player" => Kind::Player,
        "other" => Kind::Other,
        "unknown" => Kind::Unknown,
        _ => panic!("not a kind: {name}"),
    }
}

fn answer(name: &str) -> Answer {
    match name {
        "holds" => Answer::Holds,
        "applied" => Answer::Applied,
        _ => {
            let reason = name
                .strip_prefix("refused(")
                .and_then(|r| r.strip_suffix(')'))
                .unwrap_or_else(|| panic!("not an answer: {name}"));
            Answer::Refused(reason.parse().unwrap())
        }
    }
}

fn state(name: &str) -> State {
    match name {
        "held" => State::Held,
        "no_answer" => State::AcknowledgedNoAnswer,
        _ => State::Acknowledged(answer(name)),
    }
}

fn epoch(value: &Json) -> Option<Epoch> {
    value.as_u64().map(Epoch)
}

fn entry(value: &Json) -> Entry {
    Entry {
        id: record_id(&value[0]),
        kind: kind(value[1].as_str().unwrap()),
        state: state(value[2].as_str().unwrap()),
    }
}

fn case(value: &Json) -> Case {
    Case {
        journal: value["journal"]
            .as_array()
            .unwrap()
            .iter()
            .map(entry)
            .collect(),
        epoch: epoch(&value["epoch"]),
        limit: value["limit"].as_u64().unwrap() as usize,
        expected: Batch {
            ids: value["expected"]["ids"]
                .as_array()
                .unwrap()
                .iter()
                .map(record_id)
                .collect(),
            epoch: epoch(&value["expected"]["epoch"]),
        },
    }
}

static FILE: LazyLock<Json> = LazyLock::new(|| {
    let text = std::fs::read_to_string(PATH).expect("vectors/journal.json exists");
    serde_json::from_str(&text).unwrap()
});

fn cases<T>(name: &str, parse: fn(&Json) -> T) -> Vec<T> {
    FILE[name].as_array().unwrap().iter().map(parse).collect()
}

static CASES: LazyLock<Vec<Case>> = LazyLock::new(|| cases("next_batch", case));

/// The cases where `f` gives a batch other than the spec's, each with the batch it gave.
fn differences(f: NextBatch) -> Vec<(&'static Case, Batch)> {
    CASES
        .iter()
        .filter_map(|case| {
            let got = f(&case.journal, case.epoch, case.limit);
            (got != case.expected).then_some((case, got))
        })
        .collect()
}

#[test]
fn next_batch_matches_the_spec_on_every_case() {
    let found = differences(next_batch);
    assert!(
        found.is_empty(),
        "{} cases differ, the first: {:#?}",
        found.len(),
        found.first()
    );
}

fn held(entries: &[Entry]) -> impl Iterator<Item = &Entry> {
    entries.iter().filter(|e| e.state == State::Held)
}

fn ids<'a>(sent: impl IntoIterator<Item = &'a Entry>) -> Vec<RecordId> {
    sent.into_iter().map(|e| e.id).collect()
}

/// Records split into (scores, others) by `is_score`, each in journal order.
fn groups<'a>(
    sent: impl Iterator<Item = &'a Entry>,
    is_score: fn(&Entry) -> bool,
) -> (Vec<&'a Entry>, Vec<&'a Entry>) {
    sent.partition(|e| is_score(e))
}

fn is_score(e: &Entry) -> bool {
    e.kind == Kind::Score
}

/// Others then scores, at most `limit`: the right order, so each wrong version changes one thing.
fn others_then_scores<'a>(
    sent: impl Iterator<Item = &'a Entry>,
    is_score: fn(&Entry) -> bool,
    limit: usize,
) -> Vec<RecordId> {
    let (scores, others) = groups(sent, is_score);
    ids(others.into_iter().chain(scores).take(limit))
}

fn journal_order(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    Batch {
        ids: ids(held(entries).take(limit)),
        epoch,
    }
}

fn scores_first(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let (scores, others) = groups(held(entries), is_score);
    Batch {
        ids: ids(scores.into_iter().chain(others).take(limit)),
        epoch,
    }
}

fn acknowledged_sent(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let sent = entries
        .iter()
        .filter(|e| e.state != State::AcknowledgedNoAnswer);
    Batch {
        ids: others_then_scores(sent, is_score, limit),
        epoch,
    }
}

fn no_answer_sent(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let sent = entries
        .iter()
        .filter(|e| matches!(e.state, State::Held | State::AcknowledgedNoAnswer));
    Batch {
        ids: others_then_scores(sent, is_score, limit),
        epoch,
    }
}

fn limit_before_reorder(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    Batch {
        ids: others_then_scores(held(entries).take(limit), is_score, limit),
        epoch,
    }
}

fn limit_off_by_one(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    Batch {
        ids: others_then_scores(held(entries), is_score, limit + 1),
        epoch,
    }
}

fn limit_per_group(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let (scores, others) = groups(held(entries), is_score);
    let sent = others
        .into_iter()
        .take(limit)
        .chain(scores.into_iter().take(limit));
    Batch {
        ids: ids(sent),
        epoch,
    }
}

fn unknown_as_score(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let is_score = |e: &Entry| matches!(e.kind, Kind::Score | Kind::Unknown);
    Batch {
        ids: others_then_scores(held(entries), is_score, limit),
        epoch,
    }
}

fn only_other_before_scores(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let is_score = |e: &Entry| e.kind != Kind::Other;
    Batch {
        ids: others_then_scores(held(entries), is_score, limit),
        epoch,
    }
}

fn unknown_skipped(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let sent = held(entries).filter(|e| e.kind != Kind::Unknown);
    Batch {
        ids: others_then_scores(sent, is_score, limit),
        epoch,
    }
}

fn epoch_dropped(entries: &[Entry], _: Option<Epoch>, limit: usize) -> Batch {
    Batch {
        ids: others_then_scores(held(entries), is_score, limit),
        epoch: None,
    }
}

fn epoch_zero_when_none(entries: &[Entry], epoch: Option<Epoch>, limit: usize) -> Batch {
    let epoch = epoch.or(Some(Epoch(0)));
    Batch {
        ids: others_then_scores(held(entries), is_score, limit),
        epoch,
    }
}

#[test]
fn the_cases_catch_sending_in_journal_order() {
    assert!(!differences(journal_order).is_empty());
}

#[test]
fn the_cases_catch_sending_scores_first() {
    assert!(!differences(scores_first).is_empty());
}

#[test]
fn the_cases_catch_sending_acknowledged_records() {
    assert!(!differences(acknowledged_sent).is_empty());
}

#[test]
fn the_cases_catch_sending_records_acknowledged_with_no_answer() {
    assert!(!differences(no_answer_sent).is_empty());
}

#[test]
fn the_cases_catch_cutting_at_the_limit_before_moving_scores_last() {
    assert!(!differences(limit_before_reorder).is_empty());
}

#[test]
fn the_cases_catch_sending_one_more_than_the_limit() {
    assert!(!differences(limit_off_by_one).is_empty());
}

#[test]
fn the_cases_catch_a_limit_for_each_group() {
    assert!(!differences(limit_per_group).is_empty());
}

#[test]
fn the_cases_catch_sending_an_unknown_kind_with_the_scores() {
    assert!(!differences(unknown_as_score).is_empty());
}

#[test]
fn the_cases_catch_sending_requests_grants_and_players_with_the_scores() {
    assert!(!differences(only_other_before_scores).is_empty());
}

#[test]
fn the_cases_catch_skipping_an_unknown_kind() {
    assert!(!differences(unknown_skipped).is_empty());
}

#[test]
fn the_cases_catch_dropping_the_epoch() {
    assert!(!differences(epoch_dropped).is_empty());
}

#[test]
fn the_cases_catch_an_epoch_of_zero_for_a_journal_that_never_heard_one() {
    assert!(!differences(epoch_zero_when_none).is_empty());
}

#[derive(Debug)]
struct ReplyCase {
    journal: Vec<Entry>,
    epoch: Option<Epoch>,
    reply_epoch: Epoch,
    reply: Vec<(RecordId, ReplyAnswer)>,
    expected: Applied,
}

fn reply_answer(name: &str) -> ReplyAnswer {
    match name {
        "retry_later" => ReplyAnswer::RetryLater,
        _ => ReplyAnswer::Answered(answer(name)),
    }
}

fn entries(value: &Json) -> Vec<Entry> {
    value.as_array().unwrap().iter().map(entry).collect()
}

fn reply_case(value: &Json) -> ReplyCase {
    let expected = &value["expected"];
    ReplyCase {
        journal: entries(&value["journal"]),
        epoch: epoch(&value["epoch"]),
        reply_epoch: Epoch(value["reply_epoch"].as_u64().unwrap()),
        reply: value["reply"]
            .as_array()
            .unwrap()
            .iter()
            .map(|item| (record_id(&item[0]), reply_answer(item[1].as_str().unwrap())))
            .collect(),
        expected: Applied {
            entries: entries(&expected["journal"]),
            epoch: Epoch(expected["epoch"].as_u64().unwrap()),
            unusable: expected["unusable"]
                .as_array()
                .unwrap()
                .iter()
                .map(record_id)
                .collect(),
        },
    }
}

type Reply = [(RecordId, ReplyAnswer)];

static REPLY_CASES: LazyLock<Vec<ReplyCase>> = LazyLock::new(|| cases("apply_reply", reply_case));

/// The cases where `f` gives a journal other than the spec's, each with what it gave.
fn reply_differences(
    f: impl Fn(&[Entry], Option<Epoch>, Epoch, &Reply) -> Applied,
) -> Vec<(&'static ReplyCase, Applied)> {
    REPLY_CASES
        .iter()
        .filter_map(|case| {
            let got = f(&case.journal, case.epoch, case.reply_epoch, &case.reply);
            (got != case.expected).then_some((case, got))
        })
        .collect()
}

#[test]
fn apply_reply_matches_the_spec_on_every_case() {
    let found = reply_differences(apply_reply);
    assert!(
        found.is_empty(),
        "{} cases differ, the first: {:#?}",
        found.len(),
        found.first()
    );
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Mistake {
    LastFittingWins,
    WrongKindKept,
    AcknowledgedListed,
    RetryAcknowledges,
    AcknowledgedChanged,
    LowerEpochApplied,
    NoReset,
    NoAnswerNotReset,
    UnusableBeforeReset,
    UnknownLikeOther,
    EpochNotUpdated,
    UnusableInReplyOrder,
}

/// `apply_reply` written again with at most one mistake, so each wrong version changes one thing.
fn applied_with(
    mistake: Option<Mistake>,
) -> impl Fn(&[Entry], Option<Epoch>, Epoch, &Reply) -> Applied {
    let is = move |m| mistake == Some(m);
    move |entries, epoch, reply_epoch, reply| {
        if epoch > Some(reply_epoch) && !is(Mistake::LowerEpochApplied) {
            return Applied {
                entries: entries.to_vec(),
                epoch: epoch.unwrap(),
                unusable: vec![],
            };
        }
        let higher = epoch < Some(reply_epoch);
        let reset: Vec<Entry> = entries
            .iter()
            .map(|&e| {
                let kept = is(Mistake::NoReset)
                    || (is(Mistake::NoAnswerNotReset) && e.state == State::AcknowledgedNoAnswer);
                if higher && !kept {
                    Entry {
                        state: State::Held,
                        ..e
                    }
                } else {
                    e
                }
            })
            .collect();
        let fits = |kind, a| match kind {
            Kind::Request => matches!(a, Answer::Applied | Answer::Refused(_)),
            Kind::Grant => matches!(a, Answer::Holds | Answer::Refused(_)),
            Kind::Unknown if !is(Mistake::UnknownLikeOther) => true,
            _ => a == Answer::Holds,
        };
        let given = |item: &(RecordId, ReplyAnswer)| match item.1 {
            ReplyAnswer::Answered(a) => Some(a),
            ReplyAnswer::RetryLater if is(Mistake::RetryAcknowledges) => Some(Answer::Holds),
            ReplyAnswer::RetryLater => None,
        };
        let answers = |e: &Entry| -> Vec<Answer> {
            reply
                .iter()
                .filter(|item| item.0 == e.id)
                .filter_map(given)
                .collect()
        };
        let can_list = |e: &Entry| e.state == State::Held || is(Mistake::AcknowledgedListed);
        let misfit = |e: &Entry| answers(e).into_iter().any(|a| !fits(e.kind, a));
        let listed_from = if is(Mistake::UnusableBeforeReset) {
            entries
        } else {
            &reset
        };
        let mut unusable: Vec<RecordId> = listed_from
            .iter()
            .filter(|e| can_list(e) && misfit(e))
            .map(|e| e.id)
            .collect();
        if is(Mistake::UnusableInReplyOrder) {
            let mut in_reply: Vec<RecordId> = vec![];
            for item in reply {
                if unusable.contains(&item.0) && !in_reply.contains(&item.0) {
                    in_reply.push(item.0);
                }
            }
            unusable = in_reply;
        }
        let entries = reset
            .iter()
            .map(|&e| {
                if e.state != State::Held && !is(Mistake::AcknowledgedChanged) {
                    return e;
                }
                let given = answers(&e);
                let pick = if is(Mistake::WrongKindKept) {
                    given.first().copied()
                } else if is(Mistake::LastFittingWins) {
                    given.iter().rev().copied().find(|&a| fits(e.kind, a))
                } else {
                    given.iter().copied().find(|&a| fits(e.kind, a))
                };
                let state = match pick {
                    Some(a) => State::Acknowledged(a),
                    None if !given.is_empty() && e.state == State::Held => {
                        State::AcknowledgedNoAnswer
                    }
                    None => e.state,
                };
                Entry { state, ..e }
            })
            .collect();
        let epoch = if is(Mistake::EpochNotUpdated) {
            epoch.unwrap_or(reply_epoch)
        } else {
            epoch.max(Some(reply_epoch)).unwrap()
        };
        Applied {
            entries,
            epoch,
            unusable,
        }
    }
}

fn caught(mistake: Mistake) -> bool {
    !reply_differences(applied_with(Some(mistake))).is_empty()
}

#[test]
fn the_wrong_versions_differ_from_the_spec_only_by_their_mistake() {
    assert!(reply_differences(applied_with(None)).is_empty());
}

#[test]
fn the_cases_catch_keeping_the_last_fitting_answer() {
    assert!(caught(Mistake::LastFittingWins));
}

#[test]
fn the_cases_catch_keeping_an_answer_the_kind_never_gets() {
    assert!(caught(Mistake::WrongKindKept));
}

#[test]
fn the_cases_catch_listing_an_already_acknowledged_record() {
    assert!(caught(Mistake::AcknowledgedListed));
}

#[test]
fn the_cases_catch_retry_later_acknowledging_a_record() {
    assert!(caught(Mistake::RetryAcknowledges));
}

#[test]
fn the_cases_catch_a_later_answer_changing_an_acknowledged_record() {
    assert!(caught(Mistake::AcknowledgedChanged));
}

#[test]
fn the_cases_catch_applying_a_reply_from_a_lower_epoch() {
    assert!(caught(Mistake::LowerEpochApplied));
}

#[test]
fn the_cases_catch_a_higher_epoch_not_returning_records_to_held() {
    assert!(caught(Mistake::NoReset));
}

#[test]
fn the_cases_catch_a_higher_epoch_not_returning_no_answer_records_to_held() {
    assert!(caught(Mistake::NoAnswerNotReset));
}

#[test]
fn the_cases_catch_listing_unusable_answers_before_the_new_epoch() {
    assert!(caught(Mistake::UnusableBeforeReset));
}

#[test]
fn the_cases_catch_an_unknown_kind_taking_only_what_other_kinds_take() {
    assert!(caught(Mistake::UnknownLikeOther));
}

#[test]
fn the_cases_catch_keeping_the_journal_s_epoch_after_a_higher_one() {
    assert!(caught(Mistake::EpochNotUpdated));
}

#[test]
fn the_cases_catch_listing_unusable_answers_in_reply_order() {
    assert!(caught(Mistake::UnusableInReplyOrder));
}

// ---------------------------------------------------------------------------------------------
// see_epoch, against SeeEpoch: what a pull's epoch does to the journal.

#[derive(Debug)]
struct SeenCase {
    journal: Vec<Entry>,
    epoch: Option<Epoch>,
    seen: Epoch,
    expected: (Vec<Entry>, Option<Epoch>),
}

fn seen_case(value: &Json) -> SeenCase {
    let expected = &value["expected"];
    SeenCase {
        journal: entries(&value["journal"]),
        epoch: epoch(&value["epoch"]),
        seen: Epoch(value["seen"].as_u64().unwrap()),
        expected: (entries(&expected["journal"]), epoch(&expected["epoch"])),
    }
}

static SEEN_CASES: LazyLock<Vec<SeenCase>> = LazyLock::new(|| cases("see_epoch", seen_case));

/// A journal and its epoch, `None` if it has heard none, so that a wrong version may keep none.
type Heard = (Vec<Entry>, Option<Epoch>);

/// The cases where `f` gives a journal or epoch other than the spec's, each with what it gave.
fn seen_differences(
    f: impl Fn(&[Entry], Option<Epoch>, Epoch) -> Heard,
) -> Vec<(&'static SeenCase, Heard)> {
    SEEN_CASES
        .iter()
        .filter_map(|case| {
            let got = f(&case.journal, case.epoch, case.seen);
            (got != case.expected).then_some((case, got))
        })
        .collect()
}

fn the_core(entries: &[Entry], epoch: Option<Epoch>, seen: Epoch) -> Heard {
    let Seen { entries, epoch } = see_epoch(entries, epoch, seen);
    (entries, Some(epoch))
}

#[test]
fn see_epoch_matches_the_spec_on_every_case() {
    let found = seen_differences(the_core);
    assert!(
        found.is_empty(),
        "{} cases differ, the first: {:#?}",
        found.len(),
        found.first()
    );
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum SeenMistake {
    EqualResets,
    LowerResets,
    NoReset,
    NoAnswerKept,
    RefusedKept,
    EpochNotTaken,
    LowerTaken,
    NeverHeardIgnored,
    OneUp,
    ResetToTheBack,
}

/// `see_epoch` written again with at most one mistake, so each wrong version changes one thing.
fn seen_with(mistake: Option<SeenMistake>) -> impl Fn(&[Entry], Option<Epoch>, Epoch) -> Heard {
    let is = move |m| mistake == Some(m);
    move |entries, epoch, seen| {
        if epoch.is_none() && is(SeenMistake::NeverHeardIgnored) {
            return (entries.to_vec(), None);
        }
        let higher = match epoch {
            None => true,
            Some(e) if e == seen => is(SeenMistake::EqualResets),
            Some(e) if e > seen => is(SeenMistake::LowerResets),
            Some(_) => true,
        };
        let kept = |e: &Entry| {
            is(SeenMistake::NoReset)
                || (is(SeenMistake::NoAnswerKept) && e.state == State::AcknowledgedNoAnswer)
                || (is(SeenMistake::RefusedKept)
                    && matches!(e.state, State::Acknowledged(Answer::Refused(_))))
        };
        let mut after: Vec<Entry> = entries
            .iter()
            .map(|&e| {
                if higher && !kept(&e) {
                    Entry {
                        state: State::Held,
                        ..e
                    }
                } else {
                    e
                }
            })
            .collect();
        if higher && is(SeenMistake::ResetToTheBack) {
            let (was_held, reset): (Vec<Entry>, Vec<Entry>) = entries
                .iter()
                .copied()
                .partition(|e| e.state == State::Held);
            after = was_held
                .into_iter()
                .chain(reset.into_iter().map(|e| Entry {
                    state: State::Held,
                    ..e
                }))
                .collect();
        }
        let epoch = if is(SeenMistake::LowerTaken) {
            seen
        } else if !higher {
            epoch.unwrap()
        } else if is(SeenMistake::EpochNotTaken) {
            epoch.unwrap_or(seen)
        } else if is(SeenMistake::OneUp) {
            epoch.map_or(seen, |e| Epoch(e.0 + 1))
        } else {
            seen
        };
        (after, Some(epoch))
    }
}

/// The most cases a wrong version must differ in, so that one is not caught by a single case.
const MIN_CAUGHT: usize = 20;

fn seen_caught(mistake: SeenMistake) -> usize {
    seen_differences(seen_with(Some(mistake))).len()
}

#[test]
fn the_see_epoch_wrong_versions_differ_from_the_spec_only_by_their_mistake() {
    assert!(seen_differences(seen_with(None)).is_empty());
}

#[test]
fn the_cases_catch_an_equal_epoch_returning_records_to_held() {
    assert!(seen_caught(SeenMistake::EqualResets) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_a_lower_epoch_returning_records_to_held() {
    assert!(seen_caught(SeenMistake::LowerResets) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_a_higher_epoch_keeping_acknowledged_records() {
    assert!(seen_caught(SeenMistake::NoReset) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_a_higher_epoch_keeping_records_with_no_answer() {
    assert!(seen_caught(SeenMistake::NoAnswerKept) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_a_higher_epoch_keeping_refused_records() {
    assert!(seen_caught(SeenMistake::RefusedKept) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_keeping_the_journal_s_epoch_after_hearing_a_higher_one() {
    assert!(seen_caught(SeenMistake::EpochNotTaken) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_the_epoch_going_down() {
    assert!(seen_caught(SeenMistake::LowerTaken) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_a_journal_that_never_heard_an_epoch_ignoring_a_pull() {
    assert!(seen_caught(SeenMistake::NeverHeardIgnored) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_a_new_epoch_one_above_the_journal_s_instead_of_the_one_seen() {
    assert!(seen_caught(SeenMistake::OneUp) >= MIN_CAUGHT);
}

#[test]
fn the_cases_catch_records_returned_to_held_moving_behind_the_held_ones() {
    assert!(seen_caught(SeenMistake::ResetToTheBack) >= MIN_CAUGHT);
}
