"""The committed api/contract/users.json is what the endpoint makes now (users_contract.py)."""

from tests.database import Database
from tests.v1.users_contract import CONTRACT, contract_of, contract_records, written
from tests.v1.users_support import put, users_client


def test_the_contract_documents_are_current(database: Database) -> None:
    put(database, contract_records())
    with users_client(database) as client:
        made = written(contract_of(client))
    assert made == CONTRACT.read_text(), "stale: run ./bin/mise run api:users-contract"
