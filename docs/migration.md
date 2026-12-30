# Migrate from EasyTier Web

**English** · [简体中文](migration.zh-CN.md)

For a LayerNet backup use [SQLite offline restore](backup.md#offline-restore). For ET Web choose whether to retain the network identity.

| Goal | Workflow |
| --- | --- |
| [Create an independent network](#import-an-et-web-272-snapshot) | Convert with `import_et.py`, preview in the UI, import and issue new credentials. |
| [Preserve identity](#stage-existing-et-identities-offline) | Stage with `stage_et.py` into a new SQLite file, observe and authorize each node individually. |

Both workflows allow RFC 1918 private and RFC 6598 shared (`100.64.0.0/10`) addresses for the main network, proxy and mapped ranges and port-forward targets. Main prefixes must be /16 through /30. For example, `100.64.1.0/24` qualifies but the entire shared /10 does not. Check host and ISP routes for overlap.

## Rehearse

Run at the repository root with Python 3.9+ and SQLite 3.37+ supporting STRICT tables. The scripts use only the standard library.

```sh
mkdir -p .local
python3 -B -m scripts.tests.test_migration
python3 -B scripts/import_et.py --demo --out .local/orbitlab.json
```

Open the JSON in the new network import preview. It models eight nodes, five disabled routes, MTU 1380 with Nova at 1300 and hyphenated gateway hostnames. It needs no running ET instance or real credentials. `make test-api` checks migration, import, backup and recovery with temporary databases.

## Import an ET Web 2.7.2 snapshot

Use an authorized, administrator-provided, self-contained backup. A live main file can omit recent WAL transactions. Prefer a consistent SQLite online backup. Separately retain launch parameters, running state, instance IDs, full settings and key material. The converter rejects WAL, SHM or rollback journals and opens snapshots with `mode=ro&immutable=1`.

Choose one input. Omit `--out` for counts and compatibility warnings only. Conversion makes no HTTP, RPC or client connections.

```sh
python3 -B scripts/import_et.py --db .local/et-snapshot.db
python3 -B scripts/import_et.py --db .local/et-snapshot.db --name Imported --out .local/from-db.json
python3 -B scripts/import_et.py --json .local/network-configs.json --out .local/from-json.json
```

| Input | Handling |
| --- | --- |
| ET Web database | Read enabled web-origin records in [user_running_network_configs](https://github.com/EasyTier/EasyTier/blob/v2.7.2/easytier-web/src/db/entity/user_running_network_configs.rs). Count skipped disabled and other-origin records. Multiple accounts, multiple instances per device or populated official centralized management tables stop the batch. |
| ET JSON | One [NetworkConfig](https://github.com/EasyTier/EasyTier/blob/v2.7.2/easytier-proto/proto/api_manage.proto#L23-L119) or an array from one network, in snake_case or lowerCamelCase. Exclude login and account wrappers and full database exports. |

`--name` sets the display name. Old network identity, instance UUIDs, device IDs, secrets, peers and listeners are discarded. Protect the draft containing node names, static IPv4, settings and targets. Missing names become numbered Node names. The most frequent MTU, latency preference and Magic DNS values become defaults. Differences become overrides. Flattened values lose explicit inheritance choices. Punching and relay default off. Simple proxy subnets and TCP/UDP forwards bound to 127.0.0.1 start disabled. Comments are dropped.

Both preflight and output check compact UTF-8 JSON against the 1 MiB import limit. Oversized drafts produce no file. The browser accepts files up to 2 MiB if compact requests fit 1 MiB. Bare host addresses such as `10.8.0.5` normalize to `10.8.0.5/32` for proxies, mappings and manual routes. Normalized duplicates fail.

Basic conversion rejects mappings, manual routes, exits and nonportable advanced settings. Add `--managed` to retain supported advanced settings for either input. This is a local conversion option only.

```sh
python3 -B scripts/import_et.py --managed --json .local/network-configs.json
python3 -B scripts/import_et.py --managed --json .local/network-configs.json --out .local/managed-draft.json
```

| Managed draft | Handling |
| --- | --- |
| Node settings | Store P2P, TUN, KCP/QUIC, FEC, threading, compression, encryption, rate limits and marks in `policy.overrides[node_id].advanced`. New nodes do not inherit these. DHCPv6 accepts `fc00::/7` subnets through /126. `dhcp_ipv6_cidr` implies DHCPv6 unless `dhcpv6: false` is explicit. |
| Subnet mapping | Split `192.168.1.0/24->10.80.1.0/24` into real and mapped ranges. Routes start disabled. Different gateways may share a real subnet. Advertised ranges must be disjoint. |
| Manual routes and exits | Keep the reception switch, canonical IPv4 list, exit switch and order. Exit IPs must belong to imported nodes. Review before enrollment because enabled settings may take effect immediately. |
| SOCKS5 | Disabled, discarding the old port. Restrict host sources before setting a new port under Services → SOCKS5. It binds every IPv4 interface. |

Both modes reject dynamic IPv4, ACLs, credentials, VPNs, custom DNS, disabled encryption, XOR, unknown fields, mixed networks and conflicting addresses. Drafts omit old endpoints, interface names, keys, identities and comments. Handle relay allowlists and public IPv6 policies separately. Never discard permissions or VPN settings just to pass validation. Check addressing, defaults, overrides, routes, services and access even after successful preview.

Submit only converted drafts to `POST /api/v1/import/preview` and `POST /api/v1/import`. Import creates an independent network with new credentials. Raw databases and complete ET exports do not belong here. Existing instances are untouched. IPs, management identities, connections, ACLs and WireGuard settings cannot be assumed to transfer intact. Verify with new isolated clients and leave the original setup alone.

## Stage existing ET identities offline

Use `stage_et.py` with the compiled `target/debug/layernet-server stage-import`. It uses no browser import API, opens no listener, connects to no ET instance and leaves the source database untouched. This rehearsal cleans up its synthetic data.

```sh
python3 -B scripts/stage_et.py --self-test
```

The self-test uses SQLite and JSON, eight devices sharing one original instance UUID, five proxy ranges and one virtual-IP service. It checks shared IDs, per-device differences, network name and key, observation locks, invalid inputs and overwrite refusal.

The following example reads a real backup. Inspect it first and choose a nonexistent target. Substitute `--json .local/network-configs.json` for `--db` if applicable.

```sh
python3 -B scripts/stage_et.py --db .local/et-snapshot.db
python3 -B scripts/stage_et.py --db .local/et-snapshot.db --dest .local/staged.db
```

- Without `--dest`, only counts and differences are printed. No child process or intermediate file is created. Preflight and staging check the full 1 MiB limit including identity and ID mappings. For staging, an anonymous pipe passes the original network name and key to the Rust child. The new managed database uses mode `0600`. Old device tokens stay behind. Retain the original snapshot.
- Supply non-centralized Web settings from one ET network with static addresses, valid instance UUIDs and a complete original secret. Database `network_instance_id` fills missing `instance_id`. Distinct devices may share that UUID but receive separate LayerNet IDs. Verify each JSON entry represents a distinct device. Multiple instances on one device, differing manual peer lists, pinned peers, ACLs, VPNs and unsafe fields are rejected.
- Preserve equal-length mappings. Proxy routes and forwards start enabled. Bind only loopback or the node's virtual IPv4. Generated service names replace comments. SOCKS5 stays off.
- Keep a common peer list. Preserve per-node relay, TCP, UDP and symmetric NAT punching separately, explicit TUN, IPv6, private mode, UPnP and interface binding settings, and valid interface names. Omitted fields use managed defaults.
- Identical TCP and UDP listeners on `0.0.0.0` alone become the shared port. Otherwise keep per-node `listener_urls`. An empty list disables listening. A missing field warns and selects TCP/UDP 11010. Port checks use actual transports per node. WS/WSS use TCP, WG/QUIC use UDP and mapped listeners occupy no local port.

Review reported differences, ports, routes and firewall. **Observation alone does not complete migration.**

Set `LAYERNET_ADMIN_TOKEN` and start a separate controller on the staged file. All nodes begin observation-only. Review configuration, then rotate management credentials for offline nodes individually. Back up original arguments and configuration and retain independent recovery access before switching clients. Observation never creates missing instances. If a restarted client has no readable configuration, restore its original management method. Verify instance ownership and differences before explicitly enabling synchronization in node settings. Never let both controllers write the same instance.
