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

import random
from collections.abc import Callable, Sequence
from dataclasses import dataclass

import fortymm_core
import pytest
from fortymm_core import Item, RecordCheck

from tests.signed_cases import (
    FLOOR,
    Case,
    account_of,
    by_name,
    cases,
    expected_check,
    full_map,
    group_of,
    plain_intake,
    plain_item,
    same_signer,
    sha256,
    signed_file,
    signer_at_key_3,
    signer_read,
    sources,
    view,
)


def run(case: Case, players: dict[bytes, bytes]) -> RecordCheck:
    return fortymm_core.check_record(case.body, case.signature, case.environment, players)


def differing(chosen: Sequence[Case], holds: Callable[[Case], bool]) -> list[str]:
    return [case.name for case in chosen if not holds(case)]


# ------------------------------------------------------------------------------------------------
# Groups, worked out from the facts.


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


def expected_kind_number(case: Case) -> int | None:
    """None for a body that does not decode, including one whose signer was given a bad first
    byte."""
    return None if case.signer_first_byte is not None else case.kind_number


def test_every_case_gives_the_kind_number_its_source_states() -> None:
    players = full_map()
    assert (
        differing(cases(), lambda c: run(c, players).kind_number == expected_kind_number(c)) == []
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
