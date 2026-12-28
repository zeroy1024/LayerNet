# Dedicated Linux-only test environment. No host networking or host volumes.
FROM rust:1.95-bookworm AS tools
LABEL org.layernet.lab="toolchain"
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources && \
    apt-get -o Acquire::Retries=1 update && \
    apt-get install -y --no-install-recommends protobuf-compiler libprotobuf-dev iproute2 wireguard-tools nftables iptables && \
    apt-get clean

FROM tools AS sources
WORKDIR /build
ENV CARGO_HOME=/build/cargo
COPY .local/cargo/git/db/ cargo/git/db/
COPY .local/cargo/registry/cache/ cargo/registry/cache/
COPY .local/cargo/registry/index/ cargo/registry/index/
COPY Cargo.lock Cargo.toml ./
COPY crates/ crates/
COPY migrations/ migrations/
COPY docs/openapi.json docs/openapi.json
COPY web/dist/ web/dist/

# Export only the Linux x86_64 controller binary for disposable public tests.
# This optional cross-toolchain stays in the local builder.
FROM tools AS cross-tools
RUN rustup target add x86_64-unknown-linux-gnu && \
    apt-get -o Acquire::Retries=1 update && \
    apt-get install -y --no-install-recommends gcc-x86-64-linux-gnu libc6-dev-amd64-cross
FROM cross-tools AS cross
WORKDIR /build
ENV CARGO_HOME=/build/cargo \
    CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER=x86_64-linux-gnu-gcc \
    CC_x86_64_unknown_linux_gnu=x86_64-linux-gnu-gcc \
    AR_x86_64_unknown_linux_gnu=x86_64-linux-gnu-ar
COPY --from=sources /build/ /build/
RUN --network=none --mount=type=cache,target=/build/target,id=layernet-et272-cross-amd64 \
    cargo build --release --locked --offline -j 4 --target x86_64-unknown-linux-gnu -p layernet-server && \
    install -m755 target/x86_64-unknown-linux-gnu/release/layernet-server /usr/local/bin/layernet-server && \
    x86_64-linux-gnu-strip /usr/local/bin/layernet-server
FROM scratch AS controller-amd64
COPY --from=cross /usr/local/bin/layernet-server /layernet-server

FROM sources AS build
RUN --network=none --mount=type=cache,target=/build/target,id=layernet-et272-arm64 \
    cargo build --release --locked --offline -j 4 -p layernet-server && \
    install -m755 target/release/layernet-server /usr/local/bin/layernet-server

FROM tools AS runtime
LABEL org.layernet.lab="et272"
COPY --from=build /usr/local/bin/layernet-server /usr/local/bin/layernet-server
COPY .local/docker-lab/et-272.zip /opt/et.zip
RUN --network=none echo "61e122eb92a778f8128629ebf4e606ba9f16adf1ca734e0b8a120cef0cd22234  /opt/et.zip" | sha256sum -c - && \
    python3 -c "import zipfile,pathlib; z=zipfile.ZipFile('/opt/et.zip'); [(p.write_bytes(z.read('easytier-linux-aarch64/'+p.name)),p.chmod(0o755)) for p in map(pathlib.Path,['/usr/local/bin/easytier-core','/usr/local/bin/easytier-cli'])]" && \
    easytier-core --version && layernet-server --version
ENV PYTHONDONTWRITEBYTECODE=1 HOME=/tmp
WORKDIR /tmp
CMD ["sleep","infinity"]
