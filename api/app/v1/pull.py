"""GET /api/v1/pull: what the server tells a device that asks, on every sync cycle after it sends
(design 5, the sync loop). For now only the server's epoch, so that a device with nothing to send
still hears of a restore (design 5, A new epoch). Records the device should have, open requests,
identity state, the server's stamp and the position to pull from will be added as further members
of the document; a device reads the members it knows and leaves the rest."""

from typing import Annotated

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import get_engine
from app.db.records import read_epoch

router = APIRouter()


class PullMeta(BaseModel):
    """`epoch` is the server's epoch, which only ever goes up."""

    model_config = ConfigDict(extra="forbid")

    epoch: int = Field(ge=1)


class PullDocument(BaseModel):
    """What the server tells the device: for now, its epoch."""

    model_config = ConfigDict(extra="forbid")

    meta: PullMeta


@router.get(
    "/pull",
    summary="Ask the server what it knows: for now, its epoch",
    description=(
        "Read on every request; never cached, since an epoch kept from an earlier answer could "
        "hide a restore. Asks nothing of the device: the epoch is the whole server's."
    ),
    response_model=PullDocument,
)
async def pull(
    response: Response, engine: Annotated[AsyncEngine, Depends(get_engine)]
) -> PullDocument:
    response.headers["Cache-Control"] = "no-store"
    return PullDocument(meta=PullMeta(epoch=await read_epoch(engine)))
