"""The New match page's players: who it offers as an opponent, worked out from the stored records on
every request, as the players list is (app/services/players.py), whose rules for who is a player,
their confirmed username and what a search matches it shares.

- Recent opponents: TEMPORARY. Decided: the players the given player played most recently, most
  recent first. The server cannot yet read who a `match` record names, so for now they are up to
  RECENT_LIMIT players picked at random, a new pick on every request.
- Search: the players whose username contains the search (trimmed, ignoring case, as the players
  list matches), A to Z by username then id, at most SEARCH_LIMIT, and whether more matched. An
  empty search finds nobody: the page never lists every player.

Neither ever offers the given player (the device's own): you cannot play yourself. Leaving them out
comes before the limit, so it never costs a place.
"""

import random
from dataclasses import dataclass

from sqlalchemy.ext.asyncio import AsyncEngine

from app.services.players import (
    Player,
    matching,
    players_in_order_of_first_sight,
    players_of,
    search_of,
)

# What the page shows: four recent-opponent cards, and ten search results.
RECENT_LIMIT = 4
SEARCH_LIMIT = 10


@dataclass(frozen=True)
class Found:
    """The first players a search found, and whether it found more than those."""

    players: list[Player]
    more: bool


class NewMatchService:
    """Works out the New match page's players from the stored records. `chooser` picks the recent
    opponents."""

    def __init__(self, engine: AsyncEngine, chooser: random.Random) -> None:
        self.engine = engine
        self.chooser = chooser

    async def _others(self, player: bytes | None) -> list[Player]:
        """Every player but `player`, A to Z by username, then id."""
        everyone = players_of(await players_in_order_of_first_sight(self.engine))
        return [other for other in everyone if other.id != player]

    async def recent_opponents(self, player: bytes | None) -> list[Player]:
        """TEMPORARY: up to RECENT_LIMIT players other than `player`, picked at random."""
        others = await self._others(player)
        return self.chooser.sample(others, min(RECENT_LIMIT, len(others)))

    async def opponents(self, player: bytes | None, filter_username: str | None) -> Found:
        """The players other than `player` whose username contains `filter_username` (trimmed)."""
        search = search_of(filter_username)
        if search == "":
            return Found(players=[], more=False)
        found = matching(await self._others(player), search)
        return Found(players=found[:SEARCH_LIMIT], more=len(found) > SEARCH_LIMIT)
