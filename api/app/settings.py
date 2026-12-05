"""The server's settings, from its environment variables.

- `FORTYMM_ENVIRONMENT` (required): the environment this server runs in (core/FORMAT.md section 4:
  1 production, 2 UAT, 3 development). A parcel for any other is refused whole.
- `FORTYMM_BUDGET_RECORDS` (default 600) and `FORTYMM_BUDGET_WINDOW_SECONDS` (default 3600): each
  signing key may have at most that many records stored in any window of that length. The design
  leaves both numbers open (sections 12 and 16).
"""

import os
from dataclasses import dataclass
from datetime import timedelta
from functools import cache


@dataclass(frozen=True)
class Settings:
    environment: int
    budget_records: int = 600
    budget_window: timedelta = timedelta(hours=1)


def _whole(name: str, value: str, least: int, below: int = 1 << 64) -> int:
    # Digits only: int() would also take signs, spaces and underscores.
    if not (value.isascii() and value.isdigit()):
        raise ValueError(f"{name} is a whole number, not {value!r}")
    number = int(value)
    if number >= below:
        raise ValueError(f"{name} is below {below}, not {number}")
    if number < least:
        raise ValueError(f"{name} is at least {least}, not {number}")
    return number


def read_settings(environ: dict[str, str]) -> Settings:
    """The settings `environ` gives. Raises ValueError if the environment is missing, or if any
    setting is not a whole number in range."""
    if "FORTYMM_ENVIRONMENT" not in environ:
        raise ValueError("FORTYMM_ENVIRONMENT is not set: the environment this server runs in")
    environment = _whole("FORTYMM_ENVIRONMENT", environ["FORTYMM_ENVIRONMENT"], 0)
    return Settings(
        environment=environment,
        budget_records=_whole(
            "FORTYMM_BUDGET_RECORDS", environ.get("FORTYMM_BUDGET_RECORDS", "600"), 0
        ),
        budget_window=timedelta(
            seconds=_whole(
                "FORTYMM_BUDGET_WINDOW_SECONDS",
                environ.get("FORTYMM_BUDGET_WINDOW_SECONDS", "3600"),
                1,
                below=10**9,
            )
        ),
    )


@cache
def get_settings() -> Settings:
    """The process's settings, read once."""
    return read_settings(dict(os.environ))
