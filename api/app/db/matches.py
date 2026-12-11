"""What the matches list reads from the stored records: nothing else is stored for it."""

from dataclasses import dataclass
from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.schema import records

# The kind number of a `match` record (core/FORMAT.md section 4).
MATCH_KIND = 3


@dataclass(frozen=True)
class StoredMatch:
    """A stored `match` record: its id (the match id), its body, and when it arrived."""

    record_id: bytes
    body: bytes
    arrived_at: datetime


async def stored_matches(engine: AsyncEngine) -> list[StoredMatch]:
    """Every stored `match` record, in the order they arrived."""
    async with engine.connect() as conn:
        rows = await conn.execute(
            select(records.c.record_id, records.c.body, records.c.arrived_at)
            .where(records.c.kind == MATCH_KIND)
            .order_by(records.c.arrival_number)
        )
        return [
            StoredMatch(record_id=row.record_id, body=row.body, arrived_at=row.arrived_at)
            for row in rows
        ]
