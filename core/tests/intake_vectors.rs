//! `intake` against the ServerIntake Dafny spec: core/vectors/intake.json holds cases the compiled
//! spec's `IntakeParcel` decided (requirements/oracle/intake_vectors.py,
//! `./bin/mise run requirements:oracle-vectors`), and every case must give the same outcomes here.
//! The wrong versions below show the cases are enough to catch each mistake they stand for: each
//! must give another answer than the spec in at least 20 cases.

use std::collections::{BTreeSet, HashMap};
use std::sync::LazyLock;

use fortymm_core::{
    AccountId, Check, Checked, Epoch, Item, Kind, Outcome, PublicKey, RecordId, Signer, intake,
};
use serde_json::Value as Json;

const PATH: &str = "vectors/intake.json";
const MIN_CAUGHT: usize = 20;

/// A record as the case file states it, by small numbers.
#[derive(Clone, Debug)]
struct Plain {
    id: u64,
    kind: Kind,
    signer: u64,
    account: u64,
    names: BTreeSet<u64>,
    held: bool,
    check: Checking,
}

/// Whether the record passed decoding and its signature check. A failed record still carries the
/// kind, signer, account and names the spec's item has, which `intake` is not given: only the
/// wrong versions read them.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Checking {
    Passed,
    /// Decoding failed; its signer was read.
    Decode,
    /// Decoding failed before its signer could be read.
    DecodeUnread,
    /// Its signature did not verify.
    Signature,
}

fn checking(name: &str) -> Checking {
    match name {
        "passed" => Checking::Passed,
        "decode" => Checking::Decode,
        "decode_unread" => Checking::DecodeUnread,
        "signature" => Checking::Signature,
        _ => panic!("not a check: {name}"),
    }
}

#[derive(Debug)]
struct Case {
    parcel: Vec<Plain>,
    budget: HashMap<u64, u32>,
    parcel_epoch: Option<u64>,
    server_epoch: u64,
    expected: Vec<Outcome>,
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

fn outcome(name: &str) -> Outcome {
    match name {
        "early" => Outcome::Early,
        "retry" => Outcome::Retry,
        "store" => Outcome::Store,
        _ => panic!("not an outcome: {name}"),
    }
}

fn number(value: &Json) -> u64 {
    value.as_u64().unwrap()
}

fn plain(value: &Json) -> Plain {
    Plain {
        id: number(&value[0]),
        kind: kind(value[1].as_str().unwrap()),
        signer: number(&value[2]),
        account: number(&value[3]),
        names: value[4].as_array().unwrap().iter().map(number).collect(),
        held: value[5].as_bool().unwrap(),
        check: checking(value[6].as_str().unwrap()),
    }
}

fn case(value: &Json) -> Case {
    Case {
        parcel: value["parcel"]
            .as_array()
            .unwrap()
            .iter()
            .map(plain)
            .collect(),
        budget: value["budget"]
            .as_array()
            .unwrap()
            .iter()
            .map(|pair| (number(&pair[0]), u32::try_from(number(&pair[1])).unwrap()))
            .collect(),
        parcel_epoch: (!value["parcel_epoch"].is_null()).then(|| number(&value["parcel_epoch"])),
        server_epoch: number(&value["server_epoch"]),
        expected: value["expected"]
            .as_array()
            .unwrap()
            .iter()
            .map(|o| outcome(o.as_str().unwrap()))
            .collect(),
    }
}

static CASES: LazyLock<Vec<Case>> = LazyLock::new(|| {
    let text = std::fs::read_to_string(PATH).expect("vectors/intake.json exists");
    let file: Json = serde_json::from_str(&text).unwrap();
    file["intake"]
        .as_array()
        .unwrap()
        .iter()
        .map(case)
        .collect()
});

// The case file's numbers as the core's types. A signer number becomes a key whose first byte is
// 0x02 and whose last eight are the number; ids and accounts the same, with no prefix.

fn bytes32(n: u64) -> [u8; 32] {
    let mut bytes = [0; 32];
    bytes[24..].copy_from_slice(&n.to_be_bytes());
    bytes
}

fn key(n: u64) -> PublicKey {
    let mut bytes = [0; 33];
    bytes[0] = 0x02;
    bytes[25..].copy_from_slice(&n.to_be_bytes());
    PublicKey::from_sec1_compressed(&bytes).unwrap()
}

fn account(n: u64) -> AccountId {
    AccountId::from_bytes(bytes32(n))
}

fn item(p: &Plain) -> Item {
    let signer = Signer {
        key: key(p.signer),
        account: account(p.account),
    };
    Item {
        id: RecordId::from_bytes(bytes32(p.id)),
        held: p.held,
        check: match p.check {
            Checking::Passed => Check::Passed(Checked {
                kind: p.kind,
                signer,
                names: p.names.iter().copied().map(account).collect(),
            }),
            Checking::Decode => Check::FailedDecode(Some(signer)),
            Checking::DecodeUnread => Check::FailedDecode(None),
            Checking::Signature => Check::FailedSignature(signer),
        },
    }
}

fn run_core(case: &Case) -> Vec<Outcome> {
    let items: Vec<Item> = case.parcel.iter().map(item).collect();
    let budget = case.budget.iter().map(|(&s, &n)| (key(s), n)).collect();
    intake(
        &items,
        &budget,
        case.parcel_epoch.map(Epoch),
        Epoch(case.server_epoch),
    )
}

/// The cases where `f` gives other outcomes than the spec.
fn differences(f: impl Fn(&Case) -> Vec<Outcome>) -> Vec<(&'static Case, Vec<Outcome>)> {
    CASES
        .iter()
        .filter_map(|case| {
            let got = f(case);
            (got != case.expected).then_some((case, got))
        })
        .collect()
}

#[test]
fn intake_matches_the_spec_on_every_case() {
    let found = differences(run_core);
    assert!(
        found.is_empty(),
        "{} cases differ, the first: {:#?}",
        found.len(),
        found.first()
    );
}

// ---------------------------------------------------------------------------------------------
// Wrong versions. `decide` is intake written again over the case file's numbers, with at most one
// mistake, so each wrong version changes one thing.
//
// "Retry later spends budget" is not among them because no answer can show it: a record told
// "retry later" while its signer has budget left is in a stale parcel, or its account is already
// waiting, or it is a request, grant signature or unknown kind and makes its account wait. Either
// way every later record of its signer is told "retry later" too. That rests on a signer having
// one account throughout a parcel, which holds here because the server works out each signer's
// account once, before deciding; the spec itself does not require it.
//
// For the same reason `FailedSpendsBudget` shows only through a record that failed decoding before
// its signer could be read: it makes no account wait, so a later record of the key the case gives
// it is stored with the last of that key's budget, and would not be had the failed record spent
// one. `intake` itself is never given that key (`Check::FailedDecode(None)`), so it has nothing to
// spend; the wrong version reads it from the case.

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Mistake {
    /// A parcel from an older epoch is judged as current.
    OlderEpochAccepted,
    /// A parcel from a higher epoch than the server's is judged as current.
    HigherEpochAccepted,
    /// A parcel with no epoch is judged as stale.
    NoEpochStale,
    /// A parcel carrying the server's own epoch is judged as stale.
    EqualEpochStale,
    /// A parcel carrying the false epoch 0 is judged as carrying none.
    ZeroEpochAsNone,
    /// A stale parcel holds back only requests, grant signatures and unknown kinds.
    StaleHoldsOnlyGated,
    /// A copy of a record stored earlier in the parcel is stored again.
    CopyStoredAgain,
    /// A copy of a record stored earlier in the parcel gets the early answer but spends budget.
    CopySpendsBudget,
    /// An unknown kind is judged like any other record, and stored when nothing holds it back.
    UnknownStored,
    /// A held-back unknown kind makes nothing wait.
    UnknownHoldsNothing,
    /// A held-back request does not make later requests and grant signatures wait.
    RequestHoldsNothing,
    /// A held-back grant signature does not make later requests and grant signatures wait.
    GrantHoldsNothing,
    /// A held-back player record does not make requests wait.
    PlayerHoldsNothing,
    /// A held-back temporary score makes requests wait.
    ScoreHoldsRequests,
    /// A held-back result or other record makes requests wait.
    OtherHoldsRequests,
    /// Once a request, grant signature, player record or unknown kind is held back, every later
    /// record waits, of any kind.
    RetriedHoldsEveryKind,
    /// A held-back request or grant makes only its signer's account wait.
    NamesForgotten,
    /// A held-back unknown kind makes the accounts it names wait too.
    UnknownNamesWait,
    /// A held-back grant signature makes no account wait.
    GrantMakesNoAccountWait,
    /// A held-back score, player or other record makes its account wait.
    NonGatedMakesAccountWait,
    /// A held-back player record makes its account wait.
    PlayerMakesAccountWait,
    /// A held-back score, player or other record makes the accounts it names wait.
    NonGatedNamesWait,
    /// A record waits when an account it names waits, not only its own.
    LaterNamesWait,
    /// An account's waiting holds back only its later requests and grant signatures.
    AccountWaitOnlyGated,
    /// The signer's own account waits by signer: a later record of that account signed by
    /// another key carries on.
    WaitBySigner,
    /// A request or grant signature held back by a waiting rule, not by its own budget, makes no
    /// account wait.
    WaitedMakesNoAccountWait,
    /// A record the ledger holds is told "retry later" when another reason applies.
    HeldRetried,
    /// A stored record spends no budget.
    StoreSpendsNothing,
    /// A signer with no budget entry has unlimited budget.
    MissingBudgetUnlimited,
    /// A budget is read through 16 bits, so 65,536 reads as none left.
    BudgetCutTo16Bits,
    /// Epochs are compared in their low 32 bits only.
    EpochCutTo32Bits,
    /// A record that failed decoding or its signature check is judged by the kind and names it
    /// would have had, as if it had passed.
    CheckIgnored,
    /// A record the ledger holds that failed decoding or its signature check is told "retry
    /// later" instead of getting its stored answer.
    HeldFailedRetried,
    /// A record that failed decoding before its signer could be read makes the account its
    /// signer would have had wait.
    UnreadSignerWaits,
    /// A held-back record that failed decoding or its signature check makes the accounts it would
    /// have named wait.
    FailedNamesWait,
    /// A record that failed decoding or its signature check spends one of its key's budget.
    FailedSpendsBudget,
}

const MISTAKES: [Mistake; 36] = {
    use Mistake::*;
    [
        OlderEpochAccepted,
        HigherEpochAccepted,
        NoEpochStale,
        EqualEpochStale,
        ZeroEpochAsNone,
        StaleHoldsOnlyGated,
        CopyStoredAgain,
        CopySpendsBudget,
        UnknownStored,
        UnknownHoldsNothing,
        RequestHoldsNothing,
        GrantHoldsNothing,
        PlayerHoldsNothing,
        ScoreHoldsRequests,
        OtherHoldsRequests,
        RetriedHoldsEveryKind,
        NamesForgotten,
        UnknownNamesWait,
        GrantMakesNoAccountWait,
        NonGatedMakesAccountWait,
        PlayerMakesAccountWait,
        NonGatedNamesWait,
        LaterNamesWait,
        AccountWaitOnlyGated,
        WaitBySigner,
        WaitedMakesNoAccountWait,
        HeldRetried,
        StoreSpendsNothing,
        MissingBudgetUnlimited,
        BudgetCutTo16Bits,
        EpochCutTo32Bits,
        CheckIgnored,
        HeldFailedRetried,
        UnreadSignerWaits,
        FailedNamesWait,
        FailedSpendsBudget,
    ]
};

fn decide(case: &Case, mistake: Option<Mistake>) -> Vec<Outcome> {
    use Mistake::*;
    let is = |m: Mistake| mistake == Some(m);
    let gated = |k: Kind| matches!(k, Kind::Request | Kind::Grant | Kind::Unknown);
    let depended_on = |k: Kind| match k {
        Kind::Request => !is(RequestHoldsNothing),
        Kind::Grant => !is(GrantHoldsNothing),
        Kind::Unknown => !is(UnknownHoldsNothing),
        Kind::Player => !is(PlayerHoldsNothing),
        Kind::Score => is(ScoreHoldsRequests),
        Kind::Other => is(OtherHoldsRequests),
    };
    let changes_accounts = |k: Kind| match k {
        Kind::Request => true,
        Kind::Grant => !is(GrantMakesNoAccountWait),
        Kind::Unknown => !is(UnknownHoldsNothing),
        Kind::Player => is(NonGatedMakesAccountWait) || is(PlayerMakesAccountWait),
        Kind::Score | Kind::Other => is(NonGatedMakesAccountWait),
    };
    let stale = match case.parcel_epoch {
        None => is(NoEpochStale),
        Some(0) if is(ZeroEpochAsNone) => false,
        Some(e) if is(EpochCutTo32Bits) => e as u32 != case.server_epoch as u32,
        Some(e) if e < case.server_epoch => !is(OlderEpochAccepted),
        Some(e) if e > case.server_epoch => !is(HigherEpochAccepted),
        Some(_) => is(EqualEpochStale),
    };
    let mut retried = stale;
    let mut waiting: BTreeSet<u64> = BTreeSet::new();
    // The signers whose own accounts wait, for WaitBySigner.
    let mut waiting_signers: BTreeSet<u64> = BTreeSet::new();
    let mut left = case.budget.clone();
    let mut stored: BTreeSet<u64> = BTreeSet::new();
    let mut out = Vec::new();
    for p in &case.parcel {
        // The spec judges a failed record as a kind it does not know (KindOf).
        let failed = p.check != Checking::Passed && !is(CheckIgnored);
        let kind = if failed { Kind::Unknown } else { p.kind };
        let known = p.held || (stored.contains(&p.id) && !is(CopyStoredAgain));
        let remaining = match left.get(&p.signer) {
            Some(&n) if is(BudgetCutTo16Bits) => u32::from(n as u16),
            Some(&n) => n,
            None if is(MissingBudgetUnlimited) => u32::MAX,
            None => 0,
        };
        let account_waits = if is(WaitBySigner) {
            waiting_signers.contains(&p.signer) || waiting.contains(&p.account)
        } else {
            waiting.contains(&p.account)
        } || (is(LaterNamesWait)
            && p.names.iter().any(|a| waiting.contains(a)));
        let reasons = (stale && (gated(kind) || !is(StaleHoldsOnlyGated)))
            || (kind == Kind::Unknown && !is(UnknownStored))
            || (retried && (gated(kind) || is(RetriedHoldsEveryKind)))
            || (account_waits && (gated(kind) || !is(AccountWaitOnlyGated)))
            || remaining == 0;
        if known && !(is(HeldRetried) && reasons) && !(failed && is(HeldFailedRetried)) {
            if !p.held && is(CopySpendsBudget) {
                left.insert(p.signer, remaining.saturating_sub(1));
            }
            out.push(Outcome::Early);
        } else if reasons {
            retried |= depended_on(kind);
            if failed && is(FailedSpendsBudget) {
                left.insert(p.signer, remaining.saturating_sub(1));
            }
            // A failed record whose signer could not be read has no account to make wait.
            let unread = failed && p.check == Checking::DecodeUnread && !is(UnreadSignerWaits);
            let by_waiting = remaining > 0 && !stale && kind != Kind::Unknown;
            if changes_accounts(kind) && !unread && !(is(WaitedMakesNoAccountWait) && by_waiting) {
                if is(WaitBySigner) {
                    waiting_signers.insert(p.signer);
                } else {
                    waiting.insert(p.account);
                }
                let reads_names = kind != Kind::Unknown
                    || is(UnknownNamesWait)
                    || (failed && is(FailedNamesWait));
                if reads_names && !is(NamesForgotten) {
                    waiting.extend(p.names.iter().copied());
                }
            }
            if !gated(kind) && is(NonGatedNamesWait) {
                waiting.extend(p.names.iter().copied());
            }
            out.push(Outcome::Retry);
        } else {
            if !is(StoreSpendsNothing) && remaining != u32::MAX {
                left.insert(p.signer, remaining - 1);
            }
            stored.insert(p.id);
            out.push(Outcome::Store);
        }
    }
    out
}

/// How many cases tell the wrong version apart from the spec.
fn caught(mistake: Mistake) -> usize {
    differences(|case| decide(case, Some(mistake))).len()
}

fn assert_caught(mistake: Mistake) {
    let n = caught(mistake);
    assert!(n >= MIN_CAUGHT, "{mistake:?} is caught by {n} cases");
}

#[test]
fn the_wrong_versions_differ_from_the_spec_only_by_their_mistake() {
    assert!(differences(|case| decide(case, None)).is_empty());
}

#[test]
fn the_cases_catch_accepting_a_parcel_from_an_older_epoch() {
    assert_caught(Mistake::OlderEpochAccepted);
}

#[test]
fn the_cases_catch_accepting_a_parcel_from_a_higher_epoch() {
    assert_caught(Mistake::HigherEpochAccepted);
}

#[test]
fn the_cases_catch_judging_a_parcel_with_no_epoch_as_stale() {
    assert_caught(Mistake::NoEpochStale);
}

#[test]
fn the_cases_catch_judging_a_parcel_at_the_server_s_epoch_as_stale() {
    assert_caught(Mistake::EqualEpochStale);
}

#[test]
fn the_cases_catch_a_stale_parcel_holding_back_only_requests() {
    assert_caught(Mistake::StaleHoldsOnlyGated);
}

#[test]
fn the_cases_catch_storing_a_copy_again() {
    assert_caught(Mistake::CopyStoredAgain);
}

#[test]
fn the_cases_catch_a_copy_spending_budget() {
    assert_caught(Mistake::CopySpendsBudget);
}

#[test]
fn the_cases_catch_storing_an_unknown_kind() {
    assert_caught(Mistake::UnknownStored);
}

#[test]
fn the_cases_catch_an_unknown_kind_holding_nothing_back() {
    assert_caught(Mistake::UnknownHoldsNothing);
}

#[test]
fn the_cases_catch_a_held_back_request_not_holding_back_requests() {
    assert_caught(Mistake::RequestHoldsNothing);
}

#[test]
fn the_cases_catch_a_held_back_grant_not_holding_back_requests() {
    assert_caught(Mistake::GrantHoldsNothing);
}

#[test]
fn the_cases_catch_a_held_back_player_not_holding_back_requests() {
    assert_caught(Mistake::PlayerHoldsNothing);
}

#[test]
fn the_cases_catch_a_held_back_score_holding_back_requests() {
    assert_caught(Mistake::ScoreHoldsRequests);
}

#[test]
fn the_cases_catch_a_held_back_other_record_holding_back_requests() {
    assert_caught(Mistake::OtherHoldsRequests);
}

#[test]
fn the_cases_catch_a_held_back_request_holding_back_every_kind() {
    assert_caught(Mistake::RetriedHoldsEveryKind);
}

#[test]
fn the_cases_catch_forgetting_named_accounts() {
    assert_caught(Mistake::NamesForgotten);
}

#[test]
fn the_cases_catch_an_unknown_kind_making_its_named_accounts_wait() {
    assert_caught(Mistake::UnknownNamesWait);
}

#[test]
fn the_cases_catch_a_held_back_grant_making_no_account_wait() {
    assert_caught(Mistake::GrantMakesNoAccountWait);
}

#[test]
fn the_cases_catch_a_held_back_score_player_or_other_making_its_account_wait() {
    assert_caught(Mistake::NonGatedMakesAccountWait);
}

#[test]
fn the_cases_catch_an_account_waiting_only_for_requests_and_grants() {
    assert_caught(Mistake::AccountWaitOnlyGated);
}

#[test]
fn the_cases_catch_waiting_by_signer_instead_of_account() {
    assert_caught(Mistake::WaitBySigner);
}

#[test]
fn the_cases_catch_a_record_held_back_by_waiting_making_no_account_wait() {
    assert_caught(Mistake::WaitedMakesNoAccountWait);
}

#[test]
fn the_cases_catch_a_held_record_told_retry_later() {
    assert_caught(Mistake::HeldRetried);
}

#[test]
fn the_cases_catch_a_stored_record_not_spending_budget() {
    assert_caught(Mistake::StoreSpendsNothing);
}

#[test]
fn the_cases_catch_a_missing_budget_read_as_unlimited() {
    assert_caught(Mistake::MissingBudgetUnlimited);
}

#[test]
fn the_cases_catch_reading_an_epoch_of_0_as_none() {
    assert_caught(Mistake::ZeroEpochAsNone);
}

#[test]
fn the_cases_catch_a_held_back_player_making_its_account_wait() {
    assert_caught(Mistake::PlayerMakesAccountWait);
}

#[test]
fn the_cases_catch_a_held_back_score_player_or_other_making_named_accounts_wait() {
    assert_caught(Mistake::NonGatedNamesWait);
}

#[test]
fn the_cases_catch_a_record_waiting_for_an_account_it_names() {
    assert_caught(Mistake::LaterNamesWait);
}

#[test]
fn the_cases_catch_a_budget_cut_to_16_bits() {
    assert_caught(Mistake::BudgetCutTo16Bits);
}

#[test]
fn the_cases_catch_epochs_compared_in_32_bits() {
    assert_caught(Mistake::EpochCutTo32Bits);
}

#[test]
fn the_cases_catch_ignoring_a_failed_check() {
    assert_caught(Mistake::CheckIgnored);
}

#[test]
fn the_cases_catch_a_held_failed_record_told_retry_later() {
    assert_caught(Mistake::HeldFailedRetried);
}

#[test]
fn the_cases_catch_an_unread_signer_s_account_waiting() {
    assert_caught(Mistake::UnreadSignerWaits);
}

#[test]
fn the_cases_catch_a_failed_record_s_named_accounts_waiting() {
    assert_caught(Mistake::FailedNamesWait);
}

#[test]
fn the_cases_catch_a_failed_record_spending_budget() {
    assert_caught(Mistake::FailedSpendsBudget);
}

/// Prints how many cases catch each wrong version: `cargo test -- --ignored --nocapture`.
#[test]
#[ignore]
fn print_how_often_each_wrong_version_is_caught() {
    for m in MISTAKES {
        println!("{:6}  {m:?}", caught(m));
    }
}
