# Manage your first network

**English** · [简体中文](guide.zh-CN.md)

[Start the control plane](../deploy/README.md) and sign in as administrator. This walkthrough uses full members running official EasyTier 2.7.2 clients. To retain existing ET Web identities, [plan the migration](migration.md) before connecting clients. Only one controller should manage an instance.

## Connect two nodes

1. **Create a network.** Use the top network picker. Choose a private subnet or one in `100.64.0.0/10`, for example `100.100.0.0/24`. Avoid host, ISP and VPN ranges.
2. **Set the endpoint.** For remote clients [configure the listener and firewall](../deploy/README.md#direct-et-management). Under System → Gateway set an address both clients can reach before joining. Enable Gateway for discovery and save. Traffic relay can stay off.
3. **Enroll each device.** In Nodes, add the first device. Run its command on that host or set the configuration server URL in the official client and enable secure mode. Issue a separate credential for the second device. Keep each command private.
4. **Verify connectivity.** Check that both nodes are online and synced. Inspect Connections → Topology, then reach a known service at the other node's virtual IP.

| Symptom | Check first |
| --- | --- |
| Always offline | Pre-join access to the TCP endpoint and the device's own configuration URL |
| Both online, no link | Gateway or a reachable manual peer |
| Peers visible, no traffic | Link and path analysis. Consider traffic relay if direct connections fail and there is no fallback. |
| Synced, subnet service unreachable | Receiver OS routes, gateway forwarding, firewall and service listener |

## Mesh and relays

New networks enable TCP and UDP hole punching and disable node relay. Imports and existing networks keep their settings. Management and peer connections are separate. Both discovery methods can coexist.

- **Gateway.** [Set and enable the endpoint](../deploy/README.md#gateway) in System → Gateway. Full members exchange signaling through it and ET tries direct connections. Adjust punching in Settings → Mesh and relays (组网与中继). Traffic relay defaults off.
- **Manual peers.** Under Settings → Mesh and relays → Mesh entry points (组网入口), specify reachable ET nodes. Useful for fixed public addresses, port mappings and independent entry points. Credential nodes cannot use Gateway. Give them a reachable full member.

Gateway defaults off in production. Without either method, a new node may be online but unable to discover peers. See [connector synchronization](contract.md#mesh-entry-points-and-manual-peers).

### DERP relays

Under Settings → Mesh and relays → DERP, add a trusted address such as `derp://relay.example.com:443` or import a map by pasting JSON, choosing a file or fetching a public HTTPS URL once. Try filtering and previewing the [offline sample](derp-map.example.json). Its hosts are placeholders. Select only authorized regions and servers before previewing and publishing. Clients try every enabled address.

DERP defaults off. Managed networks always use secure mode. Only full members receive endpoints. Changes to effective endpoints rebuild affected ET instances and can interrupt traffic. Disabling DERP keeps the addresses and secure mode. Provide your own relays. See [DERP behavior](contract.md#derp-relays).

## Publish and roll back

Set network and allocation defaults in Settings → General and addresses. Select a node name for details or its configuration source or Configure action to edit. Basic and advanced settings share a preview and revision check. The preview estimates which effective configurations need a patch or rebuild.

The database commits atomically. Clients converge individually. Check instance ownership, applied settings and running state. Hostname changes can apply live. MTU changes rebuild the instance and can interrupt traffic. Offline nodes keep their last report. After correcting a startup failure, retry from node details to restart a confirmed stopped instance. Test actual reachability separately.

Check Activity → Configuration history before publishing and keep independent management access. Preview a prior revision's impact and confirm to create a new revision. Membership changes can block rollback. [Database recovery](backup.md) covers the entire instance.

Gateway requires an authenticated full member with a valid public key in this network. Revoking a node closes management and Gateway connections immediately. Reauthorization issues a new URL and identity. Existing P2P and independent DERP paths can survive. The shared network key stays unchanged. See [Authorization and revocation](contract.md#node-authorization-and-revocation).

## Features and limits

| Area | Behavior |
| --- | --- |
| Addresses | Private or shared IPv4, /16 through /30. Automatic fixed addresses by default. Manually pick a free in-network IP at enrollment. Edit the pool or disable automatic assignment under General and addresses without moving existing nodes. |
| Inheritance | MTU, five basic switches and 36 [advanced settings](contract.md#advanced-settings). Explicit equal values remain overrides. Batch reset clears selected MTU and form overrides, preserving route reception, exits and SOCKS5. |
| Routes and services | Inspect publications, mappings and advertisements. Accept all, exclude some, select specific routes or accept none. Choose exit providers and ordered consumers. [TCP/UDP forwarding](contract.md#port-forward-bind-addresses) defaults to loopback and also supports the local virtual IP, all interfaces or a specific IPv4. SOCKS5 defaults off and binds all IPv4 interfaces when enabled. |
| DNS and identity | Mandatory ET secure mode, centrally managed zones, records, default domain and expiring credentials. Override Magic DNS per node. |
| [Firewall](contract.md#firewall) | First match, default action, static IPs, ranges, CIDRs, nested objects, TCP/UDP/ICMP or any protocol, source and destination port ranges. Mix objects and literal addresses. `*` matches any address. Rules stay at their original IPs after renumbering. ET checks inbound and forwarded traffic. Access checks simulate new flows without sending packets. |
| VPN | [Dedicated pools](contract.md#vpn-networks-and-portals) can share WireGuard gateways. A device keeps its pool IP when switching gateways and needs an updated profile. |
| Operations | Topology, matrix, paths, 24-hour traffic, activity, version diffs, SSE and Prometheus. Minute samples last seven days. [Traffic totals](contract.md#telemetry-and-traffic-sampling) skip gaps and counter resets. Revision restore requires unchanged membership and preserves enrollment credentials and observation locks. |

## Dedicated VPN pools

1. In VPN → Gateways, reuse an entry or select a full member, UDP port and externally reachable endpoint.
2. Create a VPN network with a private or shared IPv4 pool such as `10.203.32.0/24`, disjoint from ET and existing routes. Search for gateways and associate one or more. You may save an empty network and edit it later. Switching requires at least two gateways.
3. Open the network, add a device and confirm its reserved IP and gateway. Publish, wait for sync and securely transfer the downloaded `.conf` containing its private key to the device.
4. To switch, change the device's gateway, publish and wait for both gateways to sync. Disable the old tunnel and import the new profile. Expect an interruption. Firewall rules control access across pools.

Use the list to toggle a VPN network or edit its name, pool, gateways and default routes. Before detaching a gateway, move or remove every referencing device in that network, including disabled ones. Remove the tag or deselect the gateway, preview and save. The gateway and other networks remain intact.

Each ET 2.7.2 gateway supports 64 enabled devices across all associated networks, including offline devices. For 256 devices, use a non-overlapping `/23` and four gateways with 64 free slots each. Assign devices explicitly. Multiple gateways do not imply load balancing.

Edit shared ports and endpoints under VPN → Gateways. Manage devices in their VPN network. Node details show gateway status and links only. LayerNet supplies return routes. Add any dynamic subnets advertised by unmanaged peers under Routes → Subnets → Policy settings → Select routes → Advanced.

## Interpret packet loss

An idle direct link can show **Healthy** even when EasyTier has not identified a default channel. LayerNet needs at least two observations per channel and current latency and loss readings. If only one direction has reported, the pair can still show **Unknown**.

Start with communication quality. If the default active TCP channel has 0% probe loss and a lightly used UDP channel has 16%, the overview flags partial degradation. Sustained loss on that UDP channel puts communication at risk if it becomes active or default. Sustained severe loss on every direct channel is critical.

Switch among Quality, Loss and FEC in the matrix. Compare worst, default and active loss. Check the selected path, then the channels in both directions. Channel numbers, durations and switches cover the current continuous observation. Swap endpoints to inspect reverse history.

Active UDP FEC exposes original, repair and recovered packets and overhead. FEC recovery does not reduce measured probe loss. Zero recoveries can mean no eligible traffic. Confirm impact with application metrics.

## Read traffic charts

The overview and full topology animate each direction using measured rates. Focus limits animation to associated links. New rates change pulse frequency and brightness. Zero or expired samples stop new pulses while existing ones finish. Pulses reflect byte deltas including ET overhead, without representing individual packets or timing. Select a link for both rates. Pause animation on the canvas or use reduced motion to keep numeric readings.

See [Telemetry](contract.md#telemetry-and-traffic-sampling) and [Monitoring](../deploy/monitoring/README.md).
