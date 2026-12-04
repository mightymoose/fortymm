"""The api's database: PostgreSQL through SQLAlchemy's async Core, on asyncpg."""

import os

from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine


def create_engine(url: str | None = None) -> AsyncEngine:
    """An engine for `url`, or for DATABASE_URL (the app's role, docker-compose.yml)."""
    return create_async_engine(url if url else os.environ["DATABASE_URL"])
