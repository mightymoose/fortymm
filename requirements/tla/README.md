# TLA+ specs

`Journal.tla` models one device's journal, its sync loop and the server's parcel intake, from
`DESIGN-primitives.md` sections 5 (Journal), 6 (Parcel) and 7 (Ledger): 2 tabs and the service
worker, the two Web Locks (with a frozen tab's sync lock taken over), crashes at any step, a
network that loses, repeats, delays and reorders, and a server that crashes mid-post and rate
limits per signing key. Each action is one real-world event, so traces can drive tests.

Run every check with `./bin/mise run requirements:tla` (3 hours 23 minutes on the last run; one
config with `./bin/mise run requirements:tla Journal.cfg`). Slower checks that are worth running
now and then, such as before a release, are in `deep/`: `./bin/mise run requirements:tla-deep`
runs `Journal.cfg` with 3 faults, and the liveness check with 2 tabs or at 4 records.

| Config | What it shows | Time |
|---|---|---|
| `Journal.cfg` | Every safety property but `GrantsNeverApplied` (it has no grant signature), exhaustively, at 4 records and 2 faults | 30 min |
| `JournalLiveness.cfg` | Every saved record is eventually acknowledged; every save finishes (one tab and the service worker, 3 records) | 1 h 6 min |
| `JournalLivenessRestore.cfg` | `JournalLiveness.cfg` with one restore: every record is acknowledged again after a restore loses it | 1 h 37 min |
| `JournalLivenessWaits.cfg` | A request held back behind another key's player record is still eventually acknowledged | 1 min |
| `JournalOrderBatch3.cfg` | The J7 rule for a request that names another account: that account's later records wait behind it | 2 min |
| `JournalOrderOwnAfter.cfg` | The J7 rule in a 3-record post: the device's record after its held-back request waits too, and a request waits behind any earlier held-back record, not just the one before it | 19 s |
| `JournalOrderCarriedGrant.cfg` | The J7 rule for another phone's grant signature (DESIGN 7.5, Waiting behind a retry) | 1 min |
| `JournalOrderCarriedRequest.cfg` | The J7 rule for another account's request | 33 s |
| `JournalOrderOneSigner.cfg` | With one signing key, the order holds without the J7 rule | 51 s |
| `JournalOrderNoWait.cfg` | Without the J7 rule, a request can be decided too early (expected to fail) | 1 s |
| `JournalRestore.cfg` | A server restored from a backup: nothing is stored ahead of a lost record it depends on, and the device ends agreeing with the server | 25 s |
| `JournalRestoreScore.cfg`, `JournalRestoreGrant.cfg`, `JournalRestoreNamed.cfg` | `JournalRestore.cfg` with a temporary score, a grant signature, or a request that names another account | 26 to 39 s |
| `JournalRestoreTwice.cfg` | Two restores, so a device can jump from epoch 1 straight to 3 | 26 s |
| `JournalWitness.cfg` | The requirements can all hold at once, in a run where a lot went wrong | 3 s |
| `JournalFlood.cfg` | The J7 rule's cost: a busy key can hold a request back for ever (expected to fail) | 1 s |
| `JournalSim.cfg` | A short simulation smoke run; the larger bounds used for trace generation | 1 s |

## Every check can fail

`mutants/` holds 40 wrong versions of `Journal.tla`, each a small change a real implementation
could make: a server that judges a repeated request again, a device that keeps its
acknowledgements after a restore, a server that forgets the accounts a request names, and so on.
Each names the config that must catch it and the check that must fail.
`./bin/mise run requirements:tla-mutants` runs them all (3 min 41 s on the last run) and fails if
any one goes uncaught. Every config above has at least one, except `JournalOrderNoWait.cfg`,
which is itself a wrong version (the J7 rule turned off), and every property is caught at least
once.

Two things the wrong versions showed:
- The deadlock check in the safety configs cannot fail. They let a record be taken in again
  without limit, so some step is always possible. The liveness configs and `JournalSim.cfg`
  allow one re-intake per record (`ReIntakeOnce`), and there a stuck sync cycle is caught
  (`mutants/JournalLiveness-KeepsSyncLock.mutant`, `mutants/JournalSim-KeepsSyncLock.mutant`).
- `JournalOrderBatch3.cfg` does not catch a server that looks only at the record just before a
  request; `JournalOrderOwnAfter.cfg` does.

The deep configs have no wrong versions of their own: they check the same properties as
`Journal.cfg` and `JournalLiveness.cfg` at larger bounds.

## Test traces

`./bin/mise run requirements:tla-simulate -- --num 100 --seed 42` writes JSON test traces to
`traces/` (not committed). It replaces only the `trace-*.json` files there, takes no other
output folder, and stops at the first failure: a bad argument, a config it cannot pin, a TLC
error or violated property, or fewer traces than asked for. A check run never touches them.

Each trace is a list of steps, each an event and the state after it. The first step, `Init`,
lists every record: its `kind` (`Score`, `Request`, `Grant`, `Player`, or `Other`, such as a
result), its `signer` (`device`, or `other` for a record this device carries) and the accounts
it `names` besides its signer's. Of the 100 traces from seed 42, 31 have a restore, 71 a lock
takeover, 12 an epoch heard through a pull, 54 a key running out of budget, and all 100 a crash.

## Findings for the implementation

1. **The api must keep a request in its place (J7).** Rate limits are per signing key, and a
   journal can hold records from more than one key (carried records), so within one post one
   record can be told "retry later" while another is stored. A request is decided when it
   arrives, so the rule is, within a post:
   - a request or grant signature after a request, grant signature or player record told
     `RetryLater` gets `RetryLater` too (it may depend on it). A held-back result or score holds
     back no request: a judgment can't read them, so one stuck score doesn't stall every request
     behind it;
   - every record after a request or grant signature told `RetryLater`, signed by a key of an
     account whose authority it changes (its signer's own, and every account it names: a join,
     a handover, a staff suspension), gets `RetryLater` too, whatever its kind (a removal such
     as a revoke cuts off only those accounts' records that arrive after it, DESIGN 1 item 2).
     Other accounts' records carry on, so one bad entry doesn't block everyone's.

   Grant signatures are judged like requests for order, but answered `Holds` or `Refused` (too
   old), never applied (`GrantsNeverApplied`).

   Other records are stored as usual (L4). Each part of the rule has a wrong version that leaves
   it out, and a config that catches it: forgetting player records (`Journal.cfg`), grant
   signatures (`JournalOrderCarriedGrant.cfg`), requests (`JournalOrderCarriedRequest.cfg`), the
   named accounts (`JournalOrderBatch3.cfg`) or the signer's own account
   (`JournalOrderOwnAfter.cfg`). `JournalOrderNoWait.cfg` turns the whole rule off. With one
   signing key the rule isn't needed (`JournalOrderOneSigner.cfg`): a budget runs out for every
   record of a post or none.
2. **The cost of that rule: a busy key can hold a request back.** If the request sits behind a
   request or player record from another key, and that key keeps running out of budget whenever
   this device posts, the request waits for ever. That is the rule working as intended (the
   device can't tell whether the request depends on that record), and budgets refill, so in
   practice it is a delay. Liveness is checked on the assumption that other keys eventually have
   budget when this device posts (`JournalLivenessWaits.cfg`, where the request is held back).
   `JournalFlood.cfg` shows what happens otherwise. A server must also never store the "retry
   later" it gave: a held-back request would then be told "retry later" for ever
   (`mutants/JournalLivenessWaits-StoreRetryLater.mutant`).
3. **The client's fetch timeout must outlast the server's answer.** If the sync cycle gives up
   just before the response arrives, it resends, gives up again, and can loop for ever, though
   the server stored the record the first time. Make the timeout generous, or grow it with each
   retry along with the backoff. (Found by `JournalLiveness.cfg`.)
4. **Taking in a record the journal already holds changes nothing.** The same QR code scanned
   twice, or a phone showing back the whole state including this device's own records, must
   leave the existing entry exactly as it is: not added a second time, and not reset from
   acknowledged to held or moved to the end (as an IndexedDB `put` would,
   `mutants/Journal-PutMovesToEnd.mutant`). `intake()` still resolves.

5. **A restore needs both halves of the epoch rule.** After the server is restored from a
   backup, a device that hasn't heard yet can send a record whose request (a release, say) the
   server lost; without the server's rule ("retry later" for everything new in a parcel from an
   older epoch, scores and other accounts' records included) that record is stored ahead of it
   (`mutants/JournalRestore-NoStaleRule.mutant`, `-StaleSkipsScores`, `-StaleOwnOnly`). A device
   that doesn't turn its acknowledged records back to held on a new epoch ends believing the
   server holds what it lost (`mutants/JournalRestore-NoReset.mutant`), and so does one that
   treats only its own epoch plus one as new (`mutants/JournalRestoreTwice-EpochStep.mutant`).
   The device must store the newest epoch it hears, or its parcels are refused for ever after a
   restore (`mutants/JournalLivenessRestore-FirstEpochOnly.mutant`). The `JournalRestore*.cfg`
   configs check the rule, and `JournalLivenessRestore.cfg` and `JournalLivenessWaits.cfg` that
   every record is acknowledged again afterwards; the other configs have no restores. Not
   covered: a record sent twice in one parcel (the journal never holds a record twice, so a
   parcel never does), liveness with a restore and 2 tabs, and a parcel from an epoch higher
   than the server's (each restore raises the epoch past every one given out before, so a device
   is never ahead of the server).

## Bounds and toolchain

Exhaustive checks use small bounds; the simulation config uses larger ones (3 tabs and the
service worker, 6 records, 6 faults, at most 2 crashes per trace so the network faults get
their share). Faults are one combined budget, so the exhaustive checks cover every combination
of up to 2. TLC is v1.8.0 (its GitHub release is marked prerelease), because the
CommunityModules `Json` module, used to write traces, does not load on 1.7.4. The `check-tla`
service runs without a network, so it works even when Docker has no address pool left.
