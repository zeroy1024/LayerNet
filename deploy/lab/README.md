# Multi-node Docker acceptance tests

**English** · [简体中文](README.zh-CN.md)

These tests create disposable local environments with a Linux ARM64 Release build of LayerNet and the official EasyTier 2.7.2 aarch64 package. Existing deployments stay separate.

## Run

For a UI preview use `make preview` and the [development guide](../dev/README.md). For acceptance run `make test-network` at the repository root. Make builds web/dist and the Linux release in containers, then creates a worktree-specific test image. Each suite below can run independently. Only the orchestrator mounts the Docker socket.

The legacy native entry points below require a prebuilt web/dist, host tools and Cargo cache.

```sh
python3 -B scripts/network/build_docker_lab.py
python3 -B scripts/network/docker_lab.py
```

Repeat just the second command to rerun. A successful run prints a directory with report.md and snapshot.json for replaying the UI. Failures return nonzero and produce no pass report. Addresses and topology come from web/src/example.json. Each run creates new instances, identities and keys.

- Use local Linux ARM64 Docker via Kiri on macOS or /var/run/docker.sock on Linux. Use the default local Docker builder. Remote contexts are ignored.
- Native prerequisites are Python 3.9+, Cargo, curl, Docker and Buildx. The build prepares locked Linux dependencies, verifies the official archive SHA-256 and produces `layernet-lab:et272`. Debian build and diagnostic tools stay in the image. Cargo builds offline from project cache. Images and caches are reused.
- The kernel needs TUN and WireGuard. Test targets have no privileged mode, host networking, host directory mounts or published ports. ET gets NET_ADMIN and /dev/net/tun. WireGuard clients get NET_ADMIN only.
- Six internal bridges isolate the underlay `10.236.212.0/24`, ET virtual network `10.42.0.0/24` and five proxy ranges `10.231.0.0/24` through `10.231.4.0/24`. Conflicts fail creation without joining existing bridges.
- Temporary data, credentials and client files stay in tmpfs. Random `org.layernet.run` labels scope cleanup on exit, failure and Ctrl+C. After daemon failure or forced termination check leftovers against the printed run ID.

## Subnet routes and exits

`make test-routes` uses eight official clients, bridge `10.236.208.0/24` and `10.229.0.0/24` through `10.229.4.0/24`.

- Check defaults, overrides, explicit selection, empty lists, literal CIDRs, mappings and toggles against actual Linux TUN routes and TCP/UDP reachability.
- Check previews, revisions, invalid references, dependent removal and restore. VPN system return paths remain independent of user selections.
- Direct two unadvertised isolated destinations into TUN. Compare traffic with Ceres and Sol-Gateway in either priority order and after clearing exits. Preserve host and container default routes.

## Multiple VPN gateways

`make test-vpn` uses bridge `10.236.209.0/24`, five subnets from `10.227.0.0/24` through `10.227.4.0/24`, eight official clients and two Linux kernel WireGuard devices. Successful reports at `.local/docker-lab/<run-id>-vpn.json` contain image ID, duration and passed checks only.

1. Verify Atlas's original proxy routes. Associate `10.203.32.0/24` with Aero-Gateway and Sol-Gateway and `10.203.33.0/28` with Aero-Gateway. Inspect Atlas's TUN routes after controller delivery without adding return routes manually.
2. Give each terminal a separate pool via Aero-Gateway. Check downloaded addresses, endpoints and routes. Initiate TCP and UDP from both terminals and Atlas, check random echoes and original subnet reachability.
3. Move `10.203.32.8` to Sol-Gateway and back. Wait for both gateway reports each time. Verify the old tunnel stops carrying traffic, old profiles cannot handshake and the new profile restores both directions. Keep the other device unchanged. Check active IPs and devices on each portal.
4. Deny TCP to Atlas by pool CIDR and reverse UDP by device IP. Switch both ways with rules intact. Only the two gateways should update. Check enforcement, the unaffected pool and recovery after removing rules.
5. Verify device route precedence. Disable the device and network in stages, checking profile availability, loss of traffic in both directions, VPN route withdrawal and retention of original routes.

## Secure mode and performance

`make test-secure` checks Noise authentication on eight clients, TCP after revocation returns, policy restore, controller restart and reenrollment with rotated credentials. Reports contain measurements and assertions only.

`python3 -B scripts/network/docker_secure_perf.py` compares two isolated clients with identical binaries. The ordinary-mode comparison runs separately from LayerNet. Both use direct UDP, AES-GCM and MTU 1380 for four rounds per mode, alternating direction. Compare TCP throughput, 32-byte echo RTT, UDP loss at 100 Mbps and ET CPU on both ends. Avoid competing load. Local figures cannot predict public network performance.

## Acceptance criteria

The 15 containers comprise a controller, eight ET clients, five isolated subnet targets and one WireGuard client. HTTP stays inside the controller. An internal TCP forwarder passes only ET management to controller loopback. Tokens enter each client via standard input. Each client has its own TUN, machine ID and configuration directory.

The initial topology enables Gateway and punching without manual peers. Check Gateway telemetry and `easytier-cli -o json connector list` in each container. Each full member must have exactly one Gateway connector. Credential nodes use an explicit full member as manual peer.

1. Verify readback, Linux TUN IPs and effective MTUs. With encryption and no UDP FEC, ET 2.7.2 `NicCtx::virtual_nic_config` reserves 28 bytes. Configured 1380 yields 1352. Change only Nova's address, then restore. Check the new and retired addresses, MTU override and both protocols to and from Atlas.
2. Test each ordered ET virtual-IP pair with TCP and UDP, validating target ID and nonce. Initial and restored networks each have 56 directions, totaling 224 protocol checks. Allow convergence for expected successes.
3. Each subnet contains only a gateway and target. Verify initial isolation, publish five routes and test both protocols. Withdraw one route and check remote routing and adjacent subnets.
4. On the same port, test loopback, virtual, wildcard and explicit IPv4 binds for TCP and UDP from loopback, overlay and bridge. Remove forwards. Check specific sources, inbound and forward chains, rule order and default denial. Use fresh connections, target counters and independent positive controls.
5. Validate the synced gateway's WireGuard profile, endpoint, device IP and single /32. Check kernel handshake, TCP, UDP and revocation. Never execute shell directives from a profile.
6. Check data paths during controller downtime. On restart verify Gateway reconnects, peers remain empty and revisions and Linux TUN interface indexes stay unchanged. Disconnect Vega through two edits and check latest-state convergence. Change default MTU and restore history. Check seven inheriting interfaces and one override. Wait for all clients to report seven direct peers and compare both reports per pair.

Shared kernel and bridges cannot model ISP latency, public NAT, other OS drivers, physical routing conflicts or live cutover. Verify Compose and systemd on target hosts.

## Render saved connections

With browser test dependencies and macOS Chrome, replace `RUN_ID` with the run ID below to render a saved snapshot offline after teardown.

```sh
node web/tests/docker-view.mjs < .local/docker-lab/RUN_ID/snapshot.json
```

Outputs are `.local/docker-lab/topology.png` and `.local/docker-lab/matrix.png`. The controller supplies the default layout and clients supply links and metrics.

## NAT tests

Use `make test-nat`. For custom rounds use the native commands below with the dedicated image. Rebuild older images missing nftables. These subnets can coexist with eight-node preview.

```sh
python3 -B scripts/network/build_docker_lab.py
python3 -B scripts/network/docker_nat.py --rounds 2
```

Select `--case udp`, `--case tcp`, `--case both`, `--case double` or `--case symmetric`. `--rounds` accepts 1–5, default 1. The script prints each verdict and writes successful reports under `.local/docker-lab`.

- Separate controller and relay containers. Each endpoint has an internal bridge and Linux NAT gateway. Ranges span `10.236.223.0/24` through `10.236.226.0/24` with overlay `10.42.78.0/24`. Endpoints route only to simulated outside networks, without external default routes or host ports.
- All five cases disable Gateway and associate the sole manual listener with Seed. Only Seed relays. Verify runtime connectors and no self-connection. In the UDP case delay Seed startup and restart after punching. Check retained peer settings, ET IDs, TUN interfaces and revisions.
- Managed ET 2.7.2 cannot specify STUN lists. Map default STUN names only inside test containers to three local responders returning observed source IPs and ports. Leave host DNS and routes alone.
- Use stateful Linux SNAT with unmatched inbound connections denied in router namespaces. Double NAT chains two gateways on B. Symmetric NAT changes port mappings at both ends and requires matching ET detection.
- Establish a relay-only baseline with punching off. Publish each mode through LayerNet. For direct cases check readback, punching flags, nonzero latency and direct next hops on both sides. Stop the relay, verify bidirectional TCP/UDP and check increasing outbound counters at both gateways.
- Symmetric NAT checks **relay availability**. With UDP punching alone, direct channels must remain absent during observation, the relay remains next hop and TCP/UDP work both ways. This provides no evidence of successful symmetric punching.
- Finally isolate Seed management while keeping its data process alive. Disable punching and cold-start both ends. Verify Seed-only connectors and relay traffic. Restore management and verify connectors and both directions again.
- Timings include publication, readback, detection, sampling and waits. RTT measures virtual networking within one kernel.

Local tests use no SSH or remote operations. Public tests require separate authorization for specific hosts and temporary services.

## Gateway and co-located clients

Run `make test-gateway` or the native entry below after building the current image. Serialize with NAT tests because subnets overlap. Each run uses a fresh database and official clients without external default routes.

```sh
python3 -B scripts/network/build_docker_lab.py
python3 -B scripts/network/docker_gateway.py
```

Run all three groups or choose `--case gateway`, `--case relay` or `--case recovery`. Reports go to `.local/docker-lab/<run-id>-gateway.json`. On the simulated `10.236.223.0/24` outside network, management and Gateway share `10.236.223.2:22020` internally. No host ports are published.

- **gateway** starts A and B behind independent NATs without Seed, manual peers or mapped business ports. With Gateway disabled through the API, management works but peers remain undiscovered. Enabling it teaches addresses. Without punching, default Gateway cannot relay TCP or UDP. Check one Gateway connector per client and no extra business node.
- Test UDP only, TCP only and both. Require matching channel reports, measured latency and direct next hops at each end, with at least one direct protocol in dual mode. Verify TCP and UDP both ways at each step. Disable Gateway again, check increasing counters to peers and restore without changing ET IDs, TUN interfaces or revisions.
- Run an ordinary ET client beside the live controller using its own directories, machine ID and process, sharing IP and namespace on mesh port 11010. Test A and B both ways. Stop only this client, restart both NAT endpoints and check renewed punching. Restore the local client, create a second network on the same Gateway and verify membership isolation.
- **relay** uses separate containers without a co-located client or controller TUN. Disable punching on both clients. Verify CLI, controller routes and traffic with relay enabled, disabled and restored while signaling continues.
- **recovery** uses double NAT on B and Gateway-assisted direct UDP. With the same database restart with Gateway disabled then enabled, testing traffic during both outages. Verify connector withdrawal and restoration without changing TUN, ET IDs or revisions.

## Three-host rollout

The optional `controller-amd64` target exports a Linux x86_64 controller. Prepare web/dist and the workspace Cargo cache required by the Dockerfile. Run locally with a new empty output directory.

```sh
CARGO_HOME="$PWD/.local/cargo" cargo fetch --locked --target x86_64-unknown-linux-gnu
docker buildx build --target controller-amd64 -f deploy/lab/Dockerfile \
  --output type=local,dest=.local/docker-lab/amd64-controller .
```

Use one time-limited isolated container per authorized host, fresh identities, empty configuration directories and container TUN. The bootstrap container runs the controller on loopback for both HTTP and raw management. Expose only the test bootstrap port and short-lived mutual TLS endpoint. Both remote containers use local loopback forwarding with hostname verification and distinct client certificates, without ET Web. A single-process Nginx stream proxy can run with restricted permissions. Verify handshakes and controller records.

[public_control.py](../../scripts/public_control.py) provides local helpers on the controller host. It creates no containers or SSH sessions. It checks the container name, matching run label and running state for `RUN=ln-live-<12 lowercase hex digits>` via local Docker, then pins the ID. Admin credentials stay in `/tmp/ln/admin`. Use `LiveControl.create` only with an empty managed database. Pass enrollment data to the appropriate test process only. Keep returned values, VPN profiles and raw logs out of reports. Call `logout` and reclaim containers by run label.

Check applied revisions, client interfaces and requests with random replies. Test one management disconnect separately from controller shutdown. Keep issuing fresh requests during rebuilds and record failures separately. Verify both next hops and punching connections, then verify direct paths disappear when returning to relay. Compare restored contents with snapshots while revision numbers advance.

For IPv4-only changes read `LiveControl.report()`, verify each host with `check_local_ipv4(ip, mtu)` and test the new address from both other endpoints. Supply configured MTU. The checker reserves 28 bytes for lab encryption. Treat ET/kernel mismatch as delivery failure even if a separate diagnostic rebuild succeeds.
