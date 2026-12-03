// The server's intake order decisions (DESIGN-primitives.md, section 7, Intake and Flood control):
// for each record of a submitted parcel, in the parcel's order, whether it gets the answer the
// ledger already stored, is told "retry later", or is stored now. Pure, as the core will hold it.
//
// Scope:
//   - In: the early answer for a record already held (step 2), the signer's storage budget
//     (step 4), and which later records wait behind a "retry later" (step 4), so that a request
//     never arrives before a record it may depend on, and no record arrives before an earlier
//     release or revoke of its own account, even when the sender has not yet heard that the
//     server lost records (a parcel carrying an epoch other than the server's; 5, A new epoch).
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
  // that key belongs to now, the other accounts it names, and whether the ledger held it before
  // this parcel. The id is computed from the record's bytes, so two items with one id are copies of
  // one record (SameRecords).
  // For a request or grant signature, `names` is every account whose authority it changes besides
  // its signer's: the account a staff suspend, reinstate, revoke or close-account is for, the account a
  // handover leaves, the account a join becomes part of (7, Intake step 4). Empty otherwise.
  // `check`: whether the record passed decoding (step 1) and its signature check (step 3). The id
  // is a hash of the bytes, so it is known even for a record that failed both (7, Intake).
  datatype Item = Item(id: Id, kind: Kind, signer: Signer, account: Account, names: set<Account>, held: bool, check: Check)

  // A record that failed decoding may or may not have had its signer read; one that failed its
  // signature check was decoded, so its signer was read.
  datatype Check = Passed | FailedDecode(signerRead: bool) | FailedSignature

  // The kind intake judges a record by. A record that failed decoding or its signature check
  // counts as a kind the server does not know (7, Intake step 4): it cannot tell that it is not a
  // request.
  function KindOf(it: Item): Kind { if it.check.Passed? then it.kind else Unknown }

  predicate SignerRead(it: Item) { !(it.check.FailedDecode? && !it.check.signerRead) }

  // The accounts a held-back request or grant signature makes wait: its signer's and those it names.
  // The server cannot read which accounts a record of a kind it does not know names (7, Intake
  // step 4), so for one of those only its signer's account waits, and for a record whose signer
  // could not be read, none.
  function Changes(it: Item): set<Account> {
    if !SignerRead(it) then {}
    else if KindOf(it) == Unknown then {it.account} else {it.account} + it.names
  }

  type Parcel = seq<Item>

  // What intake does with one record. Early: give the answer stored with it (step 2). Retry: answer
  // "retry later" and store nothing. Store: spend one of its signer's budget and store it now.
  datatype Outcome = Early | Retry | Store

  // Records whose order matters: a request, and a signature on a grant (6, Order and splitting).
  // A kind the server does not know (7, Intake step 1) is always told "retry later": the server
  // cannot tell whether it is a request, and a stored answer could never change. Held back, it
  // holds back what follows like a request. (13, process 5 should make this unreachable.)
  predicate Gated(k: Kind) { k == Request || k == Grant || k == Unknown }

  // Records a request's judgment can rest on: earlier requests and grant signatures, and the
  // `player` record that created an extra player it names (6.1, what a parcel needs). A request
  // waits behind one of these that was held back, and not behind a held-back result or score.
  predicate DependedOn(k: Kind) { Gated(k) || k == Player }

  function Left(budget: map<Signer, nat>, s: Signer): nat { if s in budget then budget[s] else 0 }

  // ---------------------------------------------------------------------------------------------
  // The decision, made record by record in the parcel's order.

  // `stored`: the ids stored earlier in this parcel. The ledger holds those too by the time a later
  // copy comes up, so the copy gets the early answer (7, Intake step 2).
  datatype St = St(stale: bool, retried: bool, waiting: set<Account>, budget: map<Signer, nat>, stored: set<Id>)

  function Step(st: St, it: Item): (Outcome, St) {
    if it.held || it.id in st.stored then (Early, st)
    else if st.stale || KindOf(it) == Unknown || (st.retried && Gated(KindOf(it))) || it.account in st.waiting || Left(st.budget, it.signer) == 0 then
      (Retry, st.(retried := st.retried || DependedOn(KindOf(it)),
                  waiting := if Gated(KindOf(it)) then st.waiting + Changes(it) else st.waiting))
    else (Store, st.(budget := st.budget[it.signer := Left(st.budget, it.signer) - 1], stored := st.stored + {it.id}))
  }

  function StateAt(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat): St
    requires i <= |p|
    decreases i
  {
    if i == 0 then St(stale, stale, {}, b, {}) else Step(StateAt(p, b, stale, i - 1), p[i - 1]).1
  }

  function OutcomeAt(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat): Outcome
    requires i < |p|
  {
    Step(StateAt(p, b, stale, i), p[i]).0
  }

  // The answer for every record of the parcel, in its order. `stale`: the parcel carries an epoch
  // other than the server's (IsStale). A parcel that carries none (from a device that has never
  // heard one, or an export; 5, A new epoch) is never stale.
  function Intake(p: Parcel, b: map<Signer, nat>, stale: bool): seq<Outcome> {
    seq(|p|, i requires 0 <= i < |p| => OutcomeAt(p, b, stale, i))
  }

  // The epoch a parcel carries (5, A new epoch): none from a device that has never heard one, or in
  // an export; otherwise the highest the sender's journal has seen.
  datatype ParcelEpoch = NoEpoch | Carried(epoch: Epoch)

  // A parcel is stale when it carries an epoch other than the server's (7, Intake step 4). A lower
  // one: its sender has not heard of a restore. A higher one: a restore did not raise the server's
  // epoch far enough, or the number is false; the server never takes its epoch from a parcel. One
  // that carries none is never stale: its sender has nothing acknowledged that the server could
  // have lost.
  predicate IsStale(pe: ParcelEpoch, server: Epoch) { pe.Carried? && pe.epoch != server }

  // Intake as the server runs it: the parcel's epoch against its own.
  function IntakeParcel(p: Parcel, b: map<Signer, nat>, pe: ParcelEpoch, server: Epoch): seq<Outcome> {
    Intake(p, b, IsStale(pe, server))
  }

  // ---------------------------------------------------------------------------------------------
  // Requirements, stated over the parcel and the outcomes alone.

  // The parcel carries an epoch other than the server's, or a record a request can depend on,
  // before position i, was told "retry later". A stale parcel's sender disagrees with the server
  // about what the ledger holds, so it is treated as if a record before its first one had been
  // told "retry later" (5, A new epoch).
  ghost predicate RetriedBefore(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i <= |p|
  {
    stale || exists k :: 0 <= k < i && OutcomeAt(p, b, stale, k) == Retry && DependedOn(KindOf(p[k]))
  }

  // A request or grant signature that changes account a, before position i, was told "retry later".
  ghost predicate AccountWaiting(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat, a: Account)
    requires i <= |p|
  {
    exists k :: 0 <= k < i && OutcomeAt(p, b, stale, k) == Retry && Gated(KindOf(p[k])) && a in Changes(p[k])
  }

  // How many records of signer s were stored before position i.
  function StoredBefore(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat, s: Signer): nat
    requires i <= |p|
    decreases i
  {
    if i == 0 then 0
    else StoredBefore(p, b, stale, i - 1, s) + (if OutcomeAt(p, b, stale, i - 1) == Store && p[i - 1].signer == s then 1 else 0)
  }

  // A copy of record `id`, before position i, was stored.
  ghost predicate StoredEarlier(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat, id: Id)
    requires i <= |p|
  {
    exists k :: 0 <= k < i && OutcomeAt(p, b, stale, k) == Store && p[k].id == id
  }

  // The ledger holds the record at position i when it comes up: it held it before the parcel, or
  // an earlier copy in the parcel was stored.
  ghost predicate Known(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i < |p|
  {
    p[i].held || StoredEarlier(p, b, stale, i, p[i].id)
  }

  // The reasons the record at position i may be told "retry later".
  ghost predicate Reasons(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i < |p|
  {
    || stale
    || KindOf(p[i]) == Unknown
    || StoredBefore(p, b, stale, i, p[i].signer) >= Left(b, p[i].signer)
    || (Gated(KindOf(p[i])) && RetriedBefore(p, b, stale, i))
    || AccountWaiting(p, b, stale, i, p[i].account)
  }

  // Copies of one record are the same record: the id is computed from its bytes.
  ghost predicate SameRecords(p: Parcel) {
    forall k, l :: 0 <= k < |p| && 0 <= l < |p| && p[k].id == p[l].id ==> p[k] == p[l]
  }

  // REQ-INTAKE-EARLY (step 2): a record the ledger already holds gets its stored answer, whatever
  //   came before it. It spends no budget and is never held back. The ledger holds it if it held it
  //   before the parcel or an earlier copy in the parcel was stored, and only then is the answer
  //   early.
  // REQ-INTAKE-REQUESTS-WAIT: once a request, a grant signature or a player record of the parcel
  //   was told "retry later", every later request or grant signature not yet held is told "retry
  //   later" too, whoever signed it. A held-back result or score holds back no request.
  // REQ-INTAKE-ACCOUNT-WAITS: once a request or grant signature was told "retry later", every later
  //   record not yet held of an account it changes (its signer's, or one it names) is told "retry
  //   later" too, of any kind. So a held-back staff suspend, signed by the server, holds back the
  //   suspended account's later records.
  // REQ-INTAKE-UNKNOWN-KIND: a record of a kind the server does not know, not yet held, is told
  //   "retry later", and holds back what follows as a request would. So is a record that failed
  //   decoding or its signature check (KindOf), except that one whose signer could not be read
  //   makes no account wait (FailedRequirements).
  // REQ-INTAKE-STALE-PARCEL: in a parcel that carries an epoch other than the server's, every
  //   record not yet held is told "retry later". The two sides disagree about what the ledger
  //   holds: the sender may have left out a record the server lost, such as a release, and anything
  //   stored now could land ahead of it.
  // REQ-INTAKE-BUDGET: a record is stored only while its signer has budget left, and each stored
  //   record spends one: a signer never has more records stored in a parcel than its budget.
  // REQ-INTAKE-ONLY-THEN: a record is told "retry later" only for one of those reasons: its signer
  //   is out of budget, one of the two waiting rules applies, or the parcel carries another epoch.
  //   So in a parcel of the current epoch, other accounts' results, scores and matches are never
  //   held back by someone else's budget.
  // REQ-INTAKE-STORE: a record the ledger does not hold, with none of those reasons to wait, is
  //   stored. With ONLY-THEN, every record gets exactly one of the three answers for a stated reason.
  // Each requirement holds of each record of every parcel and budget.
  lemma RecordRequirements(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i < |p|
    ensures Intake(p, b, stale)[i] == OutcomeAt(p, b, stale, i)
    ensures OutcomeAt(p, b, stale, i) == Early <==> Known(p, b, stale, i)
    ensures (!Known(p, b, stale, i) && Gated(KindOf(p[i])) && RetriedBefore(p, b, stale, i)) ==> OutcomeAt(p, b, stale, i) == Retry
    ensures (!Known(p, b, stale, i) && AccountWaiting(p, b, stale, i, p[i].account)) ==> OutcomeAt(p, b, stale, i) == Retry
    ensures (!Known(p, b, stale, i) && stale) ==> OutcomeAt(p, b, stale, i) == Retry
    ensures (!Known(p, b, stale, i) && KindOf(p[i]) == Unknown) ==> OutcomeAt(p, b, stale, i) == Retry
    ensures OutcomeAt(p, b, stale, i) == Store ==> StoredBefore(p, b, stale, i, p[i].signer) < Left(b, p[i].signer)
    ensures OutcomeAt(p, b, stale, i) == Retry ==> !Known(p, b, stale, i) && Reasons(p, b, stale, i)
    ensures OutcomeAt(p, b, stale, i) == Store <==> !Known(p, b, stale, i) && !Reasons(p, b, stale, i)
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
    && (forall id :: id in st.stored <==> StoredEarlier(p, b, stale, i, id))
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
      assert RetriedBefore(p, b, stale, i) <==> RetriedBefore(p, b, stale, k) || (o == Retry && DependedOn(KindOf(p[k]))) by {
        if RetriedBefore(p, b, stale, i) && !RetriedBefore(p, b, stale, k) {
          var k' :| 0 <= k' < i && OutcomeAt(p, b, stale, k') == Retry && DependedOn(KindOf(p[k']));
          assert k' == k;
        }
      }
      forall a ensures AccountWaiting(p, b, stale, i, a) <==>
        AccountWaiting(p, b, stale, k, a) || (o == Retry && Gated(KindOf(p[k])) && a in Changes(p[k]))
      {
        if AccountWaiting(p, b, stale, i, a) && !AccountWaiting(p, b, stale, k, a) {
          var k' :| 0 <= k' < i && OutcomeAt(p, b, stale, k') == Retry && Gated(KindOf(p[k'])) && a in Changes(p[k']);
          assert k' == k;
        }
      }
      forall id ensures StoredEarlier(p, b, stale, i, id) <==>
        StoredEarlier(p, b, stale, k, id) || (o == Store && p[k].id == id)
      {
        if StoredEarlier(p, b, stale, i, id) && !StoredEarlier(p, b, stale, k, id) {
          var k' :| 0 <= k' < i && OutcomeAt(p, b, stale, k') == Store && p[k'].id == id;
          assert k' == k;
        }
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // The same record twice in one parcel (7, Intake step 2): stored once, budget spent once, and
  // every copy gets the same answer as the first.

  // REQ-INTAKE-REPEAT: once a copy is stored, every later copy gets the early answer, so a record is
  //   stored at most once per parcel and spends its signer's budget once. A later copy of a record
  //   that got the early answer gets it too, and a later copy of a record told "retry later" is told
  //   "retry later": within a parcel, no reason to wait goes away.
  lemma RepeatRequirements(p: Parcel, b: map<Signer, nat>, stale: bool, k: nat, l: nat)
    requires SameRecords(p)
    requires k < l < |p| && p[k].id == p[l].id
    ensures OutcomeAt(p, b, stale, k) == Store ==> OutcomeAt(p, b, stale, l) == Early
    ensures OutcomeAt(p, b, stale, k) == Early ==> OutcomeAt(p, b, stale, l) == Early
    ensures OutcomeAt(p, b, stale, k) == Retry ==> OutcomeAt(p, b, stale, l) == Retry
    ensures !(OutcomeAt(p, b, stale, k) == Store && OutcomeAt(p, b, stale, l) == Store)
  {
    RecordRequirements(p, b, stale, k);
    RecordRequirements(p, b, stale, l);
    assert p[k] == p[l];
    if OutcomeAt(p, b, stale, k) == Store {
      assert StoredEarlier(p, b, stale, l, p[l].id);
    } else if OutcomeAt(p, b, stale, k) == Early {
      if !p[k].held {
        var m :| 0 <= m < k && OutcomeAt(p, b, stale, m) == Store && p[m].id == p[k].id;
        assert StoredEarlier(p, b, stale, l, p[l].id);
      }
    } else {
      CopyHeldBack(p, b, stale, k, l);
    }
  }

  // A later copy of a record told "retry later" is told "retry later" too. Its reasons to wait
  // still hold (ReasonsLast), and no copy between them was stored: a stored copy would have had
  // those same reasons.
  lemma CopyHeldBack(p: Parcel, b: map<Signer, nat>, stale: bool, k: nat, l: nat)
    requires SameRecords(p)
    requires k < l < |p| && p[k].id == p[l].id && OutcomeAt(p, b, stale, k) == Retry
    ensures OutcomeAt(p, b, stale, l) == Retry
  {
    hide OutcomeAt;
    Answer(p, b, stale, k);
    Answer(p, b, stale, l);
    assert p[l] == p[k];
    ReasonsLast(p, b, stale, k, l);
    assert !StoredEarlier(p, b, stale, l, p[l].id) by {
      if StoredEarlier(p, b, stale, l, p[l].id) {
        var m :| 0 <= m < l && OutcomeAt(p, b, stale, m) == Store && p[m].id == p[l].id;
        if m < k {
          assert StoredEarlier(p, b, stale, k, p[k].id);
        } else if m > k {
          ReasonsLast(p, b, stale, k, m);
          Answer(p, b, stale, m);
        }
      }
    }
  }

  // The two facts of RecordRequirements the copy proofs use, on their own so the solver sees little
  // else.
  lemma Answer(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i < |p|
    ensures OutcomeAt(p, b, stale, i) == Early <==> Known(p, b, stale, i)
    ensures OutcomeAt(p, b, stale, i) == Store <==> !Known(p, b, stale, i) && !Reasons(p, b, stale, i)
  {
    RecordRequirements(p, b, stale, i);
  }

  // No reason to wait goes away later in a parcel: a later copy of a record has every reason the
  // earlier one had.
  lemma ReasonsLast(p: Parcel, b: map<Signer, nat>, stale: bool, k: nat, m: nat)
    requires SameRecords(p)
    requires k < m < |p| && p[k].id == p[m].id && Reasons(p, b, stale, k)
    ensures Reasons(p, b, stale, m)
  {
    assert p[m] == p[k];
    StoredBeforeGrows(p, b, stale, k, m, p[k].signer);
    if !stale && Gated(KindOf(p[k])) && RetriedBefore(p, b, stale, k) {
      var w :| 0 <= w < k && OutcomeAt(p, b, stale, w) == Retry && DependedOn(KindOf(p[w]));
      assert 0 <= w < m;
    }
    if AccountWaiting(p, b, stale, k, p[k].account) {
      var w :| 0 <= w < k && OutcomeAt(p, b, stale, w) == Retry && Gated(KindOf(p[w])) && p[k].account in Changes(p[w]);
      assert 0 <= w < m;
    }
  }

  lemma StoredBeforeGrows(p: Parcel, b: map<Signer, nat>, stale: bool, k: nat, l: nat, s: Signer)
    requires k <= l <= |p|
    ensures StoredBefore(p, b, stale, k, s) <= StoredBefore(p, b, stale, l, s)
    decreases l
  {
    if k < l { StoredBeforeGrows(p, b, stale, k, l - 1, s); }
  }

  // ---------------------------------------------------------------------------------------------
  // The parcel's epoch against the server's (5, A new epoch).

  // REQ-INTAKE-NO-EPOCH: a parcel that carries no epoch is judged as current, whatever the
  //   server's epoch.
  // REQ-INTAKE-CURRENT-EPOCH: so is a parcel that carries the server's own epoch.
  // REQ-INTAKE-OTHER-EPOCH: in a parcel that carries any other epoch, lower or higher than the
  //   server's, a record the ledger held before the parcel gets its stored answer and every other
  //   record is told "retry later": nothing is stored.
  lemma EpochRequirements(p: Parcel, b: map<Signer, nat>, pe: ParcelEpoch, server: Epoch)
    ensures pe == NoEpoch ==> IntakeParcel(p, b, pe, server) == Intake(p, b, false)
    ensures pe == Carried(server) ==> IntakeParcel(p, b, pe, server) == Intake(p, b, false)
    ensures pe.Carried? && pe.epoch != server ==>
      forall i :: 0 <= i < |p| ==> IntakeParcel(p, b, pe, server)[i] == (if p[i].held then Early else Retry)
  {
    if pe.Carried? && pe.epoch != server {
      forall i | 0 <= i < |p| ensures Intake(p, b, true)[i] == (if p[i].held then Early else Retry) {
        RecordRequirements(p, b, true, i);
        assert !StoredEarlier(p, b, true, i, p[i].id) by {
          if StoredEarlier(p, b, true, i, p[i].id) {
            var m :| 0 <= m < i && OutcomeAt(p, b, true, m) == Store && p[m].id == p[i].id;
            RecordRequirements(p, b, true, m);
          }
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
    ensures var p := [Item(1, Grant, 1, 1, {}, false, Passed), Item(2, Other, 2, 1, {}, true, Passed),
                      Item(3, Other, 3, 2, {}, false, Passed), Item(4, Request, 3, 2, {}, false, Passed),
                      Item(5, Other, 2, 1, {}, false, Passed), Item(6, Score, 4, 3, {}, false, Passed),
                      Item(7, Other, 3, 2, {}, false, Passed)];
      Intake(p, map[1 := 0, 2 := 5, 3 := 1, 4 := 1], false) == [Retry, Early, Store, Retry, Retry, Store, Retry]
  {
    var p := [Item(1, Grant, 1, 1, {}, false, Passed), Item(2, Other, 2, 1, {}, true, Passed),
              Item(3, Other, 3, 2, {}, false, Passed), Item(4, Request, 3, 2, {}, false, Passed),
              Item(5, Other, 2, 1, {}, false, Passed), Item(6, Score, 4, 3, {}, false, Passed),
              Item(7, Other, 3, 2, {}, false, Passed)];
    var b := map[1 := 0, 2 := 5, 3 := 1, 4 := 1];
    var stale := false;
    assert StateAt(p, b, stale, 1) == St(false, true, {1}, b, {});
    assert StateAt(p, b, stale, 2) == St(false, true, {1}, b, {});
    assert StateAt(p, b, stale, 3) == St(false, true, {1}, b[3 := 0], {3});
    assert StateAt(p, b, stale, 4) == St(false, true, {1, 2}, b[3 := 0], {3});
    assert StateAt(p, b, stale, 5) == St(false, true, {1, 2}, b[3 := 0], {3});
    assert StateAt(p, b, stale, 6) == St(false, true, {1, 2}, b[3 := 0][4 := 0], {3, 6});
  }

  // Consistency of a parcel from an older epoch, with budget to spare: a record the ledger holds
  // gets its answer; every other record waits, of any kind and any account.
  //   1  account 1's result, already held -> Early    2  account 1's result -> Retry
  //   3  account 1's score                -> Retry    4  account 2's result -> Retry
  lemma StaleParcelIsConsistent()
    ensures var p := [Item(1, Other, 1, 1, {}, true, Passed), Item(2, Other, 1, 1, {}, false, Passed),
                      Item(3, Score, 1, 1, {}, false, Passed), Item(4, Other, 2, 2, {}, false, Passed)];
      Intake(p, map[1 := 9, 2 := 9], true) == [Early, Retry, Retry, Retry]
  {
    var p := [Item(1, Other, 1, 1, {}, true, Passed), Item(2, Other, 1, 1, {}, false, Passed),
              Item(3, Score, 1, 1, {}, false, Passed), Item(4, Other, 2, 2, {}, false, Passed)];
    var b := map[1 := 9, 2 := 9];
    assert StateAt(p, b, true, 1) == St(true, true, {}, b, {});
    assert StateAt(p, b, true, 2) == St(true, true, {}, b, {});
    assert StateAt(p, b, true, 3) == St(true, true, {}, b, {});
  }

  // Consistency of a held-back request that names another account: a staff suspend of account 2,
  // signed by the server (signer 9, account 9), over the server key's budget. The suspended
  // account's later result waits; another account's result carries on.
  //   1  suspend of account 2, server out of budget -> Retry
  //   2  account 2's result                         -> Retry (account 2 waits)
  //   3  account 3's result                         -> Store
  lemma NamedAccountIsConsistent()
    ensures var p := [Item(1, Request, 9, 9, {2}, false, Passed), Item(2, Other, 2, 2, {}, false, Passed),
                      Item(3, Other, 3, 3, {}, false, Passed)];
      Intake(p, map[9 := 0, 2 := 9, 3 := 9], false) == [Retry, Retry, Store]
  {
    var p := [Item(1, Request, 9, 9, {2}, false, Passed), Item(2, Other, 2, 2, {}, false, Passed),
              Item(3, Other, 3, 3, {}, false, Passed)];
    var b := map[9 := 0, 2 := 9, 3 := 9];
    assert StateAt(p, b, false, 1) == St(false, true, {9, 2}, b, {});
    assert StateAt(p, b, false, 2) == St(false, true, {9, 2}, b, {});
  }

  // Consistency of what a request waits behind: a held-back result holds back no request, a
  // held-back player record does.
  //   1  account 1's result, signer 1 out of budget  -> Retry
  //   2  account 2's request                         -> Store (a result is nothing it depends on)
  //   3  account 1's player record, signer 1         -> Retry (budget)
  //   4  account 3's request                         -> Retry (it may depend on that player)
  lemma DependedOnIsConsistent()
    ensures var p := [Item(1, Other, 1, 1, {}, false, Passed), Item(2, Request, 2, 2, {}, false, Passed),
                      Item(3, Player, 1, 1, {}, false, Passed), Item(4, Request, 3, 3, {}, false, Passed)];
      Intake(p, map[1 := 0, 2 := 9, 3 := 9], false) == [Retry, Store, Retry, Retry]
  {
    var p := [Item(1, Other, 1, 1, {}, false, Passed), Item(2, Request, 2, 2, {}, false, Passed),
              Item(3, Player, 1, 1, {}, false, Passed), Item(4, Request, 3, 3, {}, false, Passed)];
    var b := map[1 := 0, 2 := 9, 3 := 9];
    assert StateAt(p, b, false, 1) == St(false, false, {}, b, {});
    assert StateAt(p, b, false, 2) == St(false, false, {}, b[2 := 8], {2});
    assert StateAt(p, b, false, 3) == St(false, true, {}, b[2 := 8], {2});
  }

  // Consistency of a record sent twice in one parcel: signer 1 has budget for two records.
  //   1  account 1's result               -> Store
  //   1  the same record again            -> Early (stored above; no budget spent)
  //   2  account 2's grant, out of budget -> Retry
  //   2  the same grant again             -> Retry
  //   3  account 1's result               -> Store (the second of signer 1's two)
  lemma RepeatIsConsistent()
    ensures var p := [Item(1, Other, 1, 1, {}, false, Passed), Item(1, Other, 1, 1, {}, false, Passed),
                      Item(2, Grant, 2, 2, {}, false, Passed), Item(2, Grant, 2, 2, {}, false, Passed),
                      Item(3, Other, 1, 1, {}, false, Passed)];
      SameRecords(p) && Intake(p, map[1 := 2, 2 := 0], false) == [Store, Early, Retry, Retry, Store]
  {
    var p := [Item(1, Other, 1, 1, {}, false, Passed), Item(1, Other, 1, 1, {}, false, Passed),
              Item(2, Grant, 2, 2, {}, false, Passed), Item(2, Grant, 2, 2, {}, false, Passed),
              Item(3, Other, 1, 1, {}, false, Passed)];
    var b := map[1 := 2, 2 := 0];
    assert StateAt(p, b, false, 1) == St(false, false, {}, b[1 := 1], {1});
    assert StateAt(p, b, false, 2) == St(false, false, {}, b[1 := 1], {1});
    assert StateAt(p, b, false, 3) == St(false, true, {2}, b[1 := 1], {1});
    assert StateAt(p, b, false, 4) == St(false, true, {2}, b[1 := 1], {1});
  }

  // Consistency of the parcel's epoch against the server's epoch 3: no epoch and epoch 3 are
  // judged as current; epochs 4 and 2 are stale.
  lemma ParcelEpochIsConsistent()
    ensures var p := [Item(1, Other, 1, 1, {}, false, Passed)];
      && IntakeParcel(p, map[1 := 1], NoEpoch, 3) == [Store]
      && IntakeParcel(p, map[1 := 1], Carried(3), 3) == [Store]
      && IntakeParcel(p, map[1 := 1], Carried(4), 3) == [Retry]
      && IntakeParcel(p, map[1 := 1], Carried(2), 3) == [Retry]
  {
  }

  // ---------------------------------------------------------------------------------------------
  // A record that failed decoding or its signature check (7, Intake steps 1, 3 and 4).

  // REQ-INTAKE-FAILED: a record that failed decoding or its signature check gets its stored answer
  //   if the ledger holds it: the early answer comes before every check (7, Intake). Otherwise it
  //   is told "retry later", and every later request and grant signature not yet held is told
  //   "retry later" too. If its signer could be read, so is every later record of its signer's
  //   account not yet held. If not, it makes no account wait.
  lemma FailedRequirements(p: Parcel, b: map<Signer, nat>, stale: bool, i: nat)
    requires i < |p| && !p[i].check.Passed?
    ensures Known(p, b, stale, i) ==> OutcomeAt(p, b, stale, i) == Early
    ensures !Known(p, b, stale, i) ==> OutcomeAt(p, b, stale, i) == Retry
    ensures !Known(p, b, stale, i) ==>
      forall j :: i < j < |p| && !Known(p, b, stale, j) && Gated(KindOf(p[j])) ==> OutcomeAt(p, b, stale, j) == Retry
    ensures !Known(p, b, stale, i) && SignerRead(p[i]) ==>
      forall j :: i < j < |p| && !Known(p, b, stale, j) && p[j].account == p[i].account ==> OutcomeAt(p, b, stale, j) == Retry
    ensures !SignerRead(p[i]) ==> forall a :: AccountWaiting(p, b, stale, i + 1, a) <==> AccountWaiting(p, b, stale, i, a)
  {
    RecordRequirements(p, b, stale, i);
    if !Known(p, b, stale, i) {
      forall j | i < j < |p| && !Known(p, b, stale, j) && Gated(KindOf(p[j])) ensures OutcomeAt(p, b, stale, j) == Retry {
        RecordRequirements(p, b, stale, j);
        assert RetriedBefore(p, b, stale, j);
      }
      if SignerRead(p[i]) {
        forall j | i < j < |p| && !Known(p, b, stale, j) && p[j].account == p[i].account ensures OutcomeAt(p, b, stale, j) == Retry {
          RecordRequirements(p, b, stale, j);
          assert p[i].account in Changes(p[i]);
          assert AccountWaiting(p, b, stale, j, p[j].account);
        }
      }
    }
    if !SignerRead(p[i]) {
      forall a ensures AccountWaiting(p, b, stale, i + 1, a) <==> AccountWaiting(p, b, stale, i, a) {
        if AccountWaiting(p, b, stale, i + 1, a) {
          var k :| 0 <= k < i + 1 && OutcomeAt(p, b, stale, k) == Retry && Gated(KindOf(p[k])) && a in Changes(p[k]);
          assert k != i;
        }
      }
    }
  }

  // Consistency of failed records, with budget to spare:
  //   decode failed, signer (account 1) read:  1 -> Retry, account 1's result -> Retry,
  //     account 2's request -> Retry, account 3's result -> Store
  //   decode failed, signer not read:          1 -> Retry, account 1's result -> Store,
  //     account 2's grant signature -> Retry
  //   signature failed on a request naming account 2: 1 -> Retry, account 2's result -> Store
  //     (the names of a record that failed are not read)
  //   signature failed on a request the ledger holds: 1 -> Early, account 1's request -> Store
  lemma FailedIsConsistent()
    ensures Intake([Item(1, Other, 1, 1, {}, false, FailedDecode(true)), Item(2, Other, 1, 1, {}, false, Passed),
                    Item(3, Request, 2, 2, {}, false, Passed), Item(4, Other, 3, 3, {}, false, Passed)],
                   map[1 := 9, 2 := 9, 3 := 9], false) == [Retry, Retry, Retry, Store]
    ensures Intake([Item(1, Other, 1, 1, {}, false, FailedDecode(false)), Item(2, Other, 1, 1, {}, false, Passed),
                    Item(3, Grant, 2, 2, {}, false, Passed)],
                   map[1 := 9, 2 := 9], false) == [Retry, Store, Retry]
    ensures Intake([Item(1, Request, 1, 1, {2}, false, FailedSignature), Item(2, Other, 2, 2, {}, false, Passed)],
                   map[1 := 9, 2 := 9], false) == [Retry, Store]
    ensures Intake([Item(1, Request, 1, 1, {}, true, FailedSignature), Item(2, Request, 1, 1, {}, false, Passed)],
                   map[1 := 9], false) == [Early, Store]
  {
    var p := [Item(1, Other, 1, 1, {}, false, FailedDecode(true)), Item(2, Other, 1, 1, {}, false, Passed),
              Item(3, Request, 2, 2, {}, false, Passed), Item(4, Other, 3, 3, {}, false, Passed)];
    var b := map[1 := 9, 2 := 9, 3 := 9];
    assert StateAt(p, b, false, 1) == St(false, true, {1}, b, {});
    assert StateAt(p, b, false, 2) == St(false, true, {1}, b, {});
    assert StateAt(p, b, false, 3) == St(false, true, {1, 2}, b, {});
  }
}
