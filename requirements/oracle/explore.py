"""Drive the compiled SyncDecisions spec with Hypothesis and write readable examples of what it
does, so a reviewer can look for outcomes that are wrong and for requirements the spec lacks.

This does not test the spec (Dafny proves it). It shows its behaviour on many inputs. Each example
is tagged with features: shapes of input, plus things worth a second look ("flags"). A small set
of examples that covers every feature is written to build/examples/.

Two scenarios:
  cycle    one sync cycle: an arbitrary journal, NextBatch at a limit, then ApplyReply with an
           arbitrary reply (not only one the server would send).
  session  a device over time. A plan is drawn once (commits of its own records, records taken in
           from other phones, sends, overlapping cycles, replies delivered late, out of order or
           lost, budget refills, a parcel with one record in it twice, a parcel carrying an epoch
           ahead of the server's), then played against a server.

The server (DESIGN-primitives.md, section 7 intake): which records of a parcel are answered
early, told retry_later or stored is the compiled ServerIntake spec. The rest is a STUB, not part
of any spec: each signer key's budget lasts until a refill; a stored request is refused (reason 9)
if a record it depends on is not stored yet, and applied otherwise; everything else is answered
"holds". A record taken in can fail decoding or its signature check until the server is fixed,
which it is for the drain at the end. Signers: "me" (this device) and "b" are keys of one account, "a" is another person's.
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

MISSING_DEPENDENCY = 9
MAX_STEPS = 14  # set from --max-steps

ACCOUNT = {"me": "A", "b": "A", "a": "B", "srv": "S"}  # "srv": the server's key, signing staff actions
SIGNER = {"me": 1, "b": 2, "a": 3, "srv": 9}
ACCOUNT_NO = {s: ord(a) for s, a in ACCOUNT.items()}

# ---------------------------------------------------------------------------------------------
# Strategies

KIND_NAMES = ["score", "request", "grant", "player", "other", "unknown"]
kinds = st.sampled_from(KIND_NAMES)
answers = st.one_of(
    st.sampled_from(["holds", "applied"]), st.integers(0, 3).map(lambda r: f"refused({r})")
)


def fitting(kind: str) -> st.SearchStrategy[str]:
    """Answers the server gives a kind (REQ-ANSWER-FITS-KIND)."""
    refused = st.integers(0, 3).map(lambda r: f"refused({r})")
    if kind == "request":
        return st.one_of(st.just("applied"), refused)
    if kind == "grant":
        return st.one_of(st.just("holds"), refused)
    if kind == "unknown":
        return answers
    return st.just("holds")


def fits(kind: str, a: str) -> bool:
    if kind == "request":
        return a == "applied" or a.startswith("refused")
    if kind == "grant":
        return a == "holds" or a.startswith("refused")
    if kind == "unknown":
        return True
    return a == "holds"


@st.composite
def journals(draw: st.DrawFn, max_size: int = 10) -> Journal:
    ids = draw(st.lists(st.integers(1, 40), unique=True, max_size=max_size))
    out: Journal = []
    for i in ids:
        k = draw(kinds)
        s = draw(st.one_of(st.just("held"), st.just("held"), fitting(k), st.just("no_answer")))
        out.append((i, k, s))
    return out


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
    unusable = sync.unusable_ids(j, reply)
    ex = Example(
        "cycle",
        {"journal": j, "limit": limit, "batch": batch, "reply": reply, "after": after, "unusable": unusable},
    )

    f = ex.features
    hs = held(j)
    kinds_ = kind_of(j)
    f.add(f"held:{min(len(hs), 4)}")
    f.add(f"limit_vs_held:{'<' if limit < len(hs) else '=' if limit == len(hs) else '>'}")
    if len({kinds_[i] for i in hs}) > 1:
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
        fitting = [a for a in acks if fits(kinds_[i], a)]
        if len(fitting) < len(acks):
            f.add("reply:answer_misfits_kind")
            if before[i] == "held":
                f.add("reply:misfit_for_a_held_record" + ("_with_a_fitting_one" if fitting else ""))
                # The design: the first fitting answer wins; with none, acknowledged with no answer.
                if now[i] != (fitting[0] if fitting else "no_answer"):
                    f.add("flag:misfit_handled_against_the_design")
                if i not in unusable:
                    f.add("flag:misfit_not_listed")
        elif i in unusable:
            f.add("flag:listed_without_a_misfit")
        if len(set(acks)) > 1:
            f.add("flag:reply_two_answers_one_id")
        if "retry_later" in given_ and acks:
            f.add("flag:reply_retry_and_answer_one_id")
        if i not in batch and before[i] == "held" and now[i] != "held":
            f.add("flag:acked_though_not_in_batch")
        if before[i] != "held" and acks and acks[0] != before[i]:
            f.add("flag:reply_contradicts_stored_ack")
    for i, k, s in after:
        if s not in ("held", "no_answer") and not fits(k, s):
            f.add("flag:kept_answer_misfits_kind")
    for i in batch:
        if i not in named:
            f.add("flag:batch_member_unanswered")
    if not reply:
        f.add("reply:empty")
    return ex


# ---------------------------------------------------------------------------------------------
# Session: a plan, played under each rule


@dataclass
class Rec:
    kind: str
    signer: str
    deps: list[int]  # for a request: earlier records it depends on
    removal: bool  # for a request: a release, revoke or suspend, which cuts off later records
    names: list[str]  # other accounts a request changes, e.g. the account a staff suspend is for
    fault: str = "passed"  # the check it fails until the server is fixed: "decode", "decode_unread" or "signature"


@dataclass
class Server:
    budget: dict[str, int]
    stored: dict[int, str] = field(default_factory=dict)
    order: list[int] = field(default_factory=list)
    epoch: int = 1
    answered: dict[int, str] = field(default_factory=dict)  # every answer ever given, across epochs
    fixed: bool = False  # the server reads every record: no record fails a check any more

    def restore(self, lost: int) -> list[int]:
        """Restore a backup: the newest `lost` stored records are gone, and the epoch goes up."""
        gone = self.order[len(self.order) - lost :] if lost else []
        for i in gone:
            del self.stored[i]
        self.order = self.order[: len(self.order) - len(gone)]
        self.epoch += 1
        return gone

    def post(self, batch: list[int], recs: dict[int, Rec], f: set[str], epoch: int | None) -> Reply:
        # Which records are stored, held back or answered early: the proven intake decision. The
        # parcel carries the device's epoch, or none if it has never heard one; the spec decides
        # whether it is stale.
        if epoch is not None and epoch != self.epoch:
            f.add("epoch:stale_parcel")
        parcel = [(i, recs[i].kind, SIGNER[recs[i].signer], ACCOUNT_NO[recs[i].signer], {ord(a) for a in recs[i].names}, i in self.stored, "passed" if self.fixed else recs[i].fault) for i in batch]
        outcomes = sync.intake_parcel(parcel, {SIGNER[s]: n for s, n in self.budget.items()}, epoch, self.epoch)
        held_before = set(self.stored)
        reply: Reply = []
        for i, o in zip(batch, outcomes, strict=True):
            r = recs[i]
            if o == "early":
                f.add("server:repeat_gets_stored_answer")
                if i not in held_before:
                    f.add("server:copy_gets_answer_stored_earlier_in_parcel")
                reply.append((i, self.stored[i]))
                continue
            if o == "retry":
                if r.fault != "passed" and not self.fixed:
                    f.add(f"server:failed_{r.fault}")
                elif any(recs[x].fault != "passed" and not self.fixed for x in batch[: batch.index(i)]):
                    f.add("server:held_back_behind_failed_record")
                else:
                    f.add("server:over_budget" if self.budget[r.signer] <= 0 else "server:held_back_by_rule")
                    if self.budget[r.signer] > 0 and ACCOUNT[r.signer] != "A":
                        f.add("server:held_back_another_account")
                reply.append((i, "retry_later"))
                continue
            if r.fault != "passed" and not self.fixed:
                f.add("flag:stored_a_record_that_failed_a_check")
            if self.budget[r.signer] <= 0:
                f.add("flag:stored_over_budget")
            self.budget[r.signer] -= 1
            if r.kind == "request":
                missing = [d for d in r.deps if d not in self.stored]
                a = f"refused({MISSING_DEPENDENCY})" if missing else "applied"
            else:
                a = "holds"
            # A record stored while an earlier removal of its account is not: it lands on the
            # wrong side of the cut.
            for e in recs:
                if e >= i:
                    break
                er = recs[e]
                if er.removal and e not in self.stored and ACCOUNT[r.signer] in {ACCOUNT[er.signer], *er.names}:
                    f.add("flag:stored_before_earlier_removal")
            if i in self.answered and self.answered[i] != a:
                f.add("epoch:answer_changed_after_restore")
            self.answered[i] = a
            self.stored[i] = a
            self.order.append(i)
            reply.append((i, a))
        # A record twice in the parcel: stored at most once, so its budget is spent once, and every
        # copy gets the same answer.
        for i in {i for i in batch if batch.count(i) > 1}:
            if sum(1 for b, o in zip(batch, outcomes, strict=True) if b == i and o == "store") > 1:
                f.add("flag:record_stored_twice_in_parcel")
            if len({a for b, a in reply if b == i}) > 1:
                f.add("flag:copies_answered_differently")
        # A parcel carrying a higher epoch than the server's is stale too: nothing new is stored.
        if epoch is not None and epoch > self.epoch and "store" in outcomes:
            f.add("flag:stored_from_parcel_ahead_of_server")
        return reply


@st.composite
def plans(draw: st.DrawFn) -> dict[str, Any]:
    steps: list[dict[str, Any]] = []
    n = 0
    for _ in range(draw(st.integers(1, MAX_STEPS))):
        action = draw(
            st.sampled_from(["commit", "commit", "intake", "send", "send", "send_copy", "send_ahead", "deliver", "lose", "refill", "restore", "pull", "replay"])
        )
        if action in ("commit", "intake"):
            n += 1
            signer = "me" if action == "commit" else draw(st.sampled_from(["a", "b", "srv"]))
            kind = "request" if signer == "srv" else draw(st.sampled_from(KIND_NAMES[:5]) if action == "commit" else st.sampled_from(["other", "grant", "request", "player"]))
            # A record taken in from a newer app: this device does not know its kind (P5).
            newer = action == "intake" and draw(st.integers(0, 3)) == 0
            # A record taken in that this server cannot yet decode or verify (7, Intake steps 1 and 3).
            fault = draw(st.sampled_from(["passed"] * 5 + ["decode", "decode_unread", "signature"])) if action == "intake" else "passed"
            # A request rests only on earlier requests, grant signatures and player records (6.1).
            earlier = [s["id"] for s in steps if "id" in s and s["kind"] in ("request", "grant", "player")]
            deps = draw(st.lists(st.sampled_from(earlier), unique=True, max_size=2)) if kind == "request" and earlier else []
            removal = kind == "request" and (signer == "srv" or draw(st.booleans()))
            names = [draw(st.sampled_from(["A", "B"]))] if signer == "srv" else []
            steps.append({"do": action, "id": n, "kind": kind, "signer": signer, "deps": deps, "removal": removal, "names": names, "newer": newer, "fault": fault})
        elif action in ("send", "send_ahead"):
            steps.append({"do": action, "limit": draw(st.integers(1, 4))})
        elif action == "send_copy":
            steps.append({"do": action, "limit": draw(st.integers(1, 4)), "which": draw(st.integers(0, 3))})
        elif action in ("deliver", "lose", "replay"):
            steps.append({"do": action, "which": draw(st.integers(0, 3))})
        elif action == "restore":
            steps.append({"do": "restore", "lost": draw(st.integers(0, 3))})
        else:
            steps.append({"do": action})
    budget = {s: draw(st.integers(0, 3)) for s in ("me", "a", "b", "srv")}
    return {"budget": budget, "steps": steps, "drain_limit": draw(st.integers(1, 4))}


def play(plan: dict[str, Any]) -> tuple[dict[str, Any], set[str]]:
    f: set[str] = set()
    j: Journal = []
    recs: dict[int, Rec] = {}
    server = Server(dict(plan["budget"]))
    e = 0  # the highest epoch the device has seen
    in_flight: list[tuple[int, int, Reply]] = []  # cycle, epoch it was answered in, reply
    delivered: list[tuple[int, int, Reply]] = []
    trace: list[str] = []
    cycles = 0

    def deliver(re: int, reply: Reply) -> None:
        nonlocal e, j
        if re < e:
            f.add("epoch:stale_reply_ignored")
        elif re > e and e > 0:
            f.add("epoch:reply_starts_new_epoch")
        e, j = sync.apply_epoch_reply(e, j, re, reply)

    for s in plan["steps"]:
        if s["do"] in ("commit", "intake"):
            recs[s["id"]] = Rec(s["kind"], s["signer"], s["deps"], s["removal"], s["names"], s["fault"])
            j = sync.commit(j, s["id"], "unknown" if s["newer"] else s["kind"])
            if s["newer"]:
                f.add("plan:record_of_a_newer_kind")
        elif s["do"] in ("send", "send_copy", "send_ahead"):
            batch = sync.next_batch(j, s["limit"])
            if not batch:
                continue
            cycles += 1
            parcel_epoch = e or None
            if s["do"] == "send_copy":
                # The same record twice in one parcel, as a faulty or hostile sender might send it.
                batch = [*batch, batch[s["which"] % len(batch)]]
                f.add("net:record_twice_in_parcel")
            elif s["do"] == "send_ahead":
                # A parcel carrying an epoch the server has not reached, as from a device that heard
                # of a server the restore went behind.
                parcel_epoch = server.epoch + 1
                f.add("epoch:parcel_ahead_of_server")
            reply = server.post(batch, recs, f, parcel_epoch)
            in_flight.append((cycles, server.epoch, reply))
            trace.append(f"cycle {cycles} sends {batch} -> epoch {server.epoch} {reply}")
        elif s["do"] == "refill":
            server.budget = dict(plan["budget"])
            trace.append("budgets refill")
        elif s["do"] == "restore":
            gone = server.restore(s["lost"])
            f.add("epoch:server_restored")
            if any(i in gone for i, _, st_ in j if st_ != "held"):
                f.add("epoch:lost_a_record_the_device_had_acked")
            trace.append(f"server restored to epoch {server.epoch}, lost {gone}")
        elif s["do"] == "pull":
            if server.epoch > e > 0:
                f.add("epoch:pull_starts_new_epoch")
            e, j = sync.see_epoch(e, j, server.epoch)
            trace.append(f"pull: epoch {server.epoch}")
        elif s["do"] == "replay" and delivered:
            # A reply delivered a second time, as when two overlapping cycles get the same answers.
            c, re, reply = delivered[s["which"] % len(delivered)]
            before = (e, j)
            deliver(re, reply)
            f.add("net:reply_delivered_again")
            if (e, j) != before and re == before[0]:
                f.add("flag:replay_changed_journal")
            trace.append(f"reply of cycle {c} delivered again")
        elif s["do"] in ("deliver", "lose") and in_flight:
            c, re, reply = in_flight.pop(s["which"] % len(in_flight))
            if s["do"] == "lose":
                f.add("net:reply_lost")
                trace.append(f"reply of cycle {c} lost")
                continue
            deliver(re, reply)
            delivered.append((c, re, reply))
            trace.append(f"reply of cycle {c} delivered, device at epoch {e}")

    # Drain: a pull, then budgets refill for good and the server is fixed; nothing is over budget or
    # fails a check, so nothing is held back.
    e, j = sync.see_epoch(e, j, server.epoch)
    server.budget = {s: 10**9 for s in server.budget}
    server.fixed = True
    for _ in range(len(j) + 1):  # each drain cycle acknowledges at least one record
        batch = sync.next_batch(j, plan["drain_limit"])
        if not batch:
            break
        reply = server.post(batch, recs, f, e or None)
        deliver(server.epoch, reply)
        trace.append(f"drain sends {batch} -> {reply}")
    if held(j):
        f.add("flag:not_drained")
    for i, k, st_ in j:
        if st_ != "held" and server.stored.get(i) != st_:
            f.add("flag:device_answer_differs_from_server")
        if st_ == f"refused({MISSING_DEPENDENCY})":
            f.add("flag:request_refused_missing_dependency")
    f.add(f"cycles:{min(cycles, 3)}")
    return {"trace": trace, "end": j, "server_stored_order": server.order}, f


def session(data: st.DataObject) -> Example:
    plan = data.draw(plans(), "plan")
    result, features = play(plan)
    out: dict[str, Any] = {"plan": plan, "run": result}
    # Plan shapes, so the cover also shows plain cases.
    kinds_ = {s["kind"] for s in plan["steps"] if "kind" in s}
    if {"request", "grant"} & kinds_:
        features.add("plan:has_request_or_grant")
    if any(s["do"] == "intake" for s in plan["steps"]):
        features.add("plan:takes_in_records")
    return Example("session", out, features)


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
    lines = [f"### {e.scenario} {n}", "", "features: " + ", ".join(sorted(e.features)), "", "```"]
    for key, value in e.data.items():
        if key == "plan":
            lines.append(f"budget: {json.dumps(value['budget'])}, drain limit {value['drain_limit']}")
            lines.append("plan:")
            lines += [f"  {k}. {json.dumps(step)}" for k, step in enumerate(value["steps"], 1)]
        elif isinstance(value, dict) and "trace" in value:
            lines.append(f"{key}:")
            lines += [f"  {t}" for t in value["trace"]]
            lines.append(f"  end: {json.dumps(value['end'])}")
            lines.append(f"  server stored: {value['server_stored_order']}")
        else:
            lines.append(f"{key}: {json.dumps(value)}")
    lines += ["```", ""]
    return "\n".join(lines)


def main() -> None:
    p = argparse.ArgumentParser()
    p.add_argument("--examples", type=int, default=1500, help="generated per scenario")
    p.add_argument("--per-feature", type=int, default=2, help="examples kept per feature")
    p.add_argument("--seed", type=int, default=0)
    p.add_argument("--out", type=Path, default=OUT, help="where to write the examples")
    p.add_argument("--max-steps", type=int, default=14, help="most steps in a session plan")
    args = p.parse_args()
    global MAX_STEPS
    MAX_STEPS = args.max_steps

    out = args.out
    out.mkdir(parents=True, exist_ok=True)
    summary = ["# Oracle explorer summary", "", f"seed {args.seed}, {args.examples} per scenario", ""]
    for name, scenario in [("cycle", cycle), ("session", session)]:
        examples = collect(scenario, args.examples, args.seed)
        counts = Counter(f for e in examples for f in e.features)
        chosen = pick(examples, args.per_feature)
        (out / f"{name}.md").write_text(
            f"# {name} examples\n\n" + "\n".join(render(e, n) for n, e in enumerate(chosen, 1))
        )
        summary += [f"## {name}: {len(examples)} generated, {len(chosen)} kept", ""]
        summary += [f"- {f}: {c}" for f, c in sorted(counts.items())] + [""]
        print(f"{name}: {len(examples)} generated, {len(chosen)} kept")
    (out / "summary.md").write_text("\n".join(summary))
    print("\n".join(summary))


if __name__ == "__main__":
    main()
