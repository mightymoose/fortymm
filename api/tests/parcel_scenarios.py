"""Scenarios for POST /api/v1/parcels, and a plain model of what the endpoint must do with each.

A scenario is a short run of posts against a new, empty ledger. Each post is a parcel packed with
fortymm_core.pack from the signed records of core/vectors/signed-records.json (none signed by the
core), or raw bytes. The model gives, after every post, the reply and the full ledger: every stored
record with its answer, kind and signer, in arrival order. And it gives the log lines the post
must write.

No expected answer comes from the code under test. The checks are worked out from the facts each
case states (tests/signed_cases.py), and the decision is plain_intake, written from
requirements/journal/ServerIntake.dfy. Two rules of this slice are written out again here: each
key is its own account, so the player map holds each key whose signer was read in the parcel
(its own player to its account); and requests and grant signatures, which nothing judges yet,
are judged as a kind the server does not know.
"""

import json
import random
from collections.abc import Callable
from dataclasses import dataclass, replace
from functools import cache
from typing import Any

import fortymm_core

from tests.signed_cases import (
    CASES,
    Case,
    Plain,
    account_of,
    cases,
    expected_check,
    group_of,
    naming_own_player,
    one_key,
    plain_intake,
    same_signer,
    sha256,
    unknown_then_later,
)

MAX_PARCEL_BYTES = 1_048_576
OWN_PLAYER_LABEL = b"fortymm.own-player.v1\x00"
STAMP = "00" * 8
NOT_JUDGED = {"request", "grant"}


def own_player(key: bytes) -> bytes:
    return sha256(OWN_PLAYER_LABEL, key)


@dataclass(frozen=True)
class Row:
    """A stored record as the test reads it back."""

    record_id: str
    answer: str
    reason: int | None
    kind: int
    signer: str
    body: str
    signature: str


@dataclass(frozen=True)
class Post:
    records: tuple[Case, ...] = ()
    # The parcel's environment; None for the server's.
    environment: int | None = None
    epoch: int | None = None
    # Bytes sent as they are, instead of a packed parcel.
    raw: bytes | None = None
    # Sent in pieces with no stated length.
    chunked: bool = False
    # The server's environment for this post; None for the scenario's.
    server_environment: int | None = None
    # Sent once the budget window has passed since the posts before it: their records no longer
    # count against a key's budget.
    after_window: bool = False


@dataclass(frozen=True)
class Scenario:
    name: str
    group: str
    environment: int
    posts: tuple[Post, ...]
    budget: int = 600
    server_epoch: int = 1
    budget_window: float = 3600.0
    # Stored before the first post, with these answers: (case, "applied" or "refused", reason).
    seeded: tuple[tuple[Case, str, int | None], ...] = ()


# After each post: the reply, the ledger, and the log lines it wrote.
type Reply = tuple[Any, ...]
type Logged = tuple[Any, ...]


@dataclass(frozen=True)
class Observed:
    reply: Reply
    ledger: tuple[Row, ...]
    logged: tuple[Logged, ...]


def body_of(post: Post, server_environment: int) -> bytes:
    if post.raw is not None:
        return post.raw
    environment = server_environment if post.environment is None else post.environment
    return fortymm_core.pack(environment, [(c.body, c.signature) for c in post.records])


# ------------------------------------------------------------------------------------------------
# The model.


def signer_of(view: tuple[Any, ...]) -> tuple[bytes, bytes] | None:
    signer: tuple[bytes, bytes] | None = view[2] if view[0] == "passed" else view[1]
    return signer


def seeded_row(case: Case, answer: str, reason: int | None) -> Row:
    assert case.kind_number is not None and case.signer is not None
    return Row(
        sha256(case.body).hex(),
        answer,
        reason,
        case.kind_number,
        case.signer.hex(),
        case.body.hex(),
        case.signature.hex(),
    )


def model(scenario: Scenario) -> list[Observed]:
    ledger = [seeded_row(*seed) for seed in scenario.seeded]
    # Where the rows that still count against a key's budget begin.
    window = [0]
    out = []
    for post in scenario.posts:
        if post.after_window:
            window[0] = len(ledger)
        out.append(model_post(scenario, post, ledger, window[0]))
    return out


def model_post(scenario: Scenario, post: Post, ledger: list[Row], counted_from: int) -> Observed:
    server_environment = (
        scenario.environment if post.server_environment is None else post.server_environment
    )

    def observed(reply: Reply, logged: list[Logged] | None = None) -> Observed:
        return Observed(reply, tuple(ledger), tuple(logged or []))

    if post.raw is not None:
        if len(post.raw) > MAX_PARCEL_BYTES:
            return observed((413, "parcel_too_large", MAX_PARCEL_BYTES))
        return observed((400, "damaged_parcel"))
    environment = server_environment if post.environment is None else post.environment
    if environment != server_environment:
        return observed((421, "wrong_environment", environment, server_environment))

    logged: list[Logged] = []
    stale = post.epoch is not None and post.epoch != scenario.server_epoch
    if stale:
        logged.append(("stale epoch", post.epoch, scenario.server_epoch, "WARNING", True))

    # Each record is checked in the server's environment.
    records = [replace(case, environment=server_environment) for case in post.records]
    ids = [sha256(case.body) for case in records]
    held = {row.record_id: row for row in ledger}
    not_held = [i for i, record_id in enumerate(ids) if record_id.hex() not in held]
    keys = {
        signer[0]
        for i in not_held
        if (signer := signer_of(expected_check(records[i], {})[0])) is not None
    }
    players = {own_player(key): account_of(key) for key in keys}
    checked = {i: expected_check(records[i], players) for i in not_held}

    items = []
    for i, record_id in enumerate(ids):
        if i not in checked:
            items.append(Plain(record_id, True, "unknown", False, None, ()))
            continue
        view = checked[i][0]
        passed = view[0] == "passed"
        kind = view[1] if passed else "unknown"
        names = tuple(view[3]) if passed else ()
        if kind in NOT_JUDGED:
            kind, names = "unknown", ()
        items.append(Plain(record_id, False, kind, passed, signer_of(view), names))

    stored_by: dict[bytes, int] = {}
    for row in ledger[counted_from:]:
        key = bytes.fromhex(row.signer)
        stored_by[key] = stored_by.get(key, 0) + 1
    budget = {
        it.signer[0]: max(0, scenario.budget - stored_by.get(it.signer[0], 0))
        for it in items
        if it.passed and it.signer is not None
    }

    answers = []
    for i, outcome in enumerate(plain_intake(items, budget, stale)):
        hex_id = ids[i].hex()
        if outcome == "early":
            answers.append((hex_id, held[hex_id].answer, held[hex_id].reason))
        elif outcome == "store":
            case = records[i]
            assert case.kind_number is not None and case.signer is not None
            row = Row(
                hex_id,
                "holds",
                None,
                case.kind_number,
                case.signer.hex(),
                case.body.hex(),
                case.signature.hex(),
            )
            ledger.append(row)
            held[hex_id] = row
            answers.append((hex_id, "holds", None))
        else:
            answers.append((hex_id, "retry_later", None))
        if i in checked:
            view, failure, unresolved = checked[i]
            signer = signer_of(view)
            signer_text = "not read" if signer is None else signer[0].hex()
            if outcome == "retry" and failure is not None:
                logged.append(("failed check", hex_id, failure, signer_text, "WARNING", True))
            if outcome == "retry" and view[0] == "passed" and view[1] in NOT_JUDGED:
                logged.append(
                    ("failed check", hex_id, "not judged yet", signer_text, "WARNING", True)
                )
            if outcome == "retry" and view[0] == "passed" and view[1] == "unknown":
                logged.append(
                    ("failed check", hex_id, "unknown kind", signer_text, "WARNING", True)
                )
            for player in unresolved:
                logged.append(("unresolved player", hex_id, player.hex(), "WARNING", True))
    return observed((200, tuple(answers), scenario.server_epoch, STAMP), logged)


# ------------------------------------------------------------------------------------------------
# Pools of cases, worked out from their facts.


def passes_in_own_environment(case: Case) -> bool:
    passed: bool = expected_check(case, {})[0][0] == "passed"
    return passed


@cache
def ordinary() -> dict[int, list[Case]]:
    """Records that pass in their own environment, of a kind the server stores, by environment.
    One case per key."""
    out: dict[int, list[Case]] = {}
    seen: set[bytes] = set()
    for case in cases():
        if case.signer in seen or not passes_in_own_environment(case):
            continue
        if case.kind in NOT_JUDGED or case.kind == "unknown" or case.names is not None:
            continue
        assert case.signer is not None
        seen.add(case.signer)
        out.setdefault(case.environment, []).append(case)
    return out


@cache
def requests() -> dict[int, list[Case]]:
    """Requests and grant signatures that pass in their own environment and name no player, by
    environment."""
    out: dict[int, list[Case]] = {}
    for case in cases():
        if case.kind in NOT_JUDGED and passes_in_own_environment(case):
            if case.names is None or case.names[0] == "key":
                out.setdefault(case.environment, []).append(case)
    return out


def environments(least: int) -> list[int]:
    return sorted(e for e, pool in ordinary().items() if len(pool) >= least)


def packs(case: Case) -> bool:
    """Whether the record can travel in a parcel at all: pack refuses a body that is not a map of
    the CBOR profile, or is over 4,096 bytes (core/FORMAT.md section 6)."""
    try:
        fortymm_core.pack(0, [(case.body, case.signature)])
    except ValueError:
        return False
    return True


def failing(group: str) -> list[Case]:
    """Cases that fail their check in the given way, in an environment with ordinary records,
    that can travel in a parcel."""
    usable = set(environments(3))
    return [c for c in cases() if group in group_of(c) and c.environment in usable and packs(c)]


@cache
def leaders_with_followers() -> list[tuple[Case, list[Case]]]:
    """An unknown kind, or a body that fails after its signer, and the good records signed later
    with the same key."""
    named = {case.name: case for case in cases() + same_signer()}
    out: dict[str, list[Case]] = {}
    for case in same_signer():
        if case.made != "good":
            continue
        leader = f"{case.key_of} good" if case.key_of is not None else case.leader
        if leader is not None and leader in named:
            out.setdefault(leader, []).append(case)
    return [(named[leader], followers) for leader, followers in out.items()]


# ------------------------------------------------------------------------------------------------
# Scenarios, at least 20 in each group.

PER_GROUP = 24


def draw(
    rng: random.Random, pool: list[Case], n: int, avoid: set[bytes] | None = None
) -> list[Case]:
    avoid = avoid or set()
    usable = [c for c in pool if c.signer not in avoid]
    return rng.sample(usable, n)


def all_stored(rng: random.Random) -> list[Scenario]:
    out = []
    for n in range(PER_GROUP):
        env = rng.choice(environments(5))
        chosen = draw(rng, ordinary()[env], rng.randint(1, 5))
        out.append(Scenario(f"all stored {n}", "all stored", env, (Post(tuple(chosen)),)))
    return out


def already_held(rng: random.Random) -> list[Scenario]:
    """Stored, then delivered again to a server now in another environment, where the records no
    longer pass their check: the early answer comes before any check."""
    out = []
    envs = environments(5)
    for n in range(PER_GROUP):
        env, other = rng.sample(envs, 2)
        first = draw(rng, ordinary()[env], 2)
        new = draw(rng, ordinary()[other], 1)
        second = Post((first[0], new[0], first[1]), server_environment=other)
        out.append(Scenario(f"already held {n}", "already held", env, (Post(tuple(first)), second)))
    return out


def twice_in_one_parcel(rng: random.Random) -> list[Scenario]:
    """A key with budget for two records sends its first record twice, then its other two: the
    copy spends nothing, so the second is stored and only the third waits."""
    out = []
    for n, (a, b, c) in enumerate(one_key()[:PER_GROUP]):
        other = draw(rng, ordinary()[a.environment], 1, {a.signer or b""})
        records = (a, other[0], a, b, c)
        out.append(
            Scenario(
                f"twice {n}", "the same record twice", a.environment, (Post(records),), budget=2
            )
        )
    return out


def over_budget(rng: random.Random) -> list[Scenario]:
    """A key with budget for two records: two stored, then its third waits in a later parcel.
    Another key's record in the same parcel is stored."""
    out = []
    for n, (a, b, c) in enumerate(one_key()[:PER_GROUP]):
        env = a.environment
        others = draw(rng, ordinary()[env], 2, {a.signer or b""})
        posts = (Post((a, others[0], b)), Post((c, others[1])))
        out.append(Scenario(f"over budget {n}", "over budget", env, posts, budget=2))
    return out


FAILED_CHECKS = [
    "other-key",
    "other-body",
    "high-s",
    "off-curve",
    "wrong environment",
    "signer read",
    "signer not read",
    "unknown kind, good",
    "unknown kind, bad",
]


def failed_check(rng: random.Random, group: str) -> list[Scenario]:
    """A record that fails its check, between ordinary records of other keys."""
    out = []
    for n, leader in enumerate(rng.sample(failing(group), PER_GROUP)):
        env = leader.environment
        before, after = draw(rng, ordinary()[env], 2, {leader.signer or b""})
        out.append(
            Scenario(
                f"{group} {n}", f"fails its check: {group}", env, (Post((before, leader, after)),)
            )
        )
    return out


def held_back(rng: random.Random) -> list[Scenario]:
    """An unknown kind or a body that fails after its signer, then another key's ordinary record
    and request, then the records its own key signed later. The server runs in the environment
    the later records were made for, so they pass their own check, and wait only because the
    first record, read with its signer, was answered retry later."""
    out = []
    for n, (leader, followers) in enumerate(leaders_with_followers()):
        storable = [f for f in followers if f.kind not in NOT_JUDGED and f.kind != "unknown"]
        if not storable:
            continue
        env = storable[0].environment
        if env not in ordinary() or env not in requests():
            continue
        later = [f for f in followers if f.environment == env]
        other = draw(rng, ordinary()[env], 1, {leader.signer or b""})
        request = rng.choice(requests()[env])
        records = (leader, *other, request, *later)
        group = "a held-back record makes later ones wait"
        out.append(Scenario(f"held back {n}", group, env, (Post(records),)))
    return out


def requests_wait(rng: random.Random) -> list[Scenario]:
    out = []
    envs = sorted(e for e in requests() if len(requests()[e]) >= 2 and e in environments(2))
    for n in range(PER_GROUP):
        env = rng.choice(envs)
        first, second = rng.sample(requests()[env], 2)
        between = draw(rng, ordinary()[env], 1)
        out.append(
            Scenario(
                f"request {n}",
                "a request is answered retry later",
                env,
                (Post((first, between[0], second)),),
            )
        )
    return out


STALE_EPOCHS = [("lower", 4), ("higher", 6), ("above 2^64", 1 << 70)]


def stale_epoch(rng: random.Random) -> list[Scenario]:
    """A record stored, then a parcel carrying another epoch: lower than the server's, higher, or
    above the largest epoch the core takes. Only the stored record gets an answer that is not
    retry later."""
    out = []
    for how, epoch in STALE_EPOCHS:
        for n in range(PER_GROUP):
            env = rng.choice(environments(4))
            first, *rest = draw(rng, ordinary()[env], 3)
            posts = (Post((first,)), Post((first, *rest), epoch=epoch))
            out.append(
                Scenario(
                    f"stale epoch, {how} {n}", f"a stale epoch, {how}", env, posts, server_epoch=5
                )
            )
    return out


def huge_budget(rng: random.Random) -> list[Scenario]:
    """A budget setting above the most intake takes for one key (2^32 - 1)."""
    out = []
    for n in range(PER_GROUP):
        env = rng.choice(environments(5))
        chosen = tuple(draw(rng, ordinary()[env], rng.randint(1, 4)))
        group = "a budget above 2^32"
        out.append(Scenario(f"huge budget {n}", group, env, (Post(chosen),), budget=1 << 40))
    return out


def window_refills(rng: random.Random) -> list[Scenario]:
    """A key with budget for two records a second: two stored, then once the second has passed,
    its third is stored too."""
    out = []
    for n, (a, b, c) in enumerate(one_key()[:PER_GROUP]):
        posts = (Post((a, b)), Post((c,), after_window=True))
        out.append(
            Scenario(
                f"window refills {n}",
                "the budget refills after its window",
                a.environment,
                posts,
                budget=2,
                budget_window=1.0,
            )
        )
    return out


def early_answers(rng: random.Random) -> list[Scenario]:
    """Requests stored as applied and as refused (as judging will store them), delivered again
    with an ordinary record: each gets its stored answer, the refusal with its reason."""
    out = []
    envs = sorted(e for e in requests() if len(requests()[e]) >= 2 and e in environments(1))
    for n in range(PER_GROUP):
        env = rng.choice(envs)
        applied, refused = rng.sample(requests()[env], 2)
        other = draw(rng, ordinary()[env], 1)
        seeded = ((applied, "applied", None), (refused, "refused", n + 1))
        post = Post((refused, other[0], applied))
        group = "a stored applied or refused answer is given again"
        out.append(Scenario(f"early answers {n}", group, env, (post,), seeded=seeded))
    return out


def no_epoch(rng: random.Random) -> list[Scenario]:
    out = []
    for n in range(PER_GROUP):
        env = rng.choice(environments(3))
        chosen = draw(rng, ordinary()[env], 2)
        epoch = None if n % 3 else 5
        posts = (Post(tuple(chosen), epoch=epoch),)
        out.append(Scenario(f"no epoch {n}", "no epoch", env, posts, server_epoch=5))
    return out


EMPTY_ENVIRONMENTS = [
    0,
    1,
    2,
    3,
    7,
    23,
    24,
    255,
    256,
    65535,
    65536,
    (1 << 32) - 1,
    1 << 32,
    (1 << 63) - 1,
    1 << 63,
    (1 << 64) - 1,
]


def empty(rng: random.Random) -> list[Scenario]:
    out = []
    for n in range(PER_GROUP):
        env = EMPTY_ENVIRONMENTS[n % len(EMPTY_ENVIRONMENTS)]
        epoch = [None, 1, 2][n % 3]
        out.append(Scenario(f"empty {n}", "an empty parcel", env, (Post(epoch=epoch),)))
    return out


@cache
def damaged_vectors() -> list[dict[str, Any]]:
    file: dict[str, Any] = json.loads((CASES / "parcels.json").read_text())
    damaged: list[dict[str, Any]] = file["damaged"]
    return damaged


def damaged(rng: random.Random) -> list[Scenario]:
    """Byte strings the core's vectors state are not parcels; one byte of a real parcel changed,
    which the checksum always catches (a change within four bytes); and a body of exactly the
    largest parcel's length, which is read, and is not a parcel."""
    out = []
    vectors = damaged_vectors()
    for n, vector in enumerate(rng.sample(vectors, PER_GROUP)):
        raw = bytes.fromhex(vector["bytes"])
        out.append(Scenario(f"damaged vector {n}", "a damaged parcel", 3, (Post(raw=raw),)))
    env = environments(5)[0]
    good = fortymm_core.pack(env, [(c.body, c.signature) for c in ordinary()[env][:3]])
    for n in range(PER_GROUP):
        at = rng.randrange(len(good))
        changed = bytearray(good)
        changed[at] ^= rng.randrange(1, 256)
        out.append(
            Scenario(f"one byte changed {n}", "a damaged parcel", env, (Post(raw=bytes(changed)),))
        )
    for n in range(PER_GROUP):
        out.append(
            Scenario(
                f"largest length {n}",
                "a body of exactly the largest length",
                3,
                (Post(raw=bytes([n]) * MAX_PARCEL_BYTES, chunked=n % 2 == 1),),
            )
        )
    return out


def wrong_environment(rng: random.Random) -> list[Scenario]:
    out = []
    envs = environments(3)
    for n in range(PER_GROUP):
        env = rng.choice(envs)
        server = rng.choice([e for e in [0, 1, 2, 3, 7, (1 << 64) - 1] if e != env])
        chosen = tuple(draw(rng, ordinary()[env], n % 3))
        out.append(
            Scenario(
                f"wrong environment {n}",
                "a wrong-environment parcel",
                server,
                (Post(chosen, environment=env),),
            )
        )
    return out


def oversized(rng: random.Random) -> list[Scenario]:
    """Each size twice: with its length stated, and sent in pieces with none."""
    out = []
    sizes = [1, 2, 3, 100, 4096, 65536, MAX_PARCEL_BYTES, 2 * MAX_PARCEL_BYTES]
    for n in range(2 * PER_GROUP):
        size = MAX_PARCEL_BYTES + sizes[n % PER_GROUP % len(sizes)]
        out.append(
            Scenario(
                f"oversized {n}",
                "an oversized body",
                3,
                (Post(raw=bytes([n]) * size, chunked=n >= PER_GROUP),),
            )
        )
    return out


def unknown_holds_later(rng: random.Random) -> list[Scenario]:
    """A good unknown kind, another key's ordinary record, then a record its own key signed later:
    the unknown kind holds the later record back, and the other key's is stored."""
    out = []
    for n, (unknown, later) in enumerate(unknown_then_later()[:PER_GROUP]):
        env = unknown.environment
        other = draw(rng, ordinary()[env], 1, {unknown.signer or b""})
        out.append(
            Scenario(
                f"unknown holds later {n}",
                "a passed unknown kind makes its key's later record wait",
                env,
                (Post((unknown, *other, later)),),
            )
        )
    return out


def own_player_resolved(rng: random.Random) -> list[Scenario]:
    """A request or grant signature naming the own player of a key that signs another record in
    the parcel: the server's player map resolves it, so nothing is logged about the player."""
    out = []
    for n, (naming, owner) in enumerate(naming_own_player()[:PER_GROUP]):
        records = (naming, owner) if n % 2 == 0 else (owner, naming)
        out.append(
            Scenario(
                f"own player resolved {n}",
                "a named player is the own player of a key in the parcel",
                naming.environment,
                (Post(records),),
            )
        )
    return out


def unresolved_players(rng: random.Random) -> list[Scenario]:
    """A request or grant signature naming a player no key in the parcel has as its own: answered
    retry later, and the player logged."""
    out = []
    naming = [
        c
        for c in cases()
        if c.kind in NOT_JUDGED
        and c.names is not None
        and c.names[0] == "player"
        and passes_in_own_environment(c)
        and c.environment in environments(1)
    ]
    for n, case in enumerate(rng.sample(naming, PER_GROUP)):
        other = draw(rng, ordinary()[case.environment], 1)
        out.append(
            Scenario(
                f"unresolved player {n}",
                "a named player is unresolved",
                case.environment,
                (Post((case, other[0])),),
            )
        )
    return out


def mixed(rng: random.Random) -> list[Case]:
    env = 1
    pool = (
        ordinary()[env]
        + requests()[env]
        + [c for c in failing("other-key") if c.environment == env]
    )
    return rng.sample(pool, rng.randint(2, 6))


def repeated(rng: random.Random) -> list[Scenario]:
    """The same parcel posted twice."""
    out = []
    for n in range(PER_GROUP):
        records = tuple(mixed(rng))
        out.append(
            Scenario(f"repeat {n}", "the same parcel twice", 1, (Post(records), Post(records)))
        )
    return out


BUILDERS: list[Callable[[random.Random], list[Scenario]]] = [
    all_stored,
    already_held,
    twice_in_one_parcel,
    *[(lambda g: lambda rng: failed_check(rng, g))(group) for group in FAILED_CHECKS],
    held_back,
    requests_wait,
    over_budget,
    stale_epoch,
    huge_budget,
    window_refills,
    early_answers,
    no_epoch,
    empty,
    damaged,
    wrong_environment,
    oversized,
    unresolved_players,
    unknown_holds_later,
    own_player_resolved,
    repeated,
]


@cache
def scenarios() -> list[Scenario]:
    rng = random.Random(20261204)
    return [scenario for build in BUILDERS for scenario in build(rng)]


def groups() -> dict[str, list[Scenario]]:
    out: dict[str, list[Scenario]] = {}
    for scenario in scenarios():
        out.setdefault(scenario.group, []).append(scenario)
    return out
