# 控制面监控

[English](README.md) · **简体中文**

「系统 → 控制面」展示进程资源、API 延迟、管理连接、遥测、配置收敛和存储状态。「活动 → 系统事件」按故障记录发生与恢复时间，作用范围为全部网络。

默认只有 LayerNet 服务及原有 SQLite 库。运行状态和告警检测不依赖网页打开。进程停止时内置检测也会停止，需要独立采集器判断失联。

## 探针与时限

Docker 镜像内置存活检查。容器启动有 15 秒宽限期，正常运行后每 30 秒执行一次 `layernet-server healthcheck`，按 `LAYERNET_HTTP_ADDR` 访问 `/healthz`，监听所有网卡时使用回环地址。仅 HTTP 204 表示成功。单次请求超时 3 秒，Docker 执行超时 5 秒，连续失败 3 次会标记为 `unhealthy`。可用 `docker compose ps` 查看状态，Compose 不会仅因该标记重启容器。

在控制面主机执行。两个探针均返回空响应体。存活用于进程检查，就绪用于判断存储与采集是否工作。避免用就绪失败直接触发重启。

```sh
curl -fsS -H 'X-LayerNet: 1' http://127.0.0.1:18080/healthz
curl -fsS -H 'X-LayerNet: 1' http://127.0.0.1:18080/readyz
```

PostgreSQL 模式下只报告数据库大小，WAL、数据盘空间和备份时效由数据库端监测。SQLite 开启自动备份时默认以计划间隔加 2 小时作为告警时限。尚无快照时从首次创建策略开始计时。关闭计划也会停用默认超期告警。显式设置 `LAYERNET_BACKUP_MAX_AGE_SECONDS` 可独立覆盖时限，此时即使计划关闭也会检查，缺少快照即视为超期。只检查本机快照目录中的 .backup 文件，无法判断异地存储是否有效。时间根据文件修改时间估算。此开关不会创建备份或执行恢复。

## 接入独立监控

1. 在受信环境生成独立采集凭据。按[运行说明](../README.zh-CN.md)设置文件权限，勿复用登录凭据。Compose 可将只读凭据文件挂载进容器（例如 `/run/layernet/metrics.token`），设置 `LAYERNET_METRICS_TOKEN_FILE=/run/layernet/metrics.token`。systemd 可使用 `LoadCredential=metrics.token:/etc/layernet/metrics.token` 和 `Environment=LAYERNET_METRICS_TOKEN_FILE=%d/metrics.token`。
2. 采集器只持有该只读凭据的副本。按 [prometheus.yml](prometheus.yml) 配置目标和请求头。采集器需要支持自定义 http_headers。示例假设目标为本机回环。独立监控主机需通过受信管理通道把目标转发到采集器本机回环，避免依赖被监控的 ET 网络。
3. 加入 [layernet.rules.yml](layernet.rules.yml)，按 [alertmanager.yml](alertmanager.yml) 设置你自己的通知接收器。示例地址仅为占位。已有监控配置请合并对应任务和路由，保留原有接收器。使用监控主机安装的 promtool 和 amtool 检查配置后再加载。
4. 核对 `up{job="layernet"}` 和 `layernet_ready`。在隔离环境中停止测试进程，确认能收到失联与恢复通知。采集失败也可能是凭据、采集进程或管理隧道故障。未部署外部监控时，LayerNet 不向外发送数据。

## 指标与规则

| 名称 | 含义 |
|---|---|
| layernet_ready | 就绪为 1。进程完全停止需检查 up |
| layernet_control_cpu_percent、layernet_control_rss_bytes、layernet_control_fds | Linux 进程 CPU、常驻内存、文件描述符数。依赖 procfs |
| layernet_http_requests_total、layernet_http_errors_total、layernet_control_http_p95_ms | API 请求量、5xx 次数、近一分钟请求响应头延迟 |
| layernet_control_rpc_seconds_total、layernet_control_rpc_calls_total、layernet_control_rpc_timeouts_total | ET 管理调用耗时、次数、超时次数 |
| layernet_control_online、layernet_control_fresh、layernet_control_pending、layernet_control_failed | 在线、有效遥测、待同步和同步失败数量 |
| layernet_control_gateway_instances、layernet_control_gateway_connected、layernet_control_relay_bps | Gateway 实例数、上报已连接的节点数和观测到的节点向 Gateway 发送速率。仅开启业务中继且有有效增量时提供速率，包含协议开销 |
| layernet_control_db_bytes、layernet_control_wal_bytes、layernet_control_disk_free_percent | 库文件、预写日志、数据盘可用比例。磁盘容量采集依赖 /bin/df |
| layernet_alert | 只为活动告警输出 1，rule 和 severity 为固定标签。恢复后该序列消失 |

同一规则合并重复事件。严重级别包括存储探测失败、可用空间持续 10 秒低于 10%、一分钟内至少两台掉线且未重连的节点数超过在线数并持续 5 秒。警告包括十分钟内同一节点重复接入超过五次、在线节点同步超过两分钟、至少两个在线节点缺少有效遥测持续一分钟、Gateway 异常持续一分钟、P95 超过 500 毫秒持续五分钟、备份异常或超期、采样写入失败以及历史清理失败。告警记录和采样保留规则见[接口约定](../../docs/contract.zh-CN.md#控制面观测)。
