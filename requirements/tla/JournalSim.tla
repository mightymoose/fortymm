----------------------------- MODULE JournalSim -----------------------------
(***************************************************************************)
(* Journal.tla for TLC's simulation mode, to generate tests.               *)
(*                                                                         *)
(* The first step, Init, lists every record with its kind, signer and the *)
(* accounts it names (Records below).                                      *)
(*                                                                         *)
(* Adds one model-only variable, `history`: for each step, the event that  *)
(* produced it, with its parameters, e.g.                                  *)
(*   [action |-> "SendParcel", context |-> t1, parcel |-> <<r3, r1>>]      *)
(* and a snapshot of the implementation's state after it. A driver reads   *)
(* each step as one real-world event to perform or one fault to inject,    *)
(* and can compare the real system with the snapshot. Every safety         *)
(* property of Journal.tla is still checked on every step.                 *)
(*                                                                         *)
(* Each trace is written as JSON to TraceDir/trace-<n>.json when it        *)
(* reaches Done, or SimDepth steps; a post the server handles carries its  *)
(* outcome (PostResults in Journal.tla), and the run ends by writing the   *)
(* counts to TraceDir/counts.json. The fixed set every test uses is       *)
(* written by ./bin/mise run requirements:tla-traces (scripts/traces.sh;  *)
(* format in README.md).                                                   *)
(* (TLC 1.7.4 has no TLCExt!Trace, so the trace is kept here.)             *)
(***************************************************************************)
EXTENDS Journal, Json

CONSTANTS
    SimDepth,   \* the -depth TLC is run with: a trace that long is written out
    TraceDir,   \* where traces are written (inside the container)
    SimCrashes, \* sampling bias: crashes per trace at most (see SimEvents)
    SimTraces   \* the number of traces TLC is run for (num=): the last one writes the counts

VARIABLE history  \* model-only: <<[event, state]>> for every step so far

simVars == <<vars, history>>

\* The implementation's state, shaped for JSON: per-context rows, records-table
\* rows and posts with their copies, rather than functions keyed by model values.
Snapshot ==
    [journal |-> journal,
     keyStore |-> keyStore,
     journalEpoch |-> journalEpoch,
     appendResolved |-> appendResolved,
     contexts |-> {[context |-> c, appendStep |-> appendStep[c],
                    appendRecord |-> appendRecord[c], cycleStep |-> cycleStep[c],
                    cycleBatch |-> cycleBatch[c], frozen |-> frozen[c]] : c \in Ctx},
     appendLockHolder |-> appendLockHolder,
     syncLockHolder |-> syncLockHolder,
     postsInFlight |-> {[post |-> p, copies |-> postsInFlight[p]] : p \in PostsOnWire},
     responsesInFlight |-> responsesInFlight,
     recordsTable |-> {[id |-> r, answer |-> recordsTable[r].answer,
                        arrival |-> recordsTable[r].arrival] : r \in Stored},
     signerBudget |-> signerBudget,
     serverEpoch |-> serverEpoch]

\* Record the step: the event and the state it led to.
Step(e) == history' = Append(history, [event |-> e, state |-> Snapshot'])

\* What each record is, so a driver can make it without reading the config:
\* its kind (a temporary score, a request, a grant signature, a player
\* record, or another record such as a result), the key that signs it
\* ("device", or "other": a record this device carries), and the accounts it
\* names besides its signer's (a join, a handover, a staff suspension).
RoleOf(r) == IF r \in Score THEN "Score" ELSE IF r \in Request THEN "Request"
             ELSE IF r \in Grant THEN "Grant" ELSE IF r \in Player THEN "Player" ELSE "Other"
Records == {[id |-> r, kind |-> RoleOf(r), signer |-> Signer(r),
             names |-> IF r \in NamesOther THEN Keys \ {Signer(r)} ELSE {}] : r \in Rec}

\* Events counted by the traces they appear in.
Events == <<"BeginCommit", "BeginIntake", "CreateDeviceKey", "WriteEntry", "AppendReturns",
            "StartCycle", "TakeOverLock", "SendParcel", "NothingToSend", "ReceiveResponse",
            "AbandonFetch", "PullSeesEpoch", "Crash", "Freeze", "Resume",
            "DuplicatePost", "DropPost", "DropResponse",
            "HandlePost", "BudgetExhausted", "BudgetRefilled", "RestoreServer">>
\* Every count: finished traces; traces with each event; traces with a crash
\* in the middle of a save (commit or intake) or of a sync cycle, and with a
\* server crash mid-post; and, over all posts, the posts handled, the stale
\* posts (some new record held back as stale), and the records held back for
\* each reason.
Counters == <<"Finished">> \o Events \o
            <<"CrashDuringSave", "CrashDuringCycle", "ServerCrashMidPost",
              "Posts", "StalePosts", "HeldStale", "HeldBudget", "HeldWaitsBehind",
              "HeldWaitsForAccount">>

\* TLC registers: for count i, register i holds the total over the traces
\* before the current one, and register N + i what the current trace adds;
\* register 2N + 1 is the number of the trace that is. (TLC computes the
\* initial state once, so they start at 0 once.)
N == Len(Counters)
SimInit == Init /\ history = <<[event |-> [action |-> "Init", records |-> Records],
                                state |-> Snapshot]>>
           /\ \A i \in 1..(2 * N + 1) : TLCSet(i, 0)

\* How many times an event has happened in this trace so far.
Happened(a) == Len(SelectSeq(history, LAMBDA h : h.event.action = a))

\* Journal's Next, disjunct for disjunct, each naming its event. Finished is
\* left out, and a trace stops once Done: after that only no-op re-scans and
\* stale deliveries can happen, which add length and nothing a test needs.
SimEvents ==
    \/ \E c \in Ctx, r \in Rec : BeginCommit(c, r)
          /\ Step([action |-> "BeginCommit", context |-> c, record |-> r])
    \/ \E c \in Ctx, r \in Rec : BeginIntake(c, r)
          /\ Step([action |-> "BeginIntake", context |-> c, record |-> r])
    \/ \E c \in Ctx : CreateDeviceKey(c)
          /\ Step([action |-> "CreateDeviceKey", context |-> c])
    \/ \E c \in Ctx : WriteEntry(c)
          /\ Step([action |-> "WriteEntry", context |-> c, record |-> appendRecord[c]])
    \/ \E c \in Ctx : AppendReturns(c)
          /\ Step([action |-> "AppendReturns", context |-> c, record |-> appendRecord[c]])
    \/ \E c \in Ctx : StartCycle(c)
          /\ Step([action |-> "StartCycle", context |-> c])
    \/ \E c \in Ctx : TakeOverLock(c)
          /\ Step([action |-> "TakeOverLock", context |-> c, from |-> syncLockHolder])
    \/ \E c \in Ctx : SendParcel(c, NextBatch(journal, Batch))
          /\ Step([action |-> "SendParcel", context |-> c,
                       parcel |-> NextBatch(journal, Batch)])
    \/ \E c \in Ctx : NothingToSend(c)
          /\ Step([action |-> "NothingToSend", context |-> c])
    \/ \E c \in Ctx, resp \in responsesInFlight : ReceiveResponse(c, resp)
          /\ Step([action |-> "ReceiveResponse", context |-> c, response |-> resp])
    \/ \E c \in Ctx : AbandonFetch(c)
          /\ Step([action |-> "AbandonFetch", context |-> c])
    \/ \E p \in PostsOnWire : \E n \in 0..Len(p.records), j \in Judgments(p) :
          HandlePost(p, n, j)
          /\ Step([action |-> "HandlePost", post |-> p, storedUpTo |-> n,
                   judged |-> {[id |-> r, answer |-> j[r]] : r \in DOMAIN j},
                   results |-> PostResults(p, n, j),
                   crashed |-> n < Len(p.records),
                   responded |-> PostResponded(p, n)])
    \* Sampling bias, simulation only: a budget runs out only while a post is
    \* on the wire. It matters only when a post is handled, and otherwise
    \* random traces spend their whole fault budget on it before any record
    \* exists, leaving none for lost responses and other network faults.
    \/ \E k \in Keys : BudgetExhausted(k) /\ PostsOnWire # {}
          /\ Step([action |-> "BudgetExhausted", key |-> k])
    \/ \E k \in Keys : BudgetRefilled(k)
          /\ Step([action |-> "BudgetRefilled", key |-> k])
    \* Sampling bias, simulation only: at most SimCrashes crashes per trace. A
    \* crash is possible at almost every step, so without a cap it takes most
    \* of the fault budget, and lost responses (5.2) hardly ever appear.
    \/ \E c \in Ctx : Crash(c) /\ Happened("Crash") < SimCrashes
          /\ Step([action |-> "Crash", context |-> c,
                   appendStep |-> appendStep[c], cycleStep |-> cycleStep[c]])
    \/ \E c \in Ctx : Freeze(c)
          /\ Step([action |-> "Freeze", context |-> c])
    \/ \E c \in Ctx : Resume(c)
          /\ Step([action |-> "Resume", context |-> c])
    \/ \E p \in PostsOnWire : DuplicatePost(p)
          /\ Step([action |-> "DuplicatePost", post |-> p])
    \/ \E p \in PostsOnWire : DropPost(p)
          /\ Step([action |-> "DropPost", post |-> p])
    \/ \E resp \in responsesInFlight : DropResponse(resp)
          /\ Step([action |-> "DropResponse", response |-> resp])
    \/ \E k \in 0..(Cardinality(Stored) - 1) : RestoreServer(k)
          /\ Step([action |-> "RestoreServer", kept |-> k])
    \/ \E c \in Ctx : PullSeesEpoch(c)
          /\ Step([action |-> "PullSeesEpoch", context |-> c])

SimNext == ~Done /\ SimEvents

SimSpec == SimInit /\ [][SimNext]_simVars

\* The outcome a post's step carries (results, crashed, responded, written
\* from PostResults in the state the post arrives in) is what HandlePost did
\* in that step: the records table gains exactly the records marked stored,
\* with their answers and arrival numbers, and a response with exactly the
\* results' answers is sent if and only if `responded`. And each record's
\* entry is consistent with the step whether or not a response went out:
\* it names the post's record in its place; `reached` is before the crash
\* point; AlreadyStored exactly for a record the table held, with its stored
\* answer; RetryLater exactly for a record held back; otherwise Holds or its
\* judgment; and stored exactly when reached and neither held nor already
\* stored. (Which reason a held-back record gets is PostResults' own:
\* HandlePost holds a record back without saying why.)
PostResultsMatch ==
    [][Len(history') > Len(history) /\ history'[Len(history')].event.action = "HandlePost" =>
         LET e == history'[Len(history')].event
             res == e.results
             kept == {i \in DOMAIN res : res[i].stored}
             response == [to |-> e.post.from, records |-> e.post.records, epoch |-> serverEpoch,
                          answers |-> [i \in DOMAIN res |-> [id |-> res[i].id, answer |-> res[i].answer]]]
             judgment(r) == IF \E j \in e.judged : j.id = r
                            THEN (CHOOSE j \in e.judged : j.id = r).answer ELSE "Holds"
             held(i) == res[i].reason \notin {"None", "AlreadyStored"}
         IN /\ e.crashed = (e.storedUpTo < Len(e.post.records))
            /\ DOMAIN res = DOMAIN e.post.records
            /\ \A i \in DOMAIN res :
                  /\ res[i].id = e.post.records[i]
                  /\ res[i].reached = (i <= e.storedUpTo)
                  /\ (res[i].reason = "AlreadyStored") = (res[i].id \in Stored)
                  /\ res[i].id \in Stored => res[i].answer = recordsTable[res[i].id].answer
                  /\ held(i) = (res[i].answer = "RetryLater")
                  /\ res[i].reason = "None" => res[i].answer = judgment(res[i].id)
                  /\ res[i].stored = (res[i].reached /\ res[i].reason = "None")
            /\ DOMAIN recordsTable' = Stored \cup {res[i].id : i \in kept}
            /\ \A i \in kept : recordsTable'[res[i].id] = [answer |-> res[i].answer,
                                                          arrival |-> res[i].arrival]
            /\ IF e.responded THEN responsesInFlight' = responsesInFlight \cup {response}
               ELSE responsesInFlight' = responsesInFlight]_simVars

\* Coverage in simulation: a trace stops only in a finished state. (Run with
\* -deadlock, since a finished state has no successor here.)
StopsOnlyWhenDone == Done \/ ENABLED SimNext

-----------------------------------------------------------------------------
(* Counts and floors, so a change to the spec cannot quietly thin the set. *)
(* Each finished trace adds to the counts, kept in TLC registers (one per  *)
(* count, carried from trace to trace: run with one worker). The last      *)
(* trace writes them to TraceDir/counts.json; scripts/traces.sh checks   *)
(* them against JournalSim.floors.                                        *)

RECURSIVE SumSeq(_)
SumSeq(s) == IF s = <<>> THEN 0 ELSE Head(s) + SumSeq(Tail(s))

\* What the trace so far adds to count `name`.
TraceCount(name) ==
    LET steps == [i \in DOMAIN history |-> history[i].event]
        posts == SelectSeq(steps, LAMBDA e : e.action = "HandlePost")
        crashes == SelectSeq(steps, LAMBDA e : e.action = "Crash")
        some(b) == IF b THEN 1 ELSE 0
        held(r) == SumSeq([i \in DOMAIN posts |->
                       Cardinality({k \in DOMAIN posts[i].results : posts[i].results[k].reason = r})])
    IN CASE name = "Finished" -> some(Done)
         [] name = "CrashDuringSave" -> some(\E i \in DOMAIN crashes : crashes[i].appendStep # "Idle")
         [] name = "CrashDuringCycle" -> some(\E i \in DOMAIN crashes : crashes[i].cycleStep # "Idle")
         [] name = "ServerCrashMidPost" -> some(\E i \in DOMAIN posts : posts[i].crashed)
         [] name = "Posts" -> Len(posts)
         [] name = "StalePosts" ->
               Cardinality({i \in DOMAIN posts : \E k \in DOMAIN posts[i].results :
                               posts[i].results[k].reason = "Stale"})
         [] name = "HeldStale" -> held("Stale")
         [] name = "HeldBudget" -> held("Budget")
         [] name = "HeldWaitsBehind" -> held("WaitsBehind")
         [] name = "HeldWaitsForAccount" -> held("WaitsForAccount")
         [] OTHER -> some(\E i \in DOMAIN steps : steps[i].action = name)

Counts == [n \in Range(Counters) |->
              LET i == CHOOSE i \in DOMAIN Counters : Counters[i] = n IN TLCGet(i) + TLCGet(N + i)]

\* In simulation TLC checks every successor of a state, not only the one it
\* goes on with, so a finished state can be checked, and its trace written,
\* more than once for one trace number; the file keeps the last write. So a
\* finished trace's counts are held as the current trace's, replaced by each
\* later write, and added to the totals when the next trace finishes.
Counted ==
    LET k == TLCGet("stats").traces
    IN /\ TLCGet(2 * N + 1) # k => \A i \in 1..N : TLCSet(i, TLCGet(i) + TLCGet(N + i))
       /\ \A i \in 1..N : TLCSet(N + i, TraceCount(Counters[i]))
       /\ TLCSet(2 * N + 1, k)

\* Not a requirement: writes the trace out once it is finished or full
\* length, and counts a finished one. Always TRUE. A later write of the
\* same trace replaces the file with the longer trace.
\* (-depth D lets a trace reach D + 1 states, so the writer fires from
\* SimDepth on, and the last write holds every state.) TLC numbers traces
\* from 1, and reads N while the Nth is generated.
TraceWritten ==
    (Done \/ TLCGet("level") >= SimDepth) =>
        /\ JsonSerialize(TraceDir \o "/trace-" \o ToString(TLCGet("stats").traces) \o ".json",
                         history)
        /\ Done => Counted
        /\ TLCGet("stats").traces = SimTraces => JsonSerialize(TraceDir \o "/counts.json", Counts)

=============================================================================
