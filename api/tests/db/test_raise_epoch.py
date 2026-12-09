"""`raise_epoch(to)` (migration 0002): the schema's owner raises the server's epoch to a number it
gives, higher than the epoch now; anything else is refused and changes nothing; the app's role
cannot run it. Each test raises the epoch from 1, the epoch a new database starts at, in steps the
test chooses, so every expected epoch is written here and none is read from the code."""

import pytest
from sqlalchemy import exc, text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from tests.database import Database, refusal, run, using

RAISE = text("select raise_epoch(:to_epoch)")
READ = text("select epoch from server_epoch")

# Raises, each higher than the last, from the starting epoch 1: up to the largest bigint.
RAISES = [
    [2],
    [3],
    [7],
    [100],
    [2**31],
    [2**53 + 1],
    [2**63 - 1],
    [2, 3],
    [2, 9],
    [5, 6, 7],
    [10, 20, 30, 40],
    [2, 2**62],
    [1000, 1001],
    [3, 2**63 - 1],
    [17, 18, 1000, 2**40],
    [2, 4, 8, 16, 32, 64],
    [99, 100],
    [12345],
    [2**32, 2**32 + 1],
    [6, 66, 666, 6666],
    [11, 13],
]

# Epochs to raise to first (1: not raised), each with the same epoch asked for again: as when the
# same backup is restored twice and the operator gives the number it already has.
NOW = [
    1,
    2,
    3,
    5,
    7,
    9,
    10,
    64,
    99,
    100,
    1000,
    4096,
    12345,
    65536,
    2**31 - 1,
    2**31,
    2**32,
    2**53,
    2**53 + 1,
    2**62,
    2**63 - 1,
]
EQUAL = [(now, now) for now in NOW]

# The epoch now, and a lower one asked for.
LOWER = [
    (1, 0),
    (1, -1),
    (1, -(2**63)),
    (2, 1),
    (3, 2),
    (5, 4),
    (5, 1),
    (5, 0),
    (7, 6),
    (64, 63),
    (100, 99),
    (100, 50),
    (1000, 1),
    (2**31, 2**31 - 1),
    (2**32, 2**31),
    (2**53 + 1, 2**53),
    (2**62, 2**62 - 1),
    (2**63 - 1, 2**63 - 2),
    (2**63 - 1, 1),
    (2**63 - 1, 0),
    (12345, 12344),
]
NOT_HIGHER = EQUAL + LOWER


async def raise_in_turn(engine: AsyncEngine, raises: list[int]) -> list[int]:
    """Raises the epoch to each of `raises` in turn, as the owner: what each call gave."""
    given = []
    for to in raises:
        async with engine.begin() as conn:
            given.append((await conn.execute(RAISE, {"to_epoch": to})).scalar_one())
    return given


async def read_epoch(engine: AsyncEngine) -> int:
    async with engine.connect() as conn:
        epoch: int = (await conn.execute(READ)).scalar_one()
        return epoch


def raised(database: Database, raises: list[int]) -> list[int]:
    return run(using(database.owner(), lambda engine: raise_in_turn(engine, raises)))


def epoch_now(database: Database) -> int:
    return run(using(database.owner(), read_epoch))


def attempt(database: Database, now: int, to: int) -> str | None:
    """Raises the epoch to `now` (if above 1), then tries `to`: the SQLSTATE it was refused with."""
    if now > 1:
        raised(database, [now])

    async def statements(conn: AsyncConnection) -> None:
        await conn.execute(RAISE, {"to_epoch": to})

    return run(refusal(database.owner(), statements))


@pytest.mark.parametrize("raises", RAISES)
def test_each_raise_gives_the_epoch_it_was_given(database: Database, raises: list[int]) -> None:
    assert raised(database, raises) == raises


@pytest.mark.parametrize("raises", RAISES)
def test_the_epoch_is_the_last_one_raised_to(database: Database, raises: list[int]) -> None:
    raised(database, raises)
    assert epoch_now(database) == raises[-1]


@pytest.mark.parametrize(("now", "to"), NOT_HIGHER)
def test_an_epoch_not_higher_is_refused(database: Database, now: int, to: int) -> None:
    assert attempt(database, now, to) == "FM030"


@pytest.mark.parametrize(("now", "to"), NOT_HIGHER)
def test_a_refused_raise_leaves_the_epoch(database: Database, now: int, to: int) -> None:
    attempt(database, now, to)
    assert epoch_now(database) == now


@pytest.mark.parametrize("raises", RAISES)
def test_the_app_cannot_raise_the_epoch(database: Database, raises: list[int]) -> None:
    async def statements(conn: AsyncConnection) -> None:
        await conn.execute(RAISE, {"to_epoch": raises[0]})

    assert run(refusal(database.app(), statements)) == "42501"


async def refused_because(engine: AsyncEngine, to: int) -> str:
    """Why `raise_epoch(to)` failed, as PostgreSQL says it."""
    try:
        async with engine.begin() as conn:
            await conn.execute(RAISE, {"to_epoch": to})
    except exc.DBAPIError as error:
        return str(error.orig)
    finally:
        await engine.dispose()
    return "not refused"


# The app's role may not run the function at all. Without that, it would still be refused, by its
# lack of the privilege to update server_epoch, so the code alone cannot tell the two apart.
@pytest.mark.parametrize("raises", RAISES)
def test_the_app_may_not_run_raise_epoch(database: Database, raises: list[int]) -> None:
    reason = run(refused_because(database.app(), raises[0]))
    assert "permission denied for function raise_epoch" in reason


@pytest.mark.parametrize("raises", RAISES)
def test_the_app_leaves_the_epoch(database: Database, raises: list[int]) -> None:
    async def statements(conn: AsyncConnection) -> None:
        await conn.execute(RAISE, {"to_epoch": raises[0]})

    run(refusal(database.app(), statements))
    assert epoch_now(database) == 1
