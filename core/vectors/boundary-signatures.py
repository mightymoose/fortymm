"""Writes boundary-signatures.json: P-256 SHA-256 signatures whose s sits exactly at the edges of
the low-s rule, over real record bodies, for tests/signatures.rs (FORMAT.md section 5). Run with
`./bin/mise run core:generated-vectors`.

Wycheproof has one valid signature at s = (n - 1) / 2 and one at s = (n + 1) / 2, and every one of
its messages is 20 bytes or shorter. So these add, for each of the 24 longest bodies in
records.json, a key and a signature with s = (n + 1) / 2, the smallest high s, and another with
s = n - 1, the largest; each signature's low form (n - s) is then (n - 1) / 2, the largest low s,
or 1. A signature for a chosen s is made by choosing the private key to fit: for a nonce k with
R = kG and r = x(R) mod n, the key d = (s k - z) / r mod n signs the body's hash z with s.

Every answer comes from this script alone, which shares nothing with the core: Python's own
integers, hashlib, and the curve's published constants (SEC 2 version 2, section 2.4.2). Before
writing anything, its ECDSA check must give every 64-byte Wycheproof case its published result,
and each signature it makes must pass that check in both forms.
"""

import hashlib
import json
import sys
from pathlib import Path

HERE = Path(__file__).parent
WYCHEPROOF = HERE / "published" / "wycheproof" / "ecdsa_secp256r1_sha256_p1363_test.json"

P = 0xFFFFFFFF00000001000000000000000000000000FFFFFFFFFFFFFFFFFFFFFFFF
N = 0xFFFFFFFF00000000FFFFFFFFFFFFFFFFBCE6FAADA7179E84F3B9CAC2FC632551
B = 0x5AC635D8AA3A93E7B3EBBD55769886BC651D06B0CC53B0F63BCE3C3E27D2604B
G = (
    0x6B17D1F2E12C4247F8BCE6E563A440F277037D812DEB33A0F4A13945D898C296,
    0x4FE342E2FE1A7F9B8EE7EB4A7C0F9E162BCE33576B315ECECBB6406837BF51F5,
)

type Point = tuple[int, int] | None  # None is the point at infinity


def add(p1: Point, p2: Point) -> Point:
    if p1 is None:
        return p2
    if p2 is None:
        return p1
    (x1, y1), (x2, y2) = p1, p2
    if x1 == x2 and (y1 + y2) % P == 0:
        return None
    if p1 == p2:
        slope = (3 * x1 * x1 - 3) * pow(2 * y1, -1, P) % P
    else:
        slope = (y2 - y1) * pow(x2 - x1, -1, P) % P
    x3 = (slope * slope - x1 - x2) % P
    return (x3, (slope * (x1 - x3) - y1) % P)


def multiply(k: int, point: Point) -> Point:
    out: Point = None
    while k:
        if k & 1:
            out = add(out, point)
        point = add(point, point)
        k >>= 1
    return out


def on_curve(point: tuple[int, int]) -> bool:
    x, y = point
    return (y * y - (x * x * x - 3 * x + B)) % P == 0


def digest(body: bytes) -> int:
    return int.from_bytes(hashlib.sha256(body).digest())


def ecdsa_ok(key: tuple[int, int], body: bytes, r: int, s: int) -> bool:
    """ECDSA verification (SEC 1 version 2, section 4.1.4), with no low-s rule."""
    if not (0 < r < N and 0 < s < N) or not on_curve(key):
        return False
    w = pow(s, -1, N)
    point = add(multiply(digest(body) * w % N, G), multiply(r * w % N, key))
    return point is not None and point[0] % N == r


def self_check() -> int:
    """Fails unless the check gives every 64-byte Wycheproof case its published result."""
    tried = 0
    file = json.loads(WYCHEPROOF.read_text())
    for group in file["testGroups"]:
        key = (int(group["publicKey"]["wx"], 16), int(group["publicKey"]["wy"], 16))
        for case in group["tests"]:
            signature = bytes.fromhex(case["sig"])
            if len(signature) != 64:
                continue
            r, s = int.from_bytes(signature[:32]), int.from_bytes(signature[32:])
            ok = ecdsa_ok(key, bytes.fromhex(case["msg"]), r, s)
            assert ok == (case["result"] == "valid"), case["tcId"]
            tried += 1
    return tried


def compressed(point: tuple[int, int]) -> bytes:
    return bytes([2 + (point[1] & 1)]) + point[0].to_bytes(32)


def main() -> None:
    tried = self_check()
    records = json.loads((HERE / "records.json").read_text())["cases"]
    bodies = sorted(
        {bytes.fromhex(case["body"]) for case in records if "reading" in case},
        key=lambda body: (-len(body), body),
    )[:24]
    entries = []
    for index, body in enumerate(bodies):
        z = digest(body)
        k = int.from_bytes(hashlib.sha256(b"fortymm boundary nonce %d" % index).digest()) % N
        point = multiply(k, G)
        assert point is not None
        r = point[0] % N
        for edge, high in (("smallest high s", (N + 1) // 2), ("largest high s", N - 1)):
            d = (high * k - z) * pow(r, -1, N) % N
            assert 0 < d < N
            key = multiply(d, G)
            assert key is not None
            low = N - high
            assert high > (N - 1) // 2 >= low
            assert ecdsa_ok(key, body, r, high) and ecdsa_ok(key, body, r, low)
            entries.append(
                {
                    "name": f"{edge}, body {index} of {len(body)} bytes",
                    "public_key": compressed(key).hex(),
                    "body": body.hex(),
                    "high_s_signature": (r.to_bytes(32) + high.to_bytes(32)).hex(),
                    "low_s_signature": (r.to_bytes(32) + low.to_bytes(32)).hex(),
                }
            )
    out = {
        "about": (
            "P-256 SHA-256 signatures at the edges of the low-s rule over the 24 longest bodies "
            "in records.json, written by boundary-signatures.py. Each high_s_signature has s = "
            "(n + 1) / 2 or n - 1 and must be refused; each low_s_signature is the same signature "
            "with s replaced by n - s and must verify. Both pass that script's own ECDSA check, "
            f"which gave all {tried} 64-byte Wycheproof cases their published result before "
            "writing. Not published vectors: FORMAT.md section 5. Hex is lower case."
        ),
        "signatures": entries,
    }
    (HERE / "boundary-signatures.json").write_text(json.dumps(out, indent=2) + "\n")
    lengths = sorted(len(b) for b in bodies)
    print(
        f"checked against {tried} published cases; wrote {len(entries)} signatures over bodies "
        f"of {lengths[0]} to {lengths[-1]} bytes",
        file=sys.stderr,
    )


if __name__ == "__main__":
    main()
