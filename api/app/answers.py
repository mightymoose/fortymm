"""The server's answer to one record of a parcel (design section 7, Answers). Holds, applied and
refused are stored with the record; retry later stores nothing."""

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
    unknown or not yet judged, its signer's budget is spent, it waits behind another record, or
    the parcel carries another epoch. Nothing is stored."""

    record_id: bytes


type StoredAnswer = Holds | Applied | Refused
type RecordAnswer = Holds | Applied | Refused | RetryLater
