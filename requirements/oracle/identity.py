"""The compiled AttachEmail spec (identity/AttachEmail.dfy) behind plain Python values.

A world is a dict:
  accounts:   {account: (status, suspended)}; status "guest", "approved", "closed" or "part_of:<n>".
              An account not listed is a guest that is not suspended.
  addresses:  {account: address}
  blocked:    set of addresses
  challenges: {challenge: (key, address, proven, expires, used)}
  stamps:     {stamp: end of its turn}
  allowed:    the time an attach-email request is allowed after its stamp's turn ends
A request is `(id, key, stamp, challenge)`. A key's own account has the key's number.
An answer is "applied" or "refused(<reason>)", the reason by name (see REASONS).

The server state stays a compiled value between deliveries; `view` reads it back as plain values.
"""

import sys
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).parent.parent / "build/oracle/Specs-py"))

import _dafny  # noqa: E402
import AttachEmail as A  # noqa: E402

type Request = tuple[int, int, int, int]

REASONS = ["unknown_stamp", "too_old", "suspended", "not_guest", "no_challenge", "another_key",
           "not_proven", "expired", "used", "blocked", "address_taken"]
_REASON_CTORS = ["UnknownStamp", "TooOld", "Suspended", "NotGuest", "NoChallenge", "AnotherKey",
                 "NotProven", "Expired", "Used", "Blocked", "AddressTaken"]


def _status(s: str) -> Any:
    if s == "guest":
        return A.Status_Guest()
    if s == "approved":
        return A.Status_Approved()
    if s == "closed":
        return A.Status_Closed()
    return A.Status_PartOf(int(s.split(":")[1]))


def _plain_status(s: Any) -> str:
    if s.is_Guest:
        return "guest"
    if s.is_Approved:
        return "approved"
    if s.is_Closed:
        return "closed"
    return f"part_of:{s.into}"


def _plain_answer(a: Any) -> str:
    if a.is_Applied:
        return "applied"
    for name, ctor in zip(REASONS, _REASON_CTORS, strict=True):
        if getattr(a.reason, f"is_{ctor}"):
            return f"refused({name})"
    raise ValueError(a)


def server(world: dict[str, Any]) -> Any:
    return A.Server_Server(
        _dafny.Map({a: A.AccountRow_AccountRow(_status(st), sus) for a, (st, sus) in world["accounts"].items()}),
        _dafny.Map(world["addresses"]),
        _dafny.Set(world["blocked"]),
        _dafny.Map({c: A.Challenge_Challenge(*v) for c, v in world["challenges"].items()}),
        _dafny.Map(world["stamps"]),
        world["allowed"],
        _dafny.Map({}),
        _dafny.SeqWithoutIsStrInference([]),
        1,
    )


def deliver(s: Any, q: Request, now: int) -> tuple[str, Any]:
    a, s2 = A.default__.Deliver(s, A.Request_Request(*q), now)
    return _plain_answer(a), s2


def journal_code(answer: str) -> int | None:
    """The reason code the journal stores, or None for "applied"."""
    if answer == "applied":
        return None
    a = A.Answer_Refused(getattr(A, f"Reason_{_REASON_CTORS[REASONS.index(answer[8:-1])]}")())
    return A.default__.ToJournal(a).reason


def view(s: Any) -> dict[str, Any]:
    return {
        "accounts": {a: (_plain_status(r.status), r.suspended) for a, r in s.accounts.items},
        "addresses": dict(s.addresses.items),
        "used": sorted(c for c, ch in s.challenges.items if ch.used),
        "records": {i: (_plain_answer(r.answer), r.goodUntil.value if r.goodUntil.is_Some else None, r.arrival, r.time)
                    for i, r in s.records.items},
        "log": [(r.number, r.request, r.account, r.challenge) for r in s.log],
        "next": s.next_,
    }
