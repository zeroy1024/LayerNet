# Control plane API and configuration semantics

**English** · [简体中文](contract.zh-CN.md)

All paths below use `/api/v1` unless specified. [OpenAPI 3.1](openapi.json) is also available [in Chinese](openapi.zh-CN.json). The server embeds the English version at `GET /api/v1/openapi.json`. Run `python3 -B -m scripts.tests.test_contract` to check paths, methods, request structures, core DTOs and references.

Send `X-LayerNet: 1`. On a loopback listener use `Host: 127.0.0.1` or `localhost`. Prefer SSH local forwarding and configure local reverse proxies to rewrite external Host values. Administrator authentication is mandatory. `GET /session` returns just `authenticated`. Submit the admin credential to `POST /login` and use the HttpOnly, SameSite=Strict `ln_sid` cookie. Sessions expire in eight hours, on logout or at restart. Keep credentials out of URLs. Admin tokens cannot be used as bearer credentials.

ET management and Gateway share TCP. `GET /networks` and `GET /status` expose the advertised `management_addr`. Status also includes the actual `management_listen`. Both use `host:port` without credentials. Without an explicit endpoint, loopback advertises itself, other listeners return `null` and issuance returns 409. Creation, rotation and import return `management_url` as `tcp://<management_addr>/<node-token>`. See [Direct ET management](../deploy/README.md#direct-et-management).

RPC fragmentation limits per connection before authentication are four messages, 64 KiB cumulative and 64 fragments per message. After authentication allow 16 simultaneous reassemblies, 8 MiB total and 8192 fragments per message. Out-of-order fragments or exceeded limits disconnect management.

Ordinary JSON bodies including import and preview are limited to 1 MiB. Configuration preview, policy publication and combined edits allow another 24 KiB for revisions, basic fields and batch IDs. Oversized bodies return 413 with JSON. A normalized `policy` over 1 MiB returns 422. [DERP maps](#derp-relays) have separate source and envelope limits.

In the following endpoints **N** means `/networks/{net}`.

| Area | Endpoint behavior |
| --- | --- |
| Networks | `GET /networks` lists endpoint, networks and nodes. `POST /networks` creates an independent network. |
| Nodes | `POST N/nodes` takes a name and optional static IP. Enrollment URLs appear only on creation, offline rotation, reauthorization or import. Only the long-lived token digest is stored. First valid connection binds the machine. |
| Network settings | `PATCH N` requires `revision` and `mtu`. Include name, `cidr` and full `policy` optionally. Edits are limited to defaults, port, peers and owners, and pool. Validate ranges against nodes, pool, routes, services and VPN without automatic renumbering. |
| Node settings | `PATCH N/nodes/{id}` requires `network_revision` and node `revision`. Combine hostname, IP, MTU override and full policy. Only this node's `policy.overrides` may change. `mtu_override: null` restores inheritance. Omit inherited advanced fields. |
| Relay map | `POST N/derp-map` parses JSON or fetches public HTTPS, returning candidates and skipped counts without policy writes. |
| Policy | `GET N/policy` returns settings, pool, peers, routes, services, firewall and VPN. Send the same complete `{revision, policy}` to `POST N/preview` then `PUT N/policy`. Reference only current network nodes. |
| Access | `POST N/check` simulates an IPv4 flow by protocol and, for TCP/UDP, both ports. Returns the first [firewall](#firewall) match or default. |
| VPN | `POST N/vpn/{id}/profile` takes a device ID. Device, network and portal must be enabled with fresh verified gateway readback. Keep private keys out of logs and shared caches. See [VPN networks and portals](#vpn-networks-and-portals). |
| Revisions | `GET N/history` lists 200 latest revisions. `GET N/history/{rev}` returns both snapshots, impact or blockers. `POST N/history/{rev}/restore` takes the current network revision. Changed membership blocks restore. `GET N/events` lists 300 latest events. |
| Runtime | `GET N/telemetry` reports direct links, routes, ACL and VPN. `GET N/samples` returns 24-hour detail and network totals. See [sampling](#telemetry-and-traffic-sampling). |
| Updates | `GET /stream` sends SSE refresh scopes `config:<network-uuid>`, `node:<network-uuid>`, `stats:<network-uuid>`, `events:<network-uuid>` or global `refresh`. Refetch with the consumer's own session. |
| Metrics | `GET /metrics` accepts an administrator session or a separate bearer credential from `LAYERNET_METRICS_TOKEN_FILE`. Still send `X-LayerNet: 1`. |
| Import | `POST /import/preview` and `POST /import` take identity-free drafts only. See [offline staging](migration.md) to preserve identities. |

## Control plane observability

- Root probes require valid Host and `X-LayerNet: 1`, without admin login. `GET /healthz` returns 204 for a live HTTP process. `GET /readyz` returns 204 after successful storage and status checks, 503 before checks, on failure or after 16 seconds without collector updates. An offline node alone does not affect readiness. Neither exposes runtime details.
- `GET /status` adds global `runtime`, null before sampling and unknown on timeout. Health combines readiness and alerts. Process counters reset on restart. PostgreSQL returns database size in `db_bytes` and null for local WAL, disk space, snapshot date and backup deadline. Management RPC duration and timeout metrics cover six reconciliation calls, excluding application traffic.
- `GET /status/history?range=1h` samples every five seconds, up to 720 points, restarting from empty. `range=24h` reads per-minute snapshots retained seven days in the current database. Times are Unix seconds, CPU uses 100% per logical core, RSS uses bytes, p95 estimates 60-second HTTP header latency from buckets up to 30000 ms. Missing values are null.
- `GET /status/events` returns 300 latest events, unresolved first. One active alert per rule. Record onset at first match and trigger after sustained confirmation. Close after ten seconds of recovery. Keep closed events 90 days. Queue up to 256 events on database failure. Restart loses unpersisted events.
- These three endpoints require an admin session. Standalone collectors can only access `GET /metrics`. Metrics expose last report times per node and fixed names and rule identifiers without node names, endpoints, keys or raw errors.
- Measure the latest rollout per network from transaction commit to target revision readback by every affected node online at publication. Ignore offline nodes and older reports. Discard unfinished timers after supersession, restart or 24 hours. Verify data paths separately.

## Global maintenance

- `GET /maintenance` reports `sqlite`, database size, snapshot directory and metadata, remaining session time and active session count. Retain the latest 100 startup, login and maintenance events in memory without session IDs or credentials.
- For PostgreSQL, `sqlite=false`, `bytes` is database size, `directory` is empty, `files` is an empty array and `schedule` is null. SQLite-only operations below return 409. Revision history and restore work on both.
- SQLite `schedule` includes `policy`, `readable`, `last_at`, `next_at` and `retry_at`. Unix timestamps are null when absent or unscheduled. Policies remain editable when directory access fails.
- `PUT /maintenance/backup-policy` takes current `revision`, `enabled`, `interval_hours` (6, 12, 24, 168) and `keep_count` (7, 14, 30, 60). Returns a revised policy. Stale revisions and conflicting jobs return 409, invalid values 422. Default is enabled every 24 hours with 30 copies.
- `GET /backups/{backup}/download` validates a manual or automatic backup by ID and returns `application/octet-stream`. Requires session and `X-LayerNet: 1`.
- `POST /backups` writes an independent SQLite snapshot in a private directory named after the database plus `.snapshots`. Check integrity, foreign keys, mode and secret format before returning an ID. Protect snapshots and off-host copies containing network and private keys.
- `POST /backups/{backup}/restore` takes a local ID and creates a validated `.restored` copy requiring current tables, columns and policy. It leaves the original, running database and nodes untouched. Switch offline with [restore](backup.md#offline-restore).
- `files[].automatic` identifies scheduled backups. Rotate by policy, retaining 30 manual backups and 30 restore copies separately. Clean only after a successful file of the same type.

## Revisions and delivery

Main networks, VPN pools, real and mapped subnets and port-forward targets accept RFC 1918 and RFC 6598 (`100.64.0.0/10`). Main networks and pools require /16 through /30. Published routes must fit entirely within one allowed block.

`POST N/preview` takes `revision`, full `policy` and optionally either `network: {name, cidr, mtu}` or `node: {id, name, ip, mtu_override, revision}`. Preview and PATCH share revision, scope and validation checks. Omit `policy` from PATCH to preserve it.

For batch inheritance restoration, include identical `reset_mtu` node ID arrays in `POST N/preview` and `PUT N/policy`. Set selected overrides to null atomically with policy. Empty or omitted arrays preserve MTU settings. Require unique local members. Nonempty lists exclude `node` and `network` edits.

Preview and restore `impacts` map IDs to `unchanged`, `patch` or `rebuild`. Only the latter two appear in `affected`. Compare compiled saved and proposed targets. Delivery reconciles actual state, offline nodes on reconnect and observation nodes read-only. Source-only changes persist in history without increasing effective node revisions. Imports have empty impacts and list all new nodes as affected.

Network revisions protect concurrent editing. Node revisions track runtime targets. Commit network, affected nodes and snapshots atomically. On 409 refetch and preview again. 422 indicates invalid fields or policy. Verify client reports after commit.

Authenticated encrypted heartbeats check version, credential, machine and session. Verify target instance, origin and network identity before delivery. Never take over a process hosting other instances. Observation permits reads only. `POST N/nodes/{id}/activate` requires verified ownership and administrator confirmation of network revision, node name and original ET instance ID.

Attempt delivery once per connection and node revision. Validate, patch or rebuild and check configuration and runtime. On failure or drift continue read-only checks. `POST N/nodes/{id}/retry` with current network revision creates fresh network and node revisions only for an online failed node. It cannot unlock observation. For a matching instance only an explicit `running=false` during manual retry triggers restart. Missing or failed runtime reads do not. Reconnect checks the latest target.

Snapshots exclude network secrets, WireGuard portal keys, credentials, bindings, revocation and observation locks. Inspect changes before restoring services, rules or VPN devices. Deleting or revoking a node neither erases offline settings nor rotates the shared secret.

## Firewall

Optional `policy.firewall.objects` holds up to 256 static objects with case-insensitive unique names. Each has `id`, `name`, optional `entries` (up to 128 IPv4 addresses, ranges like `172.28.61.10-172.28.61.20` or canonical CIDRs, no `*`) and optional `children` (up to 64 other local IDs, no cycles, five levels maximum). Expansion needs at least one address and at most 256 minimized CIDRs. Remove references before deletion.

`policy.firewall.rules` uses the first enabled match in array order for new connections, otherwise `default_action`, on ET inbound and forward chains.

- `sources` and `destinations` each require 1–128 IPv4 addresses, ranges, canonical networks or `object:<uuid>` references, expanding to at most 256 CIDRs. Use `["*"]` alone for any. Host bits must be zero. Node, device and VPN network IDs are invalid even in disabled rules.
- `protocols` requires a nonempty unique array of `tcp`, `udp`, `icmp` or just `["any"]`. Singular `protocol` is invalid here. ET expands in fixed order and aggregates hits.
- Optional `source_ports` and required `ports` accept comma-separated ports and inclusive ranges from 1–65535 such as `"22,443,8000-8100"` for TCP/UDP only. Empty strings or absent source ports mean unrestricted. With ICMP or any, ports must be empty or omitted for the source.
- Alternatives within a field are ORed. Source, destination, protocol and both port fields must all match. Names are hints. **Addresses stay fixed** after a move or removal. Review before reassigning IPs.

`POST N/check` simulates published rules without packets. Supply individual IPv4 `source` and `destination`, excluding IDs, wildcards and CIDRs including /32. TCP/UDP require integer `source_port` and `port` from 1–65535. For ICMP omit both or use zero.

`revision` identifies the policy. Top-level `action` and `rule_id` cover the input tuple. Matching enabled forwards add `forwarding[]` with service ID, `target` or `listener` match and `entry`. For virtual or wildcard listeners, evaluate inbound separately with original source and port, listener virtual IP and bind port. Host-only or no-TUN entries return null and imply no verdict.

For `10.42.0.2:8080` forwarding to `192.168.1.9:80`, restrict the virtual listener at `10.42.0.2` port `8080`. Denying the backend alone leaves the entry open. The backend connection is separate. Direct host traffic bypasses ET inbound. Restrict wildcard listeners on the host firewall too.

```json
{
  "source": "10.42.0.2",
  "source_port": 51000,
  "destination": "192.168.1.100",
  "port": 443,
  "protocol": "tcp"
}
```

## VPN networks and portals

`policy.vpn` stores one WireGuard portal per full node at most. Networks can share its UDP port, external endpoint and server key. Store devices exclusively under `policy.vpn_networks[].clients` with pool-specific addresses and mandatory `portal_id`. Portals reject `clients`.

Optional `policy.vpn_networks` entries have `id`, `name`, `enabled`, `cidr`, `portal_ids`, `clients` and optional `allowed_ips`.

- Use private or shared /16–/30 pools disjoint from the ET network, other pools and active proxy real and mapped ranges. The UI suggests the first available IP. Submit a usable fixed `ip`. Disabled devices and networks retain addresses and pools.
- `portal_ids` may be empty without devices. Assign each device one associated gateway. Move or remove dependents before detaching. Each ET network allows 128 portals and 128 VPN networks, each VPN network 512 device records. Each portal allows 64 enabled devices across all associated pools, even with disabled portals or networks. ET 2.7.2 checks [MAX_VPN_PORTAL_CLIENTS](https://github.com/EasyTier/EasyTier/blob/2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c/easytier-core/src/gateway/vpn_portal/runtime.rs#L35) via [validate_clients](https://github.com/EasyTier/EasyTier/blob/2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c/easytier-core/src/gateway/vpn_portal/runtime.rs#L810-L816) at startup and patch time.
- Changing `portal_id` retains device ID, IP and matching rules. Notify both gateways asynchronously. Wait for both reports, disable the old tunnel and import the new profile. Offline gateways keep old settings until reconnection. Each portal has distinct keys. Changing only `Endpoint` is insufficient. Returning to unchanged portal and device identities can reuse the original key.
- `AllowedIPs` takes the first nonempty list from device then network. Otherwise include ET, the device pool and enabled proxy advertisements. Custom routes must be within ET, VPN or advertised ranges. Reimport after changes. Use pool CIDRs or individual IPs in firewall rules. Separate pools alone do not isolate access.
- Accept standard ET 2.7.2 WireGuard fields only. Validate keys, device IP, port and routes. Regenerate using the current external endpoint. Missing, duplicated or extra sections and script directives block export with 409.

ET 2.7.2 registers a VPN device as a single virtual node. Append TUN return routes for all enabled pools to each node. Preserve manual routes. Otherwise derive mapped advertisements from other enabled managed gateways. Dynamic unmanaged announcements are omitted in that mode. Disabling or deleting the last pool restores original reception. Derived routes never enter saved settings.

## Subnet route reception

In network or node `advanced` settings, `enable_manual_routes` sets the mode. `route_ids` and `routes` form one list. Overriding only one clears the other. Mode and list inherit independently. Per-node UI edits save the entire reception policy. `excluded_route_ids` inherits separately and affects automatic reception only. Inherit clears the node's mode, lists and exclusions.

| Mode | Effect |
| --- | --- |
| All | `enable_manual_routes=false` includes future subnets. An independent VPN pool restricts automatic inclusion to controller-managed advertisements. |
| All except selected | False or omitted mode with up to 128 `excluded_route_ids`. Active exclusions generate an explicit ET list of remaining enabled managed routes. It follows additions, mappings and toggles, omits unmanaged dynamic advertisements and appends VPN return routes. ET automatic reception resumes after the last effective exclusion and independent return route disappear. |
| Selected | `enable_manual_routes=true`. `route_ids` follow changes in availability, target and mapping. `routes` holds additional literal CIDRs. Combined limit 128. |
| None | True with both lists empty suppresses automatic subnet installation. Independent VPN returns remain. |

Compile effective advertised prefixes for official ET 2.7.2. Defaults exclude self. Explicit self and missing references are invalid. Keep selections while disabled. Deletion must remove all included and excluded ID references in one draft. Gateway changes must remove the new gateway's explicit references to its own route. The UI handles both while preserving empty lists. Literal CIDRs, service targets and firewall addresses stay fixed.

Subnet and exit assignments share a preview and published draft with resource edits. All nodes includes future inheriting members. Selected nodes is a fixed list. Preserve other exits' relative order and append new exits last unless specified. Unedited scopes preserve inheritance and node settings.

Predicted receivers exclude the gateway, revoked, observing and no-TUN nodes. Sync reflects node readback. Advertisements come from recent receiver ET route reports. Neither proves OS installation or service reachability. Use the firewall for access control.

## Advanced settings

Optional `policy.defaults.advanced` and `policy.overrides[node_id].advanced` use the same [Advanced schema](openapi.json). Override per key and replace lists wholesale. Removing a key restores inheritance. Explicit `false`, `0` and empty lists persist.

| Editor | Behavior |
| --- | --- |
| Network and node | General and addresses, Mesh and relays, DNS, Access and security, Transport and performance share five switches and 36 advanced fields. Batch reset clears independent MTUs and editable overrides, preserving reception, exits and SOCKS5. |
| Listeners and ports | Absent `listener_urls` uses `listen_port`, default TCP/UDP 11010. Empty disables listeners. `mapped_listeners` advertises external endpoints without creating port mappings. |
| Transport and performance | `instance_recv_bps_limit` is a decimal bytes/second string, empty for unlimited. Socket marks require Linux. Broadcast relay requires Windows. Public IPv6 providers require Linux, build support and a usable prefix. |
| Subnet editor | Optional `mapped_cidr` must have equal prefix length. Use advertised ranges for overlap, service matching, VPN and firewall. Real ranges may overlap across gateways. Verify host NAT with system forwarding. |
| Reception policy | Select all, exclusions, specific or none per network or node. Advanced settings retain additional fixed IPv4 networks. |
| Exit provider | `enable_exit_node` allows exit forwarding. Clean references on disable or retain them with unavailable warnings. |
| Exit consumer | Ordered local exit IPs in `exit_nodes` exclude self. Applies only to traffic already in ET without a matching route. Leaves the host default route unchanged and performs no internet probes. |
| Port forwarding | `services[].bind_ip` defaults to local only. See [bind addresses](#port-forward-bind-addresses). |
| SOCKS5 | `socks5_port` zero disables it. When enabled the official client binds all IPv4 interfaces. Limit sources on the host. |
| DNS | `network_options.dns` sets domain, zones, records and TTL. Validate with the official ET DNS compiler. Changes rebuild instances to reload authoritative records. |
| Access and security | Enforce secure mode and encryption. Full members hold network secrets. Credential nodes use separate keys. Store expiry, relay and reuse by member ID and authorize proxy subnets from publications. Manual peers may pin keys. |

The controller assigns static IPv4 addresses. Empty or omitted `ip` selects the next free host in `policy.ipv4_pool` or the whole usable network if unset. With `automatic` off specify an address. Manual addresses may be outside the pool but must be unique within the network. Pool edits keep existing assignments.

`node.ip` is desired. `observed_ip` is last verified. Both runtime IP and prefix must match before synchronization is confirmed.

The controller generates keys and stores them in the database. Policies, snapshots, drafts and diagnostics exclude private keys. Converting a full member cannot take back its network secret. Conversion back or restoring that policy sends the secret. Expiry limits new connections. Management tokens are separate.

The controller owns connection methods and instance IDs. Fixed public servers can be manual peers. Arbitrary `credential_file` paths and low-level flags absent from the 2.7.2 management protocol are unavailable. Check actual state after failed partial updates.

## Port forward bind addresses

Forward a node's TCP/UDP port to a private or shared IPv4 target. `bind_ip` stores the actual address. Creation and listener changes default to loopback.

| Option | Scope |
| --- | --- |
| Local only | `127.0.0.1` on this host |
| Virtual network | This node's fixed virtual IP. Requires TUN when enabled. Update all associated services, including disabled ones, before changing the node IP. |
| All interfaces | `0.0.0.0` includes LAN and possibly public IPv4. Limit sources on the host firewall. |
| Specific IPv4 | A local unicast address such as `192.168.1.10`. The controller cannot verify remote interface ownership. Inside the virtual network only the node's fixed IP qualifies, with the virtual binding rules. |

Enabled services cannot reuse another listener's protocol and port on the same node. Switching between wildcard and specific addresses on the same protocol and port requires releasing the old listener first in ET 2.7.2. Preview flags an instance rebuild and possible interruption. Check readback and test from expected sources after publishing.

## DERP relays

Each network owns `policy.network_options.derp`. If missing or `enabled=false`, no endpoints are sent. Preserve all other options and policy fields when submitting this fragment.

```json
{
  "derp": {
    "enabled": true,
    "endpoints": [
      {"url": "derp://relay.example.com:443", "region": "North Hall", "enabled": true}
    ]
  }
}
```

- Store up to 256 unique host and port pairs per network. Accept DNS, IPv4 or bracketed IPv6. Default port 443. Reject credentials, queries, paths and fragments. Region is for filtering and display. ET maintains each enabled connection independently of order.
- Require at least one enabled endpoint when active. Managed secure mode is mandatory. Check the real ET network name and secret. Credential nodes lack full identity for DERP. Observation nodes wait for takeover. Gateway and manual peers remain available.
- Effective endpoint changes rebuild instances. Region, order or disabled-entry edits alone change network revision only. Manual peer pins do not apply. Official ET 2.7.2 requires a trusted matching TLS certificate.
- `POST N/derp-map` takes `{"source":"…"}` and returns `{endpoints, skipped}`. Supply JSON or public HTTPS. Envelope limit 2 MiB plus 1 KiB, source and download each 1 MiB. Fetch for at most ten seconds using only validated public addresses without proxies or redirects. Limit 256 regions and 32 nodes per region. Skip STUN-only entries and duplicates. Import produces candidates. Publish stores selected addresses and regions only. No scheduled fetching or original text retention.
- `stats.derp_overlay` indicates a reported local internal channel. `stats.routes[].via_derp` identifies a verified next hop through it under current preferences. Exclude internal channels from direct matrices. Neither flag proves server availability, TLS establishment or traffic forwarding.

## Mesh entry points and manual peers

`POST /networks` enables TCP/UDP punching, disables node relay and starts with no manual peers. System Gateway and relay choices, existing networks and imported punching settings remain unchanged.

LayerNet supplies Gateway and manual peers. It never infers connection endpoints from interface, listener or STUN reports. ET handles discovery, route exchange and direct links. Online status alone cannot prove reachability.

Under Settings → Mesh and relays → Mesh entry points, edit `peers`, a possibly empty list of manual URLs. Optional `peer_owners` maps complete URLs to local node IDs. A node never receives its own address. Unowned addresses are external. Remove associations before deleting nodes. Peer edits go through preview and publication and may rebuild instances.

## Node authorization and revocation

- Enforce secure mode and encryption. Reject `secure_mode`, `disable_encryption` and XOR. Startup, import, staging, publication, history and backup checks require current policy format without legacy conversion.
- `POST N/nodes/{id}/revoke` takes current network `revision`, including for online nodes. Withdraw network public-key permission and close management, Gateway and identified in-flight handshakes. After 204 expect `revoked=true` and `online=false`. The old management credential expires. Keep configuration, address and references. Other networks and full members retain permissions.
- `POST N/nodes/{id}/rotate` also takes network `revision`. Offline rotation and reauthorization return a credential once, recheck the device and assign a fresh identity without reusing keys. Rotating or revoking a credential node updates full members' credential lists and may rebuild instances.
- Temporary disconnection keeps permission. On restart the permission table starts empty and clients authenticate again. Heartbeats, policy restore and restart cannot reinstate revoked identities. Full database restore rolls authorization back to backup time. Review revocations before reopening.
- Revocation covers this controller's management and Gateway entry points. Existing direct links, independent relays and distributed secrets can persist. Authorization cannot distinguish devices sharing a private key.

## Gateway

`GET /gateway` returns `listen`, `effective_address` and `settings`. Send complete `settings` (`revision`, `address`, `enabled`, `relay_data`) to `PUT /gateway` for the same response shape. Stale revisions return 409. Bad or missing required addresses and relay without Gateway return 422. Revision starts at zero with both switches off. Online clients sync on heartbeat. Update installed management URLs manually.

When enabled, `GET /networks` includes top-level `gateway.address` (full TCP URL) and `gateway.relay_data`. Otherwise omit the object.

Start an isolated ET inbound instance on first verified full member per network. Instances share TCP. Accept only Noise handshakes with static keys. Match the first frame's network name and claimed public key to an authorized node. Official ET 2.7.2 verifies the complete handshake, key possession and network identity. Observation and credential nodes cannot join. Gateway requires no virtual IP, node slot or TUN. Remove the instance after deletion of the last managed node, retaining it across temporary outages.

After verified full-member readback, synchronize one Gateway connector via `ListConnector` and `PatchConfig`. Skip manual duplicates, observation nodes and credential nodes. Preserve `peers`, history and business node revisions.

On change or disable, the next valid sync removes obsolete TCP connectors marked for that node only. Keep manual and unrelated connectors. Removing a connector does not forcibly close established data channels.

In `GET N/telemetry`, `stats.gateway` is `connected` for an actual channel to this network's instance, `connecting` while pending or `error` for instance or sync failure. Omit when disabled or unavailable. Exclude Gateway connections from business topology and direct lists. Signaling-only mode excludes learned Gateway routes and traffic from business totals. Explicit relay keeps these routes and counts forwarded bytes.

## Telemetry and traffic sampling

`GET /networks` returns `resources` with counts, enabled gateways, advertised ranges and overridden field names, plus `degraded` counting confirmed degraded or critical pairs. Read full policies separately.

In `GET N/telemetry`, `online` describes management. `stats` requires a current revision under 30 seconds old, otherwise `stats=null` and `updated_at=0`. Telemetry alone does not confirm configuration. Missing counters and latency are distinct from zero. Unmeasured ET 2.7.2 direct RTT has `latency_ms=null`.

`stats.rx_bytes_per_sec` and `stats.tx_bytes_per_sec` divide measurable directional deltas by actual elapsed seconds. A new or reset counter with no valid delta returns null. Zero-based `rank` orders by combined rate and is omitted when unmeasured. `direct` counts unique peers.

Record 15 minutes of interval averages on a five-second grid, up to 180 points per node. `trend` aggregates by minute. Network `summary.current`, `summary.points` and `summary.peak` use bit/s. Both endpoints count the same transfer. Restart clears live windows and keeps database history. Share frontend snapshots only within a network. Expire individual reports by revision, online state and time.

Track [link quality](#link-quality-and-history) per direction. Deduplicate current alerts by pair and retain direction in activity. Evaluation and persistence run without a browser.

`rx_bytes` and `tx_bytes` start each `counter_epoch` at the sum of current channel counters. Add nonnegative consecutive deltas per channel. Closed connections retain totals. New channels establish baselines. Never fill missing or decreasing intervals. Reconnecting management, failed runtime reads, changed instance or local peer ID or gaps over 15 seconds start a new epoch. Single-channel rates require both counters to be nondecreasing with 1–15 seconds between valid readings.

| Query | Last 24 hours |
| --- | --- |
| `GET N/samples` | `samples` in ascending minute order plus the preceding baseline. Each contains `node_id`, `minute`, `rx`, `tx` and `counter_epoch`. |
| `GET N/samples?node_id={id}` | Only this node's readings |
| `GET N/samples?overview=true` | `points` gives per-minute network deltas. `nodes` includes 24-hour `day` and 15-minute `recent`. `peaks` gives highest completed-minute averages in bit/s over 15, 60, 360 and 1440 minutes. Combining with `node_id` returns 422. |

`minute` uses Unix time rounded down to the minute. RX/TX use bytes. Keep the last reading per node and minute. Compute directional deltas only across adjacent minutes in the same epoch. Omit records without epochs. Exclude missing, reset and decreasing portions.

## Link quality and history

`GET N/telemetry` returns `nodes[].quality` by destination UUID. Require a shared network, fresh reports and matching observed identities at both ends. `state` and `reason` describe one direction. `pair_state` takes the worse direction, treating missing sides as unknown. `summary.quality` counts observed pairs once. Only the last two states alert.

| State | Meaning |
| --- | --- |
| `healthy` | All direct channels have sufficient measurements, probe loss at or below 2%, and no confirmed loss still in recovery. Idle channels qualify even when the default channel is unknown. |
| `unknown` | Insufficient measurements, an unidentified channel, or a relayed path without end-to-end measurements |
| `partial` | Pending or secondary channel problems, or abnormal direct links while using relay |
| `degraded` | Sustained loss on default, active or all direct channels, including recovery and switch observation |
| `critical` | All direct channels measured and persistently severe or worse |

`stats.peers[]` reports probe `loss_rate`, instantaneous `loss_band` and sustained `confirmed_level`. ET probe windows may overlap. Measure continuous elapsed time with parallel thresholds. Missing data or gaps over 15 seconds stop timers. Preserve the incident while a lower threshold still holds.

| Band | Enter | Exit |
| --- | --- | --- |
| `mild` | > 2% for 120 s | ≤ 1% for 120 s |
| `high` | > 5% for 60 s | ≤ 2% for 120 s |
| `severe` | > 10% for 30 s | ≤ 5% for 60 s |
| `extreme` | > 20% for 15 s | ≤ 10% for 60 s |

- `channel` is source-local. `observed_seconds` measures continuous observation. `jitter_ms` averages absolute differences between adjacent valid RTT readings over one minute, null without valid pairs.
- `is_default` derives from the client's default connection ID, null if unmatched. Alert evaluation may reuse the marker for 15 seconds. Observe a still-lossy alerted channel for 60 seconds from its last primary role to avoid flapping.
- `active` estimates traffic from at least two valid rates. Require original FEC packets in two intervals in 60 seconds with activity in the latest 15 seconds, or a 15-second mean of at least 256 B/s and either 25% directional share or a one-minute mean of 1 KiB/s. Otherwise classify as low traffic, or null for insufficient evidence. Counts include protocol traffic.
- `fec.active` reflects actual UDP state. `supported` indicates activation or peer support. Retain original, repair, sent byte, recovery, duplicate and invalid counters. Return `delta` only across adjacent active samples without decreases. Overhead is unknown with zero original transmissions.
- `worst_loss` covers all valid channels. `alert_loss` and `peak_loss` cover affected channels only. `detected_at` and `since` are Unix seconds of first continuous exceedance and confirmation. Update severity and peak in one `loss` record per incident. Sustained recovery changes it to `recovered`. Disconnection, instance replacement, configuration changes, telemetry interruption or loss of primary role yield `link_ended` with a reason.

`GET N/link-history?source={id}&target={id}&range={range}` requires distinct nodes in one network. Ranges `15m`, `1h`, `24h` and `7d` use `span` values 5, 60, 60 and 300 seconds. The shortest returns actual observation times. Others return bucket starts, including open buckets.

`points[].protocols` reports per-protocol maxima for probe loss, RTT and jitter. Rates peak over per-sample sums across same-protocol channels. FEC sums interval deltas. A new connection after a same-protocol closure counts as a reconnect. Restoration of a completely lost direction counts once. `changes` records opens, closures, default switches and active-set changes, up to 12 per bucket with excess counted in `omitted`. Break the chart at `gap`. See [storage limits](storage.md#link-history).

## NAT and direct channels

After commit, notify affected online connections to reauthenticate and fetch new targets. Heartbeats cover reconnections and missed notifications. With TUN, static IPv4 or prefix changes rebuild the ET instance because ET 2.7.2 may otherwise update only its internal address. Configuration and runtime readback alone cannot prove OS routing or service recovery. Punching changes also rebuild and may interrupt traffic.

`GET N/telemetry` reports `stats.udp_nat_type` and `stats.tcp_nat_type`, null until known. `peers` lists each channel, including concurrent TCP and UDP links between a pair. `hole_punched` describes establishment only.

For official ET 2.7.2 verify node and connection IDs against ordinary direct connection IDs. True means punched, false ordinary direct, null unknown when ownership, IDs or version cannot be verified. Compare source `routes.next_hop` with destination `peer_id` for actual relaying. Check `updated_at` and subsequent samples because reports on the two ends may differ in time.
