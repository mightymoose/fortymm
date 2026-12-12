"""What a stored match record shows, through the core's Python module (core/bindings/python),
against core/vectors/shown-matches.json (mounted at /opt/fortymm-core/cases by api:test and
verify). The Rust test that writes the file built each body apart from the core and states what
it shows: its two sides, and its terms or none when they cannot be shown (core/FORMAT.md section
7, "Showing a match"). A body that is no match must raise ValueError, never a panic."""

import json
from pathlib import Path
from typing import Any

import fortymm_core
import pytest

CASES = json.loads((Path("/opt/fortymm-core/cases") / "shown-matches.json").read_text())["cases"]
MATCHES = [case for case in CASES if case["shows"] is not None]
NOT_MATCHES = [case for case in CASES if case["shows"] is None]


def name_of(case: dict[str, Any]) -> str:
    return f"{case['group']}/{case['name']}"


def shown(body: str) -> fortymm_core.ShownMatch:
    return fortymm_core.read_match(bytes.fromhex(body))


def terms_of(shown_match: fortymm_core.ShownMatch) -> dict[str, Any] | None:
    terms = shown_match.terms
    return None if terms is None else {"best_of": terms.best_of, "rated": terms.rated}


@pytest.mark.parametrize("case", MATCHES, ids=name_of)
def test_a_match_shows_the_sides_the_case_states(case: dict[str, Any]) -> None:
    sides = [[player.hex() for player in side] for side in shown(case["body"]).sides]
    assert sides == case["shows"]["sides"]


@pytest.mark.parametrize("case", MATCHES, ids=name_of)
def test_a_match_shows_the_terms_the_case_states(case: dict[str, Any]) -> None:
    assert terms_of(shown(case["body"])) == case["shows"]["terms"]


@pytest.mark.parametrize("case", NOT_MATCHES, ids=name_of)
def test_a_body_that_is_no_match_raises_value_error(case: dict[str, Any]) -> None:
    with pytest.raises(ValueError):
        shown(case["body"])
