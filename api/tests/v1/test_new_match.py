"""The New match page's endpoints, GET /api/v1/new-match/recent-opponents and
GET /api/v1/new-match/opponents, against real PostgreSQL: records go in with app.db.records.store,
and every expected answer comes from the plain model in players_support.py, fed the same records.
Each behaviour has at least FLOOR cases. Recent opponents are picked at random for now, so what
must hold of every pick is checked over PICKS requests."""

import random
from dataclasses import dataclass
from functools import cache
from typing import Any
from urllib.parse import urlencode

import pytest
from fastapi.testclient import TestClient

from app.db.records import NewRecord
from tests.v1.conftest import Serve
from tests.v1.players_support import FLOOR, Model, ModelPlayer, get, model_of, picks, singles

SEEDS = range(FLOOR)
RECENT_LIMIT = 4
SEARCH_LIMIT = 10
# Requests per case for what must hold of every random pick: with 5 to 14 others, a given player
# goes unpicked in all of them with a chance under 1 in 10^8.
PICKS = 80


def recent_url(player: str | None) -> str:
    query = urlencode([("player", player)]) if player is not None else ""
    return "/api/v1/new-match/recent-opponents" + (f"?{query}" if query else "")


def opponents_url(player: str | None, search: str | None) -> str:
    params = []
    if player is not None:
        params.append(("player", player))
    if search is not None:
        params.append(("filter[username]", search))
    return "/api/v1/new-match/opponents" + (f"?{urlencode(params)}" if params else "")


def found_on(document: dict[str, Any]) -> list[ModelPlayer]:
    return [
        ModelPlayer(id=resource["id"], username=resource["attributes"]["username"])
        for resource in document["data"]
    ]


def ids_on(document: dict[str, Any]) -> list[str]:
    return [resource["id"] for resource in document["data"]]


# A player id no record's key gives: the device asking has not stored a record yet.
def stranger(seed: int) -> str:
    return random.Random(f"stranger {seed}").randbytes(32).hex()


@dataclass(frozen=True)
class Case:
    """Records to store, and the `player` the page sends: one of theirs, a stranger, or none."""

    records: list[NewRecord]
    player: str | None

    def others(self, model: Model) -> list[ModelPlayer]:
        return [p for p in model.players() if p.id != self.player]


# Recent opponents.


def some(seed: int) -> Case:
    """5 to 13 players other than the device's own, which is one of the players."""
    records = picks(seed, singles(), 6 + seed % 9)
    model = model_of(records)
    player = random.Random(seed).choice(model.players()).id
    return Case(records, player)


def few(seed: int) -> Case:
    """Fewer than four players other than the device's own: on even seeds the device's player is
    one of them, on odd seeds it is a stranger or (every fourth) not sent at all."""
    count = seed % RECENT_LIMIT
    if seed % 2 == 0:
        records = picks(seed, singles(), count + 1)
        return Case(records, random.Random(seed).choice(model_of(records).players()).id)
    return Case(picks(seed, singles(), count), None if seed % 4 == 1 else stranger(seed))


def strangers(seed: int) -> Case:
    """5 to 12 players, asked for by a stranger, or (odd seeds) by nobody."""
    records = picks(seed, singles(), 5 + seed % 8)
    return Case(records, None if seed % 2 else stranger(seed))


def recent_picks(client: TestClient, case: Case) -> list[list[str]]:
    return [ids_on(get(client, recent_url(case.player))) for _ in range(PICKS)]


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_offers_four_when_there_are_more(serve: Serve, seed: int) -> None:
    case = some(seed)
    client, _ = serve(case.records)
    assert len(get(client, recent_url(case.player))["data"]) == RECENT_LIMIT


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_offers_everyone_else_when_there_are_fewer_than_four(
    serve: Serve, seed: int
) -> None:
    case = few(seed)
    client, model = serve(case.records)
    found = sorted(found_on(get(client, recent_url(case.player))), key=lambda p: p.id)
    assert found == sorted(case.others(model), key=lambda p: p.id)


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_offers_listed_players_with_their_usernames(serve: Serve, seed: int) -> None:
    case = some(seed)
    client, model = serve(case.records)
    listed = set(model.players())
    assert all(set(found_on(get(client, recent_url(case.player)))) <= listed for _ in range(PICKS))


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_never_offers_the_devices_own_player(serve: Serve, seed: int) -> None:
    case = some(seed)
    client, _ = serve(case.records)
    assert all(case.player not in ids for ids in recent_picks(client, case))


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_never_offers_a_player_twice_at_once(serve: Serve, seed: int) -> None:
    case = some(seed)
    client, _ = serve(case.records)
    assert all(len(set(ids)) == len(ids) for ids in recent_picks(client, case))


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_picks_every_other_player_in_time(serve: Serve, seed: int) -> None:
    case = some(seed)
    client, model = serve(case.records)
    picked = {player for ids in recent_picks(client, case) for player in ids}
    assert picked == {player.id for player in case.others(model)}


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_leaves_nobody_out_for_a_stranger(serve: Serve, seed: int) -> None:
    case = strangers(seed)
    client, model = serve(case.records)
    picked = {player for ids in recent_picks(client, case) for player in ids}
    assert picked == {player.id for player in model.players()}


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_resources_hold_only_the_id_and_username(serve: Serve, seed: int) -> None:
    case = some(seed)
    client, _ = serve(case.records)
    data = get(client, recent_url(case.player))["data"]
    assert all(
        set(resource) == {"type", "id", "attributes"}
        and resource["type"] == "players"
        and set(resource["attributes"]) == {"username"}
        for resource in data
    )


@pytest.mark.parametrize("seed", SEEDS)
def test_recent_document_holds_only_data(serve: Serve, seed: int) -> None:
    case = few(seed)
    client, _ = serve(case.records)
    assert set(get(client, recent_url(case.player))) == {"data"}


# Not a player id: the wrong length, characters other than lower-case hexadecimal, or space.
BAD_PLAYERS = [
    "",
    " ",
    "0",
    "a" * 63,
    "a" * 65,
    "0" * 128,
    "A" * 64,
    "F" + "0" * 63,
    "0" * 63 + "B",
    "a" * 63 + "A",
    "Ab" * 32,
    "DEADBEEF" * 8,
    "0" * 31 + "C" + "0" * 32,
    "g" * 64,
    "0" * 63 + "g",
    "0x" + "0" * 62,
    " " + "0" * 63,
    "0" * 63 + " ",
    "0" * 32 + " " + "0" * 31,
    "0" * 63 + "\n",
    "-" + "1" * 63,
    "١" * 64,
    "０" * 64,
    "0" * 62 + "%2",
    "null",
]


@pytest.fixture
def client(serve: Serve) -> TestClient:
    """A client of a database holding a few players."""
    return serve(picks(0, singles(), 5))[0]


@pytest.mark.parametrize("player", BAD_PLAYERS)
def test_recent_refuses_a_player_that_is_not_a_player_id(client: TestClient, player: str) -> None:
    assert client.get(recent_url(player)).status_code == 400


@pytest.mark.parametrize("player", BAD_PLAYERS)
def test_recent_says_why_it_refuses_a_player(client: TestClient, player: str) -> None:
    assert client.get(recent_url(player)).json() == {
        "errors": [
            {
                "status": "400",
                "title": "Bad Request",
                "detail": "player must be a player id: 64 lower-case hexadecimal digits",
            }
        ]
    }


# Search.


@dataclass(frozen=True)
class Search:
    """Records, the `player` the page sends, and its search."""

    case: Case
    search: str

    def expected(self, model: Model) -> list[ModelPlayer]:
        return [p for p in model.players(self.search) if p.id != self.case.player]


def crowd(seed: int) -> Search:
    """30 to 70 players. The search is part of one of their usernames, one to three characters
    long and holding a letter (so its case can differ), that finds two players or more: anything
    from two to all of them. The device's own player is one of the first ten it finds (it would be
    offered, but for the rule), so someone else is always found too."""
    chooser = random.Random(seed)
    records = picks(seed, singles(), chooser.randint(30, 70))
    model = model_of(records)
    while True:
        name = chooser.choice(model.players()).username
        length = chooser.randint(1, 3)
        start = chooser.randint(0, len(name) - length)
        search = name[start : start + length]
        if any(c.isalpha() for c in search) and len(model.players(search)) >= 2:
            break
    player = chooser.choice(model.players(search)[:SEARCH_LIMIT]).id
    return Search(Case(records, player), search)


@cache
def exactly(count: int) -> list[Search]:
    """FLOOR searches that find exactly `count` players other than the device's own, which the
    search also finds: the first seeds' crowds with a part of the device's username that does."""
    found: list[Search] = []
    seed = 0
    while len(found) < FLOOR:
        chooser = random.Random(f"exactly {count} {seed}")
        records = picks(seed + 1000 * count, singles(), chooser.randint(30, 70))
        model = model_of(records)
        for player in chooser.sample(model.players(), len(model.players())):
            name = player.username
            parts = {name[i:j] for i in range(len(name)) for j in range(i + 1, len(name) + 1)}
            fits = sorted(p for p in parts if len(model.players(p)) == count + 1)
            if fits:
                found.append(Search(Case(records, player.id), chooser.choice(fits)))
                break
        seed += 1
    return found


def search_document(client: TestClient, search: Search) -> dict[str, Any]:
    return get(client, opponents_url(search.case.player, search.search))


@pytest.mark.parametrize("seed", SEEDS)
def test_search_finds_the_first_ten_others_a_to_z(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    client, model = serve(search.case.records)
    assert found_on(search_document(client, search)) == search.expected(model)[:SEARCH_LIMIT]


@pytest.mark.parametrize("seed", SEEDS)
def test_search_says_whether_more_matched(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    client, model = serve(search.case.records)
    more = len(search.expected(model)) > SEARCH_LIMIT
    assert search_document(client, search)["meta"] == {"more": more}


@pytest.mark.parametrize("seed", SEEDS)
def test_search_never_offers_the_devices_own_player(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    client, _ = serve(search.case.records)
    assert search.case.player not in ids_on(search_document(client, search))


@pytest.mark.parametrize("search", exactly(SEARCH_LIMIT), ids=lambda s: s.search)
def test_search_finding_exactly_ten_others_offers_them_all(serve: Serve, search: Search) -> None:
    client, model = serve(search.case.records)
    assert found_on(search_document(client, search)) == search.expected(model)


@pytest.mark.parametrize("search", exactly(SEARCH_LIMIT), ids=lambda s: s.search)
def test_search_finding_exactly_ten_others_says_no_more(serve: Serve, search: Search) -> None:
    client, _ = serve(search.case.records)
    assert search_document(client, search)["meta"] == {"more": False}


@pytest.mark.parametrize("search", exactly(SEARCH_LIMIT + 1), ids=lambda s: s.search)
def test_search_finding_eleven_others_offers_ten(serve: Serve, search: Search) -> None:
    client, model = serve(search.case.records)
    expected = search.expected(model)[:SEARCH_LIMIT]
    assert found_on(search_document(client, search)) == expected


@pytest.mark.parametrize("search", exactly(SEARCH_LIMIT + 1), ids=lambda s: s.search)
def test_search_finding_eleven_others_says_more(serve: Serve, search: Search) -> None:
    client, _ = serve(search.case.records)
    assert search_document(client, search)["meta"] == {"more": True}


@pytest.mark.parametrize("seed", SEEDS)
def test_search_leaves_nobody_out_for_a_stranger(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    player = None if seed % 2 else stranger(seed)
    client, model = serve(search.case.records)
    found = found_on(get(client, opponents_url(player, search.search)))
    assert found == model.players(search.search)[:SEARCH_LIMIT]


# JavaScript's trim's spaces, as the page might send them if it did not trim.
SPACES = [" ", "\t", "\n", " ", "　", "﻿", " ", " \t "]


@pytest.mark.parametrize("seed", SEEDS)
def test_search_is_trimmed(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    space = SPACES[seed % len(SPACES)]
    client, model = serve(search.case.records)
    untrimmed = get(client, opponents_url(search.case.player, space + search.search + space))
    assert found_on(untrimmed) == search.expected(model)[:SEARCH_LIMIT]


# Characters only one of JavaScript's trim and Python's str.strip removes: the byte order mark is
# a JavaScript space and not a Python one; the information separators and next line are the other
# way round.
ONLY_JAVASCRIPT_SPACE = "﻿"
ONLY_PYTHON_SPACES = ["\x1c", "\x1d", "\x1e", "\x1f", "\x85"]


@pytest.mark.parametrize("seed", SEEDS)
def test_search_is_trimmed_as_the_page_trims_it(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    client, model = serve(search.case.records)
    if seed % 2 == 0:
        sent = ONLY_JAVASCRIPT_SPACE + search.search + ONLY_JAVASCRIPT_SPACE
        expected = search.expected(model)[:SEARCH_LIMIT]
    else:
        space = ONLY_PYTHON_SPACES[seed // 2 % len(ONLY_PYTHON_SPACES)]
        sent = space + search.search
        expected = []
    assert found_on(get(client, opponents_url(search.case.player, sent))) == expected


@pytest.mark.parametrize("seed", SEEDS)
def test_search_ignores_case(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    client, model = serve(search.case.records)
    shouted = get(client, opponents_url(search.case.player, search.search.upper()))
    assert found_on(shouted) == search.expected(model)[:SEARCH_LIMIT]


# Searches that find nobody: none, or only spaces.
EMPTY_SEARCHES: list[str | None] = [None, "", *SPACES, "  ", "\r\n", " ", " ", "\v"]


@pytest.mark.parametrize("seed", SEEDS)
def test_an_empty_search_finds_nobody(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    client, _ = serve(search.case.records)
    empty = EMPTY_SEARCHES[seed % len(EMPTY_SEARCHES)]
    assert get(client, opponents_url(search.case.player, empty)) == {
        "data": [],
        "meta": {"more": False},
    }


@pytest.mark.parametrize("seed", SEEDS)
def test_search_resources_hold_only_the_id_and_username(serve: Serve, seed: int) -> None:
    search = crowd(seed)
    client, _ = serve(search.case.records)
    assert all(
        set(resource) == {"type", "id", "attributes"}
        and resource["type"] == "players"
        and set(resource["attributes"]) == {"username"}
        for resource in search_document(client, search)["data"]
    )


@pytest.mark.parametrize("player", BAD_PLAYERS)
def test_search_refuses_a_player_that_is_not_a_player_id(client: TestClient, player: str) -> None:
    assert client.get(opponents_url(player, "a")).status_code == 400


@pytest.mark.parametrize("player", BAD_PLAYERS)
def test_search_says_why_it_refuses_a_player(client: TestClient, player: str) -> None:
    assert client.get(opponents_url(player, "a")).json() == {
        "errors": [
            {
                "status": "400",
                "title": "Bad Request",
                "detail": "player must be a player id: 64 lower-case hexadecimal digits",
            }
        ]
    }
