"""What the players endpoint's tests share: the signed records they store, a plain second way to
work out the players list from records, and a client that walks the endpoint.

No expected answer comes from the code under test (app/services/players.py, app/db/players.py,
app/v1/players.py). The plain model below takes records in the order they are stored and works the
list out its own way: the own player id by hashing (core/src/ids.rs's label), the confirmed name
by trying suffix lengths in turn against the names already given (design section 8.4), matching by
comparing characters one at a time, and pages by cutting the sorted list into slices. Only the
generated username of a player id at a given suffix length comes from the core, as the endpoint's
does.

The records: the good, verified records of core/vectors/signed-records.json (each with its own
key), the pairs of good records it signed with another case's key (two records from one key),
and api/tests/vectors/username-clashes.json's keys whose four-character names clash, each with
three `hello` records. The server stores no record of a kind it does not know, so neither do these
tests.
"""

import hashlib
import json
import random
import unicodedata
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from functools import cache
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import fortymm_core
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from app.answers import Holds
from app.db import get_engine
from app.db.records import Judgment, NewRecord, store
from app.main import app
from tests.database import Database, run, using

CASES = Path("/opt/fortymm-core/cases")
CLASHES = Path(__file__).parent.parent / "vectors" / "username-clashes.json"
OWN_PLAYER_LABEL = b"fortymm.own-player.v1\x00"
# Each group of cases has at least this many.
FLOOR = 20


def own_player(key: bytes) -> bytes:
    return hashlib.sha256(OWN_PLAYER_LABEL + key).digest()


def record_of(body: bytes, signature: bytes, signer: bytes, kind: int) -> NewRecord:
    return NewRecord(
        record_id=hashlib.sha256(body).digest(),
        kind=kind,
        signer_key=signer,
        body=body,
        signature=signature,
    )


@cache
def _sources() -> dict[str, dict[str, Any]]:
    records = json.loads((CASES / "records.json").read_text())["cases"]
    return {case["name"]: case for case in records}


def _kind(source: str) -> int:
    kind: int = _sources()[source]["expected"]["fields"]["1"]
    return kind


@cache
def _signed() -> dict[str, Any]:
    file: dict[str, Any] = json.loads((CASES / "signed-records.json").read_text())
    return file


@cache
def singles() -> list[NewRecord]:
    """One good record for each of many keys: the signed records that decode, of a kind the server
    knows, made in their own environment and signed by their own signer. Every key differs. (The
    server stores no record of a kind it does not know: it answers those "retry later".)"""
    out = [
        record_of(
            bytes.fromhex(case["body"]),
            bytes.fromhex(case["signature"]),
            bytes.fromhex(case["signer"]),
            _kind(case["source"]),
        )
        for case in _signed()["cases"]
        if case["made"] == "good"
        and case["name"] == case["source"] + " good"
        and _sources()[case["source"]]["reading"]["kind"] != "unknown"
    ]
    assert len({record.signer_key for record in out}) == len(out)
    return out


@cache
def twos() -> list[list[NewRecord]]:
    """Keys with two good records each, of known kinds: the records `same_signer` signed with the
    key of an unknown kind (`key_of`), which the server never stores itself."""
    grouped: dict[str, list[NewRecord]] = {}
    for case in _signed()["same_signer"]:
        if "key_of" in case:
            grouped.setdefault(case["key_of"], []).append(
                record_of(
                    bytes.fromhex(case["body"]),
                    bytes.fromhex(case["signature"]),
                    bytes.fromhex(case["signer"]),
                    _kind(case["source"]),
                )
            )
    out = list(grouped.values())
    assert all(len(family) == 2 and len({r.signer_key for r in family}) == 1 for family in out)
    return out


def families() -> list[list[NewRecord]]:
    """Keys with three `hello` records each: the second key of each group of clashing keys (whose
    name clashes only once the group's first key is stored too)."""
    return [group[1] for group in clash_groups()]


HELLO_KIND = 1


@cache
def clash_groups() -> list[list[list[NewRecord]]]:
    """Groups of keys whose four-character names clash; for each key, its `hello` records."""
    file = json.loads(CLASHES.read_text())
    return [
        [
            [
                record_of(
                    bytes.fromhex(hello["body"]),
                    bytes.fromhex(hello["signature"]),
                    bytes.fromhex(member["signer"]),
                    HELLO_KIND,
                )
                for hello in member["hellos"]
            ]
            for member in group["keys"]
        ]
        for group in file["groups"]
    ]


def clash_pairs() -> list[tuple[list[NewRecord], list[NewRecord]]]:
    """Every pair of keys whose four-character names clash, each key's `hello` records."""
    return [
        (group[i], group[j])
        for group in clash_groups()
        for i in range(len(group))
        for j in range(i + 1, len(group))
    ]


# The plain model.


@dataclass(frozen=True)
class ModelPlayer:
    id: str
    username: str


@dataclass
class Model:
    """The players list worked out plainly from records, fed in the order they are stored."""

    stored: set[bytes] = field(default_factory=set)
    order: list[bytes] = field(default_factory=list)
    names: dict[bytes, str] = field(default_factory=dict)

    def add(self, record: NewRecord) -> None:
        if record.record_id in self.stored:
            return
        self.stored.add(record.record_id)
        player = own_player(record.signer_key)
        if player in self.names:
            return
        given = set(self.names.values())
        length = 4
        while fortymm_core.username(player, length) in given:
            length += 1
        self.names[player] = fortymm_core.username(player, length)
        self.order.append(player)

    def players(self, search: str = "") -> list[ModelPlayer]:
        everyone = sorted(
            (ModelPlayer(id=player.hex(), username=self.names[player]) for player in self.order),
            key=lambda player: (player.username, player.id),
        )
        wanted = trimmed(search)
        return [player for player in everyone if contains(player.username, wanted)]

    def pages(self, search: str, size: int) -> list[list[ModelPlayer]]:
        found = self.players(search)
        return [found[i : i + size] for i in range(0, len(found), size)] or [[]]


def model_of(records: Sequence[NewRecord]) -> Model:
    model = Model()
    for record in records:
        model.add(record)
    return model


# What JavaScript's trim removes: the Unicode space separators, and tab, line tabulation, form
# feed, the byte order mark and the four line terminators (ECMAScript sections 12.2 and 12.3).
def _js_space(character: str) -> bool:
    return unicodedata.category(character) == "Zs" or character in "\t\v\f\ufeff\n\r\u2028\u2029"


def trimmed(text: str) -> str:
    start, end = 0, len(text)
    while start < end and _js_space(text[start]):
        start += 1
    while end > start and _js_space(text[end - 1]):
        end -= 1
    return text[start:end]


# Generated usernames are lower-case letters, digits and hyphens. A search character matches one
# of them, ignoring case as a JavaScript `iu` regular expression does, when it is that character,
# its capital, or one of the two other characters whose simple case folding is a lower-case letter.
_ALSO = {"\u212a": "k", "\u017f": "s"}


def _same(search_character: str, name_character: str) -> bool:
    if search_character == name_character:
        return True
    if search_character.isascii() and search_character.lower() == name_character:
        return True
    return _ALSO.get(search_character) == name_character


def contains(username: str, part: str) -> bool:
    assert all(c in "abcdefghijklmnopqrstuvwxyz0123456789-" for c in username), username
    if part == "":
        return True
    return any(
        all(_same(p, username[start + i]) for i, p in enumerate(part))
        for start in range(len(username) - len(part) + 1)
    )


# The endpoint.


@contextmanager
def players_client(database: Database) -> Iterator[TestClient]:
    """A client of the app, reading `database` through one engine, whose connections are made and
    closed on the client's own event loop."""
    # The override is global to the app, so two clients at once would both read the last one.
    assert get_engine not in app.dependency_overrides, "one players client at a time"
    engine = create_async_engine(database.app_url)
    app.dependency_overrides[get_engine] = lambda: engine
    try:
        with TestClient(app) as client:
            yield client
            assert client.portal is not None
            client.portal.call(engine.dispose)
    finally:
        app.dependency_overrides.pop(get_engine, None)


def holds(_: datetime) -> Judgment:
    return Judgment(Holds(b""))


def put(database: Database, records: Sequence[NewRecord]) -> None:
    """Stores `records` one at a time, in order."""

    async def store_all(engine: AsyncEngine) -> None:
        for record in records:
            await store(engine, record, holds)

    run(using(create_async_engine(database.app_url, poolclass=NullPool), store_all))


def query(search: str | None = None, size: int | None = None, after: str | None = None) -> str:
    params = []
    if search is not None:
        params.append(("filter[username]", search))
    if size is not None:
        params.append(("page[size]", str(size)))
    if after is not None:
        params.append(("page[after]", after))
    return "/api/v1/players" + ("?" + urlencode(params) if params else "")


def get(client: TestClient, url: str) -> dict[str, Any]:
    response = client.get(url, headers={"Accept": "application/vnd.api+json"})
    assert response.status_code == 200, (url, response.status_code, response.text)
    document: dict[str, Any] = response.json()
    return document


def players_on(document: dict[str, Any]) -> list[ModelPlayer]:
    return [
        ModelPlayer(id=resource["id"], username=resource["attributes"]["username"])
        for resource in document["data"]
    ]


@dataclass(frozen=True)
class Walk:
    """Every page of one listing, as the web client follows them: each page's players, and each
    page's total and whether it links a next page."""

    pages: list[list[ModelPlayer]]
    totals: list[int]
    nexts: list[bool]


def walk(client: TestClient, search: str, size: int, limit: int) -> Walk:
    """Follows `links.next` from the first page, at most `limit` pages."""
    url: str | None = query(search if search != "" else None, size)
    pages: list[list[ModelPlayer]] = []
    totals: list[int] = []
    nexts: list[bool] = []
    while url is not None and len(pages) < limit:
        document = get(client, url)
        pages.append(players_on(document))
        totals.append(document["meta"]["page"]["total"])
        url = document["links"]["next"]
        nexts.append(url is not None)
    return Walk(pages, totals, nexts)


def expected_walk(model: Model, search: str, size: int) -> Walk:
    pages = model.pages(search, size)
    total = len(model.players(search))
    return Walk(pages, [total] * len(pages), [True] * (len(pages) - 1) + [False])


def walk_limit(model: Model, size: int) -> int:
    """Enough pages for a right answer and two more, so a wrong one cannot loop for ever."""
    return len(model.order) // size + 3


def picks(seed: int, pool: Sequence[Any], count: int) -> list[Any]:
    return random.Random(seed).sample(list(pool), count)


# How many whole-list comparisons the step-by-step tests made, printed at the end of the run.
COMPARISONS = [0]
