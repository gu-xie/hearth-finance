# syntax=docker/dockerfile:1

FROM node:22-slim AS frontend-builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@12.29.0 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY index.html tsconfig.json vite.config.ts ./
COPY public ./public
COPY src ./src
RUN pnpm build

FROM rust:1-bookworm AS rust-builder
ARG TARGETARCH
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        pkg-config \
        perl \
        make \
        gcc \
        libc6-dev \
    && rm -rf /var/lib/apt/lists/*

COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
RUN --mount=type=cache,id=hearth-cargo-registry,target=/usr/local/cargo/registry \
    --mount=type=cache,id=hearth-cargo-target-${TARGETARCH},target=/app/target \
    cargo build --release --locked -p hearth-server \
    && cp /app/target/release/hearth-server /usr/local/bin/hearth-server

FROM debian:bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
    && rm -rf /var/lib/apt/lists/*

RUN groupadd --gid 10001 hearth \
    && useradd --uid 10001 --gid 10001 --home-dir /app --shell /usr/sbin/nologin --no-create-home hearth \
    && mkdir -p /app /data \
    && chown -R hearth:hearth /app /data

COPY --from=rust-builder /usr/local/bin/hearth-server /usr/local/bin/hearth-server
COPY --from=frontend-builder --chown=hearth:hearth /app/dist /app/dist

ENV HEARTH_HOST=0.0.0.0 \
    HEARTH_PORT=8080 \
    HEARTH_DB_PATH=/data/hearth.db \
    HEARTH_STATIC_DIR=/app/dist \
    RUST_LOG=hearth_server=info,tower_http=info

EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -fsS http://127.0.0.1:8080/healthz || exit 1

USER hearth

ENTRYPOINT ["/usr/local/bin/hearth-server"]
