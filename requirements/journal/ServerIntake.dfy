// The server's intake order decisions (DESIGN-primitives.md, section 7, Intake and Flood control):
// for each record of a submitted parcel, in the parcel's order, whether it gets the answer the
// ledger already stored, is told "retry later", or is stored now. Pure, as the core will hold it.
//
// Scope:
//   - In: the early answer for a record already held (step 2), the signer's storage budget
//     (step 4), and which later records wait behind a "retry later" (step 4), so that a request
//     never arrives before a record it may depend on, and no record arrives before an earlier
//     release or revoke of its own account, even when the sender has not yet heard that the
//     server lost records (a parcel from an older epoch; 5, A new epoch).
//   - Out: decoding and verifying (steps 1 and 3), judging a request, the answer given to a
//     stored record, budget refills between parcels, stamps.
//
// Pattern (see Example.dfy): named requirements, a consistency witness, and the operation
// defined for every parcel and budget and proven to keep every requirement.

include "SyncDecisions.dfy"

module ServerIntake {
  import opened SD = SyncDecisions

  type Signer = nat
  type Account = nat

  // A record of the parcel as intake sees it: its id and kind, the key that signed it, the account
  // that key belongs to now, and whether the ledger already holds it.
  datatype Item = Item(id: Id, kind: Kind, signer: Signer, account: Account, held: bool)

  type Parcel = seq<Item>

  // What intake does with one record. Early: give the answer stored with it (step 2). Retry: answer
  // "retry later" and store nothing. Store: spend one of its signer's budget and store it now.
  datatype Outcome = Early | Retry | Store

  // Records whose order matters: a request, and a signature on a grant (6, Order and splitting).
  predicate Gated(k: Kind) { k == Request || k == Grant }

  function Left(budget: map<Signer, nat>, s: Signer): nat { if s in budget then budget[s] else 0 }

  // ---------------------------------------------------------------------------------------------
  // The decision, made record by record in the parcel's order.

  datatype St = St(stale: bool, retried: bool, waiting: set<Account>, budget: map<Signer, nat>)

  function Step(st: St, it: Item): (Outcome, St) {
    if it.held then (Early, st)
    else if st.stale || (st.retried && Gated(it.kind)) || it.account in st.waiting || Left(st.budget, it.signer) == 0 then
      (Retry, St(st.stale, true, if Gated(it.kind) then st.waiting + {it.account} else st.waiting, st.budget))
    else (Store, st.(budget := st.budget[it.signer := Left(st.budget, it.signer) - 1]))
  }

  function StateAt(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat): St
    requires i <= |p|
    decreases i
  {
    if i == 0 then St(stale, stale, {}, b) else Step(StateAt(p, b, stale, i - 1), p[i - 1]).1
  }

  function OutcomeAt(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat): Outcome
    requires i < |p|
  {
    Step(StateAt(p, b, stale, i), p[i]).0
  }

  // The answer for every record of the parcel, in its order.
  function Intake(p: Parcel, b: map<Signer, nat>, stale: bool): seq<Outcome> {
    seq(|p|, i requires 0 <= i < |p| => OutcomeAt(p, b, stale, i))
  }

  // ---------------------------------------------------------------------------------------------
  // Requirements, stated over the parcel and the outcomes alone.

  // The parcel is from an older epoch than the server's, or some record before position i was told
  // "retry later". A stale parcel's sender has not heard that the server lost records, so it is
  // treated as if a record before its first one had been told "retry later" (5, A new epoch).
  ghost predicate RetriedBefore(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i <= |p|
  {
    stale || exists k :: 0 <= k < i && OutcomeAt(p, b, stale, k) == Retry
  }

  // A request or grant signature of account a, before position i, was told "retry later".
  ghost predicate AccountWaiting(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat, a: Account)
    requires i <= |p|
  {
    exists k :: 0 <= k < i && OutcomeAt(p, b, stale, k) == Retry && Gated(p[k].kind) && p[k].account == a
  }

  // How many records of signer s were stored before position i.
  function StoredBefore(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat, s: Signer): nat
    requires i <= |p|
    decreases i
  {
    if i == 0 then 0
    else StoredBefore(p, b, stale, i - 1, s) + (if OutcomeAt(p, b, stale, i - 1) == Store && p[i - 1].signer == s then 1 else 0)
  }

  // REQ-INTAKE-EARLY (step 2): a record the ledger already holds gets its stored answer, whatever
  //   came before it. It spends no budget and is never held back.
  // REQ-INTAKE-REQUESTS-WAIT: once any record of the parcel was told "retry later", every later
  //   request or grant signature not yet held is told "retry later" too, whoever signed it.
  // REQ-INTAKE-ACCOUNT-WAITS: once a request or grant signature of an account was told "retry
  //   later", every later record of that account not yet held is told "retry later" too, of any kind.
  // REQ-INTAKE-STALE-PARCEL: in a parcel from an older epoch than the server's, every record not
  //   yet held is told "retry later". Its sender may have left out a record the server lost, such
  //   as a release, and anything stored now could land ahead of it.
  // REQ-INTAKE-BUDGET: a record is stored only while its signer has budget left, and each stored
  //   record spends one: a signer never has more records stored in a parcel than its budget.
  // REQ-INTAKE-ONLY-THEN: a record is told "retry later" only for one of those reasons: its signer
  //   is out of budget, one of the two waiting rules applies, or the parcel is from an older epoch.
  //   So in a parcel of the current epoch, other accounts' results, scores and matches are never
  //   held back by someone else's budget.
  // Each requirement holds of each record of every parcel and budget.
  lemma RecordRequirements(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i < |p|
    ensures Intake(p, b, stale)[i] == OutcomeAt(p, b, stale, i)
    ensures p[i].held ==> OutcomeAt(p, b, stale, i) == Early
    ensures (!p[i].held && Gated(p[i].kind) && RetriedBefore(p, b, stale, i)) ==> OutcomeAt(p, b, stale, i) == Retry
    ensures (!p[i].held && AccountWaiting(p, b, stale, i, p[i].account)) ==> OutcomeAt(p, b, stale, i) == Retry
    ensures (!p[i].held && stale) ==> OutcomeAt(p, b, stale, i) == Retry
    ensures OutcomeAt(p, b, stale, i) == Store ==> StoredBefore(p, b, stale, i, p[i].signer) < Left(b, p[i].signer)
    ensures OutcomeAt(p, b, stale, i) == Retry ==>
      && !p[i].held
      && (|| stale
          || StoredBefore(p, b, stale, i, p[i].signer) >= Left(b, p[i].signer)
          || (Gated(p[i].kind) && RetriedBefore(p, b, stale, i))
          || AccountWaiting(p, b, stale, i, p[i].account))
  {
    StateMeaning(p, b, stale, i);
  }

  lemma IntakeRequirements(p: Parcel, b: map<Signer, nat>, stale: bool)
    ensures |Intake(p, b, stale)| == |p|
    ensures forall s :: StoredBefore(p, b, stale, |p|, s) <= Left(b, s)
  {
    StateMeaning(p, b, stale, |p|);
  }

  // What the running state means, stated over the outcomes before i.
  ghost predicate Meaning(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i <= |p|
  {
    var st := StateAt(p, b, stale, i);
    && st.stale == stale
    && (st.retried <==> RetriedBefore(p, b, stale, i))
    && (forall a :: a in st.waiting <==> AccountWaiting(p, b, stale, i, a))
    && (forall s :: StoredBefore(p, b, stale, i, s) <= Left(b, s)
                 && Left(st.budget, s) == Left(b, s) - StoredBefore(p, b, stale, i, s))
  }

  lemma StateMeaning(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i <= |p|
    ensures Meaning(p, b, stale, i)
    decreases i
  {
    if i > 0 {
      StateMeaning(p, b, stale, i - 1);
      var k := i - 1;
      var st := StateAt(p, b, stale, k);
      var o := OutcomeAt(p, b, stale, k);
      assert RetriedBefore(p, b, stale, i) <==> RetriedBefore(p, b, stale, k) || o == Retry by {
        if RetriedBefore(p, b, stale, i) && !RetriedBefore(p, b, stale, k) {
          var k' :| 0 <= k' < i && OutcomeAt(p, b, stale, k') == Retry;
          assert k' == k;
        }
      }
      forall a ensures AccountWaiting(p, b, stale, i, a) <==>
        AccountWaiting(p, b, stale, k, a) || (o == Retry && Gated(p[k].kind) && p[k].account == a)
      {
        if AccountWaiting(p, b, stale, i, a) && !AccountWaiting(p, b, stale, k, a) {
          var k' :| 0 <= k' < i && OutcomeAt(p, b, stale, k') == Retry && Gated(p[k'].kind) && p[k'].account == a;
          assert k' == k;
        }
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Consistency: one parcel that shows every rule at once.
  //   1  account 1's grant, signer 1 out of budget            -> Retry (budget)
  //   2  account 1's result, signer 2, already held           -> Early
  //   3  account 2's result, signer 3                         -> Store (another account carries on)
  //   4  account 2's request, signer 3                        -> Retry (a record before it waits)
  //   5  account 1's result, signer 2                         -> Retry (account 1's grant waits)
  //   6  account 3's score, signer 4                          -> Store
  //   7  account 2's result, signer 3, budget now spent       -> Retry (budget; also account 2 waits)

  lemma RequirementsAreConsistent()
    ensures var p := [Item(1, Grant, 1, 1, false), Item(2, Other, 2, 1, true),
                      Item(3, Other, 3, 2, false), Item(4, Request, 3, 2, false),
                      Item(5, Other, 2, 1, false), Item(6, Score, 4, 3, false),
                      Item(7, Other, 3, 2, false)];
      Intake(p, map[1 := 0, 2 := 5, 3 := 1, 4 := 1], false) == [Retry, Early, Store, Retry, Retry, Store, Retry]
  {
    var p := [Item(1, Grant, 1, 1, false), Item(2, Other, 2, 1, true),
              Item(3, Other, 3, 2, false), Item(4, Request, 3, 2, false),
              Item(5, Other, 2, 1, false), Item(6, Score, 4, 3, false),
              Item(7, Other, 3, 2, false)];
    var b := map[1 := 0, 2 := 5, 3 := 1, 4 := 1];
    var stale := false;
    assert StateAt(p, b, stale, 1) == St(false, true, {1}, b);
    assert StateAt(p, b, stale, 2) == St(false, true, {1}, b);
    assert StateAt(p, b, stale, 3) == St(false, true, {1}, b[3 := 0]);
    assert StateAt(p, b, stale, 4) == St(false, true, {1, 2}, b[3 := 0]);
    assert StateAt(p, b, stale, 5) == St(false, true, {1, 2}, b[3 := 0]);
    assert StateAt(p, b, stale, 6) == St(false, true, {1, 2}, b[3 := 0][4 := 0]);
  }

  // Consistency of a parcel from an older epoch, with budget to spare: a record the ledger holds
  // gets its answer; every other record waits, of any kind and any account.
  //   1  account 1's result, already held -> Early    2  account 1's result -> Retry
  //   3  account 1's score                -> Retry    4  account 2's result -> Retry
  lemma StaleParcelIsConsistent()
    ensures var p := [Item(1, Other, 1, 1, true), Item(2, Other, 1, 1, false),
                      Item(3, Score, 1, 1, false), Item(4, Other, 2, 2, false)];
      Intake(p, map[1 := 9, 2 := 9], true) == [Early, Retry, Retry, Retry]
  {
    var p := [Item(1, Other, 1, 1, true), Item(2, Other, 1, 1, false),
              Item(3, Score, 1, 1, false), Item(4, Other, 2, 2, false)];
    var b := map[1 := 9, 2 := 9];
    assert StateAt(p, b, true, 1) == St(true, true, {}, b);
    assert StateAt(p, b, true, 2) == St(true, true, {}, b);
    assert StateAt(p, b, true, 3) == St(true, true, {}, b);
  }
}
