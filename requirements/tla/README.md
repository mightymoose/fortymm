# TLA+ specs

`Journal.tla` models one device's journal, its sync loop and the server's parcel intake, from
`DESIGN-primitives.md` sections 5 (Journal), 6 (Parcel) and 7 (Ledger): 2 tabs and the service
worker, the two Web Locks (with a frozen tab's sync lock taken over), crashes at any step, a
network that loses, repeats, delays and reorders, and a server that crashes mid-post and rate
limits per signing key. Each action is one real-world event, so traces can drive tests.

Run every check with `./bin/mise run requirements:tla` (about 3 hours; one config with
`./bin/mise run requirements:tla Journal.cfg`). Generate JSON test traces with
`./bin/mise run requirements:tla-simulate -- --num 100 --seed 42` (into `traces/`, or
`--out <dir>`); a check run never touches them. Slower checks that are worth running now and
then, such as before a release, are in `deep/`: `./bin/mise run requirements:tla-deep` runs
`Journal.cfg` with 3 faults, and the liveness check with 2 tabs or at 4 records.

| Config | What it shows | Time |
|---|---|---|
| `Journal.cfg` | Every safety property, exhaustively, at 4 records and 2 faults | about 30 min |
| `JournalLiveness.cfg` | Every saved record is eventually acknowledged; every save finishes (one tab and the service worker, 3 records) | about 1 hour |
| `JournalOrderBatch3.cfg` | The J7 rule with 3 records per post, where it has room to go wrong | about 2 min |
| `JournalRestore.cfg` | A server restored from a backup: nothing is stored ahead of a lost record it depends on, and the device ends agreeing with the server | about 2 min |
| `JournalLivenessRestore.cfg` | `JournalLiveness.cfg` with one restore: every record is acknowledged again after a restore loses it | about 1 hour 15 min |
| `JournalRestoreScore.cfg`, `JournalRestoreGrant.cfg`, `JournalRestoreNamed.cfg` | `JournalRestore.cfg` with a temporary score, a grant signature, or a request that names another account | under 1 min each |
| `JournalRestoreTwice.cfg` | Two restores, so a device can jump from epoch 1 straight to 3 | under 1 min |
| `JournalWitness.cfg` | The requirements can all hold at once, in a run where a lot went wrong | seconds |
| `JournalOrderNoWait.cfg` | Without the server's J7 rule, a request can be decided too early (expected to fail) | seconds |
| `JournalOrderOneSigner.cfg` | With one signing key, the J7 rule isn't needed | seconds |
| `JournalFlood.cfg` | The J7 rule's cost: a busy key can hold a request back for ever (expected to fail) | seconds |
| `JournalSim.cfg` | A short simulation smoke run; the larger bounds used for trace generation | seconds |

## Findings for the implementation

1. **The api must keep a request in its place (J7).** Rate limits are per signing key, and a
   journal can hold records from more than one key (carried records), so within one post one
   record can be told "retry later" while another is stored. A request is decided when it
   arrives, so the rule is, within a post:
   - a request after a request, grant signature or player record told `RetryLater` gets
     `RetryLater` too (it may depend on it). A held-back result or score holds back no request:
     a judgment can't read them, so one stuck score doesn't stall every request behind it;
   - every record after a request or grant signature told `RetryLater`, signed by a key of an
     account whose authority it changes (its signer's own, and every account it names: a join,
     a handover, a staff suspension), gets `RetryLater` too (a removal such as a revoke cuts off
     only those accounts' records that arrive after it, DESIGN 1 item 2). Other accounts'
     records carry on, so one bad entry doesn't block everyone's. A server that forgets the
     named accounts lets the other account's record be stored ahead of the request (TLC).

   Grant signatures are judged like requests for order, but answered `Holds` or `Refused` (too
   old), never applied (`GrantsNeverApplied`).

   Other records are stored as usual (L4). `JournalOrderNoWait.cfg` shows the first half going
   wrong without the rule; `JournalOrderBatch3.cfg` checks both halves with room for them to
   differ from weaker rules. A server that forgets player records in the first half lets a
   request be judged before a player record it depends on (TLC, 11 steps).
2. **The cost of that rule: a busy key can hold a request back.** If the request sits behind a
   request or player record from another key, and that key keeps running out of budget whenever this device
   posts, the request waits for ever. That is the rule working as intended (the device can't
   tell whether the request depends on that record), and budgets refill, so in practice it is a
   delay. Liveness is checked on the assumption that other keys eventually have budget when
   this device posts. `JournalFlood.cfg` shows what happens otherwise.
3. **The client's fetch timeout must outlast the server's answer.** If the sync cycle gives up
   just before the response arrives, it resends, gives up again, and can loop for ever, though
   the server stored the record the first time. Make the timeout generous, or grow it with each
   retry along with the backoff. (Found by `JournalLiveness.cfg`.)
4. **Taking in a record the journal already holds changes nothing.** The same QR code scanned
   twice, or a phone showing back the whole state including this device's own records, must
   leave the existing entry exactly as it is: not added a second time, and not reset from
   acknowledged to held (as an IndexedDB `put` would). `intake()` still resolves.

5. **A restore needs both halves of the epoch rule.** After the server is restored from a
   backup, a device that hasn't heard yet can send a record whose request (a release, say) the
   server lost; without the server's rule ("retry later" for everything new in a parcel from an
   older epoch) that record is stored ahead of it (TLC, 15 steps). A device that doesn't turn its
   acknowledged records back to held on a new epoch ends believing the server holds what it lost
   (14 steps). The `JournalRestore*.cfg` configs check the rule, and
   `JournalLivenessRestore.cfg` that every record is acknowledged again afterwards; the other
   configs have no restores. Not covered: a record sent twice in one parcel (the journal never
   holds a record twice, so a parcel never does), liveness with a restore and 2 tabs, and a
   parcel from an epoch higher than the server's (each restore raises the epoch past every one
   given out before, so a device is never ahead of the server).

## Bounds and toolchain

Exhaustive checks use small bounds; the simulation config uses larger ones (3 tabs and the
service worker, 6 records, 6 faults, at most 2 crashes per trace so the network faults get
their share). Faults are one combined budget, so the exhaustive checks cover every combination
of up to 2. TLC is v1.8.0 (its GitHub release is marked prerelease), because the
CommunityModules `Json` module, used to write traces, does not load on 1.7.4. The `check-tla`
service runs without a network, so it works even when Docker has no address pool left.
