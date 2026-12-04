# api

FastAPI on Python, managed with uv. Runs only in Docker (see the root `CLAUDE.md`); never run `python`, `uv` or `pip` on the host.

- Dev server: `./bin/mise run api:dev` (reloads on change; docs at `/api/docs`).
- uv: `./bin/mise run api:uv -- <args>` (e.g. `add <pkg>`, `add --dev <pkg>`). Rebuild the image afterwards: `docker compose build api`.
- App is in `app/`; the entry point is `app/main.py`. Every route goes under `/api` (the `APIRouter` prefix): the web client's Vite dev server proxies `/api` here unchanged.
- Versioned routes go in `app/v1/` (one module per resource, each with its own `APIRouter`), mounted at `/api/v1`. Responses are typed: wrap the payload model in `Document[T]` from `app/jsonapi.py`, which serializes as `{"data": ...}`.
- OpenAPI: `openapi.json` is committed. After changing any route or model, run `./bin/mise run api:openapi`, then `./bin/mise run web-client:api-client` to regenerate the web client's typed fetch, and commit the result. Verify fails if it is stale (drift), and if `oasdiff breaking` finds a breaking change against `main`'s spec (as of where the branch split off).
- The Rust core: `import fortymm_core` (stub: `core/bindings/python/fortymm_core.pyi`). The image installs it from the `core-python` build context, outside `uv.lock`, so a `uv sync` in a running container removes it until the next `docker compose build api`.
- Tests: pytest with FastAPI's `TestClient`, in `tests/`. One assertion per test. `./bin/mise run api:test`. The core's generated cases (`core/vectors`) are mounted at `/opt/fortymm-core/cases` by `api:test` and `verify` only, never copied into the image, which is also the production image.
- Database: PostgreSQL (the `db` service) through SQLAlchemy's async Core on asyncpg; `app/db/`. Tables are named in `app/db/schema.py` and made by Alembic migrations in `migrations/versions/`, written by hand: what the database enforces itself (triggers, checks, grants) is plain SQL in `op.execute`. New migration: `./bin/mise run api:migration -- "<what it does>"`; apply: `./bin/mise run api:migrate`. Database tests (`tests/db/`) each get their own copy of a database made by the migrations alone (`tests/conftest.py`). `./bin/mise run api:migration-mutants` checks they catch each wrong version of the records migration in `mutants/migration/`.
- Lint and format: ruff. Typecheck: mypy (strict). `./bin/mise run verify` runs all of them.
