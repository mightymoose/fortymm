"""Drive the compiled SyncDecisions spec with Hypothesis and write readable examples of what it
does, so a reviewer can look for outcomes that are wrong and for requirements the spec lacks.

This does not test the spec (Dafny proves it). It shows its behaviour on many inputs. Each example
is tagged with features: shapes of input, plus things worth a second look ("flags"). A small set
of examples that covers every feature is written to build/examples/.

Two scenarios:
  cycle    one sync cycle: an arbitrary journal, NextBatch at a limit, then ApplyReply with an
           arbitrary reply (not only one the server would send).
  session  a device over time: commits, overlapping cycles (lock takeover, 5.4), replies delivered
           late, out of order or lost, then a drain on a good network. The server is a STUB, not
           part of the spec: it answers each sent record retry_later or with an answer it then
           keeps for that id (L3). It does not apply the J7 request rule (Kind has no Request).
"""

import argparse
import json
from collections import Counter
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from hypothesis import HealthCheck, Phase, given, seed, settings
from hypothesis import strategies as st

import sync
from sync import Journal, Reply

OUT = Path(__file__).parent.parent / "build/examples"

# ---------------------------------------------------------------------------------------------
# Strategies

kinds = st.sampled_from(["score", "other"])
answers = st.one_of(
    st.sampled_from(["holds", "applied"]), st.integers(0, 3).map(lambda r: f"refused({r})")
)
states = st.one_of(st.just("held"), answers)


@st.composite
def journals(draw: st.DrawFn, max_size: int = 10) -> Journal:
    ids = draw(st.lists(st.integers(1, 40), unique=True, max_size=max_size))
    return [(i, draw(kinds), draw(st.one_of(st.just("held"), st.just("held"), states))) for i in ids]


# ---------------------------------------------------------------------------------------------
# Examples


@dataclass
class Example:
    scenario: str
    data: dict[str, Any]
    features: set[str] = field(default_factory=set)

    def size(self) -> int:
        return len(json.dumps(self.data))


def held(j: Journal) -> list[int]:
    return [i for i, _, s in j if s == "held"]


def kind_of(j: Journal) -> dict[int, str]:
    return {i: k for i, k, _ in j}


def cycle(data: st.DataObject) -> Example:
    j = data.draw(journals(), "journal")
    limit = data.draw(st.integers(0, 6), "limit")
    batch = sync.next_batch(j, limit)
    known = [i for i, _, _ in j]
    # Mostly the batch's ids, sometimes others the journal has, sometimes strangers.
    ids = st.one_of(
        st.sampled_from(batch) if batch else st.nothing(),
        st.sampled_from(known) if known else st.nothing(),
        st.integers(41, 45),
    )
    reply: Reply = data.draw(
        st.lists(st.tuples(ids, st.one_of(st.just("retry_later"), answers)), max_size=8), "reply"
    )
    after = sync.apply_reply(j, reply)
    ex = Example("cycle", {"journal": j, "limit": limit, "batch": batch, "reply": reply, "after": after})

    f = ex.features
    hs = held(j)
    f.add(f"held:{min(len(hs), 4)}")
    f.add(f"limit_vs_held:{'<' if limit < len(hs) else '=' if limit == len(hs) else '>'}")
    if {"score", "other"} <= {kind_of(j)[i] for i in hs}:
        f.add("held:mixed_kinds")
    if limit == 0 and hs:
        f.add("flag:limit_zero_sends_nothing")
    before = {i: s for i, _, s in j}
    now = {i: s for i, _, s in after}
    named: dict[int, list[str]] = {}
    for i, a in reply:
        named.setdefault(i, []).append(a)
    for i, given_ in named.items():
        if i not in before:
            f.add("flag:reply_names_unknown_id")
            continue
        acks = [a for a in given_ if a != "retry_later"]
        if len(set(acks)) > 1:
            f.add("flag:reply_two_answers_one_id")
        if "retry_later" in given_ and acks:
            f.add("flag:reply_retry_and_answer_one_id")
        if i not in batch and before[i] == "held" and now[i] != "held":
            f.add("flag:acked_though_not_in_batch")
        if before[i] != "held" and acks and acks[0] != before[i]:
            f.add("flag:reply_contradicts_stored_ack")
    for i in batch:
        if i not in named:
            f.add("flag:batch_member_unanswered")
    if not reply:
        f.add("reply:empty")
    return ex


@dataclass
class Server:
    """The stub server: a stored answer per id, kept for ever (L3), and the order it stored them."""

    stored: dict[int, str] = field(default_factory=dict)
    order: list[int] = field(default_factory=list)


def session(data: st.DataObject) -> Example:
    j: Journal = data.draw(journals(max_size=4), "start")
    start = j
    next_id = max([i for i, _, _ in j], default=0) + 1
    server = Server({i: s for i, _, s in j if s != "held"})
    in_flight: list[tuple[int, list[int], Reply]] = []
    steps: list[dict[str, Any]] = []
    f: set[str] = set()
    cycles = 0

    def post(batch: list[int], may_retry: bool) -> Reply:
        reply: Reply = []
        for i in batch:
            if i in server.stored:
                f.add("server:repeat_gets_stored_answer")
                reply.append((i, server.stored[i]))
            elif may_retry and data.draw(st.booleans(), f"retry {i}"):
                reply.append((i, "retry_later"))
            else:
                a = data.draw(answers, f"answer {i}")
                server.stored[i] = a
                server.order.append(i)
                reply.append((i, a))
        return reply

    for _ in range(data.draw(st.integers(1, 14), "steps")):
        choices = ["commit", "send"] + (["deliver", "lose"] if in_flight else [])
        action = data.draw(st.sampled_from(choices), "action")
        if action == "commit":
            k = data.draw(kinds, "kind")
            j = sync.commit(j, next_id, k)
            steps.append({"commit": next_id, "kind": k})
            next_id += 1
        elif action == "send":
            limit = data.draw(st.integers(0, 4), "limit")
            batch = sync.next_batch(j, limit)
            if not batch:
                steps.append({"send": [], "limit": limit, "note": "nothing to send"})
                if held(j):
                    f.add("flag:held_but_nothing_sent")
                continue
            if any(i in b for _, b, _ in in_flight for i in batch):
                f.add("overlap:resends_in_flight_record")
            cycles += 1
            reply = post(batch, may_retry=True)
            in_flight.append((cycles, batch, reply))
            steps.append({"send": batch, "limit": limit, "cycle": cycles, "server_reply": reply})
        else:
            pos = data.draw(st.integers(0, len(in_flight) - 1), "which")
            c, batch, reply = in_flight.pop(pos)
            if pos > 0:
                f.add("overlap:reply_out_of_order")
            if action == "lose":
                f.add("net:reply_lost")
                steps.append({"lose_reply_of_cycle": c})
                continue
            before = j
            j = sync.apply_reply(j, reply)
            changed = [a[0] for a, b in zip(before, j, strict=True) if a != b]
            if not changed:
                f.add("deliver:changed_nothing")
            steps.append({"deliver_reply_of_cycle": c, "acknowledged": changed})

    # Drain: a good network and no retry_later. Every held record should end acknowledged.
    drain_limit = data.draw(st.integers(1, 4), "drain limit")
    for _ in range(20):
        batch = sync.next_batch(j, drain_limit)
        if not batch:
            break
        j = sync.apply_reply(j, post(batch, may_retry=False))
        steps.append({"drain_send": batch})
    if held(j):
        f.add("flag:not_drained")

    for i, _, s in j:
        if s != "held" and server.stored.get(i) != s:
            f.add("flag:device_answer_differs_from_server")
    # J7 at the server: the order records were first stored, against journal order (scores apart).
    pos = {i: n for n, (i, _, _) in enumerate(j)}
    kinds_ = kind_of(j)
    others = [i for i in server.order if kinds_.get(i) == "other"]
    if any(pos[a] > pos[b] for a, b in zip(others, others[1:])):
        f.add("flag:server_stored_others_out_of_journal_order")
    scores = [i for i in server.order if kinds_.get(i) == "score"]
    if any(pos[a] > pos[b] for a, b in zip(scores, scores[1:])):
        f.add("flag:server_stored_scores_out_of_journal_order")
    f.add(f"cycles:{min(cycles, 3)}")

    return Example(
        "session",
        {"start": start, "steps": steps, "end": j, "server_stored_order": server.order},
        f,
    )


# ---------------------------------------------------------------------------------------------
# Collect, pick, write


def collect(scenario: Callable[[st.DataObject], Example], n: int, s: int) -> list[Example]:
    out: list[Example] = []

    @settings(
        max_examples=n,
        database=None,
        deadline=None,
        phases=[Phase.generate],
        suppress_health_check=list(HealthCheck),
    )
    @seed(s)
    @given(st.data())
    def run(data: st.DataObject) -> None:
        out.append(scenario(data))

    run()
    return out


def pick(examples: list[Example], per_feature: int) -> list[Example]:
    """Greedy cover: the smallest examples that together show each feature `per_feature` times."""
    need = Counter({f: per_feature for e in examples for f in e.features})
    chosen: list[Example] = []
    unique = {json.dumps(e.data): e for e in examples}.values()
    pool = sorted(unique, key=Example.size)
    while +need and pool:
        # Prefer a combination of features not shown yet, then the smallest example.
        seen = {frozenset(c.features) for c in chosen}
        best = max(
            pool,
            key=lambda e: (
                sum(1 for f in e.features if need[f] > 0),
                frozenset(e.features) not in seen,
            ),
        )
        if not any(need[f] > 0 for f in best.features):
            break
        chosen.append(best)
        pool.remove(best)
        for f in best.features:
            need[f] -= 1
    return chosen


def render(e: Example, n: int) -> str:
    lines = [f"### {e.scenario} {n}", "", "features: " + ", ".join(sorted(e.features)), ""]
    lines.append("```")
    for key, value in e.data.items():
        if key == "steps":
            lines.append("steps:")
            lines += [f"  {n}. {json.dumps(step)}" for n, step in enumerate(value, 1)]
        else:
            lines.append(f"{key}: {json.dumps(value)}")
    lines += ["```", ""]
    return "\n".join(lines)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--examples", type=int, default=1500, help="generated per scenario")
    p.add_argument("--per-feature", type=int, default=2, help="examples kept per feature")
    p.add_argument("--seed", type=int, default=0)
    args = p.parse_args()

    OUT.mkdir(parents=True, exist_ok=True)
    summary = ["# Oracle explorer summary", "", f"seed {args.seed}, {args.examples} per scenario", ""]
    for name, scenario in [("cycle", cycle), ("session", session)]:
        examples = collect(scenario, args.examples, args.seed)
        counts = Counter(f for e in examples for f in e.features)
        chosen = pick(examples, args.per_feature)
        (OUT / f"{name}.md").write_text(
            f"# {name} examples\n\n" + "\n".join(render(e, n) for n, e in enumerate(chosen, 1))
        )
        summary += [f"## {name}: {len(examples)} generated, {len(chosen)} kept", ""]
        summary += [f"- {f}: {c}" for f, c in sorted(counts.items())] + [""]
        print(f"{name}: {len(examples)} generated, {len(chosen)} kept")
    (OUT / "summary.md").write_text("\n".join(summary))
    print("\n".join(summary))


if __name__ == "__main__":
    main()
