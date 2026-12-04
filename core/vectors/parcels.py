"""Writes parcels.json: parcels and the bytes each packs to, and parcels pack must refuse, for
tests/parcels.rs and the binding tests (FORMAT.md section 6). Run with
`./bin/mise run core:generated-vectors`.

Every answer comes from this script alone, which shares nothing with the core: its own reader for
the CBOR profile, its own writer, and a checksum computed as the remainder of a polynomial division
on Python's integers rather than a bit-by-bit register. Before writing anything it must give the
earlier core's four checksums and pack the earlier core's five parcels to their exact bytes.

Each group has at least MIN_CASES cases. Signatures are random: packing never checks them.
"""

import hashlib
import json
import random
import sys
from pathlib import Path

HERE = Path(__file__).parent
MIN_CASES = 20

CONTAINER_VERSION = 1
SHARED_MIN_LENGTH = 8
MAX_BODY_LENGTH = 4096
MAX_DEPTH = 16
SIGNATURE_LENGTH = 64
# x^32 + x^28 + ... + 1: CRC-32C's generator with its top term.
GENERATOR = 0x1_1EDC_6F41


class NotInProfile(Exception):
    pass


# The profile, read plainly ------------------------------------------------------------------


def read(data: bytes) -> object:
    """One value of the profile filling `data`: int, bytes, list, or dict of int keys in order."""
    value, end = read_value(data, 0, 0)
    if end != len(data):
        raise NotInProfile("trailing bytes")
    return value


def read_head(data: bytes, at: int, references: bool = False) -> tuple[int, int, int]:
    """A head in its shortest form. A negative integer is refused unless `references`."""
    if at >= len(data):
        raise NotInProfile("truncated")
    major, info = data[at] >> 5, data[at] & 31
    at += 1
    if major in (3, 6, 7) or (major == 1 and not references):
        raise NotInProfile(f"major type {major}")
    if info < 24:
        return major, info, at
    sizes = {24: 1, 25: 2, 26: 4, 27: 8}
    if info not in sizes:
        raise NotInProfile("indefinite or reserved length")
    size = sizes[info]
    if at + size > len(data):
        raise NotInProfile("truncated")
    argument = int.from_bytes(data[at : at + size], "big")
    smallest = {1: 24, 2: 0x100, 4: 0x1_0000, 8: 0x1_0000_0000}[size]
    if argument < smallest:
        raise NotInProfile("not shortest")
    return major, argument, at + size


def read_value(
    data: bytes, at: int, depth: int, table: list[bytes] | None = None
) -> tuple[object, int]:
    """With a table, a negative integer n stands for table[n]."""
    if depth > MAX_DEPTH:
        raise NotInProfile("too deep")
    major, argument, at = read_head(data, at, table is not None)
    if major == 1:
        assert table is not None
        if argument >= len(table):
            raise NotInProfile("no such table entry")
        return table[argument], at
    if major == 0:
        return argument, at
    if major == 2:
        if at + argument > len(data):
            raise NotInProfile("truncated")
        return data[at : at + argument], at + argument
    if major == 4:
        items = []
        for _ in range(argument):
            item, at = read_value(data, at, depth + 1, table)
            items.append(item)
        return items, at
    # major == 5
    entries: dict[int, object] = {}
    previous = -1
    for _ in range(argument):
        key_major, key, at = read_head(data, at)
        if key_major != 0:
            raise NotInProfile("key not an unsigned integer")
        if key <= previous:
            raise NotInProfile("keys not ascending")
        previous = key
        entries[key], at = read_value(data, at, depth + 1, table)
    return entries, at


# Writing, with references -------------------------------------------------------------------


def head(major: int, argument: int) -> bytes:
    if argument < 24:
        return bytes([major << 5 | argument])
    for info, size in ((24, 1), (25, 2), (26, 4), (27, 8)):
        if argument < 1 << (8 * size):
            return bytes([major << 5 | info]) + argument.to_bytes(size, "big")
    raise ValueError(argument)


def write(value: object, table: dict[bytes, int]) -> bytes:
    if isinstance(value, int):
        return head(0, value)
    if isinstance(value, bytes):
        if value in table:
            return head(1, table[value])
        return head(2, len(value)) + value
    if isinstance(value, list):
        return head(4, len(value)) + b"".join(write(item, table) for item in value)
    assert isinstance(value, dict)
    return head(5, len(value)) + b"".join(
        head(0, key) + write(item, table) for key, item in value.items()
    )


def byte_strings(value: object) -> list[bytes]:
    """Every byte string in `value`, depth first, map values in key order."""
    if isinstance(value, bytes):
        return [value]
    if isinstance(value, list):
        return [found for item in value for found in byte_strings(item)]
    if isinstance(value, dict):
        return [found for item in value.values() for found in byte_strings(item)]
    return []


def checksum(data: bytes) -> int:
    """CRC-32C, most significant bit first, register starting at all ones, result inverted: the
    remainder of (the message followed by 32 zero bits, with its first 32 bits inverted) divided
    by the generator, inverted."""
    n = len(data) * 8
    dividend = (int.from_bytes(data, "big") << 32) ^ (0xFFFF_FFFF << n)
    while dividend.bit_length() > 32:
        dividend ^= GENERATOR << (dividend.bit_length() - 33)
    return dividend ^ 0xFFFF_FFFF


def pack(environment: int, records: list[tuple[bytes, bytes]]) -> bytes | None:
    """The parcel's bytes, or None when pack must refuse it."""
    bodies = []
    for body, signature in records:
        assert len(signature) == SIGNATURE_LENGTH
        if len(body) > MAX_BODY_LENGTH:
            return None
        try:
            value = read(body)
        except NotInProfile:
            return None
        if not isinstance(value, dict):
            return None
        bodies.append(value)
    everything = [s for body in bodies for s in byte_strings(body) if len(s) >= SHARED_MIN_LENGTH]
    shared = [s for s in dict.fromkeys(everything) if everything.count(s) >= 2]
    table = {s: i for i, s in enumerate(shared)}
    out = bytes([CONTAINER_VERSION]) + head(4, 3) + head(0, environment)
    out += head(4, len(shared)) + b"".join(head(2, len(s)) + s for s in shared)
    out += head(4, len(records))
    for body, (_, signature) in zip(bodies, records):
        out += head(4, 2) + write(body, table) + head(2, len(signature)) + signature
    out += checksum(out).to_bytes(4, "big")
    if len(out) > 1 << 20:
        return None
    return out


def unpack(data: bytes) -> tuple[int, list[tuple[bytes, bytes]]] | None:
    """The environment and records, or None for damage."""
    if not 5 <= len(data) <= 1 << 20:
        return None
    if checksum(data[:-4]).to_bytes(4, "big") != data[-4:] or data[0] != CONTAINER_VERSION:
        return None
    try:
        major, count, at = read_head(data[:-4], 1)
        if (major, count) != (4, 3):
            return None
        environment, at = read_value(data[:-4], at, 0)
        table, at = read_value(data[:-4], at, 0)
        if not isinstance(environment, int) or not isinstance(table, list):
            return None
        if not all(isinstance(s, bytes) for s in table):
            return None
        major, count, at = read_head(data[:-4], at)
        if major != 4:
            return None
        records = []
        for _ in range(count):
            major, two, at = read_head(data[:-4], at)
            if (major, two) != (4, 2):
                return None
            value, at = read_value(data[:-4], at, 0, table)
            signature, at = read_value(data[:-4], at, 0)
            if not isinstance(value, dict) or not isinstance(signature, bytes):
                return None
            if len(signature) != SIGNATURE_LENGTH:
                return None
            records.append((write(value, {}), signature))
        if at != len(data) - 4:
            return None
    except NotInProfile:
        return None
    if pack(environment, records) != data:
        return None
    return environment, records


def sealed(container: bytes) -> bytes:
    """A container with the version byte in front and its checksum after."""
    return container + checksum(container).to_bytes(4, "big")


# Checks against the earlier core ------------------------------------------------------------


def standalone(record_hex: str) -> tuple[bytes, bytes]:
    """The earlier core's standalone record, [body, signature], as its two byte strings."""
    pair = read_loose(bytes.fromhex(record_hex))
    return pair[0], pair[1]


def read_loose(data: bytes) -> list[bytes]:
    """An array of byte strings (the standalone record), read without the profile's checks."""
    assert data[0] >> 5 == 4
    count, at, items = data[0] & 31, 1, []
    for _ in range(count):
        _, length, at = read_head(data, at)
        items.append(data[at : at + length])
        at += length
    assert at == len(data)
    return items


def check_against_the_earlier_core() -> None:
    earlier = json.loads((HERE / "earlier-core.json").read_text())
    for case in earlier["checksums"]:
        got = checksum(bytes.fromhex(case["input"]))
        assert f"{got:08x}" == case["checksum"], case
    assert f"{checksum(b'123456789'):08x}" == "05440f15"
    for case in earlier["parcels"]:
        records = [standalone(r) for r in case["records"]]
        assert pack(case["environment"], records) == bytes.fromhex(case["binary"]), case["name"]


# The cases ----------------------------------------------------------------------------------

rng = random.Random(20261204)


def some(n: int) -> bytes:
    return bytes(rng.randrange(256) for _ in range(n))


def signature() -> bytes:
    return some(SIGNATURE_LENGTH)


def key() -> bytes:
    return bytes([rng.choice((2, 3))]) + some(32)


def body(
    kind: int,
    environment: int,
    fields: dict[int, object],
    version: int = 1,
    signer: bytes | None = None,
) -> bytes:
    signer = key() if signer is None else signer
    value: dict[int, object] = {0: version, 1: kind, 2: environment, 3: signer, 4: some(8)}
    value.update(fields)
    return write(dict(sorted(value.items())), {})


def records_json() -> list[dict]:
    return json.loads((HERE / "records.json").read_text())["cases"]


def classify(data: bytes) -> str:
    if len(data) > MAX_BODY_LENGTH:
        return "too-long"
    try:
        value = read(data)
    except NotInProfile:
        return "outside"
    return "map" if isinstance(value, dict) else "not-a-map"


RECORDS = records_json()
# Bodies this build decodes as records, and well-formed maps it does not understand.
UNDERSTOOD = [
    bytes.fromhex(c["body"])
    for c in RECORDS
    if "content" in c["expected"] and c["expected"]["content"] != "other"
]
NOT_UNDERSTOOD = [
    bytes.fromhex(c["body"])
    for c in RECORDS
    if ("unreadable" in c["expected"] or c["expected"].get("content") == "other")
    and classify(bytes.fromhex(c["body"])) == "map"
]
assert all(classify(b) == "map" for b in UNDERSTOOD)
# A signer from a body this build decodes, so a made-up body below is not understood only for the
# reason its comment gives.
REAL_SIGNER = read(UNDERSTOOD[0])[3]


def related(environment: int, count: int) -> list[bytes]:
    """Bodies that share a match id, player ids, a signer and a 7-byte value (too short to be
    stored once), as a match and its records would, so the table has entries."""
    match_id, players, signer, short = some(32), [some(32) for _ in range(3)], key(), some(7)
    out = []
    for _ in range(count):
        fields = {
            8: rng.choice([match_id, [players[0], players[1]], players[2]]),
            9: rng.choice(players),
            10: short,
        }
        value: dict[int, object] = {0: 1, 1: rng.randrange(1, 30), 2: environment, 3: signer, 4: some(8)}
        value.update(fields)
        out.append(write(value, {}))
    return out


def largest(environment: int, shared: bytes = b"") -> bytes:
    """A map body of exactly MAX_BODY_LENGTH bytes, with `shared` in it if given."""
    for pad in range(MAX_BODY_LENGTH, 0, -1):
        fields: dict[int, object] = {8: some(pad)}
        if shared:
            fields[9] = shared
        data = body(5, environment, fields)
        if len(data) == MAX_BODY_LENGTH:
            return data
    raise AssertionError


cases: list[dict] = []


def add(group: str, environment: int, bodies: list[bytes], refused: bool = False) -> None:
    records = [(b, signature()) for b in bodies]
    packed = pack(environment, records)
    assert (packed is None) == refused, (group, len(cases))
    cases.append(
        {
            "name": f"{group}-{sum(1 for c in cases if c['group'] == group)}",
            "group": group,
            "environment": environment,
            "records": [{"body": b.hex(), "signature": s.hex()} for b, s in records],
            "parcel": None if packed is None else packed.hex(),
        }
    )


ENVIRONMENTS = [1, 2, 3]
UNKNOWN_ENVIRONMENTS = [0, 4, 23, 24, 255, 256, 65_535, 65_536, 2**32 - 1, 2**32, 2**64 - 1]


def any_environment() -> int:
    return rng.choice(ENVIRONMENTS + UNKNOWN_ENVIRONMENTS)


def mixed(environment: int, count: int) -> list[bytes]:
    pool = UNDERSTOOD + NOT_UNDERSTOOD
    return [rng.choice(pool) for _ in range(count)]


for i in range(24):
    add("empty", ENVIRONMENTS[i % 3] if i < 12 else UNKNOWN_ENVIRONMENTS[i % len(UNKNOWN_ENVIRONMENTS)], [])
for i in range(24):
    add("one-record", any_environment(), [rng.choice(UNDERSTOOD)])
for i in range(24):
    env = any_environment()
    bodies = mixed(env, rng.randrange(2, 12)) + related(env, rng.randrange(2, 8))
    rng.shuffle(bodies)
    if i % 4 == 0:
        bodies.append(rng.choice(bodies))  # the same record twice
    add("many-records", env, bodies)
for i in range(24):
    env = any_environment()
    shared = some(rng.randrange(8, 1200)) if i % 2 else b""
    bodies = [largest(env, shared)]
    if shared:
        bodies.append(largest(env, shared))  # the shared string is a reference in both
    bodies += mixed(env, i % 3)
    add("largest-body", env, bodies)
for i in range(24):
    add("not-understood", any_environment(), [rng.choice(NOT_UNDERSTOOD) for _ in range(1 + i % 4)])
synthetic_not_understood = [
    body(99, 2, {8: some(32)}, signer=REAL_SIGNER),  # an unknown kind
    body(1, 2, {}, version=2, signer=REAL_SIGNER),  # an unknown format version
    body(3, 2, {}, signer=REAL_SIGNER),  # a match with no fields
    body(1, 2, {7: some(8)}, signer=REAL_SIGNER),  # a reserved key
    body(4, 2, {8: 5, 9: some(3), 10: [], 11: some(2)}, signer=REAL_SIGNER),  # mistyped fields
]
for i in range(24):
    add("not-understood", any_environment(), synthetic_not_understood[i % 5 : i % 5 + 1 + i % 3])
for env in ENVIRONMENTS:
    for i in range(24):
        add(f"environment-{env}", env, mixed(env, i % 4) + related(env, i % 3))
for i in range(24):
    env = UNKNOWN_ENVIRONMENTS[i % len(UNKNOWN_ENVIRONMENTS)]
    add("environment-unknown", env, mixed(env, i % 4) + related(env, i % 3))


# Bodies pack must refuse, each in a parcel among good records.
def refuse(group: str, bad: list[bytes]) -> None:
    assert len(bad) >= MIN_CASES, group
    for data in bad:
        assert classify(data) != "map", (group, data.hex())
        env = any_environment()
        bodies = mixed(env, rng.randrange(0, 4))
        bodies.insert(rng.randrange(len(bodies) + 1), data)
        add(group, env, bodies, refused=True)


good = rng.choice(UNDERSTOOD)
refuse(
    "refused-not-cbor",
    [
        b"",
        b"\x18",
        b"\x19\x01",
        b"\x5a\x00\x00\x01",
        b"\xa1\x00",
        b"\xa2\x00\x00\x01",
        b"\x1c",
        b"\x1d",
        b"\x1e",
        b"\x5c",
        b"\x9d",
        b"\xbe",
        b"\xff",
        b"\x42\x00",
        b"\x82\x00",
        good[:-1],
        good[: len(good) // 2],
        good + b"\x00",
        good + good,
        b"\x00\x00",
        b"\xa0\xa0",
        b"\xbf\x00\x00",  # an indefinite map with no break
    ],
)
refuse(
    "refused-not-a-map",
    [head(0, n) for n in (0, 1, 23, 24, 2**64 - 1)]
    + [head(2, len(b)) + b for b in (b"", some(8), some(33), some(200))]
    + [write(v, {}) for v in ([], [0], [{}], [{0: 1}], [some(32), some(32)])]
    + [write([{0: 1, 1: 1, 2: 2}] * k, {}) for k in range(1, 7)]
    + [head(2, len(good)) + good],
)
refuse(
    "refused-not-shortest",
    [
        b"\xa1\x18\x00\x00",  # key 0 in two bytes
        b"\xa1\x00\x18\x01",
        b"\xa1\x00\x19\x00\x01",
        b"\xa1\x00\x1a\x00\x00\x00\x01",
        b"\xa1\x00\x1b\x00\x00\x00\x00\x00\x00\x00\x01",
        b"\xa1\x00\x19\x00\xff",
        b"\xa1\x00\x1a\x00\x00\xff\xff",
        b"\xa1\x00\x1b\x00\x00\x00\x00\xff\xff\xff\xff",
        b"\xa1\x00\x58\x00",  # an empty byte string with a one-byte length
        b"\xa1\x00\x58\x01\x00",
        b"\xa1\x00\x98\x00",
        b"\xa1\x00\xb8\x00",
        b"\xb8\x01\x00\x00",  # the map's own count in two bytes
        b"\xb9\x00\x01\x00\x00",
        b"\xa1\x19\x00\x08\x00",
        b"\xa1\x00\x81\x18\x05",
        b"\xa1\x00\xa1\x00\x18\x05",
    ]
    + [
        good[:1] + b"\x18" + bytes([k]) + good[2:]
        for k in range(3)  # header key 0 rewritten in two bytes; the body is otherwise as made
    ]
    + [b"\xa1\x00\x59\x00\x02\x00\x00", b"\xa1\x00\x99\x00\x01\x00"],
)
refuse(
    "refused-unsorted-keys",
    [
        b"\xa2\x01\x00\x00\x00",
        b"\xa2\x00\x00\x00\x00",  # a repeated key
        b"\xa2\x05\x00\x04\x00",
        b"\xa3\x00\x00\x02\x00\x01\x00",
        b"\xa2\x18\x20\x00\x17\x00",
        b"\xa1\x00\xa2\x01\x00\x00\x00",  # unsorted inside
        b"\xa1\x00\x81\xa2\x09\x00\x08\x00",
    ]
    + [
        write({k: 0 for k in order}, {})
        for order in ([3, 1], [9, 8], [0, 2, 1], [5, 4, 3], [10, 0], [24, 23], [2, 0], [8, 1])
    ]
    + [
        head(5, 2) + head(0, a) + head(0, 0) + head(0, b) + head(0, 0)
        for a, b in ((100, 99), (1000, 1), (2**32, 2**31), (2**64 - 1, 0), (256, 255))
    ],
)
refuse(
    "refused-indefinite-length",
    [
        b"\xbf\xff",
        b"\xbf\x00\x00\xff",
        b"\xa1\x00\x5f\xff",
        b"\xa1\x00\x5f\x41\x00\xff",
        b"\xa1\x00\x9f\xff",
        b"\xa1\x00\x9f\x00\xff",
        b"\xa1\x00\xbf\xff",
        b"\xa1\x00\x7f\xff",
        b"\xa1\x00\x81\x9f\xff",
        b"\xa1\x00\x81\x5f\xff",
        b"\xbf\x00\x9f\xff\xff",
        b"\xa2\x00\x00\x01\x5f\xff",
        b"\xa1\x00\x1f",
        b"\xa1\x00\x3f",
        b"\xa1\x1f\x00",
    ]
    + [b"\xa1\x08" + b"\x81" * depth + b"\x9f\xff" for depth in range(1, 6)]
    + [b"\xa1\x08" + b"\x81" * depth + b"\x5f\xff" for depth in range(1, 6)],
)
refuse(
    "refused-other-types",
    [
        b"\xa1\x00\x60",  # text
        b"\xa1\x00\x61\x61",
        b"\xa1\x00\xc0\x00",  # a tag
        b"\xa1\x00\xd8\x18\x00",
        b"\xa1\x00\xf4",  # false
        b"\xa1\x00\xf5",
        b"\xa1\x00\xf6",  # null
        b"\xa1\x00\xf7",
        b"\xa1\x00\xf9\x00\x00",  # floats
        b"\xa1\x00\xfa\x00\x00\x00\x00",
        b"\xa1\x00\xfb\x00\x00\x00\x00\x00\x00\x00\x00",
        b"\xa1\x00\xe0",
        b"\xa1\x00\xf8\x20",
        b"\xa1\x60\x00",  # a text key
        b"\xa1\x40\x00",  # a byte-string key
        b"\xa1\x80\x00",
        b"\xa1\xa0\x00",
        b"\xa1\x00\x81\x60",
        b"\xa1\x00\xa1\x00\xf6",
        b"\xa1\x00\x81\x81\xc1\x00",
    ],
)


def with_integer(major: int, argument: int, as_key: bool, wrappers: list[bool]) -> bytes:
    """The body {0: 1, 8: ...} with an integer of `major` type (0 unsigned, 1 negative) inside
    one array or map ({8: ...}) for each of `wrappers` (True for an array), either as a value or
    as the key of a one-entry map. A value sits at depth len(wrappers) + 1; a key's value one
    deeper."""
    integer = head(major, argument)
    inner = head(5, 1) + integer + head(0, 0) if as_key else integer
    for array in wrappers:
        inner = (head(4, 1) if array else head(5, 1) + head(0, 8)) + inner
    return head(5, 2) + head(0, 0) + head(0, 1) + head(0, 8) + inner


# A negative integer as a value at depths 1 to 16 (16 is the deepest the profile allows) and as a
# key at depths 1 to 15. Each is refused for the negative integer alone: the same body with an
# unsigned integer in its place is a map of the profile.
negatives = []
for as_key, depths, arguments in ((False, range(16), (0, 23, 24, 2**64 - 1)), (True, range(15), (0, 2**64 - 1))):
    for depth in depths:
        wrappers = [rng.random() < 0.5 for _ in range(depth)]
        for argument in arguments:
            assert classify(with_integer(0, argument, as_key, wrappers)) == "map"
            negatives.append(with_integer(1, argument, as_key, wrappers))
# A body that is only a negative integer.
negatives += [head(1, 0), head(1, 2**64 - 1)]
refuse("refused-negative-integer", negatives)
refuse(
    "refused-body-too-long",
    # {0: 1, 8: n bytes} with a two-byte length is n + 7 bytes long.
    [write({0: 1, 8: some(MAX_BODY_LENGTH - 7 + extra)}, {}) for extra in range(1, 25)]
    + [body(5, 2, {8: some(MAX_BODY_LENGTH)})],
)

# Parcels for the damage tests: four from each of several groups, each different from every other,
# the smallest with a table first where the group has one, so that every change to every byte of
# each can be tried.
DAMAGE_GROUPS = ("empty", "one-record", "many-records", "not-understood", "environment-2", "environment-unknown")


def has_table(case: dict) -> bool:
    strings = [
        s
        for r in case["records"]
        for s in byte_strings(read(bytes.fromhex(r["body"])))
        if len(s) >= SHARED_MIN_LENGTH
    ]
    return any(strings.count(s) >= 2 for s in strings)


damage: list[str] = []
seen: set[str] = set()
for g in DAMAGE_GROUPS:
    pool = [c for c in cases if c["group"] == g and c["parcel"] and (c["records"] or g == "empty")]
    chosen = 0
    for c in sorted(pool, key=lambda c: (not has_table(c), len(c["parcel"]))):
        if chosen < 4 and c["parcel"] not in seen:
            seen.add(c["parcel"])
            damage.append(c["name"])
            chosen += 1


# Bytes with a good checksum that are still not a parcel. Random damage almost never gets past the
# checksum, so these reach everything behind it.
def assemble(
    environment: bytes,
    table: list[bytes],
    records: list[bytes],
    version: int = CONTAINER_VERSION,
    outer: bytes = head(4, 3),
    table_head: bytes | None = None,
    records_head: bytes | None = None,
    extra: bytes = b"",
) -> bytes:
    """A container from encoded parts, sealed with its checksum."""
    return sealed(
        bytes([version])
        + outer
        + environment
        + (head(4, len(table)) if table_head is None else table_head)
        + b"".join(table)
        + (head(4, len(records)) if records_head is None else records_head)
        + b"".join(records)
        + extra
    )


def item(body_bytes: bytes, sig: bytes) -> bytes:
    return head(4, 2) + body_bytes + head(2, len(sig)) + sig


def parts(case: dict) -> tuple[bytes, list[bytes], list[tuple[dict, bytes]], dict[bytes, int]]:
    """A good case taken apart: its environment, table entries, bodies and signatures, and the
    table as `write` takes it."""
    records = [(bytes.fromhex(r["body"]), bytes.fromhex(r["signature"])) for r in case["records"]]
    bodies = [read(b) for b, _ in records]
    everything = [s for b in bodies for s in byte_strings(b) if len(s) >= SHARED_MIN_LENGTH]
    shared = [s for s in dict.fromkeys(everything) if everything.count(s) >= 2]
    table = {s: i for i, s in enumerate(shared)}
    return (
        head(0, case["environment"]),
        [head(2, len(s)) + s for s in shared],
        [(b, s) for b, (_, s) in zip(bodies, records)],
        table,
    )


def items(records: list[tuple[dict, bytes]], table: dict[bytes, int]) -> list[bytes]:
    return [item(write(b, table), s) for b, s in records]


damaged: list[dict] = []


def damaged_case(what: str, data: bytes) -> None:
    damaged.append({"name": f"{what}-{sum(1 for d in damaged if d['what'] == what)}", "what": what, "bytes": data.hex()})


with_table = [c for c in cases if c["parcel"] and c["group"] == "many-records"][:6]
plain = [c for c in cases if c["parcel"] and c["group"] == "one-record"][:3]
for case in with_table + plain:
    env, table, records, index = parts(case)
    good_items = items(records, index)
    parcel = bytes.fromhex(case["parcel"])
    assert assemble(env, table, good_items) == parcel
    for version in (0, 2, 255):
        damaged_case("container-version", sealed(bytes([version]) + parcel[1:-4]))
    damaged_case("container-of-two", assemble(env, table, good_items, outer=head(4, 2)))
    damaged_case("container-of-four", assemble(env, table, good_items, outer=head(4, 4), extra=head(0, 0)))
    damaged_case("environment-as-bytes", assemble(head(2, 1) + b"\x02", table, good_items))
    damaged_case("environment-negative", assemble(head(1, 0), table, good_items))
    damaged_case("unused-table-entry", assemble(env, table + [head(2, 8) + some(8)], good_items))
    damaged_case("table-count-not-shortest", assemble(env, table, good_items, table_head=b"\x98" + bytes([len(table)])))
    damaged_case("records-count-not-shortest", assemble(env, table, good_items, records_head=b"\x98" + bytes([len(good_items)])))
    damaged_case("records-count-one-more", assemble(env, table, good_items, records_head=head(4, len(good_items) + 1)))
    damaged_case("records-count-one-less", assemble(env, table, good_items, records_head=head(4, len(good_items) - 1)))
    for extra in (b"\x00", head(0, 5), head(2, 0), head(4, 0), good_items[-1]):
        damaged_case("trailing-bytes", assemble(env, table, good_items, extra=extra))
    damaged_case("two-parcels", sealed(parcel[:-4] + parcel[1:-4]))
    body0, sig0 = records[0]
    for length in (0, 63, 65):
        damaged_case("signature-length", assemble(env, table, [item(write(body0, index), some(length))] + good_items[1:]))
    damaged_case("record-of-three", assemble(env, table, [head(4, 3) + write(body0, index) + head(2, 64) + sig0 + head(0, 0)] + good_items[1:]))
    damaged_case("record-of-one", assemble(env, table, [head(4, 1) + write(body0, index)] + good_items[1:]))
    damaged_case("body-as-byte-string", assemble(env, table, [item(head(2, len(write(body0, {}))) + write(body0, {}), sig0)] + good_items[1:]))
    damaged_case("body-not-a-map", assemble(env, table, [item(head(0, 5), sig0)] + good_items[1:]))
    damaged_case("body-an-array", assemble(env, table, [item(write([body0], index), sig0)] + good_items[1:]))
    damaged_case("reference-past-the-table", assemble(env, table, [item(write({0: 1, 8: b"x"}, {})[:-2] + head(1, len(table)), sig0)] + good_items[1:]))
    damaged_case("reference-as-key", assemble(env, table, [item(head(5, 1) + head(1, 0) + head(0, 0), sig0)] + good_items[1:]))
    damaged_case("body-keys-unsorted", assemble(env, table, [item(head(5, 2) + head(0, 1) + head(0, 0) + head(0, 0) + head(0, 0), sig0)] + good_items[1:]))
    if table:
        # Every reference written out in full: the strings are still in the table.
        damaged_case("reference-left-out", assemble(env, table, items(records, {})))
        if len(table) >= 2:
            swapped = {s: (1 - i if i < 2 else i) for s, i in index.items()}
            damaged_case("table-out-of-order", assemble(env, [table[1], table[0]] + table[2:], items(records, swapped)))
    else:
        # A string written once as a reference to a table entry of its own.
        strings = [s for s in byte_strings(body0) if len(s) >= SHARED_MIN_LENGTH]
        damaged_case("table-entry-used-once", assemble(env, [head(2, len(strings[0])) + strings[0]], [item(write(body0, {strings[0]: 0}), sig0)] + good_items[1:]))
    short = some(7)
    damaged_case("short-string-in-table", assemble(env, table + [head(2, 7) + short], good_items + [item(write({0: 1, 8: short, 9: short}, {short: len(table)}), sig0)]))
# A body rebuilt past the largest body by its references, and one rebuilt to exactly it.
for size in (4000, 3000, 2100):
    big = some(size)
    damaged_case("body-rebuilt-too-long", assemble(head(0, 2), [head(2, size) + big], [item(write({0: 1, 8: big, 9: big}, {big: 0}), signature()), item(write({0: 1, 8: big}, {big: 0}), signature())]))
for raw in (b"", b"\x01", b"\x01\x00\x00\x00", sealed(b"\x01"), sealed(b"\x01\x83"), sealed(b"\x01\x83\x02\x80"), sealed(b"\x02\x83\x02\x80\x80"), sealed(b"\x01\x83\x02\x80\x80\x00")):
    damaged_case("too-short-or-cut", raw)


def main() -> None:
    check_against_the_earlier_core()
    groups: dict[str, int] = {}
    for case in cases:
        groups[case["group"]] = groups.get(case["group"], 0) + 1
    short = {g: n for g, n in groups.items() if n < MIN_CASES}
    if short:
        sys.exit(f"groups with fewer than {MIN_CASES} cases: {short}")
    for case in cases:
        if case["parcel"]:
            records = [(bytes.fromhex(r["body"]), bytes.fromhex(r["signature"])) for r in case["records"]]
            assert unpack(bytes.fromhex(case["parcel"])) == (case["environment"], records), case["name"]
    for case in damaged:
        assert unpack(bytes.fromhex(case["bytes"])) is None, case["name"]
    if len(damaged) < MIN_CASES:
        sys.exit(f"only {len(damaged)} damaged cases")
    out = {
        "about": "Parcels and their bytes (`parcel` is null when pack must refuse the parcel), "
        "written by parcels.py from its own reader, writer and checksum; FORMAT.md section 6. "
        "`damage` names the parcels the damage tests change. `damaged` holds bytes that are not "
        "a parcel although most end in a good checksum. Hex is lower case.",
        "groups": groups,
        "damage": damage,
        "cases": cases,
        "damaged": damaged,
    }
    text = json.dumps(out, indent=1) + "\n"
    (HERE / "parcels.json").write_text(text)
    digest = hashlib.sha256(text.encode()).hexdigest()[:16]
    print(f"parcels.json: {len(cases)} cases in {len(groups)} groups, {len(damage)} for damage, {len(damaged)} damaged ({digest})")
    for group, n in sorted(groups.items()):
        print(f"  {group}: {n}")


main()
