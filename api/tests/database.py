"""Scratch databases on the db service, for tests that need real PostgreSQL.

A test run migrates one new, empty database with the Alembic migrations alone and uses it as a
template; each test gets its own copy (CREATE DATABASE ... TEMPLATE) and drops it afterwards.
Records can't be deleted or truncated, and the concurrency and crash tests need real commits
across connections, so copying is how a test starts clean.
"""

import asyncio
import hashlib
import os
import secrets
from collections.abc import Awaitable, Callable, Coroutine, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from typing import Any

from alembic import command
from alembic.config import Config
from sqlalchemy import URL, exc, make_url, text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, create_async_engine

from app.db.records import NewRecord

OWNER_URL = make_url(os.environ["MIGRATIONS_DATABASE_URL"])
APP_URL = make_url(os.environ["DATABASE_URL"])


def run[T](coroutine: Coroutine[Any, Any, T]) -> T:
    return asyncio.run(coroutine)


async def _as_admin(sql: str) -> None:
    # CREATE and DROP DATABASE can't run in a transaction, so autocommit, from the maintenance db.
    engine = create_async_engine(OWNER_URL.set(database="postgres"), isolation_level="AUTOCOMMIT")
    try:
        async with engine.connect() as conn:
            await conn.execute(text(sql))
    finally:
        await engine.dispose()


def create_database(name: str, template: str | None = None) -> None:
    from_template = f" TEMPLATE {template}" if template else ""
    run(_as_admin(f"CREATE DATABASE {name}{from_template}"))


def drop_database(name: str) -> None:
    run(_as_admin(f"DROP DATABASE IF EXISTS {name} WITH (FORCE)"))


def migrate(name: str, to: str = "head") -> None:
    """Moves database `name` to migration `to` (up or down), as the schema's owner."""
    config = Config("alembic.ini")
    url = OWNER_URL.set(database=name).render_as_string(hide_password=False)
    config.set_main_option("sqlalchemy.url", url)
    if to == "base":
        command.downgrade(config, to)
    else:
        command.upgrade(config, to)


def new_name(prefix: str) -> str:
    return f"{prefix}_{secrets.token_hex(6)}"


@contextmanager
def scratch_database(template: str | None = None) -> Iterator[Database]:
    name = new_name("test")
    create_database(name, template)
    try:
        yield Database(name)
    finally:
        drop_database(name)


@dataclass(frozen=True)
class Database:
    name: str

    @property
    def owner_url(self) -> URL:
        return OWNER_URL.set(database=self.name)

    @property
    def app_url(self) -> URL:
        return APP_URL.set(database=self.name)

    def owner(self) -> AsyncEngine:
        return create_async_engine(self.owner_url)

    def app(self) -> AsyncEngine:
        return create_async_engine(self.app_url)


async def using[T](engine: AsyncEngine, use: Callable[[AsyncEngine], Awaitable[T]]) -> T:
    """Runs `use` with `engine`, then closes the engine's connections."""
    try:
        return await use(engine)
    finally:
        await engine.dispose()


def sqlstate_of(error: BaseException) -> str | None:
    """The PostgreSQL error code (SQLSTATE) of a database error, or None for anything else."""
    if isinstance(error, exc.DBAPIError):
        code = getattr(error.orig, "sqlstate", None)
        return code if isinstance(code, str) else None
    return None


async def refusal(
    engine: AsyncEngine, statements: Callable[[AsyncConnection], Awaitable[Any]]
) -> str | None:
    """Runs `statements` in one transaction: the SQLSTATE it failed with, or None if it
    committed."""
    try:
        async with engine.begin() as conn:
            await statements(conn)
    except exc.DBAPIError as error:
        return sqlstate_of(error)
    finally:
        await engine.dispose()
    return None


def new_record(kind: int = 1) -> NewRecord:
    """A record with random bytes, whose id is the SHA-256 of its body."""
    body = secrets.token_bytes(40)
    return NewRecord(
        record_id=hashlib.sha256(body).digest(),
        kind=kind,
        signer_key=b"\x02" + secrets.token_bytes(32),
        body=body,
        signature=secrets.token_bytes(64),
    )


async def refused_constraint(
    engine: AsyncEngine, statements: Callable[[AsyncConnection], Awaitable[Any]]
) -> str | None:
    """Runs `statements` in one transaction: the name of the constraint that refused it, if any."""
    try:
        async with engine.begin() as conn:
            await statements(conn)
    except exc.DBAPIError as error:
        # asyncpg's own error, which SQLAlchemy's adapter wraps.
        name = getattr(error.orig.__cause__, "constraint_name", None) if error.orig else None
        return name if isinstance(name, str) else None
    finally:
        await engine.dispose()
    return None
