"""The server's settings, read from its environment variables."""

from datetime import timedelta

import pytest

from app.settings import Settings, read_settings


def test_the_environment_is_read() -> None:
    assert read_settings({"FORTYMM_ENVIRONMENT": "2"}).environment == 2


def test_the_budget_defaults_to_600_records_an_hour() -> None:
    settings = read_settings({"FORTYMM_ENVIRONMENT": "3"})
    assert (settings.budget_records, settings.budget_window) == (600, timedelta(hours=1))


def test_the_budget_is_read() -> None:
    environ = {
        "FORTYMM_ENVIRONMENT": "3",
        "FORTYMM_BUDGET_RECORDS": "7",
        "FORTYMM_BUDGET_WINDOW_SECONDS": "60",
    }
    assert read_settings(environ) == Settings(3, 7, timedelta(seconds=60))


def test_the_largest_environment_is_read() -> None:
    assert read_settings({"FORTYMM_ENVIRONMENT": str((1 << 64) - 1)}).environment == (1 << 64) - 1


def test_a_missing_environment_is_refused() -> None:
    with pytest.raises(ValueError, match="FORTYMM_ENVIRONMENT is not set"):
        read_settings({})


@pytest.mark.parametrize("value", ["", "x", "-1", "+3", " 3", "3_0", "3.0", "١", str(1 << 64)])
def test_an_environment_that_is_not_a_whole_number_below_2_64_is_refused(value: str) -> None:
    with pytest.raises(ValueError, match="FORTYMM_ENVIRONMENT"):
        read_settings({"FORTYMM_ENVIRONMENT": value})


@pytest.mark.parametrize("value", ["0", "-5", "x", str(10**9)])
def test_a_window_out_of_range_is_refused(value: str) -> None:
    with pytest.raises(ValueError, match="FORTYMM_BUDGET_WINDOW_SECONDS"):
        read_settings({"FORTYMM_ENVIRONMENT": "3", "FORTYMM_BUDGET_WINDOW_SECONDS": value})
