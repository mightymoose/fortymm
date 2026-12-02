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
(* reaches Done, or SimDepth steps. Run it with                            *)
(* ./bin/mise run requirements:tla-simulate (see mise-tasks/requirements). *)
(* (TLC 1.7.4 has no TLCExt!Trace, so the trace is kept here.)             *)
(***************************************************************************)
EXTENDS Journal, Json

CONSTANTS
    SimDepth,   \* the -depth TLC is run with: a trace that long is written out
    TraceDir,   \* where traces are written (inside the container)
    SimCrashes  \* sampling bias: crashes per trace at most (see SimEvents)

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

SimInit == Init /\ history = <<[event |-> [action |-> "Init", records |-> Records],
                                state |-> Snapshot]>>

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
                   judged |-> {[id |-> r, answer |-> j[r]] : r \in DOMAIN j}])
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
          /\ Step([action |-> "Crash", context |-> c])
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

\* Coverage in simulation: a trace stops only in a finished state. (Run with
\* -deadlock, since a finished state has no successor here.)
StopsOnlyWhenDone == Done \/ ENABLED SimNext

\* Not a requirement: writes the trace out once it is finished or full
\* length. Always TRUE. A later write of the same trace replaces the file
\* with the longer trace. (-depth D lets a trace reach D + 1 states, so the
\* writer fires from SimDepth on, and the last write holds every state.)
TraceWritten ==
    (Done \/ TLCGet("level") >= SimDepth) =>
        JsonSerialize(TraceDir \o "/trace-" \o ToString(TLCGet("stats").traces) \o ".json",
                      history)

=============================================================================
