"""Cases for core/vectors/intake.json: the server's intake decision, from the compiled ServerIntake
spec (`IntakeParcel`), which the core's Rust test (core/tests/intake_vectors.rs) replays against
its `intake`.

A case is a parcel of plain records, each `[id, kind, signer, account, names, held, check]`; the budget
left to each signer, as `[signer, n]` pairs (a signer with no pair has none left); the epoch the
parcel carried (null for none); and the server's epoch. `expected` is IntakeParcel's answer for each
record, in parcel order: "early" (the stored answer), "retry" ("retry later") or "store".

`check` is "passed", or how the record failed: "decode" (decoding failed, its signer read),
"decode_unread" (decoding failed before its signer could be read) or "signature". A failed record
keeps the kind, signer, account and names the spec's item carries. The spec judges it by none of
them but its signer's account, and only where its signer was read; the rest are there so that wrong
versions which use them give other answers.

The spec assumes copies of one id are the same record (SameRecords): a parcel here is drawn as
picks from a set of distinct records, so copies are equal. Each signer has one account per case,
and two signers may share one.

Cases are every parcel of up to two records over a small alphabet, every parcel of three
distinct new records from it, and random larger ones, where a parcel may carry a false epoch of 0,
budgets reach the largest the core takes, and any kind may name accounts. Budgets also sit just past
8 and 16 bits, and epochs may differ from the server's only above 32 bits. Every record in those
passed its checks. Then come parcels built around failed records (failed_exhaustive_cases says
which) and random parcels with failed records mixed in (failed_cases). Each run prints how often
the cases show each situation, and refuses to write if one is rare.
"""

import itertools
import json
import sys
from collections.abc import Callable
from typing import Any

from hypothesis import HealthCheck, Phase, given, settings
from hypothesis import strategies as st

import sync
from explore import KIND_NAMES

RANDOM_CASES = 4000

ABOUT = (
    "IntakeParcel cases from the compiled ServerIntake spec (requirements/journal/ServerIntake.dfy), "
    "written by requirements/oracle/intake_vectors.py; regenerate with ./bin/mise run requirements:oracle-vectors. "
    "A parcel item is [id, kind, signer, account, names, held, check]: account is the signer's account, names the "
    "other accounts it names, held whether the ledger held it before the parcel, check passed or how it failed: "
    "decode (signer read), decode_unread (signer not read) or signature. A failed record's kind, names and, when "
    "its signer was not read, signer and account are what the spec's item carries; intake cannot read them. budget is [signer, left] "
    "pairs; a signer with no pair has none left. parcel_epoch is null for a parcel that carries none. count is how many cases intake holds. "
    "expected is IntakeParcel's outcome for each item: early (the stored answer), retry (retry later) or store."
)

type Case = dict[str, Any]
type Record = tuple[int, str, int, int, frozenset[int], bool] | tuple[int, str, int, int, frozenset[int], bool, str]

GATED = ("request", "grant", "unknown")
DEPENDED_ON = (*GATED, "player")


def case(parcel: list[Record], budget: dict[int, int], parcel_epoch: int | None, server_epoch: int) -> Case:
    full = [(*r, "passed") if len(r) == 6 else r for r in parcel]
    # The spec assumes copies of one id are one record (SameRecords), its check included.
    by_id = {r[0]: r for r in full}
    assert all(by_id[r[0]] == r for r in full), f"copies of one id differ: {full}"
    items = [(i, k, s, a, set(n), h, ch) for i, k, s, a, n, h, ch in full]
    return {
        "parcel": [[i, k, s, a, sorted(n), h, ch] for i, k, s, a, n, h, ch in full],
        "budget": sorted([s, n] for s, n in budget.items()),
        "parcel_epoch": parcel_epoch,
        "server_epoch": server_epoch,
        "expected": sync.intake_parcel(items, budget, parcel_epoch, server_epoch),
    }


# Budgets far above what any parcel spends, up to the largest the core takes, and budgets just past
# 8 and 16 bits, so a budget cut to fewer bits gives another answer.
BIG_BUDGET = 70_000
U32_MAX = 2**32 - 1
PAST_BITS = [256, 65_536, 65_537]
# Added to an epoch, an epoch that matches it in its low 32 bits only.
HIGH_EPOCH = 2**32

# The four ways a parcel's epoch can stand against the server's.
EPOCHS = [(None, 2), (2, 2), (1, 2), (3, 2)]


def other_names(kind: str, signer: int, names: frozenset[int]) -> frozenset[int]:
    """Names for the second setup: none on requests, grant signatures and unknown kinds; the other
    signer's account on every other kind."""
    return frozenset() if kind in GATED else frozenset({3 - signer})


def exhaustive_alphabet() -> list[Record]:
    """Each kind, for each of two signers, held or not, every record passing its checks."""
    alphabet: list[Record] = []
    for kind, signer, held in itertools.product(KIND_NAMES, (1, 2), (False, True)):
        # Each signer's requests, grant signatures and unknown kinds name the other signer's
        # account, so a named account is in play.
        names = frozenset({3 - signer}) if kind in GATED else frozenset()
        alphabet.append((len(alphabet) + 1, kind, signer, signer, names, held))
    return alphabet


def exhaustive_cases() -> list[Case]:
    """Every parcel of up to two records over an alphabet of 24 records, against each budget of 0
    or 1 for the two signers, each in one of the four epoch situations; and every parcel of three
    distinct new records from it, against each budget, in a current parcel, with the two signers'
    accounts apart or shared; and every parcel of up to two distinct new records against budgets
    just past 8 and 16 bits, current or stale in an epoch's high bits only."""
    alphabet = exhaustive_alphabet()
    parcels = [list(p) for n in range(3) for p in itertools.product(alphabet, repeat=n)]
    out: list[Case] = []
    budgets = list(itertools.product((0, 1), repeat=2))
    for n, parcel in enumerate(parcels):
        for m, (b1, b2) in enumerate(budgets):
            # Each budget of each parcel meets one epoch situation, a different one for each
            # budget, so every situation meets every budget.
            pe, se = EPOCHS[(n + m) % len(EPOCHS)]
            out.append(case(parcel, {1: b1, 2: b2}, pe, se))
    # Every parcel of three distinct new records, so a record held back can sit between two
    # others, against each budget, in a current parcel (no epoch or the server's). The accounts
    # turn through three setups: each signer its own account, requests and grant signatures
    # naming the other's (half the cases); each its own, with only scores, players and other
    # records naming the other's, which the spec ignores, so a request can wait behind a request
    # alone; and both signers in account 1, so one signer's record can wait for another's.
    fresh = [r for r in alphabet if not r[5]]
    for n, parcel in enumerate(itertools.permutations(fresh, 3)):
        for m, (b1, b2) in enumerate(budgets):
            # n + m runs through four consecutive numbers for each parcel, so each parcel meets
            # every setup, each with a different budget.
            pe, se = EPOCHS[(n + m) % 2]
            setup = (n + m) % 4
            records = [
                (i, k, s, 1 if setup == 3 else a, other_names(k, s, ns) if setup == 2 else ns, h)
                for i, k, s, a, ns, h in parcel
            ]
            out.append(case(records, {1: b1, 2: b2}, pe, se))
    # Every parcel of up to two new records, against budgets just past 8 and 16 bits for both
    # signers, in a current parcel or one whose epoch matches the server's in its low 32 bits only.
    for parcel in (p for k in range(3) for p in itertools.permutations(fresh, k)):
        for b, pe in itertools.product(PAST_BITS, (None, 2, 2 + HIGH_EPOCH)):
            out.append(case(list(parcel), {1: b, 2: b}, pe, 2))
    return out


@st.composite
def random_case(draw: st.DrawFn) -> Case:
    signers = [1, 2, 3]
    account = {s: draw(st.integers(1, 3)) for s in signers}
    pool: list[Record] = []
    for i in range(1, draw(st.integers(1, 6)) + 1):
        s = draw(st.sampled_from(signers))
        kind = draw(st.sampled_from(KIND_NAMES))
        # Names matter only on requests and grant signatures; on other kinds the spec ignores them,
        # so they appear there now and then too.
        named = kind in GATED or draw(st.integers(0, 3)) == 0
        others = [a for a in (1, 2, 3, 3, 4) if a != account[s]]
        names = frozenset(draw(st.sets(st.sampled_from(others), max_size=2))) if named else frozenset()
        held = draw(st.integers(0, 4)) == 0
        pool.append((i, kind, s, account[s], names, held))
    parcel = draw(st.lists(st.sampled_from(pool), max_size=8))
    budget = {s: draw(st.sampled_from([0, 0, 1, 2, 3, BIG_BUDGET, U32_MAX])) for s in signers if draw(st.integers(0, 5)) > 0}
    server = draw(st.integers(1, 4))
    pe = draw(
        st.one_of(
            st.none(),
            st.none(),
            st.just(server),
            st.just(server),
            st.just(server),
            st.integers(1, server - 1) if server > 1 else st.none(),
            st.integers(server + 1, 6),
            # A false epoch of 0: the server's epochs start at 1, so it is stale, not "none".
            st.just(0),
        )
    )
    return case(parcel, budget, pe, server)


def random_cases(exhaustive: list[Case]) -> list[Case]:
    """Random cases, none of them one of `exhaustive`."""
    seen = {json.dumps(c) for c in exhaustive}
    out: dict[str, Case] = {}

    @settings(
        derandomize=True,
        database=None,
        max_examples=RANDOM_CASES * 2,
        deadline=None,
        phases=[Phase.generate],
        suppress_health_check=list(HealthCheck),
    )
    @given(random_case())
    def run(c: Case) -> None:
        key = json.dumps(c)
        if key not in seen:
            out.setdefault(key, c)

    run()
    if len(out) < RANDOM_CASES:
        sys.exit(f"only {len(out)} distinct random intake cases; raise max_examples")
    return list(out.values())[:RANDOM_CASES]


# ---------------------------------------------------------------------------------------------
# Records that failed decoding or their signature check (7, Intake steps 1, 3 and 4).

FAILED_CHECKS = ("decode", "decode_unread", "signature")
RANDOM_FAILED_CASES = 1500


def failed_alphabet() -> list[Record]:
    """Each way to fail, on each kind, for each of two signers, held or not. Each names the other
    signer's account, so a wrong version that reads a failed record's names has an account to make
    wait. Ids start past the passed alphabet's, so no id is both a passed and a failed record."""
    out: list[Record] = []
    for check, kind, signer, held in itertools.product(FAILED_CHECKS, KIND_NAMES, (1, 2), (False, True)):
        out.append((101 + len(out), kind, signer, signer, frozenset({3 - signer}), held, check))
    return out


def failed_exhaustive_cases() -> list[Case]:
    """Every parcel of a new failed record and a new record that passed (from the passed
    alphabet), in both orders, against each budget of 0 or 1 for the two signers; every parcel of a
    held failed record then any record that passed, and every fourth parcel of two failed records,
    each against one of those budgets in turn. Then, with both signers in one account, every
    parcel of a new failed record and a new record of the other key, against each budget; and
    every parcel of a held-back record of signer 2, a new failed record of signer 1 whose signer
    was read, and a new score, player or other of signer 1. One parcel in eight is stale; the rest
    are current (no epoch or the server's)."""
    passed = exhaustive_alphabet()
    failed = failed_alphabet()
    budgets = list(itertools.product((0, 1), repeat=2))
    fresh = [(p, f) for f in failed if not f[5] for p in passed if not p[5]]
    each_budget = [([f, p], b) for p, f in fresh for b in budgets] + [([p, f], b) for p, f in fresh for b in budgets]
    one_budget = [[f, p] for f in failed if f[5] for p in passed]
    one_budget += [[f, g] for f in failed for g in failed if f[0] != g[0]][::4]
    # Both signers in account 1: a new failed record, then a new record of the other key, against
    # each budget, so the failed record's account has a second key, and its own key may have none.
    shared = [
        ([(*f[:3], 1, *f[4:]), (*p[:3], 1, *p[4:])], b)
        for f in failed
        if not f[5]
        for p in passed
        if not p[5] and p[2] != f[2]
        for b in budgets
    ]
    # A failed record after another record held back: a new record of signer 2, which has no
    # budget (a request, grant signature, player or unknown kind) or failed, then a new failed
    # record of signer 1 whose signer was read, then a new score, player or other of signer 1.
    first = [r for r in passed if not r[5] and r[2] == 2 and r[1] in DEPENDED_ON]
    first += [f for f in failed if not f[5] and f[2] == 2]
    after = [
        ([g, f, p], (1, 0))
        for g in first
        for f in failed
        if not f[5] and f[2] == 1 and f[6] != "decode_unread"
        for p in passed
        if not p[5] and p[2] == 1 and p[1] in NOT_GATED
    ]
    pairs = each_budget + shared + after
    pairs += [(parcel, budgets[n % len(budgets)]) for n, parcel in enumerate(one_budget)]
    out: list[Case] = []
    for n, (parcel, (b1, b2)) in enumerate(pairs):
        pe, se = EPOCHS[2 + n % 2] if n % 8 == 0 else EPOCHS[n % 2]
        out.append(case(parcel, {1: b1, 2: b2}, pe, se))
    return out


@st.composite
def random_failed_case(draw: st.DrawFn) -> Case:
    """A parcel of up to eight records from a pool where about a third failed a check."""
    signers = [1, 2, 3]
    account = {s: draw(st.integers(1, 3)) for s in signers}
    pool: list[Record] = []
    for i in range(1, draw(st.integers(2, 6)) + 1):
        s = draw(st.sampled_from(signers))
        kind = draw(st.sampled_from(KIND_NAMES))
        check = draw(st.sampled_from(("passed", "passed", *FAILED_CHECKS)))
        named = kind in GATED or check != "passed" or draw(st.integers(0, 3)) == 0
        others = [a for a in (1, 2, 3, 3, 4) if a != account[s]]
        names = frozenset(draw(st.sets(st.sampled_from(others), max_size=2))) if named else frozenset()
        held = draw(st.integers(0, 4)) == 0
        pool.append((i, kind, s, account[s], names, held, check))
    parcel = draw(st.lists(st.sampled_from(pool), min_size=1, max_size=8))
    budget = {s: draw(st.sampled_from([0, 1, 1, 2, 3, BIG_BUDGET])) for s in signers if draw(st.integers(0, 5)) > 0}
    server = draw(st.integers(1, 4))
    pe = draw(st.one_of(st.none(), st.none(), st.just(server), st.just(server), st.integers(server + 1, 6)))
    return case(parcel, budget, pe, server)


def failed_cases(seen: list[Case]) -> tuple[list[Case], list[Case]]:
    """The exhaustive and the random cases with failed records, none of them one of `seen`."""
    exhaustive = failed_exhaustive_cases()
    keys = {json.dumps(c) for c in seen + exhaustive}
    out: dict[str, Case] = {}

    @settings(
        derandomize=True,
        database=None,
        max_examples=RANDOM_FAILED_CASES * 2,
        deadline=None,
        phases=[Phase.generate],
        suppress_health_check=list(HealthCheck),
    )
    @given(random_failed_case())
    def run(c: Case) -> None:
        key = json.dumps(c)
        if key not in keys and any(it[6] != "passed" for it in c["parcel"]):
            out.setdefault(key, c)

    run()
    if len(out) < RANDOM_FAILED_CASES:
        sys.exit(f"only {len(out)} distinct random failed-record cases; raise max_examples")
    return exhaustive, list(out.values())[:RANDOM_FAILED_CASES]


# ---------------------------------------------------------------------------------------------
# Situations each rule needs, counted over the cases. A situation is read from the inputs and the
# spec's outcomes, never from the code under test.

type Item = list[Any]  # [id, kind, signer, account, names, held, check]


def stale(c: Case) -> bool:
    return c["parcel_epoch"] is not None and c["parcel_epoch"] != c["server_epoch"]


def rows(c: Case) -> list[tuple[Item, str]]:
    return list(zip(c["parcel"], c["expected"], strict=True))


def pairs(c: Case) -> list[tuple[Item, str, Item, str]]:
    """Every (earlier, its outcome, later, its outcome) pair of the parcel."""
    r = rows(c)
    return [(*r[a], *r[b]) for a in range(len(r)) for b in range(a + 1, len(r))]


def current_pair(has: Callable[[Item, str, Item, str], bool]) -> Callable[[Case], bool]:
    return lambda c: not stale(c) and any(has(*p) for p in pairs(c))


def held_back(it: Item, o: str, kinds: tuple[str, ...]) -> bool:
    return o == "retry" and kind_of(it) in kinds


def failed(it: Item) -> bool:
    return it[6] != "passed"


def kind_of(it: Item) -> str:
    """The kind the spec judges a record by (KindOf): a failed record counts as an unknown kind."""
    return "unknown" if failed(it) else it[1]


def new(it: Item) -> bool:
    return not it[5]


def left(c: Case, signer: int) -> int:
    return dict((s, n) for s, n in c["budget"]).get(signer, 0)


def budget_runs_out(c: Case) -> bool:
    for s, n in c["budget"]:
        outs = [o for it, o in rows(c) if it[2] == s and new(it)]
        if n > 0 and "store" in outs and "retry" in outs[outs.index("store") :]:
            return True
    return False


def copy_with(first: str, then: str) -> Callable[[Case], bool]:
    def has(c: Case) -> bool:
        return any(a[0] == b[0] and new(a) and oa == first and ob == then for a, oa, b, ob in pairs(c))

    return has


def waits_for(kinds: tuple[str, ...], whose: str, later: tuple[str, ...]) -> Callable[[Case], bool]:
    """A held-back record of `kinds`, then a later new record of `later` kinds from the account
    `whose` names: "signer" (its signer's account) or "named" (an account it names, not its
    signer's)."""

    def has(a: Item, oa: str, b: Item, ob: str) -> bool:
        account = b[3] == a[3] if whose == "signer" else b[3] in a[4] and b[3] != a[3]
        return held_back(a, oa, kinds) and new(b) and kind_of(b) in later and account

    return current_pair(has)


NOT_GATED = ("score", "player", "other")


def unknown_names_ignored(a: Item, oa: str, b: Item, ob: str) -> bool:
    return kind_of(a) == "unknown" and new(a) and new(b) and kind_of(b) in NOT_GATED and b[3] in a[4] and b[3] != a[3] and ob == "store"


def held_back_then_stored_request(kind: str) -> Callable[[Item, str, Item, str], bool]:
    return lambda a, oa, b, ob: held_back(a, oa, (kind,)) and kind_of(b) == "request" and ob == "store"


def other_account_carries_on(a: Item, oa: str, b: Item, ob: str) -> bool:
    return held_back(a, oa, ("request", "grant")) and b[3] != a[3] and b[3] not in a[4] and ob == "store"


def budget_at(c: Case, k: int, signer: int) -> int:
    """The budget `signer` has left when the record at position k comes up."""
    return left(c, signer) - sum(1 for it, o in rows(c)[:k] if o == "store" and it[2] == signer)


def changes(it: Item) -> set[int]:
    """The accounts it makes wait when it is held back, as the spec's Changes: none for a record
    whose signer could not be read, only its signer's for an unknown kind or a failed record."""
    if it[6] == "decode_unread":
        return set()
    return {it[3]} if kind_of(it) == "unknown" else {it[3], *it[4]}


def indexed_pairs(c: Case) -> list[tuple[int, int]]:
    n = len(c["parcel"])
    return [(a, b) for a in range(n) for b in range(a + 1, n)]


def other_signer_waits(c: Case) -> bool:
    """A held-back request or grant signature, then a later score, player or other record of its
    account, signed by another key that still has budget: held back for the account alone."""
    if stale(c):
        return False
    r = rows(c)
    return any(
        held_back(*r[a], ("request", "grant"))
        and new(r[b][0])
        and kind_of(r[b][0]) in NOT_GATED
        and r[b][0][2] != r[a][0][2]
        and r[b][0][3] == r[a][0][3]
        and budget_at(c, b, r[b][0][2]) > 0
        for a, b in indexed_pairs(c)
    )


def non_gated_holds_no_account(c: Case) -> bool:
    """A held-back score, player or other record, then a later record of its account, signed by
    another key, that is stored: a held-back record of those kinds makes no account wait."""
    if stale(c):
        return False
    r = rows(c)
    return any(
        held_back(*r[a], NOT_GATED) and r[b][0][2] != r[a][0][2] and r[b][0][3] == r[a][0][3] and r[b][1] == "store"
        for a, b in indexed_pairs(c)
    )


def waited_record_makes_named_account_wait(c: Case) -> bool:
    """A request or grant signature held back while its signer still had budget (so by a waiting
    rule), naming an account nothing before it made wait, then a later score, player or other
    record of that account."""
    if stale(c):
        return False
    r = rows(c)
    for a, b in indexed_pairs(c):
        x, ox = r[a]
        y = r[b][0]
        if not (held_back(x, ox, ("request", "grant")) and new(x) and budget_at(c, a, x[2]) > 0):
            continue
        before = set().union(*(changes(it) for it, o in r[:a] if o == "retry" and kind_of(it) in GATED))
        if new(y) and kind_of(y) in NOT_GATED and y[3] in x[4] and y[3] != x[3] and y[3] not in before:
            return True
    return False


def stored_naming_a_waiting_account(c: Case) -> bool:
    """A stored record that names an account an earlier held-back request, grant signature or
    unknown kind made wait: only its own account decides whether it waits."""
    if stale(c):
        return False
    r = rows(c)
    for k, (it, o) in enumerate(r):
        waiting = set().union(*(changes(x) for x, ox in r[:k] if ox == "retry" and kind_of(x) in GATED))
        if o == "store" and set(it[4]) & waiting:
            return True
    return False


def copy_then_last_budget(c: Case) -> bool:
    """A copy of a record stored earlier in the parcel, then a record of its signer stored with
    the last of the signer's budget: a copy that spent budget would leave none for it."""
    r = rows(c)
    for a, b in indexed_pairs(c):
        x, ox = r[a]
        y, oy = r[b]
        copied = ox == "early" and new(x)
        if copied and y[2] == x[2] and oy == "store" and budget_at(c, b, y[2]) == 1:
            return True
    return False


def failed_alone(how: str) -> Callable[[Case], bool]:
    """A new record that failed `how`, of a kind other than unknown, told "retry later" in a
    current parcel with its signer's budget left and nothing before it told "retry later": only
    its failed check holds it back."""

    def has(c: Case) -> bool:
        r = rows(c)
        return not stale(c) and any(
            it[6] == how
            and new(it)
            and it[1] != "unknown"
            and o == "retry"
            and budget_at(c, k, it[2]) > 0
            and all(ox != "retry" for _, ox in r[:k])
            for k, (it, o) in enumerate(r)
        )

    return has


def failed_holds_back(related: Callable[[Item, Item], bool]) -> Callable[[Case], bool]:
    """A new failed record told "retry later", then a later new record `related` to it, told
    "retry later" in a current parcel with its signer's budget left, and nothing else before it
    told "retry later": only the failed record holds it back."""

    def has(c: Case) -> bool:
        if stale(c):
            return False
        r = rows(c)
        for a, b in indexed_pairs(c):
            (x, ox), (y, oy) = r[a], r[b]
            others = [o for k, (_, o) in enumerate(r[:b]) if k != a]
            if (
                failed(x)
                and new(x)
                and ox == "retry"
                and new(y)
                and oy == "retry"
                and related(x, y)
                and budget_at(c, b, y[2]) > 0
                and "retry" not in others
            ):
                return True
        return False

    return has


def failed_makes_account_wait(also: Callable[[Case, int, int], bool]) -> Callable[[Case], bool]:
    """A new failed record whose signer was read, then a later new score, player or other record
    of its account, told "retry later" in a current parcel with its own key's budget left, its
    account changed by no other held-back record before it: only the failed record makes it wait.
    `also` adds a condition on the case and the two positions."""

    def has(c: Case) -> bool:
        if stale(c):
            return False
        r = rows(c)
        for a, b in indexed_pairs(c):
            (x, ox), (y, oy) = r[a], r[b]
            others = set().union(
                *(changes(it) for k, (it, o) in enumerate(r[:b]) if k != a and o == "retry" and kind_of(it) in GATED)
            )
            if (
                failed(x)
                and x[6] != "decode_unread"
                and new(x)
                and ox == "retry"
                and new(y)
                and kind_of(y) in NOT_GATED
                and y[3] == x[3]
                and oy == "retry"
                and budget_at(c, b, y[2]) > 0
                and y[3] not in others
                and also(c, a, b)
            ):
                return True
        return False

    return has


def unread_then_last_budget(c: Case) -> bool:
    """A record that failed decoding before its signer could be read, then a record of the key the
    case gives it, stored with that key's last budget: had the failed record spent budget, none
    would be left."""
    r = rows(c)
    return any(
        r[a][0][6] == "decode_unread"
        and new(r[a][0])
        and r[b][0][2] == r[a][0][2]
        and r[b][1] == "store"
        and budget_at(c, b, r[b][0][2]) == 1
        for a, b in indexed_pairs(c)
    )


FEATURES: dict[str, Callable[[Case], bool]] = {
    "held before the parcel: early": lambda c: any(o == "early" and it[5] for it, o in rows(c)),
    "copy of a record stored earlier in the parcel: early": copy_with("store", "early"),
    "copy of a record told retry later: retry": copy_with("retry", "retry"),
    "held record in a stale parcel: early": lambda c: stale(c) and any(it[5] for it in c["parcel"]),
    "no epoch, with a new record": lambda c: c["parcel_epoch"] is None and any(new(it) for it in c["parcel"]),
    "the server's epoch, with a new record": lambda c: c["parcel_epoch"] == c["server_epoch"] and any(new(it) for it in c["parcel"]),
    "a lower epoch, with a new record": lambda c: c["parcel_epoch"] is not None
    and c["parcel_epoch"] < c["server_epoch"]
    and any(new(it) for it in c["parcel"]),
    "a higher epoch, with a new record": lambda c: c["parcel_epoch"] is not None
    and c["parcel_epoch"] > c["server_epoch"]
    and any(new(it) for it in c["parcel"]),
    "unknown kind, then a request": current_pair(
        lambda a, oa, b, ob: held_back(a, oa, ("unknown",)) and new(b) and kind_of(b) == "request"
    ),
    "unknown kind, then a grant signature": current_pair(
        lambda a, oa, b, ob: held_back(a, oa, ("unknown",)) and new(b) and kind_of(b) == "grant"
    ),
    "unknown kind, then its signer's account's score, player or other": waits_for(("unknown",), "signer", NOT_GATED),
    "unknown kind naming an account, whose later record is stored": current_pair(unknown_names_ignored),
    "held-back player, then a request": current_pair(
        lambda a, oa, b, ob: held_back(a, oa, ("player",)) and new(b) and kind_of(b) == "request"
    ),
    "held-back player, then a grant signature": current_pair(
        lambda a, oa, b, ob: held_back(a, oa, ("player",)) and new(b) and kind_of(b) == "grant"
    ),
    "held-back score, then a stored request": current_pair(held_back_then_stored_request("score")),
    "held-back other, then a stored request": current_pair(held_back_then_stored_request("other")),
    "held-back request, then its signer's account's score, player or other": waits_for(("request",), "signer", NOT_GATED),
    "held-back request, then a named account's score, player or other": waits_for(("request",), "named", NOT_GATED),
    "held-back grant, then its signer's account's score, player or other": waits_for(("grant",), "signer", NOT_GATED),
    "held-back grant, then a named account's score, player or other": waits_for(("grant",), "named", NOT_GATED),
    "held-back request or grant, then another account's record stored": current_pair(other_account_carries_on),
    "held-back request, then a request of an account it does not change": current_pair(
        lambda a, oa, b, ob: held_back(a, oa, ("request",)) and new(b) and kind_of(b) == "request" and b[3] not in changes(a)
    ),
    "held-back grant, then a request of an account it does not change": current_pair(
        lambda a, oa, b, ob: held_back(a, oa, ("grant",)) and new(b) and kind_of(b) == "request" and b[3] not in changes(a)
    ),
    "held-back request or grant, then another signer of its account, with budget, waits": other_signer_waits,
    "held-back score, player or other, then another signer of its account stored": non_gated_holds_no_account,
    "request or grant held back by waiting, then an account only it names": waited_record_makes_named_account_wait,
    "copy of a stored record, then its signer's last budget used": copy_then_last_budget,
    "held-back player, then another signer of its account stored": current_pair(
        lambda a, oa, b, ob: held_back(a, oa, ("player",)) and b[2] != a[2] and b[3] == a[3] and ob == "store"
    ),
    "held-back score, player or other naming an account, whose later record is stored": current_pair(
        lambda a, oa, b, ob: held_back(a, oa, NOT_GATED) and b[3] in a[4] and ob == "store"
    ),
    "a stored record naming an account that waits": stored_naming_a_waiting_account,
    "a false epoch of 0, with a new record": lambda c: c["parcel_epoch"] == 0 and any(new(it) for it in c["parcel"]),
    "a record stored from a budget above 65,535": lambda c: any(
        o == "store" and budget_at(c, k, it[2]) > 65_535 for k, (it, o) in enumerate(rows(c))
    ),
    "a record stored from a budget of 65,536 or 65,537": lambda c: any(
        o == "store" and budget_at(c, k, it[2]) in (65_536, 65_537) for k, (it, o) in enumerate(rows(c))
    ),
    "an epoch matching the server's in its low 32 bits only, with a new record": lambda c: c["parcel_epoch"] is not None
    and c["parcel_epoch"] != c["server_epoch"]
    and c["parcel_epoch"] % HIGH_EPOCH == c["server_epoch"] % HIGH_EPOCH
    and any(new(it) for it in c["parcel"]),
    "budget runs out partway through the parcel": budget_runs_out,
    "a signer with no budget entry": lambda c: any(new(it) and it[2] not in {s for s, _ in c["budget"]} for it in c["parcel"]),
    "empty parcel": lambda c: not c["parcel"],
    # A record that failed decoding or its signature check (7, Intake steps 1, 3 and 4), one group
    # for each part of the rule.
    "failed record the ledger held: early": lambda c: any(failed(it) and it[5] and o == "early" for it, o in rows(c)),
    **{
        f"record failing {how}, with budget and nothing held back before it: retry": failed_alone(how)
        for how in FAILED_CHECKS
    },
    "failed record, then a request only it holds back": failed_holds_back(
        lambda a, b: kind_of(b) == "request" and b[3] not in changes(a)
    ),
    "failed record, then a grant signature only it holds back": failed_holds_back(
        lambda a, b: kind_of(b) == "grant" and b[3] not in changes(a)
    ),
    "failed record whose signer was read, then its account's score, player or other": failed_holds_back(
        lambda a, b: a[6] != "decode_unread" and kind_of(b) in NOT_GATED and b[3] == a[3]
    ),
    "failed record whose signer was not read, then a stored record of the account it carries": current_pair(
        lambda a, oa, b, ob: a[6] == "decode_unread" and new(a) and new(b) and b[3] == a[3] and ob == "store"
    ),
    "failed record naming an account, whose later record is stored": current_pair(
        lambda a, oa, b, ob: failed(a) and new(a) and new(b) and b[3] in a[4] and b[3] != a[3] and ob == "store"
    ),
    "failed record whose signer was not read, then that key's last budget used": unread_then_last_budget,
    "failed record after a held-back request, grant, player or unknown kind, then its account waits": failed_makes_account_wait(
        lambda c, a, b: any(o == "retry" and kind_of(it) in DEPENDED_ON for it, o in rows(c)[:a])
    ),
    "failed record whose key had no budget left, then its account waits": failed_makes_account_wait(
        lambda c, a, b: budget_at(c, a, rows(c)[a][0][2]) == 0
    ),
    "failed record, then another key of its account, with budget, waits": failed_makes_account_wait(
        lambda c, a, b: rows(c)[b][0][2] != rows(c)[a][0][2]
    ),
}