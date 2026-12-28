# 部署 LayerNet

二进制直接运行时，HTTP 控制台和 ET 管理默认只监听 `127.0.0.1`；Docker 镜像内监听 `0.0.0.0`，对外暴露范围由 Compose 的 `ports:` 控制。Gateway 与 ET 管理共用一个 TCP 端口，默认关闭 Gateway 和业务中继。以下示例不自动安装系统服务。

首次部署直接选择 [Docker Compose](#docker-compose) 或 [systemd](#linux-单文件与-systemd)。只想在本地体验时，使用[开发环境](dev/README.md)，开发数据与正式部署分开。

## 启动配置及凭据

所有部署使用同一套认证和配置规则。升级时移除旧的 `LAYERNET_MODE` 和 `LAYERNET_KEY_FILE` 配置。旧 `lab` 库及旧版主密钥加密库都会被拒绝，不要手动改写库内标记。需要复用实验配置时，在独立新库中导入已核对的草稿并重新签发凭据。

| 环境变量 | 约定 |
|---|---|
| `LAYERNET_HTTP_ADDR` | Web 控制台监听地址。二进制默认 `127.0.0.1:18080`，Docker 镜像默认 `0.0.0.0:18080` |
| `LAYERNET_ET_ADDR` | ET 管理和 Gateway 共用的 TCP 监听地址。二进制默认 `127.0.0.1:22020`，Docker 镜像默认 `0.0.0.0:22020` |
| `LAYERNET_DB` | 默认使用 SQLite 本地磁盘文件，路径为 `.local/managed.db`（Docker 镜像默认为 `/data/managed.db`） |
| `LAYERNET_POSTGRES_URL_FILE` | 可选，指向只含一行 PostgreSQL URI 的私有文件。设置后优先于 `LAYERNET_DB` |
| `LAYERNET_ADMIN_TOKEN` | **必需**，管理员登录凭据（32 至 256 个可见 ASCII 字符，可用 `openssl rand -hex 16` 生成）。未设置时服务拒绝启动 |
| `LAYERNET_BACKUP_MAX_AGE_SECONDS` | 仅 SQLite，可选正整数。覆盖备份超期告警时限，不改变计划。未设置时按自动备份间隔加 2 小时监测。PostgreSQL 由数据库端监测备份时效 |
| `LAYERNET_METRICS_TOKEN_FILE` | 可选的指标只读凭据文件（权限 `0600`），32 至 256 个可见 ASCII 字符，不得与管理员凭据相同 |

独立通知、就绪检查及接入示例见[控制面监控](monitoring/README.md)。采集器使用 `GET /api/v1/metrics`，同时设置 `X-LayerNet: 1` 和 `Authorization: Bearer <采集凭据>` 两个请求头。部署模板默认不提供该文件。

管理员凭据只从环境变量 `LAYERNET_ADMIN_TOKEN` 读取，不再读取任何凭据文件。数据库及其快照包含网络密钥、节点身份私钥与 WireGuard 入口私钥，请妥善限制访问权限并加密传输异地备份。

ET 客户端的网络配置可能打开数据平面监听、改动虚拟网卡和路由。选择受控测试主机，提前确认防火墙、路由和相关端口。

## Docker Compose

镜像中的许可证和[第三方声明](../THIRD_PARTY_NOTICES.md)位于 `/usr/share/doc/layernet/`。默认使用标准端口映射与本机目录 `./data:/data` 持久化，不依赖 `network_mode: host`。

提供两份 Compose 文件（必填项 `LAYERNET_ADMIN_TOKEN` 在前，其余可选项均已注释）：

- **[compose.yaml](compose.yaml)**：拉取 GHCR 预构建镜像（默认 `ghcr.io/zeroy1024/layernet:latest`，生产建议固定版本或通过 `LAYERNET_IMAGE` 指定）。
- **[compose.build.yaml](compose.build.yaml)**：从本地源码构建镜像，需要支持 Dockerfile 专用忽略规则的 BuildKit 和 Compose v2。构建上下文包含源码、锁文件和许可材料，排除 `.local`、历史原型和开发缓存。

先用 `openssl rand -hex 16` 生成 32 位随机凭据并妥善保存，再通过环境变量启动（也可写入 Compose 环境变量或 `.env` 文件）：

```sh
# 生成 32 位随机凭据
openssl rand -hex 16
export LAYERNET_ADMIN_TOKEN='<填入生成的凭据>'
# 使用 GHCR 预构建镜像
docker compose -f deploy/compose.yaml up -d
# 或从本地源码构建
docker compose -f deploy/compose.build.yaml up -d --build
```

打开 [127.0.0.1:18080](http://127.0.0.1:18080/) 并使用 `LAYERNET_ADMIN_TOKEN` 登录。默认仅将 `18080` 绑定到宿主机 `127.0.0.1`（如需外部访问或反代，可在 Compose 中改为 `"18080:18080"` 或接入同一 Docker 网络），`22020` 映射给 ET 节点和 Gateway 接入。接下来按[操作指南](../docs/guide.md)接入节点。

不要同时运行 systemd 服务和 Compose 实例。按[备份与恢复](../docs/backup.md)在升级前保存独立快照。镜像只运行 LayerNet，不内嵌 ET 客户端或官方管理面。

## Linux 单文件与 systemd

按[原生工具链说明](dev/README.md#原生构建)准备依赖，在目标架构上从仓库根目录构建。

```sh
pnpm --dir web run build
cargo build --release --locked -p layernet-server
```

前端构建要在 Rust 发布构建之前完成。单文件运行前设置 `LAYERNET_ADMIN_TOKEN` 环境变量（可用 `openssl rand -hex 16` 生成），再执行 `./layernet-server`。

systemd 部署时，将目标架构的 `target/release/layernet-server` 复制到 `/usr/local/bin/layernet-server`，创建仅 root 可读的 `/etc/layernet/env`（权限 `0600`，写入 `LAYERNET_ADMIN_TOKEN=<openssl rand -hex 16 生成的凭据>`），审核 [layernet.service](layernet.service) 后安装至 `/etc/systemd/system/` 并启动。服务使用动态用户和私有的 `/var/lib/layernet` 状态目录，无需 TUN 或管理宿主机网络的能力。

## ET 管理直连

官方 EasyTier 2.7.2 客户端主动连接 LayerNet，无需另外安装 Agent、部署 ET Web 或启用 Gateway。跨主机接入时，在 Compose 文件中取消 `LAYERNET_ET_ADDR` 注释（或单文件启动前导出该环境变量）：

```sh
export LAYERNET_ET_ADDR=0.0.0.0:22020
```

- `0.0.0.0` 会监听所有 IPv4 接口。有固定网卡时建议改为实际的本机 IPv4。只为需要接入的来源放行该 TCP 端口，保持 HTTP 和节点 RPC 仅本机可达。systemd 示例默认仅允许本机流量，需在服务的 `[Service]` 覆盖配置中设置上述 `Environment=` 并按节点出口 IP 增加 `IPAddressAllow=`。
- 启动后在「系统 → Gateway」填写接入地址，如 `et.example.com:22020`。确保节点在组网之前能解析并访问该入口。若外部 TCP 443 映射到本机 22020，则通告 `et.example.com:443`。使用原生 TCP 透传，不能接 HTTP 反向代理。已有本机转发入口时可以保留回环监听，只设置通告地址。
- 在「系统 → 控制面」的「版本与入口」核对地址。在「节点」中生成并分别保存各节点的管理地址。官方客户端填写配置服务器地址并开启安全模式，或在 Linux / macOS 使用「复制启动命令」。命令通过 `ET_CONFIG_SERVER` 传入地址，等价于给官方客户端的 `-w` 参数传入完整地址，并启用 `--secure-mode=true`。地址和命令含长期凭据，请避免写入历史、日志或共享脚本。
- 每台节点首次成功接入后绑定机器身份。接入地址变更会更新 Gateway 运行时连接器和后续签发的地址。已部署客户端的管理地址需自行更新主机和端口，保留其原凭据。遗失凭据时离线轮换。撤销管理凭据会断开该节点的管理连接，已建立的业务链路可能继续传输。

**安全边界**　初始能力协商不携带节点凭据，LayerNet 只接受加密通道中的认证心跳。官方 2.7.2 使用 [Noise NN](https://github.com/EasyTier/EasyTier/blob/2d5d1c9ee8538dbed4e3111f4f19e73a279a7d3c/easytier-core/src/tunnel/web_security.rs#L17-L19)，客户端无法验证对端是否为预期的控制面。强制加密可以防被动窃听，无法防止主动中间人冒充服务端。需要验证服务端身份的场景请保留回环监听，使用已有的可信管理链路。

如需关闭直连，在 Web 停用 Gateway 并清空地址，移除自定义监听设置并重启控制面，收回防火墙和端口映射。远程节点将无法经原入口重连。

**验证范围**　当前验证覆盖本机联调和 Linux ARM64 Docker 隔离环境。Gateway 公网接入、长时间运行和实际网络迁移仍需在目标环境验证。

## SQLite 备份与恢复

SQLite 默认每 24 小时自动备份，保留 30 份。在「系统 → 系统维护」调整策略、下载快照。停服后用 `layernet-server restore` 恢复，详见[自动备份与离线恢复](../docs/backup.md#自动备份)。

## PostgreSQL

默认部署沿用 SQLite 和原来的磁盘路径。选择 PostgreSQL 时，应用会把配置、节点、历史、网络与节点密钥、事件和流量采样全部存入同一个 PostgreSQL 库。两个后端不双写，**切换连接不会搬迁既有数据**。原 SQLite 库和它的备份不会被读取或修改。已有网络应在迁移和回退流程单独验证后再切换。ET 原身份离线暂存 `stage-import` 仍只支持全新 SQLite 文件。

1. 为每个控制面实例准备独立的 UTF-8 数据库和专用登录角色，授予该库内建表、建索引和修改自有表所需权限。测试使用普通库属主，无需超级用户或额外扩展。每个库只运行一个 LayerNet 控制面，管理连接和实时状态仍由当前进程持有。
2. 用仅服务账户可读的私有文件（权限 `0600` 或 `0400`）保存单行连接 URI。例如 `postgresql://layernet@db.example.org/layernet?sslmode=verify-full`。如需密码，用百分号编码后放在该文件的用户信息中。默认校验证书链和主机名。私有 CA 可用 `sslrootcert` 指向服务可读的 PEM 文件。不要把连接 URI 放进 `LAYERNET_DB`、命令行或日志。
3. 设置 `LAYERNET_POSTGRES_URL_FILE` 后启动。Compose 可将只读连接文件挂载进容器（例如 `/run/layernet/postgres.url`）并设置 `LAYERNET_POSTGRES_URL_FILE=/run/layernet/postgres.url`。systemd 可增加 `LoadCredential=postgres.url:/etc/layernet/postgres.url` 和 `Environment=LAYERNET_POSTGRES_URL_FILE=%d/postgres.url`。示例服务只准回环访问，远端数据库需按实际地址单独配置出站许可。
4. 首次启动在指定库运行 [PostgreSQL 迁移](../migrations/postgres/0001_control.sql)。连接、文件或迁移失败会终止启动，避免误写本地空库。在系统维护页确认数据库名称和大小，或检查 `GET /api/v1/status` 的 `sqlite` 为 `false`。取消该变量会重新使用 SQLite，不会合并两边的改动。

**备份与恢复**由 PostgreSQL 管理。可使用数据库服务的备份，或使用 [pg_dump 与 pg_restore](https://www.postgresql.org/docs/18/backup-dump.html) 对独立库做演练。下面假设已在客户端单独配置连接认证，备份路径未使用，恢复目标为空库。

```sh
umask 077
pg_dump -Fc -d layernet -f layernet.dump
pg_restore --exit-on-error -d layernet_restored layernet.dump
```

在隔离环境验证新库模式、配置版本、撤销记录和流量历史。正式切换时停服后再更新连接文件，保留原库，不允许两个控制面接管同一批客户端。控制台内置文件快照仅用于 SQLite。性能取舍及复测方法见[数据库与流量统计](../docs/storage.md)。

## 托管网络升级

**托管节点默认关闭 KCP 和 QUIC 代理入站。** 既有网络和节点上显式设置的开关继续生效。未指定这两项的节点会在下次托管同步时应用新默认值，可能重建网络实例并短暂断连。需要接收此类 TCP 代理连接时，在接收节点的「代理与转发」中显式开启对应入站开关。代理提供的来源地址可能不可信，开启前请核对成员信任范围。普通 QUIC 组网监听不受此开关影响。

首次运行新版时，旧防火墙规则中的节点和 VPN 设备引用会按原配置转换为固定 IPv4，独立 VPN 网络引用转换为该地址池的 CIDR，原始历史快照保留。**改址或重新分配 IP 时请核对相关规则**，新占用该地址的设备也会匹配。外部调用 `/check` 时须使用具体 IPv4，TCP、UDP 还须传入 `source_port` 和 `port`。详见[防火墙接口说明](../docs/contract.md#防火墙)。

首次用新版启动旧托管库会自动启用安全模式和传输加密，取消 XOR 配置，并生成一次新的配置历史。旧网络的客户端在取得配置后会重建网络实例。请先备份，在维护窗口内统一迁移，确保所有对端（包括手动对端）支持安全握手。观察锁仍然生效。

## Gateway

在「系统 → Gateway」配置一个接入地址，决定是否启用 Gateway 和业务中继。设置保存在当前控制面的数据库，适用于所有网络。保存无需重启。ET 管理连接和 Gateway 连接共用一个 TCP 监听端口，首包分流，分别认证。HTTP 管理页面仍只监听本机。

- 接入地址填写组网前可达的域名或 IPv4 和端口。回环监听且地址留空时，管理凭据使用本机地址。非回环监听时，未设置地址可启动，但无法新增节点、轮换凭据或导入带节点的网络。启用 Gateway 必须填写接入地址。
- Gateway 默认关闭。开启后按网络隔离，正式节点通过它发现对端和交换打洞信令。只接纳管理认证成功且持有对应节点私钥的正式节点，临时凭证和观察节点不能加入。撤销会同时关闭该节点的两类连接。
- 业务中继默认关闭。需要时单独开启，允许同一网络的业务流量经 Gateway 转发，注意控制面带宽。关闭 Gateway 会同时关闭业务中继。修改运行中的 Gateway 会重连相关通道，依赖中继的业务可能短暂中断。已有管理连接和手动对端配置保留。
- 在网络默认配置或节点覆盖中开启需要的 UDP、TCP 打洞。两者都关闭且仅转发信令时，客户端能发现对端，但需要其他可用业务路径。可在节点详情查看 Gateway 状态，在拓扑核对实际通道。

Gateway 无需 TUN、宿主网络管理权限或外部 ET Web，不占用业务地址和节点名额。同机的普通 ET 客户端使用独立凭据、状态目录、虚拟接口与组网端口。外部映射不支持内网回流时，可用同一域名分别解析到内外网可达地址。

**升级前核对组网入口**　控制面不再根据节点上报的地址向其他节点添加连接器。请先启用 Gateway 或配置可达的手动对端，尤其要为不能使用 Gateway 的临时凭证节点安排入口。新版本会在节点重新同步时撤回旧的动态对端。已有直连可能维持一段时间，建议在隔离环境验证冷启动。读取遥测的外部程序应改用 `stats.gateway`，原候选地址同步统计已移除。

**从双端口升级**　保留 `LAYERNET_ET_ADDR`，在 Web 填入原 `LAYERNET_ET_ADVERTISE` 对应的接入地址，并按需重新开启 Gateway 和业务中继。原通告变量及 `LAYERNET_COORD_LISTEN`、`LAYERNET_COORD_ADVERTISE`、`LAYERNET_COORD_RELAY_DATA` 已停止读取，不自动导入。确认客户端通过共用入口恢复后，撤下旧的独立端口映射。已有管理地址保持不变时无需重新签发节点凭据。
