"""api/contract/matches.json: documents the real matches endpoint made, for the web client's tests.

The web client's tests (web-client/src/components/matches-query.contract.test.ts) load every page
of each search below through the client's own matchesQuery, served these documents, and again
served by its mock (src/mocks/matches.ts) holding the same matches, and require the same pages. So
the screen, whose tests run on the mock, and this endpoint cannot drift apart.

The records arrive at fixed times (matches_support.arrive_at), some at the same minute, so the
documents never change. `test_matches_contract.py` fails if the file is stale. Rewrite it with
`./bin/mise run api:matches-contract`, which runs this module.
"""

import json
import random
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.db.records import NewRecord
from tests.database import Database, create_database, drop_database, migrate, new_name
from tests.v1.matches_support import arrive_at, built, get, hidden, with_an_empty_side
from tests.v1.players_support import picks, players_client, put, singles

CONTRACT = Path(__file__).parents[2] / "contract" / "matches.json"

# The page size the web client asks for (matchesPageSize).
PAGE_SIZE = 25

# Searches as the screen sends them, already trimmed: every match, some, none, and characters a
# JavaScript `iu` search folds in its own way.
SEARCHES = ["", "-", "a", "E", "ra", "Ka", "0", "9", "K", "ſ", "zzzz", "a b", " a "]

# Whose signature the matches wait on: none yet.
AWAITING = "0" * 64


def contract_records() -> list[NewRecord]:
    """60 matches the builder makes, 6 unrated ones with an empty side, 4 whose terms cannot be
    shown, and 10 other records, in a fixed random order."""
    records = [
        *(case.record for case in picks(7, built(), 60)),
        *(case.record for case in picks(8, with_an_empty_side(), 6)),
        *(case.record for case in picks(9, hidden(), 4)),
        *picks(10, singles(), 10),
    ]
    random.Random(11).shuffle(records)
    return records


def contract_minutes() -> list[int]:
    """When each record arrives, in minutes from matches_support.FIXED_START: in order, some at
    the same minute, so a page splits between matches played at one time."""
    return sorted(random.Random(12).choices(range(40), k=len(contract_records())))


def first_url(search: str, awaiting: str | None) -> str:
    """The first page's URL, as getMatchesUrl writes it with URLSearchParams."""
    pairs = []
    if search != "":
        pairs.append(("filter[player]", search))
    if awaiting is not None:
        pairs.append(("filter[awaitingSignatureFrom]", awaiting))
    pairs.append(("page[size]", str(PAGE_SIZE)))
    return "/api/v1/matches?" + "&".join(f"{_form(k)}={_form(v)}" for k, v in pairs)


def _form(text: str) -> str:
    safe = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._"
    return "".join(
        "+" if b == 0x20 else chr(b) if b in safe else f"%{b:02X}" for b in text.encode()
    )


def contract_of(client: TestClient) -> dict[str, Any]:
    documents: dict[str, Any] = {}
    for search in SEARCHES:
        for awaiting in [None, AWAITING]:
            url: str | None = first_url(search, awaiting)
            while url is not None and url not in documents:
                documents[url] = get(client, url)
                url = documents[url]["links"]["next"]
    return {
        "about": (
            "Documents the real GET /api/v1/matches made, by the path and query asked, for every "
            "page of each search, with and without filter[awaitingSignatureFrom], from the "
            "records in api/tests/v1/matches_contract.py. Written by "
            "./bin/mise run api:matches-contract; the web client's "
            "src/components/matches-query.contract.test.ts checks them against its mock."
        ),
        "pageSize": PAGE_SIZE,
        "searches": SEARCHES,
        "awaiting": AWAITING,
        "documents": documents,
    }


def written(contract: dict[str, Any]) -> str:
    return json.dumps(contract, indent=2, ensure_ascii=True) + "\n"


def holding_the_contract_records(database: Database) -> None:
    put(database, contract_records())
    arrive_at(database, contract_minutes())


def main() -> None:
    database = Database(new_name("matches_contract"))
    create_database(database.name)
    try:
        migrate(database.name)
        holding_the_contract_records(database)
        with players_client(database) as client:
            CONTRACT.parent.mkdir(exist_ok=True)
            CONTRACT.write_text(written(contract_of(client)))
    finally:
        drop_database(database.name)
    print(f"wrote {CONTRACT}")


if __name__ == "__main__":
    main()
