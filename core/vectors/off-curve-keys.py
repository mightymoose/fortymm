"""Writes off-curve-keys.json: 33-byte compressed P-256 keys whose X coordinate is no point on the
curve, for tests/signatures.rs (FORMAT.md section 5). Run with `./bin/mise run core:generated-vectors`.

Wycheproof publishes only seven such keys, so these add more. Their answer comes from this check
alone, which shares nothing with the core: Python's own integers and the curve's published
constants (SEC 2 version 2, section 2.4.2; FIPS 186-5). An X is on the curve when it is below p
and X^3 - 3X + b is a square mod p (Euler's criterion). Before writing anything the check must
agree with every key Wycheproof publishes, on the curve and off it.
"""

import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).parent
WYCHEPROOF = HERE / "published" / "wycheproof"

P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B


def on_curve(x: int) -> bool:
    """Whether some Y makes (x, Y) a point of P-256."""
    if x >= P:
        return False
    rhs = (x * x * x - 3 * x + B) % P
    return rhs == 0 or pow(rhs, (P - 1) // 2, P) == 1


def self_check() -> int:
    """Fails unless the check agrees with every published key; gives how many it was tried on."""
    tried = 0
    signing = json.loads((WYCHEPROOF / "ecdsa_secp256r1_sha256_p1363_test.json").read_text())
    for group in signing["testGroups"]:
        assert on_curve(int(group["publicKey"]["wx"], 16)), group["publicKey"]["wx"]
        tried += 1
    points = json.loads((WYCHEPROOF / "ecdh_secp256r1_ecpoint_test.json").read_text())
    for group in points["testGroups"]:
        for case in group["tests"]:
            public = bytes.fromhex(case["public"])
            if len(public) == 65 and case["result"] == "valid":
                assert on_curve(int.from_bytes(public[1:33])), case["tcId"]
            elif len(public) == 33:
                expected = case["result"] != "invalid"
                assert on_curve(int.from_bytes(public[1:])) == expected, case["tcId"]
            else:
                continue
            tried += 1
    return tried


def key(prefix: int, x: int) -> str:
    return (bytes([prefix]) + x.to_bytes(32)).hex()


def main() -> None:
    tried = self_check()
    keys = []
    # X values below p with no point: the first 32 of a fixed sequence of hashes.
    counter = 0
    while len(keys) < 32:
        x = int.from_bytes(hashlib.sha256(b"fortymm off-curve key %d" % counter).digest())
        counter += 1
        if x < P and not on_curve(x):
            keys.append({"name": f"no point at x {len(keys)}", "public_key": key(2 + len(keys) % 2, x)})
    # X values of p or more: not a field element at all. The last four are p + k for a k that is
    # on the curve, so a key reader that reduced X mod p would find a point; tests/signatures.rs
    # asks p256 to read each key, which would show that.
    above = [P, P + 1, 2**256 - 1, 2**256 - 2]
    k = 0
    while len(above) < 8:
        if on_curve(k) and P + k < 2**256:
            above.append(P + k)
        k += 1
    for index, x in enumerate(above):
        keys.append({"name": f"x of p or more {index}", "public_key": key(2 + index % 2, x)})
    for entry in keys:
        assert not on_curve(int(entry["public_key"][2:], 16))
        entry["on_curve"] = False
    out = {
        "about": (
            "Compressed P-256 keys with no point on the curve, written by off-curve-keys.py. "
            "Each answer comes from that script's own check (Euler's criterion with Python "
            f"integers), which agreed with all {tried} published Wycheproof keys it was tried on "
            "before writing. Not published vectors: FORMAT.md section 5. Hex is lower case."
        ),
        "keys": keys,
    }
    (HERE / "off-curve-keys.json").write_text(json.dumps(out, indent=2) + "\n")
    print(f"checked against {tried} published keys; wrote {len(keys)} keys", file=sys.stderr)


main()
