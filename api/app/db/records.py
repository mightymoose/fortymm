"""Stored records: store one if absent, see which ids are held, read the epoch.

A record is stored in its own transaction. The database hands out its arrival number and time
of arrival (`issue_arrival`, in the first migration) under a lock held until commit; the caller's
`judge` decides the answer with that same time, and the row is stored with both.
"""

from collections.abc import Callable, Sequence
from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import exc, insert, select, text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.schema import records, server_epoch
from app.services.parcels import Applied, Holds, Refused

type StoredAnswer = Holds | Applied | Refused

# SQLSTATEs that mean the clock went backwards: issue_arrival found it earlier than the last
# stored arrival (FM001), or it stepped back between issuing and inserting, so the issued time is
# later than the clock at insert (FM013).
CLOCK_WENT_BACKWARDS = ("FM001", "FM013")


class ClockWentBackwards(Exception):
    """The server's clock went backwards, before the last stored arrival or between issuing an
    arrival and storing it, so nothing was stored."""


@dataclass(frozen=True)
class NewRecord:
    """A record not yet stored: its id (the SHA-256 of its body), kind, signer and bytes."""

    record_id: bytes
    kind: int
    signer_key: bytes
    body: bytes
    signature: bytes


@dataclass(frozen=True)
class Judgment:
    """What the server decided about a record, at its time of arrival."""

    answer: StoredAnswer
    # The time until which the record is good, if it carries a stamp.
    good_until: datetime | None = None


type Judge = Callable[[datetime], Judgment]


def _answer(record_id: bytes, answer: str, reason_code: int | None) -> StoredAnswer:
    if answer == "holds":
        return Holds(record_id)
    if answer == "applied":
        return Applied(record_id)
    if answer == "refused" and reason_code is not None:
        return Refused(record_id, reason_code)
    raise ValueError(f"unknown stored answer {answer!r}")


def _columns(answer: StoredAnswer) -> tuple[str, int | None]:
    match answer:
        case Holds():
            return "holds", None
        case Applied():
            return "applied", None
        case Refused(reason=reason):
            return "refused", reason


async def store(engine: AsyncEngine, record: NewRecord, judge: Judge) -> StoredAnswer:
    """Stores `record` if it is not yet stored, judged by `judge` at its time of arrival, and
    returns its stored answer either way. A record already stored is not judged again."""
    try:
        return await _store(engine, record, judge)
    except exc.DBAPIError as error:
        if getattr(error.orig, "sqlstate", None) in CLOCK_WENT_BACKWARDS:
            raise ClockWentBackwards(str(error.orig)) from error
        raise


async def _store(engine: AsyncEngine, record: NewRecord, judge: Judge) -> StoredAnswer:
    async with engine.begin() as conn:
        issued = (
            await conn.execute(
                text("select arrival_number, arrived_at from issue_arrival(:record_id)"),
                {"record_id": record.record_id},
            )
        ).one()
        if issued.arrival_number is None:
            stored = (
                await conn.execute(
                    select(records.c.answer, records.c.reason_code).where(
                        records.c.record_id == record.record_id
                    )
                )
            ).one()
            return _answer(record.record_id, stored.answer, stored.reason_code)
        judgment = judge(issued.arrived_at)
        answer, reason_code = _columns(judgment.answer)
        await conn.execute(
            insert(records).values(
                record_id=record.record_id,
                kind=record.kind,
                signer_key=record.signer_key,
                body=record.body,
                signature=record.signature,
                arrival_number=issued.arrival_number,
                arrived_at=issued.arrived_at,
                answer=answer,
                reason_code=reason_code,
                good_until=judgment.good_until,
            )
        )
        return judgment.answer


async def held(engine: AsyncEngine, record_ids: Sequence[bytes]) -> set[bytes]:
    """Which of `record_ids` are stored."""
    async with engine.connect() as conn:
        rows = await conn.execute(
            select(records.c.record_id).where(records.c.record_id.in_(record_ids))
        )
        return {row.record_id for row in rows}


async def read_epoch(engine: AsyncEngine) -> int:
    """The server's epoch."""
    async with engine.connect() as conn:
        epoch: int = (await conn.execute(select(server_epoch.c.epoch))).scalar_one()
        return epoch
