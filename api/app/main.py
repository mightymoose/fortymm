from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import APIRouter, FastAPI
from fastapi.routing import APIRoute

from app.settings import get_settings
from app.v1 import health, matches, new_match, parcels, players, pull

# Every route lives under /api: the web client's dev server proxies /api here unchanged
# (see web-client/vite.config.ts), so the docs are at /api/docs too.
api = APIRouter(prefix="/api")

v1 = APIRouter(prefix="/v1")
v1.include_router(health.router)
v1.include_router(matches.router)
v1.include_router(new_match.router)
v1.include_router(parcels.router)
v1.include_router(players.router)
v1.include_router(pull.router)
api.include_router(v1)


def operation_id(route: APIRoute) -> str:
    """Name each operation after its function (`health`), not FastAPI's path-derived default."""
    return route.name


@asynccontextmanager
async def lifespan(_: FastAPI) -> AsyncIterator[None]:
    """Refuses to start without valid settings, such as the environment this server runs in."""
    get_settings()
    yield


app = FastAPI(
    lifespan=lifespan,
    title="fortymm",
    docs_url="/api/docs",
    redoc_url=None,
    openapi_url="/api/openapi.json",
    generate_unique_id_function=operation_id,
)
app.include_router(api)
