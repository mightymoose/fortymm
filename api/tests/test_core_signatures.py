"""The core's signature check and record id through its Python module (core/bindings/python),
against the published vectors in core/vectors/published/ (mounted at /opt/fortymm-core/cases by
api:test and verify). Expected answers come from those files; core/FORMAT.md section 5 gives the
rules, and core/tests/signatures.rs checks the same files more widely in Rust.

Bytes of the wrong length must raise ValueError, never a panic (which pyo3 raises as
PanicException, not a ValueError)."""

import hashlib
import json
from pathlib import Path
from typing import Any

import fortymm_core
import pytest
from hypothesis import given
from hypothesis import strategies as st

CASES = Path("/opt/fortymm-core/cases")
WYCHEPROOF = CASES / "published" / "wycheproof" / "ecdsa_secp256r1_sha256_p1363_test.json"
NIST = CASES / "published" / "nist"

# The order of the P-256 group (SEC 2 version 2, section 2.4.2).
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551


def compressed(uncompressed: str) -> bytes:
    point = bytes.fromhex(uncompressed)
    return bytes([2 + (point[64] & 1)]) + point[1:33]


def wycheproof() -> list[dict[str, Any]]:
    """Every case, with its group's key in compressed form."""
    file = json.loads(WYCHEPROOF.read_text())
    return [
        {
            "id": f"tc{test['tcId']}",
            "key": compressed(group["publicKey"]["uncompressed"]),
            "body": bytes.fromhex(test["msg"]),
            "signature": bytes.fromhex(test["sig"]),
            "valid": test["result"] == "valid",
        }
        for group in file["testGroups"]
        for test in group["tests"]
    ]


def high_s(signature: bytes) -> bool:
    return int.from_bytes(signature[32:]) > (N - 1) // 2


def low_s_form(signature: bytes) -> bytes:
    return signature[:32] + (N - int.from_bytes(signature[32:])).to_bytes(32)


CASES_64 = [case for case in wycheproof() if len(case["signature"]) == 64]
GOOD = [case for case in CASES_64 if case["valid"] and not high_s(case["signature"])]
HIGH_S = [case for case in CASES_64 if case["valid"] and high_s(case["signature"])]
INVALID = [case for case in CASES_64 if not case["valid"]]
WRONG_LENGTH = [case for case in wycheproof() if len(case["signature"]) != 64]


def ids(cases: list[dict[str, Any]]) -> list[str]:
    return [case["id"] for case in cases]


def nist() -> list[tuple[str, bytes, bytes]]:
    out = []
    for name in ("SHA256ShortMsg.rsp", "SHA256LongMsg.rsp"):
        length = 0
        message = b""
        for line in (NIST / name).read_text().splitlines():
            line = line.strip()
            if line.startswith("Len = "):
                length = int(line.removeprefix("Len = ")) // 8
            elif line.startswith("Msg = "):
                message = bytes.fromhex(line.removeprefix("Msg = "))[:length]
            elif line.startswith("MD = "):
                out.append((f"{name}-{length}", message, bytes.fromhex(line.removeprefix("MD = "))))
    return out


NIST_CASES = nist()

# Generated, not published: core/vectors/boundary-signatures.json (core/FORMAT.md section 5).
BOUNDARY = json.loads((CASES / "boundary-signatures.json").read_text())["signatures"]


def test_every_set_has_its_cases() -> None:
    """An empty parameter list would make pytest skip a test, not fail it."""
    sizes = {
        "good": len(GOOD),
        "high s": len(HIGH_S),
        "invalid": len(INVALID),
        "wrong length": len(WRONG_LENGTH),
        "boundary": len(BOUNDARY),
        "nist": len(NIST_CASES),
    }
    assert sizes == {
        "good": 103,
        "high s": 70,
        "invalid": 68,
        "wrong length": 21,
        "boundary": 48,
        "nist": 129,
    }


@pytest.mark.parametrize("case", GOOD, ids=ids(GOOD))
def test_a_good_signature_with_its_key_in_compact_form_is_refused(case: dict[str, Any]) -> None:
    key = b"\x05" + case["key"][1:]
    assert fortymm_core.verify(key, case["body"], case["signature"]) is False


@pytest.mark.parametrize("case", BOUNDARY, ids=[case["name"] for case in BOUNDARY])
def test_a_generated_signature_at_the_low_s_limit_verifies(case: dict[str, str]) -> None:
    key, body, signature = (
        bytes.fromhex(case[name]) for name in ("public_key", "body", "low_s_signature")
    )
    assert fortymm_core.verify(key, body, signature) is True


@pytest.mark.parametrize("case", BOUNDARY, ids=[case["name"] for case in BOUNDARY])
def test_a_generated_signature_just_past_the_low_s_limit_is_refused(case: dict[str, str]) -> None:
    key, body, signature = (
        bytes.fromhex(case[name]) for name in ("public_key", "body", "high_s_signature")
    )
    assert fortymm_core.verify(key, body, signature) is False


@pytest.mark.parametrize("case", GOOD, ids=ids(GOOD))
def test_a_published_good_signature_verifies(case: dict[str, Any]) -> None:
    assert fortymm_core.verify(case["key"], case["body"], case["signature"]) is True


@pytest.mark.parametrize("case", HIGH_S, ids=ids(HIGH_S))
def test_a_published_signature_with_a_high_s_is_refused(case: dict[str, Any]) -> None:
    assert fortymm_core.verify(case["key"], case["body"], case["signature"]) is False


@pytest.mark.parametrize("case", HIGH_S, ids=ids(HIGH_S))
def test_the_low_s_form_of_a_published_high_s_signature_verifies(case: dict[str, Any]) -> None:
    signature = low_s_form(case["signature"])
    assert fortymm_core.verify(case["key"], case["body"], signature) is True


@pytest.mark.parametrize("case", INVALID, ids=ids(INVALID))
def test_a_published_invalid_signature_is_refused(case: dict[str, Any]) -> None:
    assert fortymm_core.verify(case["key"], case["body"], case["signature"]) is False


@pytest.mark.parametrize("case", WRONG_LENGTH, ids=ids(WRONG_LENGTH))
def test_a_published_signature_of_the_wrong_length_raises(case: dict[str, Any]) -> None:
    with pytest.raises(ValueError, match="a signature is 64 bytes"):
        fortymm_core.verify(case["key"], case["body"], case["signature"])


@pytest.mark.parametrize("length", [0, 1, 32, 34, 65])
def test_a_key_of_the_wrong_length_raises(length: int) -> None:
    case = GOOD[0]
    with pytest.raises(ValueError, match="a public key is 33 bytes"):
        fortymm_core.verify(bytes([2]) * length, case["body"], case["signature"])


@given(key=st.binary().filter(lambda b: len(b) != 33), body=st.binary(), signature=st.binary())
def test_any_key_not_of_33_bytes_raises(key: bytes, body: bytes, signature: bytes) -> None:
    with pytest.raises(ValueError):
        fortymm_core.verify(key, body, signature)


@given(
    key=st.binary(min_size=33, max_size=33),
    body=st.binary(),
    signature=st.binary().filter(lambda b: len(b) != 64),
)
def test_any_signature_not_of_64_bytes_raises(key: bytes, body: bytes, signature: bytes) -> None:
    with pytest.raises(ValueError, match="a signature is 64 bytes"):
        fortymm_core.verify(key, body, signature)


@given(
    key=st.binary(min_size=33, max_size=33),
    body=st.binary(),
    signature=st.binary(min_size=64, max_size=64),
)
def test_any_bytes_of_the_right_lengths_give_an_answer(
    key: bytes, body: bytes, signature: bytes
) -> None:
    assert isinstance(fortymm_core.verify(key, body, signature), bool)


@given(
    first=st.sampled_from([2, 3]),
    x=st.binary(min_size=32, max_size=32),
    body=st.binary(),
    r=st.integers(1, N - 1),
    s=st.integers(1, (N - 1) // 2),
)
def test_any_compressed_key_reaches_the_curve_and_gives_an_answer(
    first: int, x: bytes, body: bytes, r: int, s: int
) -> None:
    """Random bytes rarely pass the cheap checks: a key starting 0x02 or 0x03, r in range, a low
    s. These always do, so the key is decompressed and the signature checked."""
    signature = r.to_bytes(32) + s.to_bytes(32)
    assert isinstance(fortymm_core.verify(bytes([first]) + x, body, signature), bool)


@pytest.mark.parametrize("case", NIST_CASES, ids=[name for name, _, _ in NIST_CASES])
def test_the_record_id_of_any_bytes_is_their_published_sha_256(
    case: tuple[str, bytes, bytes],
) -> None:
    _, message, digest = case
    assert fortymm_core.record_id(message) == digest


@given(body=st.binary())
def test_the_record_id_of_any_bytes_is_python_s_sha_256(body: bytes) -> None:
    assert fortymm_core.record_id(body) == hashlib.sha256(body).digest()
