from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from pydantic.json_schema import SkipJsonSchema

from app.services.parcels import (
    Applied,
    DamagedParcel,
    Holds,
    ParcelsService,
    RecordAnswer,
    Refused,
    RetryLater,
    WrongEnvironment,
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


# The longest parcel the core makes or takes: 1 MiB, checksum included (core/FORMAT.md section 6).
# A longer body is refused before it is read whole.
MAX_PARCEL_BYTES = 1_048_576


class DamagedParcelError(BaseModel):
    """The bytes are not a parcel: its checksum or its form is wrong. The whole parcel is
    rejected, and nothing is stored."""

    model_config = ConfigDict(extra="forbid")

    code: Literal["damaged_parcel"]
    detail: str


class DamagedParcelDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    errors: list[DamagedParcelError]


class WrongEnvironmentMeta(BaseModel):
    """The environment the parcel was made for, and the one this server runs in (1 production,
    2 UAT, 3 development)."""

    model_config = ConfigDict(extra="forbid")

    parcel_environment: int = Field(ge=0)
    server_environment: int = Field(ge=0)


class WrongEnvironmentError(BaseModel):
    """The parcel was made for another environment. It is refused whole, and nothing is stored:
    deliver it to a server of `parcel_environment`."""

    model_config = ConfigDict(extra="forbid")

    code: Literal["wrong_environment"]
    detail: str
    meta: WrongEnvironmentMeta


class WrongEnvironmentDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    errors: list[WrongEnvironmentError]


class ParcelTooLargeMeta(BaseModel):
    model_config = ConfigDict(extra="forbid")

    max_bytes: int = Field(ge=1)


class ParcelTooLargeError(BaseModel):
    """The body is longer than any parcel can be. Nothing is read further, and nothing is
    stored: split the records into smaller parcels."""

    model_config = ConfigDict(extra="forbid")

    code: Literal["parcel_too_large"]
    detail: str
    meta: ParcelTooLargeMeta


class ParcelTooLargeDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    errors: list[ParcelTooLargeError]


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


def error(status: int, document: BaseModel) -> JSONResponse:
    return JSONResponse(status_code=status, content=document.model_dump())


def too_large() -> JSONResponse:
    return error(
        413,
        ParcelTooLargeDocument(
            errors=[
                ParcelTooLargeError(
                    code="parcel_too_large",
                    detail=f"a parcel is at most {MAX_PARCEL_BYTES} bytes",
                    meta=ParcelTooLargeMeta(max_bytes=MAX_PARCEL_BYTES),
                )
            ]
        ),
    )


async def read_body(request: Request) -> bytes | None:
    """The body, or None if it is longer than a parcel can be. A stated length over the cap is
    refused unread; otherwise reading stops as soon as the cap is passed, whatever was stated."""
    stated = request.headers.get("content-length", "")
    if stated.isdigit() and int(stated) > MAX_PARCEL_BYTES:
        return None
    body = bytearray()
    async for chunk in request.stream():
        body += chunk
        if len(body) > MAX_PARCEL_BYTES:
            return None
    return bytes(body)


RESPONSES: dict[int | str, dict[str, Any]] = {
    400: {"model": DamagedParcelDocument, "description": "The bytes are not a parcel."},
    413: {"model": ParcelTooLargeDocument, "description": "The body is longer than a parcel."},
    421: {
        "model": WrongEnvironmentDocument,
        "description": "The parcel was made for another environment.",
    },
}


@router.post(
    "/parcels",
    summary="Hand the server a parcel, and learn what it did with each record",
    response_model=ParcelsDocument,
    responses=RESPONSES,
    openapi_extra={
        "requestBody": {
            "required": True,
            "description": "The parcel's bytes, as the core's pack writes them, at most "
            f"{MAX_PARCEL_BYTES} bytes.",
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
) -> ParcelsDocument | JSONResponse:
    body = await read_body(request)
    if body is None:
        return too_large()
    try:
        ingested = await service.ingest(body, epoch)
    except DamagedParcel:
        return error(
            400,
            DamagedParcelDocument(
                errors=[
                    DamagedParcelError(code="damaged_parcel", detail="the bytes are not a parcel")
                ]
            ),
        )
    except WrongEnvironment as wrong:
        return error(
            421,
            WrongEnvironmentDocument(
                errors=[
                    WrongEnvironmentError(
                        code="wrong_environment",
                        detail=str(wrong),
                        meta=WrongEnvironmentMeta(
                            parcel_environment=wrong.parcel_environment,
                            server_environment=wrong.server_environment,
                        ),
                    )
                ]
            ),
        )
    return ParcelsDocument(
        data=[record_resource(answer) for answer in ingested.answers],
        meta=ParcelsMeta(stamp=ingested.stamp.hex(), epoch=ingested.epoch),
    )
