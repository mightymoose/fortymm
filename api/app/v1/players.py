"""GET /api/v1/players: every player the ledger has seen, A to Z by username, a page at a time, as a
JSON:API document. The contract is the web client's (web-client/src/components/players-query.ts),
which its mock (web-client/src/mocks/players.ts) also serves; api/contract/players.json holds
documents this endpoint made, which the web client's tests check against both."""

from datetime import datetime
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Depends, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field
from sqlalchemy.ext.asyncio import AsyncEngine

from app.db import get_engine
from app.services.players import BadCursor, Cursor, Page, Player, PlayersService

router = APIRouter()

JSON_API = "application/vnd.api+json"
DEFAULT_PAGE_SIZE = 25
LARGEST_PAGE_SIZE = 100


class JsonApiResponse(JSONResponse):
    media_type = JSON_API


class PlayerAttributes(BaseModel):
    """`username` is the player's confirmed username. `matchCount` is always 0 and `lastPlayedAt`
    always null for now: decided, a match counts for a player when a stored `match` record names
    them on a side, and last played is the time the server received the newest such record, but
    the server cannot yet read who a record names."""

    model_config = ConfigDict(extra="forbid")

    username: str
    matchCount: int = Field(ge=0)
    lastPlayedAt: datetime | None


class PlayerResource(BaseModel):
    """A player. `id` is the player id, in lower-case hex."""

    model_config = ConfigDict(extra="forbid")

    type: Literal["players"]
    id: str = Field(pattern="^[0-9a-f]{64}$")
    attributes: PlayerAttributes


class PlayersPageMeta(BaseModel):
    """`total` is how many players match, on every page, counted when the page was made."""

    model_config = ConfigDict(extra="forbid")

    total: int = Field(ge=0)


class PlayersMeta(BaseModel):
    """`page` is about the paging, as the JSON:API cursor pagination profile names it."""

    model_config = ConfigDict(extra="forbid")

    page: PlayersPageMeta


class PlayersLinks(BaseModel):
    """`self` is this page's path and query. `next` is the next page's, or null on the last."""

    model_config = ConfigDict(extra="forbid")

    self: str
    next: str | None


class PlayersDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    data: list[PlayerResource]
    meta: PlayersMeta
    links: PlayersLinks


class JsonApiError(BaseModel):
    model_config = ConfigDict(extra="forbid")

    status: str
    title: str
    detail: str


class ErrorsDocument(BaseModel):
    model_config = ConfigDict(extra="forbid")

    errors: list[JsonApiError]


def player_resource(player: Player) -> PlayerResource:
    return PlayerResource(
        type="players",
        id=player.id.hex(),
        attributes=PlayerAttributes(
            username=player.username,
            matchCount=player.match_count,
            lastPlayedAt=player.last_played_at,
        ),
    )


# What URLSearchParams leaves as it is when it writes a query (the WHATWG URL standard's
# application/x-www-form-urlencoded serializer): every other byte of the UTF-8 is percent-encoded,
# and a space is written `+`.
_FORM_SAFE = frozenset(b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789*-._")


def _form_encode(text: str) -> str:
    return "".join(
        "+" if byte == 0x20 else chr(byte) if byte in _FORM_SAFE else f"%{byte:02X}"
        for byte in text.encode()
    )


def players_url(search: str, size: int, after: Cursor) -> str:
    """The next page's path and query, written as the web client's getPlayersUrl writes it."""
    query = []
    if search != "":
        query.append(("filter[username]", search))
    query.append(("page[size]", str(size)))
    query.append(("page[after]", after.encode()))
    return "/api/v1/players?" + "&".join(f"{_form_encode(k)}={_form_encode(v)}" for k, v in query)


def players_document(page: Page, self_link: str, size: int) -> PlayersDocument:
    return PlayersDocument(
        data=[player_resource(player) for player in page.players],
        meta=PlayersMeta(page=PlayersPageMeta(total=page.total)),
        links=PlayersLinks(
            self=self_link,
            next=None if page.next is None else players_url(page.next.search, size, page.next),
        ),
    )


def bad_request(detail: str) -> JsonApiResponse:
    document = ErrorsDocument(
        errors=[JsonApiError(status="400", title="Bad Request", detail=detail)]
    )
    return JsonApiResponse(document.model_dump(), status_code=400)


def players_service(engine: Annotated[AsyncEngine, Depends(get_engine)]) -> PlayersService:
    return PlayersService(engine)


def _first(request: Request, name: str) -> str | None:
    """The first value of query parameter `name`, as URLSearchParams.get reads it."""
    values = request.query_params.getlist(name)
    return values[0] if values else None


def _parameter(name: str, description: str, schema: dict[str, Any]) -> dict[str, Any]:
    return {
        "name": name,
        "in": "query",
        "required": False,
        "description": description,
        "schema": schema,
    }


@router.get(
    "/players",
    summary="Every player the ledger has seen, A to Z by username, a page at a time",
    description=(
        "Worked out from the stored records on every request. A player is listed once the "
        "ledger holds a record its key signed (for now; decided: also once a stored record "
        "names it), with the generated username confirmed for it when the ledger first saw it. "
        "In order A to Z by username, then id. `meta.page.total` is how many players match. "
        "For now every `matchCount` is 0 and every `lastPlayedAt` is null: the server cannot "
        "yet read who a record names. Whether a player's account has a verified email address "
        "will be added when email verification exists. It relies on every stored record's "
        "signer having been verified before it was stored, which is the parcels endpoint's job."
    ),
    response_model=PlayersDocument,
    response_class=JsonApiResponse,
    responses={
        400: {
            "description": "A damaged `page[after]`, one made for another `filter[username]`, "
            "or a `page[size]` that is not a whole number from 1 to 100.",
            "model": ErrorsDocument,
        }
    },
    openapi_extra={
        "parameters": [
            _parameter(
                "filter[username]",
                "Keeps only players whose username contains this, ignoring case, once trimmed. "
                "Empty means every player.",
                {"type": "string"},
            ),
            _parameter(
                "page[size]",
                "How many players a page holds: a whole number from 1 to 100. 25 if left out.",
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
async def get_players(
    request: Request, service: Annotated[PlayersService, Depends(players_service)]
) -> PlayersDocument | JsonApiResponse:
    size_text = _first(request, "page[size]")
    size = DEFAULT_PAGE_SIZE
    if size_text is not None:
        # At most three digits once leading zeros go: int() refuses numbers too long to read.
        if not (size_text.isascii() and size_text.isdigit() and len(size_text.lstrip("0")) <= 3):
            return bad_request("page[size] must be a whole number from 1 to 100")
        size = int(size_text.lstrip("0") or "0")
        if not 1 <= size <= LARGEST_PAGE_SIZE:
            return bad_request("page[size] must be a whole number from 1 to 100")
    try:
        page = await service.page(
            _first(request, "filter[username]"), size, _first(request, "page[after]")
        )
    except BadCursor as error:
        return bad_request(str(error))
    query = request.url.query
    self_link = request.url.path + (f"?{query}" if query else "")
    return players_document(page, self_link, size)
