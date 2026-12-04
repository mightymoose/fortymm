"""The core's intake decision through its Python module (core/bindings/python), replayed against
core/vectors/intake.json (mounted at /opt/fortymm-core/cases by api:test and verify, never baked
into the image): cases the compiled ServerIntake Dafny spec decided
(requirements/oracle/intake_vectors.py). Every case must give the outcomes the file expects; the
expected outcomes come from the file alone.

`./bin/mise run api:intake-binding-mutants` breaks the binding's conversion in one way at a time
(core/mutants/python-intake/) and requires this replay to catch each in at least 20 cases.
"""

import json
from collections.abc import Sequence
from functools import cache
from pathlib import Path
from typing import Any

import fortymm_core
import pytest
from fortymm_core import Check, Item, Signer
from hypothesis import given
from hypothesis import strategies as st

PATH = Path("/opt/fortymm-core/cases/intake.json")


@cache
def intake_file() -> dict[str, Any]:
    """The case file, read by the two replay tests only, so that without it those two fail and
    the rest of the suite still runs."""
    file: dict[str, Any] = json.loads(PATH.read_text())
    return file


# The case file's small numbers as bytes. An id or signer number n is n in the last eight bytes;
# a signer's key starts 0x02. An account number n is n - 1, so account 1 is the all-zero account:
# a binding that stood an all-zero account in for a signer it could not read would make account
# 1's records wait, and the replay would show it.


def bytes32(n: int) -> bytes:
    return n.to_bytes(32, "big")


def key(n: int) -> bytes:
    return b"\x02" + n.to_bytes(32, "big")


def account(n: int) -> bytes:
    return bytes32(n - 1)


def check(record: list[Any]) -> Check:
    """The record's check. A failed record's kind and names, and an unread signer, are what the
    spec's item carries; intake cannot read them, so they are not passed."""
    _, kind, signer_number, account_number, names, _, how = record
    signer = Signer(key=key(signer_number), account=account(account_number))
    match how:
        case "passed":
            return Check.Passed(kind=kind, signer=signer, names=[account(a) for a in names])
        case "decode":
            return Check.FailedDecode(signer=signer)
        case "decode_unread":
            return Check.FailedDecode(signer=None)
        case "signature":
            return Check.FailedSignature(signer=signer)
    raise ValueError(f"not a check: {how}")


def outcomes(case: dict[str, Any]) -> Sequence[str]:
    items = [Item(id=bytes32(r[0]), held=r[5], check=check(r)) for r in case["parcel"]]
    budget = {key(signer): left for signer, left in case["budget"]}
    return fortymm_core.intake(items, budget, case["parcel_epoch"], case["server_epoch"])


def test_the_case_file_holds_exactly_as_many_cases_as_its_header_says() -> None:
    file = intake_file()
    assert len(file["intake"]) == file["count"] > 0


def test_every_case_gets_the_outcomes_the_spec_gave() -> None:
    cases = intake_file()["intake"]
    differing = [
        (n, got) for n, case in enumerate(cases) if (got := outcomes(case)) != case["expected"]
    ]
    first = (cases[differing[0][0]], differing[0][1]) if differing else None
    assert not differing, f"{len(differing)} cases differ, the first (case, got): {first}"


# Bad input from Python raises ValueError (TypeError for a field a check does not have), never a
# panic: pyo3 turns a Rust panic into PanicException, which is neither.

KEY = key(1)
ACCOUNT = account(2)
SIGNER = Signer(key=KEY, account=ACCOUNT)
STORABLE = Item(
    id=bytes32(1), held=False, check=Check.Passed(kind="score", signer=SIGNER, names=[])
)


def wrong_length(length: int) -> st.SearchStrategy[bytes]:
    return st.binary(max_size=2 * length).filter(lambda b: len(b) != length)


def run(
    budget: dict[bytes, int] | None = None, parcel_epoch: int | None = None, server_epoch: int = 1
) -> Sequence[str]:
    return fortymm_core.intake(
        [STORABLE], {KEY: 1} if budget is None else budget, parcel_epoch, server_epoch
    )


@given(wrong_length(32))
def test_refuses_a_record_id_of_another_length(id: bytes) -> None:
    with pytest.raises(ValueError):
        Item(id=id, held=False, check=Check.FailedDecode(signer=None))


@given(wrong_length(33))
def test_refuses_a_signer_key_of_another_length(bad: bytes) -> None:
    with pytest.raises(ValueError):
        Signer(key=bad, account=ACCOUNT)


def test_refuses_a_signer_key_that_is_not_compressed() -> None:
    with pytest.raises(ValueError):
        Signer(key=b"\x04" + bytes(32), account=ACCOUNT)


@given(wrong_length(32))
def test_refuses_a_signer_account_of_another_length(bad: bytes) -> None:
    with pytest.raises(ValueError):
        Signer(key=KEY, account=bad)


@given(wrong_length(32))
def test_refuses_a_named_account_of_another_length(bad: bytes) -> None:
    with pytest.raises(ValueError):
        Item(
            id=bytes32(1),
            held=False,
            check=Check.Passed(kind="request", signer=SIGNER, names=[ACCOUNT, bad]),
        )


@given(
    st.text().filter(lambda k: k not in ("score", "request", "grant", "player", "other", "unknown"))
)
def test_refuses_a_kind_it_does_not_know(kind: str) -> None:
    with pytest.raises(ValueError):
        Item(id=bytes32(1), held=False, check=Check.Passed(kind=kind, signer=SIGNER, names=[]))  # type: ignore[arg-type]


def test_refuses_a_record_that_failed_decoding_given_a_kind() -> None:
    with pytest.raises(TypeError):
        Check.FailedDecode(signer=SIGNER, kind="request")  # type: ignore[call-arg]


def test_refuses_a_record_that_failed_its_signature_check_given_a_kind() -> None:
    with pytest.raises(TypeError):
        Check.FailedSignature(signer=SIGNER, kind="request")  # type: ignore[call-arg]


@given(wrong_length(33))
def test_refuses_a_budget_key_of_another_length(bad: bytes) -> None:
    with pytest.raises(ValueError):
        run(budget={bad: 1})


@given(st.integers(max_value=-1) | st.integers(min_value=2**32))
def test_refuses_a_budget_out_of_range(left: int) -> None:
    with pytest.raises(ValueError):
        run(budget={KEY: left})


@given(st.integers(max_value=-1) | st.integers(min_value=2**64))
def test_refuses_a_parcel_epoch_out_of_range(epoch: int) -> None:
    with pytest.raises(ValueError):
        run(parcel_epoch=epoch)


@given(st.integers(max_value=-1) | st.integers(min_value=2**64))
def test_refuses_a_server_epoch_out_of_range(epoch: int) -> None:
    with pytest.raises(ValueError):
        run(server_epoch=epoch)


def test_takes_the_largest_budget_and_epochs() -> None:
    assert run(budget={KEY: 2**32 - 1}, parcel_epoch=2**64 - 1, server_epoch=2**64 - 1) == ["store"]


class GrowsTheBudget:
    """A budget number whose conversion adds a key to the budget dict, as Python code may."""

    def __init__(self, budget: dict[bytes, Any]) -> None:
        self.budget = budget

    def __index__(self) -> int:
        self.budget[key(len(self.budget) + 2)] = 1
        return 1


def test_takes_a_budget_whose_numbers_change_it_while_read() -> None:
    budget: dict[bytes, Any] = {}
    budget[KEY] = GrowsTheBudget(budget)
    assert fortymm_core.intake([STORABLE], budget, None, 1) == ["store"]
