from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Query, Request
from pydantic import BaseModel, ConfigDict, Field
from pydantic.json_schema import SkipJsonSchema

from app.services.parcels import (
    Applied,
    Holds,
    ParcelsService,
    RecordAnswer,
    Refused,
    RetryLater,
)

router = APIRouter()


class RecordAttributes(BaseModel):
    """What the server did with the record: `holds` (the ledger holds it; any record that is not a
    request), `applied` (a request that took effect) or `retry_later` (the server can't take it
    now, and nothing is stored). A record the server can't decode strictly or verify, or whose
    kind it doesn't know, is answered `retry_later`."""

    model_config = ConfigDict(extra="forbid")

    answer: Literal["holds", "applied", "retry_later"]


class RefusedRecordAttributes(BaseModel):
    """The record, a request or a signature on a grant that arrived too old, did not take effect
    and never will. It is still held. `reason` is a code."""

    model_config = ConfigDict(extra="forbid")

    answer: Literal["refused"]
    reason: int = Field(ge=0)


class RecordResource(BaseModel):
    """One record of the parcel and the server's answer to it. `id` is the record id, the
    SHA-256 of its body, in lower-case hex."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["record"]
    id: str = Field(pattern="^[0-9a-f]{64}$")
    attributes: Annotated[RecordAttributes | RefusedRecordAttributes, Field(discriminator="answer")]


class ParcelsMeta(BaseModel):
    """`stamp` is the server's current stamp, 8 bytes in lower-case hex. `epoch` is the server's
    epoch, which only ever goes up."""

    model_config = ConfigDict(extra="forbid")

    stamp: str = Field(pattern="^[0-9a-f]{16}$")
    epoch: int = Field(ge=1)


class ParcelsDocument(BaseModel):
    """One entry per record of the parcel, in the parcel's order, and the server's current
    stamp and epoch."""

    model_config = ConfigDict(extra="forbid")

    data: list[RecordResource]
    meta: ParcelsMeta


def record_resource(answer: RecordAnswer) -> RecordResource:
    attributes: RecordAttributes | RefusedRecordAttributes
    match answer:
        case Holds():
            attributes = RecordAttributes(answer="holds")
        case Applied():
            attributes = RecordAttributes(answer="applied")
        case Refused(reason=reason):
            attributes = RefusedRecordAttributes(answer="refused", reason=reason)
        case RetryLater():
            attributes = RecordAttributes(answer="retry_later")
    return RecordResource(type="record", id=answer.record_id.hex(), attributes=attributes)


@router.post(
    "/parcels",
    summary="Hand the server a parcel, and learn what it did with each record",
    openapi_extra={
        "requestBody": {
            "required": True,
            "description": "The parcel's bytes, as the core's to_binary writes them.",
            # OpenAPI 3.1 writes raw binary content as its media type with no schema.
            "content": {"application/octet-stream": {}},
        }
    },
)
async def post_parcels(
    request: Request,
    service: Annotated[ParcelsService, Depends()],
    # No null in the schema: leaving the epoch out is the only way to say "never heard one", so
    # generated clients can't send `epoch=null`.
    epoch: Annotated[
        Annotated[int, Field(ge=1)] | SkipJsonSchema[None],
        Query(
            description="The highest epoch the device has heard. Left out if it has never heard "
            "one. Exported parcels carry none.",
        ),
    ] = None,
) -> ParcelsDocument:
    ingested = await service.ingest(await request.body(), epoch)
    return ParcelsDocument(
        data=[record_resource(answer) for answer in ingested.answers],
        meta=ParcelsMeta(stamp=ingested.stamp.hex(), epoch=ingested.epoch),
    )
