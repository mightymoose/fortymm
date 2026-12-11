"""What the matches endpoint's tests share: the match records they store, a plain second way to
work out the matches list from records, and a client that walks the endpoint.

No expected answer comes from the code under test (app/services/matches.py, app/db/matches.py,
app/v1/matches.py). The records come from the core's case files, which state what each match is
built from: core/vectors/match-bodies.json (bodies the core's builder must make, with their
sides, best of and rated) and core/vectors/shown-matches.json (bodies written apart from the
core, with the sides and the terms each shows, or none: another version, damaged, or rated with
an empty side). The plain model below takes the records in the order they are stored, with the
time each arrived, and works the list out its own way: the case files' sides and terms, the own
player of each signer by hashing, names by trying suffix lengths in turn (as the players tests'
model does), matching by comparing characters one at a time, newest first by sorting, and pages
by cutting the sorted list into slices. Only the generated username of a player id at a given
suffix length comes from the core.

The server checks a record's signature before storing it; the matches list reads only stored
records and never checks one, so these records carry a signature of zeros.
"""

import json
from collections.abc import Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from functools import cache
from pathlib import Path
from typing import Any
from urllib.parse import urlencode

import fortymm_core
from fastapi.testclient import TestClient
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from app.db.records import NewRecord
from tests.database import Database, run, using
from tests.v1.players_support import contains, own_player, record_of, trimmed

CASES = Path("/opt/fortymm-core/cases")
MATCH_KIND = 3
NO_SIGNATURE = bytes(64)
# Each group of cases has at least this many.
FLOOR = 20


@dataclass(frozen=True)
class MatchCase:
    """A match record, and what its case file says it shows: its sides (player ids) and its terms
    (best of, rated), or None when they cannot be shown."""

    record: NewRecord
    sides: tuple[list[bytes], list[bytes]]
    terms: tuple[int, bool] | None


def _sides(stated: list[list[str]]) -> tuple[list[bytes], list[bytes]]:
    first, second = stated
    return ([bytes.fromhex(p) for p in first], [bytes.fromhex(p) for p in second])


@cache
def built() -> list[MatchCase]:
    """The matches the core's builder makes: every case of match-bodies.json that builds."""
    cases = json.loads((CASES / "match-bodies.json").read_text())["cases"]
    return [
        MatchCase(
            record=record_of(
                bytes.fromhex(case["body"]),
                NO_SIGNATURE,
                bytes.fromhex(case["inputs"]["signer"]),
                MATCH_KIND,
            ),
            sides=_sides(case["inputs"]["sides"]),
            terms=(case["inputs"]["best_of"], case["inputs"]["rated"]),
        )
        for case in cases
        if "body" in case
    ]


@cache
def shown_groups() -> dict[str, list[MatchCase]]:
    """The matches of shown-matches.json, by group: shown, unrated-with-an-empty-side,
    rated-with-an-empty-side, another-version and damaged."""
    cases = json.loads((CASES / "shown-matches.json").read_text())["cases"]
    groups: dict[str, list[MatchCase]] = {}
    for case in cases:
        if case["shows"] is None:
            continue
        terms = case["shows"]["terms"]
        groups.setdefault(case["group"], []).append(
            MatchCase(
                record=record_of(
                    bytes.fromhex(case["body"]),
                    NO_SIGNATURE,
                    bytes.fromhex(case["signer"]),
                    MATCH_KIND,
                ),
                sides=_sides(case["shows"]["sides"]),
                terms=None if terms is None else (terms["best_of"], terms["rated"]),
            )
        )
    return groups


def hidden() -> list[MatchCase]:
    """Matches whose terms cannot be shown."""
    groups = shown_groups()
    return [*groups["rated-with-an-empty-side"], *groups["another-version"], *groups["damaged"]]


def with_an_empty_side() -> list[MatchCase]:
    """Unrated matches with one side empty, either one."""
    return shown_groups()["unrated-with-an-empty-side"]


@cache
def _cases_by_id() -> dict[bytes, MatchCase]:
    every = [*built(), *(case for group in shown_groups().values() for case in group)]
    return {case.record.record_id: case for case in every}


# Matches written here, naming chosen players, by record id.
_WRITTEN: dict[bytes, MatchCase] = {}


def _cbor_bytes(data: bytes) -> bytes:
    assert len(data) < 256
    head = bytes([0x40 | len(data)]) if len(data) < 24 else bytes([0x58, len(data)])
    return head + data


def match_naming(signer: bytes, first: bytes, second: bytes, random_value: bytes) -> MatchCase:
    """A one-against-one match of `first` and `second`, best of 5, unrated, signed by `signer`
    (33 bytes), written here by hand as FORMAT.md section 4 lays a body out: a map of the format
    version, kind 3, environment 1, the signer, the 8-byte random value, the two sides (key 8) and
    the terms (key 9, `a3 00 01 01 05 02 00`)."""
    assert len(random_value) == 8
    sides = bytes([0x82, 0x81]) + _cbor_bytes(first) + bytes([0x81]) + _cbor_bytes(second)
    terms = bytes.fromhex("a3000101050200")
    body = (
        bytes([0xA7, 0x00, 0x01, 0x01, 0x03, 0x02, 0x01, 0x03])
        + _cbor_bytes(signer)
        + bytes([0x04])
        + _cbor_bytes(random_value)
        + bytes([0x08])
        + sides
        + bytes([0x09])
        + _cbor_bytes(terms)
    )
    case = MatchCase(
        record=record_of(body, NO_SIGNATURE, signer, MATCH_KIND),
        sides=([first], [second]),
        terms=(5, False),
    )
    _WRITTEN[case.record.record_id] = case
    return case


def _case_of(record_id: bytes) -> MatchCase | None:
    return _cases_by_id().get(record_id) or _WRITTEN.get(record_id)


# The plain model.


@dataclass(frozen=True)
class ModelPlayer:
    id: str
    username: str


@dataclass(frozen=True)
class ModelMatch:
    id: str
    played_at: datetime
    best_of: int
    rated: bool
    sides: tuple[list[ModelPlayer], list[ModelPlayer]]


@dataclass
class Model:
    """The matches list worked out plainly from records, fed in the order they are stored with
    the time each arrived."""

    stored: list[tuple[NewRecord, datetime]] = field(default_factory=list)

    def add(self, record: NewRecord, arrived_at: datetime) -> None:
        if all(record.record_id != earlier.record_id for earlier, _ in self.stored):
            self.stored.append((record, arrived_at))

    def _shown(self) -> list[tuple[NewRecord, datetime, MatchCase]]:
        out = []
        for record, arrived_at in self.stored:
            case = _case_of(record.record_id)
            if case is not None and case.terms is not None:
                out.append((record, arrived_at, case))
        return out

    def names(self) -> dict[bytes, str]:
        """Each signer's own player, in the order of the first record each signed; then each
        player a shown match names who is not one of them, in the order the matches name them.
        Each takes the shortest form of its generated username no player before it holds."""
        order: list[bytes] = []
        for record, _ in self.stored:
            player = own_player(record.signer_key)
            if player not in order:
                order.append(player)
        for _, _, case in self._shown():
            for side in case.sides:
                for player in side:
                    if player not in order:
                        order.append(player)
        names: dict[bytes, str] = {}
        for player in order:
            length = 4
            while fortymm_core.username(player, length) in names.values():
                length += 1
            names[player] = fortymm_core.username(player, length)
        return names

    def matches(self, search: str = "", awaiting: str | None = None) -> list[ModelMatch]:
        """The matches, newest first and then by id, that the filters keep. No match waits on a
        signature yet, so `awaiting` keeps none."""
        names = self.names()

        def side(players: list[bytes]) -> list[ModelPlayer]:
            return [ModelPlayer(id=p.hex(), username=names[p]) for p in players]

        every = [
            ModelMatch(
                id=record.record_id.hex(),
                played_at=arrived_at,
                best_of=case.terms[0],
                rated=case.terms[1],
                sides=(side(case.sides[0]), side(case.sides[1])),
            )
            for record, arrived_at, case in self._shown()
            if case.terms is not None
        ]
        by_id = sorted(every, key=lambda match: match.id)
        newest_first = sorted(by_id, key=lambda match: match.played_at, reverse=True)
        if awaiting is not None:
            return []
        wanted = trimmed(search)
        return [
            match
            for match in newest_first
            if wanted == ""
            or any(
                contains(player.username, wanted) for players in match.sides for player in players
            )
        ]

    def pages(self, search: str, size: int) -> list[list[ModelMatch]]:
        found = self.matches(search)
        return [found[i : i + size] for i in range(0, len(found), size)] or [[]]


# Storing, and the times records arrived.


async def _arrivals(engine: AsyncEngine) -> list[tuple[bytes, datetime]]:
    async with engine.connect() as conn:
        rows = await conn.execute(
            text("select record_id, arrived_at from records order by arrival_number")
        )
        return [(row.record_id, row.arrived_at) for row in rows]


def arrivals(database: Database) -> dict[bytes, datetime]:
    """When each stored record arrived."""
    engine = create_async_engine(database.app_url, poolclass=NullPool)
    return dict(run(using(engine, _arrivals)))


# A fixed start for arrivals set by hand, so documents written from them never change.
FIXED_START = datetime(2026, 1, 5, 18, 30, tzinfo=UTC)


def arrive_at(database: Database, minutes: Sequence[int]) -> None:
    """Sets the time of arrival of the stored records, in the order they arrived, to FIXED_START
    plus each of `minutes`, as the owner with the trigger that refuses every change switched off
    for the moment. Equal minutes give equal times, for the order by id. Stored records are never
    changed by the app: this only stands in for records that arrived at those times."""

    async def set_all(engine: AsyncEngine) -> None:
        async with engine.begin() as conn:
            ids = [
                row.record_id
                for row in await conn.execute(
                    text("select record_id from records order by arrival_number")
                )
            ]
            assert len(ids) == len(minutes), (len(ids), len(minutes))
            await conn.execute(text("alter table records disable trigger records_refuse_change"))
            for record_id, minute in zip(ids, minutes, strict=True):
                await conn.execute(
                    text("update records set arrived_at = :at where record_id = :id"),
                    {"at": FIXED_START + timedelta(minutes=minute), "id": record_id},
                )
            await conn.execute(text("alter table records enable trigger records_refuse_change"))

    run(using(create_async_engine(database.owner_url, poolclass=NullPool), set_all))


def model_of(records: Sequence[NewRecord], arrived: dict[bytes, datetime]) -> Model:
    model = Model()
    for record in records:
        model.add(record, arrived[record.record_id])
    return model


# The endpoint.


def query(
    search: str | None = None,
    size: int | None = None,
    after: str | None = None,
    awaiting: str | None = None,
) -> str:
    params = []
    if search is not None:
        params.append(("filter[player]", search))
    if awaiting is not None:
        params.append(("filter[awaitingSignatureFrom]", awaiting))
    if size is not None:
        params.append(("page[size]", str(size)))
    if after is not None:
        params.append(("page[after]", after))
    return "/api/v1/matches" + ("?" + urlencode(params) if params else "")


def get(client: TestClient, url: str) -> dict[str, Any]:
    response = client.get(url, headers={"Accept": "application/vnd.api+json"})
    assert response.status_code == 200, (url, response.status_code, response.text)
    document: dict[str, Any] = response.json()
    return document


def match_on(resource: dict[str, Any]) -> ModelMatch:
    attributes = resource["attributes"]

    def side(index: int) -> list[ModelPlayer]:
        return [
            ModelPlayer(id=player["id"], username=player["username"])
            for player in attributes["sides"][index]["players"]
        ]

    return ModelMatch(
        id=resource["id"],
        played_at=datetime.fromisoformat(attributes["playedAt"]),
        best_of=attributes["bestOf"],
        rated=attributes["rated"],
        sides=(side(0), side(1)),
    )


def matches_on(document: dict[str, Any]) -> list[ModelMatch]:
    return [match_on(resource) for resource in document["data"]]


@dataclass(frozen=True)
class Walk:
    """Every page of one listing, as the web client follows them: each page's matches, and each
    page's total and whether it links a next page."""

    pages: list[list[ModelMatch]]
    totals: list[int]
    nexts: list[bool]


def walk(client: TestClient, search: str, size: int, limit: int) -> Walk:
    """Follows `links.next` from the first page, at most `limit` pages."""
    url: str | None = query(search if search != "" else None, size)
    pages: list[list[ModelMatch]] = []
    totals: list[int] = []
    nexts: list[bool] = []
    while url is not None and len(pages) < limit:
        document = get(client, url)
        pages.append(matches_on(document))
        totals.append(document["meta"]["page"]["total"])
        url = document["links"]["next"]
        nexts.append(url is not None)
    return Walk(pages, totals, nexts)


def expected_walk(model: Model, search: str, size: int) -> Walk:
    pages = model.pages(search, size)
    total = len(model.matches(search))
    return Walk(pages, [total] * len(pages), [True] * (len(pages) - 1) + [False])


def walk_limit(model: Model, size: int) -> int:
    """Enough pages for a right answer and two more, so a wrong one cannot loop for ever."""
    return len(model.stored) // size + 3
