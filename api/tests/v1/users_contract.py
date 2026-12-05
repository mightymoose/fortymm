"""api/contract/users.json: documents the real users endpoint made, for the web client's tests.

The web client's tests (web-client/src/components/users-query.contract.test.ts) load every page
of each search below through the client's own usersQuery, served these documents, and again served
by its mock (src/mocks/users.ts) holding the same users, and require the same pages. So the screen,
whose tests run on the mock, and this endpoint cannot drift apart.

`test_users_contract.py` fails if the file is stale. Rewrite it with
`./bin/mise run api:users-contract`, which runs this module.
"""

import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from app.db.records import NewRecord
from tests.database import Database, create_database, drop_database, migrate, new_name
from tests.v1.users_support import clash_pairs, get, picks, put, singles, twos, users_client

CONTRACT = Path(__file__).parents[2] / "contract" / "users.json"

# The page size the web client asks for (usersPageSize).
PAGE_SIZE = 25

# Searches as the screen sends them, already trimmed: every user, some, none, and characters a
# JavaScript `iu` search folds in its own way.
SEARCHES = [
    "",
    "-",
    "a",
    "E",
    "ra",
    "Ka",
    "ME",
    "0",
    "9",
    "\u212a",
    "\u017f",
    "\u017ft",
    "\u00df",
    "SS",
    "\u0130",
    "\u0131",
    "\ufb00",
    "zzzz",
    "a b",
    "~*",
    # Untrimmed, as a client other than the screen might send them.
    " a ",
    chr(0x3000) + "E" + chr(0x09),
]


def contract_records() -> list[NewRecord]:
    """69 keys: 66 with one record, one with two, and two whose four-character names clash."""
    first, second = clash_pairs()[0]
    return [*picks(4242, singles(), 66), *twos()[0], first[0], second[0], first[1]]


def first_url(search: str) -> str:
    """The first page's URL, as getUsersUrl writes it with URLSearchParams."""
    pairs = [("page[size]", str(PAGE_SIZE))]
    if search != "":
        pairs.insert(0, ("filter[username]", search))
    return "/api/v1/users?" + "&".join(f"{_form(k)}={_form(v)}" for k, v in pairs)


def _form(text: str) -> str:
    safe = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._"
    return "".join(
        "+" if b == 0x20 else chr(b) if b in safe else f"%{b:02X}" for b in text.encode()
    )


def contract_of(client: TestClient) -> dict[str, Any]:
    documents: dict[str, Any] = {}
    for search in SEARCHES:
        url: str | None = first_url(search)
        while url is not None and url not in documents:
            documents[url] = get(client, url)
            url = documents[url]["links"]["next"]
    return {
        "about": (
            "Documents the real GET /api/v1/users made, by the path and query asked, for every "
            "page of each search, from the records in api/tests/v1/users_contract.py. Written by "
            "./bin/mise run api:users-contract; the web client's "
            "src/components/users-query.contract.test.ts checks them against its mock."
        ),
        "pageSize": PAGE_SIZE,
        "searches": SEARCHES,
        "documents": documents,
    }


def written(contract: dict[str, Any]) -> str:
    return json.dumps(contract, indent=2, ensure_ascii=True) + "\n"


def main() -> None:
    database = Database(new_name("users_contract"))
    create_database(database.name)
    try:
        migrate(database.name)
        put(database, contract_records())
        with users_client(database) as client:
            CONTRACT.parent.mkdir(exist_ok=True)
            CONTRACT.write_text(written(contract_of(client)))
    finally:
        drop_database(database.name)
    print(f"wrote {CONTRACT}")


if __name__ == "__main__":
    main()
