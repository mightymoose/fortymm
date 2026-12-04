"""Storing records, looking up which are held, and reading the epoch."""

from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.records import Judge, Judgment, NewRecord, held, read_epoch, store
from app.db.schema import records
from app.services.parcels import Applied, Holds, Refused
from tests.database import Database, new_record, run, using


def holds(_: datetime) -> Judgment:
    return Judgment(Holds(b""))


def answering(judgment: Judgment) -> Judge:
    return lambda _: judgment


async def store_all(engine: AsyncEngine, *stores: tuple[NewRecord, Judgment]) -> list[Any]:
    return [await store(engine, record, answering(j)) for record, j in stores]


async def row_of(engine: AsyncEngine, record_id: bytes) -> Any:
    async with engine.connect() as conn:
        return (await conn.execute(select(records).where(records.c.record_id == record_id))).one()


def test_store_returns_the_judged_answer(database: Database) -> None:
    record = new_record()
    answer = Applied(record.record_id)
    assert (
        run(using(database.app(), lambda e: store(e, record, lambda _: Judgment(answer)))) == answer
    )


def test_store_keeps_every_field_whole(database: Database) -> None:
    record = new_record(kind=7)
    good_until = datetime(2030, 1, 2, 3, 4, 5, tzinfo=UTC)

    async def scenario(engine: AsyncEngine) -> Any:
        await store(engine, record, lambda _: Judgment(Refused(record.record_id, 9), good_until))
        row = await row_of(engine, record.record_id)
        return (
            row.kind,
            row.signer_key,
            row.body,
            row.signature,
            row.answer,
            row.reason_code,
            row.good_until,
        )

    assert run(using(database.app(), scenario)) == (
        7,
        record.signer_key,
        record.body,
        record.signature,
        "refused",
        9,
        good_until,
    )


def test_the_judge_is_given_the_stored_time_of_arrival(database: Database) -> None:
    record = new_record()
    seen: list[datetime] = []

    def judge(arrived_at: datetime) -> Judgment:
        seen.append(arrived_at)
        return Judgment(Holds(record.record_id))

    async def scenario(engine: AsyncEngine) -> datetime:
        await store(engine, record, judge)
        return (await row_of(engine, record.record_id)).arrived_at  # type: ignore[no-any-return]

    assert run(using(database.app(), scenario)) == seen[0]


def test_storing_the_same_record_twice_leaves_one_row(database: Database) -> None:
    record = new_record()

    async def scenario(engine: AsyncEngine) -> int:
        await store(engine, record, holds)
        await store(engine, record, holds)
        async with engine.connect() as conn:
            count = select(func.count()).select_from(records)
            return (await conn.execute(count)).scalar_one()

    assert run(using(database.app(), scenario)) == 1


def test_storing_the_same_record_twice_returns_the_first_answer_both_times(
    database: Database,
) -> None:
    record = new_record()
    first = Refused(record.record_id, 3)
    stores = ((record, Judgment(first)), (record, Judgment(Applied(record.record_id))))
    assert run(using(database.app(), lambda e: store_all(e, *stores))) == [first, first]


def test_a_record_already_stored_is_not_judged_again(database: Database) -> None:
    record = new_record()
    judged: list[datetime] = []

    def judge(arrived_at: datetime) -> Judgment:
        judged.append(arrived_at)
        return Judgment(Holds(record.record_id))

    async def scenario(engine: AsyncEngine) -> None:
        await store(engine, record, judge)
        await store(engine, record, judge)

    run(using(database.app(), scenario))
    assert len(judged) == 1


def test_arrival_numbers_count_up_from_one(database: Database) -> None:
    stored = [new_record() for _ in range(3)]

    async def scenario(engine: AsyncEngine) -> list[int]:
        for record in stored:
            await store(engine, record, holds)
        return [(await row_of(engine, r.record_id)).arrival_number for r in stored]

    assert run(using(database.app(), scenario)) == [1, 2, 3]


def test_a_repeat_store_uses_up_no_arrival_number(database: Database) -> None:
    first, second = new_record(), new_record()

    async def scenario(engine: AsyncEngine) -> int:
        await store(engine, first, holds)
        await store(engine, first, holds)
        await store(engine, second, holds)
        return (await row_of(engine, second.record_id)).arrival_number  # type: ignore[no-any-return]

    assert run(using(database.app(), scenario)) == 2


def test_times_of_arrival_follow_arrival_numbers(database: Database) -> None:
    stored = [new_record() for _ in range(5)]

    async def scenario(engine: AsyncEngine) -> bool:
        for record in stored:
            await store(engine, record, holds)
        async with engine.connect() as conn:
            times = list(
                await conn.scalars(select(records.c.arrived_at).order_by(records.c.arrival_number))
            )
        return times == sorted(times)

    assert run(using(database.app(), scenario)) is True


def test_held_names_only_the_stored_ids(database: Database) -> None:
    stored, absent = new_record(), new_record()

    async def scenario(engine: AsyncEngine) -> set[bytes]:
        await store(engine, stored, holds)
        return await held(engine, [stored.record_id, absent.record_id])

    assert run(using(database.app(), scenario)) == {stored.record_id}


def test_held_of_no_ids_is_empty(database: Database) -> None:
    assert run(using(database.app(), lambda e: held(e, []))) == set()


def test_the_epoch_starts_at_1(database: Database) -> None:
    assert run(using(database.app(), read_epoch)) == 1


def test_the_time_of_arrival_is_the_clock_at_storing(database: Database) -> None:
    record = new_record()
    before = datetime.now(UTC)

    async def scenario(engine: AsyncEngine) -> datetime:
        await store(engine, record, holds)
        return (await row_of(engine, record.record_id)).arrived_at  # type: ignore[no-any-return]

    # The db container and this one share the host's clock.
    assert (
        before - timedelta(seconds=1) <= run(using(database.app(), scenario)) <= datetime.now(UTC)
    )
