"""The records table, the arrival counter and the server's epoch.

What the database enforces itself is written here as plain SQL, since SQLAlchemy has no model for
it: records are never updated, deleted or truncated; a record id is the SHA-256 of its body; and
each record gets its arrival number and time of arrival from `issue_arrival`, under a lock held
until commit, so numbers follow commit order with no gaps and times never run backwards.

Error codes the database raises (SQLSTATE), so callers can tell the causes apart:
  FM001  the clock went backwards: it reads earlier than the last stored arrival
  FM010  no arrival was issued for this record in this transaction
  FM011  the row's arrival number or time differs from the one issued
  FM012  the arrival number is not the next one
  FM013  the time of arrival is later than the clock
  FM014  the time of arrival is earlier than the last stored one
  FM020  update, delete or truncate of records

Revision ID: 0001
Revises:
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0001"
down_revision: str | None = None
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("""
        create table records (
          record_id      bytea       primary key,
          kind           smallint    not null,
          signer_key     bytea       not null,
          body           bytea       not null,
          signature      bytea       not null,
          arrival_number bigint      not null unique,
          arrived_at     timestamptz not null,
          answer         text        not null,
          reason_code    integer,
          good_until     timestamptz,
          constraint records_id_is_sha256_of_body check (record_id = sha256(body)),
          constraint records_signer_key_is_33_bytes check (octet_length(signer_key) = 33),
          constraint records_answer_is_stored_kind
            check (answer in ('holds', 'applied', 'refused')),
          constraint records_reason_only_when_refused
            check ((answer = 'refused') = (reason_code is not null))
        )
    """)

    # One row. last_*: the last stored arrival. issued_*: the arrival handed out by
    # issue_arrival in the transaction issued_in, not yet used by an insert. Only the two
    # functions below write it: the app's role has no privileges on it.
    op.execute("""
        create table arrival_counter (
          only_row        boolean     primary key default true check (only_row),
          last_number     bigint      not null,
          last_arrived_at timestamptz,
          issued_for      bytea,
          issued_number   bigint,
          issued_at       timestamptz,
          issued_in       xid8
        )
    """)
    op.execute("insert into arrival_counter (last_number) values (0)")

    # One row. The operator raises the epoch with every restore (design: honest limits).
    op.execute("""
        create table server_epoch (
          only_row boolean primary key default true check (only_row),
          epoch    bigint  not null check (epoch >= 1)
        )
    """)
    op.execute("insert into server_epoch (epoch) values (1)")

    # Both functions below run as the owner (security definer). pg_temp goes last in their
    # search path: otherwise a session's temporary tables come first, and a temporary
    # arrival_counter or records made by the caller would stand in for the real ones.
    #
    # Takes the counter lock (held until the transaction ends) and, unless the record is
    # already stored, reads the clock once and hands out the next number with that reading.
    # Returns nulls for a record already stored. The caller judges the record with the
    # reading, then inserts the row with exactly these values.
    op.execute("""
        create function issue_arrival(p_record_id bytea,
                                      out arrival_number bigint,
                                      out arrived_at timestamptz)
        language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
        declare
          c arrival_counter;
        begin
          select * into c from arrival_counter for update;
          -- A new statement, so it sees every record committed before the lock was granted.
          if exists (select 1 from records where record_id = p_record_id) then
            return;
          end if;
          arrived_at := clock_timestamp();
          if arrived_at < c.last_arrived_at then
            raise exception 'the clock went backwards: it reads %, before the last arrival at %',
              arrived_at, c.last_arrived_at
              using errcode = 'FM001';
          end if;
          arrival_number := c.last_number + 1;
          update arrival_counter
             set issued_for = p_record_id, issued_number = arrival_number,
                 issued_at = arrived_at, issued_in = pg_current_xact_id();
        end $$
    """)

    # Before each insert: the row must carry the arrival issued to this transaction for this
    # record, which must still be the next number and no later than the clock. Then the
    # counter moves on and the issue is used up.
    op.execute("""
        create function records_take_arrival() returns trigger
        language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
        declare
          c arrival_counter;
        begin
          select * into c from arrival_counter for update;
          if c.issued_in is distinct from pg_current_xact_id()
             or c.issued_for is distinct from new.record_id then
            raise exception 'no arrival was issued for this record in this transaction'
              using errcode = 'FM010';
          end if;
          if new.arrival_number is distinct from c.issued_number
             or new.arrived_at is distinct from c.issued_at then
            raise exception 'the arrival differs from the one issued'
              using errcode = 'FM011';
          end if;
          if new.arrival_number <> c.last_number + 1 then
            raise exception 'arrival number % is not the next one, %',
              new.arrival_number, c.last_number + 1
              using errcode = 'FM012';
          end if;
          if new.arrived_at > clock_timestamp() then
            raise exception 'the time of arrival % is later than the clock', new.arrived_at
              using errcode = 'FM013';
          end if;
          if new.arrived_at < c.last_arrived_at then
            raise exception 'the time of arrival % is before the last arrival at %',
              new.arrived_at, c.last_arrived_at
              using errcode = 'FM014';
          end if;
          update arrival_counter
             set last_number = new.arrival_number, last_arrived_at = new.arrived_at,
                 issued_for = null, issued_number = null, issued_at = null, issued_in = null;
          return new;
        end $$
    """)
    op.execute("""
        create trigger records_take_arrival before insert on records
          for each row execute function records_take_arrival()
    """)

    # Statement-level, so it fires even when no row matches. Stops every role, the owner
    # included, unless the trigger is first dropped or disabled.
    op.execute("""
        create function refuse_change() returns trigger
        language plpgsql as $$
        begin
          raise exception '% on % is refused: stored records never change', tg_op, tg_table_name
            using errcode = 'FM020';
        end $$
    """)
    op.execute("""
        create trigger records_refuse_change before update or delete or truncate on records
          for each statement execute function refuse_change()
    """)

    op.execute("revoke all on function issue_arrival(bytea) from public")
    op.execute("revoke all on function records_take_arrival() from public")
    op.execute("grant execute on function issue_arrival(bytea) to fortymm_app")
    op.execute("grant select, insert on records to fortymm_app")
    op.execute("grant select on server_epoch to fortymm_app")


def downgrade() -> None:
    op.execute("drop table records")
    op.execute("drop function records_take_arrival()")
    op.execute("drop function refuse_change()")
    op.execute("drop function issue_arrival(bytea)")
    op.execute("drop table arrival_counter")
    op.execute("drop table server_epoch")
