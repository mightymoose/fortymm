from collections.abc import Iterator

import pytest

from tests.database import (
    Database,
    create_database,
    drop_database,
    migrate,
    new_name,
    scratch_database,
)


@pytest.fixture(scope="session")
def migrated_template() -> Iterator[str]:
    """A new, empty database brought up by the migrations alone: every test's starting point."""
    name = new_name("test_template")
    create_database(name)
    try:
        migrate(name)
        yield name
    finally:
        drop_database(name)


@pytest.fixture
def database(migrated_template: str) -> Iterator[Database]:
    """A copy of the migrated template, for this test only."""
    with scratch_database(migrated_template) as db:
        yield db
