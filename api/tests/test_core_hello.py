"""Building the body of a hello record through the core's Python module (core/bindings/python),
against the hello cases in core/vectors/records.json and the keys with no point in
core/vectors/off-curve-keys.json (mounted at /opt/fortymm-core/cases by api:test and verify).
The bodies there were written by the Rust generator from plain CBOR values, and the Rust and wasm
builds check the same ones (core/FORMAT.md section 4, "Building").

Input of the wrong form must raise ValueError, never a panic (which pyo3 raises as
PanicException, not a ValueError)."""

import json
from pathlib import Path
from typing import Any

import fortymm_core
import pytest

CASES = Path("/opt/fortymm-core/cases")


def hello_cases() -> list[dict[str, Any]]:
    """Each hello case: its body and the fields it states, by name."""
    records = json.loads((CASES / "records.json").read_text())["cases"]
    return [
        {
            "name": case["name"],
            "body": bytes.fromhex(case["body"]),
            "environment": case["expected"]["fields"]["2"],
            "signer": bytes.fromhex(case["expected"]["fields"]["3"]),
            "random": bytes.fromhex(case["expected"]["fields"]["4"]),
            "clock": case["expected"]["fields"].get("5"),
        }
        for case in records
        if case["expected"].get("content") == "hello"
    ]


HELLO = hello_cases()
OFF_CURVE = [
    key
    for key in json.loads((CASES / "off-curve-keys.json").read_text())["keys"]
    if not key["on_curve"]
]
NO_CLOCK = [case for case in HELLO if case["clock"] is None]
SAMPLE = HELLO[0]


def names(cases: list[dict[str, Any]]) -> list[str]:
    return [case["name"] for case in cases]


def test_there_are_at_least_20_hello_cases() -> None:
    """An empty parameter list would make pytest skip a test, not fail it."""
    assert len(HELLO) >= 20


def test_there_are_at_least_20_hello_cases_with_no_clock() -> None:
    assert len(NO_CLOCK) >= 20


def test_there_are_at_least_20_keys_with_no_point() -> None:
    assert len(OFF_CURVE) >= 20


@pytest.mark.parametrize("case", HELLO, ids=names(HELLO))
def test_building_from_a_cases_fields_gives_its_bytes(case: dict[str, Any]) -> None:
    built = fortymm_core.hello_body(
        case["signer"], case["environment"], case["random"], case["clock"]
    )
    assert built == case["body"]


@pytest.mark.parametrize("case", NO_CLOCK, ids=names(NO_CLOCK))
def test_leaving_the_clock_out_builds_a_body_with_no_clock(case: dict[str, Any]) -> None:
    built = fortymm_core.hello_body(case["signer"], case["environment"], case["random"])
    assert built == case["body"]


@pytest.mark.parametrize("key", OFF_CURVE, ids=names(OFF_CURVE))
def test_a_signer_with_no_point_is_refused(key: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        fortymm_core.hello_body(bytes.fromhex(key["public_key"]), 1, bytes(8))


@pytest.mark.parametrize("first", [0x00, 0x04, 0x05])
def test_a_signer_with_another_first_byte_is_refused(first: int) -> None:
    with pytest.raises(ValueError):
        fortymm_core.hello_body(bytes([first]) + SAMPLE["signer"][1:], 1, SAMPLE["random"])


@pytest.mark.parametrize("length", [0, 32, 34, 65])
def test_a_signer_of_another_length_is_refused(length: int) -> None:
    with pytest.raises(ValueError):
        fortymm_core.hello_body(b"\x02" * length, 1, SAMPLE["random"])


@pytest.mark.parametrize("length", [7, 9])
def test_a_random_value_of_another_length_is_refused(length: int) -> None:
    with pytest.raises(ValueError):
        fortymm_core.hello_body(SAMPLE["signer"], 1, bytes(length))


@pytest.mark.parametrize("environment", [-1, 2**64])
def test_an_environment_out_of_range_is_refused(environment: int) -> None:
    with pytest.raises(ValueError):
        fortymm_core.hello_body(SAMPLE["signer"], environment, SAMPLE["random"])


@pytest.mark.parametrize("clock", [-1, 2**64])
def test_a_clock_reading_out_of_range_is_refused(clock: int) -> None:
    with pytest.raises(ValueError):
        fortymm_core.hello_body(SAMPLE["signer"], 1, SAMPLE["random"], clock)
