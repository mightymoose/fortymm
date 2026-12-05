"""The signed records of core/vectors/signed-records.json and core/vectors/records.json (mounted
at /opt/fortymm-core/cases by api:test and verify), the facts each case states, and the check and
intake outcome a plain Python reading of those facts gives (FORMAT.md section 4, "Checking a
record", and requirements/journal/ServerIntake.dfy). No expected answer here comes from the core.
"""

import hashlib
import json
from dataclasses import dataclass
from functools import cache
from pathlib import Path
from typing import Any

from fortymm_core import Check

CASES = Path("/opt/fortymm-core/cases")
FLOOR = 20
ACCOUNT_LABEL = b"fortymm.account.v1\x00"


def sha256(*parts: bytes) -> bytes:
    return hashlib.sha256(b"".join(parts)).digest()


def account_of(key: bytes) -> bytes:
    return sha256(ACCOUNT_LABEL, key)


def mapped_account(player: bytes) -> bytes:
    """The account the tests' map gives a named player."""
    return sha256(b"an account in the test map", player)


@dataclass(frozen=True)
class Case:
    name: str
    body: bytes
    signature: bytes
    environment: int
    signer: bytes | None
    made: str
    # From records.json: the source body's environment, class and named party, or why it does
    # not decode.
    reads: bool
    body_environment: int | None
    # Field 1, the kind number, as records.json states it for a body that decodes.
    kind_number: int | None
    kind: str | None
    names: tuple[str, bytes] | None
    unreadable: str | None
    key_of: str | None
    # The byte written over the signer's first, if one was: no compressed key starts with it.
    signer_first_byte: int | None
    # For a record signed with another case's key, that case.
    leader: str | None


@cache
def signed_file() -> dict[str, Any]:
    file: dict[str, Any] = json.loads((CASES / "signed-records.json").read_text())
    return file


@cache
def sources() -> dict[str, dict[str, Any]]:
    records = json.loads((CASES / "records.json").read_text())["cases"]
    return {case["name"]: case for case in records}


def to_case(raw: dict[str, Any]) -> Case:
    source = sources()[raw["source"]]
    reading = source.get("reading")
    names: tuple[str, bytes] | None = None
    if reading is not None and reading["affects"] is not None:
        ((party, value),) = reading["affects"].items()
        names = (party, bytes.fromhex(value))
    if "names_player" in raw:
        # The named player written over by the generator: the own player of another key.
        names = ("player", bytes.fromhex(raw["names_player"]))
    return Case(
        name=raw["name"],
        body=bytes.fromhex(raw["body"]),
        signature=bytes.fromhex(raw["signature"]),
        environment=raw["environment"],
        signer=None if raw["signer"] is None else bytes.fromhex(raw["signer"]),
        made=raw["made"],
        reads=reading is not None,
        body_environment=None if reading is None else source["expected"]["fields"]["2"],
        kind_number=None if reading is None else source["expected"]["fields"]["1"],
        kind=None if reading is None else reading["kind"],
        names=names,
        unreadable=None if reading is not None else source["expected"]["unreadable"],
        key_of=raw.get("key_of"),
        signer_first_byte=raw.get("signer_first_byte"),
        leader=raw.get("leader"),
    )


@cache
def cases() -> list[Case]:
    return [to_case(raw) for raw in signed_file()["cases"]]


@cache
def same_signer() -> list[Case]:
    return [to_case(raw) for raw in signed_file()["same_signer"]]


@cache
def one_key() -> list[list[Case]]:
    """The records of kinds a server stores that one key signs, three per key, by key."""
    by_key: dict[int, list[Case]] = {}
    for raw in signed_file()["one_key"]:
        by_key.setdefault(raw["one_key"], []).append(to_case(raw))
    return list(by_key.values())


def pairs(list_name: str, field: str) -> list[tuple[Case, Case]]:
    by_pair: dict[int, list[Case]] = {}
    for raw in signed_file()[list_name]:
        by_pair.setdefault(raw[field], []).append(to_case(raw))
    return [(first, second) for first, second in by_pair.values()]


@cache
def unknown_then_later() -> list[tuple[Case, Case]]:
    """A good unknown kind, and a good record of a kind a server stores signed by the same key in
    the same environment."""
    return pairs("unknown_then_later", "unknown_pair")


@cache
def naming_own_player() -> list[tuple[Case, Case]]:
    """A good request or grant signature naming the own player of a key, and a good record of a
    kind a server stores signed by that key in the same environment."""
    return pairs("naming_own_player", "named_pair")


def by_name() -> dict[str, Case]:
    return {case.name: case for case in cases() + same_signer()}


@cache
def full_map() -> dict[bytes, bytes]:
    return {
        case.names[1]: mapped_account(case.names[1])
        for case in cases()
        if case.names is not None and case.names[0] == "player"
    }


# ------------------------------------------------------------------------------------------------
# The plain check.


def reason_key(reason: str) -> int | None:
    name, _, rest = reason.partition("(")
    if name in ("MissingField", "UnexpectedField", "BadField"):
        return int(rest.rstrip(")"))
    return None


def signer_read(reason: str) -> bool:
    """Strict decoding gets past key 3 before the reason it fails for."""
    key = reason_key(reason)
    return key is not None and key > 3


def uint_head(body: bytes, at: int) -> tuple[int, int]:
    """An unsigned integer's head at `at` (major type 0): its value and where the next item
    starts."""
    first = body[at]
    assert first >> 5 == 0, "an unsigned integer"
    info = first & 0x1F
    if info < 24:
        return info, at + 1
    size = {24: 1, 25: 2, 26: 4, 27: 8}[info]
    return int.from_bytes(body[at + 1 : at + 1 + size]), at + 1 + size


def header_at_key_3(body: bytes) -> tuple[int, bytes]:
    """The environment (key 2) and signer (key 3) of a body whose keys 0 to 3 decode: a map head,
    three unsigned keys and values, then key 3 and its 33 bytes."""
    assert body[0] >> 5 == 5, "a map"
    at, environment = 1, 0
    for key in range(3):
        found, at = uint_head(body, at)
        assert found == key
        environment, at = uint_head(body, at)
    found, at = uint_head(body, at)
    assert found == 3
    assert body[at : at + 2] == b"\x58\x21"
    return environment, body[at + 2 : at + 35]


def signer_at_key_3(body: bytes) -> bytes:
    return header_at_key_3(body)[1]


CBOR_TEXT = {
    "Truncated": "the input ends inside a value",
    "TrailingBytes": "bytes follow the value",
    "NotShortest": "an integer or length not in its shortest form",
}


def reason_text(reason: str) -> str:
    """How the core words a decoding reason, written out from records.json's name for it."""
    key = reason_key(reason)
    if key is not None:
        what = {"MissingField": "is missing", "UnexpectedField": "is not allowed here"}
        return f"field {key} " + what.get(reason.partition("(")[0], "is malformed")
    if reason.startswith("Cbor("):
        return "not canonical CBOR: " + CBOR_TEXT[reason[5:-1]]
    return {"TooLarge": "the body is longer than 4096 bytes", "NotARecord": "not a record"}[reason]


def signer_view(key: bytes) -> tuple[bytes, bytes]:
    return (key, account_of(key))


# A check as plain values: ("passed", kind, signer, names) / ("failed-decode", signer or None) /
# ("failed-signature", signer), a signer being (key, account).
type View = tuple[Any, ...]


def expected_check(case: Case, players: dict[bytes, bytes]) -> tuple[View, str | None, list[bytes]]:
    """The check, the failure's text, and the unresolved players, with `players` known."""
    if case.signer_first_byte is not None:
        return ("failed-decode", None), "does not decode: field 3 is malformed", []
    if not case.reads:
        assert case.unreadable is not None
        if not signer_read(case.unreadable):
            return ("failed-decode", None), "does not decode: " + reason_text(case.unreadable), []
        # The environment is checked as soon as the signer is read.
        environment, key = header_at_key_3(case.body)
        failure = (
            "does not decode: " + reason_text(case.unreadable)
            if environment == case.environment
            else f"made for environment {environment}"
        )
        return ("failed-decode", signer_view(key)), failure, []
    assert case.signer is not None
    signer = signer_view(case.signer)
    if case.environment != case.body_environment:
        return ("failed-decode", signer), f"made for environment {case.body_environment}", []
    if case.made != "good":
        return ("failed-signature", signer), "its signature does not verify", []
    names: list[bytes] = []
    unresolved: list[bytes] = []
    if case.names is not None:
        party, value = case.names
        if party == "key":
            names = [account_of(value)]
        elif value in players:
            names = [players[value]]
        else:
            unresolved = [value]
    return ("passed", case.kind, signer, sorted(names)), None, unresolved


def view(check: Check) -> View:
    def signer(s: Any) -> tuple[bytes, bytes] | None:
        return None if s is None else (s.key, s.account)

    if isinstance(check, Check.Passed):
        return ("passed", check.kind, signer(check.signer), sorted(check.names))
    if isinstance(check, Check.FailedDecode):
        return ("failed-decode", signer(check.signer))
    assert isinstance(check, Check.FailedSignature)
    return ("failed-signature", signer(check.signer))


# ------------------------------------------------------------------------------------------------
# End to end: check_record, then intake, against a plain intake fed the plain checks.

GATED = {"request", "grant", "unknown"}
DEPENDED_ON = GATED | {"player"}


@dataclass(frozen=True)
class Plain:
    """An item as ServerIntake.dfy has it."""

    id: bytes
    held: bool
    kind: str  # the kind intake judges it by: unknown for a failed record
    passed: bool
    signer: tuple[bytes, bytes] | None  # (key, account), None when not read
    names: tuple[bytes, ...]


def plain_item(case: Case, held: bool, players: dict[bytes, bytes]) -> Plain:
    check, _, _ = expected_check(case, players)
    passed = check[0] == "passed"
    return Plain(
        id=sha256(case.body),
        held=held,
        kind=check[1] if passed else "unknown",
        passed=passed,
        signer=check[2] if passed else check[1],
        names=tuple(check[3]) if passed else (),
    )


def plain_intake(items: list[Plain], budget: dict[bytes, int], stale: bool) -> list[str]:
    """ServerIntake.dfy's Step, record by record."""
    retried, left = stale, dict(budget)
    waiting: set[bytes] = set()
    stored: set[bytes] = set()
    out = []
    for it in items:
        if it.held or it.id in stored:
            out.append("early")
            continue
        # A record whose signer could not be read failed decoding, so it is judged as unknown and
        # is told "retry later" before its signer would matter.
        key, account = it.signer if it.signer is not None else (b"", b"")
        if (
            stale
            or it.kind == "unknown"
            or (retried and it.kind in GATED)
            or account in waiting
            or left.get(key, 0) == 0
        ):
            retried = retried or it.kind in DEPENDED_ON
            if it.kind in GATED and it.signer is not None:
                waiting.add(account)
                if it.kind != "unknown":
                    waiting.update(it.names)
            out.append("retry")
        else:
            left[key] -= 1
            stored.add(it.id)
            out.append("store")
    return out


def group_of(case: Case) -> list[str]:
    if case.signer_first_byte is not None:
        return ["signer not read", "signer with a bad first byte", "first fault at key 3"]
    if not case.reads:
        assert case.unreadable is not None
        read = signer_read(case.unreadable)
        out = ["signer read" if read else "signer not read"]
        key = reason_key(case.unreadable)
        if key is not None:
            out.append(f"first fault at key {key}" if key <= 3 else "first fault after key 3")
        if read and header_at_key_3(case.body)[0] != case.environment:
            out.append("fails after key 3, another environment")
        if case.unreadable == "TooLarge":
            out.append("over the size limit")
        return out
    if case.environment != case.body_environment:
        assert case.body_environment is not None
        out = ["wrong environment"]
        if case.made != "good":
            out.append("wrong environment, bad signature")
        if case.environment < case.body_environment:
            out.append("wrong environment, below the record's")
        differ = case.environment ^ case.body_environment
        if differ >> 32 and not differ & 0xFFFFFFFF:
            out.append("wrong environment, high bits only")
        return out
    out = [case.made if case.made != "good" else "passes"]
    if case.kind == "unknown":
        out.append("unknown kind, " + ("good" if case.made == "good" else "bad"))
    if case.made == "good" and case.names is not None and case.names[0] == "player":
        out.append("names a player")
    return out
