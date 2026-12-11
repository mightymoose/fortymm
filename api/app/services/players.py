"""Players: every player the ledger has seen, worked out from the stored records on every request.

Nothing about players is stored. Each request reads which keys signed stored records, and works out
the list from them (design sections 4, 7 and 8.4):

- A player is in the list once it has been first seen. Each player has the generated username
  confirmed for it when it was first seen: the shortest form, of four characters or more, that no
  player seen before it holds (design section 8.4, "Confirmation"). Records only ever arrive after
  every stored one, so a player seen later never takes a name from one seen earlier, and a name
  once given never changes.
- The list is in order A to Z by username, then by id. `filter[username]` keeps the players whose
  username contains the search, ignoring case, as the web client's findIgnoringCase does.
- Paging is by keyset: a cursor holds the last player of a page (username and id) and the search.
  The next page is the matching players after that player, so a player who arrives between two pages
  never makes another appear twice or not at all.

It relies on every stored record's signer having been verified before it was stored: a key that
signed a stored record is a real key that signed it. Checking that is the parcels endpoint's job.
"""

import base64
import binascii
import bisect
import json
import re
from dataclasses import dataclass
from datetime import datetime

import fortymm_core
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.players import signers_by_first_record

# The shortest and longest suffix a generated username has (core: MIN_SUFFIX_LENGTH and
# MAX_SUFFIX_LENGTH).
SHORTEST_SUFFIX = 4
LONGEST_SUFFIX = 16


@dataclass(frozen=True)
class Player:
    """A player in the list. `id` is the player id."""

    id: bytes
    username: str
    match_count: int
    last_played_at: datetime | None


async def players_in_order_of_first_sight(engine: AsyncEngine) -> list[bytes]:
    """Every player the ledger has seen, once each, in the order the ledger first saw them.

    TEMPORARY. Decided: a player is first seen when any stored record names them or their key
    signs one. The core's binding cannot yet say which players a `match` record names on its
    sides, so for now a
    player is first seen with the first stored record their key signed, and only own players (one
    per key) are seen. Until the ledger can hold records that name players, such as `match`
    records, the two give the same answers. Only this function changes when it can.
    """
    return [fortymm_core.own_player_id(key) for key in await signers_by_first_record(engine)]


class NoFreeUsername(Exception):
    """Every form of a player's generated username, up to the longest suffix, is held by a player
    seen before it. It needs two player ids alike in about 100 bits, so it never happens."""


def confirmed_usernames(players: list[bytes]) -> list[str]:
    """The username confirmed for each player, given in order of first sight: the shortest form
    of its generated username that no player before it holds."""
    held: set[str] = set()
    names = []
    for player in players:
        for length in range(SHORTEST_SUFFIX, LONGEST_SUFFIX + 1):
            name = fortymm_core.username(player, length)
            if name not in held:
                break
        else:
            raise NoFreeUsername(player.hex())
        held.add(name)
        names.append(name)
    return names


def players_of(players: list[bytes]) -> list[Player]:
    """The players, given the players in order of first sight, A to Z by username, then id.

    TEMPORARY. Every match count is 0 and every last played time is None, because the core's
    binding cannot yet say which players a `match` record names. Decided: a match counts for a
    player when a stored `match` record names them on a side, and their last played time is the
    time the server received the newest such record.
    """
    listed = [
        Player(id=player, username=name, match_count=0, last_played_at=None)
        for player, name in zip(players, confirmed_usernames(players), strict=True)
    ]
    return sorted(listed, key=lambda player: (player.username, player.id))


# What JavaScript's String.prototype.trim removes from both ends: WhiteSpace and LineTerminator
# (ECMAScript sections 12.2 and 12.3). Python's str.strip removes a different set.
_JS_WHITESPACE = (
    "\u0009\u000a\u000b\u000c\u000d\u0020\u00a0\u1680"
    "\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a"
    "\u2028\u2029\u202f\u205f\u3000\ufeff"
)


def search_of(filter_username: str | None) -> str:
    """The search: `filter[username]` trimmed as the web client trims it; empty without one."""
    return (filter_username or "").strip(_JS_WHITESPACE)


# Characters whose full case folding is more than one character but whose simple case folding
# (Unicode CaseFolding.txt, status S) is another character. Every other character's simple folding
# is its full folding when that is one character, and the character itself when it is not.
_SIMPLE_FOLDING = {
    chr(0x1E9E): chr(0x00DF),
    **{chr(0x1F88 + i): chr(0x1F80 + i) for i in range(8)},
    **{chr(0x1F98 + i): chr(0x1F90 + i) for i in range(8)},
    **{chr(0x1FA8 + i): chr(0x1FA0 + i) for i in range(8)},
    chr(0x1FBC): chr(0x1FB3),
    chr(0x1FCC): chr(0x1FC3),
    chr(0x1FD3): chr(0x0390),
    chr(0x1FE3): chr(0x03B0),
    chr(0x1FFC): chr(0x1FF3),
    chr(0xFB05): chr(0xFB06),
}


def _fold(text: str) -> str:
    """`text` with each character replaced by its simple case folding, as a JavaScript regular
    expression with the `i` and `u` flags compares characters (ECMAScript Canonicalize)."""
    out = []
    for character in text:
        folded = character.casefold()
        out.append(folded if len(folded) == 1 else _SIMPLE_FOLDING.get(character, character))
    return "".join(out)


def contains(username: str, search: str) -> bool:
    """Whether `username` contains `search`, ignoring case as findIgnoringCase does."""
    return _fold(search) in _fold(username)


def matching(players: list[Player], search: str) -> list[Player]:
    """The players whose username contains `search`, ignoring case as findIgnoringCase does; every
    player when it is empty. In the same order."""
    if search == "":
        return players
    return [player for player in players if contains(player.username, search)]


class BadCursor(Exception):
    """A `page[after]` that is not a cursor this endpoint made, or was made for another search."""


@dataclass(frozen=True)
class Cursor:
    """Where a page ends: its last player's username and id, and the search it was made for."""

    search: str
    username: str
    id: bytes

    def encode(self) -> str:
        text = json.dumps([self.search, self.username, self.id.hex()], separators=(",", ":"))
        return base64.urlsafe_b64encode(text.encode()).decode().rstrip("=")


_BASE64URL = re.compile(r"[A-Za-z0-9_-]+")
_ID = re.compile(r"[0-9a-f]{64}")


def decode_cursor(text: str, search: str) -> Cursor:
    """The cursor `text` encodes, which must have been made for `search`."""
    if _BASE64URL.fullmatch(text) is None:
        raise BadCursor("the cursor is damaged")
    try:
        decoded = json.loads(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)))
    except (binascii.Error, ValueError, RecursionError) as error:
        raise BadCursor("the cursor is damaged") from error
    if not (
        isinstance(decoded, list)
        and len(decoded) == 3
        and all(isinstance(part, str) for part in decoded)
        and _ID.fullmatch(decoded[2]) is not None
    ):
        raise BadCursor("the cursor is damaged")
    cursor = Cursor(search=decoded[0], username=decoded[1], id=bytes.fromhex(decoded[2]))
    if cursor.search != search:
        raise BadCursor("the cursor was made for another filter[username]")
    return cursor


@dataclass(frozen=True)
class Page:
    """One page of the matching players, how many match in all, and where the next page starts, or
    None on the last page."""

    players: list[Player]
    total: int
    next: Cursor | None


def page_of(found: list[Player], search: str, size: int, after: Cursor | None) -> Page:
    """The page of `size` players of `found` (already in order) that follows `after`, or the first
    page without one."""
    start = 0
    if after is not None:
        keys = [(player.username, player.id) for player in found]
        start = bisect.bisect_right(keys, (after.username, after.id))
    players = found[start : start + size]
    has_more = start + size < len(found)
    last = players[-1] if players else None
    next_cursor = (
        Cursor(search=search, username=last.username, id=last.id)
        if has_more and last is not None
        else None
    )
    return Page(players=players, total=len(found), next=next_cursor)


class PlayersService:
    """Works out the players list from the stored records."""

    def __init__(self, engine: AsyncEngine) -> None:
        self.engine = engine

    async def page(self, filter_username: str | None, size: int, after: str | None) -> Page:
        """A page of the players matching `filter_username` (trimmed); `after` is the previous
        page's cursor. Raises BadCursor for a cursor that is damaged or for another search."""
        search = search_of(filter_username)
        cursor = None if after is None else decode_cursor(after, search)
        players = players_of(await players_in_order_of_first_sight(self.engine))
        return page_of(matching(players, search), search, size, cursor)
