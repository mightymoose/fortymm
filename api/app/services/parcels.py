"""Parcels: a device hands the server a parcel, and the server answers each record in it (design
section 7, Intake).

For each record, in the parcel's order: a record the ledger already holds gets its stored answer
and is not checked again; every other record is checked by the core (`check_record`), and the
core's `intake` decides whether it is stored now or told "retry later". What it says to store is
stored one record per transaction (`app.db.records.store`).

Not yet built, so answered "retry later" and never stored:
- Requests and signatures on grants. No judging of requests exists yet, so each is shown to
  intake as a kind the server does not know, which intake always answers "retry later" and which
  makes later requests, grant signatures and its signer's account's records wait. **Known gap:**
  intake makes only the signer's account wait behind an unknown kind, not the accounts a request
  names. So a held-back request naming another account (a revoke of key B, a suspend, a handover)
  does not hold back that account's later records in the parcel, as the design requires (section
  7, intake step 4). This goes when requests are judged.
- Stamps: the reply carries a placeholder.
"""

import logging
from dataclasses import dataclass
from typing import Annotated

import fortymm_core
from fastapi import Depends
from fortymm_core import Check, Item, RecordCheck
from sqlalchemy.ext.asyncio import AsyncEngine

from app.answers import Applied, Holds, RecordAnswer, Refused, RetryLater, StoredAnswer
from app.db import get_engine
from app.db.records import (
    Judgment,
    NewRecord,
    read_epoch,
    store,
    stored_answers,
    stored_within,
)
from app.settings import Settings, get_settings

__all__ = [
    "Applied",
    "DamagedParcel",
    "Holds",
    "Ingested",
    "ParcelsService",
    "RecordAnswer",
    "Refused",
    "RetryLater",
    "WrongEnvironment",
]

log = logging.getLogger("app.parcels")

# Bytes that are not a parcel. The whole parcel is rejected (design section 6, P2).
DamagedParcel = fortymm_core.DamagedParcel

# A stand-in until the server issues stamps (8 bytes, core/FORMAT.md key 6).
PLACEHOLDER_STAMP = bytes(8)

# The classes the server cannot judge yet. Shown to intake as unknown (see above).
NOT_JUDGED = frozenset({"request", "grant"})

# The most budget intake takes for one key.
MOST_BUDGET = (1 << 32) - 1
# The highest epoch intake takes. The server's epoch is a bigint below 2^63, so any epoch a device
# sends above this is other than the server's whichever is passed.
MOST_EPOCH = (1 << 64) - 1


class WrongEnvironment(Exception):
    """The parcel was made for another environment. It is refused whole, and nothing is
    stored."""

    def __init__(self, parcel_environment: int, server_environment: int) -> None:
        super().__init__(
            f"the parcel is for environment {parcel_environment}; "
            f"this server is environment {server_environment}"
        )
        self.parcel_environment = parcel_environment
        self.server_environment = server_environment


@dataclass(frozen=True)
class Ingested:
    """One answer per record, in the parcel's order, and the server's current stamp and epoch."""

    answers: list[RecordAnswer]
    stamp: bytes
    epoch: int


def signer_hex(check: Check) -> str:
    signer = getattr(check, "signer", None)
    return "not read" if signer is None else bytes(signer.key).hex()


class ParcelsService:
    """Takes in parcels. The endpoint builds the response from what it answers."""

    def __init__(
        self,
        engine: Annotated[AsyncEngine, Depends(get_engine)],
        settings: Annotated[Settings, Depends(get_settings)],
    ) -> None:
        self.engine = engine
        self.settings = settings

    async def ingest(self, parcel: bytes, epoch: int | None) -> Ingested:
        """`epoch` is the highest the device has heard, or None if it has never heard one.
        Raises DamagedParcel for bytes that are not a parcel, and WrongEnvironment for a parcel
        made for another environment."""
        environment, records = fortymm_core.unpack(parcel)
        if environment != self.settings.environment:
            raise WrongEnvironment(environment, self.settings.environment)
        server_epoch = await read_epoch(self.engine)
        if epoch is not None and epoch != server_epoch:
            log.warning(
                "the parcel carries epoch %d and the server's is %d: "
                "every record the ledger does not hold is answered retry later",
                epoch,
                server_epoch,
                extra={"parcel_epoch": epoch, "server_epoch": server_epoch},
            )

        # Early answer (step 2): the id is the hash of the bytes, so it is known for any record.
        ids = [fortymm_core.record_id(body) for body, _ in records]
        answered = await stored_answers(self.engine, ids)
        checks = self.check(records, ids, answered)

        items = [self.item(ids[i], checks.get(i)) for i in range(len(records))]
        budget = await self.budget(list(checks.values()))
        outcomes = fortymm_core.intake(
            items,
            budget,
            None if epoch is None else min(epoch, MOST_EPOCH),
            server_epoch,
        )

        answers: list[RecordAnswer] = []
        for i, outcome in enumerate(outcomes):
            record_id = ids[i]
            if outcome == "early":
                answers.append(answered[record_id])
            elif outcome == "store":
                body, signature = records[i]
                stored = await self.store(record_id, body, signature, checks[i])
                answered[record_id] = stored
                answers.append(stored)
            else:
                answers.append(RetryLater(record_id))
            if i in checks:
                self.log(record_id, checks[i], outcome)

        # A stored answer is never replaced by retry later: a record another parcel stored while
        # this one was taken in gets the answer stored for it.
        waiting = [a.record_id for a in answers if isinstance(a, RetryLater)]
        if waiting:
            late = await stored_answers(self.engine, waiting)
            answers = [
                late.get(a.record_id, a) if isinstance(a, RetryLater) else a for a in answers
            ]
        return Ingested(answers=answers, stamp=PLACEHOLDER_STAMP, epoch=server_epoch)

    def check(
        self,
        records: list[tuple[bytes, bytes]],
        ids: list[bytes],
        answered: dict[bytes, StoredAnswer],
    ) -> dict[int, RecordCheck]:
        """The check of each record the ledger did not hold before the parcel, by position (steps
        1 and 3). Each key is its own account, so the player map holds each key whose signer was
        read in the parcel, its own player to its account, and nothing else. A record naming a
        player is checked a second time with that map."""
        environment = self.settings.environment
        first = {
            i: fortymm_core.check_record(body, signature, environment, {})
            for i, (body, signature) in enumerate(records)
            if ids[i] not in answered
        }
        keys = {
            bytes(signer.key)
            for result in first.values()
            if (signer := getattr(result.check, "signer", None)) is not None
        }
        players = {fortymm_core.own_player_id(key): fortymm_core.account_id(key) for key in keys}
        return {
            i: (
                fortymm_core.check_record(*records[i], environment, players)
                if result.unresolved
                else result
            )
            for i, result in first.items()
        }

    @staticmethod
    def item(record_id: bytes, result: RecordCheck | None) -> Item:
        """What intake takes for one record. A record the ledger held gets the early answer
        whatever its check, so it is given one without being checked."""
        if result is None:
            return Item(record_id, True, Check.FailedDecode(None))
        check = result.check
        if isinstance(check, Check.Passed) and check.kind in NOT_JUDGED:
            check = Check.Passed("unknown", check.signer, [])
        return Item(record_id, False, check)

    async def budget(self, results: list[RecordCheck]) -> dict[bytes, int]:
        """How many records each signer of a record that passed may still have stored: the
        settings' budget less the records it signed that arrived within the window."""
        keys = sorted(
            {bytes(r.check.signer.key) for r in results if isinstance(r.check, Check.Passed)}
        )
        if not keys:
            return {}
        recent = await stored_within(self.engine, keys, self.settings.budget_window)
        return {
            key: min(MOST_BUDGET, max(0, self.settings.budget_records - recent.get(key, 0)))
            for key in keys
        }

    async def store(
        self, record_id: bytes, body: bytes, signature: bytes, result: RecordCheck
    ) -> StoredAnswer:
        """Stores a record intake said to store. Only a record that passed, of a class the server
        stores, gets here, and it holds. If another parcel stored it first, its stored answer."""
        check = result.check
        assert isinstance(check, Check.Passed) and result.kind_number is not None
        record = NewRecord(
            record_id=record_id,
            kind=result.kind_number,
            signer_key=bytes(check.signer.key),
            body=body,
            signature=signature,
        )
        return await store(self.engine, record, lambda _: Judgment(Holds(record_id)))

    @staticmethod
    def log(record_id: bytes, result: RecordCheck, outcome: str) -> None:
        """The server's log (design section 7, intake step 1): a record answered retry later for a
        failed check, a passed check of a kind the server does not know or does not judge yet, and
        each named player it could not resolve."""
        signer = signer_hex(result.check)
        if outcome == "retry" and result.failure is not None:
            log.warning(
                "record %s answered retry later: %s; signer %s",
                record_id.hex(),
                result.failure,
                signer,
                extra={"record_id": record_id.hex(), "reason": result.failure, "signer": signer},
            )
        if (
            outcome == "retry"
            and isinstance(result.check, Check.Passed)
            and result.check.kind in NOT_JUDGED
        ):
            log.warning(
                "record %s answered retry later: a %s the server does not judge yet; signer %s",
                record_id.hex(),
                result.check.kind,
                signer,
                extra={"record_id": record_id.hex(), "reason": "not judged yet", "signer": signer},
            )
        if (
            outcome == "retry"
            and isinstance(result.check, Check.Passed)
            and result.check.kind == "unknown"
        ):
            log.warning(
                "record %s answered retry later: a kind the server does not know; signer %s",
                record_id.hex(),
                signer,
                extra={"record_id": record_id.hex(), "reason": "unknown kind", "signer": signer},
            )
        for player in result.unresolved:
            log.warning(
                "record %s names player %s, whose account the server does not know",
                record_id.hex(),
                bytes(player).hex(),
                extra={"record_id": record_id.hex(), "player": bytes(player).hex()},
            )
