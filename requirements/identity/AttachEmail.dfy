// How the server judges an `attach-email` request (DESIGN-primitives.md, sections 8.2 and 8.3, and
// section 7, Intake step 5 and Answers): given the request and what the server knows, whether it
// is applied or refused, with which reason, and what changes. Pure, as the core will hold it.
//
// Scope:
//   - In: one `attach-email` request, from the moment intake has decided to store it (it passed
//     decoding, its signature check and its budget; see ServerIntake.dfy). The early answer for a
//     record the ledger already holds is restated here, because a repeat must change nothing.
//   - Out: join, change-email, close-account, staff actions, grants, and how an address is proven.
//     "This challenge was proven, for this key, for this address" is a given fact, and so is
//     whether two addresses are the same address: Address is opaque and compared by equality.
//
// Decisions the design does not yet state (each is one place below, easy to change):
//   - The order of the checks when several fail: `Order`.
//   - A suspended guest is refused, with its own reason: `Suspended` in `Order`.
//   - A proof expires at a time on its challenge, judged against the server's clock at arrival,
//     with its own reason; a challenge is used up when its request applies, and a refusal does
//     not use it up: `Expired` and `Used` in `Order`, and `Apply`.
//
// Pattern (see Example.dfy and ServerIntake.dfy): the deciding function, requirement lemmas stated
// over answers and states, an invariant every delivery keeps, and worked examples.

include "../journal/SyncDecisions.dfy"

module AttachEmail {
  import SD = SyncDecisions

  type Id = nat           // a record id: a hash of the record's bytes, so one id is one record
  type Key = nat
  type Account = nat
  type ChallengeId = nat
  type Address = nat      // opaque: whether two are the same address is given, not defined here
  type Stamp = nat
  type Time = nat         // the server's clock; the device's clock plays no part

  // A key's own account is computed from the key (8.1). Here the account's number is the key's.
  function AccountOf(k: Key): Account { k }

  // An account is a guest, approved or closed (8.3, Changing or losing the address), or, after a
  // join, part of another account. Suspension is separate from these.
  datatype Status = Guest | Approved | Closed | PartOf(into: Account)
  datatype AccountRow = AccountRow(status: Status, suspended: bool)

  // An email challenge (7.4, `email_challenges`): the key it was issued to, the address, whether
  // control of the address was proven, until when the proof is good, and whether a request that
  // relied on it has applied.
  datatype Challenge = Challenge(key: Key, address: Address, proven: bool, expires: Time, used: bool)

  datatype Reason =
    | UnknownStamp | TooOld          // the stamp
    | Suspended | NotGuest           // the signer's account
    | NoChallenge | AnotherKey | NotProven | Expired | Used   // the challenge
    | Blocked | AddressTaken         // the address

  datatype Answer = Applied | Refused(reason: Reason)

  // A stored record (7.4, `records`): its answer, the time until which it is good (none for a
  // stamp the server does not know), its arrival number and the server's time of arrival.
  datatype Stored = Stored(answer: Answer, goodUntil: SD.Option<Time>, arrival: nat, time: Time)

  // A row of the log of identity changes (7.4, `identity_changes`): its number, the request that
  // caused it, the account and the challenge it relied on. A row has no field that can hold an
  // address. Only attach-email rows are modelled; other kinds are out of scope.
  datatype Row = Row(number: nat, request: Id, account: Account, challenge: ChallengeId)

  // What the server knows. `addresses` and `blocked` are the private tables of addresses (an
  // address on an account; the scrambled copies of blocked ones, read here as a set of addresses).
  // `stamps`: each stamp issued, with the time its turn as the current one ends. `allowed`: the
  // time an attach-email request is allowed after that. `next`: the shared counter that numbers
  // record arrivals and log rows, in the order they are written.
  datatype Server = Server(
    accounts: map<Account, AccountRow>,
    addresses: map<Account, Address>,
    blocked: set<Address>,
    challenges: map<ChallengeId, Challenge>,
    stamps: map<Stamp, Time>,
    allowed: Time,
    records: map<Id, Stored>,
    log: seq<Row>,
    next: nat)

  // The request: its record id, the key that signed it, the newest stamp its device had, and the
  // challenge it names. The address itself never appears in a record (8.3, Email proof).
  datatype Request = Request(id: Id, key: Key, stamp: Stamp, challenge: ChallengeId)

  // An account the server has not seen is a guest: a key makes its own account (8.1).
  function AccountRowOf(s: Server, a: Account): AccountRow {
    if a in s.accounts then s.accounts[a] else AccountRow(Guest, false)
  }

  predicate OnAccount(s: Server, ad: Address) { ad in s.addresses.Values }

  // The challenge the request names; a placeholder when there is none, read only after checking.
  function ChallengeOf(s: Server, q: Request): Challenge {
    if q.challenge in s.challenges then s.challenges[q.challenge] else Challenge(0, 0, false, 0, false)
  }

  // ---------------------------------------------------------------------------------------------
  // The checks. Each reason is defined on its own, so `Order` can be changed freely.

  predicate Fails(s: Server, q: Request, now: Time, r: Reason) {
    var acct := AccountRowOf(s, AccountOf(q.key));
    var known := q.challenge in s.challenges;
    var c := ChallengeOf(s, q);
    match r
    case UnknownStamp => q.stamp !in s.stamps
    case TooOld       => q.stamp in s.stamps && now > s.stamps[q.stamp] + s.allowed  // at the time is in time
    case Suspended    => acct.suspended
    case NotGuest     => !acct.status.Guest?
    case NoChallenge  => !known
    case AnotherKey   => known && c.key != q.key
    case NotProven    => known && !c.proven
    case Expired      => known && now > c.expires   // at the time is still good
    case Used         => known && c.used
    case Blocked      => known && c.address in s.blocked
    case AddressTaken => known && OnAccount(s, c.address)
  }

  // DECISION: which reason is given when several fail. Change the order here (and the cascade in
  // OrderRequirements, which states it).
  const Order: seq<Reason> := [UnknownStamp, TooOld, Suspended, NotGuest, NoChallenge, AnotherKey,
                               NotProven, Expired, Used, Blocked, AddressTaken]

  function FirstFailing(s: Server, q: Request, now: Time, order: seq<Reason>): SD.Option<Reason> {
    if |order| == 0 then SD.None
    else if Fails(s, q, now, order[0]) then SD.Some(order[0])
    else FirstFailing(s, q, now, order[1..])
  }

  // The judgment: refused with the first reason in `Order` that fails, applied if none does.
  function Judge(s: Server, q: Request, now: Time): Answer {
    match FirstFailing(s, q, now, Order)
    case None => Applied
    case Some(r) => Refused(r)
  }

  // The time until which the request is good: the end of its stamp's turn plus the time allowed,
  // fixed when it is first stored. None for a stamp the server does not know.
  function GoodUntil(s: Server, q: Request): SD.Option<Time> {
    if q.stamp in s.stamps then SD.Some(s.stamps[q.stamp] + s.allowed) else SD.None
  }

  // What an applied request changes: the account becomes approved (its id does not change and
  // nothing is merged), the address is put on it, the challenge is used up, and one row is written.
  function Apply(s: Server, q: Request): Server
    requires q.challenge in s.challenges
  {
    var a := AccountOf(q.key);
    var c := s.challenges[q.challenge];
    s.(accounts := s.accounts[a := AccountRowOf(s, a).(status := Approved)],
       addresses := s.addresses[a := c.address],
       challenges := s.challenges[q.challenge := c.(used := true)],
       log := s.log + [Row(s.next, q.id, a, q.challenge)],
       next := s.next + 1)
  }

  // Delivering the request (7, Intake steps 2 and 5). A record the ledger holds gets its stored
  // answer and changes nothing. Otherwise, in one transaction: work out the time until which it is
  // good, judge it, store it once with its answer, then write what was decided. A crash anywhere in
  // the transaction rolls all of it back: the delivery did not happen (Run, below).
  function Deliver(s: Server, q: Request, now: Time): (Answer, Server) {
    if q.id in s.records then (s.records[q.id].answer, s)
    else
      var a := Judge(s, q, now);
      var stored := s.(records := s.records[q.id := Stored(a, GoodUntil(s, q), s.next, now)], next := s.next + 1);
      if a.Applied? && q.challenge in s.challenges then (a, Apply(stored, q)) else (a, stored)
  }

  // The answer as the journal holds it (SyncDecisions.Answer). Codes are fixed per reason and do
  // not follow `Order`.
  function Code(r: Reason): nat {
    match r
    case UnknownStamp => 1  case TooOld => 2  case Suspended => 3  case NotGuest => 4
    case NoChallenge => 5   case AnotherKey => 6  case NotProven => 7  case Expired => 8
    case Used => 9  case Blocked => 10  case AddressTaken => 11
  }

  function ToJournal(a: Answer): SD.Answer {
    match a
    case Applied => SD.Applied
    case Refused(r) => SD.Refused(Code(r))
  }

  // ---------------------------------------------------------------------------------------------
  // Requirements on the judgment, stated without `Order`.

  // Everything the request needs, in plain terms.
  ghost predicate Good(s: Server, q: Request, now: Time) {
    var acct := AccountRowOf(s, AccountOf(q.key));
    && q.stamp in s.stamps && now <= s.stamps[q.stamp] + s.allowed   // in time, with a known stamp
    && !acct.suspended && acct.status == Guest                       // a guest, not suspended
    && q.challenge in s.challenges
    && var c := s.challenges[q.challenge];
       && c.key == q.key && c.proven && now <= c.expires && !c.used  // proven for this key, unexpired, unused
       && c.address !in s.blocked && !OnAccount(s, c.address)        // an address on no account, not blocked
  }

  // REQ-ATTACH-APPLIES-ONLY-IF: the request applies exactly when it has a known stamp and arrives in
  //   time; its signer's account is a guest (not approved, closed, or part of another account) and
  //   not suspended; the challenge it names exists, was issued to the same key, is proven, has not
  //   expired and is not used up; and its address is not blocked and on no account.
  // REQ-ATTACH-CODES: each reason has its own code, so the journal can tell them apart.
  lemma JudgeRequirements(s: Server, q: Request, now: Time)
    ensures Judge(s, q, now) == Applied <==> Good(s, q, now)
    ensures Judge(s, q, now).Refused? ==> Fails(s, q, now, Judge(s, q, now).reason)
    ensures forall r1: Reason, r2: Reason :: r1 != r2 ==> Code(r1) != Code(r2)
  {
    FirstFailingMeaning(s, q, now, Order);
    EveryReasonChecked();
    var none := forall r: Reason :: !Fails(s, q, now, r);
    assert none <==> Good(s, q, now) by {
      if none {
        assert !Fails(s, q, now, UnknownStamp) && !Fails(s, q, now, TooOld);
        assert !Fails(s, q, now, Suspended) && !Fails(s, q, now, NotGuest);
        assert !Fails(s, q, now, NoChallenge) && !Fails(s, q, now, AnotherKey);
        assert !Fails(s, q, now, NotProven) && !Fails(s, q, now, Expired) && !Fails(s, q, now, Used);
        assert !Fails(s, q, now, Blocked) && !Fails(s, q, now, AddressTaken);
      }
      if Good(s, q, now) {
        forall r: Reason ensures !Fails(s, q, now, r) { match r { case _ => } }
      }
    }
  }

  // Every reason is checked: `Order` leaves none out.
  lemma EveryReasonChecked()
    ensures forall r: Reason :: r in Order
  {
    forall r: Reason ensures r in Order {
      match r
      case UnknownStamp => assert Order[0] == r;
      case TooOld => assert Order[1] == r;
      case Suspended => assert Order[2] == r;
      case NotGuest => assert Order[3] == r;
      case NoChallenge => assert Order[4] == r;
      case AnotherKey => assert Order[5] == r;
      case NotProven => assert Order[6] == r;
      case Expired => assert Order[7] == r;
      case Used => assert Order[8] == r;
      case Blocked => assert Order[9] == r;
      case AddressTaken => assert Order[10] == r;
    }
  }

  // The reason at position k is the answer when it fails and none before it does.
  lemma FirstIs(s: Server, q: Request, now: Time, order: seq<Reason>, k: nat)
    requires k < |order| && Fails(s, q, now, order[k])
    requires forall j :: 0 <= j < k ==> !Fails(s, q, now, order[j])
    ensures FirstFailing(s, q, now, order) == SD.Some(order[k])
    decreases k
  {
    if k > 0 {
      assert forall j :: 0 <= j < k - 1 ==> order[1..][j] == order[j + 1];
      FirstIs(s, q, now, order[1..], k - 1);
    }
  }

  lemma FirstFailingMeaning(s: Server, q: Request, now: Time, order: seq<Reason>)
    ensures FirstFailing(s, q, now, order).None? <==> forall r :: r in order ==> !Fails(s, q, now, r)
    ensures FirstFailing(s, q, now, order).Some? ==> var r := FirstFailing(s, q, now, order).value;
      r in order && Fails(s, q, now, r)
    decreases |order|
  {
    if |order| > 0 {
      FirstFailingMeaning(s, q, now, order[1..]);
      forall r | r in order ensures r == order[0] || r in order[1..] {
        var i :| 0 <= i < |order| && order[i] == r;
        if i > 0 { assert order[1..][i - 1] == r; }
      }
    }
  }

  // REQ-ATTACH-ORDER (DECISION): when several checks fail, the reason given is the first in this
  //   order: the stamp (unknown, then too old), then the signer's account (suspended, then not a
  //   guest), then the challenge (no such challenge, issued to another key, not proven, expired,
  //   used up), then the address (blocked, then on another account).
  lemma OrderRequirements(s: Server, q: Request, now: Time)
    ensures var acct := AccountRowOf(s, AccountOf(q.key));
      var known := q.challenge in s.challenges;
      var c := ChallengeOf(s, q);
      var inTime := q.stamp in s.stamps && now <= s.stamps[q.stamp] + s.allowed;
      var accountOk := inTime && !acct.suspended && acct.status == Guest;
      var challengeOk := accountOk && known && c.key == q.key && c.proven && now <= c.expires && !c.used;
      && (q.stamp !in s.stamps ==> Judge(s, q, now) == Refused(UnknownStamp))
      && (q.stamp in s.stamps && !inTime ==> Judge(s, q, now) == Refused(TooOld))
      && (inTime && acct.suspended ==> Judge(s, q, now) == Refused(Suspended))
      && (inTime && !acct.suspended && acct.status != Guest ==> Judge(s, q, now) == Refused(NotGuest))
      && (accountOk && !known ==> Judge(s, q, now) == Refused(NoChallenge))
      && (accountOk && known && c.key != q.key ==> Judge(s, q, now) == Refused(AnotherKey))
      && (accountOk && known && c.key == q.key && !c.proven ==> Judge(s, q, now) == Refused(NotProven))
      && (accountOk && known && c.key == q.key && c.proven && now > c.expires ==> Judge(s, q, now) == Refused(Expired))
      && (accountOk && known && c.key == q.key && c.proven && now <= c.expires && c.used ==> Judge(s, q, now) == Refused(Used))
      && (challengeOk && c.address in s.blocked ==> Judge(s, q, now) == Refused(Blocked))
      && (challengeOk && c.address !in s.blocked && OnAccount(s, c.address) ==> Judge(s, q, now) == Refused(AddressTaken))
  {
    // Each case: the reason at that position fails and none before it does.
    var o := Order;
    assert o == [UnknownStamp, TooOld, Suspended, NotGuest, NoChallenge, AnotherKey, NotProven, Expired, Used, Blocked, AddressTaken];
    forall k | 0 <= k < |o| && Fails(s, q, now, o[k]) && (forall j :: 0 <= j < k ==> !Fails(s, q, now, o[j]))
      ensures Judge(s, q, now) == Refused(o[k])
    {
      FirstIs(s, q, now, o, k);
    }
    if Fails(s, q, now, o[0]) { assert Judge(s, q, now) == Refused(o[0]); }
    else if Fails(s, q, now, o[1]) { assert Judge(s, q, now) == Refused(o[1]); }
    else if Fails(s, q, now, o[2]) { assert Judge(s, q, now) == Refused(o[2]); }
    else if Fails(s, q, now, o[3]) { assert Judge(s, q, now) == Refused(o[3]); }
    else if Fails(s, q, now, o[4]) { assert Judge(s, q, now) == Refused(o[4]); }
    else if Fails(s, q, now, o[5]) { assert Judge(s, q, now) == Refused(o[5]); }
    else if Fails(s, q, now, o[6]) { assert Judge(s, q, now) == Refused(o[6]); }
    else if Fails(s, q, now, o[7]) { assert Judge(s, q, now) == Refused(o[7]); }
    else if Fails(s, q, now, o[8]) { assert Judge(s, q, now) == Refused(o[8]); }
    else if Fails(s, q, now, o[9]) { assert Judge(s, q, now) == Refused(o[9]); }
    else if Fails(s, q, now, o[10]) { assert Judge(s, q, now) == Refused(o[10]); }
  }

  // ---------------------------------------------------------------------------------------------
  // Requirements on a delivery.

  // REQ-ATTACH-REPEAT: delivering a record the ledger holds gives the answer stored with it and
  //   changes nothing, whatever the server now knows and whenever it arrives.
  // REQ-ATTACH-STORED: a request the ledger does not hold is stored, applied or refused, with its
  //   answer, its good-until time, the next arrival number and the time it arrived.
  // REQ-ATTACH-GOOD-UNTIL: the time stored with it is the end of its stamp's turn plus the time
  //   allowed, or none for a stamp the server does not know; and it is refused as too old exactly
  //   when it arrives after that stored time.
  // REQ-ATTACH-REFUSED: a refused request changes nothing else: no account, address, challenge or
  //   row. Its challenge is not used up.
  // REQ-ATTACH-APPLIED: an applied request makes its signer's account approved, keeping its id and
  //   merging nothing (no other account changes, and it does not become part of another); puts the
  //   challenge's address on it; uses up the challenge; and adds exactly one row to the log, numbered
  //   after the record, naming the request, the account and the challenge.
  lemma DeliverRequirements(s: Server, q: Request, now: Time)
    ensures q.id in s.records ==> Deliver(s, q, now) == (s.records[q.id].answer, s)
    ensures q.id !in s.records ==>
      var (a, s') := Deliver(s, q, now);
      && a == Judge(s, q, now)
      && s'.records == s.records[q.id := Stored(a, GoodUntil(s, q), s.next, now)]
      && s'.blocked == s.blocked && s'.stamps == s.stamps && s'.allowed == s.allowed
    ensures q.id !in s.records && Judge(s, q, now).Refused? ==>
      Deliver(s, q, now).1 == s.(records := s.records[q.id := Stored(Judge(s, q, now), GoodUntil(s, q), s.next, now)], next := s.next + 1)
    ensures q.id !in s.records && Judge(s, q, now) == Applied ==>
      var s' := Deliver(s, q, now).1;
      var a := AccountOf(q.key);
      var c := ChallengeOf(s, q);
      && q.challenge in s.challenges
      && AccountRowOf(s', a) == AccountRowOf(s, a).(status := Approved)
      && (forall b :: b != a ==> AccountRowOf(s', b) == AccountRowOf(s, b))
      && s'.addresses == s.addresses[a := c.address]
      && s'.challenges == s.challenges[q.challenge := c.(used := true)]
      && s'.log == s.log + [Row(s.next + 1, q.id, a, q.challenge)]
      && s'.next == s.next + 2
  {
    JudgeRequirements(s, q, now);
  }

  // REQ-ATTACH-GOOD-UNTIL (stated above).
  lemma GoodUntilRequirements(s: Server, q: Request, now: Time)
    requires q.id !in s.records
    ensures var g := Deliver(s, q, now).1.records[q.id].goodUntil;
      && g == (if q.stamp in s.stamps then SD.Some(s.stamps[q.stamp] + s.allowed) else SD.None)
      && (Judge(s, q, now) == Refused(TooOld) <==> g.Some? && now > g.value)
  {
    DeliverRequirements(s, q, now);
    OrderRequirements(s, q, now);
    var g := GoodUntil(s, q);
    if Judge(s, q, now) == Refused(TooOld) {
      JudgeRequirements(s, q, now);
      assert Fails(s, q, now, TooOld);
    }
  }

  // REQ-ATTACH-ROW-HAS-NO-ADDRESS: the row an applied request writes is the same whatever the
  //   address: two servers that differ only in the address on the challenge write the same log.
  lemma RowRequirements(s: Server, q: Request, now: Time, other: Address)
    requires q.id !in s.records && q.challenge in s.challenges && Judge(s, q, now) == Applied
    requires var t := s.(challenges := s.challenges[q.challenge := s.challenges[q.challenge].(address := other)]);
      Judge(t, q, now) == Applied
    ensures var t := s.(challenges := s.challenges[q.challenge := s.challenges[q.challenge].(address := other)]);
      Deliver(s, q, now).1.log == Deliver(t, q, now).1.log
  {
    JudgeRequirements(s, q, now);
  }

  // ---------------------------------------------------------------------------------------------
  // What every delivery keeps true.

  // The number of rows that name request `id`.
  function RowsFor(log: seq<Row>, id: Id): nat
    decreases |log|
  {
    if |log| == 0 then 0 else RowsFor(log[..|log| - 1], id) + (if log[|log| - 1].request == id then 1 else 0)
  }

  // REQ-ATTACH-ONE-ACCOUNT-PER-ADDRESS: an address is on at most one account.
  // REQ-ATTACH-ONCE: an account leaves guest status at most once: at most one row names it, and an
  //   account a row names is no longer a guest.
  // REQ-ATTACH-LOG-MATCHES: every row names a stored request whose answer is "applied", one row per
  //   request, and every stored request answered "applied" has its row; every row's challenge is
  //   used up; rows and arrivals are numbered below the counter.
  ghost predicate Valid(s: Server) {
    && (forall a, b :: a in s.addresses && b in s.addresses && s.addresses[a] == s.addresses[b] ==> a == b)
    && (forall a :: a in s.addresses ==> AccountRowOf(s, a).status != Guest)
    && (forall i, j :: 0 <= i < j < |s.log| ==> s.log[i].request != s.log[j].request && s.log[i].account != s.log[j].account)
    && (forall i :: 0 <= i < |s.log| ==>
          && s.log[i].request in s.records && s.records[s.log[i].request].answer == Applied
          && AccountRowOf(s, s.log[i].account).status != Guest
          && s.log[i].challenge in s.challenges && s.challenges[s.log[i].challenge].used
          && s.log[i].number < s.next)
    && (forall id :: id in s.records && s.records[id].answer == Applied ==> exists i :: 0 <= i < |s.log| && s.log[i].request == id)
    && (forall id :: id in s.records ==> s.records[id].arrival < s.next)
  }

  lemma DeliverKeepsValid(s: Server, q: Request, now: Time)
    requires Valid(s)
    ensures Valid(Deliver(s, q, now).1)
  {
    DeliverRequirements(s, q, now);
    JudgeRequirements(s, q, now);
    if q.id !in s.records && Judge(s, q, now) == Applied {
      var s' := Deliver(s, q, now).1;
      var a := AccountOf(q.key);
      var n := |s.log|;
      assert s'.log[n] == Row(s.next + 1, q.id, a, q.challenge);
      forall i | 0 <= i < n ensures s'.log[i] == s.log[i] && s.log[i].request != q.id && s.log[i].account != a {
      }
      assert exists i :: 0 <= i < |s'.log| && s'.log[i].request == q.id by { assert s'.log[n].request == q.id; }
      forall id | id in s'.records && s'.records[id].answer == Applied
        ensures exists i :: 0 <= i < |s'.log| && s'.log[i].request == id
      {
        if id != q.id {
          var i :| 0 <= i < |s.log| && s.log[i].request == id;
          assert s'.log[i].request == id;
        }
      }
    }
  }

  // Valid can start: the empty server (no accounts, addresses, challenges, records or rows) is
  // Valid, whatever is blocked, whatever stamps there are and whatever time is allowed. Without
  // this, DeliverKeepsValid would still prove if Valid held of no state at all.
  lemma EmptyIsValid(blocked: set<Address>, stamps: map<Stamp, Time>, allowed: Time, next: nat)
    ensures Valid(Server(map[], map[], blocked, map[], stamps, allowed, map[], [], next))
  {
  }

  // The worked examples' starting server is Valid too.
  lemma BaseIsValid()
    ensures Valid(Base())
  {
  }

  // ---------------------------------------------------------------------------------------------
  // Exclusive changes: two requests that exclude each other.

  // Two requests exclude each other when they come from one account, or name challenges for the
  // same address.
  ghost predicate Excludes(s: Server, q1: Request, q2: Request) {
    || AccountOf(q1.key) == AccountOf(q2.key)
    || (q1.challenge in s.challenges && q2.challenge in s.challenges
        && s.challenges[q1.challenge].address == s.challenges[q2.challenge].address)
  }

  // REQ-ATTACH-EXCLUSIVE: once one of two requests that exclude each other has applied, the other
  //   is refused, whenever it arrives, even if it would have applied on its own.
  lemma ExclusiveAfter(s: Server, q1: Request, q2: Request, t1: Time, t2: Time)
    requires q1.id != q2.id && q1.id !in s.records && q2.id !in s.records
    requires Excludes(s, q1, q2) && Deliver(s, q1, t1).0 == Applied
    ensures Deliver(Deliver(s, q1, t1).1, q2, t2).0.Refused?
  {
    var s1 := Deliver(s, q1, t1).1;
    DeliverRequirements(s, q1, t1);
    DeliverRequirements(s1, q2, t2);
    JudgeRequirements(s1, q2, t2);
    if AccountOf(q1.key) != AccountOf(q2.key) && q2.challenge in s1.challenges {
      var a := AccountOf(q1.key);
      assert s1.addresses[a] == s1.challenges[q2.challenge].address;
    }
  }

  // REQ-ATTACH-EXCLUSIVE, in either order: two requests that exclude each other and would each
  //   apply on their own; whichever is processed first applies and the other is refused.
  lemma ExclusiveRequirements(s: Server, q1: Request, q2: Request, t1: Time, t2: Time)
    requires q1.id != q2.id && q1.id !in s.records && q2.id !in s.records
    requires Excludes(s, q1, q2) && Good(s, q1, t1) && Good(s, q2, t2)
    ensures Deliver(s, q1, t1).0 == Applied && Deliver(Deliver(s, q1, t1).1, q2, t2).0.Refused?
    ensures Deliver(s, q2, t2).0 == Applied && Deliver(Deliver(s, q2, t2).1, q1, t1).0.Refused?
  {
    JudgeRequirements(s, q1, t1);
    JudgeRequirements(s, q2, t2);
    ExclusiveAfter(s, q1, q2, t1, t2);
    ExclusiveAfter(s, q2, q1, t2, t1);
  }

  // ---------------------------------------------------------------------------------------------
  // Faults: a crash between the proof and writing the decision, then the request again.

  // One attempt to deliver the request. A crashed attempt rolled its transaction back, so the server
  // is as it was; the device got no reply and sends the same record again.
  datatype Attempt = Attempt(now: Time, crashed: bool)

  function Run(s: Server, q: Request, attempts: seq<Attempt>): Server
    decreases |attempts|
  {
    if |attempts| == 0 then s
    else Run(if attempts[0].crashed then s else Deliver(s, q, attempts[0].now).1, q, attempts[1..])
  }

  lemma RunHeld(s: Server, q: Request, attempts: seq<Attempt>)
    requires q.id in s.records
    ensures Run(s, q, attempts) == s
    decreases |attempts|
  {
    if |attempts| > 0 { RunHeld(s, q, attempts[1..]); }
  }

  // Any run of crashes and repeats is the same as no delivery, or one delivery at some time.
  lemma RunIsOneDelivery(s: Server, q: Request, attempts: seq<Attempt>)
    ensures Run(s, q, attempts) == s || exists t :: Run(s, q, attempts) == Deliver(s, q, t).1
    decreases |attempts|
  {
    if |attempts| > 0 {
      if attempts[0].crashed {
        RunIsOneDelivery(s, q, attempts[1..]);
      } else {
        var s1 := Deliver(s, q, attempts[0].now).1;
        DeliverRequirements(s, q, attempts[0].now);
        assert q.id in s1.records;
        RunHeld(s1, q, attempts[1..]);
      }
    }
  }

  lemma RowsForAppend(log: seq<Row>, r: Row, id: Id)
    ensures RowsFor(log + [r], id) == RowsFor(log, id) + (if r.request == id then 1 else 0)
  {
    assert (log + [r])[..|log|] == log;
  }

  lemma RowsForNone(log: seq<Row>, id: Id)
    requires forall i :: 0 <= i < |log| ==> log[i].request != id
    ensures RowsFor(log, id) == 0
    decreases |log|
  {
    if |log| > 0 { RowsForNone(log[..|log| - 1], id); }
  }

  // REQ-ATTACH-FAULTS: whatever crashes and repeats a request meets, at most one row ever names it.
  //   A crash after the proof and before the decision, then the same record again, while the request
  //   is still good: it applies, once.
  lemma FaultRequirements(s: Server, q: Request, attempts: seq<Attempt>, t1: Time, t2: Time, t3: Time)
    requires Valid(s) && q.id !in s.records
    ensures RowsFor(Run(s, q, attempts).log, q.id) <= 1
    ensures Good(s, q, t2) ==>
      RowsFor(Run(s, q, [Attempt(t1, true), Attempt(t2, false), Attempt(t3, false)]).log, q.id) == 1
  {
    RowsForNone(s.log, q.id);
    RunIsOneDelivery(s, q, attempts);
    if Run(s, q, attempts) != s {
      var t :| Run(s, q, attempts) == Deliver(s, q, t).1;
      OneDeliveryRows(s, q, t);
    }
    if Good(s, q, t2) {
      var s2 := Deliver(s, q, t2).1;
      JudgeRequirements(s, q, t2);
      DeliverRequirements(s, q, t2);
      RunHeld(s2, q, [Attempt(t3, false)]);
      assert Run(s, q, [Attempt(t1, true), Attempt(t2, false), Attempt(t3, false)]) == s2;
      RowsForAppend(s.log, Row(s.next + 1, q.id, AccountOf(q.key), q.challenge), q.id);
    }
  }

  lemma OneDeliveryRows(s: Server, q: Request, t: Time)
    requires q.id !in s.records && RowsFor(s.log, q.id) == 0
    ensures RowsFor(Deliver(s, q, t).1.log, q.id) <= 1
  {
    DeliverRequirements(s, q, t);
    if Judge(s, q, t) == Applied {
      RowsForAppend(s.log, Row(s.next + 1, q.id, AccountOf(q.key), q.challenge), q.id);
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Worked examples.
  //
  // The server: stamp 7's turn ends at 20 and a request is allowed 10 more (good until 30). Guests
  // 1 and 2 have each proven a challenge (10 and 20) for address 100, good until 40. Guest 3 is
  // suspended and has proven challenge 30 for address 300. Address 900 is blocked.

  function Base(): Server {
    Server(map[3 := AccountRow(Guest, true)], map[], {900},
           map[10 := Challenge(1, 100, true, 40, false), 20 := Challenge(2, 100, true, 40, false),
               30 := Challenge(3, 300, true, 40, false)],
           map[7 := 20], 10, map[], [], 1)
  }

  // Guest 1 attaches address 100 at time 30, exactly at its good-until time: applied. The same
  // record again gives the same answer and changes nothing. Guest 2's request for the same address
  // is refused; so is guest 1's second request, a new record.
  //   record 1  guest 1, challenge 10, at 30  -> applied: account 1 approved, row (2, 1, 1, 10)
  //   record 1  again, at 99                  -> applied, nothing changes
  //   record 2  guest 2, challenge 20, at 31  -> refused: too old (the stamp comes first)
  //   record 3  guest 2, challenge 20, at 30  -> refused: address on another account
  //   record 4  guest 1, challenge 10, at 30  -> refused: not a guest
  lemma ExampleUpgrade()
    ensures var s0 := Base();
      var (a1, s1) := Deliver(s0, Request(1, 1, 7, 10), 30);
      var (a1', s1') := Deliver(s1, Request(1, 1, 7, 10), 99);
      var (a2, s2) := Deliver(s1, Request(2, 2, 7, 20), 31);
      var (a3, s3) := Deliver(s2, Request(3, 2, 7, 20), 30);
      var (a4, s4) := Deliver(s3, Request(4, 1, 7, 10), 30);
      && a1 == Applied && s1.log == [Row(2, 1, 1, 10)] && s1.addresses == map[1 := 100]
      && s1.accounts[1] == AccountRow(Approved, false) && s1.challenges[10].used
      && a1' == Applied && s1' == s1
      && a2 == Refused(TooOld) && s2.log == s1.log && s2.challenges == s1.challenges
      && a3 == Refused(AddressTaken) && !s3.challenges[20].used
      && a4 == Refused(NotGuest) && s4.log == s1.log && s4.addresses == s1.addresses
  {
    var s0 := Base();
    var q1 := Request(1, 1, 7, 10);
    assert Good(s0, q1, 30);
    JudgeRequirements(s0, q1, 30);
    DeliverRequirements(s0, q1, 30);
    var s1 := Deliver(s0, q1, 30).1;
    assert 100 in s1.addresses.Values by { assert s1.addresses[1] == 100; }
    OrderRequirements(s1, Request(2, 2, 7, 20), 31);
    var s2 := Deliver(s1, Request(2, 2, 7, 20), 31).1;
    assert 100 in s2.addresses.Values by { assert s2.addresses[1] == 100; }
    OrderRequirements(s2, Request(3, 2, 7, 20), 30);
    var s3 := Deliver(s2, Request(3, 2, 7, 20), 30).1;
    OrderRequirements(s3, Request(4, 1, 7, 10), 30);
  }

  // The order, one reason at a time, from the base server (all at time 30 unless stated):
  //   guest 3 (suspended), unknown stamp 8          -> unknown stamp, before suspended
  //   guest 3, at 31                                -> too old, before suspended
  //   guest 3, challenge 99 (none)                  -> suspended, before the challenge
  //   guest 4, challenge 99                         -> no such challenge
  //   guest 4, challenge 10 (issued to key 1)       -> another key
  //   guest 1, challenge 10, at 41 (proof ended 40) -> expired
  //   guest 5, challenge 50 for blocked address 900 -> blocked
  lemma ExampleOrder()
    ensures Judge(Base(), Request(1, 3, 8, 30), 30) == Refused(UnknownStamp)
    ensures Judge(Base(), Request(1, 3, 7, 30), 31) == Refused(TooOld)
    ensures Judge(Base(), Request(1, 3, 7, 99), 30) == Refused(Suspended)
    ensures Judge(Base(), Request(1, 4, 7, 99), 30) == Refused(NoChallenge)
    ensures Judge(Base(), Request(1, 4, 7, 10), 30) == Refused(AnotherKey)
    ensures Judge(Base(), Request(1, 1, 7, 10), 30) == Applied
    ensures Judge(Base().(stamps := map[7 := 40]), Request(1, 1, 7, 10), 40) == Applied
    ensures Judge(Base().(stamps := map[7 := 40]), Request(1, 1, 7, 10), 41) == Refused(Expired)
    ensures var s := Base().(challenges := Base().challenges[50 := Challenge(5, 900, true, 40, false)]);
      Judge(s, Request(1, 5, 7, 50), 30) == Refused(Blocked)
    ensures var s := Base().(challenges := Base().challenges[60 := Challenge(6, 600, false, 40, false)]);
      Judge(s, Request(1, 6, 7, 60), 30) == Refused(NotProven)
  {
    OrderRequirements(Base(), Request(1, 3, 8, 30), 30);
    OrderRequirements(Base(), Request(1, 3, 7, 30), 31);
    OrderRequirements(Base(), Request(1, 3, 7, 99), 30);
    OrderRequirements(Base(), Request(1, 4, 7, 99), 30);
    OrderRequirements(Base(), Request(1, 4, 7, 10), 30);
    OrderRequirements(Base(), Request(1, 1, 7, 10), 30);
    JudgeRequirements(Base(), Request(1, 1, 7, 10), 30);
    var b := Base().(stamps := map[7 := 40]);
    JudgeRequirements(b, Request(1, 1, 7, 10), 40);
    OrderRequirements(b, Request(1, 1, 7, 10), 41);
    var s := Base().(challenges := Base().challenges[50 := Challenge(5, 900, true, 40, false)]);
    OrderRequirements(s, Request(1, 5, 7, 50), 30);
    var s' := Base().(challenges := Base().challenges[60 := Challenge(6, 600, false, 40, false)]);
    OrderRequirements(s', Request(1, 6, 7, 60), 30);
  }

  // An account that is part of another (it joined) is refused, and a crash then a repeat applies
  // once:
  //   guest 1 has joined account 2                  -> not a guest
  //   guest 1: crash at 25, the same record at 26, and again at 27 -> one row
  lemma ExampleJoinedAndCrash()
    ensures Judge(Base().(accounts := map[1 := AccountRow(PartOf(2), false)]), Request(1, 1, 7, 10), 30) == Refused(NotGuest)
    ensures Run(Base(), Request(1, 1, 7, 10), [Attempt(25, true), Attempt(26, false), Attempt(27, false)]).log == [Row(2, 1, 1, 10)]
  {
    OrderRequirements(Base().(accounts := map[1 := AccountRow(PartOf(2), false)]), Request(1, 1, 7, 10), 30);
    var q := Request(1, 1, 7, 10);
    JudgeRequirements(Base(), q, 26);
    DeliverRequirements(Base(), q, 26);
    RunHeld(Deliver(Base(), q, 26).1, q, [Attempt(27, false)]);
  }
}
