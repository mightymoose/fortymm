"""GET /api/v1/pull end to end, on real PostgreSQL (each test on its own copy of the migrated
database, tests/conftest.py). The server's epoch is raised by the schema's owner with
`raise_epoch`, in steps the test chooses, so every expected reply is written here from those
steps; none is read from the endpoint's code."""

from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.ext.asyncio import create_async_engine
from sqlalchemy.pool import NullPool

from app.db import get_engine
from app.main import app
from tests.database import Database
from tests.db.test_raise_epoch import RAISES, epoch_now, raised

PULL = "/api/v1/pull"


@contextmanager
def client_for(database: Database) -> Iterator[TestClient]:
    """The app, connected to `database` as the app's role."""
    engine = create_async_engine(database.app_url, poolclass=NullPool)
    app.dependency_overrides[get_engine] = lambda: engine
    try:
        with TestClient(app) as client:
            yield client
    finally:
        app.dependency_overrides.pop(get_engine)


@dataclass(frozen=True)
class Pulled:
    """What a pull gave: its status, body, and the two headers that say how to read and keep it."""

    status: int
    body: object
    cache_control: str | None
    content_type: str | None


def pulled_after(database: Database, raises: list[int]) -> Pulled:
    """What the pull gives after raising the epoch through `raises` (none: still 1)."""
    raised(database, raises)
    with client_for(database) as client:
        response = client.get(PULL)
    return Pulled(
        response.status_code,
        response.json(),
        response.headers.get("cache-control"),
        response.headers.get("content-type"),
    )


def pulls_between(database: Database, raises: list[int]) -> list[object]:
    """One client pulls first, then again after each raise: every reply, status and body."""
    replies: list[object] = []
    with client_for(database) as client:
        response = client.get(PULL)
        replies.append((response.status_code, response.json()))
        for to in raises:
            raised(database, [to])
            response = client.get(PULL)
            replies.append((response.status_code, response.json()))
    return replies


# Every raise list, and the database as made (epoch 1).
EPOCHS = [[], *RAISES]


@pytest.mark.parametrize("raises", EPOCHS)
def test_the_pull_gives_the_servers_epoch(database: Database, raises: list[int]) -> None:
    pulled = pulled_after(database, raises)
    epoch = raises[-1] if raises else 1
    assert (pulled.status, pulled.body) == (200, {"meta": {"epoch": epoch}})


@pytest.mark.parametrize("raises", EPOCHS)
def test_the_pull_is_never_cached(database: Database, raises: list[int]) -> None:
    assert pulled_after(database, raises).cache_control == "no-store"


@pytest.mark.parametrize("raises", EPOCHS)
def test_the_pull_is_json(database: Database, raises: list[int]) -> None:
    assert pulled_after(database, raises).content_type == "application/json"


@pytest.mark.parametrize("raises", RAISES)
def test_each_pull_reads_the_epoch_again(database: Database, raises: list[int]) -> None:
    expected = [(200, {"meta": {"epoch": epoch}}) for epoch in [1, *raises]]
    assert pulls_between(database, raises) == expected


@pytest.mark.parametrize("raises", EPOCHS)
def test_pulling_leaves_the_epoch(database: Database, raises: list[int]) -> None:
    pulled_after(database, raises)
    with client_for(database) as client:
        client.get(PULL)
    assert epoch_now(database) == (raises[-1] if raises else 1)
