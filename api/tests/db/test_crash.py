"""A crash partway through storing: the connection dies after the row is written, before the
commit. The record must then be absent, and no arrival number used up."""

import asyncio
from datetime import datetime

from sqlalchemy import exc, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.records import Judgment, held, store
from app.services.parcels import Holds
from tests.database import Database, new_record, run, using

# Holds storing open just after the row is written, so the test can kill it there.
STALL_AFTER_INSERT = [
    """
    create function stall() returns trigger language plpgsql as $$
    begin
      perform pg_sleep(60);
      return null;
    end $$
    """,
    "create trigger stall after insert on records for each row execute function stall()",
]
STALLED = text("""
    select pid from pg_stat_activity
     where datname = current_database() and usename = 'fortymm_app' and wait_event = 'PgSleep'
""")


def holds(_: datetime) -> Judgment:
    return Judgment(Holds(b""))


async def crash_while_storing(database: Database) -> bytes:
    """Starts storing a record, kills its connection after the insert, returns its id."""
    record = new_record()
    owner = database.owner()
    try:
        async with owner.begin() as conn:
            for statement in STALL_AFTER_INSERT:
                await conn.execute(text(statement))
        app = database.app()
        storing = asyncio.create_task(store(app, record, holds))
        # The same role: pg_stat_activity shows another role's wait only to privileged roles.
        watcher = database.app()
        try:
            async with watcher.connect() as conn:
                for _ in range(500):
                    pid = (await conn.execute(STALLED)).scalar_one_or_none()
                    await conn.rollback()
                    if pid is not None:
                        break
                    await asyncio.sleep(0.01)
                else:
                    raise RuntimeError("the store never reached the stall")
                await conn.execute(text("select pg_terminate_backend(:pid)"), {"pid": pid})
            try:
                await storing
            except exc.DBAPIError:
                pass  # its connection was killed
            else:
                raise RuntimeError("the store committed after its connection was killed")
        finally:
            await app.dispose()
            await watcher.dispose()
        async with owner.begin() as conn:
            await conn.execute(text("drop trigger stall on records"))
    finally:
        await owner.dispose()
    return record.record_id


def test_a_record_whose_store_crashed_is_absent(database: Database) -> None:
    record_id = run(crash_while_storing(database))
    assert run(using(database.app(), lambda e: held(e, [record_id]))) == set()


def test_a_store_that_crashed_uses_up_no_arrival_number(database: Database) -> None:
    run(crash_while_storing(database))
    record = new_record()

    async def scenario(engine: AsyncEngine) -> int:
        await store(engine, record, holds)
        async with engine.connect() as conn:
            number = text("select arrival_number from records where record_id = :id")
            return (await conn.execute(number, {"id": record.record_id})).scalar_one()  # type: ignore[no-any-return]

    assert run(using(database.app(), scenario)) == 1
