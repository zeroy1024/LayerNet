<h1 align="center"><img src="web/public/mark.svg" width="29" height="29" alt=""> LayerNet</h1>

<p align="center">
  <strong>A lightweight, self-hosted control plane for EasyTier</strong><br>
  Manage networks, trace connections and preview configuration changes in one console.
</p>

<p align="center">
  <a href="https://github.com/EasyTier/EasyTier"><code>EasyTier 2.7.2</code></a>
  <a href="LICENSE"><code>Apache-2.0</code></a>
</p>

<p align="center">
  <a href="README.md">简体中文</a> · <strong>English</strong>
  <br>
  <a href="#quick-start">Quick start</a> · <a href="#connect-your-first-nodes">Nodes</a> · <a href="docs/README.md">Docs</a> · <a href="docs/migration.md">Migration</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <img src="docs/assets/overview.png" width="100%" alt="Orbit Demo overview with a six-node topology and live throughput">
</picture>

## Why LayerNet?

Both devices are online, but transfers to your NAS are slow. Select the link between the nodes on the topology map to see whether they connect directly or through a relay. Compare latency and packet loss in each direction, then check the next hop to narrow down the problem.

If you need to change a subnet route, preview which nodes it will affect. After publishing, check the configuration each client actually applied. You can also preview and restore an earlier revision.

- **Networks and nodes.** Issue separate credentials for each device. Manage addresses, DNS and network defaults centrally, with overrides for individual nodes.
- **Routing and access control.** Advertise subnets, select exit nodes and forward TCP or UDP ports. Set firewall rules and check which rule would match a connection.
- **WireGuard VPN.** Assign phones and laptops fixed IPs from a dedicated pool, choose a gateway for each device and export its profile.
- **Operations and recovery.** Monitor the control plane, review alerts and optionally collect Prometheus metrics. SQLite backups run daily by default and keep the last 30 automatic snapshots.

## Screenshots

| Topology · Direct links, relays and subnets | Nodes · Overrides and sync status |
| :---: | :---: |
| [![Subnet routes and VPN networks attached to gateways](docs/assets/topology.png)](docs/assets/topology.png) | [![Node roles, virtual addresses and configuration sources](docs/assets/nodes.png)](docs/assets/nodes.png) |
| **Path analysis · Latency and next hops** | **WireGuard VPN · Devices and gateways** |
| [![Channel reports from both ends and the source routing table](docs/assets/path.png)](docs/assets/path.png) | [![Device access and gateway assignments in a VPN address pool](docs/assets/vpn.png)](docs/assets/vpn.png) |

*The console and detailed guides are in Simplified Chinese. These screenshots show a six-node demo with simulated links, traffic and VPN devices. Select an image to enlarge it.*

## Quick start

One Rust process serves the web console, management API and Gateway. LayerNet uses SQLite by default and also supports [PostgreSQL](deploy/README.md#postgresql).

### Docker Compose (recommended)

Install Docker with Compose v2. To deploy the prebuilt GHCR image (`ghcr.io/zeroy1024/layernet:latest`, or pin a specific version in [deploy/compose.yaml](deploy/compose.yaml) / `LAYERNET_IMAGE`), set the admin token (32–256 printable ASCII characters; generate one with `openssl rand -hex 16`) and start:

```sh
# Generate and save a 32-char token with: openssl rand -hex 16
export LAYERNET_ADMIN_TOKEN='<paste-generated-token>'
docker compose -f deploy/compose.yaml up -d
```

To build from local source instead (requires Docker BuildKit), use [deploy/compose.build.yaml](deploy/compose.build.yaml):

```sh
export LAYERNET_ADMIN_TOKEN='<paste-generated-token>'
docker compose -f deploy/compose.build.yaml up -d --build
```

Open [http://127.0.0.1:18080](http://127.0.0.1:18080/) and sign in with `LAYERNET_ADMIN_TOKEN`. Compose binds port `18080` to `127.0.0.1` by default, exposes `22020` for EasyTier nodes, and stores data in `./data`. Protect your database and snapshots—they contain network secrets and private keys. See [backup and offline recovery](docs/backup.md).

### Linux binary (amd64 and arm64)

See [native builds and systemd](deploy/README.md#linux-单文件与-systemd) to build from source or install a service. If your release provides a [Linux archive for your architecture](docs/release.md#下载与核对), verify, extract, set `LAYERNET_ADMIN_TOKEN` and run `./layernet-server`.

## Connect your first nodes

1. **Set the endpoint.** EasyTier management and Gateway share `127.0.0.1:22020` by default. For remote devices, [configure the listener and firewall](deploy/README.md#et-管理直连). In **System → Gateway** (系统 → Gateway), enter an address the devices can reach before joining the network.
2. **Create a network.** Use the network picker at the top. Choose a private IPv4 subnet or a subnet within `100.64.0.0/10`. Avoid overlaps with existing routes and VPN pools. Enable [Gateway](deploy/README.md#gateway) for peer discovery or set [manual peers](docs/guide.md#组网与中继). Gateway and traffic relay are off by default. Discovery works with relay disabled.
3. **Enroll each device.** Go to **Nodes → Add node** (节点 → 接入节点). Run the command generated for that device, or set its configuration server address in the official client and enable secure mode. Keep the command private. It contains a long-lived credential.
4. **Check connectivity.** Once both nodes are online and synced, inspect **Connections → Topology** (连接 → 网络拓扑). Try reaching a known service at the other node’s virtual IP. [Online status confirms only the management connection](docs/guide.md#接入两个节点).

> **Before exposing the management port**, review the [connection security notes](deploy/README.md#et-管理直连). LayerNet requires encryption, but EasyTier 2.7.2 clients cannot verify the expected server identity. Use a trusted management channel if you need that guarantee.

## How LayerNet works with EasyTier

LayerNet is an independent project built on [EasyTier](https://github.com/EasyTier/EasyTier). Official **2.7.2** clients connect directly, with no extra agent or ET Web instance required. LayerNet manages configuration while EasyTier clients establish tunnels and carry traffic.

Already using ET Web? The [migration guide](docs/migration.md) explains how to start a separate network or retain an existing network identity. Avoid pointing two control planes at the same instance.

## Documentation and development

[User guide](docs/guide.md) · [Deployment and upgrades](deploy/README.md) · [Monitoring](deploy/monitoring/README.md) · [OpenAPI](docs/openapi.json) · [Releases](docs/release.md)

Development requires Git, GNU Make and a local Docker engine. Run `make dev` to start the development services and `make login` to view local credentials. On a Linux ARM64 Docker engine with TUN support, `make preview` connects eight demo nodes. See [development and testing](deploy/dev/README.md).

Issues and pull requests are welcome. Include the version, deployment method and steps to reproduce. Redact enrollment URLs, tokens, keys and WireGuard profiles.

## License and credits

Thanks to the EasyTier community for the networking engine and protocol libraries. LayerNet’s own code is licensed under [Apache-2.0](LICENSE). The linked EasyTier core and protocol libraries retain their [LGPL-3.0](licenses/LGPL-3.0.txt) license. See [third-party notices and rebuild instructions](THIRD_PARTY_NOTICES.md).
