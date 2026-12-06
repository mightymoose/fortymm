from collections.abc import Callable, Iterator, Sequence
from contextlib import ExitStack

import pytest
from fastapi.testclient import TestClient

from app.db.records import NewRecord
from tests.database import Database, create_database, drop_database, new_name
from tests.v1 import players_support
from tests.v1.players_support import Model, model_of, players_client, put


class SharedDatabases:
    """Databases holding a given list of records, each made once in a run and only read after:
    tests that only read the players list share one for the same records, stored in the same
    order."""

    def __init__(self, template: str) -> None:
        self.template = template
        self.made: dict[tuple[bytes, ...], Database] = {}

    def holding(self, records: Sequence[NewRecord]) -> Database:
        key = tuple(record.record_id for record in records)
        if key not in self.made:
            database = Database(new_name("test_players"))
            create_database(database.name, self.template)
            self.made[key] = database
            put(database, records)
        return self.made[key]

    def drop_all(self) -> None:
        for database in self.made.values():
            drop_database(database.name)


@pytest.fixture(scope="session")
def shared_databases(migrated_template: str) -> Iterator[SharedDatabases]:
    shared = SharedDatabases(migrated_template)
    try:
        yield shared
    finally:
        shared.drop_all()


type Serve = Callable[[Sequence[NewRecord]], tuple[TestClient, Model]]


@pytest.fixture
def serve(shared_databases: SharedDatabases) -> Iterator[Serve]:
    """Serves the players list of a database holding these records, stored in this order, which
    tests share; with the plain model of the same records."""
    with ExitStack() as stack:

        def serving(records: Sequence[NewRecord]) -> tuple[TestClient, Model]:
            client = stack.enter_context(players_client(shared_databases.holding(records)))
            return client, model_of(records)

        yield serving


def pytest_terminal_summary(terminalreporter: pytest.TerminalReporter) -> None:
    if players_support.COMPARISONS[0]:
        terminalreporter.write_line(
            f"players step-by-step: {players_support.COMPARISONS[0]} comparisons with the plain "
            "model"
        )
