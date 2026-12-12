"""The committed api/contract/matches.json is what the endpoint makes now (matches_contract.py)."""

from tests.database import Database
from tests.v1.matches_contract import (
    CONTRACT,
    contract_of,
    holding_the_contract_records,
    written,
)
from tests.v1.players_support import players_client


def test_the_contract_documents_are_current(database: Database) -> None:
    holding_the_contract_records(database)
    with players_client(database) as client:
        made = written(contract_of(client))
    assert made == CONTRACT.read_text(), "stale: run ./bin/mise run api:matches-contract"
