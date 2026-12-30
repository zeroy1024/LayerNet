FROM node:26.15.1-bookworm-slim AS web
WORKDIR /build/web
RUN npm install --prefix /opt/pnpm pnpm@12.30.1
ENV PATH="/opt/pnpm/node_modules/.bin:$PATH"
COPY web/package.json web/pnpm-lock.yaml web/pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
RUN pnpm run build

FROM rust:1.95-bookworm AS toolchain
FROM toolchain AS server
WORKDIR /build
ENV CARGO_NET_GIT_FETCH_WITH_CLI=true
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    apt-get update && apt-get install -y --no-install-recommends protobuf-compiler libprotobuf-dev
COPY Cargo.toml Cargo.lock ./
COPY crates ./crates
COPY migrations ./migrations
COPY docs/openapi.json ./docs/openapi.json
COPY --from=web /build/web/dist ./web/dist
RUN cargo build --release --locked -p layernet-server

FROM scratch AS notices
COPY LICENSE THIRD_PARTY_NOTICES.md THIRD_PARTY_NOTICES.zh-CN.md /
COPY licenses/GPL-3.0.txt licenses/LGPL-3.0.txt /licenses/
COPY web/public/assets/third-party.html /web/public/assets/

FROM debian:bookworm-slim AS runtime
COPY --from=notices / /usr/share/doc/layernet/
COPY --from=toolchain /etc/ssl/certs/ca-certificates.crt /etc/ssl/certs/ca-certificates.crt
ENV LAYERNET_DB=/data/managed.db \
    LAYERNET_HTTP_ADDR=0.0.0.0:18080 \
    LAYERNET_ET_ADDR=0.0.0.0:22020
EXPOSE 18080 22020
STOPSIGNAL SIGINT
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD ["/usr/local/bin/layernet-server", "healthcheck"]
ENTRYPOINT ["/usr/local/bin/layernet-server"]

# This target uses the tested archive contents. No RUN or emulation is required.
FROM runtime AS packaged
ARG TARGETARCH
COPY --chmod=0755 release/bin/${TARGETARCH}/layernet-server /usr/local/bin/layernet-server

# Keep source builds as the default for make build and Compose.
FROM runtime AS local
COPY --from=server /build/target/release/layernet-server /usr/local/bin/layernet-server
