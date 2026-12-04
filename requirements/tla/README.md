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

`mutants/` holds 44 wrong versions of `Journal.tla`, each a small change a real implementation
could make: a server that judges a repeated request again, a device that keeps its
acknowledgements after a restore, a server that forgets the accounts a request names, a server that answers a record it already holds "retry later" because the parcel is stale, and so on.
Each names the config that must catch it and the check that must fail.
`./bin/mise run requirements:tla-mutants` runs them all (19 min on the last run, with a deep check using the same machine) and fails if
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

Tests replay one fixed set of traces as an oracle: `./bin/mise run requirements:tla-traces`, with
no arguments, writes 5,000 traces of `JournalSim.cfg` (seed 42, at most 200 steps each) to the
Docker volume `tla-traces`, mounted at `/traces`. It takes about 2 minutes when it writes the
set, and about 3 s when the set is already up to date, so a test task can run it every time
first. Nothing is committed and nothing is written to the checkout.

What `/traces` holds:
- `trace-1.json` to `trace-5000.json`, one per trace.
- `counts.json`: how many traces have each event, and the post counts below.
- `MANIFEST.json`: the `fingerprint` of everything the traces depend on, the hashes of those
  inputs, the tool versions, the settings, a `sha256` over all trace files and `counts.json`,
  and the counts.

**Same inputs, same bytes.** Two runs give byte-identical files. They change only when an
input in the manifest changes: `Journal.tla`, `JournalSim.tla`, `JournalSim.cfg`,
`JournalSim.floors`, `scripts/simulate.sh`, `scripts/traces.sh`, the settings, the TLC jar
(1.8.0), the CommunityModules jar (writes the JSON) or the Java version. The task writes the
set again only when the fingerprint, or the hash of the files on disk, differs from the
manifest's, and the fingerprint changes on any edit to those files, even a comment. So a test
does not pin the fingerprint: its test task runs `requirements:tla-traces` first, which
rewrites the set whenever an input changed, and the tests read whatever set is there.

**Floors.** `JournalSim.floors` lists a floor for every count. The task fails, and writes no
manifest, if any count is below its floor, so a change to the spec cannot quietly thin the set.
Any edit to the model moves TLC's random paths, and so the counts, so the floors sit well
under the counts of the set as it stands: about half, and 20 for the rare ones.

| Count | Floor | Today |
|---|---|---|
| Traces that finish | all 5,000 | 5,000 |
| Traces with each of `BeginCommit`, `BeginIntake`, `CreateDeviceKey`, `WriteEntry`, `AppendReturns`, `StartCycle`, `SendParcel`, `ReceiveResponse`, `HandlePost` | 2,500 each | 5,000 each |
| … `TakeOverLock`, `AbandonFetch`, `NothingToSend`, `PullSeesEpoch` | 1,500; 2,000; 150; 200 | 3,330; 4,065; 377; 476 |
| … `Crash`, `Freeze`, `Resume` | 2,500; 1,500; 1,500 | 4,986; 3,871; 3,728 |
| Traces with a crash during a save (commit or intake), during a sync cycle | 2,400; 1,000 | 4,776; 1,962 |
| Traces with each network event: `DuplicatePost` (a repeated post), `DropPost`, `DropResponse` (a lost response) | 700; 800; 250 | 1,501; 1,690; 543 |
| Traces with each server event: `BudgetExhausted` (a key out of budget), `BudgetRefilled`, `RestoreServer` | 1,200; 1,200; 700 | 2,549; 2,549; 1,470 |
| Traces with a server crash part way through a post | 1,200 | 2,443 |
| Posts handled (`Posts`) | 14,000 | 28,221 |
| Stale posts: a parcel from an older epoch holding back a new record (`StalePosts`) | 20 | 33 |
| Records held back as stale (`HeldStale`), over budget (`HeldBudget`), behind a held-back request, grant signature or player record (`HeldWaitsBehind`), or behind a held-back request of their account (`HeldWaitsForAccount`) | 20; 900; 20; 20 | 39; 1,881; 52; 38 |

One rule shows up only once: a record the server already holds, sent in a stale parcel, gets its
stored answer in 1 post of the 5,000. It is covered instead by the exhaustive restore checks
(`mutants/JournalRestore-StaleBeforeAlreadyHeld.mutant`, caught by `RepeatsGetFirstAnswer`) and
by the core's Dafny cases (`core/mutants/intake-cases/held-retried-when-stale.mutant`).

### Format

Each `trace-N.json` is an array of steps, `{"event": {...}, "state": {...}}`, from `Init` to a
finished state: every record drawn, nothing held, every context idle, and the device on the
server's epoch. Model values are strings: contexts `t1` `t2` `t3` (tabs) and `sw` (the service
worker), records `r1` … `r6`, keys `device` and `other`. TLA+ sets and sequences are arrays,
records are objects, and `"None"` means none.

**Events.** Each step's `event` has an `action` and that action's fields. `context` is the tab
or service worker that acts, `record` a record id.

| `action` | Fields | What happens |
|---|---|---|
| `Init` | `records` | The start. `records` lists every record: `id`; `kind` (`Score`, `Request`, `Grant` for a grant signature, `Player`, or `Other`, such as a result); `signer` (`device`, or `other` for a record this device carries); `names`, the accounts it names besides its signer's (a join, a handover, a staff suspension). |
| `BeginCommit` | `context`, `record` | A tab gets the append lock for a person's action and signs the record in memory (`commit()`). |
| `BeginIntake` | `context`, `record` | A context gets the append lock to take in a record signed elsewhere, or one the journal already holds (`intake()`). |
| `CreateDeviceKey` | `context` | First use: the device key is created, inside the append lock. |
| `WriteEntry` | `context`, `record` | The IndexedDB write: the entry appended as held, or left as it is if the journal holds it already. |
| `AppendReturns` | `context`, `record` | `commit()` or `intake()` resolves; the append lock is released. |
| `StartCycle` | `context` | A sync cycle gets the sync lock (only if free). |
| `TakeOverLock` | `context`, `from` | The context steals the sync lock from `from`, a frozen tab. |
| `SendParcel` | `context`, `parcel` | The cycle posts `parcel`, the held records in send order. |
| `NothingToSend` | `context` | The cycle finds nothing held and ends. |
| `ReceiveResponse` | `context`, `response` | The response reaches the open fetch and is applied in one transaction; the lock is released. `response` is as in `responsesInFlight` below. |
| `AbandonFetch` | `context` | The fetch fails or times out; everything stays held. |
| `HandlePost` | `post`, `storedUpTo`, `judged`, `results`, `crashed`, `responded` | The server handles one post (below). |
| `BudgetExhausted`, `BudgetRefilled` | `key` | A signing key's budget runs out, or refills. |
| `Crash` | `context`, `appendStep`, `cycleStep` | The context dies; `appendStep` and `cycleStep` are what it was doing (`Idle` if nothing): a crash during a save has `appendStep` other than `Idle`. |
| `Freeze`, `Resume` | `context` | A tab is frozen mid-cycle, or thaws. |
| `DuplicatePost`, `DropPost` | `post` | The network delivers a post twice, or loses it. |
| `DropResponse` | `response` | The network loses a response after the server committed. |
| `RestoreServer` | `kept` | The server is restored from a backup holding the first `kept` arrivals, and its epoch goes up by one. |
| `PullSeesEpoch` | `context` | A pull tells the device of a newer epoch; acknowledged records go back to held. |

**A post the server handles.** `post` is `{from, records, epoch}`: the sending context, the
record ids in parcel order, and the epoch the device knew (0: none yet). `storedUpTo` is how many
records the server got through before it crashed; it equals the post's length when it did not
crash (`crashed` is false). `judged` is an array of `{id, answer}`, the judgment for each request
(`Applied` or `Refused`) and grant signature (`Holds` or `Refused`) in the post. `results` is the server's
decision, written by the model (`PostResults` in `Journal.tla`, worked out in the state the post
arrives in). On every post, `PostResultsMatch` in `JournalSim.tla` checks it against what
`HandlePost` did in that step: the records stored, with their answers and arrival numbers, the
response sent, and for every record, response or not, its place, `reached`, `AlreadyStored`
with the stored answer, `RetryLater` exactly when held back, and otherwise its judgment. Which
reason a held-back record gets is `PostResults`' own: `HandlePost` holds a record back without
saying why, and decides nothing for records after a crash point. One entry per record in parcel
order:
- `id`;
- `reached`: the server got to it before a crash;
- `reason`: `AlreadyStored`; or why it is told "retry later": `Stale` (a parcel from an older
  epoch), `Budget` (its signer is over budget), `WaitsBehind` (it is a request or grant signature
  after a request, grant signature or player record told "retry later"), `WaitsForAccount` (its
  signer's account is changed by an earlier request or grant signature told "retry later");
  or `None`;
- `answer`: what a response carries for it: the stored answer if `AlreadyStored`, `RetryLater` if
  held back, else `Holds` or its judgment. For a record after the crash point this is what the
  server would have said; nothing was sent;
- `stored`: newly stored by this post;
- `arrival`: its arrival number if stored, else 0.

`responded` is true when a response was sent and reached the sender's open fetch; it then
appears in `responsesInFlight`, with exactly the `results`' answers.

**State.** Each step's `state` is the whole system after the event:

| Field | What it is |
|---|---|
| `journal` | The device's journal in order: `{id, kind, state, answer}`, `kind` `Score` or `Other`, `state` `Held` (answer `None`) or `Acknowledged` (answer `Holds`, `Applied` or `Refused`). |
| `keyStore` | How many device keys are stored (0 or 1). |
| `journalEpoch` | The newest server epoch the device has heard; 0: none yet. |
| `appendResolved` | Records whose `commit()` or `intake()` resolved. |
| `contexts` | Per context: `context`, `appendStep` (`Idle`, `KeyNeeded`, `Signed`, `Written`), `appendRecord`, `cycleStep` (`Idle`, `Locked`, `Posted`), `cycleBatch` (what its open fetch posted), `frozen`. |
| `appendLockHolder`, `syncLockHolder` | Who holds each Web Lock, or `None`. |
| `postsInFlight` | Posts on the wire: `{post, copies}`. |
| `responsesInFlight` | Responses on the way to an open fetch: `{to, records, epoch, answers}`, `answers` one `{id, answer}` per record, `answer` possibly `RetryLater`. |
| `recordsTable` | The server's records table: `{id, answer, arrival}`. |
| `signerBudget` | Per key: `Available` or `Exhausted`. |
| `serverEpoch` | The server's epoch, from 1. |

### Reading the traces from another service

Images other than `check-tla` have no TLC, so they read the volume:
- mount `tla-traces:/traces:ro` in the test service in `docker-compose.yml`;
- run `./bin/mise run requirements:tla-traces` before its tests, in its mise test task, so the
  set is rewritten whenever an input changed. Don't pin the `fingerprint` in a test: it
  changes on any edit to an input, even a comment.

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
