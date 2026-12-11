"""GET /api/v1/matches: the Matches page's own endpoint. Every match the ledger holds, newest
first, a page at a time, as a JSON:API document. The contract is the web client's
(web-client/src/components/matches-query.ts), which its mock (web-client/src/mocks/matches.ts)
also serves; api/contract/matches.json holds documents this endpoint made, which the web client's
tests check against both."""

import re
from datetime import datetime
from typing import Annotated, Literal

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import get_engine
from app.services.matches import BadCursor, Cursor, Match, MatchesService, Page, Player
from app.v1.players import (
    DEFAULT_PAGE_SIZE,
    LARGEST_PAGE_SIZE,
    ErrorsDocument,
    JsonApiResponse,
    _first,
    _form_encode,
    _parameter,
    bad_request,
)

router = APIRouter()

_PLAYER_ID = re.compile(r"[0-9a-f]{64}")


class MatchPlayer(BaseModel):
    """A player of a match: `id` the player id in lower-case hex, `username` their confirmed
    username."""

    model_config = ConfigDict(extra="forbid")

    id: str = Field(pattern="^[0-9a-f]{64}$")
    username: str


class MatchSide(BaseModel):
    """One side: its players, none for an opponent nobody names. `gamesWon` is null until a game
    is scored, which for now is always."""

    model_config = ConfigDict(extra="forbid")

    players: list[MatchPlayer]
    gamesWon: int | None = Field(ge=0)


class ScoringStatus(BaseModel):
    """Where the match's result is. For now always `scoring`: no result is read yet."""

    model_config = ConfigDict(extra="forbid")

    kind: Literal["scoring"]


class MatchAttributes(BaseModel):
    """`playedAt` is when the server received the match. `bestOf` is 1, 3, 5 or 7. One side may
    have no players; never both."""

    model_config = ConfigDict(extra="forbid")

    playedAt: datetime
    bestOf: Literal[1, 3, 5, 7]
    rated: bool
    sides: tuple[MatchSide, MatchSide]
    status: ScoringStatus


class MatchResource(BaseModel):
    """A match. `id` is the match id, in lower-case hex."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["matches"]
    id: str = Field(pattern="^[0-9a-f]{64}$")
    attributes: MatchAttributes


class MatchesPageMeta(BaseModel):
    """`total` is how many matches the filters keep, on every page, counted when the page was
    made."""

    model_config = ConfigDict(extra="forbid")

    total: int = Field(ge=0)


class MatchesMeta(BaseModel):
    """`page` is about the paging, as the JSON:API cursor pagination profile names it."""

    model_config = ConfigDict(extra="forbid")

    page: MatchesPageMeta


class MatchesLinks(BaseModel):
    """`self` is this page's path and query. `next` is the next page's, or null on the last."""

    model_config = ConfigDict(extra="forbid")

    self: str
    next: str | None


class MatchesDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    data: list[MatchResource]
    meta: MatchesMeta
    links: MatchesLinks


def _player(player: Player) -> MatchPlayer:
    return MatchPlayer(id=player.id.hex(), username=player.username)


def _side(players: list[Player]) -> MatchSide:
    return MatchSide(players=[_player(player) for player in players], gamesWon=None)


def match_resource(match: Match) -> MatchResource:
    return MatchResource(
        type="matches",
        id=match.id.hex(),
        attributes=MatchAttributes(
            playedAt=match.played_at,
            bestOf=match.best_of,
            rated=match.rated,
            sides=(_side(match.sides[0]), _side(match.sides[1])),
            status=ScoringStatus(kind="scoring"),
        ),
    )


def matches_url(size: int, after: Cursor) -> str:
    """The next page's path and query, written as the web client's getMatchesUrl writes it."""
    query = []
    if after.filters.player != "":
        query.append(("filter[player]", after.filters.player))
    if after.filters.awaiting_signature_from is not None:
        query.append(("filter[awaitingSignatureFrom]", after.filters.awaiting_signature_from))
    query.append(("page[size]", str(size)))
    query.append(("page[after]", after.encode()))
    return "/api/v1/matches?" + "&".join(f"{_form_encode(k)}={_form_encode(v)}" for k, v in query)


def matches_document(page: Page, self_link: str, size: int) -> MatchesDocument:
    return MatchesDocument(
        data=[match_resource(match) for match in page.matches],
        meta=MatchesMeta(page=MatchesPageMeta(total=page.total)),
        links=MatchesLinks(
            self=self_link,
            next=None if page.next is None else matches_url(size, page.next),
        ),
    )


def matches_service(engine: Annotated[AsyncEngine, Depends(get_engine)]) -> MatchesService:
    return MatchesService(engine)


@router.get(
    "/matches",
    summary="Every match the ledger holds, newest first, a page at a time",
    description=(
        "The Matches page's own endpoint, worked out from the stored `match` records on every "
        "request. A match was played when the server received its record. Newest first, then "
        "by id. Each side lists its players with their confirmed usernames; one side may have "
        "none. `meta.page.total` is how many matches the filters keep. For now every match is "
        "being scored, with no games won, and `filter[awaitingSignatureFrom]` keeps none: no "
        "result is read yet. A match whose terms cannot be shown (another version, damaged, or "
        "rated with an empty side) is left out for now."
    ),
    response_model=MatchesDocument,
    response_class=JsonApiResponse,
    responses={
        400: {
            "description": "A damaged `page[after]`, one made for other filters, a "
            "`filter[awaitingSignatureFrom]` that is not a player id, or a `page[size]` that is "
            "not a whole number from 1 to 100.",
            "model": ErrorsDocument,
        }
    },
    openapi_extra={
        "parameters": [
            _parameter(
                "filter[player]",
                "Keeps only matches with a player whose username contains this, ignoring case, "
                "once trimmed. Empty means every match.",
                {"type": "string"},
            ),
            _parameter(
                "filter[awaitingSignatureFrom]",
                "Keeps only matches waiting on this player's signature: a player id in "
                "lower-case hex.",
                {"type": "string", "pattern": "^[0-9a-f]{64}$"},
            ),
            _parameter(
                "page[size]",
                "How many matches a page holds: a whole number from 1 to 100. 25 if left out.",
                {"type": "integer", "minimum": 1, "maximum": 100},
            ),
            _parameter(
                "page[after]",
                "The opaque cursor from the previous page's `links.next`. Left out for the "
                "first page.",
                {"type": "string"},
            ),
        ]
    },
)
async def get_matches(
    request: Request, service: Annotated[MatchesService, Depends(matches_service)]
) -> MatchesDocument | JsonApiResponse:
    size_text = _first(request, "page[size]")
    size = DEFAULT_PAGE_SIZE
    if size_text is not None:
        # At most three digits once leading zeros go: int() refuses numbers too long to read.
        if not (size_text.isascii() and size_text.isdigit() and len(size_text.lstrip("0")) <= 3):
            return bad_request("page[size] must be a whole number from 1 to 100")
        size = int(size_text.lstrip("0") or "0")
        if not 1 <= size <= LARGEST_PAGE_SIZE:
            return bad_request("page[size] must be a whole number from 1 to 100")
    awaiting = _first(request, "filter[awaitingSignatureFrom]")
    if awaiting is not None and _PLAYER_ID.fullmatch(awaiting) is None:
        return bad_request("filter[awaitingSignatureFrom] must be a player id in lower-case hex")
    try:
        page = await service.page(
            _first(request, "filter[player]"), awaiting, size, _first(request, "page[after]")
        )
    except BadCursor as error:
        return bad_request(str(error))
    query = request.url.query
    self_link = request.url.path + (f"?{query}" if query else "")
    return matches_document(page, self_link, size)
