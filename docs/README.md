# LayerNet documentation

**English** · [简体中文](README.zh-CN.md)

[Project home](../README.md) · [Deploy](../deploy/README.md) · [Connect two nodes](guide.md#connect-two-nodes)

## Install and operate

| I want to… | Start here |
| --- | --- |
| Try a local demo | [Container development and eight-node preview](../deploy/dev/README.md#from-development-to-preview) |
| Deploy on Linux | [Credentials](../deploy/README.md#startup-and-credentials) · [Docker Compose](../deploy/README.md#docker-compose) · [systemd](../deploy/README.md#linux-binary-and-systemd) |
| Connect remote devices | [ET management](../deploy/README.md#direct-et-management) · [Gateway](../deploy/README.md#gateway) · [Peers and relays](guide.md#mesh-and-relays) |
| Manage devices | [User guide](guide.md) · [VPN pools](guide.md#dedicated-vpn-pools) · [Authorization and revocation](contract.md#node-authorization-and-revocation) |
| Move from ET Web | [Choose a fresh network or preserve identities](migration.md) |
| Troubleshoot | [Connectivity checks](guide.md#connect-two-nodes) · [Health and alerts](../deploy/monitoring/README.md) · [Traffic metrics](contract.md#telemetry-and-traffic-sampling) |
| Undo a change | [Publish and roll back](guide.md#publish-and-roll-back) |
| Restore an instance | [SQLite backups](backup.md) · [Offline restore](backup.md#offline-restore) · [PostgreSQL](../deploy/README.md#postgresql) |

## Develop and integrate

- [Architecture and engine boundaries](architecture.md) · [Actions, packages and GHCR](release.md)
- [Development and testing](../deploy/dev/README.md) · [Network, NAT and VPN tests](../deploy/lab/README.md) · [Scripts](../scripts/README.md)
- [API and policy semantics](contract.md) · [OpenAPI 3.1](openapi.json) · [DERP map sample](derp-map.example.json)
- [Storage, sampling and benchmarks](storage.md) · [UI design](../web/DESIGN.md) · [Frontend notices](../web/public/assets/third-party.html)
- [License](../LICENSE) · [Third-party notices and rebuild instructions](../THIRD_PARTY_NOTICES.md)

## Repository map

| Directory | Responsibility |
| --- | --- |
| [.github](../.github/) | Workflows, build environment and Dependabot |
| [crates/layernet-core](../crates/layernet-core/) | Network policy, inheritance, references, addressing and engine input/output |
| [crates/layernet-easytier](../crates/layernet-easytier/) | EasyTier protocol, compilation, readback, telemetry and Gateway |
| [crates/layernet-server](../crates/layernet-server/) | HTTP API, management sessions, publishing, monitoring and maintenance |
| [web](../web/) | React console, static assets and browser tests |
| [migrations](../migrations/) | SQLite migrations and a separate [PostgreSQL directory](../migrations/postgres/) |
| [deploy](../deploy/) | Deployment templates, development containers, isolated labs and monitoring |
| [scripts](../scripts/) | Operations tools, controller tests and networking scripts |
| [docs](./) | Guides, API contracts and [screenshots](assets/) |
