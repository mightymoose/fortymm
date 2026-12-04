#!/bin/bash
# Runs once, when the db volume is new (the postgres image's /docker-entrypoint-initdb.d).
# Roles belong to the whole server, not to one database, so they are made here; everything inside
# a database (tables, triggers, grants) comes from the api's Alembic migrations.
set -euo pipefail

psql -v ON_ERROR_STOP=1 --username postgres --dbname postgres <<'SQL'
-- Owns the schema and runs the migrations. CREATEDB: the api tests make a scratch database per
-- test. pg_signal_backend: so they can drop one while the app's connections are still closing.
CREATE ROLE fortymm_owner LOGIN CREATEDB PASSWORD 'fortymm_owner';
GRANT pg_signal_backend TO fortymm_owner;
-- What the app connects as. The migrations grant it only reading and inserting.
CREATE ROLE fortymm_app LOGIN PASSWORD 'fortymm_app';
-- Storing a record holds the arrival counter's lock until commit, so an app connection left idle
-- inside a transaction would stop every other store. The server ends such a connection, which
-- rolls its transaction back and frees the lock. Storing never waits on anything outside the
-- database mid-transaction, so 5 seconds idle means something is stuck. This guards against a
-- stuck app, not a hostile one: a session can turn the setting off for itself, and one that
-- stays busy (not idle) while holding the lock is not ended.
ALTER ROLE fortymm_app SET idle_in_transaction_session_timeout = '5s';
CREATE DATABASE fortymm OWNER fortymm_owner;
SQL
