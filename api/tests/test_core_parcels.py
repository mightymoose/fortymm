"""The core's parcel byte form through its Python module (core/bindings/python), on the same cases
core/tests/parcels.rs checks: core/vectors/parcels.json, which parcels.py writes with a plain
implementation of its own, and the earlier core's parcels in core/vectors/earlier-core.json (both
mounted at /opt/fortymm-core/cases by api:test and verify). core/FORMAT.md section 6 gives the
format."""

import json
from pathlib import Path
from typing import Any

import fortymm_core
import pytest

CASES = Path("/opt/fortymm-core/cases")
PARCELS = json.loads((CASES / "parcels.json").read_text())
EARLIER = json.loads((CASES / "earlier-core.json").read_text())

# What parcels.json held when these tests were written: a guard against cases going missing.
CASE_COUNT = 491
DAMAGED_COUNT = 296
EARLIER_PARCEL_COUNT = 5

type Records = list[tuple[bytes, bytes]]


def records(case: dict[str, Any]) -> Records:
    return [(bytes.fromhex(r["body"]), bytes.fromhex(r["signature"])) for r in case["records"]]


GOOD = [c for c in PARCELS["cases"] if c["parcel"] is not None]
REFUSED = [c for c in PARCELS["cases"] if c["parcel"] is None]


def standalone(record_hex: str) -> tuple[bytes, bytes]:
    """The earlier core's standalone record, the CBOR array [body, signature], read by hand: an
    array head of two, then two byte strings with heads of one to three bytes."""
    data = bytes.fromhex(record_hex)
    if data[0] != 0x82:
        raise ValueError("not a standalone record")
    at, out = 1, []
    for _ in range(2):
        info = data[at] & 31
        size = {24: 1, 25: 2}.get(info, 0)
        length = info if size == 0 else int.from_bytes(data[at + 1 : at + 1 + size])
        at += 1 + size
        out.append(data[at : at + length])
        at += length
    return out[0], out[1]


def earlier_parcels() -> list[tuple[str, int, Records, bytes]]:
    return [
        (
            p["name"],
            p["environment"],
            [standalone(r) for r in p["records"]],
            bytes.fromhex(p["binary"]),
        )
        for p in EARLIER["parcels"]
    ]


def refuses(environment: int, given: Records) -> bool:
    """Whether pack refuses the parcel for one of its bodies."""
    try:
        fortymm_core.pack(environment, given)
    except ValueError as error:
        return "body" in str(error)
    return False


def damaged(data: bytes) -> bool:
    try:
        fortymm_core.unpack(data)
    except fortymm_core.DamagedParcel:
        return True
    return False


def test_every_case_is_read() -> None:
    assert len(PARCELS["cases"]) == CASE_COUNT


def test_every_damaged_byte_string_is_read() -> None:
    assert len(PARCELS["damaged"]) == DAMAGED_COUNT


def test_every_earlier_parcel_is_read() -> None:
    assert len(earlier_parcels()) == EARLIER_PARCEL_COUNT


def test_every_group_has_at_least_twenty_cases() -> None:
    assert [g for g, n in PARCELS["groups"].items() if n < 20] == []


def test_every_parcel_packs_to_its_bytes() -> None:
    differ = [
        c["name"]
        for c in GOOD
        if fortymm_core.pack(c["environment"], records(c)) != bytes.fromhex(c["parcel"])
    ]
    assert differ == []


def test_every_parcel_unpacks_to_its_environment_and_records_in_order() -> None:
    differ = [
        c["name"]
        for c in GOOD
        if fortymm_core.unpack(bytes.fromhex(c["parcel"])) != (c["environment"], records(c))
    ]
    assert differ == []


def test_every_parcel_round_trips() -> None:
    differ = [
        c["name"]
        for c in GOOD
        if fortymm_core.unpack(fortymm_core.pack(c["environment"], records(c)))
        != (c["environment"], records(c))
    ]
    assert differ == []


def test_pack_refuses_every_parcel_it_must() -> None:
    assert [c["name"] for c in REFUSED if not refuses(c["environment"], records(c))] == []


def test_every_damaged_byte_string_raises_damaged_parcel() -> None:
    differ = [d["name"] for d in PARCELS["damaged"] if not damaged(bytes.fromhex(d["bytes"]))]
    assert differ == []


def test_the_earlier_core_s_parcels_unpack_to_its_records() -> None:
    differ = [
        name
        for name, environment, given, data in earlier_parcels()
        if fortymm_core.unpack(data) != (environment, given)
    ]
    assert differ == []


def test_the_earlier_core_s_records_pack_to_its_bytes() -> None:
    differ = [
        name
        for name, environment, given, data in earlier_parcels()
        if fortymm_core.pack(environment, given) != data
    ]
    assert differ == []


def test_a_damaged_parcel_is_a_value_error() -> None:
    assert issubclass(fortymm_core.DamagedParcel, ValueError)


@pytest.mark.parametrize("length", [0, 63, 65])
def test_a_signature_of_the_wrong_length_raises_value_error(length: int) -> None:
    with pytest.raises(ValueError, match="64 bytes"):
        fortymm_core.pack(2, [(bytes.fromhex(GOOD[30]["records"][0]["body"]), bytes(length))])


@pytest.mark.parametrize("environment", [-1, 2**64])
def test_an_environment_outside_64_bits_raises_overflow_error(environment: int) -> None:
    with pytest.raises(OverflowError):
        fortymm_core.pack(environment, [])
