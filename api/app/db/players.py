"""What the players list reads from the stored records: nothing else is stored for it."""

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.schema import records


async def signers_by_first_record(engine: AsyncEngine) -> list[bytes]:
    """Every key that signed a stored record, once each, in the order of the first record each
    signed (its lowest arrival number)."""
    first = func.min(records.c.arrival_number)
    async with engine.connect() as conn:
        rows = await conn.execute(
            select(records.c.signer_key).group_by(records.c.signer_key).order_by(first)
        )
        return [row.signer_key for row in rows]
