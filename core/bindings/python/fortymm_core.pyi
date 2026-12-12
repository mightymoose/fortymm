"""The FortyMM core, built from core/bindings/python.

Bytes of the wrong form raise ValueError.
"""

from typing import Literal, final

def hello_world() -> str:
    """A greeting, to prove the core builds into the api."""

def compress_public_key(uncompressed: bytes) -> bytes:
    """The 33-byte compressed form of an uncompressed (65-byte) SEC1 public key."""

def account_id(public_key: bytes) -> bytes:
    """The account id of a 33-byte compressed public key."""

def own_player_id(public_key: bytes) -> bytes:
    """The own player id of a 33-byte compressed public key."""

def username(player_id: bytes, suffix_length: int) -> str:
    """The generated username of a 32-byte player id, with a 4- to 16-character suffix."""

def record_id(body: bytes) -> bytes:
    """The 32-byte record id of any bytes, whether or not they decode as a record body."""

def verify(public_key: bytes, body: bytes, signature: bytes) -> bool:
    """Whether `signature` (64 bytes, r then s) is a good signature of `body` by `public_key`
    (33 bytes, compressed). False for a key with no point, r or s out of range, or a high s.
    Raises ValueError for a key or signature of the wrong length."""

def hello_body(signer: bytes, environment: int, random: bytes, clock: int | None = None) -> bytes:
    """The body of a hello record, for its signer to sign: `signer` the 33-byte compressed key,
    `random` 8 bytes the caller drew, `clock` milliseconds since the Unix epoch or None to leave
    it out. The core draws nothing and signs nothing. Raises ValueError for a key that is not 33
    bytes, does not start 0x02 or 0x03, or has no point on the curve; for a random value that is
    not 8 bytes; and for an environment or clock outside 0 to 2^64 - 1."""

# What a stored match shows (core/src/terms.rs, `terms::shown`).

@final
class MatchTerms:
    """A match's terms, as it is shown."""

    @property
    def best_of(self) -> int:
        """1, 3, 5 or 7: the most games the match can take."""

    @property
    def rated(self) -> bool:
        """Whether the match is rated."""

@final
class ShownMatch:
    """What a match record shows."""

    @property
    def sides(self) -> tuple[list[bytes], list[bytes]]:
        """The two sides, each a list of 32-byte player ids. One may be empty."""

    @property
    def terms(self) -> MatchTerms | None:
        """The terms, or None when they cannot be shown: another version, damaged, or rated
        with an empty side."""

def read_match(body: bytes) -> ShownMatch:
    """What the match record `body` shows. Raises ValueError for a body that does not decode
    strictly, or decodes as a record of another kind."""

# The parcel's byte form (core/src/parcel.rs). A record is the pair (body, signature).

class DamagedParcel(ValueError):
    """Bytes that are not a parcel. The parcel is rejected whole."""

def pack(environment: int, records: list[tuple[bytes, bytes]]) -> bytes:
    """The bytes of a parcel of `records`, each (body, signature), in order, for `environment`.
    Raises ValueError for a signature that is not 64 bytes, a body that is not a map of the CBOR
    profile or is longer than 4,096 bytes, bodies that together come to more than 1 MiB, or a
    parcel that would be longer than 1 MiB, and OverflowError for an environment outside 0 to
    2^64 - 1."""

def unpack(parcel: bytes) -> tuple[int, list[tuple[bytes, bytes]]]:
    """The environment and the records, each (body, signature), in order, of a parcel's bytes.
    Raises DamagedParcel for bytes that are not a parcel."""

# The intake decision (core/src/intake.rs).

type Kind = Literal["score", "request", "grant", "player", "other", "unknown"]
type Outcome = Literal["early", "retry", "store"]

@final
class Signer:
    """The key that signed a record (33 bytes, compressed) and the 32-byte account it belongs to.
    Raises ValueError for either of the wrong form."""

    key: bytes
    account: bytes

    def __new__(cls, key: bytes, account: bytes) -> Signer: ...

class Check:
    """What came of decoding a record and checking its signature. A failed record has no kind and
    no named accounts. Built only through its three variants; the kind and named accounts
    are checked when the Item is built."""

    @final
    class Passed(Check):
        """Decoded, and its signature verified. `names` are the 32-byte accounts it names besides
        its signer's."""

        kind: str
        signer: Signer
        names: list[bytes]

        def __new__(cls, kind: Kind, signer: Signer, names: list[bytes]) -> Check.Passed: ...

    @final
    class FailedDecode(Check):
        """Failed decoding. `signer` is None when it could not be read."""

        signer: Signer | None

        def __new__(cls, signer: Signer | None) -> Check.FailedDecode: ...

    @final
    class FailedSignature(Check):
        """Decoded, so its signer was read, but its signature did not verify."""

        signer: Signer

        def __new__(cls, signer: Signer) -> Check.FailedSignature: ...

@final
class Item:
    """A record of a parcel: its 32-byte id, whether the ledger held it before the parcel, and its
    check. Raises ValueError for an id or named account that is not 32 bytes, or a kind it does
    not know."""

    def __new__(cls, id: bytes, held: bool, check: Check) -> Item: ...

def intake(
    items: list[Item],
    budget: dict[bytes, int],
    parcel_epoch: int | None,
    server_epoch: int,
) -> list[Outcome]:
    """The outcome for each item, in order: "early" (give the stored answer), "retry" (retry
    later, store nothing) or "store". `budget` maps 33-byte keys to how many records each may
    still have stored (0 to 2^32 - 1); a key it leaves out has none left. Epochs are 0 to
    2^64 - 1; `parcel_epoch` is None when the parcel carried none. Numbers out of range raise
    ValueError."""

# Checking one record (core/src/check.rs).

@final
class RecordCheck:
    """What came of checking one record. `id` is its 32-byte record id, whether or not it decodes;
    `check` is the Check an Item takes; `failure` says why it failed, for the server's log, or is
    None when it passed; `unresolved` are the 32-byte players it names that `players` gave no
    account for. Their accounts are not among the check's names, so they are not held back.
    `kind_number` is the body's kind number (key 1) when it decodes strictly, whatever its
    environment or signature, or None when it does not decode."""

    id: bytes
    check: Check
    failure: str | None
    unresolved: list[bytes]
    kind_number: int | None

def check_record(
    body: bytes, signature: bytes, environment: int, players: dict[bytes, bytes]
) -> RecordCheck:
    """Check one record (design section 7, intake steps 1 and 3): `body` its bytes, `signature`
    its 64 bytes (r then s), `environment` the server's environment number, and `players` the
    account of each player the server knows (32-byte ids to 32-byte accounts). For now each key is
    its own account. A body that does not decode, or was made for another environment, fails
    decoding, with its signer when strict decoding got past key 3; a bad signature fails the
    signature check; otherwise it passes. Raises ValueError for a signature that is not 64 bytes,
    an environment outside 0 to 2^64 - 1, or a player or account that is not 32 bytes; TypeError
    for a player or account that is not bytes, or an environment that is not an int (a bool is an
    int, so True is environment 1)."""
