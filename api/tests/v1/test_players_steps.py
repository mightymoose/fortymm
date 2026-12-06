"""The players list after every single record: for each sequence, records are stored one at a time,
and after each the whole list is fetched through the endpoint (every page walked, unfiltered and
with a few filters) and compared with the plain model fed the same records in the same order.

Each sequence has at least 30 records, among them a second and third record from a key already
seen, records already stored arriving again, a pair of keys whose four-character names clash, and
keys whose names sort first, last and next to each other among all the signed records' keys. Each
ends with a new key's first record, so a wrong version that shows only while a key's later record
is the newest is invisible in the final list (test_after_the_last_record_...). How many
comparisons ran is printed at the end of the run (tests/v1/conftest.py).
"""

import random
from functools import cache
from typing import Any

import fortymm_core
import pytest

from app.db.records import NewRecord
from tests.database import Database
from tests.v1 import players_support
from tests.v1.conftest import Serve
from tests.v1.players_support import (
    FLOOR,
    Model,
    Walk,
    clash_pairs,
    expected_walk,
    families,
    model_of,
    own_player,
    players_client,
    put,
    singles,
    walk,
)

SEQUENCES = range(FLOOR + 2)
PAGE_SIZE = 4


@cache
def by_name() -> list[NewRecord]:
    """The single records, in order of their keys' four-character names."""
    return sorted(singles(), key=lambda r: fortymm_core.username(own_player(r.signer_key), 4))


@cache
def sequence(seed: int) -> list[NewRecord]:
    chooser = random.Random(seed)
    ordered = by_name()
    at = chooser.randrange(1, len(ordered) - 3)
    edges = [ordered[0], ordered[-1], ordered[at], ordered[at + 1]]
    # The family is the second key of another group of clashing keys than the pair's.
    family = families()[(seed + 1) % len(families())]
    first, second = clash_pairs()[seed % len(clash_pairs())]
    if seed % 2:
        first, second = second, first
    edge_keys = {r.signer_key for r in edges}
    others = [r for r in ordered[1:-1] if r.signer_key not in edge_keys]
    picked = chooser.sample(others, 19)
    records = edges + picked[:18]
    chooser.shuffle(records)
    # A key seen, then its second and third records later on; a clashing pair, one of them with a
    # second record after the other; and records already stored arriving again.
    records.insert(chooser.randrange(0, 6), family[0])
    records.insert(chooser.randrange(8, 14), family[1])
    records.insert(chooser.randrange(16, 22), family[2])
    records.insert(chooser.randrange(0, 10), first[0])
    records.insert(chooser.randrange(12, 20), second[0])
    records.insert(chooser.randrange(21, 26), first[1])
    for _ in range(3):
        records.insert(chooser.randrange(10, len(records)), chooser.choice(records[:10]))
    # Last, a new key's first record.
    records.append(picked[18])
    return records


def searches(model: Model, seed: int) -> list[str]:
    """A few filters: every player, part of a name in capitals, and none."""
    chooser = random.Random(seed)
    name = chooser.choice(model.players()).username
    return [" - ", name[:3].upper(), "zzzz"]


def listings(client: Any, model: Model, seed: int) -> tuple[list[Walk], list[Walk]]:
    """Every page of the list, unfiltered and with each filter: what the endpoint gives, and what
    the model gives."""
    seen, wanted = [], []
    for search in ["", *searches(model, seed)]:
        seen.append(walk(client, search, PAGE_SIZE, len(model.order) + 3))
        wanted.append(expected_walk(model, search, PAGE_SIZE))
    return seen, wanted


@pytest.mark.parametrize("seed", SEQUENCES)
def test_a_sequence_has_at_least_30_records(seed: int) -> None:
    assert len(sequence(seed)) >= 30


@pytest.mark.parametrize("seed", SEQUENCES)
def test_a_sequence_ends_with_a_new_key(seed: int) -> None:
    records = sequence(seed)
    assert records[-1].signer_key not in {r.signer_key for r in records[:-1]}


@pytest.mark.parametrize("seed", SEQUENCES)
def test_a_sequence_holds_the_names_that_sort_first_and_last(seed: int) -> None:
    players = model_of(sequence(seed)).players()
    ends = [own_player(r.signer_key).hex() for r in (by_name()[0], by_name()[-1])]
    assert [players[0].id, players[-1].id] == ends


@pytest.mark.parametrize("seed", SEQUENCES)
def test_after_every_record_the_list_is_the_model_s(database: Database, seed: int) -> None:
    records = sequence(seed)
    seen, expected = [], []
    with players_client(database) as client:
        for step in range(len(records)):
            put(database, records[step : step + 1])
            got, wanted = listings(client, model_of(records[: step + 1]), seed + step)
            seen.append(got)
            expected.append(wanted)
            players_support.COMPARISONS[0] += len(got)
    assert seen == expected


@pytest.mark.parametrize("seed", SEQUENCES)
def test_after_the_last_record_the_list_is_the_model_s(serve: Serve, seed: int) -> None:
    records = sequence(seed)
    client, model = serve(records)
    got, wanted = listings(client, model, seed + len(records) - 1)
    assert got == wanted
