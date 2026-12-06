"""Writes username-clashes.json: keys whose generated usernames clash at four characters, each
with honest signed `hello` records, for the players endpoint's tests (design section 8.4,
"Confirmation"). Run with `./bin/mise run api:username-clashes`.

The signed records in core/vectors have no two keys whose four-character names clash: there are
about 3 x 10^11 such names. Finding clashes takes millions of keys, so this script walks them
cheaply: key d0 + i has public point (d0 + i)G, and each step adds G once. The curve, the signing
and the self-check are core/vectors' plain-Python ones (boundary-signatures.py, through
signed-records.py), which share nothing with the core; the core only builds each `hello` body and
gives each player's username, as the endpoint's tests use it. Before writing, the self-check must
give every 64-byte Wycheproof case its published result, and every signature here must pass both
that check and the core's.

The file states only facts: for each group of clashing keys, the four-character name they share
and, for each key, its public key and its `hello` records (body and signature). Which player gets
which name is worked out by the tests.
"""

import hashlib
import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

import fortymm_core

CASES = Path("/opt/fortymm-core/cases")
OUT = Path(__file__).parent / "username-clashes.json"

# How many keys to walk. About n^2 / (2 x 3.2 x 10^11) pairs clash, so 5,000,000 gives about 39.
KEYS = 5_000_000
# The tests need at least this many clashing pairs.
FLOOR = 20
# `hello` records per key, so the tests can store a second and third record from a clashing key.
HELLOS = 3
# The environment the records are made for.
ENVIRONMENT = 1
OWN_PLAYER_LABEL = b"fortymm.own-player.v1\x00"

sys.dont_write_bytecode = True
_spec = importlib.util.spec_from_file_location("signed_records", CASES / "signed-records.py")
assert _spec is not None and _spec.loader is not None
signed = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(signed)
curve = signed.curve


def own_player_id(public_key: bytes) -> bytes:
    return hashlib.sha256(OWN_PLAYER_LABEL + public_key).digest()


def main() -> None:
    tried = curve.self_check()
    start = int.from_bytes(hashlib.sha256(b"fortymm username-clashes start").digest()) % curve.N
    point = curve.multiply(start, curve.G)
    # Each key's four-character name, by index, packed with the index so one sort finds clashes:
    # a 40-bit hash of the name above 23 bits of index. Equal hashes are checked by name below.
    assert KEYS < 1 << 23
    packed = []
    for i in range(KEYS):
        assert point is not None
        name = fortymm_core.username(own_player_id(curve.compressed(point)), 4)
        packed.append((hash(name) & ((1 << 40) - 1)) << 23 | i)
        point = curve.add(point, curve.G)
    packed.sort()
    by_hash: dict[int, list[int]] = {}
    for previous, current in zip(packed, packed[1:], strict=False):
        if previous >> 23 == current >> 23:
            group = by_hash.setdefault(current >> 23, [previous & ((1 << 23) - 1)])
            group.append(current & ((1 << 23) - 1))
    del packed

    groups: list[dict[str, Any]] = []
    for indices in by_hash.values():
        by_name: dict[str, list[tuple[int, bytes]]] = {}
        for i in indices:
            d = (start + i) % curve.N
            point = curve.multiply(d, curve.G)
            assert point is not None
            key = curve.compressed(point)
            by_name.setdefault(fortymm_core.username(own_player_id(key), 4), []).append((d, key))
        for name, keys in sorted(by_name.items()):
            if len(keys) < 2:
                continue
            members = []
            for d, key in keys:
                hellos = []
                for n in range(HELLOS):
                    random = hashlib.sha256(b"fortymm username-clashes random" + key + bytes([n]))
                    body = fortymm_core.hello_body(key, ENVIRONMENT, random.digest()[:8])
                    signature = signed.raw(*signed.sign(d, body))
                    signed.checked(key, body, signature, True)
                    assert fortymm_core.verify(key, body, signature)
                    hellos.append({"body": body.hex(), "signature": signature.hex()})
                members.append({"signer": key.hex(), "hellos": hellos})
            groups.append({"four_character_name": name, "keys": members})
    groups.sort(key=lambda group: str(group["four_character_name"]))
    pairs = sum(len(g["keys"]) * (len(g["keys"]) - 1) // 2 for g in groups)
    assert pairs >= FLOOR, f"only {pairs} clashing pairs among {KEYS} keys"

    out = {
        "about": (
            "Groups of keys whose generated usernames clash at four characters, found among "
            f"{KEYS} keys walked one step of the generator point at a time, written by "
            "username_clashes.py. Each key has its public key (`signer`, compressed) and "
            f"{HELLOS} `hello` records it signed for environment {ENVIRONMENT} (body and 64-byte "
            "signature, low s), each signature checked by core/vectors' plain-Python ECDSA, which "
            f"gave all {tried} 64-byte Wycheproof cases their published result first, and by the "
            "core. Which player gets which name is worked out by the tests. Hex is lower case."
        ),
        "keys_walked": KEYS,
        "pairs": pairs,
        "groups": groups,
    }
    OUT.write_text(json.dumps(out, indent=2) + "\n")
    print(
        f"walked {KEYS} keys; found {len(groups)} groups of clashing keys, {pairs} clashing pairs; "
        f"checked against {tried} published cases",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
