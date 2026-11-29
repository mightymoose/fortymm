//! `next_batch` against the SyncDecisions Dafny spec: core/vectors/journal.json holds cases the
//! compiled spec decided (requirements/oracle/vectors.py, `./bin/mise run requirements:oracle-vectors`),
//! and every case must give the same batch here. The wrong versions below show the cases are
//! enough to catch each mistake they stand for.

use std::sync::LazyLock;

use fortymm_core::{Answer, Batch, Entry, Epoch, Kind, RecordId, State, next_batch};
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

fn state(name: &str) -> State {
    match name {
        "held" => State::Held,
        "no_answer" => State::AcknowledgedNoAnswer,
        "holds" => State::Acknowledged(Answer::Held),
        "applied" => State::Acknowledged(Answer::Applied),
        _ => {
            let reason = name
                .strip_prefix("refused(")
                .and_then(|r| r.strip_suffix(')'))
                .unwrap_or_else(|| panic!("not a state: {name}"));
            State::Acknowledged(Answer::Refused(reason.parse().unwrap()))
        }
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

static CASES: LazyLock<Vec<Case>> = LazyLock::new(|| {
    let text = std::fs::read_to_string(PATH).expect("vectors/journal.json exists");
    let file: Json = serde_json::from_str(&text).unwrap();
    file["next_batch"]
        .as_array()
        .unwrap()
        .iter()
        .map(case)
        .collect()
});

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
