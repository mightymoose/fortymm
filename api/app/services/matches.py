"""Matches: every match the ledger holds, worked out from the stored records on every request.

Nothing about matches is stored. Each request reads the stored `match` records and works out the
list from them (design sections 4 and 8.4; core/FORMAT.md section 7, "Showing a match"):

- A match is one stored `match` record; its id is the record id. It was played when the server
  received the record: the time
  a device gives is only its claim (design section 17).
- Each side lists its players by their confirmed usernames (design section 8.4). One side may have
  no players.
- The list is newest first by when each was played, then by id. `filter[player]` keeps the matches
  with a player whose username contains the search, ignoring case, as the players list matches.
- Paging is by keyset: a cursor holds the last match of a page (when it was played and its id) and
  the filters. A match that arrives between two pages is newer than all of them, so it never makes
  another appear twice or not at all.

TEMPORARY, until the slices that add them:
- No result is read yet, so every match is being scored (`scoring`), no side has won a game, and
  `filter[awaitingSignatureFrom]` keeps none.
- A match whose terms cannot be shown (another version, damaged, or rated with an empty side) is
  left out.
- Usernames: see `usernames_of`.
"""

import base64
import binascii
import bisect
import json
import re
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal, cast

import fortymm_core
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db.matches import StoredMatch, stored_matches
from app.services.players import (
    confirmed_usernames,
    contains,
    players_in_order_of_first_sight,
    search_of,
)

# A match's length, as terms version 1 allows it (core/FORMAT.md section 7).
type BestOf = Literal[1, 3, 5, 7]


@dataclass(frozen=True)
class Player:
    """A player of a match. `id` is the player id."""

    id: bytes
    username: str


@dataclass(frozen=True)
class Match:
    """A match in the list. `id` is the match id; `sides` are its two sides' players."""

    id: bytes
    played_at: datetime
    best_of: BestOf
    rated: bool
    sides: tuple[list[Player], list[Player]]


@dataclass(frozen=True)
class Shown:
    """A stored match whose terms can be shown, its players still ids."""

    stored: StoredMatch
    sides: tuple[list[bytes], list[bytes]]
    best_of: BestOf
    rated: bool


def shown_matches(stored: list[StoredMatch]) -> list[Shown]:
    """The stored matches whose terms can be shown, in the same order.

    TEMPORARY. A match whose terms cannot be shown is left out until the list can show one.
    """
    out = []
    for match in stored:
        read = fortymm_core.read_match(match.body)
        if read.terms is not None:
            best_of = cast(BestOf, read.terms.best_of)
            out.append(Shown(match, read.sides, best_of, read.terms.rated))
    return out


def usernames_of(seen: list[bytes], matches: list[Shown]) -> dict[bytes, str]:
    """The username of every player `seen` (in order of first sight) and every player the
    matches name.

    TEMPORARY. Decided: a player is first seen when any stored record names them or their key
    signs one, and then gets their confirmed username. For now first sight counts only signers
    (`players_in_order_of_first_sight`), so a player whom a match names but who never signed a
    record is given the name they would be confirmed with if first seen after every seen player,
    in the order the matches name them. The app only offers seen players as opponents, so only a
    match from elsewhere names one. When first sight counts named players, this is the confirmed
    username of each.
    """
    order = list(dict.fromkeys(seen))
    known = set(order)
    for match in matches:
        for side in match.sides:
            for player in side:
                if player not in known:
                    known.add(player)
                    order.append(player)
    return dict(zip(order, confirmed_usernames(order), strict=True))


def matches_of(seen: list[bytes], stored: list[StoredMatch]) -> list[Match]:
    """The matches, given the players in order of first sight and the stored matches in the
    order they arrived: newest first, then by id."""
    shown = shown_matches(stored)
    names = usernames_of(seen, shown)

    def players(side: list[bytes]) -> list[Player]:
        return [Player(id=player, username=names[player]) for player in side]

    listed = [
        Match(
            id=match.stored.record_id,
            played_at=match.stored.arrived_at,
            best_of=match.best_of,
            rated=match.rated,
            sides=(players(match.sides[0]), players(match.sides[1])),
        )
        for match in shown
    ]
    return sorted(listed, key=order_key)


def order_key(match: Match) -> tuple[int, bytes]:
    """Newest first by when it was played, then by id."""
    return (-microseconds(match.played_at), match.id)


_EPOCH = datetime(1970, 1, 1, tzinfo=UTC)


def microseconds(at: datetime) -> int:
    """`at` as whole microseconds since the Unix epoch, exactly."""
    return (at - _EPOCH) // timedelta(microseconds=1)


@dataclass(frozen=True)
class Filters:
    """`player`, the search (trimmed; empty keeps every match), and `awaiting_signature_from`,
    the player id whose signature the matches wait on, or None to keep matches whatever they
    wait on."""

    player: str
    awaiting_signature_from: str | None


def matching(matches: list[Match], filters: Filters) -> list[Match]:
    """The matches `filters` keep, in the same order.

    TEMPORARY. No match waits on a signature yet, so `awaiting_signature_from` keeps none.
    """
    if filters.awaiting_signature_from is not None:
        return []
    if filters.player == "":
        return matches
    return [
        match
        for match in matches
        if any(contains(player.username, filters.player) for side in match.sides for player in side)
    ]


class BadCursor(Exception):
    """A `page[after]` that is not a cursor this endpoint made, or was made for other filters."""


@dataclass(frozen=True)
class Cursor:
    """Where a page ends: its last match's played time and id, and the filters it was made for."""

    filters: Filters
    played_at: datetime
    id: bytes

    def encode(self) -> str:
        text = json.dumps(
            [
                self.filters.player,
                self.filters.awaiting_signature_from,
                self.played_at.isoformat(),
                self.id.hex(),
            ],
            separators=(",", ":"),
        )
        return base64.urlsafe_b64encode(text.encode()).decode().rstrip("=")


_BASE64URL = re.compile(r"[A-Za-z0-9_-]+")
_ID = re.compile(r"[0-9a-f]{64}")


def decode_cursor(text: str, filters: Filters) -> Cursor:
    """The cursor `text` encodes, which must have been made for `filters`."""
    if _BASE64URL.fullmatch(text) is None:
        raise BadCursor("the cursor is damaged")
    try:
        decoded = json.loads(base64.urlsafe_b64decode(text + "=" * (-len(text) % 4)))
    except (binascii.Error, ValueError, RecursionError) as error:
        raise BadCursor("the cursor is damaged") from error
    if not (
        isinstance(decoded, list)
        and len(decoded) == 4
        and isinstance(decoded[0], str)
        and (decoded[1] is None or isinstance(decoded[1], str))
        and isinstance(decoded[2], str)
        and isinstance(decoded[3], str)
        and _ID.fullmatch(decoded[3]) is not None
    ):
        raise BadCursor("the cursor is damaged")
    try:
        played_at = datetime.fromisoformat(decoded[2])
    except ValueError as error:
        raise BadCursor("the cursor is damaged") from error
    if played_at.tzinfo is None:
        raise BadCursor("the cursor is damaged")
    cursor = Cursor(
        filters=Filters(player=decoded[0], awaiting_signature_from=decoded[1]),
        played_at=played_at,
        id=bytes.fromhex(decoded[3]),
    )
    if cursor.filters != filters:
        raise BadCursor("the cursor was made for other filters")
    return cursor


@dataclass(frozen=True)
class Page:
    """One page of the matches the filters keep, how many they keep in all, and where the next
    page starts, or None on the last page."""

    matches: list[Match]
    total: int
    next: Cursor | None


def page_of(found: list[Match], filters: Filters, size: int, after: Cursor | None) -> Page:
    """The page of `size` matches of `found` (already in order) that follows `after`, or the first
    page without one."""
    start = 0
    if after is not None:
        keys = [order_key(match) for match in found]
        start = bisect.bisect_right(keys, (-microseconds(after.played_at), after.id))
    matches = found[start : start + size]
    has_more = start + size < len(found)
    last = matches[-1] if matches else None
    next_cursor = (
        Cursor(filters=filters, played_at=last.played_at, id=last.id)
        if has_more and last is not None
        else None
    )
    return Page(matches=matches, total=len(found), next=next_cursor)


class MatchesService:
    """Works out the matches list from the stored records."""

    def __init__(self, engine: AsyncEngine) -> None:
        self.engine = engine

    async def page(
        self,
        filter_player: str | None,
        awaiting_signature_from: str | None,
        size: int,
        after: str | None,
    ) -> Page:
        """A page of the matches the filters keep: `filter_player` (trimmed) and
        `awaiting_signature_from`, a player id in lower-case hex; `after` is the previous page's
        cursor. Raises BadCursor for a cursor that is damaged or for other filters."""
        filters = Filters(
            player=search_of(filter_player), awaiting_signature_from=awaiting_signature_from
        )
        cursor = None if after is None else decode_cursor(after, filters)
        seen = await players_in_order_of_first_sight(self.engine)
        matches = matches_of(seen, await stored_matches(self.engine))
        return page_of(matching(matches, filters), filters, size, cursor)
