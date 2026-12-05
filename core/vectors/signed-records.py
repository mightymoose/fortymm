"""Writes signed-records.json: record bodies from records.json, each with a 64-byte signature and
the environment a server checks it in, for tests/record_check.rs and the bindings' tests (FORMAT.md
section 4, "Checking a record"). Run with `./bin/mise run core:generated-vectors`.

A signature that verifies needs a private key, and records.json's signers are made-up keys. So for
each body this script makes a key of its own, writes its public key over the body's signer (33
bytes for 33 bytes, so the body stays in the CBOR profile and decodes as before, with the new
signer), and signs the result. It never asks the core anything. The signing, the curve and the
self-check are boundary-signatures.py's, which shares nothing with the core: Python's own integers,
hashlib, and the curve's published constants. Before writing, that check must give every 64-byte
Wycheproof case its published result, and every signature here must pass or fail it as stated.

Each case states only facts about how it was made: the records.json case its body came from, the
key written over its signer (if one was), what its signature is, and the environment to check it
in. What the core must answer is worked out by the tests from those facts and from records.json.

What a signature is (`signature`):
  good        made by the body's signer over this body, with a low s
  other-key   made by another key over this body
  other-body  made by the body's signer over a different body
  high-s      a good signature with s replaced by n - s
  off-curve   the body's signer has no point on the curve (off-curve-keys.json); made by another
              key over this body
  none        64 bytes that are no signature: the body cannot be signed by its signer, because it
              has none this script could replace
"""

import hashlib
import importlib.util
import json
import sys
from pathlib import Path

HERE = Path(__file__).parent

# Importing the other script must not leave a __pycache__ in core/vectors.
sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("boundary", HERE / "boundary-signatures.py")
assert _spec is not None and _spec.loader is not None
curve = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(curve)

N = curve.N
G = curve.G
LOW_MAX = (N - 1) // 2

# The header's first three keys are small numbers, so the signer is the first `03 58 21` (key 3, a
# 33-byte string) followed by a compressed key's first byte.
SIGNER_HEAD = b"\x03\x58\x21"


def key_pair(label: bytes) -> tuple[int, bytes]:
    d = int.from_bytes(hashlib.sha256(b"fortymm signed-records key " + label).digest()) % N
    assert d != 0
    point = curve.multiply(d, G)
    assert point is not None
    return d, curve.compressed(point)


def point_of(public_key: bytes) -> tuple[int, int]:
    x = int.from_bytes(public_key[1:])
    y_squared = (x * x * x - 3 * x + curve.B) % curve.P
    y = pow(y_squared, (curve.P + 1) // 4, curve.P)
    assert y * y % curve.P == y_squared
    if y & 1 != public_key[0] & 1:
        y = curve.P - y
    return (x, y)


def sign(d: int, body: bytes) -> tuple[int, int]:
    """ECDSA over P-256 and SHA-256, with a nonce derived from the key and the body, low s."""
    z = curve.digest(body)
    k = int.from_bytes(hashlib.sha256(b"fortymm signed-records nonce" + d.to_bytes(32) + body).digest()) % N
    point = curve.multiply(k, G)
    assert point is not None
    r = point[0] % N
    s = pow(k, -1, N) * (z + r * d) % N
    assert r != 0 and s != 0
    return r, (s if s <= LOW_MAX else N - s)


def raw(r: int, s: int) -> bytes:
    return r.to_bytes(32) + s.to_bytes(32)


def signer_at(body: bytes) -> int | None:
    """Where the signer's 33 bytes start, if the body has the head of key 3 followed by a compressed
    key's first byte exactly once."""
    at = [
        i
        for i in range(len(body) - 36 + 1)
        if body[i : i + 3] == SIGNER_HEAD and body[i + 3] in (2, 3)
    ]
    return at[0] + 3 if len(at) == 1 else None


def with_signer(body: bytes, at: int, public_key: bytes) -> bytes:
    out = body[:at] + public_key + body[at + 33 :]
    assert len(out) == len(body)
    return out


def checked(public_key: bytes, body: bytes, signature: bytes, good: bool) -> None:
    """The signature must pass this script's own check exactly when it is stated good, and a good
    one must have a low s."""
    r, s = int.from_bytes(signature[:32]), int.from_bytes(signature[32:])
    try:
        point = point_of(public_key)
    except AssertionError:
        assert not good
        return
    ok = curve.ecdsa_ok(point, body, r, s) and s <= LOW_MAX
    assert ok == good, (public_key.hex(), body.hex())


def main() -> None:
    tried = curve.self_check()
    records = json.loads((HERE / "records.json").read_text())["cases"]
    off_curve = [
        bytes.fromhex(key["public_key"])
        for key in json.loads((HERE / "off-curve-keys.json").read_text())["keys"]
        if not key["on_curve"]
    ]
    other_d, other_key = key_pair(b"another key")
    cases = []

    def add(name: str, source: dict, body: bytes, signature: bytes, made: str, environment: int, signer: bytes | None) -> None:
        cases.append(
            {
                "name": name,
                "source": source["name"],
                "body": body.hex(),
                "signer": None if signer is None else signer.hex(),
                "signature": signature.hex(),
                "made": made,
                "environment": environment,
            }
        )

    previous: tuple[bytes, int] | None = None
    unknown: list[tuple[dict, int, bytes]] = []
    failed: list[tuple[str, int, bytes]] = []
    ordinal = 0
    by_class: dict[str, list[tuple[dict, bytes, int]]] = {}
    for index, source in enumerate(records):
        original = bytes.fromhex(source["body"])
        label = source["name"].encode()
        d, public_key = key_pair(label)
        at = signer_at(original)
        if "reading" in source:
            # The body decodes, so its environment is stated, and its signer is the one in its
            # reading, written once in the header.
            body_environment = source["expected"]["fields"]["2"]
            stated = bytes.fromhex(source["reading"]["signer"])
            assert at is not None and original[at : at + 33] == stated, source["name"]
            body = with_signer(original, at, public_key)
            good = raw(*sign(d, body))
            checked(public_key, body, good, True)
            add(source["name"] + " good", source, body, good, "good", body_environment, public_key)
            # The good signature in four other environments: one above, one below, and two that
            # differ only in a high bit, so that a check reading fewer than 64 bits is caught.
            other_environment = (body_environment + 1) % (1 << 64)
            for how, environment in (
                ("one above", other_environment),
                ("one below", (body_environment - 1) % (1 << 64)),
                ("bit 32 flipped", body_environment ^ (1 << 32)),
                ("bit 63 flipped", body_environment ^ (1 << 63)),
            ):
                add(f"{source['name']} wrong environment, {how}", source, body, good, "good", environment, public_key)
            # Every tenth body also has its signer's first byte changed to one no compressed key
            # has, so that decoding fails at key 3 and the signer is not read.
            if ordinal % 10 == 0:
                first_byte = (0x00, 0x01, 0x04, 0x05)[ordinal // 10 % 4]
                broken = body[:at] + bytes([first_byte]) + body[at + 1 :]
                add(f"{source['name']} signer starting {first_byte:#04x}", source, broken, good, "other-key", body_environment, None)
                cases[-1]["signer_first_byte"] = first_byte
            ordinal += 1
            # Each body also gets one bad signature, of a kind chosen in turn, checked in its own
            # environment and in another.
            turn = index % 4
            bad_body, bad_signer = body, public_key
            if turn == 0:
                made, signature = "other-key", raw(*sign(other_d, body))
            elif turn == 1:
                # This key's signature over the body made with the last source's key in its place:
                # a different body, signed by this body's signer.
                assert previous is not None
                elsewhere = with_signer(previous[0], previous[1], public_key)
                assert elsewhere != body
                made, signature = "other-body", raw(*sign(d, elsewhere))
            elif turn == 2:
                r, s = int.from_bytes(good[:32]), int.from_bytes(good[32:])
                assert curve.ecdsa_ok(point_of(public_key), body, r, N - s)
                made, signature = "high-s", raw(r, N - s)
            else:
                bad_signer = off_curve[index % len(off_curve)]
                bad_body = with_signer(original, at, bad_signer)
                made, signature = "off-curve", raw(*sign(other_d, bad_body))
            checked(bad_signer, bad_body, signature, False)
            add(f"{source['name']} {made}", source, bad_body, signature, made, body_environment, bad_signer)
            add(
                f"{source['name']} {made}, wrong environment",
                source, bad_body, signature, made, other_environment, bad_signer,
            )
            previous = (original, at)
            # An unknown kind whose bad signature keeps its signer, for same-signer cases below.
            if source["reading"]["kind"] == "unknown" and turn != 3:
                unknown.append((source, d, public_key))
            by_class.setdefault(source["reading"]["kind"], []).append((source, original, at))
        else:
            # The body does not decode. Where its signer can be found it is replaced and signed, in
            # turn with a good signature and with another key's; otherwise it gets 64 bytes that
            # are no signature.
            reason = source["expected"]["unreadable"]
            if at is not None:
                body = with_signer(original, at, public_key)
                if index % 2 == 0:
                    signature, made = raw(*sign(d, body)), "good"
                    checked(public_key, body, signature, True)
                else:
                    signature, made = raw(*sign(other_d, body)), "other-key"
                    checked(public_key, body, signature, False)
                add(source["name"] + " " + reason, source, body, signature, made, 1, public_key)
                if reason.split("(")[0] in ("MissingField", "UnexpectedField", "BadField") and int(reason.split("(")[1].rstrip(")")) > 3:
                    failed.append((cases[-1]["name"], d, public_key))
            else:
                signature = hashlib.sha512(original).digest()
                add(source["name"] + " " + reason, source, original, signature, "none", 1, None)

    # Records signed by the same key as an unknown kind: for each of 30 unknown kinds, a request
    # and a record of another known kind, with that key written over their signer and signed by it.
    # They show that a held-back unknown kind holds back its signer's later records whether its own
    # signature was good or bad.
    first = len(cases)
    for k, (leader, d, public_key) in enumerate(unknown[:30]):
        for kind in ("request", "other"):
            source, original, at = by_class[kind][k]
            body = with_signer(original, at, public_key)
            signature = raw(*sign(d, body))
            checked(public_key, body, signature, True)
            add(
                f"{source['name']} signed by the key of {leader['name']}",
                source, body, signature, "good", source["expected"]["fields"]["2"], public_key,
            )
            cases[-1]["key_of"] = leader["name"]
            cases[-1]["leader"] = f"{leader['name']} good"
    # And for each of 30 bodies that fail decoding after their signer, a record of another known
    # kind signed with that signer's key: it shows that the failed record holds back its signer's
    # account.
    for k, (leader_case, d, public_key) in enumerate(failed[:30]):
        source, original, at = by_class["other"][30 + k]
        body = with_signer(original, at, public_key)
        signature = raw(*sign(d, body))
        checked(public_key, body, signature, True)
        add(
            f"{source['name']} signed by the key of {leader_case}",
            source, body, signature, "good", source["expected"]["fields"]["2"], public_key,
        )
        cases[-1]["leader"] = leader_case
    same_signer = cases[first:]
    del cases[first:]

    out = {
        "about": (
            "Record bodies from records.json, each with a key of this script's own written over its "
            "signer where it has one, a 64-byte signature, and the environment a server checks it "
            "in, written by signed-records.py. `made` says what the signature is: good (by the "
            "body's signer over this body, low s), other-key, other-body (by the body's signer over "
            "a different body), high-s (a good signature with s replaced by n - s), off-curve (the "
            "signer has no point; signed by another key), or none (64 bytes that are no "
            "signature). Every signature passed or failed that script's own ECDSA check as stated, "
            f"and the check gave all {tried} 64-byte Wycheproof cases their published result first. "
            "The answers the core must give are worked out by the tests: FORMAT.md section 4, "
            "\"Checking a record\". Each good signature is also checked in four other environments "
            "(one above, one below, bit 32 and bit 63 flipped). A case with `signer_first_byte` has "
            "that byte written over its signer's first. `same_signer` holds good records signed with "
            "the key of another case, named by `leader`: an unknown kind whose bad signature keeps "
            "that signer (also named by `key_of`, its source), or a body that fails decoding after "
            "its signer. "
            "Hex is lower case."
        ),
        "cases": cases,
        "same_signer": same_signer,
    }
    (HERE / "signed-records.json").write_text(json.dumps(out, indent=2) + "\n")
    made: dict[str, int] = {}
    for case in cases:
        made[case["made"]] = made.get(case["made"], 0) + 1
    print(
        f"checked against {tried} published cases; wrote {len(cases)} cases and {len(same_signer)} signed with another case's key: "
        + ", ".join(f"{count} {kind}" for kind, count in sorted(made.items())),
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
