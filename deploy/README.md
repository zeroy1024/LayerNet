# Deploy LayerNet

**English** · [简体中文](README.zh-CN.md)

Choose [Docker Compose](#docker-compose) or [systemd](#linux-binary-and-systemd). For a local demo use the [isolated development environment](dev/README.md). These examples do not install a system service automatically.

The standalone binary binds HTTP and ET management to `127.0.0.1` by default. Docker binds `0.0.0.0` inside the container. Compose `ports:` controls host exposure. Gateway and ET management share one TCP port. Gateway and traffic relay both default off.

## Startup and credentials

All deployments enforce the same authentication and configuration rules. Remove obsolete `LAYERNET_MODE` and `LAYERNET_KEY_FILE` settings before upgrading. Legacy `lab` and master-key-encrypted databases are rejected. Leave their markers intact. Reuse reviewed lab drafts in a separate new database and issue new credentials.

| Variable | Meaning |
| --- | --- |
| `LAYERNET_HTTP_ADDR` | Console. Binary `127.0.0.1:18080`, Docker `0.0.0.0:18080`. |
| `LAYERNET_ET_ADDR` | ET management and Gateway. Binary `127.0.0.1:22020`, Docker `0.0.0.0:22020`. |
| `LAYERNET_DB` | Local SQLite file. Defaults to `.local/managed.db` or `/data/managed.db` in Docker. |
| `LAYERNET_POSTGRES_URL_FILE` | Private file containing one PostgreSQL URI. Takes precedence over `LAYERNET_DB`. |
| `LAYERNET_ADMIN_TOKEN` | **Required for startup.** Use 32–256 visible ASCII characters. Generate with `openssl rand -hex 16`. |
| `LAYERNET_BACKUP_MAX_AGE_SECONDS` | SQLite only. Positive integer overriding the default alert threshold of schedule interval plus two hours. Leaves the schedule unchanged. Monitor PostgreSQL backups separately. |
| `LAYERNET_METRICS_TOKEN_FILE` | Optional read-only collector credential file, mode `0600`. Use 32–256 visible ASCII characters distinct from the admin token. |

See [Monitoring](monitoring/README.md) for notifications and readiness. Collectors call `GET /api/v1/metrics` with `X-LayerNet: 1` and `Authorization: Bearer <metrics-token>`. Supply the file yourself.

The admin token comes only from the environment. Protect databases and snapshots containing network secrets, node private keys and WireGuard portal keys. Encrypt off-site transfers. ET settings can open listeners and alter virtual interfaces and routes. Check ports, firewall and routes on controlled hosts first.

## Docker Compose

Licenses and [notices](../THIRD_PARTY_NOTICES.md) live under `/usr/share/doc/layernet/` in the image. Both templates use standard port mappings and `./data:/data`, without `network_mode: host`. Set the required admin token first. Optional variables are commented out.

- [compose.yaml](compose.yaml) pulls `ghcr.io/zeroy1024/layernet:latest`. Pin an exact tag in production with `LAYERNET_IMAGE` or the image field.
- [compose.build.yaml](compose.build.yaml) requires Compose v2 and BuildKit with Dockerfile-specific ignore rules. Its context includes source, locks and licensing materials and excludes `.local`, prototypes and caches.

Generate and store the token securely, then set it in your environment or a private Compose `.env`. Run one of the startup commands.

```sh
# Generate and save a 32-character token
openssl rand -hex 16
export LAYERNET_ADMIN_TOKEN='<admin-token>'
# Start the prebuilt GHCR image
docker compose -f deploy/compose.yaml up -d
# Alternatively build from local source
docker compose -f deploy/compose.build.yaml up -d --build
```

Sign in at [127.0.0.1:18080](http://127.0.0.1:18080/) using `LAYERNET_ADMIN_TOKEN`. HTTP defaults to host loopback. For reverse proxy access, join the same Docker network or deliberately change the mapping to `"18080:18080"` with appropriate access controls. Port `22020` serves ET and Gateway. [Enroll your first nodes](../docs/guide.md).

Run only one controller. The image contains LayerNet alone. Before upgrading, [take an independent backup](../docs/backup.md). Keep the same data mount, environment and database backend. Set the new image tag, pull and recreate the service, then verify node synchronization. See [release checks](../docs/release.md).

## Linux binary and systemd

Prepare the [native toolchain](dev/README.md#native-builds) on the target architecture. Build the frontend before the Rust release from the repository root.

```sh
pnpm --dir web run build
cargo build --release --locked -p layernet-server
```

Set `LAYERNET_ADMIN_TOKEN` before running `./layernet-server`. For systemd, copy `target/release/layernet-server` to `/usr/local/bin/layernet-server`. Create `/etc/layernet/env` for root only (mode `0600`) with `LAYERNET_ADMIN_TOKEN=<admin-token>`. Review [layernet.service](layernet.service), install it under `/etc/systemd/system/` and start it. It uses a dynamic user and private `/var/lib/layernet` state directory, without TUN or host network administration privileges.

## Direct ET management

Official EasyTier 2.7.2 clients initiate connections to LayerNet. No extra agent, ET Web or enabled Gateway is required. For remote clients, use the image default or set `LAYERNET_ET_ADDR` in Compose or the binary's environment.

```sh
export LAYERNET_ET_ADDR=0.0.0.0:22020
```

- `0.0.0.0` listens on all IPv4 interfaces. Prefer a specific local IPv4 where practical. Allow only intended TCP sources. Keep HTTP and node RPC local. The sample systemd service permits loopback only. Add `Environment=` and `IPAddressAllow=` for each node's egress IP in a `[Service]` override.
- In System → Gateway set an endpoint clients can resolve and reach before joining, e.g. `et.example.com:22020`. If external TCP 443 maps to local 22020, advertise `et.example.com:443`. Use raw TCP passthrough. An HTTP reverse proxy cannot carry this protocol. An existing local forwarder allows a loopback listener with a separate advertised address.
- Verify the endpoint under System → Control plane → Version and endpoints. Issue and store one management URL per node. Set the configuration server and secure mode in the official client or copy the Linux/macOS startup command. It sets `ET_CONFIG_SERVER`, equivalent to the full URL passed with `-w`, and enables `--secure-mode=true`. Keep long-lived credentials out of shell history, logs and shared scripts.
- First successful enrollment binds the machine. Address changes update the Gateway connector and newly issued addresses. Update existing clients' host and port manually, retaining each credential. Rotate lost credentials offline. Revocation closes management connections. Existing data paths can remain active.

**Trust boundary.** Initial capability negotiation carries no node credential. LayerNet accepts authenticated heartbeats only over encryption. ET 2.7.2 uses [Noise NN](https://github.com/EasyTier/EasyTier/blob/2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c/easytier-core/src/tunnel/web_security.rs#L17-L19). Encryption protects against passive observation, but the client cannot authenticate the expected controller against active impersonation. If server identity verification is required, retain loopback and use a trusted management channel.

To close remote access, disable Gateway, clear its address, remove custom listener settings, restart and withdraw firewall exceptions and mappings. Remote nodes will lose that reconnection path.

Testing covers local integration and isolated Linux ARM64 Docker. Validate public Gateway access, long-running workloads and real migrations in the target environment.

## SQLite backup and recovery

Defaults are daily snapshots with 30 automatic copies. Adjust or download under System → Maintenance. Stop the server before `layernet-server restore`. See [backup and offline restore](../docs/backup.md#automatic-backups).

## PostgreSQL

SQLite remains the default. With PostgreSQL all settings, nodes, history, network and node keys, events and traffic samples share one database. **Changing connections does not migrate data.** There is no dual write. SQLite files and backups remain untouched. Rehearse migration and rollback before switching an existing installation. `stage-import` still requires a new SQLite file.

1. Give each instance a dedicated UTF-8 database and role allowed to create tables and indexes and alter its tables. A normal owner suffices without extensions or superuser rights. Run one controller per database. Sessions and live state belong to that process.
2. Store a single URI such as `postgresql://layernet@db.example.org/layernet?sslmode=verify-full` in a service-private file (`0600` or `0400`). Percent-encode any password in the user info. Chain and hostname checks default on. Use `sslrootcert` for a readable private CA PEM. Keep the URI out of `LAYERNET_DB`, arguments and logs.
3. Mount the file read-only and set `LAYERNET_POSTGRES_URL_FILE=/run/layernet/postgres.url` in Compose. For systemd use `LoadCredential=postgres.url:/etc/layernet/postgres.url` and `Environment=LAYERNET_POSTGRES_URL_FILE=%d/postgres.url`. Allow outbound access to a remote database in the loopback-only example.
4. Startup runs [PostgreSQL migrations](../migrations/postgres/0001_control.sql). File, connection or migration failures stop startup. Check database name and size in Maintenance or verify `sqlite: false` in `GET /api/v1/status`. Unsetting the variable switches back to SQLite without merging data.

Use database-service backups or rehearse [pg_dump and pg_restore](https://www.postgresql.org/docs/18/backup-dump.html) with separate authentication, an unused dump path and an empty destination.

```sh
umask 077
pg_dump -Fc -d layernet -f layernet.dump
pg_restore --exit-on-error -d layernet_restored layernet.dump
```

Verify schema, revisions, revocations and traffic history in isolation. Stop the service before switching connection files. Retain the old database and never let two controllers manage the same clients. Console snapshots cover SQLite only. See [storage and benchmarks](../docs/storage.md).

## Managed networks

**KCP and QUIC proxy input default off.** Explicit values remain. Applying new defaults at the next sync can rebuild instances and briefly interrupt connections. Enable required input on the receiver under Transport and performance → Transport proxies after reviewing member trust. Proxy-supplied source addresses may be unreliable. Ordinary QUIC listeners are unaffected.

Review fixed IPv4 and CIDR rules on address changes or reuse. `/check` requires concrete IPv4 endpoints and both `source_port` and `port` for TCP/UDP. See [Firewall](../docs/contract.md#firewall).

**Only the current policy format is accepted.** Secure mode and encryption are mandatory. VPN devices belong to separate VPN networks. Firewall rules use protocol arrays and address selectors. Even `secure_mode: true` or gateway `clients: []` in legacy data can prevent startup. Older configurations, history and backups are not automatically converted. Keep the original database and binary and verify in a new database.

## Gateway

System → Gateway stores a shared endpoint and discovery and relay switches for all networks. Changes apply without restart. ET management and Gateway share a TCP listener with first-packet dispatch and separate authentication. Keep HTTP local.

- Use a pre-join hostname or IPv4 with port. A blank address on loopback produces local enrollment URLs. A wildcard or non-loopback listener can start without an address but cannot enroll, rotate or import nodes. Gateway always needs an explicit endpoint.
- Discovery defaults off. Enabled networks are isolated. Only authenticated full members holding the corresponding node private key can exchange signaling. Credential and observation nodes cannot join. Revocation closes both connections.
- Traffic relay defaults off. Enable it separately for same-network forwarding and account for bandwidth. Disabling Gateway also disables relay. Live changes reconnect affected channels and may interrupt relayed traffic. Management and manual peers persist.
- Enable TCP or UDP punching in defaults or overrides. With both disabled, signaling-only discovery needs another data path. Check Gateway in node details and actual channels in topology.

Gateway requires no TUN, host network administration, ET Web, virtual address or node slot. A co-located ET client needs separate credentials, state, interface and ports. Use split DNS if NAT hairpinning is unavailable. Give credential nodes reachable manual peers. LayerNet manages only the Gateway connectors it added. Inspect `stats.gateway`.
