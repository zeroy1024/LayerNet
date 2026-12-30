# Control plane monitoring

**English** · [简体中文](README.zh-CN.md)

System → Control plane shows process resources, API latency, management connections, telemetry, convergence and storage. Activity → System events tracks onset and recovery across all networks. The default service and SQLite database need no open browser. Use an independent collector to detect a stopped process.

## Probes and timeouts

Docker grants 15 seconds at startup, then runs `layernet-server healthcheck` every 30 seconds. It requests `/healthz` using `LAYERNET_HTTP_ADDR`, substituting loopback for wildcard binds. Only HTTP 204 succeeds. Request timeout is 3 seconds, Docker timeout 5 seconds. Three consecutive failures mark the container `unhealthy`. Check `docker compose ps`. This label alone does not trigger a Compose restart.

Run on the controller host. Both probes return empty bodies. Use liveness for the process and readiness for storage and collection. Avoid restarts based solely on failed readiness.

```sh
curl -fsS -H 'X-LayerNet: 1' http://127.0.0.1:18080/healthz
curl -fsS -H 'X-LayerNet: 1' http://127.0.0.1:18080/readyz
```

For PostgreSQL, LayerNet reports database size only. Monitor WAL, disk and backups at the database. SQLite's default stale-backup threshold is the schedule interval plus two hours, measured from the latest local `.backup` modification time or initial policy creation. Disabling scheduling disables this default alert. An explicit `LAYERNET_BACKUP_MAX_AGE_SECONDS` applies even with scheduling off and treats missing backups as overdue. It neither checks remote copies nor creates or restores snapshots.

## Independent monitoring

1. Generate separate read-only credentials in a trusted environment. Follow [file permissions](../README.md). Mount the file read-only and set `LAYERNET_METRICS_TOKEN_FILE=/run/layernet/metrics.token` for Compose. For systemd use `LoadCredential=metrics.token:/etc/layernet/metrics.token` and `Environment=LAYERNET_METRICS_TOKEN_FILE=%d/metrics.token`.
2. Give the collector only that credential. Configure targets and custom `http_headers` as in [prometheus.yml](prometheus.yml). For a separate monitoring host forward to collector loopback over an independent trusted management channel outside the monitored ET network.
3. Merge [rules](layernet.rules.yml) and [notification routes](alertmanager.yml) with existing configuration. Replace placeholders, preserve existing receivers and validate with promtool and amtool before reload.
4. Check `up{job="layernet"}` and `layernet_ready`. Stop an isolated test instance and verify outage and recovery notifications. Also check credentials, collector and tunnel on scrape failures. LayerNet sends no external monitoring data by default.

## Metrics and rules

| Metric | Meaning |
| --- | --- |
| `layernet_ready` | 1 when ready. Check `up` for complete process loss. |
| `layernet_control_cpu_percent`, `layernet_control_rss_bytes`, `layernet_control_fds` | Linux CPU use, resident bytes and file descriptors from procfs. |
| `layernet_http_requests_total`, `layernet_http_errors_total`, `layernet_control_http_p95_ms` | API calls, 5xx errors and one-minute p95 time to response headers. |
| `layernet_control_rpc_seconds_total`, `layernet_control_rpc_calls_total`, `layernet_control_rpc_timeouts_total` | ET management time, calls and timeouts. |
| `layernet_control_online`, `layernet_control_fresh`, `layernet_control_pending`, `layernet_control_failed` | Online, fresh telemetry, pending and failed counts. |
| `layernet_control_gateway_instances`, `layernet_control_gateway_connected`, `layernet_control_relay_bps` | Instances, connected nodes and observed node-to-Gateway send rate. Rate includes protocol overhead and requires traffic relay and valid deltas. |
| `layernet_control_db_bytes`, `layernet_control_wal_bytes`, `layernet_control_disk_free_percent` | Database bytes, WAL bytes and free disk percentage. Disk reporting requires `/bin/df`. |
| `layernet_alert` | 1 for active alerts only. Fixed `rule` and `severity` labels. Series disappears on recovery. |

Events deduplicate by rule. Critical conditions include storage probe failure, free space below 10% for 10 seconds, or at least two disconnects within one minute still outnumbering online nodes for five seconds. Warnings include more than five repeat connections per node in ten minutes, sync pending over two minutes, at least two online nodes without fresh reports for one minute, Gateway failure for a minute, p95 over 500 ms for five minutes, failed or overdue backups, sample write failures and cleanup failures. See [monitoring retention](../../docs/contract.md#control-plane-observability).
