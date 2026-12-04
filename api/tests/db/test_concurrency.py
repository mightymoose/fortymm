"""Two writers storing at the same moment, and a reader watching them.

Each round is a fresh database. Two writers, each on its own connection, store records at once;
half of each writer's records are also stored by the other, in another order, so the two race
for the same ids too. A third connection reads the stored arrival numbers over and over while
they write, and whether a writer is waiting on another's lock. A short random pause after each
insert, before its commit, widens the window in which a reader could see a later number committed
before an earlier one. The checks run over every round.
"""

import asyncio
import random
from collections.abc import Iterator
from dataclasses import dataclass, field
from datetime import datetime

import pytest
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.records import Judgment, NewRecord, store
from app.db.schema import records
from app.services.parcels import Applied, Holds
from tests.database import Database, new_record, scratch_database

ROUNDS = 20
SHARED = 150
OWN = 150  # per writer, so each writer stores SHARED + OWN records

PAUSE_AFTER_INSERT = [
    """
    create function pause() returns trigger language plpgsql as $$
    begin
      perform pg_sleep(random() * 0.003);
      return null;
    end $$
    """,
    "create trigger pause after insert on records for each row execute function pause()",
]
# The reader's own role sees its other sessions' waits.
WAITING_ON_A_LOCK = text("""
    select count(*) > 0 from pg_stat_activity
     where datname = current_database() and usename = current_user and wait_event_type = 'Lock'
""")


@dataclass
class Round:
    unique_ids: int
    # Stored rows in arrival order: number, time, which writer stored it ("a" or "b").
    rows: list[tuple[int, datetime, str]]
    reads: int
    # Reads whose arrival numbers were not exactly 1..n: a higher number seen before a lower.
    bad_reads: list[list[int]] = field(default_factory=list)
    # Reads that saw some but not all of the round's records.
    partial_reads: int = 0
    # Reads that found a writer waiting on a lock: two storing transactions open at once.
    lock_wait_reads: int = 0


def writer_of(answer: str) -> str:
    return "a" if answer == "holds" else "b"


async def write(engine: AsyncEngine, batch: list[NewRecord], answer: Judgment) -> None:
    for record in batch:
        await store(engine, record, lambda _: answer)


async def watch(engine: AsyncEngine, done: asyncio.Event, round_: Round) -> None:
    query = select(records.c.arrival_number).order_by(records.c.arrival_number)
    async with engine.connect() as conn:
        while not done.is_set():
            numbers = list(await conn.scalars(query))
            round_.reads += 1
            if numbers != list(range(1, len(numbers) + 1)):
                round_.bad_reads.append(numbers)
            if 0 < len(numbers) < round_.unique_ids:
                round_.partial_reads += 1
            if (await conn.execute(WAITING_ON_A_LOCK)).scalar_one():
                round_.lock_wait_reads += 1
            await conn.rollback()
            await asyncio.sleep(0)


async def one_round(database: Database) -> Round:
    shared = [new_record() for _ in range(SHARED)]
    batch_a = shared + [new_record() for _ in range(OWN)]
    batch_b = shared[::-1] + [new_record() for _ in range(OWN)]
    random.shuffle(batch_a)
    random.shuffle(batch_b)
    a, b, reader = database.app(), database.app(), database.app()
    round_ = Round(unique_ids=SHARED + 2 * OWN, rows=[], reads=0)
    done = asyncio.Event()
    try:
        owner = database.owner()
        async with owner.begin() as conn:
            for statement in PAUSE_AFTER_INSERT:
                await conn.execute(text(statement))
        await owner.dispose()
        watching = asyncio.create_task(watch(reader, done, round_))
        await asyncio.gather(
            write(a, batch_a, Judgment(Holds(b""))),
            write(b, batch_b, Judgment(Applied(b""))),
        )
        done.set()
        await watching
        async with reader.connect() as conn:
            query = select(
                records.c.arrival_number, records.c.arrived_at, records.c.answer
            ).order_by(records.c.arrival_number)
            round_.rows = [(n, t, writer_of(w)) for n, t, w in await conn.execute(query)]
    finally:
        for engine in (a, b, reader):
            await engine.dispose()
    return round_


@pytest.fixture(scope="module")
def rounds(migrated_template: str) -> Iterator[list[Round]]:
    done = []
    for _ in range(ROUNDS):
        with scratch_database(migrated_template) as database:
            done.append(asyncio.run(one_round(database)))
    print(
        f"\nconcurrency: {ROUNDS} rounds, {sum(len(r.rows) for r in done)} records stored, "
        f"{sum(2 * (SHARED + OWN) for _ in done)} stores, {sum(r.reads for r in done)} reads, "
        f"{sum(switches(r) for r in done)} switches between writers in arrival order, "
        f"{sum(r.partial_reads for r in done)} reads partway through, "
        f"{sum(r.lock_wait_reads for r in done)} reads that found a writer waiting on a lock, "
        f"fewest per round {min(r.lock_wait_reads for r in done)}"
    )
    yield done


def switches(round_: Round) -> int:
    writers = [w for _, _, w in round_.rows]
    return sum(1 for x, y in zip(writers, writers[1:], strict=False) if x != y)


def test_each_id_is_stored_once(rounds: list[Round]) -> None:
    assert [len(r.rows) for r in rounds] == [r.unique_ids for r in rounds]


def test_arrival_numbers_have_no_gaps_or_repeats(rounds: list[Round]) -> None:
    gappy = [r for r in rounds if [n for n, _, _ in r.rows] != list(range(1, len(r.rows) + 1))]
    assert gappy == []


def test_no_reader_sees_a_higher_number_before_a_lower_one(rounds: list[Round]) -> None:
    assert [r.bad_reads for r in rounds if r.bad_reads] == []


def test_times_of_arrival_never_run_backwards_against_numbers(rounds: list[Round]) -> None:
    backwards = [
        (n, t)
        for r in rounds
        for (_, earlier, _), (n, t, _) in zip(r.rows, r.rows[1:], strict=False)
        if t < earlier
    ]
    assert backwards == []


def test_the_two_writers_interleaved_in_every_round(rounds: list[Round]) -> None:
    # Otherwise the rounds above proved nothing about storing at the same moment.
    assert min(switches(r) for r in rounds) > 0


def test_the_reader_read_partway_through_every_round(rounds: list[Round]) -> None:
    assert min(r.partial_reads for r in rounds) > 0


def test_a_writer_waited_on_the_other_in_every_round(rounds: list[Round]) -> None:
    # Two storing transactions were open at the same moment, not one after the other.
    assert min(r.lock_wait_reads for r in rounds) > 0
