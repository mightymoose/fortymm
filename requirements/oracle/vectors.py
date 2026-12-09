"""Write core/vectors/journal.json: NextBatch, ApplyEpochReply and SeeEpoch cases from the compiled
SyncDecisions spec, which the core's Rust test (core/tests/journal_vectors.rs) replays against its
`next_batch`, `apply_reply` and `see_epoch`; and core/vectors/intake.json: IntakeParcel cases from the
compiled ServerIntake spec (intake_vectors.py), which core/tests/intake_vectors.rs replays
against `intake`.

Each case is a journal of plain `(id, kind, state)` entries (see sync.py), an epoch (none or a
number), a limit, and the batch expected: the ids NextBatch gives and the epoch carried through.
NextBatch takes no epoch. The batch carries the journal's epoch, or none if it has never heard
one, by DESIGN section 5, "A new epoch", not by the spec.

Each apply_reply case is a journal, its epoch (none or a number), a reply's epoch and answers, and
what ReceiveReply gives: the journal and its epoch after the reply, and the records whose answer
could not be used. The spec's epoch 0 stands for none; a server's epochs start at 1, so no reply
carries 0. The list is the spec's too: none for a reply from a lower epoch, which is ignored
whole, else the misfits on the journal after the reply's epoch is seen (a higher one returns every
record to held first).

Each see_epoch case is a journal, its epoch (none or a number), the epoch a pull carried (from 1),
and what SeeEpoch gives: the journal's epoch and the journal after it. A journal that never heard
an epoch is the spec's 0, so it takes any epoch it sees (the rule agreed for the pull). Its
entries are all held: every reply carries an epoch, so nothing is acknowledged before one is heard.

Cases are random inputs from the explorer's strategy, and every small one, exhaustively.
Each run prints how often the cases show each feature, and refuses to write if one is rare.
"""

import argparse
import itertools
import json
import sys
from collections import Counter
from collections.abc import Callable
from pathlib import Path
from typing import Any

from hypothesis import HealthCheck, Phase, given, settings
from hypothesis import strategies as st

import intake_vectors
import sync
from explore import KIND_NAMES, answers, fits, journals
from sync import Journal, Reply

OUT = Path(__file__).parent.parent.parent / "core/vectors/journal.json"
INTAKE_OUT = OUT.with_name("intake.json")
RANDOM_CASES = 1000
RANDOM_REPLY_CASES = 2000
MIN_PER_FEATURE = 20

ABOUT = (
    "NextBatch and ApplyEpochReply cases from the compiled SyncDecisions spec "
    "(requirements/journal/SyncDecisions.dfy), "
    "written by requirements/oracle/vectors.py; regenerate with ./bin/mise run requirements:oracle-vectors. "
    "An entry is [id, kind, state]: state is held, no_answer, or the answer it was acknowledged with "
    "(holds, applied, refused(<reason>)). expected.ids is NextBatch(journal, limit). NextBatch takes no "
    "epoch: expected.epoch is the case's epoch carried through (null if the journal never heard one), "
    "from DESIGN section 5, A new epoch, not from the spec. "
    "apply_reply cases are ReceiveReply: a reply item is [id, answer or retry_later]; epoch is the "
    "journal's (null if it never heard one, the spec's 0); expected.epoch, expected.journal and "
    "expected.unusable are ReceiveReply(epoch, journal, reply_epoch, reply): its epoch and journal are "
    "ApplyEpochReply's, and its unusable list is [] for a reply from a lower epoch, else UnusableIds on "
    "the journal after SeeEpoch. "
    "see_epoch cases are SeeEpoch: epoch is the journal's (null if it never heard one, the spec's 0; "
    "such a journal holds only held records), seen the epoch a pull carried; expected.epoch and "
    "expected.journal are SeeEpoch(epoch, journal, seen)."
)

type Case = dict[str, Any]

# One answer that fits each kind (REQ-ANSWER-FITS-KIND), so every journal keeps the spec's
# preconditions.
FITTING = {
    "score": "holds",
    "request": "applied",
    "grant": "refused(1)",
    "player": "holds",
    "other": "holds",
    "unknown": "applied",
}


def case(j: Journal, epoch: int | None, limit: int) -> Case:
    # The spec has no epoch; the carried one is DESIGN section 5, "A new epoch".
    return {
        "journal": [list(e) for e in j],
        "epoch": epoch,
        "limit": limit,
        "expected": {"ids": sync.next_batch(j, limit), "epoch": epoch},
    }


def random_cases() -> list[Case]:
    out: dict[str, Case] = {}

    @settings(
        derandomize=True,
        database=None,
        max_examples=RANDOM_CASES * 2,
        deadline=None,
        phases=[Phase.generate],
        suppress_health_check=list(HealthCheck),
    )
    @given(journals(), st.one_of(st.none(), st.integers(1, 5)), st.integers(0, 12))
    def run(j: Journal, epoch: int | None, limit: int) -> None:
        c = case(j, epoch, limit)
        out.setdefault(json.dumps(c), c)

    run()
    if len(out) < RANDOM_CASES:
        sys.exit(f"only {len(out)} distinct random cases; raise max_examples")
    return list(out.values())[:RANDOM_CASES]


def exhaustive_cases() -> list[Case]:
    def entries(kinds: list[str]) -> list[tuple[str, str]]:
        return [(k, s) for k in kinds for s in ("held", FITTING[k], "no_answer")]

    shapes: list[tuple[list[tuple[str, str]], int]] = [
        (list(js), 3) for n in range(3) for js in itertools.product(entries(KIND_NAMES), repeat=n)
    ]
    shapes += [(list(js), 4) for js in itertools.product(entries(["score", "other", "unknown"]), repeat=3)]
    out: list[Case] = []
    for js, max_limit in shapes:
        j = [(i, k, s) for i, (k, s) in enumerate(js, 1)]
        for limit in range(max_limit + 1):
            n = len(out)
            out.append(case(j, None if n % 2 == 0 else n // 2 % 5 + 1, limit))
    return out


def held(c: Case) -> list[tuple[int, str, str]]:
    return [(i, k, s) for i, k, s in c["journal"] if s == "held"]


def kind_sent(kind: str) -> Callable[[Case], bool]:
    return lambda c: any(k == kind for i, k, _ in c["journal"] if i in c["expected"]["ids"])


def score_behind_non_score(c: Case) -> bool:
    j = c["journal"]
    sent = c["expected"]["ids"]
    return any(
        j[a][1] == "score" and j[b][1] != "score" and j[b][0] in sent
        for a in range(len(j))
        for b in range(a + 1, len(j))
        if j[a][2] == "held" and j[b][2] == "held"
    )


def cut_between_groups(c: Case) -> bool:
    others = [e for e in held(c) if e[1] != "score"]
    return bool(others) and len(others) < len(held(c)) and c["limit"] == len(others)


def acknowledged_skipped(c: Case) -> bool:
    j = c["journal"]
    sent = c["expected"]["ids"]
    acked = [a for a, (_, _, s) in enumerate(j) if s not in ("held", "no_answer")]
    room = len(sent) < c["limit"]
    return any(room or any(j[b][0] in sent for b in range(a + 1, len(j))) for a in acked)


FEATURES: dict[str, Callable[[Case], bool]] = {
    "score held back behind a non-score": score_behind_non_score,
    "limit cuts the batch": lambda c: len(c["expected"]["ids"]) < len(held(c)),
    "limit cuts between the non-scores and the scores": cut_between_groups,
    "unknown kind sent": kind_sent("unknown"),
    "grant sent": kind_sent("grant"),
    "player sent": kind_sent("player"),
    "no_answer entry present": lambda c: any(s == "no_answer" for _, _, s in c["journal"]),
    "acknowledged entry skipped": acknowledged_skipped,
    "only scores held": lambda c: bool(held(c)) and all(k == "score" for _, k, _ in held(c)),
    "everything acknowledged, limit > 0": lambda c: bool(c["journal"]) and not held(c) and c["limit"] > 0,
    "limit larger than the number held": lambda c: c["limit"] > len(held(c)),
    "epoch none": lambda c: c["epoch"] is None,
    "epoch some": lambda c: c["epoch"] is not None,
    "empty journal": lambda c: not c["journal"],
    "limit 0": lambda c: c["limit"] == 0,
}


REPLY_ANSWERS = ["holds", "applied", "refused(1)", "retry_later"]


def reply_case(j: Journal, epoch: int | None, reply_epoch: int, reply: Reply) -> Case:
    e = 0 if epoch is None else epoch
    after_epoch, after, unusable = sync.receive_reply(e, j, reply_epoch, reply)
    return {
        "journal": [list(x) for x in j],
        "epoch": epoch,
        "reply_epoch": reply_epoch,
        "reply": [list(r) for r in reply],
        "expected": {"journal": [list(x) for x in after], "epoch": after_epoch, "unusable": unusable},
    }


def random_reply_cases() -> list[Case]:
    out: dict[str, Case] = {}

    @settings(
        derandomize=True,
        database=None,
        max_examples=RANDOM_REPLY_CASES * 2,
        deadline=None,
        phases=[Phase.generate],
        suppress_health_check=list(HealthCheck),
    )
    @given(st.data())
    def run(data: st.DataObject) -> None:
        epoch = data.draw(st.one_of(st.none(), st.integers(1, 4)))
        j = data.draw(journals())
        if epoch is None:
            # A device that never heard an epoch has nothing acknowledged.
            j = [(i, k, "held") for i, k, _ in j]
        known = [i for i, _, _ in j]
        strangers = st.integers(41, 45)
        ids = st.one_of(*[st.sampled_from(known)] * 3, strangers) if known else strangers
        said = st.one_of(st.just("retry_later"), answers)
        reply = data.draw(st.lists(st.tuples(ids, said), max_size=12))
        c = reply_case(j, epoch, data.draw(st.integers(1, 5)), reply)
        out.setdefault(json.dumps(c), c)

    run()
    if len(out) < RANDOM_REPLY_CASES:
        sys.exit(f"only {len(out)} distinct random reply cases; raise max_examples")
    return list(out.values())[:RANDOM_REPLY_CASES]


def exhaustive_reply_cases() -> list[Case]:
    items = [(i, a) for i in (1, 99) for a in REPLY_ANSWERS]
    replies = [list(r) for n in range(3) for r in itertools.product(items, repeat=n)]
    out: list[Case] = []
    for kind in KIND_NAMES:
        for state in ("held", FITTING[kind], "no_answer"):
            epochs = [(2, 1), (2, 2), (2, 3)] + ([(None, 1)] if state == "held" else [])
            for (epoch, reply_epoch), reply in itertools.product(epochs, replies):
                out.append(reply_case([(1, kind, state)], epoch, reply_epoch, reply))
    return out


def higher(c: Case) -> bool:
    return c["epoch"] is not None and c["reply_epoch"] > c["epoch"]


def applied_to(c: Case) -> list[tuple[int, str, str, str]] | None:
    """(id, kind, state the answers meet, state after) for each entry, or None for an ignored reply."""
    e = 0 if c["epoch"] is None else c["epoch"]
    if c["reply_epoch"] < e:
        return None
    after = [s for _, _, s in c["expected"]["journal"]]
    return [
        (i, k, "held" if c["reply_epoch"] > e else s, a) for (i, k, s), a in zip(c["journal"], after, strict=True)
    ]


def said(c: Case, id_: int) -> list[str]:
    return [a for i, a in c["reply"] if i == id_]


def given_answers(c: Case, id_: int) -> list[str]:
    return [a for a in said(c, id_) if a != "retry_later"]


def held_entry(has: Callable[[Case, int, str, str], bool]) -> Callable[[Case], bool]:
    """Some entry the reply could change has `has(case, id, kind, state after)`."""
    return lambda c: any(s == "held" and has(c, i, k, a) for i, k, s, a in applied_to(c) or [])


def named_twice(first_fits: bool, then_fits: bool) -> Callable[[Case], bool]:
    def has(c: Case, i: int, k: str, _: str) -> bool:
        given_ = given_answers(c, i)
        return any(
            fits(k, given_[p]) == first_fits and fits(k, given_[q]) == then_fits
            for p in range(len(given_))
            for q in range(p + 1, len(given_))
        )

    return held_entry(has)


def acknowledged_named(c: Case) -> bool:
    return any(s != "held" and given_answers(c, i) for i, _, s, _ in applied_to(c) or [])


def reset_listed(c: Case) -> bool:
    return higher(c) and any(s != "held" and i in c["expected"]["unusable"] for i, _, s in c["journal"])


REPLY_FEATURES: dict[str, Callable[[Case], bool]] = {
    "fitting answer acknowledges a held record": held_entry(lambda c, i, k, a: a not in ("held", "no_answer")),
    "wrong-kind answer only (no_answer)": held_entry(lambda c, i, k, a: a == "no_answer"),
    "named twice, fitting then wrong-kind": named_twice(True, False),
    "named twice, wrong-kind then fitting": named_twice(False, True),
    "named twice with two different fitting answers": held_entry(
        lambda c, i, k, a: len({x for x in given_answers(c, i) if fits(k, x)}) > 1
    ),
    "retry later only": held_entry(lambda c, i, k, a: bool(said(c, i)) and not given_answers(c, i)),
    "reply names an id the journal lacks": lambda c: bool({i for i, _ in c["reply"]} - {i for i, _, _ in c["journal"]}),
    "reply names an already-acknowledged record": acknowledged_named,
    "unknown kind given applied": held_entry(lambda c, i, k, a: k == "unknown" and "applied" in said(c, i)),
    "unknown kind given holds or refused": held_entry(
        lambda c, i, k, a: k == "unknown" and any(x != "applied" for x in given_answers(c, i))
    ),
    "lower-epoch reply ignored": lambda c: applied_to(c) is None,
    "equal epoch": lambda c: c["epoch"] == c["reply_epoch"],
    "higher epoch resets an acknowledged record": lambda c: higher(c)
    and any(s not in ("held", "no_answer") for _, _, s in c["journal"]),
    "higher epoch resets a no_answer record": lambda c: higher(c) and any(s == "no_answer" for _, _, s in c["journal"]),
    "reset makes a wrong-kind answer listable": reset_listed,
    "never-heard journal takes the first reply": lambda c: c["epoch"] is None,
    "empty reply": lambda c: not c["reply"],
    "unusable list with two or more ids": lambda c: len(c["expected"]["unusable"]) >= 2,
}


RANDOM_SEEN_CASES = 1000


def seen_case(j: Journal, epoch: int | None, seen: int) -> Case:
    e = 0 if epoch is None else epoch
    after_epoch, after = sync.see_epoch(e, j, seen)
    return {
        "journal": [list(x) for x in j],
        "epoch": epoch,
        "seen": seen,
        "expected": {"journal": [list(x) for x in after], "epoch": after_epoch},
    }


def never_heard(j: Journal) -> Journal:
    """A device that never heard an epoch has nothing acknowledged: every reply carries one."""
    return [(i, k, "held") for i, k, _ in j]


def random_seen_cases() -> list[Case]:
    out: dict[str, Case] = {}

    @settings(
        derandomize=True,
        database=None,
        max_examples=RANDOM_SEEN_CASES * 2,
        deadline=None,
        phases=[Phase.generate],
        suppress_health_check=list(HealthCheck),
    )
    @given(journals(), st.one_of(st.none(), st.integers(1, 5)), st.integers(1, 6))
    def run(j: Journal, epoch: int | None, seen: int) -> None:
        c = seen_case(never_heard(j) if epoch is None else j, epoch, seen)
        out.setdefault(json.dumps(c), c)

    run()
    if len(out) < RANDOM_SEEN_CASES:
        sys.exit(f"only {len(out)} distinct random see_epoch cases; raise max_examples")
    return list(out.values())[:RANDOM_SEEN_CASES]


def exhaustive_seen_cases() -> list[Case]:
    """Every journal of up to two entries, of every kind and state, at epoch 2 seeing 1, 2 and 3;
    and every journal of up to two held entries that never heard an epoch, seeing 1 and 2."""
    def entries(states: Callable[[str], list[str]]) -> list[tuple[str, str]]:
        return [(k, s) for k in KIND_NAMES for s in states(k)]

    any_state = entries(lambda k: ["held", FITTING[k], "no_answer"])
    held_only = entries(lambda k: ["held"])
    out: list[Case] = []
    for n in range(3):
        for js in itertools.product(any_state, repeat=n):
            j = [(i, k, s) for i, (k, s) in enumerate(js, 1)]
            out += [seen_case(j, 2, seen) for seen in (1, 2, 3)]
        for js in itertools.product(held_only, repeat=n):
            j = [(i, k, s) for i, (k, s) in enumerate(js, 1)]
            out += [seen_case(j, None, seen) for seen in (1, 2)]
    return out


def seen_higher(c: Case) -> bool:
    return c["seen"] > (0 if c["epoch"] is None else c["epoch"])


def seen_resets(state: Callable[[str], bool]) -> Callable[[Case], bool]:
    return lambda c: seen_higher(c) and c["epoch"] is not None and any(state(s) for _, _, s in c["journal"])


SEEN_FEATURES: dict[str, Callable[[Case], bool]] = {
    "lower epoch seen": lambda c: c["epoch"] is not None and c["seen"] < c["epoch"],
    "lower epoch seen, something acknowledged": lambda c: c["epoch"] is not None
    and c["seen"] < c["epoch"]
    and any(s != "held" for _, _, s in c["journal"]),
    "equal epoch seen": lambda c: c["seen"] == c["epoch"],
    "equal epoch seen, something acknowledged": lambda c: c["seen"] == c["epoch"]
    and any(s != "held" for _, _, s in c["journal"]),
    "higher epoch resets an acknowledged record": seen_resets(lambda s: s not in ("held", "no_answer")),
    "higher epoch resets a no_answer record": seen_resets(lambda s: s == "no_answer"),
    "higher epoch resets a refused record": seen_resets(lambda s: s.startswith("refused")),
    "higher epoch keeps a held record held": seen_resets(lambda s: s == "held"),
    "higher epoch by more than one": lambda c: c["epoch"] is not None and c["seen"] > c["epoch"] + 1,
    "higher epoch, journal with acknowledged and held": lambda c: seen_higher(c)
    and len({s == "held" for _, _, s in c["journal"]}) == 2,
    "never-heard journal takes the epoch": lambda c: c["epoch"] is None,
    "never-heard journal with records takes the epoch": lambda c: c["epoch"] is None and bool(c["journal"]),
    "never-heard journal takes an epoch above 1": lambda c: c["epoch"] is None and c["seen"] > 1,
    "empty journal": lambda c: not c["journal"],
    "three or more records": lambda c: len(c["journal"]) >= 3,
}


def render(cases: list[Case], reply_cases: list[Case], seen_cases: list[Case]) -> str:
    def array(cs: list[Case]) -> str:
        return ",\n".join("    " + json.dumps(c) for c in cs)

    return (
        f'{{\n  "about": {json.dumps(ABOUT)},\n  "next_batch": [\n{array(cases)}\n  ],\n'
        f'  "apply_reply": [\n{array(reply_cases)}\n  ],\n'
        f'  "see_epoch": [\n{array(seen_cases)}\n  ]\n}}\n'
    )


type Features = dict[str, Callable[[Case], bool]]


def counted(name: str, exhaustive: list[Case], drawn: list[Case], features: Features) -> list[str]:
    """Print the case totals and feature counts; return the features fewer than the floor show."""
    cases = exhaustive + drawn
    print(f"{name}: {len(exhaustive)} exhaustive + {len(drawn)} random = {len(cases)} cases")
    counts = Counter({f: sum(1 for c in cases if has(c)) for f, has in features.items()})
    for f, n in counts.items():
        print(f"  {n:5}  {f}")
    return [f for f, n in counts.items() if n < MIN_PER_FEATURE]


def render_intake(cases: list[Case]) -> str:
    body = ",\n".join("    " + json.dumps(c) for c in cases)
    return f'{{\n  "about": {json.dumps(intake_vectors.ABOUT)},\n  "count": {len(cases)},\n  "intake": [\n{body}\n  ]\n}}\n'


def write(path: Path, text: str, check: bool) -> None:
    if check:
        if not path.exists() or path.read_bytes() != text.encode():
            sys.exit(f"{path} is stale: run ./bin/mise run requirements:oracle-vectors")
        print(f"{path} is current")
        return
    path.write_text(text)
    print(f"wrote {path}")


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--check", action="store_true", help="compare with the committed files, write nothing")
    p.add_argument("--out", type=Path, default=OUT)
    p.add_argument("--intake-out", type=Path, default=INTAKE_OUT)
    args = p.parse_args()

    exhaustive, drawn = exhaustive_cases(), random_cases()
    reply_exhaustive, reply_drawn = exhaustive_reply_cases(), random_reply_cases()
    seen_exhaustive, seen_drawn = exhaustive_seen_cases(), random_seen_cases()
    passed_exhaustive = intake_vectors.exhaustive_cases()
    passed_drawn = intake_vectors.random_cases(passed_exhaustive)
    failed_exhaustive, failed_drawn = intake_vectors.failed_cases(passed_exhaustive + passed_drawn)
    intake_exhaustive = passed_exhaustive + failed_exhaustive
    intake_drawn = passed_drawn + failed_drawn
    rare = counted("next_batch", exhaustive, drawn, FEATURES)
    rare += counted("apply_reply", reply_exhaustive, reply_drawn, REPLY_FEATURES)
    rare += counted("see_epoch", seen_exhaustive, seen_drawn, SEEN_FEATURES)
    rare += counted("intake", intake_exhaustive, intake_drawn, intake_vectors.FEATURES)
    if rare:
        sys.exit(f"fewer than {MIN_PER_FEATURE} cases show: {', '.join(rare)}")

    write(
        args.out,
        render(exhaustive + drawn, reply_exhaustive + reply_drawn, seen_exhaustive + seen_drawn),
        args.check,
    )
    write(args.intake_out, render_intake(passed_exhaustive + passed_drawn + failed_exhaustive + failed_drawn), args.check)


if __name__ == "__main__":
    main()
