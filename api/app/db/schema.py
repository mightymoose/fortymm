"""The tables the app reads and writes, for SQLAlchemy Core queries.

The migrations (`migrations/versions/`) make the tables and everything the database enforces;
these definitions only name the columns.
"""

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    DateTime,
    Integer,
    LargeBinary,
    MetaData,
    SmallInteger,
    Table,
    Text,
)

metadata = MetaData()

records = Table(
    "records",
    metadata,
    Column("record_id", LargeBinary, primary_key=True),
    Column("kind", SmallInteger, nullable=False),
    Column("signer_key", LargeBinary, nullable=False),
    Column("body", LargeBinary, nullable=False),
    Column("signature", LargeBinary, nullable=False),
    Column("arrival_number", BigInteger, nullable=False),
    Column("arrived_at", DateTime(timezone=True), nullable=False),
    Column("answer", Text, nullable=False),
    Column("reason_code", Integer),
    Column("good_until", DateTime(timezone=True)),
)

server_epoch = Table(
    "server_epoch",
    metadata,
    Column("only_row", Boolean, primary_key=True),
    Column("epoch", BigInteger, nullable=False),
)
