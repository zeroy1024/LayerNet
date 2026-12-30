<p align="center"><img src="web/public/mark.svg" width="64" height="64" alt=""></p>
<h1 align="center">LayerNet</h1>
<p align="center"><strong>Self-hosted network management for EasyTier</strong><br>
See how your nodes connect, preview a change, and verify what each client applied.</p>

<p align="center">
  <a href="https://github.com/zeroy1024/LayerNet/releases"><img src="https://img.shields.io/github/v/release/zeroy1024/LayerNet?label=release" alt="Latest release"></a>
  <a href="https://github.com/zeroy1024/LayerNet/actions/workflows/ci.yml"><img src="https://github.com/zeroy1024/LayerNet/actions/workflows/ci.yml/badge.svg?branch=main" alt="CI on main"></a>
  <a href="https://github.com/EasyTier/EasyTier/releases/tag/v2.7.2"><img src="https://img.shields.io/badge/EasyTier-2.7.2-165dff" alt="EasyTier 2.7.2"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-167d65" alt="Apache 2.0"></a>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>
<p align="center">
  <a href="#quick-start">Quick start</a> · <a href="#connect-two-nodes">Connect two nodes</a> · <a href="#explore-the-console">Screenshots</a> · <a href="docs/README.md">Documentation</a> · <a href="docs/migration.md">Migrate from ET Web</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <img src="docs/assets/overview.png" width="100%" alt="LayerNet overview with a six-node topology, throughput chart and per-node traffic">
</picture>

LayerNet runs the web console, API, and optional Gateway in **one Rust process**. The official [EasyTier](https://github.com/EasyTier/EasyTier) 2.7.2 clients build tunnels and carry traffic. They connect directly to LayerNet without an extra agent or an ET Web installation.

- **Trace a slow connection.** Compare the chosen path with available direct channels. Check latency, packet loss, and relay use in each direction.
- **Roll out a network change.** Set defaults and per-node overrides, preview the affected nodes, then check client reports or restore an earlier revision.
- **Share private resources.** Advertise subnets, select exit nodes, forward TCP and UDP ports, and check firewall decisions. Enroll WireGuard devices with separate address pools.

## Quick start

Use Git and Docker Compose v2. Generate a token with `openssl rand -hex 16`, save it in a password manager, and replace `<admin-token>` below. LayerNet accepts 32–256 visible ASCII characters.

```sh
git clone https://github.com/zeroy1024/LayerNet.git
cd LayerNet
export LAYERNET_ADMIN_TOKEN='<admin-token>'
docker compose -f deploy/compose.yaml up -d
```

Open **[the console](http://127.0.0.1:18080/)** on the Docker host and sign in with that token. The interface is in Simplified Chinese. Both documentation sets use the same navigation order.

| Compose default | What to check |
| --- | --- |
| `127.0.0.1:18080` | The web console and API listen on the host's loopback interface. |
| `22020/tcp` | EasyTier management and Gateway share this published port. Restrict access to trusted networks. |
| `deploy/data/` | Keep this directory across upgrades. It contains the SQLite database and backups, including private keys. |

> [!IMPORTANT]
> Before exposing TCP 22020, review the [management channel's trust model](deploy/README.md#direct-et-management). EasyTier 2.7.2 encrypts the connection but cannot verify a preconfigured server identity.

[Pin an image or build locally](deploy/README.md#docker-compose) · [Install a Linux binary](deploy/README.md#linux-binary-and-systemd) · [Use PostgreSQL](deploy/README.md#postgresql) · [Back up before upgrading](docs/backup.md)

## Connect two nodes

1. Under **System → Gateway** (系统 → Gateway), enter an address both devices can reach before joining. Enable Gateway for discovery or [configure manual peers](docs/guide.md#mesh-and-relays). Traffic relay is optional.
2. Create a network in the network picker. Choose a private or shared IPv4 subnet that does not overlap your LANs or VPN pools.
3. In **Nodes → Enroll node** (节点 → 接入节点), issue one credential per device. Run its generated command or enter its configuration server URL in the official client with secure mode enabled. Keep each command private.
4. When both nodes are online and synced, open **Connections → Topology** (连接 → 网络拓扑). Reach a known service on the other node's virtual IP to [verify the data path](docs/guide.md#connect-two-nodes).

## Explore the console

| [Network topology](docs/assets/topology.png) | [Path analysis](docs/assets/path.png) |
| :---: | :---: |
| [![Subnets and VPNs attached to gateways](docs/assets/topology.png)](docs/assets/topology.png) | [![Bidirectional channel reports and TCP and UDP latency trends](docs/assets/path.png)](docs/assets/path.png) |
| **[Node management](docs/assets/nodes.png)** | **[WireGuard VPN](docs/assets/vpn.png)** |
| [![Roles, addresses and configuration sources](docs/assets/nodes.png)](docs/assets/nodes.png) | [![Device assignments and VPN gateways](docs/assets/vpn.png)](docs/assets/vpn.png) |

*The screenshots show Orbit Demo, a fictional six-node network with simulated traffic. Select an image for the full view.*

## Documentation

| Goal | Start here |
| --- | --- |
| Run a network | [User guide](docs/guide.md) · [Deployment](deploy/README.md) · [ET Web migration](docs/migration.md) |
| Operate the server | [Monitoring](deploy/monitoring/README.md) · [Backup and recovery](docs/backup.md) · [Storage](docs/storage.md) |
| Integrate or contribute | [API reference](docs/contract.md) · [OpenAPI](docs/openapi.json) · [Architecture](docs/architecture.md) · [All docs](docs/README.md) |

For [local development](deploy/dev/README.md), use GNU Make and Docker. Run `make dev` and get the local credentials with `make login`. On Linux ARM64 with TUN support, `make preview` connects eight demo clients.

[Report a bug](https://github.com/zeroy1024/LayerNet/issues) with the version, deployment method, and steps to reproduce. Remove enrollment URLs, tokens, private keys, and WireGuard profiles first.

## License and credits

LayerNet is an independent project built on EasyTier. Thanks to its community for the networking engine and protocol libraries. LayerNet code uses [Apache-2.0](LICENSE). The linked EasyTier libraries retain [LGPL-3.0](licenses/LGPL-3.0.txt). See [third-party notices and rebuilding](THIRD_PARTY_NOTICES.md).
