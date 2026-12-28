# No checkout, credentials or host build outputs enter these images.
FROM node:26.15.1-bookworm-slim AS node
RUN npm install --prefix /opt/pnpm pnpm@12.30.1

FROM rust:1.95-bookworm AS base
RUN sed -i 's|http://deb.debian.org|https://deb.debian.org|g' /etc/apt/sources.list.d/debian.sources
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /work

FROM base AS tools
RUN apt-get update && apt-get install -y --no-install-recommends protobuf-compiler libprotobuf-dev
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /opt/pnpm /opt/pnpm
ENV PATH="/opt/pnpm/node_modules/.bin:$PATH" CARGO_HOME=/cache/cargo CARGO_NET_GIT_FETCH_WITH_CLI=true CI=true

FROM base AS et
RUN apt-get update && apt-get install -y --no-install-recommends iproute2 wireguard-tools nftables iptables
RUN curl -q -fsSL --proto '=https' --proto-redir '=https' --max-time 180 \
    https://github.com/EasyTier/EasyTier/releases/download/v2.7.2/easytier-linux-aarch64-v2.7.2.zip -o /opt/et.zip && \
    echo "61e122eb92a778f8128629ebf4e606ba9f16adf1ca734e0b8a120cef0cd22234  /opt/et.zip" | sha256sum -c - && \
    python3 -c "import zipfile,pathlib; z=zipfile.ZipFile('/opt/et.zip'); [(p.write_bytes(z.read('easytier-linux-aarch64/'+p.name)),p.chmod(0o755)) for p in map(pathlib.Path,['/usr/local/bin/easytier-core','/usr/local/bin/easytier-cli'])]" && \
    easytier-core --version
ENV HOME=/tmp
WORKDIR /tmp

FROM tools AS check
RUN rustup component add rustfmt clippy

FROM tools AS browser
RUN apt-get update && apt-get install -y --no-install-recommends chromium fonts-noto-cjk
COPY --from=et /usr/local/bin/easytier-core /usr/local/bin/easytier-core

# Only the ephemeral network-test driver has a local Docker socket.
FROM docker:27.5.1-cli AS cli
FROM base AS driver
COPY --from=cli /usr/local/bin/docker /usr/local/bin/docker

# The test build streams just this Dockerfile and the embedded Linux binary.
FROM et AS lab
LABEL org.layernet.lab="et272"
COPY layernet-server /usr/local/bin/layernet-server
RUN layernet-server --version
CMD ["sleep","infinity"]
