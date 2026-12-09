"""Raising the server's epoch: `raise_epoch(to)`, which only the schema's owner may run.

After a restore from a backup, the operator raises the epoch above any the server has ever given
out (design 7.4, honest limits), so every device offers again what the backup lost. The database
cannot know that number, since a restored backup holds an older one, so it is given, never worked
out: `raise_epoch` sets the epoch to `to` and refuses any `to` not higher than the epoch now. The
app's role cannot run it.

Error codes the database raises (SQLSTATE):
  FM030  the epoch given is not higher than the epoch now

Revision ID: 0002
Revises: 0001
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0002"
down_revision: str | None = "0001"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # The update takes the row's lock, so two raises at once are judged one after the other.
    op.execute("""
        create function raise_epoch(to_epoch bigint) returns bigint
        language plpgsql as $$
        declare now_epoch bigint;
        begin
          update server_epoch set epoch = to_epoch where epoch < to_epoch
            returning epoch into now_epoch;
          if now_epoch is null then
            select epoch into now_epoch from server_epoch;
            raise exception 'the epoch is %, and a raise must be higher: % is not',
              now_epoch, to_epoch using errcode = 'FM030';
          end if;
          return now_epoch;
        end $$
    """)
    op.execute("revoke all on function raise_epoch(bigint) from public")


def downgrade() -> None:
    op.execute("drop function raise_epoch(bigint)")
