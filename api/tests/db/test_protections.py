"""What the database refuses by itself, whatever the code asks: changing a stored record, a
record id that is not the SHA-256 of its body, and an arrival it did not hand out."""

from datetime import UTC, datetime, timedelta
from typing import Any

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.db.records import ClockWentBackwards, Judgment, NewRecord, store
from app.services.parcels import Holds
from tests.database import Database, new_record, refusal, refused_constraint, run, using

INSERT = text("""
    insert into records (record_id, kind, signer_key, body, signature,
                         arrival_number, arrived_at, answer)
    values (:record_id, :kind, :signer_key, :body, :signature,
            :arrival_number, :arrived_at, 'holds')
""")
ISSUE = text("select arrival_number, arrived_at from issue_arrival(:record_id)")
# What the owner can do and the app can't: write an issue into the counter by hand.
FORGE_ISSUE = text("""
    update arrival_counter
       set issued_for = :record_id, issued_number = :arrival_number,
           issued_at = :arrived_at, issued_in = pg_current_xact_id()
""")


def holds(_: datetime) -> Judgment:
    return Judgment(Holds(b""))


def values(record: NewRecord, arrival_number: int, arrived_at: datetime) -> dict[str, Any]:
    return {
        "record_id": record.record_id,
        "kind": record.kind,
        "signer_key": record.signer_key,
        "body": record.body,
        "signature": record.signature,
        "arrival_number": arrival_number,
        "arrived_at": arrived_at,
    }


def stored_one(database: Database) -> NewRecord:
    record = new_record()
    run(using(database.app(), lambda e: store(e, record, holds)))
    return record


async def attempt_then_read(
    engine: AsyncEngine, attempt: str, read: str, params: dict[str, Any]
) -> Any:
    """Tries `attempt`, whatever it fails with, then returns what `read` sees afterwards."""
    try:
        async with engine.begin() as conn:
            await conn.execute(text(attempt), params)
    except Exception:
        pass
    async with engine.connect() as conn:
        return (await conn.execute(text(read), params)).scalar_one()


# Changing a stored record, as the app's role and as the owner of the table.

ROLES = ["app", "owner"]


def engine_for(database: Database, role: str) -> AsyncEngine:
    return database.app() if role == "app" else database.owner()


@pytest.mark.parametrize("role", ROLES)
def test_an_update_leaves_the_record_as_stored(database: Database, role: str) -> None:
    record = stored_one(database)
    signature = run(
        using(
            engine_for(database, role),
            lambda e: attempt_then_read(
                e, "update records set signature = 'changed'", "select signature from records", {}
            ),
        )
    )
    assert signature == record.signature


@pytest.mark.parametrize("role", ROLES)
def test_a_delete_leaves_the_record_stored(database: Database, role: str) -> None:
    stored_one(database)
    count = run(
        using(
            engine_for(database, role),
            lambda e: attempt_then_read(
                e, "delete from records", "select count(*) from records", {}
            ),
        )
    )
    assert count == 1


@pytest.mark.parametrize("role", ROLES)
def test_a_truncate_leaves_the_record_stored(database: Database, role: str) -> None:
    stored_one(database)
    count = run(
        using(
            engine_for(database, role),
            lambda e: attempt_then_read(e, "truncate records", "select count(*) from records", {}),
        )
    )
    assert count == 1


# Why each is refused. The app's role lacks the privilege, so it is refused before the trigger
# runs; the owner holds every privilege on the table, so for the owner it is the trigger.

CHANGES = [
    "update records set signature = 'changed'",
    "delete from records",
    "truncate records",
]


@pytest.mark.parametrize("change", CHANGES)
def test_the_app_lacks_the_privilege_for_any_change(database: Database, change: str) -> None:
    stored_one(database)

    async def statements(conn: AsyncConnection) -> None:
        await conn.execute(text(change))

    # insufficient_privilege
    assert run(refusal(database.app(), statements)) == "42501"


@pytest.mark.parametrize("change", CHANGES)
def test_the_trigger_refuses_the_owner_any_change(database: Database, change: str) -> None:
    stored_one(database)

    async def statements(conn: AsyncConnection) -> None:
        await conn.execute(text(change))

    assert run(refusal(database.owner(), statements)) == "FM020"


# The record id.


def test_a_record_id_that_is_not_the_sha256_of_its_body_is_refused(database: Database) -> None:
    record = new_record()
    wrong = NewRecord(
        record_id=new_record().record_id,
        kind=record.kind,
        signer_key=record.signer_key,
        body=record.body,
        signature=record.signature,
    )

    async def statements(conn: AsyncConnection) -> None:
        issued = (await conn.execute(ISSUE, {"record_id": wrong.record_id})).one()
        await conn.execute(INSERT, values(wrong, issued.arrival_number, issued.arrived_at))

    assert run(refused_constraint(database.app(), statements)) == "records_id_is_sha256_of_body"


# Arrivals the database did not hand out, as the app's role.


def test_an_insert_without_an_issued_arrival_is_refused(database: Database) -> None:
    record = new_record()

    async def statements(conn: AsyncConnection) -> None:
        await conn.execute(INSERT, values(record, 1, datetime.now(UTC)))

    assert run(refusal(database.app(), statements)) == "FM010"


def test_an_insert_after_setting_an_arrival_by_hand_is_refused(database: Database) -> None:
    record = new_record()
    arrived_at = datetime.now(UTC)

    async def statements(conn: AsyncConnection) -> None:
        # Transaction-local settings: anyone can set them, so the database trusts none.
        for name, value in [
            ("fortymm.issued_for", record.record_id.hex()),
            ("fortymm.issued_number", "1"),
            ("fortymm.issued_at", arrived_at.isoformat()),
        ]:
            await conn.execute(
                text("select set_config(:name, :value, true)"), {"name": name, "value": value}
            )
        await conn.execute(INSERT, values(record, 1, arrived_at))

    assert run(refusal(database.app(), statements)) == "FM010"


def test_the_app_cannot_write_an_issue_into_the_counter(database: Database) -> None:
    record = new_record()

    async def statements(conn: AsyncConnection) -> None:
        await conn.execute(FORGE_ISSUE, values(record, 1, datetime.now(UTC)))

    # insufficient_privilege
    assert run(refusal(database.app(), statements)) == "42501"


def test_a_temporary_counter_does_not_stand_in_for_the_real_one(database: Database) -> None:
    record = new_record()
    arrived_at = datetime(2000, 1, 1, tzinfo=UTC)

    async def statements(conn: AsyncConnection) -> None:
        # The app's own counter, ready to pass every check, ahead of the real one in its session.
        await conn.execute(
            text("""
            create temp table arrival_counter (
              only_row boolean, last_number bigint, last_arrived_at timestamptz,
              issued_for bytea, issued_number bigint, issued_at timestamptz, issued_in xid8)
        """)
        )
        await conn.execute(text("grant all on arrival_counter to fortymm_owner"))
        await conn.execute(
            text("""
                insert into arrival_counter
                values (true, 999, null, :record_id, 1000, :arrived_at, pg_current_xact_id())
            """),
            {"record_id": record.record_id, "arrived_at": arrived_at},
        )
        await conn.execute(INSERT, values(record, 1000, arrived_at))

    assert run(refusal(database.app(), statements)) == "FM010"


def test_a_temporary_records_table_does_not_hide_that_a_record_is_new(database: Database) -> None:
    record = new_record()

    async def scenario(engine: AsyncEngine) -> Any:
        async with engine.begin() as conn:
            await conn.execute(text("create temp table records (record_id bytea)"))
            await conn.execute(
                text("insert into records values (:record_id)"), {"record_id": record.record_id}
            )
            return (await conn.execute(ISSUE, {"record_id": record.record_id})).one().arrival_number

    assert run(using(database.app(), scenario)) == 1


def test_the_app_cannot_change_the_epoch(database: Database) -> None:
    async def statements(conn: AsyncConnection) -> None:
        await conn.execute(text("update server_epoch set epoch = epoch + 1"))

    assert run(refusal(database.app(), statements)) == "42501"


def test_an_arrival_issued_in_an_earlier_transaction_is_refused(database: Database) -> None:
    record = new_record()

    async def scenario(engine: AsyncEngine) -> str | None:
        async with engine.begin() as conn:
            issued = (await conn.execute(ISSUE, {"record_id": record.record_id})).one()

        async def statements(conn: AsyncConnection) -> None:
            await conn.execute(INSERT, values(record, issued.arrival_number, issued.arrived_at))

        return await refusal(engine, statements)

    assert run(scenario(database.app())) == "FM010"


def test_an_arrival_issued_for_another_record_is_refused(database: Database) -> None:
    issued_for, inserted = new_record(), new_record()

    async def statements(conn: AsyncConnection) -> None:
        issued = (await conn.execute(ISSUE, {"record_id": issued_for.record_id})).one()
        await conn.execute(INSERT, values(inserted, issued.arrival_number, issued.arrived_at))

    assert run(refusal(database.app(), statements)) == "FM010"


def test_a_number_other_than_the_issued_one_is_refused(database: Database) -> None:
    record = new_record()

    async def statements(conn: AsyncConnection) -> None:
        issued = (await conn.execute(ISSUE, {"record_id": record.record_id})).one()
        await conn.execute(INSERT, values(record, issued.arrival_number + 1, issued.arrived_at))

    assert run(refusal(database.app(), statements)) == "FM011"


def test_a_time_other_than_the_issued_one_is_refused(database: Database) -> None:
    record = new_record()

    async def statements(conn: AsyncConnection) -> None:
        issued = (await conn.execute(ISSUE, {"record_id": record.record_id})).one()
        earlier = issued.arrived_at - timedelta(microseconds=1)
        await conn.execute(INSERT, values(record, issued.arrival_number, earlier))

    assert run(refusal(database.app(), statements)) == "FM011"


# Issues the owner forges by writing the counter by hand: the insert still checks the number
# and the time against the counter and the clock.


def forged(record: NewRecord, arrival_number: int, arrived_at: str) -> Any:
    async def statements(conn: AsyncConnection) -> None:
        at = (await conn.execute(text(f"select {arrived_at}"))).scalar_one()
        params = values(record, arrival_number, at)
        await conn.execute(FORGE_ISSUE, params)
        await conn.execute(INSERT, params)

    return statements


def test_a_forged_issue_that_skips_a_number_is_refused(database: Database) -> None:
    statements = forged(new_record(), 2, "clock_timestamp()")
    assert run(refusal(database.owner(), statements)) == "FM012"


def test_a_forged_issue_later_than_the_clock_is_refused(database: Database) -> None:
    statements = forged(new_record(), 1, "clock_timestamp() + interval '1 hour'")
    assert run(refusal(database.owner(), statements)) == "FM013"


def test_a_forged_issue_before_the_last_arrival_is_refused(database: Database) -> None:
    stored_one(database)
    statements = forged(
        new_record(), 2, "(select last_arrived_at from arrival_counter) - interval '1 second'"
    )
    assert run(refusal(database.owner(), statements)) == "FM014"


# The clock.


def test_a_clock_that_went_backwards_is_refused_by_name(database: Database) -> None:
    stored_one(database)

    async def push_last_arrival_ahead(conn: AsyncConnection) -> None:
        await conn.execute(
            text(
                "update arrival_counter set last_arrived_at = clock_timestamp() + interval '1 hour'"
            )
        )

    run(refusal(database.owner(), push_last_arrival_ahead))
    with pytest.raises(ClockWentBackwards):
        run(using(database.app(), lambda e: store(e, new_record(), holds)))


def test_a_clock_that_stepped_back_before_the_insert_is_refused_by_name(
    database: Database,
) -> None:
    # A clock step between issuing and inserting, made by hand: a trigger that runs first (names
    # sort) moves both the issue and the row an hour on, so they still match but are later than
    # the clock, which the insert refuses. store must name that as the clock going backwards.
    async def shift_ahead(conn: AsyncConnection) -> None:
        await conn.execute(
            text("""
            create function shift_ahead() returns trigger
            language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
            begin
              new.arrived_at := new.arrived_at + interval '1 hour';
              update arrival_counter set issued_at = issued_at + interval '1 hour';
              return new;
            end $$
        """)
        )
        await conn.execute(
            text(
                "create trigger a_shift_ahead before insert on records "
                "for each row execute function shift_ahead()"
            )
        )

    run(refusal(database.owner(), shift_ahead))
    with pytest.raises(ClockWentBackwards):
        run(using(database.app(), lambda e: store(e, new_record(), holds)))
