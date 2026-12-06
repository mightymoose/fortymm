"""The committed api/contract/players.json is what the endpoint makes now (players_contract.py)."""

from tests.database import Database
from tests.v1.players_contract import CONTRACT, contract_of, contract_records, written
from tests.v1.players_support import players_client, put


def test_the_contract_documents_are_current(database: Database) -> None:
    put(database, contract_records())
    with players_client(database) as client:
        made = written(contract_of(client))
    assert made == CONTRACT.read_text(), "stale: run ./bin/mise run api:players-contract"
