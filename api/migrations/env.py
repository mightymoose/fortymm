"""Runs the migrations over an async connection, as fortymm_owner."""

import asyncio
import os

from alembic import context
from sqlalchemy import Connection
from sqlalchemy.ext.asyncio import create_async_engine


def database_url() -> str:
    # A caller (the tests) may point the migrations at another database.
    url = context.config.get_main_option("sqlalchemy.url")
    return url if url else os.environ["MIGRATIONS_DATABASE_URL"]


def run(connection: Connection) -> None:
    # Each revision in its own transaction: PostgreSQL's DDL is transactional, so a failed one
    # leaves the schema as the previous revision left it.
    context.configure(connection=connection, transaction_per_migration=True)
    with context.begin_transaction():
        context.run_migrations()


async def run_online() -> None:
    engine = create_async_engine(database_url())
    try:
        async with engine.connect() as connection:
            await connection.run_sync(run)
            await connection.commit()
    finally:
        await engine.dispose()


if context.is_offline_mode():
    raise SystemExit("offline (SQL script) migrations are not supported")
asyncio.run(run_online())
