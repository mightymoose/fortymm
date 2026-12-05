"""POST /api/v1/parcels end to end: the endpoint, the core and real PostgreSQL (each scenario on
its own copy of the migrated database, tests/conftest.py), against the plain model in
tests/parcel_scenarios.py. After every post the reply, the full ledger (each stored record with
its answer and reason, kind, signer, body and signature, in arrival order) and the log lines
must be the model's."""

import asyncio
import logging
import time
from collections.abc import Iterator
from datetime import datetime, timedelta
from typing import Any

import fortymm_core
import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncEngine, create_async_engine
from sqlalchemy.pool import NullPool

from app.answers import Applied, Refused, StoredAnswer
from app.db import get_engine
from app.db.records import Judgment, NewRecord, store
from app.db.schema import records, server_epoch
from app.main import app
from app.settings import Settings, get_settings
from tests.database import Database
from tests.parcel_scenarios import (
    Logged,
    Observed,
    Reply,
    Row,
    Scenario,
    body_of,
    groups,
    model,
    ordinary,
    scenarios,
)
from tests.signed_cases import FLOOR

LOGGER = "app.parcels"


class Collect(logging.Handler):
    """Each line the parcels logger writes: what it is about, from its fields, then its level, and
    whether its message names what its fields say (the record and the reason, the player, or both
    epochs)."""

    def __init__(self) -> None:
        super().__init__(logging.DEBUG)
        self.lines: list[Logged] = []

    def emit(self, record: logging.LogRecord) -> None:
        fields = record.__dict__
        message = record.getMessage()

        def names(*parts: object) -> bool:
            return all(str(part) in message for part in parts)

        line: Logged
        if "parcel_epoch" in fields:
            epochs = (fields["parcel_epoch"], fields["server_epoch"])
            line = ("stale epoch", *epochs, record.levelname, names(*epochs))
        elif "player" in fields:
            ids = (fields["record_id"], fields["player"])
            line = ("unresolved player", *ids, record.levelname, names(*ids))
        elif "reason" in fields:
            what = (fields["record_id"], fields["reason"], fields["signer"])
            reasons = {"unknown kind": "does not know", "not judged yet": "does not judge yet"}
            reason = reasons.get(what[1], what[1])
            named = names(what[0], reason, what[2])
            line = ("failed check", *what, record.levelname, named)
        else:
            line = ("unexpected", message, record.levelname)
        self.lines.append(line)


def reply_of(status: int, document: dict[str, Any]) -> Reply:
    if status == 200:
        answers = tuple(
            (e["id"], e["attributes"]["answer"], e["attributes"].get("reason"))
            for e in document["data"]
        )
        return (status, answers, document["meta"]["epoch"], document["meta"]["stamp"])
    (error,) = document["errors"]
    meta = error.get("meta", {})
    if error["code"] == "wrong_environment":
        return (status, error["code"], meta["parcel_environment"], meta["server_environment"])
    if error["code"] == "parcel_too_large":
        return (status, error["code"], meta["max_bytes"])
    return (status, error["code"])


async def ledger_of(engine: AsyncEngine) -> tuple[Row, ...]:
    columns = (
        records.c.record_id,
        records.c.answer,
        records.c.reason_code,
        records.c.kind,
        records.c.signer_key,
        records.c.body,
        records.c.signature,
    )
    try:
        async with engine.connect() as conn:
            rows = await conn.execute(select(*columns).order_by(records.c.arrival_number))
            return tuple(
                Row(r[0].hex(), r[1], r[2], r[3], r[4].hex(), r[5].hex(), r[6].hex()) for r in rows
            )
    finally:
        await engine.dispose()


async def set_epoch(engine: AsyncEngine, epoch: int) -> None:
    try:
        async with engine.begin() as conn:
            await conn.execute(update(server_epoch).values(epoch=epoch))
    finally:
        await engine.dispose()


async def seed(engine: AsyncEngine, scenario: Scenario) -> None:
    """Stores the scenario's seeded records with their answers, as judging a request will."""
    try:
        for case, answer, reason in scenario.seeded:
            assert case.kind_number is not None and case.signer is not None
            record_id = fortymm_core.record_id(case.body)
            stored: StoredAnswer = (
                Applied(record_id) if answer == "applied" else Refused(record_id, reason or 0)
            )
            record = NewRecord(record_id, case.kind_number, case.signer, case.body, case.signature)

            def judged(_: datetime, answer: StoredAnswer = stored) -> Judgment:
                return Judgment(answer)

            await store(engine, record, judged)
    finally:
        await engine.dispose()


def pieces(body: bytes) -> Iterator[bytes]:
    for at in range(0, len(body), 65536):
        yield body[at : at + 65536]


def run_endpoint(database: Database, scenario: Scenario) -> list[Observed]:
    if scenario.server_epoch != 1:
        asyncio.run(set_epoch(create_async_engine(database.owner_url), scenario.server_epoch))
    if scenario.seeded:
        asyncio.run(seed(create_async_engine(database.app_url, poolclass=NullPool), scenario))
    engine = create_async_engine(database.app_url, poolclass=NullPool)
    collect = Collect()
    logger = logging.getLogger(LOGGER)
    logger.addHandler(collect)
    observed = []
    try:
        app.dependency_overrides[get_engine] = lambda: engine
        with TestClient(app) as client:
            for post in scenario.posts:
                if post.after_window:
                    time.sleep(scenario.budget_window + 0.5)
                environment = post.server_environment
                if environment is None:
                    environment = scenario.environment
                settings = Settings(
                    environment=environment,
                    budget_records=scenario.budget,
                    budget_window=timedelta(seconds=scenario.budget_window),
                )
                app.dependency_overrides[get_settings] = lambda s=settings: s
                body = body_of(post, environment)
                query = "" if post.epoch is None else f"?epoch={post.epoch}"
                collect.lines = []
                response = client.post(
                    f"/api/v1/parcels{query}",
                    content=pieces(body) if post.chunked else body,
                    headers={"content-type": "application/octet-stream"},
                )
                ledger = asyncio.run(
                    ledger_of(create_async_engine(database.app_url, poolclass=NullPool))
                )
                reply = reply_of(response.status_code, response.json())
                observed.append(Observed(reply, ledger, tuple(collect.lines)))
    finally:
        app.dependency_overrides.clear()
        logger.removeHandler(collect)
    return observed


GROUPS = groups()


def test_every_group_has_at_least_20_scenarios() -> None:
    assert [name for name, members in GROUPS.items() if len(members) < FLOOR] == []


def test_there_are_at_least_21_groups() -> None:
    assert len(GROUPS) >= 21


@pytest.mark.parametrize("scenario", scenarios(), ids=lambda s: s.name)
def test_after_each_post_the_reply_ledger_and_log_are_the_model_s(
    scenario: Scenario, database: Database
) -> None:
    assert run_endpoint(database, scenario) == model(scenario)


REPEATS = GROUPS["the same parcel twice"]


@pytest.mark.parametrize("scenario", REPEATS, ids=lambda s: s.name)
def test_the_same_parcel_posted_twice_gets_the_same_answers_and_stores_nothing_new(
    scenario: Scenario, database: Database
) -> None:
    first, second = run_endpoint(database, scenario)
    assert (second.reply, second.ledger) == (first.reply, first.ledger)


# ------------------------------------------------------------------------------------------------
# The record id from the core is the id the database computes.


def bodies() -> list[bytes]:
    return [case.body for pool in ordinary().values() for case in pool][: FLOOR + 10]


def test_there_are_at_least_20_bodies_for_the_id_check() -> None:
    assert len(bodies()) >= FLOOR


async def database_id(engine: AsyncEngine, body: bytes) -> bytes:
    try:
        async with engine.connect() as conn:
            digest: bytes = (
                await conn.execute(text("select sha256(:b)"), {"b": body})
            ).scalar_one()
            return digest
    finally:
        await engine.dispose()


@pytest.mark.parametrize("body", bodies(), ids=lambda b: b[:8].hex())
def test_the_core_s_record_id_is_the_database_s_sha256(body: bytes, database: Database) -> None:
    computed = asyncio.run(database_id(create_async_engine(database.app_url), body))
    assert fortymm_core.record_id(body) == computed


# ------------------------------------------------------------------------------------------------
# The query and the contract.

client = TestClient(app)


def send(query: str) -> int:
    body = fortymm_core.pack(3, [])
    return client.post(
        f"/api/v1/parcels{query}",
        content=body,
        headers={"content-type": "application/octet-stream"},
    ).status_code


def test_epoch_0_is_rejected() -> None:
    assert send("?epoch=0") == 422


def test_a_negative_epoch_is_rejected() -> None:
    assert send("?epoch=-1") == 422


def test_a_non_integer_epoch_is_rejected() -> None:
    assert send("?epoch=2.5") == 422


def schemas() -> dict[str, Any]:
    result: dict[str, Any] = client.get("/api/openapi.json").json()["components"]["schemas"]
    return result


def test_the_served_contract_has_no_malformed_answer() -> None:
    assert schemas()["RecordAttributes"]["properties"]["answer"]["enum"] == [
        "holds",
        "applied",
        "retry_later",
    ]


def responses() -> dict[str, Any]:
    result: dict[str, Any] = client.get("/api/openapi.json").json()["paths"]["/api/v1/parcels"][
        "post"
    ]["responses"]
    return result


def test_the_contract_documents_the_three_refusals() -> None:
    assert {"400", "413", "421"} <= set(responses())
