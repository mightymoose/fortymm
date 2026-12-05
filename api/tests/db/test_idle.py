"""An app connection left idle inside a transaction while holding the arrival counter's lock is
ended by the server (the app role's idle_in_transaction_session_timeout, db/initdb/roles.sh), so
the stores waiting behind it go through."""

import asyncio
import time
from collections.abc import Iterator
from dataclasses import dataclass

import pytest
from sqlalchemy import exc, text

from app.answers import StoredAnswer
from app.db.records import Judgment, store
from app.services.parcels import Applied
from tests.database import Database, new_record, scratch_database

# How long the store may wait at most: the timeout and then some. Without the setting it would
# wait forever, so the test gives up instead.
GIVE_UP_AFTER = 15


@dataclass(frozen=True)
class Outcome:
    # The app role's idle_in_transaction_session_timeout, in seconds (0: off).
    timeout: float
    answer: StoredAnswer
    # How long the store waited behind the idle connection.
    waited: float
    idle_connection_ended: bool


async def leave_a_lock_idle(database: Database) -> Outcome:
    idle, storer = database.app(), database.app()
    record = new_record()
    try:
        conn = await idle.connect()
        setting = text(
            "select extract(epoch from"
            " current_setting('idle_in_transaction_session_timeout')::interval)"
        )
        timeout = float((await conn.execute(setting)).scalar_one())
        await conn.rollback()
        await conn.begin()
        # Takes the counter lock, then the connection does nothing more.
        await conn.execute(
            text("select issue_arrival(:record_id)"), {"record_id": new_record().record_id}
        )
        started = time.monotonic()
        answer = await asyncio.wait_for(
            store(storer, record, lambda _: Judgment(Applied(record.record_id))), GIVE_UP_AFTER
        )
        waited = time.monotonic() - started
        try:
            await conn.execute(text("select 1"))
            ended = False
        except exc.DBAPIError:
            ended = True
        try:
            await conn.close()
        except exc.DBAPIError:
            pass  # already ended by the server
        return Outcome(timeout, answer, waited, ended)
    finally:
        await idle.dispose()
        await storer.dispose()


@pytest.fixture(scope="module")
def outcome(migrated_template: str) -> Iterator[Outcome]:
    with scratch_database(migrated_template) as database:
        yield asyncio.run(leave_a_lock_idle(database))


def test_the_app_role_has_an_idle_in_transaction_timeout(outcome: Outcome) -> None:
    assert outcome.timeout > 0


def test_the_store_behind_an_idle_lock_goes_through(outcome: Outcome) -> None:
    assert isinstance(outcome.answer, Applied)


def test_the_store_waited_for_the_idle_connection_to_be_ended(outcome: Outcome) -> None:
    # It waited the timeout out: it was held by the lock, and freed by the server ending the
    # idle connection, not by anything else.
    assert outcome.timeout - 0.5 <= outcome.waited < outcome.timeout + 5


def test_the_idle_connection_was_ended(outcome: Outcome) -> None:
    assert outcome.idle_connection_ended is True
