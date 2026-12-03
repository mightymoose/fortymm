"""The compiled SyncDecisions spec (journal/SyncDecisions.dfy) behind plain Python values.

An entry is `(id, kind, state)`: kind is "score", "request", "grant", "player", "other" or
"unknown"; state is "held", "no_answer" (acknowledged, but the answer did not fit the kind and was
not kept), or the answer it was acknowledged with. An answer is "holds", "applied" or
"refused(<reason>)".
A reply is a list of `(id, answer or "retry_later")`.

The compiled code checks no `requires`, so callers keep the spec's preconditions: ids in a
journal are unique, an acknowledged entry's answer is one the server gives its kind (a request:
applied or refused; a grant: holds or refused; anything else: holds), and a committed id is new.
"""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "build/oracle/Specs-py"))

import _dafny  # noqa: E402
import ServerIntake as I  # noqa: E402
import SyncDecisions as S  # noqa: E402

type Entry = tuple[int, str, str]
type Journal = list[Entry]
type Reply = list[tuple[int, str]]

KINDS = {
    "score": S.Kind_Score(),
    "request": S.Kind_Request(),
    "grant": S.Kind_Grant(),
    "player": S.Kind_Player(),
    "other": S.Kind_Other(),
    "unknown": S.Kind_Unknown(),
}
REFUSED = re.compile(r"refused\((\d+)\)")


def _answer(a: str) -> S.Answer:
    if a == "holds":
        return S.Answer_Holds()
    if a == "applied":
        return S.Answer_Applied()
    m = REFUSED.fullmatch(a)
    if m is None:
        raise ValueError(f"not an answer: {a!r}")
    return S.Answer_Refused(int(m.group(1)))


def _plain_answer(a: S.Answer) -> str:
    if a.is_Holds:
        return "holds"
    if a.is_Applied:
        return "applied"
    return f"refused({a.reason})"


def _state(s: str) -> S.State:
    if s == "held":
        return S.State_Held()
    if s == "no_answer":
        return S.State_AcknowledgedNoAnswer()
    return S.State_Acknowledged(_answer(s))


def _plain_state(s: S.State) -> str:
    if s.is_Held:
        return "held"
    if s.is_AcknowledgedNoAnswer:
        return "no_answer"
    return _plain_answer(s.answer)


def _plain_kind(k: S.Kind) -> str:
    if k.is_Score:
        return "score"
    if k.is_Request:
        return "request"
    if k.is_Player:
        return "player"
    if k.is_Unknown:
        return "unknown"
    if k.is_Grant:
        return "grant"
    return "other"


def _reply_answer(a: str) -> S.ReplyAnswer:
    if a == "retry_later":
        return S.ReplyAnswer_RetryLater()
    return S.ReplyAnswer_Answered(_answer(a))


def _entry(e: Entry) -> S.Entry:
    id_, kind, state = e
    return S.Entry_Entry(id_, KINDS[kind], _state(state))


def _plain_entry(e: S.Entry) -> Entry:
    return (e.id_, _plain_kind(e.kind), _plain_state(e.state))


def _seq(items: list[object]) -> _dafny.Seq:
    return _dafny.SeqWithoutIsStrInference(items)


def _journal(j: Journal) -> _dafny.Seq:
    return _seq([_entry(e) for e in j])


def _plain_journal(j: _dafny.Seq) -> Journal:
    return [_plain_entry(e) for e in j]


def _reply(r: Reply) -> _dafny.Seq:
    return _seq([(id_, _reply_answer(a)) for id_, a in r])


def commit(j: Journal, id_: int, kind: str) -> Journal:
    return _plain_journal(S.default__.Commit(_journal(j), id_, KINDS[kind]))


def next_batch(j: Journal, limit: int) -> list[int]:
    return list(S.default__.NextBatch(_journal(j), limit))


def apply_reply(j: Journal, reply: Reply) -> Journal:
    return _plain_journal(S.default__.ApplyReply(_journal(j), _reply(reply)))


def unusable_ids(j: Journal, reply: Reply) -> list[int]:
    """The held records the reply gave an answer their kind never gets, in journal order."""
    return list(S.default__.UnusableIds(_journal(j), _reply(reply)))


# ---------------------------------------------------------------------------------------------
# The server's intake order decisions (journal/ServerIntake.dfy).


# id, kind, signer, account, names, already held, and optionally the check it failed: "passed" (the
# default), "decode" (signer read), "decode_unread" (signer not read) or "signature".
type Item = tuple[int, str, int, int, set[int], bool] | tuple[int, str, int, int, set[int], bool, str]

CHECKS = {
    "passed": I.Check_Passed(),
    "decode": I.Check_FailedDecode(True),
    "decode_unread": I.Check_FailedDecode(False),
    "signature": I.Check_FailedSignature(),
}


def _items(parcel: list[Item]) -> _dafny.Seq:
    return _seq([I.Item_Item(it[0], KINDS[it[1]], it[2], it[3], _dafny.Set(it[4]), it[5], CHECKS[it[6] if len(it) > 6 else "passed"]) for it in parcel])


def intake(parcel: list[Item], budget: dict[int, int], stale: bool) -> list[str]:
    """For each record of the parcel, in order: "early", "retry" or "store". `stale`: the parcel
    carries an epoch other than the server's (see intake_parcel, which decides it)."""
    items = _items(parcel)
    out = I.default__.Intake(items, _dafny.Map(budget), stale)
    return ["early" if o.is_Early else "retry" if o.is_Retry else "store" for o in out]


# ---------------------------------------------------------------------------------------------
# Epochs (SyncDecisions.dfy, a new epoch).


def see_epoch(e: int, j: Journal, seen: int) -> tuple[int, Journal]:
    e2, j2 = S.default__.SeeEpoch(e, _journal(j), seen)
    return e2, _plain_journal(j2)


def apply_epoch_reply(e: int, j: Journal, re: int, reply: Reply) -> tuple[int, Journal]:
    e2, j2 = S.default__.ApplyEpochReply(e, _journal(j), re, _reply(reply))
    return e2, _plain_journal(j2)


def receive_reply(e: int, j: Journal, re: int, reply: Reply) -> tuple[int, Journal, list[int]]:
    """ApplyEpochReply plus the records whose answer could not be used: [] for a reply from a lower
    epoch, else judged on the journal after the reply's epoch is seen."""
    e2, j2, u = S.default__.ReceiveReply(e, _journal(j), re, _reply(reply))
    return e2, _plain_journal(j2), list(u)


def intake_parcel(parcel: list[Item], budget: dict[int, int], parcel_epoch: int | None, server_epoch: int) -> list[str]:
    """Intake with the stale check inside the spec: `parcel_epoch` None is a parcel that carries no
    epoch, which is never stale."""
    pe = I.ParcelEpoch_NoEpoch() if parcel_epoch is None else I.ParcelEpoch_Carried(parcel_epoch)
    items = _items(parcel)
    out = I.default__.IntakeParcel(items, _dafny.Map(budget), pe, server_epoch)
    return ["early" if o.is_Early else "retry" if o.is_Retry else "store" for o in out]
