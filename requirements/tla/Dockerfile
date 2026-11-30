# Build context is the repo root (see docker-compose.yml).
FROM ubuntu:22.04

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/*

# bin/mise localizes all mise state to /app/.mise, so tools are baked into the image.
WORKDIR /app
COPY bin/mise bin/mise
COPY requirements/tla/mise.toml requirements/tla/mise.toml
RUN cd requirements/tla && /app/bin/mise install && /app/bin/mise ls

WORKDIR /app/requirements/tla
ENTRYPOINT ["/app/bin/mise", "exec", "--", "/app/requirements/tla/scripts/check.sh"]
