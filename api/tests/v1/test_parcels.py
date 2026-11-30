from collections.abc import Iterator

import pytest
from fastapi.testclient import TestClient
from httpx2 import Response

from app.main import app
from app.services.parcels import (
    PLACEHOLDER_STAMP,
    Holds,
    Ingested,
    ParcelsService,
    Refused,
)

client = TestClient(app)

PARCEL = b"\x01\x02\x03"
RECORD_ID = bytes(range(32))


def send(query: str = "", body: bytes = PARCEL) -> Response:
    return client.post(
        f"/api/v1/parcels{query}",
        content=body,
        headers={"content-type": "application/octet-stream"},
    )


def post(query: str = "") -> dict[str, object]:
    result: dict[str, object] = send(query).json()
    return result


class FakeParcels(ParcelsService):
    def __init__(self, ingested: Ingested) -> None:
        self.ingested = ingested
        self.received: list[tuple[bytes, int | None]] = []

    async def ingest(self, parcel: bytes, epoch: int | None) -> Ingested:
        self.received.append((parcel, epoch))
        return self.ingested


@pytest.fixture
def fake() -> Iterator[FakeParcels]:
    parcels = FakeParcels(
        Ingested(
            answers=[Holds(RECORD_ID), Refused(RECORD_ID, reason=3)],
            stamp=PLACEHOLDER_STAMP,
            epoch=1,
        )
    )
    app.dependency_overrides[ParcelsService] = lambda: parcels
    yield parcels
    app.dependency_overrides.clear()


def test_posting_a_parcel_responds_ok() -> None:
    assert send().status_code == 200


def test_posting_a_parcel_answers_no_records() -> None:
    assert post()["data"] == []


def test_posting_a_parcel_carries_the_stamp_as_hex() -> None:
    assert post()["meta"]["stamp"] == "0000000000000000"  # type: ignore[index]


def test_posting_a_parcel_carries_the_server_s_epoch() -> None:
    assert post()["meta"]["epoch"] == 1  # type: ignore[index]


def test_the_posted_bytes_reach_ingest_unchanged(fake: FakeParcels) -> None:
    post("?epoch=3")
    assert fake.received[0][0] == PARCEL


def test_the_device_s_epoch_reaches_ingest(fake: FakeParcels) -> None:
    post("?epoch=3")
    assert fake.received[0][1] == 3


def test_a_device_that_never_heard_an_epoch_reaches_ingest_with_none(fake: FakeParcels) -> None:
    post()
    assert fake.received[0][1] is None


def test_epoch_0_is_rejected() -> None:
    assert send("?epoch=0").status_code == 422


def test_a_negative_epoch_is_rejected() -> None:
    assert send("?epoch=-1").status_code == 422


def test_a_non_integer_epoch_is_rejected() -> None:
    assert send("?epoch=2.5").status_code == 422


def test_a_held_record_is_answered_holds(fake: FakeParcels) -> None:
    assert post()["data"][0] == {  # type: ignore[index]
        "type": "record",
        "id": RECORD_ID.hex(),
        "attributes": {"answer": "holds"},
    }


def test_a_refused_record_is_answered_refused_with_its_reason_code(fake: FakeParcels) -> None:
    assert post()["data"][1] == {  # type: ignore[index]
        "type": "record",
        "id": RECORD_ID.hex(),
        "attributes": {"answer": "refused", "reason": 3},
    }


def test_the_served_contract_has_no_malformed_answer() -> None:
    schemas = client.get("/api/openapi.json").json()["components"]["schemas"]
    assert schemas["RecordAttributes"]["properties"]["answer"]["enum"] == [
        "holds",
        "applied",
        "retry_later",
    ]
