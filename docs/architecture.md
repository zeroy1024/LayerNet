# Architecture and maintenance

**English** · [简体中文](architecture.zh-CN.md)

[Documentation](README.md) · [API](contract.md) · [Storage](storage.md) · [Development](../deploy/dev/README.md)

A single `layernet-server` serves web assets, the API, management connections and optional Gateway. Official EasyTier clients handle direct traffic. The built-in Gateway carries application traffic only with explicit relay permission.

```text
 Browser (React, TanStack)
       |  /api/v1 + SSE
       v
 +---------------------- layernet-server -------------------------+
 | api ----> application ----> domain                             |
 |              |                 |                               |
 |              |                 +----> layernet-core            |
 |              |                        policy / engine / subnet |
 |              v                                                 |
 | database <---+----> control <---- Handler ----+                |
 |  SQLx                 |                       |                |
 |                       v                       |                |
 |                    runtime               layernet-easytier     |
 |                   observations           management / compile  |
 |                                          reconcile / gateway   |
 +----+-----------------------------------------+-----------------+
      |                                         | TCP
 SQLite or PostgreSQL                           |
                                       +--------+---------+
                                       |                  |
                                   ET node A <========> ET node B
```

Arrows represent calls and data flow. Rust dependencies are `server → core` and `server → easytier → core`. Long-lived ET connections, admin sessions and live windows stay in one process even with PostgreSQL.

## Code ownership

| Area | Start here |
| --- | --- |
| API, authentication order and body limits | [api.rs](../crates/layernet-server/src/api.rs), [Request guard](../crates/layernet-server/src/api/guard.rs), [Admin authentication](../crates/layernet-server/src/auth.rs) |
| Networks, nodes, import, history, samples, commands and VPN export | [application](../crates/layernet-server/src/application/) |
| Snapshots, cross-resource validation and impact | [domain](../crates/layernet-server/src/domain/) |
| Policy, inheritance, ownership and allocation | [core/policy](../crates/layernet-core/src/policy/), [subnet.rs](../crates/layernet-core/src/subnet.rs) |
| Engine inputs, impact levels and readback | [core/engine.rs](../crates/layernet-core/src/engine.rs) |
| ET admission, configuration protocol and telemetry | [management](../crates/layernet-easytier/src/management/), [compile.rs](../crates/layernet-easytier/src/compile.rs), [reconcile.rs](../crates/layernet-easytier/src/reconcile.rs), [telemetry.rs](../crates/layernet-easytier/src/telemetry.rs) |
| Sessions, identity, delivery and presence | [control](../crates/layernet-server/src/control/) |
| Gateway configuration, isolation and connectors | [Server settings](../crates/layernet-server/src/gateway.rs), [Runtime](../crates/layernet-easytier/src/gateway/), [Connector](../crates/layernet-easytier/src/gateway_connector.rs) |
| Live snapshots, trends and loss events | [runtime.rs](../crates/layernet-server/src/runtime.rs), [runtime](../crates/layernet-server/src/runtime/) |
| Storage, monitoring, backups and restore | [database](../crates/layernet-server/src/database/), [observability](../crates/layernet-server/src/observability/), [maintenance.rs](../crates/layernet-server/src/maintenance.rs) |
| Browser session, page state, features and requests | [app](../web/src/app/), [features](../web/src/features/), [api](../web/src/api/), [UI guidelines](../web/DESIGN.md) |

## How configuration takes effect

```text
 edit / restore
      |
      v
 Blueprint + base revision
      |
      +--> validation --> candidates --> ET comparison --> Preview
      |                                    |                 |
      |                           Unchanged / Patch / Rebuild |
      v                                                      |
 check revision again <--------------------------------------+
      |
      +-- preview only --> return
      |
      v
 transaction --> commit --> notify member IDs
                                  |
 heartbeat / reconnect -----------+
                                  v
 recheck identity --> Desired --> inspect --> validate --> apply
                                    |                      |
                                    +------ read back <----+
                                                |
                                      verify runtime + report
```

1. [Configuration commands](../crates/layernet-server/src/application/configuration.rs) enforce edit boundaries and revision checks for networks, single nodes and full policies. History restores must satisfy current membership and validation.
2. [ChangePlan](../crates/layernet-server/src/domain/planning.rs) binds the base revision, before and after snapshots and preview. Commands move the draft into compilation and recover the target policy after publication without another full copy. Compilation runs outside the write transaction and lifecycle write lock. Preview and publication independently recompute impact server-side.
3. [Dependencies](../crates/layernet-core/src/policy/dependencies.rs) derive from the current snapshot. Disabled services retain owners. ACL and service literal IPs keep their meaning. Candidates include indirect changes to route receivers, VPN returns and credential distribution.
4. The [compiler](../crates/layernet-easytier/src/compile.rs) compares effective configurations. Preview uses `InstancePlan` and considers identity ownership for rebuilds. Runtime attaches credentials separately. Preserve explicit overrides even if equal to inherited values. Increment node runtime revisions only for effective changes.
5. The [deployment transaction](../crates/layernet-server/src/application/deployment.rs) rechecks revisions, names and DERP identity constraints. It commits network changes, node revisions, history and change events together. In-memory broadcasts notify affected members after commit. Heartbeats and reconnects recheck the database. Browser SSE is separate.
6. [Reconciliation](../crates/layernet-easytier/src/reconcile/worker.rs) runs serially per management session. Verify instance ownership and compare actual client state before writing. A failed compound patch may have applied partially. Preserve the full rebuild path. Check for superseded targets before critical writes.
7. Management presence, matching configuration, running instances and working traffic are distinct evidence. Continue reporting drift on processed revisions. Manual retry creates a new revision for online managed nodes failing at their current revision only. Observation requires ownership checks and explicit administrator takeover.

## Sessions and locks

The [session table](../crates/layernet-server/src/control/session.rs) and [admission](../crates/layernet-server/src/control/admission.rs) protect presence. Keep the raw table inside `control`. Application commands access members through `SessionChange` while holding the lifecycle write lock.

- Acquire the lifecycle lock before the session table. Heartbeats and reports take read locks. Revocation, disconnect, Gateway changes and publication take write locks. Serialize full authentication and first binding per node.
- Fast heartbeats extract the node ID, release the table for database reads, then recheck session, credential digest, machine, client version, network and node revisions and observation state under the table lock. Reauthenticate on any mismatch.
- Reports and samples clone the session Worker, release the global table and then wait on the Worker. Keep the lifecycle read lock during I/O. Disconnect and revocation wait for in-flight work. Old sessions and revisions cannot acknowledge new configuration.
- [Revocation and deletion](../crates/layernet-server/src/application/lifecycle.rs) invalidate connections and Gateway authorization before commit. Conversion to a credential node clears full identity and cache. A rolled-back transaction may still disconnect a client. Reauthenticate against persisted state at the next heartbeat. Preserve this ordering before notifications.
- Gateway settings have their own revision. Replace the instance after saving, shut down the old one and clear target caches. Dynamic connectors manage only marked entries. Preserve manual peers and network and node revisions.

## Telemetry and the UI

[Topology collection](../crates/layernet-easytier/src/telemetry/topology.rs) projects ET data onto controlled fields and computes per-connection deltas. [Status and metrics](../crates/layernet-server/src/observability/status.rs) take IDs, revisions, times and shared immutable statistics from a session snapshot. Release the table before aggregation and formatting. Exclude authentication caches, VPN profiles and connection handles.

Store VPN profiles separately. Export only from the matching gateway with fresh telemetry and verified revision. `Profiles` holds one table lock through policy read, validation, generation and audit commit. Exclude raw client responses and keys from ordinary APIs, events and logs.

[Live windows](../crates/layernet-server/src/runtime/windows.rs) record 15 minutes at five-second intervals. Reports require current revisions and ages below 30 seconds. Preserve gaps on epoch changes, disconnects and missed samples. [History](../crates/layernet-server/src/runtime/traffic_history.rs) caches closed minutes and reads the current minute in the same snapshot. Handle late and canceled writes during invalidation. See [storage](storage.md).

[Link quality](../crates/layernet-server/src/runtime/quality/) reuses management RPC. The adapter matches identities, computes deltas and assigns local channel numbers. Each session evaluates roles, sustained loss and recovery. Recheck destination revision, peer ID and counter epoch during aggregation. Expose default channel, active channels and selected route independently. The UI consumes server-side directional and pair states. History queries fetch one direction on demand. These observations never steer ET routing.

## Frontend boundaries

```text
main → Gate → App → Workspace
                         |
            +------------+-------------+
            |            |             |
          Layout       Content      Overlays
                         |             |
                         +-- features -+
                                |
                  +-------------+-------------+
                  |             |             |
              components      queries        lib
                  |             |             |
                 UI            api      engine / policy
                                |
                           /api/v1 + SSE
```

The [workspace](../web/src/app/workspace.tsx) owns inventory, global targets and import sessions. [Navigation](../web/src/lib/navigation.ts) restores network and resource from the URL. Node details retain list filters and selections and remount on node changes. Import validation ends with the page. Creation results survive in the workspace until credentials are acknowledged.

| Area | Ownership |
| --- | --- |
| Composition | [Page assembly](../web/src/app/workspace-content.tsx) and [overlays](../web/src/app/workspace-overlays.tsx) compose [features](../web/src/features/). Pass callbacks across features instead of importing pages. |
| Interaction | Use the [UI entry](../web/src/components/ui.tsx), [shared components](../web/src/components/) and lifecycle [hooks](../web/src/hooks/). Keep [pure logic](../web/src/lib/) free of React. |
| Data | The [API](../web/src/api/) implements HTTP. [Query keys](../web/src/queries/keys.ts) include network, revision and preview content. [Invalidation](../web/src/queries/invalidation.ts) controls refresh. Cancel reads as needed. Submitted writes finish independently and must never automatically retry on timeout. |
| Sessions | [SSE](../web/src/app/event-stream.ts) coalesces updates for 500 ms and reconnects after five seconds. Clear caches on expiry. Late responses cannot clear newer sessions. [Reports](../web/src/lib/runtime.ts) expire at 30 seconds and [rates](../web/src/lib/link-traffic.ts) at 15. Distinguish missing from zero. |
| Loading | Load common inventory after login. Load system, import, history detail and editors on demand. [Deferred loading](../web/src/components/deferred.tsx) reuses modules only. Component instances own targets and drafts. Keep navigation on page failures. |

[List history](../web/src/hooks/use-list-history.tsx) restores controls and scrolling by browser entry, up to 64 per workspace. Selections are per network. Keep searches, selections and scroll positions out of URLs and persistent storage. Editors, pending policies and credentials stay outside list caches.

[Connectivity](../web/src/lib/connectivity.ts) indexes peers per source. Matrix, targets and path analysis share channel classification and stats with same-direction routing. [Advertisements](../web/src/lib/route-plan.ts) require gateway identity, revision and valid receiver reports. Service details and access checks share [virtual entry logic](../web/src/lib/firewall.ts). The server decides rule matches.

### Drafts and publication

1. Pin the base revision on open. Refresh may invalidate it but cannot replace it. Check node revision, ID and instance for node edits. [Policy pages](../web/src/app/policy-page.tsx) preserve editors and block submission on refresh failure.
2. [Publication](../web/src/components/use-publication.ts) and [preview](../web/src/hooks/use-config-preview.ts) share [state checks](../web/src/lib/policy/publication.ts). Direct save also checks preview. Rebuilds or affected nodes with warnings require confirmation. Dedicated name-only forms retain direct submission.
3. Combine network or node fields with policy in one PATCH. PUT full policies. Include only selected nodes with independent MTUs in `reset_mtu`. Preview never writes. Submit its exact revision and draft.
4. History, imports, backups and Gateway keep separate commands and a shared [submission lock](../web/src/hooks/use-submission.ts). Revalidate failed imports and recompare conflicting restores. Bind [VPN profiles](../web/src/features/vpn/use-vpn-profile.ts) to the current overlay, revision and device. Release download resources on close.

Stale drafts cannot resubmit. [Conflict comparison](../web/src/features/nodes/config-conflict.tsx) reads the latest policy and rebuilds only after explicit discard. After policy, node, takeover, retry and restore operations, [progress](../web/src/lib/policy/deployment.ts) follows server revision rules. Store up to five records per network containing only node IDs, instance IDs and revisions. Clear on workspace reload. Reuse inventory readback without additional publication, probes or retries.

## Integrating an EasyTier fork

Only the official adapter exists today. Protocol-compatible forks can reuse it. Address concrete differences at these boundaries.

1. [Workspace dependencies](../Cargo.toml) pin the linked libraries. The [lab client](../deploy/dev/Dockerfile) and installed clients are separate inputs. Cargo changes affect neither.
2. [Compatibility](../crates/layernet-easytier/src/compatibility.rs) owns heartbeat capabilities and version-specific telemetry. Preserve encryption and configuration source requirements. Recognize `2.7.2` before the first hyphen, including build suffixes. Only for that version infer punching and DERP internal channels and treat zero latency as unmeasured. Preserve other versions' latency without those inferences. A fork changing semantics must identify itself distinctly. Review release scripts and docs when changing version labels.
3. For new settings check model, explicit overrides, inheritance, validation, candidates, compilation, patches, readback and UI. Define behavior for missing mandatory capabilities and offline nodes. Keep ET types and [sparse defaults](../crates/layernet-easytier/src/advanced.rs) in the adapter. Persist intent only. Use `validate_advanced`, `validate_network_options` and `impact` in `layernet_easytier::policy` in place of the old `validate` methods and `impact_from`.
4. Start at [engine types](../web/src/api/engine.ts) and [field ownership](../web/src/lib/engine/fields.ts). Share advanced definitions across defaults and overrides. Keep reception, exits and proxies in dedicated editors. Update [engine helpers](../web/src/lib/engine/), [import validation](../web/src/features/import/import-schema.ts) and [OpenAPI](openapi.json). Check `make unit-web CASE=config-contract` and `make unit-web CASE=policy-drafts`. Field additions alone need no workspace, session or publication changes.
5. Test official, fork and mixed peers separately. Check identity handshake, traffic and relay beyond management compatibility. Review both licenses and rebuild instructions.

## Verification

| Change | Target |
| --- | --- |
| Dependencies | `make test-architecture` checks Cargo edges, HTTP/storage boundaries, sessions and version handling. Included in `make test-server`. |
| Resources, inheritance, compilation | `make unit-server CASE=mixed_policy_projections` and `make unit-server CASE=domain::` |
| Preview memory | `make bench-preview` runs 16 parallel previews in each of five temporary processes. Check impact, policy, revision and median peak RSS under equal builds and concurrency. |
| Sessions, publishing and stale reports | `make unit-server CASE=control::` and `make unit-server CASE=reconcile::` |
| API, imports, recovery | `make test-api` |
| Protocol and Gateway | `make test-client`, `make test-gateway`, `make test-secure`, `make test-derp` |
| Samples and storage | `make test-postgres`, `make test-samples-scale`, `make bench-storage` |
| Frontend contracts | [Dependencies](../web/tests/architecture.mjs), [configuration](../web/tests/config-contract.mjs) and [requests](../web/tests/api-contract.mjs) run with `make test-web`. |
| UI, sessions and refresh | `make unit-web CASE=session`, `make test-web`, `make test-browser` |

Choose [targeted checks](../deploy/dev/README.md). Full `make test-all`, standalone PostgreSQL, scale tests and storage benchmarks are separate runs.
