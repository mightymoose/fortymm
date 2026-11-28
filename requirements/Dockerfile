# Build context is the repo root (see docker-compose.yml).
FROM ubuntu:22.04

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl libicu70 \
 && rm -rf /var/lib/apt/lists/*

# bin/mise localizes all mise state to /app/.mise, so tools are baked into the image.
WORKDIR /app
COPY bin/mise bin/mise
COPY requirements/mise.toml requirements/mise.toml
RUN cd requirements && /app/bin/mise install

# The oracle explorer's dependencies (oracle/). Compose mounts requirements/ over /app/requirements,
# so the venv lives outside it. uv uses mise's Python rather than downloading its own.
ENV UV_PYTHON_DOWNLOADS=never UV_PROJECT_ENVIRONMENT=/opt/oracle/.venv
COPY requirements/oracle/pyproject.toml requirements/oracle/uv.lock requirements/oracle/
RUN cd requirements && /app/bin/mise exec -- uv sync --project oracle --locked --no-install-project

WORKDIR /app/requirements
ENTRYPOINT ["/app/bin/mise", "exec", "--", "/app/requirements/scripts/verify.sh"]
