//! `intake` against the TLA+ model's own decisions: every post the server handles in the fixed
//! trace set (`./bin/mise run requirements:tla-traces`, the `tla-traces` volume mounted at
//! /traces; requirements/tla/README.md, "Test traces") is replayed through `intake`, and each
//! record must get the outcome the model gave it.
//!
//! A post's inputs come from the trace: the records' kinds, signers and named accounts from the
//! trace's first step, and the server's records table, budgets and epoch from the step before the
//! post. The expected outcome comes from the model's `reason` for each record: `AlreadyStored` is
//! the early answer, `Stale`, `Budget`, `WaitsBehind` and `WaitsForAccount` are "retry later",
//! and `None` is stored. Nothing expected is worked out by the code under test.
//!
//! The model checks a post's `answer` and `stored` against what the server did, but not the
//! `reason` label, so for every record the server reached this also checks that the three agree.
//! Records after a server crash are compared too, since `intake` stores nothing and the model
//! writes out what it would have said, but they are counted apart, and the floors below are met
//! by reached records alone.
//!
//! What the model cannot cover, so this replay does not either, and where it is covered instead:
//! - No record is unreadable, of an unknown kind or badly signed. Unknown kinds are in the
//!   Dafny-generated cases (tests/intake_vectors.rs: `UnknownStored`, `UnknownHoldsNothing`).
//!   Records that failed decoding or their signature check are in the cases too (the `Failed*`
//!   and `UnreadSignerWaits` wrong versions there, and the `failed-*` and `held-failed-retried`
//!   wrong versions in core/mutants/intake-cases/).
//! - A key's budget is only "enough" or "none left", never a number that runs out within a post
//!   (cases: `StoreSpendsNothing`, `CopySpendsBudget`).
//! - Only a parcel from a lower epoch than the server's holds records back. A device never hears
//!   a higher one, so a parcel from a higher epoch never appears (cases: `HigherEpochAccepted`).
//!
//! And what the traces happen not to show, though the model has the rule. Each limit names the
//! wrong versions of `intake` in core/mutants/intake-cases/ that the replay cannot tell apart from
//! the real one; `./bin/mise run core:intake-trace-mutants` requires the cases to catch each at
//! least 20 times.
//! - No post has more than 2 records (the trace config's batch size), so no rule that needs three
//!   records in one post is seen: a held-back request's own account waiting behind a player
//!   record (`own-account-forgotten`; also checked by requirements/tla/JournalOrderOwnAfter.cfg),
//!   or a wait carried past a later held-back record (`retried-overwritten`).
//! - The request and the grant signature are signed by one key, so whatever holds one back holds
//!   back the other for its own reason: no record ever waits behind a held-back request or grant
//!   signature, only behind a held-back player record (`request-holds-nothing`), and a grant
//!   signature's account waiting never decides an outcome (`grant-makes-no-account-wait`).
//! - No record appears twice in one parcel: the journal never holds a record twice
//!   (`copy-stored-again`).
//! - Each account has one key, and budgets are per key, so a wait for an account never holds back
//!   a record its own budget would not (`player-makes-account-wait`).
//! - No grant signature names an account (`grant-names-ignored`).
//! - A record the ledger holds rarely comes in a stale parcel (1 post in the set as it stands),
//!   though the model gives it its stored answer (`held-retried-when-stale`).
//!
//! The same task shows the replay can fail: each wrong version in core/mutants/intake/ must be
//! caught by at least 20 posts.

use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::fs::File;
use std::io::BufReader;
use std::sync::LazyLock;

use fortymm_core::{
    AccountId, Check, Checked, Epoch, Item, Kind, Outcome, PublicKey, RecordId, Signer, intake,
};
use serde_json::Value as Json;

const TRACES: &str = "/traces";
const FLOOR: usize = 20;

/// The outcome the model's reason stands for.
fn expected(reason: &str) -> Outcome {
    match reason {
        "AlreadyStored" => Outcome::Early,
        "Stale" | "Budget" | "WaitsBehind" | "WaitsForAccount" => Outcome::Retry,
        "None" => Outcome::Store,
        _ => panic!("not a reason: {reason}"),
    }
}

/// Whether a reached record's `reason`, `answer` and `stored` agree: an already stored record
/// keeps its stored answer and is not stored again; a held-back one is told "retry later" and not
/// stored; any other is stored with an answer other than "retry later".
fn consistent(reason: &str, answer: &str, stored: bool) -> bool {
    let answers = ["Holds", "Applied", "Refused", "RetryLater"];
    answers.contains(&answer)
        && match expected(reason) {
            Outcome::Early => answer != "RetryLater" && !stored,
            Outcome::Retry => answer == "RetryLater" && !stored,
            Outcome::Store => answer != "RetryLater" && stored,
        }
}

fn kind(name: &str) -> Kind {
    match name {
        "Score" => Kind::Score,
        "Request" => Kind::Request,
        "Grant" => Kind::Grant,
        "Player" => Kind::Player,
        "Other" => Kind::Other,
        _ => panic!("not a kind: {name}"),
    }
}

// The model's names as the core's types. The model gives each account one key, so each key
// ("device", "other") has its own account. A record "rN" is the id whose bytes are all N.

fn key_number(name: &str) -> u8 {
    match name {
        "device" => 1,
        "other" => 2,
        _ => panic!("not a key: {name}"),
    }
}

fn key(name: &str) -> PublicKey {
    // 0x02 then x = 3 or 4: x-coordinates of points on P-256.
    let mut bytes = [0; 33];
    bytes[0] = 0x02;
    bytes[32] = 2 + key_number(name);
    PublicKey::from_sec1_compressed(&bytes).unwrap()
}

fn account(name: &str) -> AccountId {
    AccountId::from_bytes([key_number(name); 32])
}

fn record_id(name: &str) -> RecordId {
    let n: u8 = name.strip_prefix('r').unwrap().parse().unwrap();
    RecordId::from_bytes([n; 32])
}

fn text(value: &Json) -> &str {
    value.as_str().unwrap()
}

/// How many comparisons each outcome and each reason had.
#[derive(Default, Debug)]
struct Tally {
    outcomes: BTreeMap<&'static str, usize>,
    reasons: BTreeMap<String, usize>,
    /// Records the model holds back as `WaitsBehind` with a held-back player record earlier in
    /// the post. Every `WaitsBehind` in the set is one of these: none waits behind a held-back
    /// request or grant signature (see the limits above).
    waiting_behind_a_player: usize,
}

impl Tally {
    fn add(&mut self, outcome: Outcome, reason: &str, behind_a_player: bool) {
        let name = match outcome {
            Outcome::Early => "Early",
            Outcome::Retry => "Retry",
            Outcome::Store => "Store",
        };
        *self.outcomes.entry(name).or_default() += 1;
        *self.reasons.entry(reason.to_owned()).or_default() += 1;
        if reason == "WaitsBehind" && behind_a_player {
            self.waiting_behind_a_player += 1;
        }
    }
}

#[derive(Default, Debug)]
struct Replay {
    /// The trace count MANIFEST.json gives.
    manifest_traces: usize,
    /// The trace files read.
    traces: usize,
    posts: usize,
    /// Posts where `intake` gives another outcome than the model for some record.
    disagreeing: Vec<String>,
    /// Reached records whose reason, answer and stored do not agree.
    inconsistent: Vec<String>,
    reached: Tally,
    not_reached: Tally,
}

fn read(path: &str) -> Json {
    let file = File::open(path).unwrap_or_else(|e| {
        panic!("{path}: {e}; run ./bin/mise run requirements:tla-traces and mount tla-traces")
    });
    serde_json::from_reader(BufReader::new(file)).unwrap()
}

/// The record table's ids, the budgets and the epoch the server had in `state`.
struct Server {
    held: BTreeSet<String>,
    available: Vec<String>,
    epoch: u64,
}

fn server(state: &Json) -> Server {
    Server {
        held: state["recordsTable"]
            .as_array()
            .unwrap()
            .iter()
            .map(|row| text(&row["id"]).to_owned())
            .collect(),
        available: state["signerBudget"]
            .as_object()
            .unwrap()
            .iter()
            .filter(|(_, v)| text(v) == "Available")
            .map(|(k, _)| k.clone())
            .collect(),
        epoch: state["serverEpoch"].as_u64().unwrap(),
    }
}

fn replay_post(
    replay: &mut Replay,
    records: &HashMap<String, Json>,
    before: &Server,
    event: &Json,
    place: &str,
) {
    let post = &event["post"];
    let ids: Vec<&str> = post["records"]
        .as_array()
        .unwrap()
        .iter()
        .map(text)
        .collect();
    let results = event["results"].as_array().unwrap();
    assert_eq!(ids.len(), results.len(), "{place}: one result per record");

    let items: Vec<Item> = ids
        .iter()
        .map(|&id| {
            let r = &records[id];
            Item {
                id: record_id(id),
                held: before.held.contains(id),
                // The model has no record that fails decoding or its signature check.
                check: Check::Passed(Checked {
                    kind: kind(text(&r["kind"])),
                    signer: Signer {
                        key: key(text(&r["signer"])),
                        account: account(text(&r["signer"])),
                    },
                    names: r["names"]
                        .as_array()
                        .unwrap()
                        .iter()
                        .map(|n| account(text(n)))
                        .collect(),
                }),
            }
        })
        .collect();
    // "Available" is enough for every record of the post; an exhausted key is left out (none).
    let enough = u32::try_from(ids.len()).unwrap();
    let budget = before.available.iter().map(|k| (key(k), enough)).collect();
    let parcel_epoch = match post["epoch"].as_u64().unwrap() {
        0 => None,
        e => Some(Epoch(e)),
    };
    let got = intake(&items, &budget, parcel_epoch, Epoch(before.epoch));

    let mut want = Vec::new();
    for (i, result) in results.iter().enumerate() {
        assert_eq!(
            text(&result["id"]),
            ids[i],
            "{place}: results in parcel order"
        );
        let reason = text(&result["reason"]);
        let outcome = expected(reason);
        want.push(outcome);
        let behind_a_player = results[..i].iter().any(|earlier| {
            text(&records[text(&earlier["id"])]["kind"]) == "Player"
                && expected(text(&earlier["reason"])) == Outcome::Retry
        });
        if result["reached"].as_bool().unwrap() {
            let answer = text(&result["answer"]);
            let stored = result["stored"].as_bool().unwrap();
            if !consistent(reason, answer, stored) {
                replay.inconsistent.push(format!(
                    "{place}, {}: reason {reason}, answer {answer}, stored {stored}",
                    ids[i]
                ));
            }
            replay.reached.add(outcome, reason, behind_a_player);
        } else {
            replay.not_reached.add(outcome, reason, behind_a_player);
        }
    }
    if got != want {
        replay.disagreeing.push(format!(
            "{place}: post {post}, server epoch {}, held {:?}, budget left for {:?}: \
             model {want:?}, intake {got:?}",
            before.epoch, before.held, before.available
        ));
    }
    replay.posts += 1;
}

static REPLAY: LazyLock<Replay> = LazyLock::new(|| {
    let manifest = read(&format!("{TRACES}/MANIFEST.json"));
    let mut replay = Replay {
        manifest_traces: usize::try_from(manifest["traces"]["count"].as_u64().unwrap()).unwrap(),
        ..Replay::default()
    };
    replay.traces = std::fs::read_dir(TRACES)
        .unwrap()
        .filter(|entry| {
            let name = entry.as_ref().unwrap().file_name();
            let name = name.to_str().unwrap();
            name.starts_with("trace-") && name.ends_with(".json")
        })
        .count();
    for n in 1..=replay.traces {
        let path = format!("{TRACES}/trace-{n}.json");
        let trace = read(&path);
        let steps = trace.as_array().unwrap();
        let init = &steps[0]["event"];
        assert_eq!(text(&init["action"]), "Init", "{path}: starts with Init");
        let records: HashMap<String, Json> = init["records"]
            .as_array()
            .unwrap()
            .iter()
            .map(|r| (text(&r["id"]).to_owned(), r.clone()))
            .collect();
        for (i, pair) in steps.windows(2).enumerate() {
            let event = &pair[1]["event"];
            if text(&event["action"]) == "HandlePost" {
                let before = server(&pair[0]["state"]);
                let place = format!("trace-{n} step {}", i + 1);
                replay_post(&mut replay, &records, &before, event, &place);
            }
        }
    }
    println!(
        "{} traces, {} posts; reached {:?}; not reached {:?}",
        replay.traces, replay.posts, replay.reached, replay.not_reached
    );
    replay
});

#[test]
fn the_trace_set_is_the_one_the_manifest_lists() {
    assert_eq!(REPLAY.traces, REPLAY.manifest_traces);
}

#[test]
fn every_reached_record_has_a_reason_answer_and_stored_that_agree() {
    assert!(
        REPLAY.inconsistent.is_empty(),
        "{} records disagree with themselves, the first: {:?}",
        REPLAY.inconsistent.len(),
        REPLAY.inconsistent.first()
    );
}

#[test]
fn intake_gives_every_post_the_model_s_outcomes() {
    assert!(
        REPLAY.disagreeing.is_empty(),
        "{} posts disagree, the first: {:?}",
        REPLAY.disagreeing.len(),
        REPLAY.disagreeing.first()
    );
}

fn reached_outcome(name: &str) -> usize {
    REPLAY.reached.outcomes.get(name).copied().unwrap_or(0)
}

fn reached_reason(name: &str) -> usize {
    REPLAY.reached.reasons.get(name).copied().unwrap_or(0)
}

#[test]
fn reached_records_compare_the_early_answer_often_enough() {
    assert!(
        reached_outcome("Early") >= FLOOR,
        "{}",
        reached_outcome("Early")
    );
}

#[test]
fn reached_records_compare_retry_later_often_enough() {
    assert!(
        reached_outcome("Retry") >= FLOOR,
        "{}",
        reached_outcome("Retry")
    );
}

#[test]
fn reached_records_compare_storing_often_enough() {
    assert!(
        reached_outcome("Store") >= FLOOR,
        "{}",
        reached_outcome("Store")
    );
}

fn assert_reason_floor(reason: &str) {
    let n = reached_reason(reason);
    assert!(n >= FLOOR, "{reason}: {n} reached records");
}

#[test]
fn reached_records_compare_already_stored_often_enough() {
    assert_reason_floor("AlreadyStored");
}

#[test]
fn reached_records_compare_stale_often_enough() {
    assert_reason_floor("Stale");
}

#[test]
fn reached_records_compare_over_budget_often_enough() {
    assert_reason_floor("Budget");
}

#[test]
fn reached_records_compare_waiting_behind_a_held_back_player_record_often_enough() {
    let n = REPLAY.reached.waiting_behind_a_player;
    assert!(
        n >= FLOOR,
        "{n} reached records wait behind a held-back player record"
    );
}

#[test]
fn reached_records_compare_waiting_for_an_account_often_enough() {
    assert_reason_floor("WaitsForAccount");
}

#[test]
fn reached_records_compare_no_reason_often_enough() {
    assert_reason_floor("None");
}
