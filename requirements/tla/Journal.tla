------------------------------- MODULE Journal -------------------------------
(***************************************************************************)
(* The device journal, its sync loop and the server's parcel intake, as   *)
(* designed in DESIGN-primitives.md sections 5 (Journal), 6 (Parcel) and  *)
(* 7 (Ledger). Requirements come from that design, not from any code.     *)
(*                                                                         *)
(* The same pattern as the Dafny requirements beside this folder:         *)
(*   1. Each requirement is a named property, citing its design section.  *)
(*   2. Consistency: witness configs make TLC reach a state in which the  *)
(*      requirements hold together and the interesting things happened.   *)
(*   3. Preservation: TLC checks every property in every reachable state. *)
(*   4. Coverage: deadlock checking is on; the only state with nothing    *)
(*      left to do is the finished one (Finished below).                  *)
(*                                                                         *)
(* Shaped for tests. Every action is one real-world event, with explicit  *)
(* parameters, and Next is a plain disjunction of them, so a step of a    *)
(* trace (JournalSim.tla) is something a driver can make happen or a      *)
(* point to inject a fault: Playwright for the device, HTTP posts for the *)
(* api. Variables are named after what the implementation has, so a      *)
(* logged run can be checked against the spec; model-only bookkeeping is *)
(* in its own block. Names follow requirements/journal/SyncDecisions.dfy: *)
(* journal entries [id, kind, state], states Held / Acknowledged(answer), *)
(* answers Holds / Applied / Refused, reply answers or RetryLater, and    *)
(* the decisions NextBatch and ApplyReply.                                *)
(*                                                                         *)
(* Web realisation (5.4): the contexts are the open tabs and the service  *)
(* worker. Appends (commit, intake, key creation) run inside the          *)
(* exclusive Web Lock "fortymm-journal-append". A sync cycle runs inside  *)
(* "fortymm-journal-sync", taken only if free; a tab frozen mid-cycle can *)
(* have it stolen after a timeout, so two cycles can overlap.             *)
(*                                                                         *)
(* Left out on purpose: the pull, except that it carries the epoch       *)
(* (acknowledgements arrive only in POST responses, the one path that    *)
(* can lose them), cancel, export, storage                               *)
(* eviction (an honest limit of 5.4), request staleness, real time        *)
(* (backoff is nondeterminism: a cycle may start whenever the lock is     *)
(* free), and "malformed" (commit verifies its own output, 4.5; bytes the *)
(* server cannot read get RetryLater). The server handles one POST as one *)
(* atomic step; concurrent intake of overlapping posts, and budgets       *)
(* running out mid-post, are the subject of a planned Intake.tla.        *)
(***************************************************************************)
EXTENDS Naturals, Sequences, FiniteSets, Bags, TLC

CONSTANTS
    Ctx,        \* execution contexts: page contexts (tabs) and the service worker
    SW,         \* the service worker, one of Ctx
    Rec,        \* every record that can enter the journal; each has its own random value (D22)
    Carried,    \* records signed by another device's key, entering by intake (5.3), not commit
    Score,      \* temporary scores: J7 lets them leave after everything else
    Request,    \* requests: answered Applied or Refused
    Grant,      \* signatures on a grant: answered Holds, or Refused when too old; never Applied
    NamesOther, \* requests and grant signatures that name the other account (a join, a handover)
    Player,     \* player records: a request can depend on them (results and scores cannot)
                \* (every record not a request or grant signature is answered Holds)
    Batch,      \* records per parcel (5, Backlogs)
    RequestsWait, \* the server's J7 rule (HandlePost): TRUE as designed, FALSE to show why
    MaxFaults,  \* faults a run may contain, of any kind (model-only bound)
    MaxRestores, \* server restores from a backup a run may contain, each also a fault
    ReIntakeOnce \* TRUE: each held record can be taken in again only once (model-only bound)

ASSUME
    /\ SW \in Ctx
    /\ Carried \subseteq Rec /\ Score \subseteq Rec /\ Request \subseteq Rec
    /\ Player \subseteq Rec
    /\ Grant \subseteq Rec /\ NamesOther \subseteq Request \cup Grant
    /\ Score \cap Request = {} /\ Player \cap (Score \cup Request) = {}
    /\ Grant \cap (Score \cup Request \cup Player) = {}
    /\ Batch \in Nat \ {0}
    /\ RequestsWait \in BOOLEAN
    /\ MaxFaults \in Nat /\ MaxRestores \in Nat
    /\ ReIntakeOnce \in BOOLEAN

None == "None"

\* Records name their signer's key (4). Carried records are another device's.
Keys == {"device", "other"}
Signer(r) == IF r \in Carried THEN "other" ELSE "device"
Kind(r) == IF r \in Score THEN "Score" ELSE "Other"
Own == Rec \ Carried

\* Requests and grant signatures are judged on arrival, and their order
\* matters (7, intake step 4); they change the authority of their signer's
\* account and of every account they name. With one key per account, the
\* accounts are the keys.
Judged == Request \cup Grant
Changes(r) == IF r \in NamesOther THEN Keys ELSE {Signer(r)}

\* The server's answers (6.3, 7 Answers). Answers are stored with the record
\* and acknowledge it; RetryLater stores nothing.
Answers == {"Holds", "Applied", "Refused"}
ReplyAnswers == Answers \cup {"RetryLater"}
\* The judgments the server can give: a request is applied or refused; a
\* signature on a grant is held, or refused when it arrives too old.
JudgmentsOf(r) == IF r \in Grant THEN {"Holds", "Refused"} ELSE {"Applied", "Refused"}
Judgments(p) == {f \in [{r \in Judged : \E i \in DOMAIN p.records : p.records[i] = r} -> Answers] :
                    \A r \in DOMAIN f : f[r] \in JudgmentsOf(r)}

VARIABLES
    \* ---- the device: IndexedDB, survives every crash ----
    journal,          \* entries [id, kind, state, answer] in the order they entered (5.4 counter);
                      \* state "Held" (answer None) or "Acknowledged" (answer kept, 5)
    keyStore,         \* keys in the key store (J6: at most one)
    journalEpoch,     \* the highest server epoch the journal has seen; 0: never heard one (5)
    \* ---- what the person was told ----
    appendResolved,   \* records whose commit() or intake() promise resolved (J3)
    \* ---- each context's memory: lost on a crash ----
    appendStep,       \* "Idle", "KeyNeeded", "Signed" (in memory only), "Written"
    appendRecord,     \* the record being appended, or None
    cycleStep,        \* "Idle", "Locked" (holds the sync lock), "Posted" (fetch open)
    cycleBatch,       \* the records its open fetch posted, or <<>> (a batch is never empty)
    frozen,           \* Page Lifecycle: the tab is frozen and runs nothing
    \* ---- the browser's Web Locks ----
    appendLockHolder, \* holder of "fortymm-journal-append", or None
    syncLockHolder,   \* holder of "fortymm-journal-sync", or None
    \* ---- the network ----
    postsInFlight,    \* bag of POST /v1/parcels bodies on the wire: [from, records, epoch]
    responsesInFlight,\* responses on the way to an open fetch: [to, records, answers, epoch]
    \* ---- the server (7) ----
    recordsTable,     \* the records table: id -> [answer, arrival], insert-if-absent (7.4)
    signerBudget,     \* per signing key: "Available" or "Exhausted" (7, Flood control)
    serverEpoch,      \* the server's epoch, from 1; a higher one with every restore (7.4)
    \* ---- model-only bookkeeping: no counterpart in the implementation ----
    drawn,            \* records already drawn, so a random value is never reused (D22)
    faults,           \* faults so far, bounded by MaxFaults
    takeovers,        \* lock takeovers so far (the witness wants one)
    reTaken           \* records taken in again while on disk (read only when ReIntakeOnce)

deviceVars == <<journal, keyStore, journalEpoch, appendResolved>>
ctxVars == <<appendStep, appendRecord, cycleStep, cycleBatch, frozen>>
lockVars == <<appendLockHolder, syncLockHolder>>
netVars == <<postsInFlight, responsesInFlight>>
serverVars == <<recordsTable, signerBudget, serverEpoch>>
modelVars == <<drawn, faults, takeovers, reTaken>>
vars == <<deviceVars, ctxVars, lockVars, netVars, serverVars, modelVars>>

Range(s) == {s[i] : i \in DOMAIN s}
Min(a, b) == IF a < b THEN a ELSE b
SeqMin(S) == CHOOSE x \in S : \A y \in S : x <= y

\* Reading the journal.
Ids(j) == [i \in DOMAIN j |-> j[i].id]
OnDisk == Range(Ids(journal))
Pos(r) == CHOOSE i \in DOMAIN journal : journal[i].id = r
Held == {r \in OnDisk : journal[Pos(r)].state = "Held"}
Stored == DOMAIN recordsTable
PostsOnWire == BagToSet(postsInFlight)
CanFault == faults < MaxFaults

TypeOK ==
    /\ \A i \in DOMAIN journal :
          /\ journal[i].id \in Rec /\ journal[i].kind \in {"Score", "Other"}
          /\ \/ journal[i].state = "Held" /\ journal[i].answer = None
             \/ journal[i].state = "Acknowledged" /\ journal[i].answer \in Answers
    /\ keyStore \in Nat
    /\ appendResolved \subseteq Rec
    /\ appendStep \in [Ctx -> {"Idle", "KeyNeeded", "Signed", "Written"}]
    /\ appendRecord \in [Ctx -> Rec \cup {None}]
    /\ cycleStep \in [Ctx -> {"Idle", "Locked", "Posted"}]
    /\ cycleBatch \in [Ctx -> Seq(Rec)]
    /\ frozen \in [Ctx -> BOOLEAN]
    /\ appendLockHolder \in Ctx \cup {None} /\ syncLockHolder \in Ctx \cup {None}
    /\ IsABag(postsInFlight)
    /\ Stored \subseteq Rec
    /\ \A r \in Stored : recordsTable[r].answer \in Answers
    /\ signerBudget \in [Keys -> {"Available", "Exhausted"}]
    /\ serverEpoch \in 1..(MaxRestores + 1) /\ journalEpoch \in 0..serverEpoch
    /\ drawn \subseteq Rec /\ faults \in 0..MaxFaults /\ reTaken \subseteq Rec

Init ==
    /\ journal = <<>>
    /\ keyStore = 0
    /\ appendResolved = {}
    /\ appendStep = [c \in Ctx |-> "Idle"]
    /\ appendRecord = [c \in Ctx |-> None]
    /\ cycleStep = [c \in Ctx |-> "Idle"]
    /\ cycleBatch = [c \in Ctx |-> <<>>]
    /\ frozen = [c \in Ctx |-> FALSE]
    /\ appendLockHolder = None /\ syncLockHolder = None
    /\ postsInFlight = EmptyBag /\ responsesInFlight = {}
    /\ recordsTable = <<>>          \* the empty function: no rows
    /\ signerBudget = [k \in Keys |-> "Available"]
    /\ serverEpoch = 1 /\ journalEpoch = 0
    /\ drawn = {} /\ faults = 0 /\ takeovers = 0 /\ reTaken = {}

-----------------------------------------------------------------------------
(* The core's sync decisions (section 14), as in SyncDecisions.dfy.         *)

\* Held records in journal order, everything but temporary scores first
\* (J7), at most limit of them (5, Backlogs).
HeldOfKind(j, k) == SelectSeq(Ids(j), LAMBDA r : \E i \in DOMAIN j :
                                  j[i].id = r /\ j[i].state = "Held" /\ j[i].kind = k)
NextBatch(j, limit) ==
    LET order == HeldOfKind(j, "Other") \o HeldOfKind(j, "Score")
    IN SubSeq(order, 1, Min(limit, Len(order)))

\* The first answer in a reply that acknowledges id, or None.
FirstAck(reply, id) ==
    LET ks == {k \in DOMAIN reply : reply[k].id = id /\ reply[k].answer # "RetryLater"}
    IN IF ks = {} THEN None ELSE reply[SeqMin(ks)].answer

\* Holds/Applied/Refused acknowledge a held entry and the answer is kept;
\* RetryLater and no answer leave it held. Only a held entry changes, so a
\* stale reply arriving late can never move an entry back or rewrite it.
ApplyReply(j, reply) ==
    [i \in DOMAIN j |->
        IF j[i].state = "Held" /\ FirstAck(reply, j[i].id) # None
        THEN [j[i] EXCEPT !.state = "Acknowledged", !.answer = FirstAck(reply, j[i].id)]
        ELSE j[i]]

\* A new epoch (5): every acknowledged record goes back to held, in its
\* place, its answer dropped, because it described a ledger that may no
\* longer exist. The ordinary send order then offers them all again.
NewEpoch(j) == [i \in DOMAIN j |-> [j[i] EXCEPT !.state = "Held", !.answer = None]]
SeeEpoch(j, known, heard) == IF heard > known THEN NewEpoch(j) ELSE j

-----------------------------------------------------------------------------
(* Appending: journal.commit(draft) and journal.intake(parcel) (5.3), web  *)
(* row of 5.4. A frozen tab runs nothing.                                  *)

\* A page context gets the append lock (exclusive, granted only when free)
\* for a person's action; commit adds the random value, signs with the device
\* key and verifies, in memory only. With no key yet it first creates one,
\* still inside the lock. The service worker has no person in front of it and
\* never commits. Getting the lock and preparing the record are one event: a
\* crash between them leaves nothing.
BeginCommit(c, r) ==
    /\ c # SW /\ ~frozen[c]
    /\ appendStep[c] = "Idle"
    /\ appendLockHolder = None
    /\ r \in Own \ drawn
    /\ appendLockHolder' = c
    /\ appendRecord' = [appendRecord EXCEPT ![c] = r]
    /\ appendStep' = [appendStep EXCEPT ![c] = IF keyStore = 0 THEN "KeyNeeded" ELSE "Signed"]
    /\ drawn' = drawn \cup {r}
    /\ UNCHANGED <<deviceVars, cycleStep, cycleBatch, frozen, syncLockHolder,
                   netVars, serverVars, faults, takeovers, reTaken>>

\* Any context gets the append lock to take in a record signed elsewhere
\* (scanned, pasted, pulled) and checks it. The device becomes a carrier.
\* The record may be one the journal already holds: the same QR code scanned
\* twice, or a phone showing back the whole state, this device's own records
\* included (6, One code for one piece of state). A carried record whose
\* first intake crashed before the write can be taken in again too. ReIntakeOnce
\* limits each held record to one re-intake, to keep the liveness checks small.
IntakeCandidates == Carried \cup OnDisk

BeginIntake(c, r) ==
    /\ ~frozen[c]
    /\ appendStep[c] = "Idle"
    /\ appendLockHolder = None
    /\ r \in IntakeCandidates
    /\ ReIntakeOnce /\ r \in OnDisk => r \notin reTaken
    /\ appendLockHolder' = c
    /\ appendRecord' = [appendRecord EXCEPT ![c] = r]
    /\ appendStep' = [appendStep EXCEPT ![c] = "Signed"]
    /\ drawn' = drawn \cup {r}
    /\ reTaken' = IF ReIntakeOnce /\ r \in OnDisk THEN reTaken \cup {r} ELSE reTaken
    /\ UNCHANGED <<deviceVars, cycleStep, cycleBatch, frozen, syncLockHolder,
                   netVars, serverVars, faults, takeovers>>

\* First use: the device key is created and stored, inside the append lock
\* (5.4), so two tabs opening at once still make one key (J6). Whether a key
\* exists was read inside the lock (BeginCommit); this does not re-check.
CreateDeviceKey(c) ==
    /\ ~frozen[c]
    /\ appendStep[c] = "KeyNeeded"
    /\ keyStore' = keyStore + 1
    /\ appendStep' = [appendStep EXCEPT ![c] = "Signed"]
    /\ UNCHANGED <<journal, journalEpoch, appendResolved, appendRecord, cycleStep, cycleBatch, frozen,
                   lockVars, netVars, serverVars, modelVars>>

\* The IndexedDB transaction that appends the entry, with strict durability:
\* the whole entry, held, or nothing. One store keyed by record id (5.4): a
\* record already in the journal is left exactly as it is, held or
\* acknowledged with its answer (not appended again, not reset to held).
WriteEntry(c) ==
    /\ ~frozen[c]
    /\ appendStep[c] = "Signed"
    /\ LET r == appendRecord[c]
       IN journal' = IF r \in OnDisk THEN journal
                     ELSE Append(journal, [id |-> r, kind |-> Kind(r), state |-> "Held",
                                           answer |-> None])
    /\ appendStep' = [appendStep EXCEPT ![c] = "Written"]
    /\ UNCHANGED <<keyStore, journalEpoch, appendResolved, appendRecord, cycleStep, cycleBatch, frozen,
                   lockVars, netVars, serverVars, modelVars>>

\* commit() or intake() resolves and the lock is released; the UI tells the
\* person it is done. (A crash between telling and releasing only releases
\* the lock, which the browser does on a crash anyway.)
AppendReturns(c) ==
    /\ ~frozen[c]
    /\ appendStep[c] = "Written"
    /\ appendResolved' = appendResolved \cup {appendRecord[c]}
    /\ appendLockHolder' = None
    /\ appendStep' = [appendStep EXCEPT ![c] = "Idle"]
    /\ appendRecord' = [appendRecord EXCEPT ![c] = None]
    /\ UNCHANGED <<journal, keyStore, journalEpoch, cycleStep, cycleBatch, frozen, syncLockHolder,
                   netVars, serverVars, modelVars>>

-----------------------------------------------------------------------------
(* The sync cycle (section 5, sync loop and Backlogs).                     *)

\* Gets "fortymm-journal-sync" with ifAvailable: the cycle runs only if the
\* lock is free. (A cycle starts after a commit, on a timer, on the browser's
\* sync event in the service worker: backoff is not modelled, so any time.)
StartCycle(c) ==
    /\ ~frozen[c]
    /\ cycleStep[c] = "Idle"
    /\ Held # {}
    /\ syncLockHolder = None
    /\ syncLockHolder' = c
    /\ cycleStep' = [cycleStep EXCEPT ![c] = "Locked"]
    /\ UNCHANGED <<deviceVars, appendStep, appendRecord, cycleBatch, frozen,
                   appendLockHolder, netVars, serverVars, modelVars>>

\* After the timeout, a context steals the sync lock from a frozen holder
\* (5.4). The frozen tab's cycle is not stopped, only its lock is gone.
TakeOverLock(c) ==
    /\ ~frozen[c]
    /\ cycleStep[c] = "Idle"
    /\ Held # {}
    /\ syncLockHolder # None
    /\ frozen[syncLockHolder]
    /\ syncLockHolder' = c
    /\ cycleStep' = [cycleStep EXCEPT ![c] = "Locked"]
    /\ takeovers' = takeovers + 1
    /\ UNCHANGED <<deviceVars, appendStep, appendRecord, cycleBatch, frozen,
                   appendLockHolder, netVars, serverVars, drawn, faults, reTaken>>

\* The cycle reads the journal, builds the parcel p = NextBatch and posts it.
SendParcel(c, p) ==
    /\ ~frozen[c]
    /\ cycleStep[c] = "Locked"
    /\ p = NextBatch(journal, Batch)
    /\ p # <<>>
    /\ postsInFlight' = postsInFlight (+)
                          SetToBag({[from |-> c, records |-> p, epoch |-> journalEpoch]})
    /\ cycleBatch' = [cycleBatch EXCEPT ![c] = p]
    /\ cycleStep' = [cycleStep EXCEPT ![c] = "Posted"]
    /\ UNCHANGED <<deviceVars, appendStep, appendRecord, frozen, lockVars,
                   responsesInFlight, serverVars, modelVars>>

\* Releasing the sync lock, if this context still holds it. A context whose
\* lock was stolen releases nothing (Web Locks: its lock is already gone).
Release(c) == syncLockHolder' = IF syncLockHolder = c THEN None ELSE syncLockHolder
\* When a fetch ends, responses still on the way to it reach nobody.
EndFetch(c) == responsesInFlight' = {resp \in responsesInFlight : resp.to # c}

\* An overlapping cycle may have acknowledged everything since this one
\* started: nothing to send, so the cycle ends.
NothingToSend(c) ==
    /\ ~frozen[c]
    /\ cycleStep[c] = "Locked"
    /\ NextBatch(journal, Batch) = <<>>
    /\ Release(c)
    /\ cycleStep' = [cycleStep EXCEPT ![c] = "Idle"]
    /\ UNCHANGED <<deviceVars, appendStep, appendRecord, cycleBatch, frozen,
                   appendLockHolder, netVars, serverVars, modelVars>>

\* The response arrives: ApplyReply in one IndexedDB transaction, then the
\* lock is released. A response is matched to its fetch by context and batch,
\* which admits a response to an older post of the same batch; that only
\* adds behaviours, so safety results carry over. A reply from a lower epoch
\* than the journal's is ignored whole: it comes from a cycle that
\* overlapped a restore (5, A new epoch). A reply from a higher epoch first
\* returns every acknowledged record to held (NewEpoch), then applies.
ReceiveResponse(c, resp) ==
    /\ ~frozen[c]
    /\ cycleStep[c] = "Posted"
    /\ resp \in responsesInFlight
    /\ resp.to = c /\ resp.records = cycleBatch[c]
    /\ journal' = IF resp.epoch < journalEpoch THEN journal
                  ELSE ApplyReply(SeeEpoch(journal, journalEpoch, resp.epoch), resp.answers)
    /\ journalEpoch' = IF resp.epoch > journalEpoch THEN resp.epoch ELSE journalEpoch
    /\ Release(c)
    /\ EndFetch(c)
    /\ cycleStep' = [cycleStep EXCEPT ![c] = "Idle"]
    /\ cycleBatch' = [cycleBatch EXCEPT ![c] = <<>>]
    /\ UNCHANGED <<keyStore, appendResolved, appendStep, appendRecord, frozen,
                   appendLockHolder, postsInFlight, serverVars, modelVars>>

\* A pull (not otherwise modelled) carries the server's epoch too, so a
\* device with nothing held still hears of a restore and offers its
\* acknowledged records again (5, A new epoch). One IndexedDB transaction.
PullSeesEpoch(c) ==
    /\ ~frozen[c]
    /\ journalEpoch # 0 /\ journalEpoch < serverEpoch
    /\ journal' = SeeEpoch(journal, journalEpoch, serverEpoch)
    /\ journalEpoch' = serverEpoch
    /\ UNCHANGED <<keyStore, appendResolved, ctxVars, lockVars, netVars, serverVars, modelVars>>

\* No response: the fetch fails or times out. Every entry stays held; the
\* next cycle (after a jittered backoff) sends them again. Timing out while
\* the post or its response is still on the wire is a slow network, a fault:
\* it leaves a stale post that can still arrive later, or throws away an
\* answer the server already gave. Only when both are gone is it free.
\* (TLC showed why this matters: with free timeouts a client that always
\* times out just before the response lands resends for ever, though the
\* server stored the record the first time. The real timeout must outlast
\* the server's answer, or grow with each retry. Counting it as a fault also
\* keeps the model finite: every extra copy of a post costs a fault.)
AbandonFetch(c) ==
    /\ ~frozen[c]
    /\ cycleStep[c] = "Posted"
    /\ LET slow == \/ \E p \in PostsOnWire : p.from = c /\ p.records = cycleBatch[c]
                   \/ \E resp \in responsesInFlight : resp.to = c
       IN /\ slow => CanFault
          /\ faults' = faults + (IF slow THEN 1 ELSE 0)
    /\ Release(c)
    /\ EndFetch(c)
    /\ cycleStep' = [cycleStep EXCEPT ![c] = "Idle"]
    /\ cycleBatch' = [cycleBatch EXCEPT ![c] = <<>>]
    /\ UNCHANGED <<deviceVars, appendStep, appendRecord, frozen, appendLockHolder,
                   postsInFlight, serverVars, drawn, takeovers, reTaken>>

-----------------------------------------------------------------------------
(* The server: POST /v1/parcels, the one door (P3), and intake (7).        *)

\* The api handles one post. For each record, in parcel order (7, Intake):
\* already in the records table -> the stored answer, nothing else (L3);
\* its signer's budget exhausted -> RetryLater, nothing stored; a request
\* after a record that got RetryLater in this post -> RetryLater too, when
\* RequestsWait (the J7 rule below); otherwise insert-if-absent with its
\* answer (7.4), whatever else is known (L2): Holds, or for a request the
\* judgment in `judged` (a grant signature: Holds or Refused). Arrival
\* numbers follow.
\* `storedUpTo` < Len(p.records) is a server crash after that many records:
\* those stay stored, and no response is sent (7.5, Intake faults). The
\* response reaches the sender only while its fetch for this batch is open.
\*
\* The J7 rule. A request is decided when it arrives, so its place in the
\* order matters both ways (6, Order; 1, items 2 and 6): it must not be
\* decided before a record it may depend on, and a record the device took
\* after it must not arrive first, since a removal (a revoke, a release)
\* cuts off only the records that arrive after it. Budgets are per signer,
\* so in a post that mixes keys one record can be told RetryLater while
\* another is stored. So, in a post (7, Intake step 4):
\*   - a request or grant signature after a request, grant signature or
\*     player record told RetryLater gets RetryLater too (ServerWaitsBehind:
\*     what a judgment can read; a held-back result or score holds back
\*     nothing);
\*   - every record after a request or grant signature told RetryLater,
\*     signed by a key of an account whose authority it changes (its
\*     signer's own and every account it names: ServerChanges), gets
\*     RetryLater too: a removal cuts off only those accounts' later
\*     records, so other accounts' records carry on. (Each account has one
\*     key here: the device's, and the other carrier's.)
\* Other records are stored as usual (L4). The device keeps what was
\* deferred ahead of what follows in every later post (NextBatch), so all
\* of it goes in, in order, once the budget allows.
\* A parcel that carries an epoch lower than the server's comes from a
\* device that has not heard of a restore, so it may have left out a record
\* it believes held that the server lost: every record the ledger does not
\* already hold gets RetryLater, whatever its kind or account. A parcel with
\* no epoch (0: its device never heard one) is never stale.
ServerWaitsBehind == Judged \cup Player
ServerChanges(r) == Changes(r)
StaleParcelsWait == TRUE

\* The outcome of a post, for the traces (JournalSim.tla): HandlePost below
\* written out record by record. JournalSim checks on every post it handles
\* that this agrees with what HandlePost did (PostResultsMatch), so a change
\* to one without the other fails the trace run.
\*
\* Why the server tells each record of post p "retry later", in parcel order,
\* in the state the post arrives in: "Stale" (a parcel from an older epoch),
\* "Budget" (its signer is over budget), "WaitsBehind" (the J7 rule's first
\* half), "WaitsForAccount" (its second half), or "None". A record the
\* ledger already holds is never held back. Built as a sequence, one record
\* at a time, so TLC works out each record's reason once per post.
RECURSIVE HoldReasonsUpTo(_, _)
HoldReasonsUpTo(p, i) ==
    IF i = 0 THEN <<>>
    ELSE LET recs == p.records
             reason == HoldReasonsUpTo(p, i - 1)
             new == recs[i] \notin Stored
             stale == StaleParcelsWait /\ p.epoch # 0 /\ p.epoch < serverEpoch
             over == signerBudget[Signer(recs[i])] = "Exhausted"
             behind(k) == recs[i] \in Judged /\ recs[k] \in ServerWaitsBehind
             account(k) == recs[k] \in Judged /\ Signer(recs[i]) \in ServerChanges(recs[k])
         IN Append(reason,
                   IF ~new THEN "None"
                   ELSE IF stale THEN "Stale"
                   ELSE IF over THEN "Budget"
                   ELSE IF RequestsWait /\ \E k \in 1..(i - 1) : reason[k] # "None" /\ behind(k) THEN "WaitsBehind"
                   ELSE IF RequestsWait /\ \E k \in 1..(i - 1) : reason[k] # "None" /\ account(k) THEN "WaitsForAccount"
                   ELSE "None")
HoldReasons(p) == HoldReasonsUpTo(p, Len(p.records))

\* What the server does with each record of post p, in the state the post
\* arrives in, if it crashes after storedUpTo records (Len(p.records): no
\* crash) and judges the requests and grant signatures as in `judged`. For
\* each record, in parcel order:
\*   id;
\*   reached: before the crash point;
\*   reason: "AlreadyStored", or why it is held back (HoldReasons), or "None";
\*   answer: the stored answer for a record already held (L3), RetryLater for
\*     one held back, else Holds or its judgment (what a response carries);
\*   stored: newly stored by this post (reached, new and not held back);
\*   arrival: its arrival number if stored, else 0.
\* (Built as a sequence, one record at a time, like HoldReasons.)
RECURSIVE ResultsUpTo(_, _, _, _, _)
ResultsUpTo(p, storedUpTo, judged, reason, i) ==
    IF i = 0 THEN <<>>
    ELSE LET recs == p.records
             judgment(r) == IF r \in Judged THEN judged[r] ELSE "Holds"
             stores(j) == j <= storedUpTo /\ recs[j] \notin Stored /\ reason[j] = "None"
         IN Append(ResultsUpTo(p, storedUpTo, judged, reason, i - 1),
                   [id |-> recs[i],
                    reached |-> i <= storedUpTo,
                    reason |-> IF recs[i] \in Stored THEN "AlreadyStored" ELSE reason[i],
                    answer |-> IF recs[i] \in Stored THEN recordsTable[recs[i]].answer
                               ELSE IF reason[i] # "None" THEN "RetryLater"
                               ELSE judgment(recs[i]),
                    stored |-> stores(i),
                    arrival |-> IF stores(i)
                                THEN Cardinality(Stored) + Cardinality({k \in 1..i : stores(k)})
                                ELSE 0])
PostResults(p, storedUpTo, judged) ==
    ResultsUpTo(p, storedUpTo, judged, HoldReasons(p), Len(p.records))

\* A response is sent only when the server did not crash, and reaches the
\* sender only while its fetch for this batch is open.
PostResponded(p, storedUpTo) ==
    /\ storedUpTo = Len(p.records)
    /\ cycleStep[p.from] = "Posted" /\ cycleBatch[p.from] = p.records

HandlePost(p, storedUpTo, judged) ==
    /\ p \in BagToSet(postsInFlight)
    /\ LET recs == p.records
           n == Len(recs)
           new(i) == recs[i] \notin Stored
           over(i) == new(i) /\ signerBudget[Signer(recs[i])] = "Exhausted"
           stale == StaleParcelsWait /\ p.epoch # 0 /\ p.epoch < serverEpoch
           \* told RetryLater, in parcel order: a stale parcel, over budget, or
           \* held back behind an earlier record told RetryLater, by the two rules
           deferredAt[i \in 1..n] ==
               \/ stale /\ new(i)
               \/ over(i)
               \/ /\ RequestsWait /\ new(i)
                  /\ \E k \in 1..(i - 1) :
                        /\ deferredAt[k]
                        /\ \/ recs[i] \in Judged /\ recs[k] \in ServerWaitsBehind
                           \/ recs[k] \in Judged /\ Signer(recs[i]) \in ServerChanges(recs[k])
           deferred(i) == deferredAt[i]
           keep == {recs[i] : i \in {k \in 1..storedUpTo : new(k) /\ ~deferred(k)}}
           kept == SelectSeq(recs, LAMBDA r : r \in keep)
           arrival(r) == Cardinality(Stored) + (CHOOSE k \in DOMAIN kept : kept[k] = r)
           first(r) == IF r \in Judged THEN judged[r] ELSE "Holds"
           answer(i) == IF ~new(i) THEN recordsTable[recs[i]].answer
                        ELSE IF deferred(i) THEN "RetryLater"
                        ELSE first(recs[i])
           crashed == storedUpTo < n
       IN /\ storedUpTo \in 0..n
          /\ judged \in Judgments(p)
          /\ crashed => CanFault
          /\ faults' = faults + (IF crashed THEN 1 ELSE 0)
          /\ postsInFlight' = postsInFlight (-) SetToBag({p})
          /\ recordsTable' = [r \in Stored \cup keep |->
                                IF r \in keep THEN [answer |-> first(r), arrival |-> arrival(r)]
                                ELSE recordsTable[r]]
          /\ responsesInFlight' =
                IF crashed \/ cycleStep[p.from] # "Posted" \/ cycleBatch[p.from] # recs
                THEN responsesInFlight
                ELSE responsesInFlight \cup
                     {[to |-> p.from, records |-> recs, epoch |-> serverEpoch,
                       answers |-> [i \in 1..n |-> [id |-> recs[i], answer |-> answer(i)]]]}
    /\ UNCHANGED <<deviceVars, ctxVars, lockVars, signerBudget, serverEpoch, drawn, takeovers, reTaken>>

\* A signing key's flood budget runs out, between posts (7, Flood control).
BudgetExhausted(k) ==
    /\ CanFault
    /\ signerBudget[k] = "Available"
    /\ signerBudget' = [signerBudget EXCEPT ![k] = "Exhausted"]
    /\ faults' = faults + 1
    /\ UNCHANGED <<deviceVars, ctxVars, lockVars, netVars, recordsTable, serverEpoch, drawn, takeovers, reTaken>>

\* The server is restored from a backup taken after `kept` arrivals (7.4,
\* Honest limits): the records that arrived later are lost, and the
\* operator sets a higher epoch. A fault; arrival numbers are reused.
RestoreServer(kept) ==
    /\ CanFault
    /\ serverEpoch <= MaxRestores
    /\ kept \in 0..(Cardinality(Stored) - 1)
    /\ recordsTable' = [r \in {s \in Stored : recordsTable[s].arrival <= kept} |-> recordsTable[r]]
    /\ serverEpoch' = serverEpoch + 1
    /\ faults' = faults + 1
    /\ UNCHANGED <<deviceVars, ctxVars, lockVars, netVars, signerBudget, drawn, takeovers, reTaken>>

\* It refills over time, so a busy signer is slowed and never stopped for good.
BudgetRefilled(k) ==
    /\ signerBudget[k] = "Exhausted"
    /\ signerBudget' = [signerBudget EXCEPT ![k] = "Available"]
    /\ UNCHANGED <<deviceVars, ctxVars, lockVars, netVars, recordsTable, serverEpoch, modelVars>>

-----------------------------------------------------------------------------
(* Faults.                                                                 *)

\* A context dies at any step: a tab closed or discarded (frozen or not), the
\* service worker terminated. Its memory is gone; the browser releases the
\* locks it holds; what IndexedDB committed stays; its open fetch is gone.
Crash(c) ==
    /\ CanFault
    /\ appendStep[c] # "Idle" \/ cycleStep[c] # "Idle"
    /\ faults' = faults + 1
    /\ appendStep' = [appendStep EXCEPT ![c] = "Idle"]
    /\ appendRecord' = [appendRecord EXCEPT ![c] = None]
    /\ cycleStep' = [cycleStep EXCEPT ![c] = "Idle"]
    /\ cycleBatch' = [cycleBatch EXCEPT ![c] = <<>>]
    /\ frozen' = [frozen EXCEPT ![c] = FALSE]
    /\ appendLockHolder' = IF appendLockHolder = c THEN None ELSE appendLockHolder
    /\ Release(c)
    /\ EndFetch(c)
    /\ UNCHANGED <<deviceVars, postsInFlight, serverVars, drawn, takeovers, reTaken>>

\* The browser freezes a tab in the middle of its sync cycle (5.4).
Freeze(c) ==
    /\ CanFault
    /\ c # SW /\ ~frozen[c]
    /\ cycleStep[c] # "Idle"
    /\ syncLockHolder = c
    /\ faults' = faults + 1
    /\ frozen' = [frozen EXCEPT ![c] = TRUE]
    /\ UNCHANGED <<deviceVars, appendStep, appendRecord, cycleStep, cycleBatch,
                   lockVars, netVars, serverVars, drawn, takeovers, reTaken>>

\* It thaws and carries on with its cycle, possibly after a takeover.
Resume(c) ==
    /\ frozen[c]
    /\ frozen' = [frozen EXCEPT ![c] = FALSE]
    /\ UNCHANGED <<deviceVars, appendStep, appendRecord, cycleStep, cycleBatch,
                   lockVars, netVars, serverVars, modelVars>>

\* The network delivers a post twice.
DuplicatePost(p) ==
    /\ CanFault
    /\ p \in BagToSet(postsInFlight)
    /\ postsInFlight' = postsInFlight (+) SetToBag({p})
    /\ faults' = faults + 1
    /\ UNCHANGED <<deviceVars, ctxVars, lockVars, responsesInFlight, serverVars,
                   drawn, takeovers, reTaken>>

\* The network loses a post, or a response after the server committed (5.2).
DropPost(p) ==
    /\ CanFault
    /\ p \in BagToSet(postsInFlight)
    /\ postsInFlight' = postsInFlight (-) SetToBag({p})
    /\ faults' = faults + 1
    /\ UNCHANGED <<deviceVars, ctxVars, lockVars, responsesInFlight, serverVars,
                   drawn, takeovers, reTaken>>

DropResponse(resp) ==
    /\ CanFault
    /\ resp \in responsesInFlight
    /\ responsesInFlight' = responsesInFlight \ {resp}
    /\ faults' = faults + 1
    /\ UNCHANGED <<deviceVars, ctxVars, lockVars, postsInFlight, serverVars,
                   drawn, takeovers, reTaken>>

-----------------------------------------------------------------------------
(* Coverage: the only state with nothing left to do. Every record has been *)
(* drawn, nothing is held and every context is idle. Any other state with  *)
(* no enabled step is a deadlock, and TLC reports it.                      *)
Done ==
    /\ drawn = Rec
    /\ Held = {}
    /\ \A c \in Ctx : appendStep[c] = "Idle" /\ cycleStep[c] = "Idle" /\ ~frozen[c]
    /\ journalEpoch = serverEpoch

Finished == Done /\ UNCHANGED vars


Next ==
    \/ \E c \in Ctx, r \in Rec : BeginCommit(c, r)
    \/ \E c \in Ctx, r \in Rec : BeginIntake(c, r)
    \/ \E c \in Ctx : CreateDeviceKey(c)
    \/ \E c \in Ctx : WriteEntry(c)
    \/ \E c \in Ctx : AppendReturns(c)
    \/ \E c \in Ctx : StartCycle(c)
    \/ \E c \in Ctx : TakeOverLock(c)
    \/ \E c \in Ctx : SendParcel(c, NextBatch(journal, Batch))
    \/ \E c \in Ctx : NothingToSend(c)
    \/ \E c \in Ctx, resp \in responsesInFlight : ReceiveResponse(c, resp)
    \/ \E c \in Ctx : AbandonFetch(c)
    \/ \E p \in PostsOnWire : \E n \in 0..Len(p.records), j \in Judgments(p) :
          HandlePost(p, n, j)
    \/ \E k \in Keys : BudgetExhausted(k)
    \/ \E k \in Keys : BudgetRefilled(k)
    \/ \E c \in Ctx : Crash(c)
    \/ \E c \in Ctx : Freeze(c)
    \/ \E c \in Ctx : Resume(c)
    \/ \E p \in PostsOnWire : DuplicatePost(p)
    \/ \E p \in PostsOnWire : DropPost(p)
    \/ \E resp \in responsesInFlight : DropResponse(resp)
    \/ \E k \in 0..(Cardinality(Stored) - 1) : RestoreServer(k)
    \/ \E c \in Ctx : PullSeesEpoch(c)
    \/ Finished

Spec == Init /\ [][Next]_vars

\* Fairness, for the liveness configs. People need never act (BeginCommit and
\* BeginIntake are not fair), and faults need never happen, but:
\*   - a context finishes what it started: key creation, the write, returning,
\*     sending, ending a cycle with nothing to send, taking the response, and
\*     timing out a fetch whose post is gone;
\*   - while records are held, some context keeps starting cycles (a tab, or
\*     the service worker on the browser's sync event), taking over from a
\*     frozen tab if need be;
\*   - the network and the api eventually handle what is on the wire;
\*   - budgets refill, and a frozen tab eventually resumes.
\* Faults are bounded by MaxFaults, so eventually none are left. That
\* includes another signer's budget running out: liveness assumes other keys
\* eventually have budget when this device posts. Without that, a request
\* behind another key's record can wait for ever, by design of the J7 rule
\* (JournalFlood.tla shows it).
Fairness ==
    /\ \A c \in Ctx :
          /\ WF_vars(CreateDeviceKey(c))
          /\ WF_vars(WriteEntry(c))
          /\ WF_vars(AppendReturns(c))
          /\ WF_vars(SendParcel(c, NextBatch(journal, Batch)))
          /\ WF_vars(NothingToSend(c))
          /\ WF_vars(\E resp \in responsesInFlight : ReceiveResponse(c, resp))
          /\ WF_vars(AbandonFetch(c))
          /\ WF_vars(Resume(c))
    /\ WF_vars(\E c \in Ctx : StartCycle(c) \/ TakeOverLock(c))
    /\ WF_vars(\E p \in PostsOnWire : \E n \in 0..Len(p.records), j \in Judgments(p) :
                  HandlePost(p, n, j))
    /\ \A k \in Keys : WF_vars(BudgetRefilled(k))
    /\ WF_vars(\E c \in Ctx : PullSeesEpoch(c))

LiveSpec == Spec /\ Fairness

\* Only the tabs are interchangeable; the service worker is not.
TabSymmetry == Permutations(Ctx \ {SW})

\* Records with the same role are interchangeable too: the spec treats a
\* record only by whether it is carried and its kind (score, request, grant
\* signature, naming the other account or not, player), so swapping
\* two records of one role maps behaviours to behaviours. (Sound for safety;
\* not for liveness.)
Roles == {K \cap S : K \in {Carried, Own},
                     S \in {Score, Request \ NamesOther, Request \cap NamesOther,
                            Grant \ NamesOther, Grant \cap NamesOther, Player,
                            Rec \ (Score \cup Judged \cup Player)}}
Symmetry == TabSymmetry \cup UNION {Permutations(K) : K \in Roles}

\* What makes two states different, for the exhaustive safety configs: every
\* variable except `takeovers`, which only the witness reads. Two states that
\* differ only in how many takeovers led to them have the same futures.
CheckView == <<deviceVars, ctxVars, lockVars, netVars, serverVars, drawn, faults, reTaken>>

-----------------------------------------------------------------------------
(* Requirements: the journal (5.1).                                        *)

\* J1. One writer: at any instant at most one context is appending.
\* Strict on web: the append lock is never taken over (5.4).
OneAppender ==
    \A c, d \in Ctx : (appendStep[c] # "Idle" /\ appendStep[d] # "Idle") => c = d

\* J6. One identity start: first use creates exactly one key per device,
\* even if several tabs open at once.
OneDeviceKey == keyStore <= 1

\* J3. Atomic: a user action is reported done only after its record is on
\* disk. A crash leaves the whole entry or nothing: WriteEntry is one event.
ResolvedIsOnDisk == appendResolved \subseteq OnDisk

\* One store keyed by record id (5.4): each record is in the journal once.
UniqueIds == \A i, j \in DOMAIN journal : journal[i].id = journal[j].id => i = j

\* J4. Kept until acknowledged, journal half: nothing removes a held record
\* or moves it relative to the other held records (their order is J7's).
\* Acknowledged records are not covered: how long a device keeps them is a
\* parameter (7.4, Honest limits; 16).
HeldNeverRemoved ==
    [][\A r \in Held :
         /\ r \in OnDisk'
         /\ \A s \in Held : Pos(r) < Pos(s) => (Pos(r))' < (Pos(s))']_vars

\* J4, state half: a held entry leaves held only by an acknowledgement that
\* names its id, and keeps the answer that acknowledgement carried.
HeldLeavesOnlyByAck ==
    [][\A i \in DOMAIN journal :
         (journal[i].state = "Held" /\ journal'[i].state # "Held") =>
            /\ journal'[i].state = "Acknowledged"
            /\ \E resp \in responsesInFlight : \E k \in DOMAIN resp.answers :
                  resp.answers[k].id = journal[i].id
                  /\ resp.answers[k].answer = journal'[i].answer]_vars

\* Acknowledged is final: an overlapping cycle's stale response cannot move
\* an entry back to held or rewrite its answer (5.4).
AckIsFinal ==
    [][journalEpoch' = journalEpoch =>
         \A i \in DOMAIN journal :
            journal[i].state = "Acknowledged" => journal'[i] = journal[i]]_vars

\* J4's other exception (5, A new epoch): hearing a higher epoch returns
\* every acknowledged record to held, in its place, with no answer.
NewEpochReoffers ==
    [][journalEpoch' > journalEpoch =>
         \A i \in DOMAIN journal :
            journal[i].state = "Acknowledged" =>
               \/ journal'[i] = [journal[i] EXCEPT !.state = "Held", !.answer = None]
               \/ journal'[i].state = "Acknowledged"   \* re-acknowledged by the same reply
                  /\ \E resp \in responsesInFlight : resp.epoch = journalEpoch'
                        /\ \E k \in DOMAIN resp.answers : resp.answers[k].id = journal[i].id]_vars

\* J7, as sent: every post lists its records in journal order, with every
\* temporary score after every other record (5, Backlogs; 6, Order).
SendsInOrder ==
    \A p \in PostsOnWire : \A i, j \in DOMAIN p.records : i < j =>
        LET a == p.records[i]
            b == p.records[j]
        IN /\ (a \notin Score /\ b \notin Score) => Pos(a) < Pos(b)
           /\ ~(a \in Score /\ b \notin Score)

-----------------------------------------------------------------------------
(* Requirements: the ledger's intake (7.1).                                *)

\* L3. Safe to repeat: delivering a record already held changes nothing and
\* gets the answer it got the first time (insert-if-absent, 7.4).
\* Within an epoch: a restore loses rows (7.4, Honest limits).
StoredIsWriteOnce ==
    [][serverEpoch' = serverEpoch =>
         \A r \in Stored : r \in DOMAIN recordsTable' /\ recordsTable'[r] = recordsTable[r]]_vars

RepeatsGetFirstAnswer ==
    [][\A resp \in responsesInFlight' \ responsesInFlight : \A k \in DOMAIN resp.answers :
         resp.answers[k].id \in Stored =>
            resp.answers[k].answer = recordsTable[resp.answers[k].id].answer]_vars

\* Arrival numbers count stored records, each record once.
ArrivalsNumbered ==
    /\ {recordsTable[r].arrival : r \in Stored} = 1..Cardinality(Stored)

\* Only the device's journal feeds the server in this model: nothing is
\* stored that is not on disk (no second sender).
StoredIsFromJournal == Stored \subseteq OnDisk

\* What the device kept is what the server stored first: under any overlap
\* of cycles, an acknowledged entry's answer is the records table's answer.
\* (Once the device has heard the server's epoch: before that it may still
\* hold acknowledgements of records a restore lost.)
AckedAgreesWithServer ==
    journalEpoch = serverEpoch =>
    \A i \in DOMAIN journal : journal[i].state = "Acknowledged" =>
        journal[i].id \in Stored /\ journal[i].answer = recordsTable[journal[i].id].answer

\* Overlapping cycles never change the outcome (5.4, 5.5 Lock takeover):
\* once nothing is held, the server holds exactly what was committed, with
\* the answers the device kept: the end state of a run with no overlap.
SettledAgrees ==
    (drawn = Rec /\ Held = {} /\ journalEpoch = serverEpoch) =>
        /\ Stored = OnDisk
        /\ \A i \in DOMAIN journal : journal[i].answer = recordsTable[journal[i].id].answer

\* J7, as arrived, where it matters (D24; 6, Order): a request or grant
\* signature is first stored only after every request, grant signature and
\* player record the device held ahead of it: what its judgment can read.
\* So it is never decided before something it may depend on. Results and
\* scores may arrive in any order: the ledger reaches the same state either
\* way (L4).
RequestsArriveInOrder ==
    \A a \in OnDisk \cap (Judged \cup Player), b \in OnDisk \cap Judged :
        (Pos(a) < Pos(b) /\ b \in Stored) =>
            a \in Stored /\ recordsTable[a].arrival < recordsTable[b].arrival

\* J7, the other way (1, item 2; 5.5 "the same as with no faults"; 7, intake
\* step 4 "of any kind"): nothing the device took after a request or grant
\* signature, of any kind (a temporary score too), from an account whose
\* authority it changes, reaches the server before it, so neither a budget
\* running out nor a restore can move a record to the other side of that
\* account's removal. Other accounts' records may.
NothingOvertakesARequest ==
    \A b \in OnDisk \cap Judged, a \in OnDisk :
        (Pos(b) < Pos(a) /\ Signer(a) \in Changes(b) /\ a \in Stored) =>
            b \in Stored /\ recordsTable[b].arrival < recordsTable[a].arrival

\* 7, Answers: a signature on a grant is held or refused, never applied.
GrantsNeverApplied == \A r \in Stored \cap Grant : recordsTable[r].answer # "Applied"

-----------------------------------------------------------------------------
(* Requirements: liveness, under Fairness (LiveSpec).                      *)

\* J4 with section 10: every record that reaches the journal is eventually
\* acknowledged ("the journal holds the record and the loop delivers it
\* when a connection returns"), however the faults fell.
Acknowledged(r) == r \in OnDisk /\ journal[Pos(r)].state = "Acknowledged"
EventuallyAcknowledged == \A r \in Rec : (r \in OnDisk) ~> Acknowledged(r)

\* An append that has started finishes: commit() and intake() return, or
\* the context crashes. Nothing holds the append lock for ever.
AppendsFinish == \A c \in Ctx : (appendStep[c] # "Idle") ~> (appendStep[c] = "Idle")

-----------------------------------------------------------------------------
(* Consistency witness. TLC must reach a settled state in which every      *)
(* requirement above holds and the run was not trivial: a frozen tab's     *)
(* lock was taken over, a second fault happened, and a carried record is   *)
(* on disk. JournalWitness.cfg checks NotWitness as an invariant and       *)
(* expects TLC to report it violated, which proves such a state reachable. *)
Witness ==
    /\ Done
    /\ takeovers > 0 /\ faults >= 2
    /\ Carried \cap OnDisk # {}
    /\ OneAppender /\ OneDeviceKey /\ ResolvedIsOnDisk /\ UniqueIds
    /\ ArrivalsNumbered /\ StoredIsFromJournal /\ AckedAgreesWithServer /\ SettledAgrees
NotWitness == ~Witness

=============================================================================
