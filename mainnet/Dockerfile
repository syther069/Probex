# The exchange server as a container. Vercel builds it for the project whose root folder is `mainnet` (docs/mainnet/deployment.md).
# By hand, in this folder:  docker build -t probex-exchange .
# Written on a computer without a running Docker, so the first build is a test. No key and no address of a database is in here.
FROM rust:1.95-bookworm AS build
WORKDIR /build
# For the encryption library of the server (aws-lc).
RUN apt-get update && apt-get install -y --no-install-recommends cmake && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock ./
COPY core core
COPY server server
RUN cargo build --release --locked -p probex-server

FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/* \
  && useradd --system --no-create-home --uid 10001 probex
COPY --from=build /build/target/release/probex-server /usr/local/bin/probex-server
USER probex
# A container is reached from outside only when it listens on every address. On Vercel the setting PORT must be the same number.
ENV EXCHANGE_LISTEN=0.0.0.0:10000
EXPOSE 10000
CMD ["probex-server"]
