"""The compiled SyncDecisions spec (journal/SyncDecisions.dfy) behind plain Python values.

An entry is `(id, kind, state)`: kind is "score" or "other", state is "held" or the answer it was
acknowledged with. An answer is "holds", "applied" or "refused(<reason>)". A reply is a list of
`(id, answer or "retry_later")`.

The compiled code checks no `requires`, so callers keep the spec's preconditions: ids in a
journal are unique, and a committed id is new.
"""

import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent / "build/oracle/SyncDecisions-py"))

import _dafny  # noqa: E402
import SyncDecisions as S  # noqa: E402

type Entry = tuple[int, str, str]
type Journal = list[Entry]
type Reply = list[tuple[int, str]]

KINDS = {"score": S.Kind_Score(), "other": S.Kind_Other()}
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


def _entry(e: Entry) -> S.Entry:
    id_, kind, state = e
    s = S.State_Held() if state == "held" else S.State_Acknowledged(_answer(state))
    return S.Entry_Entry(id_, KINDS[kind], s)


def _plain_entry(e: S.Entry) -> Entry:
    kind = "score" if e.kind.is_Score else "other"
    state = "held" if e.state.is_Held else _plain_answer(e.state.answer)
    return (e.id_, kind, state)


def _seq(items: list[object]) -> _dafny.Seq:
    return _dafny.SeqWithoutIsStrInference(items)


def _journal(j: Journal) -> _dafny.Seq:
    return _seq([_entry(e) for e in j])


def _plain_journal(j: _dafny.Seq) -> Journal:
    return [_plain_entry(e) for e in j]


def _reply(r: Reply) -> _dafny.Seq:
    return _seq(
        [
            (id_, S.ReplyAnswer_RetryLater() if a == "retry_later" else S.ReplyAnswer_Answered(_answer(a)))
            for id_, a in r
        ]
    )


def commit(j: Journal, id_: int, kind: str) -> Journal:
    return _plain_journal(S.default__.Commit(_journal(j), id_, KINDS[kind]))


def next_batch(j: Journal, limit: int) -> list[int]:
    return list(S.default__.NextBatch(_journal(j), limit))


def apply_reply(j: Journal, reply: Reply) -> Journal:
    return _plain_journal(S.default__.ApplyReply(_journal(j), _reply(reply)))
