// The journal's sync decisions (DESIGN-primitives.md, section 5): which held records a sync cycle
// sends, and how the server's reply changes the journal. Pure functions, as the core will hold them
// (section 14: "Journal and sync decisions ... the core only decides").
//
// Agreed scope, matching requirements/tla/Journal.tla:
//   - A record is Held or Acknowledged with the answer the server gave. There is no "malformed"
//     answer and no stuck state, because a device never holds a record the server would call
//     malformed for good: commit verifies its own output (4.5), intake parses what it takes in
//     from other phones with the same core as the server, and the server answers "retry later"
//     for bytes it cannot decode or verify. Such a record stays held and is sent again, so it
//     recovers once a fix is deployed.
//   - A record's kind matters in two ways. To sending, only whether it is a temporary score
//     (5, Backlogs; J7). To acknowledging, which answers the server gives that kind (7, Answers).
//   - Out: cancel and "has left the device" (5.3), parcel splitting (P1), byte sizes, backoff.
//
// Pattern (see Example.dfy): named requirements, a consistency witness, and every operation
// defined for every valid journal (coverage) and keeping every requirement (preservation).

module SyncDecisions {
  type Id = nat

  // What the sync decisions need to know about a record: a temporary score, a request (8.3), one
  // signature on a grant (8.3, Grants), anything else (a result, a match, a player...), or a kind
  // this app does not know: a record taken in from a newer app, which a carrier need not
  // understand (P5). Kinds are never removed (13, process 10), so an app knows every older kind.
  datatype Kind = Score | Request | Grant | Player | Other | Unknown

  // An answer the server stores with a record and gives again on every repeat (7, Answers):
  // `held` (Holds), `applied`, or `refused` with a reason code, which is kept with the record too.
  type Reason = nat

  datatype Answer = Holds | Applied | Refused(reason: Reason)

  // REQ-ANSWER-FITS-KIND (7, Answers table; 8.3): which answers the server gives which kind.
  //   - A request is applied or refused. It is never just "held".
  //   - A signature on a grant is held, or refused when it arrives too old.
  //   - Everything else is held. A score or a result is never applied and never refused.
  //   - A kind this app does not know takes any answer: the server knows the kind and judges it by
  //     that, so whatever it answers is right, and the record is never resent for ever.
  predicate Fits(kind: Kind, a: Answer) {
    match kind
    case Request => a.Applied? || a.Refused?
    case Grant => a.Holds? || a.Refused?
    case Score => a.Holds?
    case Player => a.Holds?
    case Other => a.Holds?
    case Unknown => true
  }

  // One record's answer in a reply (6.3). RetryLater stores nothing on the server (7): a later
  // delivery of the same record is judged afresh.
  datatype ReplyAnswer = Answered(answer: Answer) | RetryLater

  // Held: the server has not said it holds the record. Acknowledged: it has, with this answer.
  // AcknowledgedNoAnswer: it has, but gave an answer the record's kind never gets, so the answer is
  // not kept and views show the record as unconfirmed (5, states table and Backlogs).
  datatype State = Held | Acknowledged(answer: Answer) | AcknowledgedNoAnswer

  datatype Entry = Entry(id: Id, kind: Kind, state: State)

  // In the order the records entered the journal: the index is the journal's counter (5.4).
  type Journal = seq<Entry>

  // The parcels reply: one answer per record of the parcel, by record id, in the parcel's order.
  type Reply = seq<(Id, ReplyAnswer)>

  datatype Option<T> = None | Some(value: T)

  // ---------------------------------------------------------------------------------------------
  // Requirements on the journal

  // REQ-UNIQUE: no two entries have the same record id. The journal is keyed by record id (5.4),
  // and every record has its own random value, so the same action twice is two ids (D22).
  ghost predicate UniqueIds(j: Journal) {
    forall a, b :: 0 <= a < |j| && 0 <= b < |j| && a != b ==> j[a].id != j[b].id
  }

  // REQ-KEPT-ANSWER-FITS: the answer kept with an acknowledged record is one the server gives its
  // kind, so a view never shows a temporary score as "applied" or a request as merely "held".
  ghost predicate AnswersFit(j: Journal) {
    forall i :: 0 <= i < |j| && j[i].state.Acknowledged? ==> Fits(j[i].kind, j[i].state.answer)
  }

  ghost predicate Valid(j: Journal) { UniqueIds(j) && AnswersFit(j) }

  predicate IsHeld(e: Entry) { e.state.Held? }

  predicate IsScore(e: Entry) { e.kind.Score? }

  function Ids(j: Journal): set<Id> { set e | e in j :: e.id }

  // ---------------------------------------------------------------------------------------------
  // Commit (5.3): append one held record at the end. Returns only once it is in the journal (J3).

  function Commit(j: Journal, id: Id, kind: Kind): Journal
    requires Valid(j)
    requires id !in Ids(j)
    ensures Valid(Commit(j, id, kind))
    // REQ-COMMIT-APPENDS: what was there is unchanged and in the same order (J4, J7), and the new
    // record is the last entry, held (J3).
    ensures Commit(j, id, kind) == j + [Entry(id, kind, Held)]
  {
    var j' := j + [Entry(id, kind, Held)];
    assert forall a :: 0 <= a < |j| ==> j'[a] == j[a] && j[a] in j;
    j'
  }

  // ---------------------------------------------------------------------------------------------
  // NextBatch (5, Backlogs; J7): everything but temporary scores first, in journal order, then
  // temporary scores in journal order, at most `limit` records a cycle.

  // REQ-SEND-ORDER: entry a must leave no later than entry b. A record that is not a temporary
  // score goes before every temporary score; otherwise records go in journal order. Requests,
  // grant signatures and the rest are not told apart here: they keep journal order among
  // themselves, which is what lets a request follow the records it depends on (J7).
  ghost predicate SendsBefore(j: Journal, a: nat, b: nat)
    requires a < |j| && b < |j|
  {
    (!IsScore(j[a]) && IsScore(j[b])) || (IsScore(j[a]) == IsScore(j[b]) && a < b)
  }

  // The held entries that are temporary scores (`score`) or that are not, at index `from` or
  // later, in journal order.
  function HeldOf(j: Journal, score: bool, from: nat): seq<nat>
    requires from <= |j|
    decreases |j| - from
  {
    if from == |j| then []
    else (if IsHeld(j[from]) && IsScore(j[from]) == score then [from] else []) + HeldOf(j, score, from + 1)
  }

  function SendOrder(j: Journal): seq<nat> {
    HeldOf(j, false, 0) + HeldOf(j, true, 0)
  }

  function Min(a: nat, b: nat): nat { if a < b then a else b }

  // The batch as journal indices. NextBatch gives their record ids.
  function BatchIndices(j: Journal, limit: nat): seq<nat> {
    var order := SendOrder(j);
    order[..Min(limit, |order|)]
  }

  function NextBatch(j: Journal, limit: nat): seq<Id>
    requires Valid(j)
  {
    var b := BatchIndices(j, limit);
    HeldOfIsHeld(j, false, 0);
    HeldOfIsHeld(j, true, 0);
    seq(|b|, p requires 0 <= p < |b| => j[b[p]].id)
  }

  ghost function HeldCount(j: Journal): nat { |set a | 0 <= a < |j| && IsHeld(j[a])| }

  // REQ-BATCH-HELD: a cycle sends only held records (an acknowledged one is never resent).
  // REQ-BATCH-LIMIT: at most `limit` of them.
  // REQ-BATCH-FULL: as many as the limit allows: a cycle never leaves a held record behind for no
  //   reason, so a backlog drains (5.5, Backlog).
  // REQ-BATCH-NO-OVERTAKING (J7): if a record is sent, every held record that sends before it is
  //   in the same batch, earlier.
  // REQ-BATCH-ONCE: no record is in a batch twice.
  // REQ-BATCH-IDS: NextBatch is exactly those records' ids, in that order, so every requirement
  //   above holds of what the cycle sends.
  lemma NextBatchRequirements(j: Journal, limit: nat)
    requires Valid(j)
    ensures var b := BatchIndices(j, limit);
      && |NextBatch(j, limit)| == |b|
      && (forall p :: 0 <= p < |b| ==> b[p] < |j| && NextBatch(j, limit)[p] == j[b[p]].id)
      && (forall p :: 0 <= p < |b| ==> b[p] < |j| && IsHeld(j[b[p]]))
      && |b| <= limit
      && |b| == Min(limit, HeldCount(j))
      && (forall p, a :: 0 <= p < |b| && 0 <= a < |j| && a != b[p] && IsHeld(j[a])
            && SendsBefore(j, a, b[p])
            ==> exists q :: 0 <= q < p && b[q] == a)
      && (forall p, q :: 0 <= p < q < |b| ==> b[p] != b[q])
      && (forall p, q :: 0 <= p < q < |b| ==> NextBatch(j, limit)[p] != NextBatch(j, limit)[q])
  {
    var others := HeldOf(j, false, 0);
    var scores := HeldOf(j, true, 0);
    var order := SendOrder(j);
    var b := BatchIndices(j, limit);
    HeldOfIsHeld(j, false, 0);
    HeldOfIsHeld(j, true, 0);
    HeldOfIncreasing(j, false, 0);
    HeldOfIncreasing(j, true, 0);
    HeldOfComplete(j, false, 0);
    HeldOfComplete(j, true, 0);
    SendOrderIsAllHeld(j);
    BatchNoOvertaking(j, limit);

    assert forall p, q :: 0 <= p < q < |b| ==> b[p] != b[q] by {
      forall p, q | 0 <= p < q < |b| ensures b[p] != b[q] {
        OrderDistinct(j, p, q);
      }
    }
    var ids := NextBatch(j, limit);
    forall p, q | 0 <= p < q < |b| ensures ids[p] != ids[q] {
      OrderDistinct(j, p, q);
    }
  }

  // REQ-BATCH-NO-OVERTAKING on its own, so the proof above stays small.
  lemma BatchNoOvertaking(j: Journal, limit: nat)
    requires Valid(j)
    ensures var b := BatchIndices(j, limit);
      && (forall p :: 0 <= p < |b| ==> b[p] < |j|)
      && (forall p, a :: 0 <= p < |b| && 0 <= a < |j| && a != b[p] && IsHeld(j[a])
            && SendsBefore(j, a, b[p])
            ==> exists q :: 0 <= q < p && b[q] == a)
  {
    var others := HeldOf(j, false, 0);
    var scores := HeldOf(j, true, 0);
    var order := SendOrder(j);
    var b := BatchIndices(j, limit);
    HeldOfIsHeld(j, false, 0);
    HeldOfIsHeld(j, true, 0);
    HeldOfIncreasing(j, false, 0);
    HeldOfIncreasing(j, true, 0);
    HeldOfComplete(j, false, 0);
    HeldOfComplete(j, true, 0);
    SendOrderIsAllHeld(j);

    forall p, a | 0 <= p < |b| && 0 <= a < |j| && a != b[p] && IsHeld(j[a]) && SendsBefore(j, a, b[p])
      ensures exists q :: 0 <= q < p && b[q] == a
    {
      var x := b[p];
      if !IsScore(j[a]) {
        var qa :| 0 <= qa < |others| && others[qa] == a;
        if !IsScore(j[x]) {
          var px :| 0 <= px < |others| && others[px] == x;
          assert order[px] == x;
          OrderedIndexUnique(order, p, px, others, scores);
          IncreasingIndexOrder(others, qa, px);
          assert order[qa] == a;
        } else {
          assert p >= |others| by { if p < |others| { assert !IsScore(j[order[p]]); } }
          assert order[qa] == a;
        }
        assert b[qa] == a;
      } else {
        assert IsScore(j[x]) && a < x;
        var qa :| 0 <= qa < |scores| && scores[qa] == a;
        assert p >= |others| by { if p < |others| { assert !IsScore(j[order[p]]); } }
        var px := p - |others|;
        assert scores[px] == x;
        IncreasingIndexOrder(scores, qa, px);
        assert order[|others| + qa] == a;
        assert b[|others| + qa] == a;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // ApplyReply (5; 7, Answers): mark the records the server acknowledged.

  // An answer acknowledges a record with that answer only if it is one the server gives the
  // record's kind (REQ-ANSWER-FITS-KIND). An answer that does not fit (a "misfit") is a fault at
  // the server, but the server has still said it holds the record (5, Backlogs). So a held record
  // with no fitting answer and at least one misfit becomes AcknowledgedNoAnswer: it is not sent
  // again (its stored answer would be the same every time, and a record that can never be
  // acknowledged would take a place in every cycle), and it goes on the list of records whose
  // answer could not be used (UnusableIds). A new epoch returns it to held.
  predicate Acknowledges(ra: ReplyAnswer, kind: Kind) { ra.Answered? && Fits(kind, ra.answer) }

  // The first acknowledging answer the reply gives for `id`. Any acknowledgement naming a record's
  // id acknowledges it (J4). A reply that names one id twice with two different answers is not
  // something the server sends (L3); if it ever did, the first wins, so the operation stays defined.
  function FirstAck(reply: Reply, id: Id, kind: Kind): Option<Answer>
    ensures FirstAck(reply, id, kind).Some? ==> Fits(kind, FirstAck(reply, id, kind).value)
  {
    if |reply| == 0 then None
    else if reply[0].0 == id && Acknowledges(reply[0].1, kind) then Some(reply[0].1.answer)
    else FirstAck(reply[1..], id, kind)
  }

  predicate Misfits(ra: ReplyAnswer, kind: Kind) { ra.Answered? && !Fits(kind, ra.answer) }

  // Whether the reply gives the record `id` of kind `kind` an answer its kind never gets.
  function HasMisfit(reply: Reply, id: Id, kind: Kind): bool {
    if |reply| == 0 then false
    else (reply[0].0 == id && Misfits(reply[0].1, kind)) || HasMisfit(reply[1..], id, kind)
  }

  function ApplyOne(e: Entry, reply: Reply): Entry {
    if IsHeld(e) then
      match FirstAck(reply, e.id, e.kind)
      case Some(a) => e.(state := Acknowledged(a))
      case None => if HasMisfit(reply, e.id, e.kind) then e.(state := AcknowledgedNoAnswer) else e
    else e
  }

  function ApplyReply(j: Journal, reply: Reply): Journal {
    seq(|j|, i requires 0 <= i < |j| => ApplyOne(j[i], reply))
  }

  // The records this reply gave an answer their kind never gets, among those it could change (the
  // held ones), in journal order: the device adds them to its list of answers it could not use,
  // so the fault can be reported (5, Backlogs). A record acknowledged by a fitting answer is listed
  // too if the same reply also gave it a misfit.
  function UnusableIds(j: Journal, reply: Reply): seq<Id> {
    if |j| == 0 then []
    else (if IsHeld(j[0]) && HasMisfit(reply, j[0].id, j[0].kind) then [j[0].id] else [])
         + UnusableIds(j[1..], reply)
  }

  ghost predicate Names(reply: Reply, id: Id) { exists p :: 0 <= p < |reply| && reply[p].0 == id }

  // The reply gives the record `id` of kind `kind` a misfit somewhere. Stated over the reply alone.
  ghost predicate SomeMisfit(reply: Reply, id: Id, kind: Kind) {
    exists p :: 0 <= p < |reply| && reply[p].0 == id && Misfits(reply[p].1, kind)
  }

  // The reply's first answer for the record `id` of kind `kind` is at position p: p acknowledges
  // it, and no entry before p that names it does. Stated over the reply alone, not over FirstAck.
  ghost predicate FirstAnswerAt(reply: Reply, id: Id, kind: Kind, p: nat) {
    && p < |reply| && reply[p].0 == id && Acknowledges(reply[p].1, kind)
    && forall q :: 0 <= q < p && reply[q].0 == id ==> !Acknowledges(reply[q].1, kind)
  }

  // No entry of the reply acknowledges the record: every entry that names it says retry_later, or
  // gives an answer that does not fit its kind (true too when none names it).
  ghost predicate NoAnswer(reply: Reply, id: Id, kind: Kind) {
    forall p :: 0 <= p < |reply| && reply[p].0 == id ==> !Acknowledges(reply[p].1, kind)
  }

  // REQ-APPLY-KEEPS-ORDER: same records, same kinds, same order (J4, J7).
  // REQ-APPLY-KEEPS-VALID: ids stay unique and every kept answer still fits its record's kind.
  // REQ-APPLY-ONLY-NAMED (J4): an entry changes only if the reply names its id.
  // REQ-APPLY-ACK (5, states table): a held record the reply answers becomes Acknowledged, keeping
  //   the first answer the reply gives it that fits its kind.
  // REQ-APPLY-MISFIT (5, Backlogs): a held record the reply gives no fitting answer but at least
  //   one answer its kind never gets becomes acknowledged with no answer kept.
  // REQ-APPLY-RETRY: a held record the reply names only with retry_later, or not at all, stays held.
  // REQ-APPLY-FINAL (J4, D22): a record that is no longer held never changes again: not back to
  //   held, and its answer is never rewritten or added, so a stale reply from an overlapping cycle
  //   (5.4) does nothing.
  // REQ-APPLY-UNUSABLE: UnusableIds is exactly the held records the reply gives a misfit, in
  //   journal order.
  lemma ApplyReplyRequirements(j: Journal, reply: Reply)
    requires Valid(j)
    ensures var j' := ApplyReply(j, reply);
      && Valid(j')
      && |j'| == |j|
      && (forall i :: 0 <= i < |j| ==> j'[i].id == j[i].id && j'[i].kind == j[i].kind)
      && (forall i :: 0 <= i < |j| && j'[i] != j[i] ==> Names(reply, j[i].id))
      && (forall i, p :: 0 <= i < |j| && 0 <= p && IsHeld(j[i])
            && FirstAnswerAt(reply, j[i].id, j[i].kind, p)
            ==> j'[i] == j[i].(state := Acknowledged(reply[p].1.answer)))
      && (forall i :: 0 <= i < |j| && IsHeld(j[i]) && NoAnswer(reply, j[i].id, j[i].kind)
            && SomeMisfit(reply, j[i].id, j[i].kind)
            ==> j'[i] == j[i].(state := AcknowledgedNoAnswer))
      && (forall i :: 0 <= i < |j| && IsHeld(j[i]) && NoAnswer(reply, j[i].id, j[i].kind)
            && !SomeMisfit(reply, j[i].id, j[i].kind)
            ==> j'[i] == j[i])
      && (forall i :: 0 <= i < |j| && !IsHeld(j[i]) ==> j'[i] == j[i])
  {
    var j' := ApplyReply(j, reply);
    forall i | 0 <= i < |j| ensures HasMisfit(reply, j[i].id, j[i].kind) == SomeMisfit(reply, j[i].id, j[i].kind) {
      HasMisfitMeans(reply, j[i].id, j[i].kind);
    }
    forall i | 0 <= i < |j| && j'[i] != j[i] ensures Names(reply, j[i].id) {
      FirstAckNames(reply, j[i].id, j[i].kind);
      if FirstAck(reply, j[i].id, j[i].kind).None? {
        var p :| 0 <= p < |reply| && reply[p].0 == j[i].id && Misfits(reply[p].1, j[i].kind);
      }
    }
    forall i, p | 0 <= i < |j| && 0 <= p && IsHeld(j[i])
      && FirstAnswerAt(reply, j[i].id, j[i].kind, p)
      ensures j'[i] == j[i].(state := Acknowledged(reply[p].1.answer))
    {
      FirstAckAt(reply, j[i].id, j[i].kind, p);
    }
    forall i | 0 <= i < |j| && NoAnswer(reply, j[i].id, j[i].kind)
      ensures FirstAck(reply, j[i].id, j[i].kind).None?
    {
      FirstAckNoneWhenNoAnswer(reply, j[i].id, j[i].kind);
    }
  }

  // REQ-APPLY-IDEMPOTENT (the device's half of L3): the same reply applied twice, as when two
  // overlapping cycles get the same answers, changes nothing more than applying it once.
  lemma ApplyReplyIdempotent(j: Journal, reply: Reply)
    ensures ApplyReply(ApplyReply(j, reply), reply) == ApplyReply(j, reply)
  {}

  // Replies agree when every answer either gives a record is the same, which the server always
  // does: a repeat gets the answer stored the first time (L3). Nothing is assumed about
  // retry_later, which the server may say one time and not the next.
  ghost predicate Agree(r1: Reply, r2: Reply) {
    forall p, q ::
      (0 <= p < |r1| && 0 <= q < |r2| && r1[p].0 == r2[q].0 && r1[p].1.Answered? && r2[q].1.Answered?)
      ==> r1[p].1 == r2[q].1
  }

  // REQ-APPLY-ANY-ORDER (5.4, overlapping cycles): two cycles' replies give the same journal
  // whichever is applied first.
  lemma ApplyReplyCommutes(j: Journal, r1: Reply, r2: Reply)
    requires Agree(r1, r2)
    ensures ApplyReply(ApplyReply(j, r1), r2) == ApplyReply(ApplyReply(j, r2), r1)
  {
    forall id, kind | FirstAck(r1, id, kind).Some? && FirstAck(r2, id, kind).Some?
      ensures FirstAck(r1, id, kind) == FirstAck(r2, id, kind)
    {
      var p := FirstAckFrom(r1, id, kind);
      var q := FirstAckFrom(r2, id, kind);
    }
    // Agreeing replies never give one record a fitting answer in one and a misfit in the other.
    forall id, kind | FirstAck(r1, id, kind).Some? && HasMisfit(r2, id, kind) ensures false {
      var p := FirstAckFrom(r1, id, kind);
      HasMisfitMeans(r2, id, kind);
      var q :| 0 <= q < |r2| && r2[q].0 == id && Misfits(r2[q].1, kind);
    }
    forall id, kind | FirstAck(r2, id, kind).Some? && HasMisfit(r1, id, kind) ensures false {
      var p := FirstAckFrom(r2, id, kind);
      HasMisfitMeans(r1, id, kind);
      var q :| 0 <= q < |r1| && r1[q].0 == id && Misfits(r1[q].1, kind);
    }
  }

  // REQ-APPLY-UNUSABLE, proven: the list names exactly the held records given a misfit.
  lemma UnusableIdsRequirements(j: Journal, reply: Reply)
    ensures forall id :: id in UnusableIds(j, reply) <==>
      exists i :: 0 <= i < |j| && j[i].id == id && IsHeld(j[i]) && SomeMisfit(reply, j[i].id, j[i].kind)
    decreases |j|
  {
    if |j| > 0 {
      UnusableIdsRequirements(j[1..], reply);
      HasMisfitMeans(reply, j[0].id, j[0].kind);
      forall id ensures id in UnusableIds(j, reply) <==>
        exists i :: 0 <= i < |j| && j[i].id == id && IsHeld(j[i]) && SomeMisfit(reply, j[i].id, j[i].kind)
      {
        if id in UnusableIds(j[1..], reply) {
          var i :| 0 <= i < |j[1..]| && j[1..][i].id == id && IsHeld(j[1..][i]) && SomeMisfit(reply, j[1..][i].id, j[1..][i].kind);
          assert j[i + 1] == j[1..][i];
        }
        if exists i :: 0 <= i < |j| && j[i].id == id && IsHeld(j[i]) && SomeMisfit(reply, j[i].id, j[i].kind) {
          var i :| 0 <= i < |j| && j[i].id == id && IsHeld(j[i]) && SomeMisfit(reply, j[i].id, j[i].kind);
          if i > 0 { assert j[1..][i - 1] == j[i]; }
        }
      }
    }
  }

  // Every two ids of `u` sit in the journal in the order `u` gives them.
  ghost predicate InJournalOrder(j: Journal, u: seq<Id>) {
    forall a, b :: 0 <= a < b < |u| ==> OrderedPair(j, u, a, b)
  }

  ghost predicate OrderedPair(j: Journal, u: seq<Id>, a: int, b: int)
    requires 0 <= a < b < |u|
  {
    exists x, y :: 0 <= x < y < |j| && j[x].id == u[a] && j[y].id == u[b]
  }

  ghost predicate NoRepeats(u: seq<Id>) { forall a, b :: 0 <= a < b < |u| ==> u[a] != u[b] }

  // REQ-APPLY-UNUSABLE-ORDER: in a journal with unique ids, the list names each record once, in
  //   journal order.
  lemma UnusableIdsOrder(j: Journal, reply: Reply)
    requires UniqueIds(j)
    ensures InJournalOrder(j, UnusableIds(j, reply))
    ensures NoRepeats(UnusableIds(j, reply))
    decreases |j|
  {
    var u := UnusableIds(j, reply);
    if |j| > 0 {
      var t := UnusableIds(j[1..], reply);
      assert UniqueIds(j[1..]) by {
        forall a, b | 0 <= a < |j[1..]| && 0 <= b < |j[1..]| && a != b ensures j[1..][a].id != j[1..][b].id {
          assert j[1..][a] == j[a + 1] && j[1..][b] == j[b + 1];
        }
      }
      UnusableIdsOrder(j[1..], reply);
      UnusableIdsRequirements(j[1..], reply);
      var h := if IsHeld(j[0]) && HasMisfit(reply, j[0].id, j[0].kind) then [j[0].id] else [];
      assert u == h + t;
      forall a, b | 0 <= a < b < |u|
        ensures OrderedPair(j, u, a, b)
      {
        assert u[b] == t[b - |h|];
        if a < |h| {
          assert t[b - |h|] in t;
          var y :| 0 <= y < |j[1..]| && j[1..][y].id == t[b - |h|]
                   && IsHeld(j[1..][y]) && SomeMisfit(reply, j[1..][y].id, j[1..][y].kind);
          assert j[y + 1] == j[1..][y];
          assert u[a] == j[0].id;
          assert 0 <= 0 < y + 1 < |j| && j[0].id == u[a] && j[y + 1].id == u[b];
        } else {
          assert u[a] == t[a - |h|];
          assert OrderedPair(j[1..], t, a - |h|, b - |h|);
          var x, y :| 0 <= x < y < |j[1..]| && j[1..][x].id == t[a - |h|] && j[1..][y].id == t[b - |h|];
          assert j[x + 1] == j[1..][x] && j[y + 1] == j[1..][y];
          assert 0 <= x + 1 < y + 1 < |j| && j[x + 1].id == u[a] && j[y + 1].id == u[b];
        }
      }
      assert InJournalOrder(j, u);
    } else {
      assert u == [];
    }
    assert InJournalOrder(j, u);
    forall a, b | 0 <= a < b < |u| ensures u[a] != u[b] {
      assert OrderedPair(j, u, a, b);
      var x, y :| 0 <= x < y < |j| && j[x].id == u[a] && j[y].id == u[b];
    }
  }

  // ---------------------------------------------------------------------------------------------
  // A new epoch (5, A new epoch; 7.4, Honest limits): after the server lost records it had
  // acknowledged, it announces a higher epoch, and the device offers again every record it kept.
  // The device keeps the highest epoch it has seen next to its journal. Within one epoch, Commit,
  // NextBatch and ApplyReply above are unchanged, and so is every requirement they keep.

  type Epoch = nat

  // Every record back to held, in its place, its stored answer dropped.
  function NewEpoch(j: Journal): Journal {
    seq(|j|, i requires 0 <= i < |j| => j[i].(state := Held))
  }

  // Learning the server's epoch from a pull: a higher one starts a new epoch, any other changes
  // nothing.
  function SeeEpoch(e: Epoch, j: Journal, seen: Epoch): (Epoch, Journal) {
    if seen > e then (seen, NewEpoch(j)) else (e, j)
  }

  // A parcels reply, which carries the epoch it was answered in. A reply from a lower epoch comes
  // from a cycle that overlapped the change and is ignored whole; a higher one starts the new epoch
  // first, then its answers apply.
  function ApplyEpochReply(e: Epoch, j: Journal, re: Epoch, reply: Reply): (Epoch, Journal) {
    if re < e then (e, j)
    else var (e', j') := SeeEpoch(e, j, re); (e', ApplyReply(j', reply))
  }

  // A parcels reply as the device takes it in: the journal's epoch and the journal after it, and
  // the records whose answer it could not use (5, Backlogs and A new epoch). A reply from a lower
  // epoch is ignored whole and lists nothing. Otherwise the list is judged on the journal after the
  // reply's epoch is seen, so a record a higher epoch returned to held is listed like any held one.
  function ReceiveReply(e: Epoch, j: Journal, re: Epoch, reply: Reply): (Epoch, Journal, seq<Id>) {
    if re < e then (e, j, [])
    else var (e', j') := SeeEpoch(e, j, re); (e', ApplyReply(j', reply), UnusableIds(j', reply))
  }

  // REQ-EPOCH-HIGHER: a reply from a higher epoch than the journal's moves it to the reply's epoch,
  //   and its journal is every record returned to held, then the reply applied.
  lemma HigherEpochReply(e: Epoch, j: Journal, re: Epoch, reply: Reply)
    requires re > e
    ensures ApplyEpochReply(e, j, re, reply) == (re, ApplyReply(NewEpoch(j), reply))
  {
  }

  // REQ-RECEIVE-REPLY: ReceiveReply's epoch and journal are ApplyEpochReply's. Its list is empty
  //   for a reply from a lower epoch. For one from the journal's own epoch it names exactly the held
  //   records the reply gives a misfit; for one from a higher epoch, every record the reply gives a
  //   misfit, since all are held again. Either way, with unique ids, each once and in journal order.
  lemma ReceiveReplyRequirements(e: Epoch, j: Journal, re: Epoch, reply: Reply)
    ensures (ReceiveReply(e, j, re, reply).0, ReceiveReply(e, j, re, reply).1) == ApplyEpochReply(e, j, re, reply)
    ensures re < e ==> ReceiveReply(e, j, re, reply).2 == []
    ensures re == e ==> forall id :: id in ReceiveReply(e, j, re, reply).2 <==>
      exists i :: 0 <= i < |j| && j[i].id == id && IsHeld(j[i]) && SomeMisfit(reply, j[i].id, j[i].kind)
    ensures re > e ==> forall id :: id in ReceiveReply(e, j, re, reply).2 <==>
      exists i :: 0 <= i < |j| && j[i].id == id && SomeMisfit(reply, j[i].id, j[i].kind)
    ensures UniqueIds(j) ==> InJournalOrder(j, ReceiveReply(e, j, re, reply).2) && NoRepeats(ReceiveReply(e, j, re, reply).2)
  {
    var u := ReceiveReply(e, j, re, reply).2;
    if re == e {
      UnusableIdsRequirements(j, reply);
      if UniqueIds(j) { UnusableIdsOrder(j, reply); }
    } else if re > e {
      var n := NewEpoch(j);
      assert forall i :: 0 <= i < |j| ==> n[i].id == j[i].id && n[i].kind == j[i].kind && IsHeld(n[i]);
      UnusableIdsRequirements(n, reply);
      forall id ensures id in u <==> exists i :: 0 <= i < |j| && j[i].id == id && SomeMisfit(reply, j[i].id, j[i].kind) {
        if id in u {
          var i :| 0 <= i < |n| && n[i].id == id && IsHeld(n[i]) && SomeMisfit(reply, n[i].id, n[i].kind);
        }
        if exists i :: 0 <= i < |j| && j[i].id == id && SomeMisfit(reply, j[i].id, j[i].kind) {
          var i :| 0 <= i < |j| && j[i].id == id && SomeMisfit(reply, j[i].id, j[i].kind);
          assert 0 <= i < |n| && n[i].id == id && IsHeld(n[i]) && SomeMisfit(reply, n[i].id, n[i].kind);
        }
      }
      if UniqueIds(j) {
        assert UniqueIds(n);
        UnusableIdsOrder(n, reply);
        forall a, b | 0 <= a < b < |u| ensures OrderedPair(j, u, a, b) {
          assert OrderedPair(n, u, a, b);
          var x, y :| 0 <= x < y < |n| && n[x].id == u[a] && n[y].id == u[b];
          assert j[x].id == u[a] && j[y].id == u[b];
        }
      }
    }
  }

  // REQ-EPOCH-REOFFER: a new epoch keeps the same records, kinds and order, and every one is held,
  //   so NextBatch offers all of them again in the ordinary send order.
  // REQ-EPOCH-ONLY-HIGHER: seeing the epoch the journal already has, or a lower one, changes nothing.
  // REQ-EPOCH-MONOTONE: the journal's epoch never goes down, and after a pull or reply it is the
  //   higher of the two.
  // REQ-EPOCH-STALE-IGNORED: a reply from a lower epoch changes nothing.
  // REQ-EPOCH-SAME: a reply from the journal's own epoch is ApplyReply, with all its requirements.
  // REQ-EPOCH-VALID: every one of these keeps the journal valid.
  lemma EpochRequirements(e: Epoch, j: Journal, seen: Epoch, reply: Reply)
    requires Valid(j)
    ensures |NewEpoch(j)| == |j|
    ensures forall i :: 0 <= i < |j| ==>
      NewEpoch(j)[i].id == j[i].id && NewEpoch(j)[i].kind == j[i].kind && IsHeld(NewEpoch(j)[i])
    ensures Valid(NewEpoch(j))
    ensures seen <= e ==> SeeEpoch(e, j, seen) == (e, j)
    ensures SeeEpoch(e, j, seen).0 == (if seen > e then seen else e)
    ensures ApplyEpochReply(e, j, seen, reply).0 == (if seen > e then seen else e)
    ensures seen < e ==> ApplyEpochReply(e, j, seen, reply) == (e, j)
    ensures seen == e ==> ApplyEpochReply(e, j, seen, reply) == (e, ApplyReply(j, reply))
    ensures Valid(SeeEpoch(e, j, seen).1)
    ensures Valid(ApplyEpochReply(e, j, seen, reply).1)
  {
    assert Valid(NewEpoch(j)) by {
      assert forall i :: 0 <= i < |j| ==> NewEpoch(j)[i].id == j[i].id;
    }
    ApplyReplyRequirements(j, reply);
    ApplyReplyRequirements(NewEpoch(j), reply);
  }

  // REQ-EPOCH-IDEMPOTENT: the same reply applied twice, as when two overlapping cycles get the same
  //   answers, changes nothing more than applying it once.
  lemma EpochReplyIdempotent(e: Epoch, j: Journal, re: Epoch, reply: Reply)
    ensures var (e1, j1) := ApplyEpochReply(e, j, re, reply);
      ApplyEpochReply(e1, j1, re, reply) == (e1, j1)
  {
    var (e1, j1) := ApplyEpochReply(e, j, re, reply);
    if re >= e {
      var (_, j0) := SeeEpoch(e, j, re);
      ApplyReplyIdempotent(j0, reply);
    }
  }

  // REQ-EPOCH-ANY-ORDER: two replies from different epochs give the same journal whichever arrives
  //   first, because the newer epoch starts afresh and the older reply is then ignored. (Two
  //   replies from one epoch commute by REQ-APPLY-ANY-ORDER.)
  lemma EpochRepliesCommute(e: Epoch, j: Journal, e1: Epoch, r1: Reply, e2: Epoch, r2: Reply)
    requires e <= e1 < e2
    ensures var (a, ja) := ApplyEpochReply(e, j, e1, r1);
            var (b, jb) := ApplyEpochReply(e, j, e2, r2);
      ApplyEpochReply(a, ja, e2, r2) == ApplyEpochReply(b, jb, e1, r1)
  {
    var (a, ja) := ApplyEpochReply(e, j, e1, r1);
    assert NewEpoch(ja) == NewEpoch(j) by {
      var j0 := SeeEpoch(e, j, e1).1;
      assert |ja| == |j0| == |j|;
      forall i | 0 <= i < |j| ensures NewEpoch(ja)[i] == NewEpoch(j)[i] {
        assert ja[i].id == j0[i].id == j[i].id && ja[i].kind == j0[i].kind == j[i].kind;
      }
    }
  }

  // ---------------------------------------------------------------------------------------------
  // Consistency: one journal where every requirement holds at once, with a record of each kind and
  // each state. Its reply shows each way an entry can go: a request applied (3), retry later (4),
  // a stale answer for an acknowledged record (1), a grant signature refused (5), an answer that
  // does not fit a temporary score (2: acknowledged with no answer, and listed), and a record not
  // named (6).

  lemma RequirementsAreConsistent()
    ensures var j := [Entry(1, Other, Acknowledged(Holds)), Entry(2, Score, Held),
                      Entry(3, Request, Held), Entry(4, Other, Held),
                      Entry(5, Grant, Held), Entry(6, Score, Held)];
      && Valid(j)
      && NextBatch(j, 2) == [3, 4]
      && NextBatch(j, 9) == [3, 4, 5, 2, 6]
      && ApplyReply(j, [(3, Answered(Applied)), (4, RetryLater), (1, Answered(Refused(2))),
                        (5, Answered(Refused(7))), (2, Answered(Applied))])
         == [Entry(1, Other, Acknowledged(Holds)), Entry(2, Score, AcknowledgedNoAnswer),
             Entry(3, Request, Acknowledged(Applied)), Entry(4, Other, Held),
             Entry(5, Grant, Acknowledged(Refused(7))), Entry(6, Score, Held)]
      && UnusableIds(j, [(3, Answered(Applied)), (4, RetryLater), (1, Answered(Refused(2))),
                          (5, Answered(Refused(7))), (2, Answered(Applied))]) == [2]
  {
    var j := [Entry(1, Other, Acknowledged(Holds)), Entry(2, Score, Held),
              Entry(3, Request, Held), Entry(4, Other, Held),
              Entry(5, Grant, Held), Entry(6, Score, Held)];
    assert HeldOf(j, false, 0) == [2, 3, 4];
    assert HeldOf(j, true, 0) == [1, 5];
  }

  // Consistency of the epoch rules: a journal at epoch 1 with two acknowledged records gets a reply
  // from epoch 2 that answers one of them. Both go back to held; the answered one is acknowledged
  // again with its new answer; the other is offered again, first. A late reply from epoch 1 then
  // changes nothing.
  lemma EpochIsConsistent()
    ensures var j := [Entry(1, Request, Acknowledged(Applied)), Entry(2, Other, Acknowledged(Holds)),
                      Entry(3, Score, Held)];
      && Valid(j)
      && ApplyEpochReply(1, j, 2, [(1, Answered(Refused(4)))])
         == (2, [Entry(1, Request, Acknowledged(Refused(4))), Entry(2, Other, Held), Entry(3, Score, Held)])
      && NextBatch(ApplyEpochReply(1, j, 2, [(1, Answered(Refused(4)))]).1, 9) == [2, 3]
      && ApplyEpochReply(2, j, 1, [(2, Answered(Holds))]) == (2, j)
  {
    var j := [Entry(1, Request, Acknowledged(Applied)), Entry(2, Other, Acknowledged(Holds)),
              Entry(3, Score, Held)];
    var r: Reply := [(1, Answered(Refused(4)))];
    var h := [Entry(1, Request, Held), Entry(2, Other, Held), Entry(3, Score, Held)];
    var j' := [Entry(1, Request, Acknowledged(Refused(4))), Entry(2, Other, Held), Entry(3, Score, Held)];
    assert NewEpoch(j) == h;
    assert FirstAck(r, 1, Request) == Some(Refused(4));
    assert FirstAck(r, 2, Other).None? && FirstAck(r, 3, Score).None?;
    assert ApplyReply(h, r) == j' by {
      assert ApplyOne(h[0], r) == j'[0] && ApplyOne(h[1], r) == j'[1] && ApplyOne(h[2], r) == j'[2];
    }
    assert HeldOf(j', false, 0) == [1];
    assert HeldOf(j', true, 0) == [2];
  }

  // Consistency of a kind this app does not know: sent before a score, and acknowledged by
  // whatever the server answers ("applied" for one the server knows is a request, "held" for one
  // it knows is a result, "refused" for an old grant signature).
  lemma UnknownIsConsistent()
    ensures var j := [Entry(1, Score, Held), Entry(2, Unknown, Held), Entry(3, Unknown, Held),
                      Entry(4, Unknown, Held)];
      && Valid(j)
      && NextBatch(j, 9) == [2, 3, 4, 1]
      && ApplyReply(j, [(2, Answered(Applied)), (3, Answered(Holds)), (4, Answered(Refused(1)))])
         == [Entry(1, Score, Held), Entry(2, Unknown, Acknowledged(Applied)),
             Entry(3, Unknown, Acknowledged(Holds)), Entry(4, Unknown, Acknowledged(Refused(1)))]
  {
    var j := [Entry(1, Score, Held), Entry(2, Unknown, Held), Entry(3, Unknown, Held),
              Entry(4, Unknown, Held)];
    assert HeldOf(j, false, 0) == [1, 2, 3];
    assert HeldOf(j, true, 0) == [0];
  }

  // ---------------------------------------------------------------------------------------------
  // Proof helpers

  lemma HeldOfIsHeld(j: Journal, score: bool, from: nat)
    requires from <= |j|
    ensures forall p :: 0 <= p < |HeldOf(j, score, from)| ==>
      from <= HeldOf(j, score, from)[p] < |j|
      && IsHeld(j[HeldOf(j, score, from)[p]])
      && IsScore(j[HeldOf(j, score, from)[p]]) == score
    decreases |j| - from
  {
    if from < |j| { HeldOfIsHeld(j, score, from + 1); }
  }

  ghost predicate Increasing(s: seq<nat>) { forall p, q :: 0 <= p < q < |s| ==> s[p] < s[q] }

  lemma HeldOfIncreasing(j: Journal, score: bool, from: nat)
    requires from <= |j|
    ensures Increasing(HeldOf(j, score, from))
    decreases |j| - from
  {
    if from < |j| {
      HeldOfIncreasing(j, score, from + 1);
      HeldOfIsHeld(j, score, from + 1);
    }
  }

  lemma HeldOfComplete(j: Journal, score: bool, from: nat)
    requires from <= |j|
    ensures forall a :: from <= a < |j| && IsHeld(j[a]) && IsScore(j[a]) == score ==> a in HeldOf(j, score, from)
    decreases |j| - from
  {
    if from < |j| { HeldOfComplete(j, score, from + 1); }
  }

  lemma IncreasingIndexOrder(s: seq<nat>, p: nat, q: nat)
    requires Increasing(s) && p < |s| && q < |s|
    requires s[p] < s[q]
    ensures p < q
  {
    if p >= q { if p > q { assert s[q] < s[p]; } }
  }

  lemma OrderedIndexUnique(order: seq<nat>, p: nat, px: nat, others: seq<nat>, scores: seq<nat>)
    requires order == others + scores
    requires Increasing(others)
    requires px < |others| && p < |order|
    requires order[p] == order[px]
    requires forall a, b :: 0 <= a < |others| && 0 <= b < |scores| ==> others[a] != scores[b]
    ensures p == px
  {
    if p < |others| {
      if p != px { if p < px { assert others[p] < others[px]; } else { assert others[px] < others[p]; } }
    } else {
      assert scores[p - |others|] == others[px];
    }
  }

  lemma SendOrderIsAllHeld(j: Journal)
    ensures |SendOrder(j)| == HeldCount(j)
    ensures forall a, b :: 0 <= a < |HeldOf(j, false, 0)| && 0 <= b < |HeldOf(j, true, 0)| ==>
      HeldOf(j, false, 0)[a] != HeldOf(j, true, 0)[b]
  {
    var others := HeldOf(j, false, 0);
    var scores := HeldOf(j, true, 0);
    HeldOfIsHeld(j, false, 0);
    HeldOfIsHeld(j, true, 0);
    HeldOfIncreasing(j, false, 0);
    HeldOfIncreasing(j, true, 0);
    HeldOfComplete(j, false, 0);
    HeldOfComplete(j, true, 0);
    var order := SendOrder(j);
    var heldSet := set a | 0 <= a < |j| && IsHeld(j[a]);
    var orderSet := set p | 0 <= p < |order| :: order[p];
    assert orderSet == heldSet by {
      forall a | a in heldSet ensures a in orderSet {
        if !IsScore(j[a]) {
          var p :| 0 <= p < |others| && others[p] == a;
          assert order[p] == a;
        } else {
          var p :| 0 <= p < |scores| && scores[p] == a;
          assert order[|others| + p] == a;
        }
      }
    }
    forall p, q | 0 <= p < q < |order| ensures order[p] != order[q] {
      if q < |others| {
        assert others[p] < others[q];
      } else if p >= |others| {
        assert scores[p - |others|] < scores[q - |others|];
      } else {
        assert !IsScore(j[order[p]]) && IsScore(j[order[q]]);
      }
    }
    DistinctSeqCard(order);
  }

  lemma DistinctSeqCard(s: seq<nat>)
    requires forall p, q :: 0 <= p < q < |s| ==> s[p] != s[q]
    ensures |set p | 0 <= p < |s| :: s[p]| == |s|
  {
    if |s| > 0 {
      var t := s[..|s| - 1];
      DistinctSeqCard(t);
      var st := set p | 0 <= p < |t| :: t[p];
      var ss := set p | 0 <= p < |s| :: s[p];
      assert ss == st + {s[|s| - 1]};
      assert s[|s| - 1] !in st;
    }
  }

  lemma OrderDistinct(j: Journal, p: nat, q: nat)
    requires Valid(j)
    requires p < q < |SendOrder(j)|
    ensures SendOrder(j)[p] != SendOrder(j)[q]
    ensures SendOrder(j)[p] < |j| && SendOrder(j)[q] < |j|
    ensures j[SendOrder(j)[p]].id != j[SendOrder(j)[q]].id
  {
    var others := HeldOf(j, false, 0);
    var scores := HeldOf(j, true, 0);
    var order := SendOrder(j);
    HeldOfIsHeld(j, false, 0);
    HeldOfIsHeld(j, true, 0);
    HeldOfIncreasing(j, false, 0);
    HeldOfIncreasing(j, true, 0);
    if q < |others| {
      assert others[p] < others[q];
    } else if p >= |others| {
      assert scores[p - |others|] < scores[q - |others|];
    } else {
      assert !IsScore(j[order[p]]) && IsScore(j[order[q]]);
    }
  }

  lemma FirstAckAt(reply: Reply, id: Id, kind: Kind, p: nat)
    requires FirstAnswerAt(reply, id, kind, p)
    ensures FirstAck(reply, id, kind) == Some(reply[p].1.answer)
  {
    if p > 0 {
      assert reply[0].0 == id ==> !Acknowledges(reply[0].1, kind);
      assert forall q :: 0 <= q < |reply[1..]| ==> reply[1..][q] == reply[q + 1];
      FirstAckAt(reply[1..], id, kind, p - 1);
    }
  }

  lemma FirstAckNoneWhenNoAnswer(reply: Reply, id: Id, kind: Kind)
    requires NoAnswer(reply, id, kind)
    ensures FirstAck(reply, id, kind).None?
  {
    if |reply| > 0 {
      assert forall p :: 0 <= p < |reply[1..]| ==> reply[1..][p] == reply[p + 1];
      FirstAckNoneWhenNoAnswer(reply[1..], id, kind);
    }
  }

  // FirstAck's answer comes from an entry of the reply.
  lemma FirstAckFrom(reply: Reply, id: Id, kind: Kind) returns (p: nat)
    requires FirstAck(reply, id, kind).Some?
    ensures p < |reply| && reply[p] == (id, Answered(FirstAck(reply, id, kind).value))
  {
    if reply[0].0 == id && Acknowledges(reply[0].1, kind) {
      p := 0;
    } else {
      var p' := FirstAckFrom(reply[1..], id, kind);
      p := p' + 1;
    }
  }

  lemma HasMisfitMeans(reply: Reply, id: Id, kind: Kind)
    ensures HasMisfit(reply, id, kind) == SomeMisfit(reply, id, kind)
  {
    if |reply| > 0 {
      HasMisfitMeans(reply[1..], id, kind);
      if SomeMisfit(reply, id, kind) && !(reply[0].0 == id && Misfits(reply[0].1, kind)) {
        var p :| 0 <= p < |reply| && reply[p].0 == id && Misfits(reply[p].1, kind);
        assert reply[1..][p - 1] == reply[p];
      }
      if SomeMisfit(reply[1..], id, kind) {
        var p :| 0 <= p < |reply[1..]| && reply[1..][p].0 == id && Misfits(reply[1..][p].1, kind);
        assert reply[p + 1] == reply[1..][p];
      }
    }
  }

  lemma FirstAckNames(reply: Reply, id: Id, kind: Kind)
    ensures FirstAck(reply, id, kind).Some? ==> Names(reply, id)
  {
    if FirstAck(reply, id, kind).Some? {
      var p := FirstAckFrom(reply, id, kind);
    }
  }
}
