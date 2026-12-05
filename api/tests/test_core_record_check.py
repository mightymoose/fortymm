"""Checking one record through the core's Python module (core/bindings/python), against
core/vectors/signed-records.json and core/vectors/records.json (mounted at
/opt/fortymm-core/cases by api:test and verify).

No expected answer comes from the core. signed-records.json states how each case was made (its
records.json source, the key written over its signer, what its signature is, the environment to
check it in), by a plain-Python signer; records.json states how each source body decodes, or why
it does not. This file combines those facts a second time in plain Python (FORMAT.md section 4,
"Checking a record"), as tests/record_check.rs does in Rust.

Then, end to end: small parcels of these records go through check_record and then
fortymm_core.intake, and must get the outcomes a plain Python intake gives, written from
requirements/journal/ServerIntake.dfy and fed the plain checks, not the core's.
"""

import hashlib
import json
import random
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

import fortymm_core
import pytest
from fortymm_core import Check, Item, RecordCheck

CASES = Path("/opt/fortymm-core/cases")
FLOOR = 20
ACCOUNT_LABEL = b"fortymm.account.v1\x00"


def sha256(*parts: bytes) -> bytes:
    return hashlib.sha256(b"".join(parts)).digest()


def account_of(key: bytes) -> bytes:
    return sha256(ACCOUNT_LABEL, key)


def mapped_account(player: bytes) -> bytes:
    """The account the tests' map gives a named player."""
    return sha256(b"an account in the test map", player)


@dataclass(frozen=True)
class Case:
    name: str
    body: bytes
    signature: bytes
    environment: int
    signer: bytes | None
    made: str
    # From records.json: the source body's environment, class and named party, or why it does
    # not decode.
    reads: bool
    body_environment: int | None
    kind: str | None
    names: tuple[str, bytes] | None
    unreadable: str | None
    key_of: str | None
    # The byte written over the signer's first, if one was: no compressed key starts with it.
    signer_first_byte: int | None
    # For a record signed with another case's key, that case.
    leader: str | None


@cache
def signed_file() -> dict[str, Any]:
    file: dict[str, Any] = json.loads((CASES / "signed-records.json").read_text())
    return file


@cache
def sources() -> dict[str, dict[str, Any]]:
    records = json.loads((CASES / "records.json").read_text())["cases"]
    return {case["name"]: case for case in records}


def to_case(raw: dict[str, Any]) -> Case:
    source = sources()[raw["source"]]
    reading = source.get("reading")
    names: tuple[str, bytes] | None = None
    if reading is not None and reading["affects"] is not None:
        ((party, value),) = reading["affects"].items()
        names = (party, bytes.fromhex(value))
    return Case(
        name=raw["name"],
        body=bytes.fromhex(raw["body"]),
        signature=bytes.fromhex(raw["signature"]),
        environment=raw["environment"],
        signer=None if raw["signer"] is None else bytes.fromhex(raw["signer"]),
        made=raw["made"],
        reads=reading is not None,
        body_environment=None if reading is None else source["expected"]["fields"]["2"],
        kind=None if reading is None else reading["kind"],
        names=names,
        unreadable=None if reading is not None else source["expected"]["unreadable"],
        key_of=raw.get("key_of"),
        signer_first_byte=raw.get("signer_first_byte"),
        leader=raw.get("leader"),
    )


@cache
def cases() -> list[Case]:
    return [to_case(raw) for raw in signed_file()["cases"]]


@cache
def same_signer() -> list[Case]:
    return [to_case(raw) for raw in signed_file()["same_signer"]]


def by_name() -> dict[str, Case]:
    return {case.name: case for case in cases() + same_signer()}


@cache
def full_map() -> dict[bytes, bytes]:
    return {
        case.names[1]: mapped_account(case.names[1])
        for case in cases()
        if case.names is not None and case.names[0] == "player"
    }


# ------------------------------------------------------------------------------------------------
# The plain check.


def reason_key(reason: str) -> int | None:
    name, _, rest = reason.partition("(")
    if name in ("MissingField", "UnexpectedField", "BadField"):
        return int(rest.rstrip(")"))
    return None


def signer_read(reason: str) -> bool:
    """Strict decoding gets past key 3 before the reason it fails for."""
    key = reason_key(reason)
    return key is not None and key > 3


def uint_head(body: bytes, at: int) -> tuple[int, int]:
    """An unsigned integer's head at `at` (major type 0): its value and where the next item
    starts."""
    first = body[at]
    assert first >> 5 == 0, "an unsigned integer"
    info = first & 0x1F
    if info < 24:
        return info, at + 1
    size = {24: 1, 25: 2, 26: 4, 27: 8}[info]
    return int.from_bytes(body[at + 1 : at + 1 + size]), at + 1 + size


def header_at_key_3(body: bytes) -> tuple[int, bytes]:
    """The environment (key 2) and signer (key 3) of a body whose keys 0 to 3 decode: a map head,
    three unsigned keys and values, then key 3 and its 33 bytes."""
    assert body[0] >> 5 == 5, "a map"
    at, environment = 1, 0
    for key in range(3):
        found, at = uint_head(body, at)
        assert found == key
        environment, at = uint_head(body, at)
    found, at = uint_head(body, at)
    assert found == 3
    assert body[at : at + 2] == b"\x58\x21"
    return environment, body[at + 2 : at + 35]


def signer_at_key_3(body: bytes) -> bytes:
    return header_at_key_3(body)[1]


CBOR_TEXT = {
    "Truncated": "the input ends inside a value",
    "TrailingBytes": "bytes follow the value",
    "NotShortest": "an integer or length not in its shortest form",
}


def reason_text(reason: str) -> str:
    """How the core words a decoding reason, written out from records.json's name for it."""
    key = reason_key(reason)
    if key is not None:
        what = {"MissingField": "is missing", "UnexpectedField": "is not allowed here"}
        return f"field {key} " + what.get(reason.partition("(")[0], "is malformed")
    if reason.startswith("Cbor("):
        return "not canonical CBOR: " + CBOR_TEXT[reason[5:-1]]
    return {"TooLarge": "the body is longer than 4096 bytes", "NotARecord": "not a record"}[reason]


def signer_view(key: bytes) -> tuple[bytes, bytes]:
    return (key, account_of(key))


# A check as plain values: ("passed", kind, signer, names) / ("failed-decode", signer or None) /
# ("failed-signature", signer), a signer being (key, account).
type View = tuple[Any, ...]


def expected_check(case: Case, players: dict[bytes, bytes]) -> tuple[View, str | None, list[bytes]]:
    """The check, the failure's text, and the unresolved players, with `players` known."""
    if case.signer_first_byte is not None:
        return ("failed-decode", None), "does not decode: field 3 is malformed", []
    if not case.reads:
        assert case.unreadable is not None
        if not signer_read(case.unreadable):
            return ("failed-decode", None), "does not decode: " + reason_text(case.unreadable), []
        # The environment is checked as soon as the signer is read.
        environment, key = header_at_key_3(case.body)
        failure = (
            "does not decode: " + reason_text(case.unreadable)
            if environment == case.environment
            else f"made for environment {environment}"
        )
        return ("failed-decode", signer_view(key)), failure, []
    assert case.signer is not None
    signer = signer_view(case.signer)
    if case.environment != case.body_environment:
        return ("failed-decode", signer), f"made for environment {case.body_environment}", []
    if case.made != "good":
        return ("failed-signature", signer), "its signature does not verify", []
    names: list[bytes] = []
    unresolved: list[bytes] = []
    if case.names is not None:
        party, value = case.names
        if party == "key":
            names = [account_of(value)]
        elif value in players:
            names = [players[value]]
        else:
            unresolved = [value]
    return ("passed", case.kind, signer, sorted(names)), None, unresolved


def view(check: Check) -> View:
    def signer(s: Any) -> tuple[bytes, bytes] | None:
        return None if s is None else (s.key, s.account)

    if isinstance(check, Check.Passed):
        return ("passed", check.kind, signer(check.signer), sorted(check.names))
    if isinstance(check, Check.FailedDecode):
        return ("failed-decode", signer(check.signer))
    assert isinstance(check, Check.FailedSignature)
    return ("failed-signature", signer(check.signer))


def run(case: Case, players: dict[bytes, bytes]) -> RecordCheck:
    return fortymm_core.check_record(case.body, case.signature, case.environment, players)


def differing(chosen: Sequence[Case], holds: Callable[[Case], bool]) -> list[str]:
    return [case.name for case in chosen if not holds(case)]


# ------------------------------------------------------------------------------------------------
# Groups, worked out from the facts.


def group_of(case: Case) -> list[str]:
    if case.signer_first_byte is not None:
        return ["signer not read", "signer with a bad first byte", "first fault at key 3"]
    if not case.reads:
        assert case.unreadable is not None
        read = signer_read(case.unreadable)
        out = ["signer read" if read else "signer not read"]
        key = reason_key(case.unreadable)
        if key is not None:
            out.append(f"first fault at key {key}" if key <= 3 else "first fault after key 3")
        if read and header_at_key_3(case.body)[0] != case.environment:
            out.append("fails after key 3, another environment")
        if case.unreadable == "TooLarge":
            out.append("over the size limit")
        return out
    if case.environment != case.body_environment:
        assert case.body_environment is not None
        out = ["wrong environment"]
        if case.made != "good":
            out.append("wrong environment, bad signature")
        if case.environment < case.body_environment:
            out.append("wrong environment, below the record's")
        differ = case.environment ^ case.body_environment
        if differ >> 32 and not differ & 0xFFFFFFFF:
            out.append("wrong environment, high bits only")
        return out
    out = [case.made if case.made != "good" else "passes"]
    if case.kind == "unknown":
        out.append("unknown kind, " + ("good" if case.made == "good" else "bad"))
    if case.made == "good" and case.names is not None and case.names[0] == "player":
        out.append("names a player")
    return out


GROUPS = [
    "passes",
    "signer read",
    "signer not read",
    "other-key",
    "other-body",
    "high-s",
    "off-curve",
    "wrong environment",
    "unknown kind, good",
    "unknown kind, bad",
    "over the size limit",
    "names a player",
    "signer with a bad first byte",
    "first fault at key 0",
    "first fault at key 1",
    "first fault at key 2",
    "first fault at key 3",
    "first fault after key 3",
    "fails after key 3, another environment",
    "wrong environment, bad signature",
    "wrong environment, below the record's",
    "wrong environment, high bits only",
]


def test_the_case_file_has_seven_cases_per_decoding_body_and_one_per_other() -> None:
    """One per records.json case; six more per decoding one (four other environments, a bad
    signature in its own and in another); and a bad first byte for every tenth decoding one."""
    records = list(sources().values())
    decoding = sum(1 for case in records if "reading" in case)
    assert len(cases()) == len(records) + 6 * decoding + -(-decoding // 10)


def test_every_group_has_at_least_20_cases() -> None:
    counts = {group: 0 for group in GROUPS}
    for case in cases():
        for group in group_of(case):
            counts[group] += 1
    assert [group for group, count in counts.items() if count < FLOOR] == []


def test_there_are_at_least_20_records_signed_with_an_unknown_kind_s_key() -> None:
    assert sum(1 for case in same_signer() if case.key_of is not None) >= FLOOR


def test_every_case_has_the_id_of_its_bytes() -> None:
    players = full_map()
    assert differing(cases(), lambda c: run(c, players).id == sha256(c.body)) == []


def test_every_case_gets_the_check_its_facts_give() -> None:
    players = full_map()
    assert (
        differing(
            cases() + same_signer(),
            lambda c: view(run(c, players).check) == expected_check(c, players)[0],
        )
        == []
    )


def test_every_case_gives_the_failure_its_facts_give() -> None:
    players = full_map()

    assert (
        differing(cases(), lambda c: run(c, players).failure == expected_check(c, players)[1]) == []
    )


def test_with_no_players_known_every_named_player_is_reported_and_left_out() -> None:
    def holds(case: Case) -> bool:
        result = run(case, {})
        check, _, unresolved = expected_check(case, {})
        return (view(result.check), result.unresolved) == (check, unresolved)

    assert differing(cases(), holds) == []


def test_with_every_player_known_none_is_reported() -> None:
    players = full_map()
    assert differing(cases(), lambda c: run(c, players).unresolved == []) == []


# ------------------------------------------------------------------------------------------------
# Input of the wrong form.

SAMPLE = signed_file()["cases"][0]


@pytest.mark.parametrize("length", [0, 63, 65])
def test_refuses_a_signature_of_another_length(length: int) -> None:
    with pytest.raises(ValueError):
        fortymm_core.check_record(bytes.fromhex(SAMPLE["body"]), bytes(length), 1, {})


@pytest.mark.parametrize("environment", [-1, 1 << 64])
def test_refuses_an_environment_out_of_range(environment: int) -> None:
    with pytest.raises(ValueError):
        fortymm_core.check_record(bytes.fromhex(SAMPLE["body"]), bytes(64), environment, {})


@pytest.mark.parametrize("player", [bytes(31), bytes(33)])
def test_refuses_a_player_of_another_length(player: bytes) -> None:
    with pytest.raises(ValueError):
        fortymm_core.check_record(bytes.fromhex(SAMPLE["body"]), bytes(64), 1, {player: bytes(32)})


@pytest.mark.parametrize("account", [bytes(31), bytes(33)])
def test_refuses_an_account_of_another_length(account: bytes) -> None:
    with pytest.raises(ValueError):
        fortymm_core.check_record(bytes.fromhex(SAMPLE["body"]), bytes(64), 1, {bytes(32): account})


# ------------------------------------------------------------------------------------------------
# End to end: check_record, then intake, against a plain intake fed the plain checks.

GATED = {"request", "grant", "unknown"}
DEPENDED_ON = GATED | {"player"}


@dataclass(frozen=True)
class Plain:
    """An item as ServerIntake.dfy has it."""

    id: bytes
    held: bool
    kind: str  # the kind intake judges it by: unknown for a failed record
    passed: bool
    signer: tuple[bytes, bytes] | None  # (key, account), None when not read
    names: tuple[bytes, ...]


def plain_item(case: Case, held: bool, players: dict[bytes, bytes]) -> Plain:
    check, _, _ = expected_check(case, players)
    passed = check[0] == "passed"
    return Plain(
        id=sha256(case.body),
        held=held,
        kind=check[1] if passed else "unknown",
        passed=passed,
        signer=check[2] if passed else check[1],
        names=tuple(check[3]) if passed else (),
    )


def plain_intake(items: list[Plain], budget: dict[bytes, int], stale: bool) -> list[str]:
    """ServerIntake.dfy's Step, record by record."""
    retried, left = stale, dict(budget)
    waiting: set[bytes] = set()
    stored: set[bytes] = set()
    out = []
    for it in items:
        if it.held or it.id in stored:
            out.append("early")
            continue
        # A record whose signer could not be read failed decoding, so it is judged as unknown and
        # is told "retry later" before its signer would matter.
        key, account = it.signer if it.signer is not None else (b"", b"")
        if (
            stale
            or it.kind == "unknown"
            or (retried and it.kind in GATED)
            or account in waiting
            or left.get(key, 0) == 0
        ):
            retried = retried or it.kind in DEPENDED_ON
            if it.kind in GATED and it.signer is not None:
                waiting.add(account)
                if it.kind != "unknown":
                    waiting.update(it.names)
            out.append("retry")
        else:
            left[key] -= 1
            stored.add(it.id)
            out.append("store")
    return out


@dataclass(frozen=True)
class Parcel:
    name: str
    records: list[tuple[Case, bool]]  # each case, and whether the ledger held it before
    budget: dict[bytes, int]
    parcel_epoch: int | None


def through_the_core(parcel: Parcel, players: dict[bytes, bytes]) -> list[str]:
    items = []
    for case, held in parcel.records:
        result = run(case, players)
        items.append(Item(result.id, held, result.check))
    return list(fortymm_core.intake(items, parcel.budget, parcel.parcel_epoch, 5))


def through_the_plain(parcel: Parcel, players: dict[bytes, bytes]) -> list[str]:
    items = [plain_item(case, held, players) for case, held in parcel.records]
    stale = parcel.parcel_epoch is not None and parcel.parcel_epoch != 5
    return plain_intake(items, parcel.budget, stale)


def small_parcels() -> list[Parcel]:
    """60 parcels of 2 to 8 records, about two in three drawn from the records that pass and the
    rest from every case, some held, some repeated, with budgets of 0 to 3 (mostly some) for the
    keys in them, and about one in four carrying another epoch."""
    draw = random.Random(20261204)
    pool = cases() + same_signer()
    passing = [case for case in pool if expected_check(case, full_map())[0][0] == "passed"]
    parcels = []
    for n in range(60):
        chosen = [
            draw.choice(passing if draw.random() < 0.65 else pool)
            for _ in range(draw.randint(2, 7))
        ]
        if draw.random() < 0.3:
            chosen.append(draw.choice(chosen))
        records = [(case, draw.random() < 0.15) for case in chosen]
        keys = {case.signer for case in chosen if case.signer is not None}
        keys |= {
            signer_at_key_3(c.body)
            for c in chosen
            if not c.reads and c.unreadable and signer_read(c.unreadable)
        }
        budget = {key: draw.choice([0, 1, 2, 3, 3]) for key in keys}
        epoch = draw.choice([None, None, None, 5, 5, 5, 4, 6])
        parcels.append(Parcel(f"parcel {n}", records, budget, epoch))
    return parcels


def test_there_are_at_least_20_small_parcels() -> None:
    assert len(small_parcels()) >= FLOOR


def test_small_parcels_get_the_outcomes_a_plain_intake_gives() -> None:
    players = full_map()
    differ = [
        parcel.name
        for parcel in small_parcels()
        if through_the_core(parcel, players) != through_the_plain(parcel, players)
    ]
    assert differ == []


def unknown_pairs() -> list[tuple[Case, Case, list[Case]]]:
    """Each unknown kind with a good signature, the same body with its bad signature (same signer),
    and the records signed later with its key."""
    named = by_name()
    pairs = []
    followers: dict[str, list[Case]] = {}
    for case in same_signer():
        if case.key_of is not None:
            followers.setdefault(case.key_of, []).append(case)
    for leader, after in followers.items():
        good = named[f"{leader} good"]
        (bad,) = [
            named[f"{leader} {made}"]
            for made in ("other-key", "other-body", "high-s")
            if f"{leader} {made}" in named
        ]
        pairs.append((good, bad, after))
    return pairs


def unknown_parcel(leader: Case, after: list[Case], others: list[Case]) -> Parcel:
    """The unknown kind first, then another key's record of another kind and another key's
    request, then the records its own key signed later. Every key has budget for all of them."""
    records = [(leader, False), (others[0], False), (others[1], False)] + [
        (case, False) for case in after
    ]
    keys = {case.signer for case, _ in records if case.signer is not None}
    return Parcel(leader.name, records, {key: 9 for key in keys}, None)


def test_there_are_at_least_20_unknown_kinds_with_records_signed_later_by_their_key() -> None:
    assert len(unknown_pairs()) >= FLOOR


def test_an_unknown_kind_holds_back_the_same_records_whether_its_signature_is_good_or_bad() -> None:
    players = full_map()
    passes = [c for c in cases() if group_of(c) == ["passes"]]
    other = next(c for c in passes if c.kind == "other")
    request = next(c for c in passes if c.kind == "request" and c.names is None)
    differ = []
    for good, bad, after in unknown_pairs():
        with_good = through_the_core(unknown_parcel(good, after, [other, request]), players)
        with_bad = through_the_core(unknown_parcel(bad, after, [other, request]), players)
        plain = through_the_plain(unknown_parcel(good, after, [other, request]), players)
        # The unknown kind and every record of its key wait; the other key's record of another
        # kind is stored; the other key's request waits behind the unknown kind.
        wanted = ["retry", "store", "retry"] + ["retry"] * len(after)
        if not (with_good == with_bad == plain == wanted):
            differ.append(good.name)
    assert differ == []


# ------------------------------------------------------------------------------------------------
# Holding back through what a check carries: the accounts a held-back request names, and the
# signer of a record that failed decoding. Each parcel's later record waits only because of that.


def followers() -> list[Case]:
    """Records of another known kind that pass and name nothing, each with its own key."""
    return [
        case
        for case in cases()
        if group_of(case) == ["passes"] and case.kind == "other" and case.names is None
    ]


def naming_parcels() -> list[tuple[Parcel, dict[bytes, bytes]]]:
    """A request or grant signature that names a player, held back because its signer has no
    budget, then a record signed by the key whose account the map gives that player."""
    naming = [
        case
        for case in cases()
        if "names a player" in group_of(case) and case.kind in ("request", "grant")
    ]
    out = []
    for leader, follower in zip(naming[:30], followers(), strict=False):
        assert leader.signer is not None and follower.signer is not None
        assert leader.names is not None
        players = {leader.names[1]: account_of(follower.signer)}
        budget = {leader.signer: 0, follower.signer: 5}
        parcel = Parcel(leader.name, [(leader, False), (follower, False)], budget, None)
        out.append((parcel, players))
    return out


def failed_leader_parcels() -> list[Parcel]:
    """A body that fails decoding after its signer, then a record signed by that signer's key."""
    named = by_name()
    out = []
    for follower in same_signer():
        if follower.leader is None or follower.key_of is not None:
            continue
        leader = named[follower.leader]
        assert follower.signer is not None
        budget = {follower.signer: 5}
        out.append(Parcel(leader.name, [(leader, False), (follower, False)], budget, None))
    return out


def test_there_are_at_least_20_parcels_held_back_by_a_named_player() -> None:
    assert len(naming_parcels()) >= FLOOR


def test_a_held_back_record_holds_back_the_account_the_map_gives_its_named_player() -> None:
    differ = [
        parcel.name
        for parcel, players in naming_parcels()
        if not (
            through_the_core(parcel, players)
            == through_the_plain(parcel, players)
            == ["retry", "retry"]
        )
    ]
    assert differ == []


def test_there_are_at_least_20_parcels_held_back_by_a_decoding_failure_s_signer() -> None:
    assert len(failed_leader_parcels()) >= FLOOR


def test_a_body_that_fails_decoding_after_its_signer_holds_back_that_signer_s_account() -> None:
    players = full_map()
    differ = [
        parcel.name
        for parcel in failed_leader_parcels()
        if not (
            through_the_core(parcel, players)
            == through_the_plain(parcel, players)
            == ["retry", "retry"]
        )
    ]
    assert differ == []
