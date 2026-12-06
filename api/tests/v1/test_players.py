"""GET /api/v1/players against real PostgreSQL: records go in with app.db.records.store, and every
expected answer comes from the plain model in players_support.py, fed the same records in the same
order. Each group has at least FLOOR cases."""

import base64
import json
import random
from typing import Any

import fortymm_core
import pytest
from fastapi.testclient import TestClient

from app.db.records import NewRecord
from tests.database import Database
from tests.v1.conftest import Serve
from tests.v1.players_support import (
    FLOOR,
    Model,
    ModelPlayer,
    Walk,
    clash_pairs,
    expected_walk,
    families,
    get,
    model_of,
    own_player,
    picks,
    players_client,
    players_on,
    put,
    query,
    singles,
    twos,
    walk,
    walk_limit,
)

SEEDS = range(FLOOR)


@pytest.fixture
def client(serve: Serve) -> TestClient:
    """A client of a database holding no records."""
    return serve([])[0]


def some_players(seed: int, count: int) -> list[NewRecord]:
    return picks(seed, singles(), count)


# No records.

EMPTY_QUERIES = [
    query(),
    query(size=1),
    query(size=25),
    query(size=100),
    query(""),
    query("   "),
    query("a"),
    query("A"),
    query("-"),
    query("agile"),
    query("zzzz"),
    query("\u212a"),
    query("\u00df"),
    query("\u00e9"),
    query("a", 1),
    query("a", 7),
    query(" b ", 3),
    query("1", 50),
    query("x-y", 2),
    query("\t\n", 4),
    query("%", 9),
]


@pytest.mark.parametrize("url", EMPTY_QUERIES)
def test_no_records_lists_no_players(client: TestClient, url: str) -> None:
    assert get(client, url)["data"] == []


@pytest.mark.parametrize("url", EMPTY_QUERIES)
def test_no_records_counts_none(client: TestClient, url: str) -> None:
    assert get(client, url)["meta"]["page"]["total"] == 0


@pytest.mark.parametrize("url", EMPTY_QUERIES)
def test_no_records_links_no_next_page(client: TestClient, url: str) -> None:
    assert get(client, url)["links"]["next"] is None


# One player.


def one_player_records(seed: int) -> list[NewRecord]:
    """One key's records: a single record, or a family's one, two or three."""
    if seed % 2 == 0:
        return some_players(seed, 1)
    family = families()[seed % len(families())]
    return family[: 1 + seed % 3]


@pytest.mark.parametrize("seed", SEEDS)
def test_one_player_is_listed_with_their_id_and_name(serve: Serve, seed: int) -> None:
    client, model = serve(one_player_records(seed))
    assert players_on(get(client, query())) == model.players()


@pytest.mark.parametrize("seed", SEEDS)
def test_one_player_is_the_whole_resource(serve: Serve, seed: int) -> None:
    client, model = serve(one_player_records(seed))
    player = model.players()[0]
    assert get(client, query())["data"] == [
        {
            "type": "players",
            "id": player.id,
            "attributes": {
                "username": player.username,
                "matchCount": 0,
                "lastPlayedAt": None,
            },
        }
    ]


@pytest.mark.parametrize("seed", SEEDS)
def test_one_player_counts_one(serve: Serve, seed: int) -> None:
    client, _ = serve(one_player_records(seed))
    assert get(client, query())["meta"] == {"page": {"total": 1}}


# Many players over several pages.


def many(seed: int) -> tuple[list[NewRecord], int]:
    """Between 30 and 70 players, and a page size that gives several pages."""
    chooser = random.Random(seed)
    count = chooser.randint(30, 70)
    return some_players(seed, count), chooser.choice([3, 5, 7, 10, 25])


@pytest.mark.parametrize("seed", SEEDS)
def test_many_players_walk_page_by_page_as_the_model(serve: Serve, seed: int) -> None:
    records, size = many(seed)
    client, model = serve(records)
    assert walk(client, "", size, walk_limit(model, size)) == expected_walk(model, "", size)


@pytest.mark.parametrize("seed", SEEDS)
def test_many_players_first_page_is_the_model_s(serve: Serve, seed: int) -> None:
    records, _ = many(seed)
    client, model = serve(records)
    assert players_on(get(client, query())) == model.players()[:25]


def walked_ids(serve: Serve, seed: int) -> tuple[list[str], Walk, Model]:
    records, size = many(seed)
    client, model = serve(records)
    seen = walk(client, "", size, walk_limit(model, size))
    return [player.id for page in seen.pages for player in page], seen, model


@pytest.mark.parametrize("seed", SEEDS)
def test_walking_gives_no_player_twice(serve: Serve, seed: int) -> None:
    ids, _, _ = walked_ids(serve, seed)
    assert len(ids) == len(set(ids))


@pytest.mark.parametrize("seed", SEEDS)
def test_walking_gives_every_player(serve: Serve, seed: int) -> None:
    ids, _, model = walked_ids(serve, seed)
    assert set(ids) == {player.id for player in model.players()}


@pytest.mark.parametrize("seed", SEEDS)
def test_every_page_s_total_is_how_many_the_walk_gives(serve: Serve, seed: int) -> None:
    ids, seen, _ = walked_ids(serve, seed)
    assert set(seen.totals) == {len(ids)}


@pytest.mark.parametrize("seed", SEEDS)
def test_players_are_in_order_by_username_then_id(serve: Serve, seed: int) -> None:
    records, size = many(seed)
    client, _ = serve(records)
    seen = [player for page in walk(client, "", size, 100).pages for player in page]
    assert seen == sorted(seen, key=lambda player: (player.username, player.id))


# Several records from one key.


def families_and_singles(seed: int) -> list[NewRecord]:
    """Several keys with two or three records each, and some keys with one, interleaved."""
    chooser = random.Random(seed)
    chosen = chooser.sample(families(), 2) + chooser.sample(twos(), 2)
    records = [r for family in chosen for r in family[: chooser.randint(2, 3)]]
    records += some_players(seed, 6)
    chooser.shuffle(records)
    return records


@pytest.mark.parametrize("seed", SEEDS)
def test_several_records_from_one_key_are_one_player(serve: Serve, seed: int) -> None:
    client, model = serve(families_and_singles(seed))
    assert players_on(get(client, query())) == model.players()


@pytest.mark.parametrize("seed", SEEDS)
def test_several_records_from_one_key_count_once(serve: Serve, seed: int) -> None:
    records = families_and_singles(seed)
    client, _ = serve(records)
    assert get(client, query())["meta"]["page"]["total"] == len({r.signer_key for r in records})


@pytest.mark.parametrize("seed", SEEDS)
def test_a_record_stored_again_changes_nothing(serve: Serve, seed: int) -> None:
    records = families_and_singles(seed)
    again = records + random.Random(seed).sample(records, 5)
    client, model = serve(again)
    assert players_on(get(client, query())) == model.players()


# Clashing names: each pair in both orders of arrival.

PAIRS = [(i, order) for i in range(len(clash_pairs())) for order in ("first", "second")]


def clash_records(index: int, order: str) -> list[NewRecord]:
    first, second = clash_pairs()[index]
    if order == "second":
        first, second = second, first
    others = some_players(index, 3)
    return [others[0], first[0], others[1], second[0], others[2], first[1]]


def test_there_are_enough_clashing_pairs() -> None:
    assert len(clash_pairs()) >= FLOOR


@pytest.mark.parametrize(("index", "order"), PAIRS)
def test_clashing_keys_get_the_names_the_model_gives(serve: Serve, index: int, order: str) -> None:
    client, model = serve(clash_records(index, order))
    assert players_on(get(client, query())) == model.players()


@pytest.mark.parametrize("index", range(len(clash_pairs())))
def test_each_clashing_pair_shares_its_four_character_name(index: int) -> None:
    first, second = clash_pairs()[index]
    names = {fortymm_core.username(own_player(keys[0].signer_key), 4) for keys in (first, second)}
    assert len(names) == 1


@pytest.mark.parametrize(("index", "order"), PAIRS)
def test_the_later_of_two_clashing_keys_gets_a_longer_name_in_the_model(
    index: int, order: str
) -> None:
    model = model_of(clash_records(index, order))
    later = model.names[model.order[3]]
    assert len(later.rsplit("-", 1)[1]) > 4


@pytest.mark.parametrize(("index", "order"), PAIRS)
def test_the_earlier_of_two_clashing_keys_keeps_the_four_character_name(
    serve: Serve, index: int, order: str
) -> None:
    client, model = serve(clash_records(index, order))
    earlier = model.names[model.order[1]]
    names = [player.username for player in players_on(get(client, query()))]
    assert earlier in names


@pytest.mark.parametrize(("index", "order"), PAIRS)
def test_the_later_of_two_clashing_keys_does_not_get_the_four_character_name(
    serve: Serve, index: int, order: str
) -> None:
    client, model = serve(clash_records(index, order))
    later = model.order[3].hex()
    named = {player.id: player.username for player in players_on(get(client, query()))}
    assert named[later] != fortymm_core.username(model.order[3], 4)


# The filter.

SOME_SEARCHES = list(range(FLOOR))


def some_search(seed: int, model: Model) -> str:
    """Part of one player's name, in a mix of cases, maybe with space around it."""
    chooser = random.Random(seed)
    name = chooser.choice(model.players()).username
    start = chooser.randrange(len(name) - 2)
    part = name[start : start + chooser.randint(2, 5)]
    while not any(c.isalpha() for c in part):
        start = chooser.randrange(len(name) - 2)
        part = name[start : start + chooser.randint(2, 5)]
    mixed = "".join(c.upper() if chooser.random() < 0.5 else c for c in part)
    if mixed == part:
        mixed = part.upper()
    assert mixed != mixed.lower()
    pad = chooser.choice(["", " ", "\t", "\u00a0", "\u3000 "])
    return pad + mixed + pad


@pytest.mark.parametrize("seed", SOME_SEARCHES)
def test_a_filter_matching_some_keeps_those_the_model_keeps(serve: Serve, seed: int) -> None:
    client, model = serve(some_players(seed, 40))
    search = some_search(seed, model)
    assert walk(client, search, 7, walk_limit(model, 7)) == expected_walk(model, search, 7)


@pytest.mark.parametrize("seed", SOME_SEARCHES)
def test_a_filter_matching_some_counts_them(serve: Serve, seed: int) -> None:
    client, model = serve(some_players(seed, 40))
    search = some_search(seed, model)
    assert get(client, query(search))["meta"]["page"]["total"] == len(model.players(search))


@pytest.mark.parametrize("seed", SOME_SEARCHES)
def test_a_filter_matching_some_matches_fewer_than_all(serve: Serve, seed: int) -> None:
    client, model = serve(some_players(seed, 40))
    search = some_search(seed, model)
    assert 0 < get(client, query(search))["meta"]["page"]["total"] < 40


NO_MATCH = [
    "zzzz",
    "qqq",
    "agile-meerkat-xxxx",
    "\u00e9",
    "\u00df",
    "\u0131",
    "\u0130",
    "--",
    "a a",
    "\u0430",
    "\uff10",
    "a\u200bb",
    "%",
    "_",
    "*",
    ".",
    "e\u0301",
    "\U0001f600",
    "SS",
    "y-y-y-y",
    "\u212a\u212a\u212a\u212a\u212a",
    # Kept by JavaScript's trim, removed by Python's str.strip.
    *[c + "-" for c in map(chr, (0x1C, 0x1D, 0x1E, 0x1F, 0x85))],
    *["-" + c for c in map(chr, (0x1C, 0x1D, 0x1E, 0x1F, 0x85))],
]


@pytest.mark.parametrize("search", NO_MATCH)
def test_a_filter_matching_none_lists_none(serve: Serve, search: str) -> None:
    client, _ = serve(some_players(len(search), 30))
    assert players_on(get(client, query(search))) == []


@pytest.mark.parametrize("search", NO_MATCH)
def test_a_filter_matching_none_matches_none_in_the_model(search: str) -> None:
    assert model_of(some_players(len(search), 30)).players(search) == []


@pytest.mark.parametrize("search", NO_MATCH)
def test_a_filter_matching_none_counts_none(serve: Serve, search: str) -> None:
    client, _ = serve(some_players(len(search), 30))
    assert get(client, query(search))["meta"]["page"]["total"] == 0


ALL_MATCH = [
    "",
    " ",
    "-",
    " - ",
    "\t-\n",
    "\u3000",
    "\ufeff",
    "\u2028-\u2029",
    "\u00a0",
    "\u202f",
    "\u205f\u1680",
    "\u2000\u200a",
    "\x0b\x0c-",
    "\r\n",
    "-\u3000",
    "  -  ",
    "\u00a0-\u00a0",
    "\ufeff-",
    "\u2009",
    "\u2007-",
]


@pytest.mark.parametrize("search", ALL_MATCH)
def test_a_filter_matching_all_lists_all(serve: Serve, search: str) -> None:
    client, model = serve(some_players(len(search) + 100, 30))
    assert walk(client, search, 10, walk_limit(model, 10)) == expected_walk(model, search, 10)


@pytest.mark.parametrize("search", ALL_MATCH)
def test_a_filter_matching_all_counts_all(serve: Serve, search: str) -> None:
    client, _ = serve(some_players(len(search) + 100, 30))
    assert get(client, query(search))["meta"]["page"]["total"] == 30


# Characters a JavaScript `iu` search matches with a lower-case letter, besides its capital: the
# Kelvin sign with k and the long s with s.
FOLDING = list(range(FLOOR))


def folding_search(seed: int, model: Model) -> str:
    chooser = random.Random(seed)
    names = [u.username for u in model.players() if "k" in u.username or "s" in u.username]
    name = chooser.choice(names)
    at = next(i for i, c in enumerate(name) if c in "ks")
    part = name[max(0, at - 1) : at + 2]
    return part.replace("k", "\u212a").replace("s", "\u017f")


@pytest.mark.parametrize("seed", FOLDING)
def test_the_kelvin_sign_and_long_s_match_as_in_the_web_client(serve: Serve, seed: int) -> None:
    client, model = serve(some_players(seed + 300, 40))
    search = folding_search(seed, model)
    assert players_on(get(client, query(search))) == model.players(search)


# Every page boundary.

BOUNDARIES = [(count, size) for count in (1, 2, 5, 12, 13) for size in (1, 2, 3, 4, 5, 6, 12, 13)]


@pytest.mark.parametrize(("count", "size"), BOUNDARIES)
def test_pages_split_where_the_model_splits(serve: Serve, count: int, size: int) -> None:
    client, model = serve(some_players(count * 100 + size, count))
    assert walk(client, "", size, walk_limit(model, size)) == expected_walk(model, "", size)


@pytest.mark.parametrize(("count", "size"), BOUNDARIES)
def test_the_last_page_links_no_next_page(serve: Serve, count: int, size: int) -> None:
    client, model = serve(some_players(count * 100 + size, count))
    assert walk(client, "", size, walk_limit(model, size)).nexts[-1] is False


@pytest.mark.parametrize(("count", "size"), BOUNDARIES)
def test_a_filtered_walk_pages_as_the_model_pages(serve: Serve, count: int, size: int) -> None:
    client, model = serve(some_players(count * 100 + size + 7, count + 20))
    search = model.players()[count].username[:2].upper()
    assert walk(client, search, size, walk_limit(model, size)) == expected_walk(model, search, size)


# A record arriving between two pages.


def arriving(seed: int) -> tuple[list[NewRecord], list[NewRecord]]:
    """30 players, and a late one whose name sorts among the first page of 10 (before its last
    player), where an offset cursor would show someone twice."""
    first = some_players(seed + 500, 30)
    tenth = model_of(first).players()[9]
    keys = {record.signer_key for record in first}
    late = next(
        record
        for record in some_players(seed + 600, 200)
        if record.signer_key not in keys
        and model_of([*first, record]).names[own_player(record.signer_key)] < tenth.username
    )
    return first, [late]


@pytest.mark.parametrize("seed", SEEDS)
def test_the_late_player_sorts_into_the_first_page(seed: int) -> None:
    first, late = arriving(seed)
    model = model_of(first + late)
    assert model.players().index(model_of(late).players()[0]) < 10


@pytest.mark.parametrize("seed", SEEDS)
def test_a_player_arriving_between_pages_moves_no_one(database: Database, seed: int) -> None:
    first, late = arriving(seed)
    records = first + late
    got: list[ModelPlayer] = []
    with players_client(database) as client:
        put(database, first)
        page_one = get(client, query(size=10))
        put(database, late)
        url = page_one["links"]["next"]
        while url is not None and len(got) < 100:
            document = get(client, url)
            got += players_on(document)
            url = document["links"]["next"]
    rest = [u for u in model_of(records).players() if (u.username, u.id) > _last(page_one)]
    assert got == rest


def _last(document: dict[str, Any]) -> tuple[str, str]:
    player = players_on(document)[-1]
    return (player.username, player.id)


# Links.


# Searches that match more than a page of 60 players, some written differently in a URL.
LINKED = ["-", "a", "A", "e", "E", "i", "I", "o", "O", "r", "R", "t", "T", "n", "N", "l", "L"]
LINKED += ["\u017f", "s", "S", "\u212a"]


@pytest.mark.parametrize("search", LINKED)
def test_the_next_link_is_written_as_the_web_client_writes_it(serve: Serve, search: str) -> None:
    client, _ = serve(some_players(700, 60))
    document = get(client, query("\u3000" + search + " ", 3))
    after = document["links"]["next"].rsplit("page%5Bafter%5D=", 1)[1]
    assert document["links"]["next"] == _url_search_params(search, 3, after)


def _url_search_params(search: str, size: int, after: str) -> str:
    """As the WHATWG URLSearchParams serializer writes it."""

    def encode(text: str) -> str:
        safe = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._"
        return "".join(
            "+" if b == 32 else chr(b) if chr(b) in safe else f"%{b:02X}" for b in text.encode()
        )

    pairs = [("filter[username]", search), ("page[size]", str(size)), ("page[after]", after)]
    return "/api/v1/players?" + "&".join(f"{encode(k)}={encode(v)}" for k, v in pairs)


@pytest.mark.parametrize("url", EMPTY_QUERIES)
def test_the_self_link_is_the_path_and_query_asked(client: TestClient, url: str) -> None:
    assert get(client, url)["links"]["self"] == url


def test_the_document_is_served_as_json_api(client: TestClient) -> None:
    assert client.get(query()).headers["content-type"] == "application/vnd.api+json"


# Damaged cursors, cursors from another filter, and page sizes out of range.


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def bad_afters(real: str) -> list[str]:
    return [
        "",
        "!",
        "not a cursor",
        real[:-1],
        real[:-2],
        real + "A",
        real[::-1],
        real.replace("-", "+").replace("_", "/") + "==",
        real + "=",
        "x" * 200,
        _b64(b"[]"),
        _b64(b"{}"),
        _b64(b"null"),
        _b64(b'["","a"]'),
        _b64(b'["","a","b"]'),
        _b64(json.dumps(["", "a", "0" * 63]).encode()),
        _b64(json.dumps(["", "a", "G" * 64]).encode()),
        _b64(json.dumps(["", "a", "A" * 64]).encode()),
        _b64(json.dumps(["", 1, "0" * 64]).encode()),
        _b64(json.dumps([None, "a", "0" * 64]).encode()),
        _b64(json.dumps(["", "a", "0" * 64, ""]).encode()),
        _b64(b"\xff\xfe"),
        _b64(b"[" * 40_000),
        "%00",
    ]


@pytest.fixture
def with_cursor(serve: Serve) -> tuple[TestClient, str]:
    """A client of 12 players, and the cursor its first page of 5 links to."""
    client, _ = serve(some_players(9, 12))
    next_link: str = get(client, query(size=5))["links"]["next"]
    return client, next_link.rsplit("page%5Bafter%5D=", 1)[1]


BAD = range(len(bad_afters("")))


@pytest.mark.parametrize("index", BAD)
def test_a_damaged_cursor_is_a_bad_request(with_cursor: tuple[TestClient, str], index: int) -> None:
    client, real_after = with_cursor
    after = bad_afters(real_after)[index]
    assert client.get(query(size=5, after=after)).status_code == 400


@pytest.mark.parametrize("index", BAD)
def test_a_damaged_cursor_gets_a_json_api_error(
    with_cursor: tuple[TestClient, str], index: int
) -> None:
    client, real_after = with_cursor
    after = bad_afters(real_after)[index]
    response = client.get(query(size=5, after=after))
    assert response.json()["errors"][0]["status"] == "400"


OTHER_FILTERS = [
    "a",
    "A",
    "--",
    "b",
    "x",
    "1",
    "agile",
    "zz",
    " a",
    "\u212a",
    "\u017f",
    "-a",
    "a-",
    "0",
    "9",
    "m",
    "n",
    "p",
    "q",
    "r",
    "e",
]


@pytest.mark.parametrize("search", OTHER_FILTERS)
def test_a_cursor_from_no_filter_is_refused_with_a_filter(
    with_cursor: tuple[TestClient, str], search: str
) -> None:
    client, real_after = with_cursor
    assert client.get(query(search, 5, real_after)).status_code == 400


@pytest.mark.parametrize("search", OTHER_FILTERS)
def test_a_cursor_from_a_filter_is_refused_with_another(serve: Serve, search: str) -> None:
    client, _ = serve(some_players(len(search) + 40, 40))
    next_link = get(client, query("-", 2))["links"]["next"]
    after = next_link.rsplit("page%5Bafter%5D=", 1)[1]
    assert client.get(query(search, 2, after)).status_code == 400


@pytest.mark.parametrize("search", ["-", " -", "- ", "\t-\u3000"])
def test_a_cursor_keeps_working_with_the_same_trimmed_filter(serve: Serve, search: str) -> None:
    client, _ = serve(some_players(3, 10))
    next_link = get(client, query("-", 2))["links"]["next"]
    after = next_link.rsplit("page%5Bafter%5D=", 1)[1]
    assert client.get(query(search, 2, after)).status_code == 200


BAD_SIZES = [
    "1" * 5000,
    "0" * 5000,
    "0",
    "101",
    "1000",
    "-1",
    "+1",
    " 1",
    "1 ",
    "1.0",
    "1e1",
    "",
    "a",
    "\u0663",
    "\uff11",
    "0x10",
    "99999999999999999999",
    "NaN",
    "Infinity",
    "25px",
    "--1",
    "1_0",
]


@pytest.mark.parametrize("size", BAD_SIZES)
def test_a_page_size_out_of_range_is_a_bad_request(client: TestClient, size: str) -> None:
    assert client.get("/api/v1/players", params={"page[size]": size}).status_code == 400


@pytest.mark.parametrize("size", [1, 2, 50, 99, 100])
def test_a_page_size_in_range_is_served(client: TestClient, size: int) -> None:
    assert client.get(query(size=size)).status_code == 200
