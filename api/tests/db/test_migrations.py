"""The migrations alone bring up a working database, and running them again changes nothing.

Every database test already runs on a copy of a database made by the migrations alone
(conftest.py); these check the migrations themselves.
"""

from collections.abc import Iterator
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.schema import metadata
from tests.database import Database, migrate, run, scratch_database, using

# Everything the migrations make, as the database describes it, and the rows they write.
SNAPSHOT = [
    """select table_name, column_name, data_type, is_nullable, column_default
         from information_schema.columns where table_schema = 'public'
        order by 1, 2""",
    """select conrelid::regclass::text, conname, pg_get_constraintdef(oid)
         from pg_constraint where connamespace = 'public'::regnamespace order by 1, 2""",
    """select tgrelid::regclass::text, tgname, pg_get_triggerdef(oid), tgenabled::text
         from pg_trigger where not tgisinternal order by 1, 2""",
    """select proname, pg_get_functiondef(oid), proacl::text
         from pg_proc where pronamespace = 'public'::regnamespace order by 1""",
    """select relname, relkind::text, relacl::text, relowner::regrole::text
         from pg_class where relnamespace = 'public'::regnamespace order by 1""",
    "select to_jsonb(c) from arrival_counter c",
    "select to_jsonb(e) from server_epoch e",
    "select version_num from alembic_version",
]


async def snapshot(engine: AsyncEngine) -> list[list[Any]]:
    async with engine.connect() as conn:
        return [[tuple(row) for row in await conn.execute(text(query))] for query in SNAPSHOT]


@pytest.fixture
def fresh() -> Iterator[Database]:
    """A new, empty database, brought up by the migrations alone."""
    with scratch_database() as database:
        migrate(database.name)
        yield database


def test_running_the_migrations_again_changes_nothing(fresh: Database) -> None:
    before = run(using(fresh.owner(), snapshot))
    migrate(fresh.name)
    assert run(using(fresh.owner(), snapshot)) == before


def test_downgrading_and_upgrading_again_gives_the_same_database(fresh: Database) -> None:
    before = run(using(fresh.owner(), snapshot))
    migrate(fresh.name, "base")
    migrate(fresh.name)
    assert run(using(fresh.owner(), snapshot)) == before


def test_the_migrations_make_the_columns_the_app_names(fresh: Database) -> None:
    async def columns(engine: AsyncEngine) -> dict[str, list[str]]:
        async with engine.connect() as conn:
            rows = await conn.execute(
                text(
                    "select table_name, column_name from information_schema.columns "
                    "where table_schema = 'public' order by ordinal_position"
                )
            )
            found: dict[str, list[str]] = {}
            for table, column in rows:
                found.setdefault(table, []).append(column)
            return {name: found.get(name, []) for name in metadata.tables}

    expected = {name: [c.name for c in table.columns] for name, table in metadata.tables.items()}
    assert run(using(fresh.owner(), columns)) == expected
