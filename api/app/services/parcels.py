"""Parcels: a device hands the server a parcel, and the server answers each record in it.

No intake yet: `ingest` answers every parcel with no records.
"""

from dataclasses import dataclass


@dataclass(frozen=True)
class Holds:
    """The ledger holds the record, which is not a request."""

    record_id: bytes


@dataclass(frozen=True)
class Applied:
    """The record, a request, took effect."""

    record_id: bytes


@dataclass(frozen=True)
class Refused:
    """The record, a request or a signature on a grant that arrived too old, did not take effect
    and never will. It is still held. `reason` is a code."""

    record_id: bytes
    reason: int


@dataclass(frozen=True)
class RetryLater:
    """The server can't take the record now: it doesn't decode strictly or verify, its kind is
    unknown, or its signer's budget is spent. Nothing is stored."""

    record_id: bytes


type RecordAnswer = Holds | Applied | Refused | RetryLater


@dataclass(frozen=True)
class Ingested:
    """One answer per record, in the parcel's order, and the server's current stamp and epoch."""

    answers: list[RecordAnswer]
    stamp: bytes
    epoch: int


# A stand-in until the server issues stamps (8 bytes, core/FORMAT.md key 6).
PLACEHOLDER_STAMP = bytes(8)

# The server has never been restored, and an epoch only goes up with each restore.
EPOCH = 1


class ParcelsService:
    """Takes in parcels. The endpoint builds the response from what it answers."""

    async def ingest(self, parcel: bytes, epoch: int | None) -> Ingested:
        """`epoch` is the highest the device has heard, or None if it has never heard one."""
        return Ingested(answers=[], stamp=PLACEHOLDER_STAMP, epoch=EPOCH)
