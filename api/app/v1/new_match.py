"""The New match page's own endpoints (backend for frontend), as JSON:API documents:

- GET /api/v1/new-match/recent-opponents: the panel of recent opponents.
- GET /api/v1/new-match/opponents: the search of all players.

Each takes `player`, the device's own player, whom neither ever offers. The contracts are the web
client's (web-client/src/components/new-match/OpponentSelector/recent-opponents-query.ts and
OpponentField/opponents-query.ts), which its mocks (web-client/src/mocks/new-match-*.ts) also
serve."""

import random
import re
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import get_engine
from app.services.new_match import RECENT_LIMIT, SEARCH_LIMIT, NewMatchService
from app.services.players import Player
from app.v1.players import ErrorsDocument, JsonApiResponse, _first, _parameter, bad_request

router = APIRouter(prefix="/new-match")


class OpponentAttributes(BaseModel):
    """`username` is the player's confirmed username."""

    model_config = ConfigDict(extra="forbid")

    username: str


class OpponentResource(BaseModel):
    """A player who can be chosen as the opponent. `id` is the player id, in lower-case hex."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["players"]
    id: str = Field(pattern="^[0-9a-f]{64}$")
    attributes: OpponentAttributes


class RecentOpponentsDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    data: list[OpponentResource]


class OpponentsMeta(BaseModel):
    """`more` says whether the search found more players than `data` holds."""

    model_config = ConfigDict(extra="forbid")

    more: bool


class OpponentsDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    data: list[OpponentResource]
    meta: OpponentsMeta


def opponent_resource(player: Player) -> OpponentResource:
    return OpponentResource(
        type="players",
        id=player.id.hex(),
        attributes=OpponentAttributes(username=player.username),
    )


def new_match_service(engine: Annotated[AsyncEngine, Depends(get_engine)]) -> NewMatchService:
    return NewMatchService(engine, random.SystemRandom())


_PLAYER_ID = re.compile(r"[0-9a-f]{64}")
BAD_PLAYER = "player must be a player id: 64 lower-case hexadecimal digits"


class BadPlayer(Exception):
    pass


def player_of(request: Request) -> bytes | None:
    """The `player` parameter's player id, None without one. Raises BadPlayer if it is not one."""
    text = _first(request, "player")
    if text is None:
        return None
    if _PLAYER_ID.fullmatch(text) is None:
        raise BadPlayer
    return bytes.fromhex(text)


PLAYER_PARAMETER = _parameter(
    "player",
    "The device's own player id (64 lower-case hexadecimal digits), never in the reply: you "
    "cannot play yourself. An id the server does not know leaves nobody out.",
    {"type": "string", "pattern": "^[0-9a-f]{64}$"},
)
BAD_PLAYER_RESPONSE = {
    400: {"description": "A `player` that is not a player id.", "model": ErrorsDocument}
}


@router.get(
    "/recent-opponents",
    summary="The New match page's recent opponents",
    description=(
        f"Up to {RECENT_LIMIT} players other than `player`. TEMPORARY: picked at random on every "
        "request, until the server can read who a `match` record names; decided: the players "
        "`player` played most recently, most recent first."
    ),
    response_model=RecentOpponentsDocument,
    response_class=JsonApiResponse,
    responses=BAD_PLAYER_RESPONSE,  # type: ignore[arg-type]
    openapi_extra={"parameters": [PLAYER_PARAMETER]},
)
async def get_recent_opponents(
    request: Request, service: Annotated[NewMatchService, Depends(new_match_service)]
) -> RecentOpponentsDocument | JsonApiResponse:
    try:
        player = player_of(request)
    except BadPlayer:
        return bad_request(BAD_PLAYER)
    players = await service.recent_opponents(player)
    return RecentOpponentsDocument(data=[opponent_resource(p) for p in players])


@router.get(
    "/opponents",
    summary="The New match page's search of all players",
    description=(
        "The players other than `player` whose username contains `filter[username]`, ignoring "
        f"case, once trimmed, as the players list matches: A to Z by username, then id, at most "
        f"{SEARCH_LIMIT}. `meta.more` says whether more matched. An empty search finds nobody."
    ),
    response_model=OpponentsDocument,
    response_class=JsonApiResponse,
    responses=BAD_PLAYER_RESPONSE,  # type: ignore[arg-type]
    openapi_extra={
        "parameters": [
            PLAYER_PARAMETER,
            _parameter(
                "filter[username]",
                "The search: finds the players whose username contains this, ignoring case, once "
                "trimmed. Empty or left out finds nobody.",
                {"type": "string"},
            ),
        ]
    },
)
async def get_opponents(
    request: Request, service: Annotated[NewMatchService, Depends(new_match_service)]
) -> OpponentsDocument | JsonApiResponse:
    try:
        player = player_of(request)
    except BadPlayer:
        return bad_request(BAD_PLAYER)
    found = await service.opponents(player, _first(request, "filter[username]"))
    return OpponentsDocument(
        data=[opponent_resource(p) for p in found.players],
        meta=OpponentsMeta(more=found.more),
    )
