------------------------------ MODULE JournalFlood -----------------------------
(***************************************************************************)
(* The cost of the J7 rule, kept on record (README, finding 3).            *)
(*                                                                         *)
(* Journal.tla counts another key's budget running out as one of this      *)
(* device's faults, so it happens only a bounded number of times: that is  *)
(* the assumption under which EventuallyAcknowledged holds. Here that key  *)
(* (a busy scorer, say) can run out again after every refill, at no cost.  *)
(* Then a request of this device that sits behind one of that key's        *)
(* records is told RetryLater every time, and is never acknowledged. That  *)
(* is the rule working as intended: the request may depend on the record   *)
(* ahead of it, so it waits for it. JournalFlood.cfg expects the failure.  *)
(***************************************************************************)
EXTENDS Journal

\* The other signer's budget runs out again (not this device's fault).
OtherKeyBusy ==
    /\ signerBudget["other"] = "Available"
    /\ signerBudget' = [signerBudget EXCEPT !["other"] = "Exhausted"]
    /\ UNCHANGED <<deviceVars, ctxVars, lockVars, netVars, recordsTable, serverEpoch, modelVars>>

FloodSpec == Init /\ [][Next \/ OtherKeyBusy]_vars /\ Fairness

\* The device's own records: commit() said done, so they must reach the server.
OwnEventuallyAcknowledged == \A r \in Own : (r \in OnDisk) ~> Acknowledged(r)

=============================================================================
