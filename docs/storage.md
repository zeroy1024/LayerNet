# Storage and traffic accounting

**English** · [简体中文](storage.zh-CN.md)

SQLite is the default. [PostgreSQL](../deploy/README.md#postgresql) allows independent backups and separates query load if you operate a database service. Both modes use one controller. ET connections, admin sessions and the latest 15 minutes of rates stay in memory without Valkey. Remote database availability and latency affect the controller.

## Consistency

- Both backends share validation, node identity, revision and event logic. Network and node revisions commit with history. ET notifications follow commit. Client reports confirm applied state. Only managed databases are accepted.
- SQLite retains its migrations, WAL, one writer and two readers. PostgreSQL uses [separate migrations](../migrations/postgres/0001_control.sql), up to six primary and two read-only history connections. [Repeatable read](https://www.postgresql.org/docs/18/transaction-iso.html) keeps membership consistent across primary queries. On HTTP 409 fetch the latest revision and preview again.
- Unique indexes enforce addresses and names. PostgreSQL uses explicit identity columns for creation order and SQLite-compatible ASCII case rules. Both require matching revisions and active authorization for sample writes.
- Each node retains the last valid reading per minute for seven days with hourly cleanup. PostgreSQL reserves 15% of each sample page and leaves counters unindexed for [HOT updates](https://www.postgresql.org/docs/18/storage-hot.html). Reassess update rates, bloat and autovacuum in production.

## Data access

[Database](../crates/layernet-server/src/database.rs) owns SQLx primary and reader pools. [Query modules](../crates/layernet-server/src/database/) cover configuration, nodes, identities, inventory, traffic, monitoring and maintenance. SQL shares parameter binding. JSON, aggregation, isolation and backup vary by dialect. SQLite supports local snapshots. Use database tools for PostgreSQL.

- **Writes.** Business logic opens a transaction, calls methods on the same `Transaction` and commits explicitly. SQLx rolls back on failure or cancellation. Never acquire another primary connection via `Database` inside the transaction. SQLite has only one.
- **Traffic.** [SampleWindow](../crates/layernet-server/src/database/samples.rs) binds network, revision and read-only transaction. [History](../crates/layernet-server/src/runtime/traffic_history.rs) handles rolling caches and presentation semantics.
- **Errors.** Storage distinguishes missing records, uniqueness, concurrent updates, invalid data and other failures. The [API](../crates/layernet-server/src/error.rs) maps these to HTTP without exposing SQL, row contents or connection details.

## Link history

Live channels and alert timers belong to reporting sessions. [History](../crates/layernet-server/src/runtime/quality/history.rs) aggregates by source, destination and protocol. The 15-minute in-memory window holds at most 92,160 readings globally and evicts oldest first. Missing direct links record transitions only. No full matrix is preallocated.

`link_samples` keys include both endpoints, interval length and start second. One-minute aggregates last 24 hours and five-minute aggregates seven days. Cleanup runs hourly. Deleting either endpoint cascades. Directional range queries merge in-memory buckets.

Every 15 seconds, flush closed buckets in batches up to 256. Active buckets and pending writes each cap at 32,768. Capacity exhaustion counts as a sampling failure. Failed batches remain pending but overflow can lose older intervals. Clean shutdown tries to persist partial buckets. Restart resumes aggregates with a break in the chart. Crashes or shutdown timeouts can lose unflushed data. Live windows, roles and timers restart.

Alerts update one record per unique `activity.link_episode`. Active records survive rotation. Closed events last 30 days. See [quality rules](contract.md#link-quality-and-history).

## Queries

Node detail reads 24 hours plus one baseline. The overview includes network minute deltas, daily node totals, recent 15-minute deltas and four peak resolutions. See [sampling rules](contract.md#telemetry-and-traffic-sampling) for missing data, counter epochs, decreases and incomplete minutes.

SQLite joins adjacent minutes by primary key. The [PostgreSQL query](../crates/layernet-server/src/database/overview_postgres.sql) uses `lag`, checks consecutive minutes and epochs, then uses `GROUPING SETS` for both node and minute totals. Both share peak calculations and response shape.

## Three optimizations

**Session concurrency.** Stable heartbeats, Gateway connector checks, telemetry and readback release the session-table mutex during queries. Each connection serializes samples and reports. Publication, revocation, retry, takeover and disconnect wait for in-flight work to prevent stale writes. First authentication, cache rebuilds and inventory requiring consistent configuration and session state retain mutual exclusion. Remote latency still affects waiters.

**Rolling minutes.** The [overview](../crates/layernet-server/src/runtime/traffic_history.rs) reuses completed minutes only. Each network caches minute summaries, node totals and recent detail. Same-minute queries read the current delta and baseline. Advancing subtracts expired 24-hour deltas and adds completed minutes. Separate valid counts and 128-bit sums distinguish missing data and prevent overflow.

Each query checks revision, boundaries and readings in one snapshot. Rebuild after revision changes, clock rollback, over 60 minutes without queries or late data in closed minutes. Cache at most 16 networks, evicting the oldest queried minute first. Restart forces a database read. One controller must own all writes. Never edit live history directly.

**Write deduplication.** Skip a sample only after successful persistence in the same session with identical node revision, minute, epoch and byte counters. Still check revision and revocation and update rates, alerts and sessions. Deduplicate only verified error-free reports with identical revision, hostname, IP and MTU. Changed counters persist immediately without buffering or deferred shutdown writes.

## Benchmarks

Reported medians in milliseconds from three `make bench-storage` runs per version, using fresh SQLite files, temporary PostgreSQL 18.7 over loopback TLS and Rust Debug with four Tokio workers.

| Measurement | SQLite before | After | PostgreSQL before | After |
|---|---:|---:|---:|---:|
| First overview (512 nodes) | 911.16 | 854.53 | 772.14 | 725.12 |
| Same-minute refresh | 906.91 | 23.10 | 782.77 | 23.44 |
| Advance one minute | 904.05 | 30.13 | 780.66 | 31.12 |
| Repeated counters, batch | 140.96 | 80.56 | 175.09 | 41.40 |
| Repeated counters, session lock p95 | 5.883 | 0.112 | 13.634 | 0.421 |
| Changing counters, batch | 137.48 | 74.21 | 164.96 | 25.15 |
| Changing counters, session lock p95 | 6.275 | 0.094 | 6.407 | 0.257 |

- Overview used 512 nodes × 1,447 synthetic readings for one day, baseline and rolling updates. Each run measured one cold, three same-minute and five advancing requests including SQL, aggregation and JSON. Each checked window, membership and totals. Full recomputation covered gaps, epoch changes, one-sided resets, large counters, late arrivals and deletions.
- 64 authenticated simulated sessions ran 12 concurrent rounds of sampling and readback (768 pairs). A concurrent branch in each task measured lock acquisition. Results report the median of three p95s, distinct from heartbeat latency. Changing counters every fourth round reduced sample writes from 768 to 192 and readbacks from 768 to 64 on both backends. Changing every round next kept 768 samples and reduced duplicate readbacks from 768 to zero. Triggers counted changed rows and contributed to batch time.
- Loopback HTTP with `make test-samples-scale` and `make test-postgres SCALE=1` used 512 × 1,441 readings. SQLite took 893, 28 and 25 ms. PostgreSQL took 703, 32 and 21 ms, crossing a minute boundary after the first request and validating the actual window.

These local short synthetic runs measure relative changes. Cold loads, invalidation and eviction still recompute. ET integration tests functionality separately. Cross-host networking, production disks, seven-day capacity and long-lived multi-user load remain unmeasured.

## Data access refactor

Baseline `1e8fc79` includes all three optimizations. Each binary ran three times with the same load and timing, then four more times each in two old/new/new/old sequences using the same isolated script. Cold loads, batches and per-run p95s use seven-value medians. Same-minute and advancing medians use 21 and 35 values respectively. Times are in milliseconds.

| Measurement | SQLite before | After | PostgreSQL before | After |
|---|---:|---:|---:|---:|
| First overview (512 nodes) | 867.333 | 873.647 | 719.442 | 735.660 |
| Same-minute refresh | 24.172 | 24.086 | 24.371 | 24.742 |
| Advance one minute | 31.322 | 31.241 | 32.861 | 32.907 |
| Repeated counters, batch | 80.887 | 77.331 | 44.398 | 38.317 |
| Repeated counters, session lock p95 | 0.092 | 0.132 | 0.301 | 0.276 |
| Changing counters, batch | 58.352 | 61.989 | 23.371 | 23.381 |
| Changing counters, session lock p95 | 0.125 | 0.130 | 0.265 | 0.272 |

Overview medians changed by at most 2.3%. Repeated-counter batch times fell 4.4% on SQLite and 13.7% on PostgreSQL. Changing-counter batches rose 6.2% and 0.04%. Short, variable batches do not establish a consistent performance effect.

| Batch range (ms) | SQLite before | After | PostgreSQL before | After |
|---|---:|---:|---:|---:|
| Repeated counters | 50.393–93.630 | 52.371–86.117 | 35.819–46.564 | 37.229–44.244 |
| Changing counters | 43.965–80.553 | 47.991–81.504 | 22.232–24.473 | 22.335–28.515 |

Each 768-pair batch finished within one minute boundary. Both versions and backends wrote 192 samples and 64 readbacks for repeated counters, 768 and zero for changing counters. After timing, the refactor [also checks](../crates/layernet-server/src/storage_bench.rs) uncommitted rollback and old/new reader visibility around committed member deletion.
