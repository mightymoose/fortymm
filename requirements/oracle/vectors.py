"""Write core/vectors/journal.json: NextBatch cases from the compiled SyncDecisions spec, which the
core's Rust test (core/tests/journal_vectors.rs) replays against its `next_batch`.

Each case is a journal of plain `(id, kind, state)` entries (see sync.py), an epoch (none or a
number), a limit, and the batch expected: the ids NextBatch gives and the epoch carried through.
NextBatch takes no epoch. The batch carries the journal's epoch, or none if it has never heard
one, by DESIGN section 5, "A new epoch", not by the spec.

Cases are random journals from the explorer's strategy, and every small journal, exhaustively.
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

import sync
from explore import KIND_NAMES, journals
from sync import Journal

OUT = Path(__file__).parent.parent.parent / "core/vectors/journal.json"
RANDOM_CASES = 1000
MIN_PER_FEATURE = 20

ABOUT = (
    "NextBatch cases from the compiled SyncDecisions spec (requirements/journal/SyncDecisions.dfy), "
    "written by requirements/oracle/vectors.py; regenerate with ./bin/mise run requirements:oracle-vectors. "
    "An entry is [id, kind, state]: state is held, no_answer, or the answer it was acknowledged with "
    "(holds, applied, refused(<reason>)). expected.ids is NextBatch(journal, limit). NextBatch takes no "
    "epoch: expected.epoch is the case's epoch carried through (null if the journal never heard one), "
    "from DESIGN section 5, A new epoch, not from the spec."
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


def render(cases: list[Case]) -> str:
    lines = ",\n".join("    " + json.dumps(c) for c in cases)
    return f'{{\n  "about": {json.dumps(ABOUT)},\n  "next_batch": [\n{lines}\n  ]\n}}\n'


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--check", action="store_true", help="compare with the committed file, write nothing")
    p.add_argument("--out", type=Path, default=OUT)
    args = p.parse_args()

    exhaustive = exhaustive_cases()
    drawn = random_cases()
    cases = exhaustive + drawn
    print(f"{len(exhaustive)} exhaustive + {len(drawn)} random = {len(cases)} cases")
    counts = Counter({name: sum(1 for c in cases if has(c)) for name, has in FEATURES.items()})
    for name, n in counts.items():
        print(f"  {n:5}  {name}")
    rare = [name for name, n in counts.items() if n < MIN_PER_FEATURE]
    if rare:
        sys.exit(f"fewer than {MIN_PER_FEATURE} cases show: {', '.join(rare)}")

    text = render(cases)
    if args.check:
        if not args.out.exists() or args.out.read_text() != text:
            sys.exit(f"{args.out} is stale: run ./bin/mise run requirements:oracle-vectors")
        print(f"{args.out} is current")
        return
    args.out.write_text(text)
    print(f"wrote {args.out}")


if __name__ == "__main__":
    main()
