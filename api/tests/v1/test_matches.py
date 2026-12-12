"""GET /api/v1/matches against real PostgreSQL: records go in with app.db.records.store, and every
expected answer comes from the plain model in matches_support.py, fed the same records in the
same order with the times they arrived. Each group has at least FLOOR cases."""

import base64
import json
import random
from collections.abc import Callable, Iterator, Sequence
from contextlib import ExitStack
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.db.records import NewRecord
from tests.database import Database, create_database, drop_database, new_name
from tests.v1.matches_support import (
    FLOOR,
    Model,
    arrivals,
    arrive_at,
    built,
    expected_walk,
    get,
    hidden,
    match_naming,
    match_on,
    matches_on,
    model_of,
    query,
    walk,
    walk_limit,
    with_an_empty_side,
)
from tests.v1.players_support import clash_pairs, own_player, players_client, put, singles

SEEDS = range(FLOOR)

type Serve = Callable[..., tuple[TestClient, Model]]


class Databases:
    """Databases holding given records, stored in a given order (and arriving at given minutes,
    when set by hand), each made once in a run and only read after."""

    def __init__(self, template: str) -> None:
        self.template = template
        self.made: dict[tuple[tuple[bytes, ...], tuple[int, ...] | None], Database] = {}

    def holding(self, records: Sequence[NewRecord], minutes: Sequence[int] | None) -> Database:
        key = (tuple(r.record_id for r in records), None if minutes is None else tuple(minutes))
        if key not in self.made:
            database = Database(new_name("test_matches"))
            create_database(database.name, self.template)
            self.made[key] = database
            put(database, records)
            if minutes is not None:
                arrive_at(database, minutes)
        return self.made[key]

    def drop_all(self) -> None:
        for database in self.made.values():
            drop_database(database.name)


@pytest.fixture(scope="session")
def databases(migrated_template: str) -> Iterator[Databases]:
    made = Databases(migrated_template)
    try:
        yield made
    finally:
        made.drop_all()


@pytest.fixture
def serve(databases: Databases) -> Iterator[Serve]:
    """Serves the matches list of a database holding these records, stored in this order
    (arriving at these minutes, if given), with the plain model of the same records."""
    with ExitStack() as stack:

        def serving(
            records: Sequence[NewRecord], minutes: Sequence[int] | None = None
        ) -> tuple[TestClient, Model]:
            database = databases.holding(records, minutes)
            client = stack.enter_context(players_client(database))
            return client, model_of(records, arrivals(database))

        yield serving


def picks(seed: int, pool: Sequence[Any], count: int) -> list[Any]:
    return random.Random(seed).sample(list(pool), count)


def mixed(seed: int, matches: int = 40, hellos: int = 10) -> list[NewRecord]:
    """Matches the builder makes, unrated ones with an empty side, matches whose terms cannot be
    shown, and other records from keys of their own, in a random order."""
    chooser = random.Random(seed)
    records = [
        *(case.record for case in picks(seed, built(), matches)),
        *(case.record for case in picks(seed + 1, with_an_empty_side(), 6)),
        *(case.record for case in picks(seed + 2, hidden(), 6)),
        *picks(seed + 3, singles(), hellos),
    ]
    chooser.shuffle(records)
    return records


# No records.

EMPTY_QUERIES = [
    query(),
    query(size=1),
    query(size=25),
    query(size=100),
    query(""),
    query("   "),
    query("a"),
    query("zzzz"),
    query(awaiting="0" * 64),
    query(awaiting="f" * 64),
    query("a", awaiting="1" * 64),
    query("a", size=3),
    query("-", size=7),
    query("E", size=50),
    query("K"),
    query("ſ"),
    query(" a "),
    query("0", size=2),
    query("9", size=99),
    query("a b"),
]


@pytest.fixture
def empty(serve: Serve) -> TestClient:
    return serve([])[0]


@pytest.mark.parametrize("url", EMPTY_QUERIES)
def test_no_records_lists_no_matches(empty: TestClient, url: str) -> None:
    assert get(empty, url)["data"] == []


@pytest.mark.parametrize("url", EMPTY_QUERIES)
def test_no_records_counts_none(empty: TestClient, url: str) -> None:
    assert get(empty, url)["meta"]["page"]["total"] == 0


@pytest.mark.parametrize("url", EMPTY_QUERIES)
def test_no_records_links_no_next_page(empty: TestClient, url: str) -> None:
    assert get(empty, url)["links"]["next"] is None


# One match.


def one_match(seed: int) -> list[NewRecord]:
    return [picks(seed, built(), 1)[0].record]


@pytest.mark.parametrize("seed", SEEDS)
def test_one_match_is_listed_as_the_model_lists_it(serve: Serve, seed: int) -> None:
    client, model = serve(one_match(seed))
    assert matches_on(get(client, query())) == model.matches()


@pytest.mark.parametrize("seed", SEEDS)
def test_one_match_is_the_whole_resource(serve: Serve, seed: int) -> None:
    client, model = serve(one_match(seed))
    resource = get(client, query())["data"][0]
    [expected] = model.matches()
    resource["attributes"]["playedAt"] = match_on(resource).played_at
    assert resource == {
        "type": "matches",
        "id": expected.id,
        "attributes": {
            "playedAt": expected.played_at,
            "bestOf": expected.best_of,
            "rated": expected.rated,
            "sides": [
                {
                    "players": [{"id": p.id, "username": p.username} for p in side],
                    "gamesWon": None,
                }
                for side in expected.sides
            ],
            "status": {"kind": "scoring"},
        },
    }


@pytest.mark.parametrize("seed", SEEDS)
def test_one_match_was_played_when_it_arrived(serve: Serve, seed: int) -> None:
    records = one_match(seed)
    client, model = serve(records)
    assert match_on(get(client, query())["data"][0]).played_at == model.stored[0][1]


@pytest.mark.parametrize("seed", SEEDS)
def test_one_match_counts_one(serve: Serve, seed: int) -> None:
    client, _ = serve(one_match(seed))
    assert get(client, query())["meta"]["page"]["total"] == 1


# Many matches, and records of other kinds.

SIZES = [1, 2, 3, 5, 7, 10, 25, 100]


@pytest.mark.parametrize("seed", SEEDS)
def test_many_matches_walk_page_by_page_as_the_model(serve: Serve, seed: int) -> None:
    client, model = serve(mixed(seed))
    size = SIZES[seed % len(SIZES)]
    assert walk(client, "", size, walk_limit(model, size)) == expected_walk(model, "", size)


@pytest.mark.parametrize("seed", SEEDS)
def test_many_matches_first_page_is_the_model_s(serve: Serve, seed: int) -> None:
    client, model = serve(mixed(seed))
    assert matches_on(get(client, query())) == model.matches()[:25]


@pytest.mark.parametrize("seed", SEEDS)
def test_many_matches_are_newest_first(serve: Serve, seed: int) -> None:
    client, _ = serve(mixed(seed))
    played = [match.played_at for match in matches_on(get(client, query(size=100)))]
    assert played == sorted(played, reverse=True)


# Matches arriving at the same time, set by hand: by id.


def same_times(seed: int) -> tuple[list[NewRecord], list[int]]:
    records = [case.record for case in picks(seed, built(), 30)]
    minutes = sorted(random.Random(seed).choices(range(6), k=len(records)))
    return records, minutes


@pytest.mark.parametrize("seed", SEEDS)
def test_matches_played_at_one_time_are_in_order_by_id(serve: Serve, seed: int) -> None:
    client, model = serve(*same_times(seed))
    assert matches_on(get(client, query(size=100))) == model.matches()


@pytest.mark.parametrize("seed", SEEDS)
def test_matches_played_at_one_time_walk_as_the_model(serve: Serve, seed: int) -> None:
    client, model = serve(*same_times(seed))
    size = SIZES[seed % 5]
    assert walk(client, "", size, walk_limit(model, size)) == expected_walk(model, "", size)


# Terms that cannot be shown, and an empty side.


@pytest.mark.parametrize("index", range(len(hidden())))
def test_a_match_whose_terms_cannot_be_shown_is_left_out(serve: Serve, index: int) -> None:
    shown = built()[index % len(built())].record
    client, model = serve([hidden()[index].record, shown])
    assert matches_on(get(client, query())) == model.matches()


@pytest.mark.parametrize("index", range(len(hidden())))
def test_a_match_whose_terms_cannot_be_shown_is_not_counted(serve: Serve, index: int) -> None:
    client, _ = serve([hidden()[index].record])
    assert get(client, query())["meta"]["page"]["total"] == 0


@pytest.mark.parametrize("index", range(len(with_an_empty_side())))
def test_an_unrated_match_with_an_empty_side_is_listed(serve: Serve, index: int) -> None:
    client, model = serve([with_an_empty_side()[index].record])
    assert matches_on(get(client, query())) == model.matches()


@pytest.mark.parametrize("index", range(len(with_an_empty_side())))
def test_an_empty_side_has_no_players(serve: Serve, index: int) -> None:
    case = with_an_empty_side()[index]
    client, _ = serve([case.record])
    sides = get(client, query())["data"][0]["attributes"]["sides"]
    assert [side["players"] == [] for side in sides] == [side == [] for side in case.sides]


# Who a match names, and when each was first seen.


@pytest.mark.parametrize("seed", SEEDS)
def test_a_signer_seen_first_keeps_their_name_in_every_match(serve: Serve, seed: int) -> None:
    hellos = picks(seed, singles(), 5)
    matches = [case.record for case in picks(seed, built(), 20)]
    client, model = serve([*hellos, *matches])
    assert matches_on(get(client, query(size=100))) == model.matches()


def clash_with_a_named_player(index: int, signer_first: bool) -> list[NewRecord]:
    """A key whose own player's four-character name clashes with another's: the key signs a
    `hello`, and a match signed by a third key names both players, the other never signing
    anything. The hello comes before the match or after it."""
    first, second = clash_pairs()[index]
    third = singles()[index].signer_key
    match = match_naming(
        third,
        own_player(first[0].signer_key),
        own_player(second[0].signer_key),
        bytes([index]) * 8,
    )
    return [first[0], match.record] if signer_first else [match.record, first[0]]


@pytest.mark.parametrize("index", range(len(clash_pairs())))
def test_a_signer_keeps_the_four_character_name_from_a_player_only_named(
    serve: Serve, index: int
) -> None:
    client, model = serve(clash_with_a_named_player(index, signer_first=True))
    assert matches_on(get(client, query())) == model.matches()


@pytest.mark.parametrize("index", range(len(clash_pairs())))
def test_a_player_who_signs_after_being_named_still_comes_before_one_only_named(
    serve: Serve, index: int
) -> None:
    client, model = serve(clash_with_a_named_player(index, signer_first=False))
    assert matches_on(get(client, query())) == model.matches()


@pytest.mark.parametrize("seed", SEEDS)
def test_a_match_stored_again_changes_nothing(serve: Serve, seed: int) -> None:
    records = [case.record for case in picks(seed, built(), 10)]
    client, model = serve([*records, *records[:3]])
    assert matches_on(get(client, query(size=100))) == model.matches()


# filter[player].


def some_search(seed: int, model: Model) -> str:
    """Part of the username of one player of a random match: a few characters from its middle."""
    chooser = random.Random(seed)
    match = chooser.choice(model.matches())
    side = chooser.choice([side for side in match.sides if side])
    name = chooser.choice(side).username
    start = chooser.randrange(len(name) - 2)
    return name[start : start + chooser.randint(2, 4)]


@pytest.mark.parametrize("seed", SEEDS)
def test_a_filter_keeps_the_matches_the_model_keeps(serve: Serve, seed: int) -> None:
    client, model = serve(mixed(seed))
    search = some_search(seed, model)
    assert matches_on(get(client, query(search, size=100))) == model.matches(search)


@pytest.mark.parametrize("seed", SEEDS)
def test_a_filter_counts_the_matches_it_keeps(serve: Serve, seed: int) -> None:
    client, model = serve(mixed(seed))
    search = some_search(seed, model)
    assert get(client, query(search))["meta"]["page"]["total"] == len(model.matches(search))


@pytest.mark.parametrize("seed", SEEDS)
def test_a_filter_keeps_fewer_than_all(serve: Serve, seed: int) -> None:
    client, model = serve(mixed(seed))
    search = some_search(seed, model)
    assert get(client, query(search))["meta"]["page"]["total"] < len(model.matches())


@pytest.mark.parametrize("seed", SEEDS)
def test_a_filter_in_capitals_and_spaces_keeps_what_the_model_keeps(
    serve: Serve, seed: int
) -> None:
    client, model = serve(mixed(seed))
    search = f"  {some_search(seed, model).upper()}\t"
    assert matches_on(get(client, query(search, size=100))) == model.matches(search)


@pytest.mark.parametrize("seed", SEEDS)
def test_a_filtered_walk_pages_as_the_model_pages(serve: Serve, seed: int) -> None:
    client, model = serve(mixed(seed, matches=60))
    search = some_search(seed, model)[:1]
    size = SIZES[seed % 4]
    assert walk(client, search, size, walk_limit(model, size)) == expected_walk(model, search, size)


NO_MATCH_SEARCHES = [
    "zzzz",
    "~",
    "*",
    "a b",
    "__",
    "%",
    "..",
    ";",
    ",",
    "@",
    "+",
    "!",
    "#",
    "$",
    "&",
    "(",
    ")",
    "[",
    "]",
    "{",
]


@pytest.mark.parametrize("search", NO_MATCH_SEARCHES)
def test_a_filter_matching_no_player_keeps_none(serve: Serve, search: str) -> None:
    client, _ = serve(mixed(0))
    assert get(client, query(search))["meta"]["page"]["total"] == 0


@pytest.mark.parametrize("search", NO_MATCH_SEARCHES)
def test_a_filter_matching_no_player_keeps_none_in_the_model(serve: Serve, search: str) -> None:
    _, model = serve(mixed(0))
    assert model.matches(search) == []


# filter[awaitingSignatureFrom]: no match waits on a signature yet.

PLAYER_IDS = [f"{n:064x}" for n in range(10)] + [f"{n:x}" * 64 for n in range(6, 16)]


@pytest.mark.parametrize("player", PLAYER_IDS)
def test_awaiting_a_signature_keeps_no_match(serve: Serve, player: str) -> None:
    client, _ = serve(mixed(1))
    assert get(client, query(awaiting=player))["meta"]["page"]["total"] == 0


BAD_PLAYER_IDS = [
    "",
    "0",
    "0" * 63,
    "0" * 65,
    "A" * 64,
    "F" + "0" * 63,
    "g" + "0" * 63,
    " " + "0" * 64,
    "0" * 64 + " ",
    "0x" + "0" * 62,
    "-" + "0" * 63,
    "٠" * 64,
    "０" * 64,
    "0" * 32,
    "0" * 128,
    "zz",
    "null",
    "undefined",
    "me",
    "0" * 63 + "\n",
    "e" * 63 + "E",
    "0" * 62 + "gg",
]


@pytest.mark.parametrize("player", BAD_PLAYER_IDS)
def test_awaiting_a_signature_from_no_player_id_is_a_bad_request(
    empty: TestClient, player: str
) -> None:
    response = empty.get(query(awaiting=player))
    assert response.status_code == 400


# Arrivals between pages.


def arriving(seed: int) -> tuple[list[NewRecord], list[NewRecord]]:
    """Matches stored first, and a few that arrive later."""
    chosen = [case.record for case in picks(seed, built(), 25)]
    return chosen[:20], chosen[20:]


@pytest.mark.parametrize("seed", SEEDS)
def test_a_match_arriving_between_pages_moves_no_one(database: Database, seed: int) -> None:
    first, late = arriving(seed)
    put(database, first)
    with players_client(database) as client:
        size = 3 + seed % 4
        document = get(client, query(size=size))
        seen = [match.id for match in matches_on(document)]
        put(database, late)
        url = document["links"]["next"]
        while url is not None:
            document = get(client, url)
            seen.extend(match.id for match in matches_on(document))
            url = document["links"]["next"]
    assert sorted(seen) == sorted(record.record_id.hex() for record in first)


# Links.

LINK_SEARCHES = [
    "a",
    "E",
    "-",
    "ab",
    "K",
    "ſ",
    "a b",
    "~*",
    "%",
    "+",
    "&",
    "=",
    "?",
    "#",
    "/",
    "é",
    "　a",
    "1",
    "9",
    "ra",
]


def _url_search_params(pairs: list[tuple[str, str]]) -> str:
    """How URLSearchParams writes a query (application/x-www-form-urlencoded)."""
    safe = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._"

    def form(text: str) -> str:
        return "".join(
            "+" if b == 0x20 else chr(b) if b in safe else f"%{b:02X}" for b in text.encode()
        )

    return "&".join(f"{form(k)}={form(v)}" for k, v in pairs)


@pytest.mark.parametrize("search", LINK_SEARCHES)
def test_the_next_link_is_written_as_the_web_client_writes_it(serve: Serve, search: str) -> None:
    client, model = serve(mixed(2, matches=60))
    document = get(client, query(search, size=1))
    assert document["links"]["next"] is None or document["links"]["next"] == (
        "/api/v1/matches?"
        + _url_search_params(
            [
                ("filter[player]", search.strip()),
                ("page[size]", "1"),
                ("page[after]", document["links"]["next"].split("page%5Bafter%5D=")[1]),
            ]
        )
    )


@pytest.mark.parametrize("search", LINK_SEARCHES)
def test_a_search_with_more_than_a_page_links_a_next_page(serve: Serve, search: str) -> None:
    client, model = serve(mixed(2, matches=60))
    has_more = len(model.matches(search)) > 1
    assert (get(client, query(search, size=1))["links"]["next"] is not None) == has_more


@pytest.mark.parametrize("url", EMPTY_QUERIES)
def test_the_self_link_is_the_path_and_query_asked(empty: TestClient, url: str) -> None:
    assert get(empty, url)["links"]["self"] == url


def test_the_document_is_served_as_json_api(empty: TestClient) -> None:
    assert empty.get(query()).headers["content-type"] == "application/vnd.api+json"


# Bad cursors and page sizes.


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).decode().rstrip("=")


def _cursor(parts: Any) -> str:
    return _b64(json.dumps(parts).encode())


GOOD_TIME = "2026-01-05T18:30:00+00:00"
BAD_AFTERS = [
    "",
    "!",
    "a=",
    "%%%",
    _b64(b"not json"),
    _b64(b"[]"),
    _cursor(["", None, GOOD_TIME]),
    _cursor(["", None, GOOD_TIME, "0" * 64, "extra"]),
    _cursor([1, None, GOOD_TIME, "0" * 64]),
    _cursor(["", 1, GOOD_TIME, "0" * 64]),
    _cursor(["", None, 1, "0" * 64]),
    _cursor(["", None, "yesterday", "0" * 64]),
    _cursor(["", None, "2026-01-05T18:30:00", "0" * 64]),
    _cursor(["", None, GOOD_TIME, "0" * 63]),
    _cursor(["", None, GOOD_TIME, "G" * 64]),
    _cursor(["", None, GOOD_TIME, "A" * 64]),
    _cursor({"after": "0" * 64}),
    _cursor("a string"),
    _cursor(["a", None, GOOD_TIME, "0" * 64]),
    _cursor(["", "0" * 64, GOOD_TIME, "0" * 64]),
]


@pytest.mark.parametrize("after", BAD_AFTERS)
def test_a_damaged_cursor_or_one_for_other_filters_is_a_bad_request(
    empty: TestClient, after: str
) -> None:
    assert empty.get(query(after=after)).status_code == 400


@pytest.mark.parametrize("after", BAD_AFTERS)
def test_a_bad_cursor_gets_a_json_api_error(empty: TestClient, after: str) -> None:
    errors = empty.get(query(after=after)).json()["errors"]
    assert [(error["status"], error["title"]) for error in errors] == [("400", "Bad Request")]


@pytest.mark.parametrize("search", LINK_SEARCHES)
def test_a_cursor_made_with_no_filter_is_refused_with_one(empty: TestClient, search: str) -> None:
    after = _cursor(["", None, GOOD_TIME, "0" * 64])
    assert empty.get(query(search, after=after)).status_code == 400


@pytest.mark.parametrize("search", LINK_SEARCHES)
def test_a_cursor_made_with_a_filter_is_refused_without_it(empty: TestClient, search: str) -> None:
    after = _cursor([search.strip(), None, GOOD_TIME, "0" * 64])
    assert empty.get(query(after=after)).status_code == 400


@pytest.mark.parametrize("player", PLAYER_IDS)
def test_a_cursor_made_waiting_on_a_player_is_refused_without_it(
    empty: TestClient, player: str
) -> None:
    after = _cursor(["", player, GOOD_TIME, "0" * 64])
    assert empty.get(query(after=after)).status_code == 400


@pytest.mark.parametrize("search", LINK_SEARCHES)
def test_a_cursor_keeps_working_with_the_same_trimmed_filter(serve: Serve, search: str) -> None:
    client, model = serve(mixed(2, matches=60))
    after = _cursor([search.strip(), None, GOOD_TIME, "0" * 64])
    assert client.get(query(f" {search} ", after=after)).status_code == 200


BAD_SIZES = [
    "0",
    "101",
    "-1",
    "1.5",
    "a",
    "",
    " 1",
    "1 ",
    "1e2",
    "0x10",
    "1000",
    "99999999999",
    "+5",
    "١",
    "１",
    "25a",
    "one",
    "nan",
    "inf",
    "1_0",
]


@pytest.mark.parametrize("size", BAD_SIZES)
def test_a_page_size_out_of_range_is_a_bad_request(empty: TestClient, size: str) -> None:
    assert empty.get(f"/api/v1/matches?page%5Bsize%5D={size}").status_code == 400


@pytest.mark.parametrize("size", [1, 2, 3, 10, 24, 25, 26, 50, 99, 100])
def test_a_page_size_in_range_is_served(empty: TestClient, size: int) -> None:
    assert empty.get(query(size=size)).status_code == 200
