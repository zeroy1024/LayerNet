# 从 EasyTier Web 迁移

[English](migration.md) · **简体中文**

请根据是否需要保留原网络身份选择路径。若输入是 LayerNet 自己生成的备份，直接使用 [SQLite 离线恢复](backup.zh-CN.md#离线恢复)。

| 目标 | 输入与结果 |
|---|---|
| [新建独立网络](#et-web-272-快照与新建独立网络) | 用 `import_et.py` 生成草稿，Web 预览后导入，重新签发接入凭据 |
| [保留原身份](#保留-et-身份的离线暂存) | 用 `stage_et.py` 暂存到全新 SQLite 库，先观察，再逐台确认接管 |

两种路径的主网、代理网段、映射网段和端口转发目标都支持 RFC 1918 私有地址和 RFC 6598 共享地址（`100.64.0.0/10`）。主网前缀仍限 `/16` 至 `/30`。例如，使用共享地址时可保留 `100.64.1.0/24`，但不能将整个 `100.64.0.0/10` 作为主网。迁移前请核对是否与宿主机或运营商的现有路由重叠。

## 演练数据

在仓库根目录运行。需要 Python 3.9 以上及支持 STRICT 表的 SQLite 3.37 以上。脚本只使用标准库。

```sh
mkdir -p .local
python3 -B -m scripts.tests.test_migration
python3 -B scripts/import_et.py --demo --out .local/orbitlab.json
```

将生成的 JSON 交给 LayerNet 的新网络导入预览。演示数据包含八个模拟节点和五条停用路由。网络默认 MTU 为 1380，Nova 单独设置 1300。两台网关的模拟主机名使用短横线。演练不读取现有 ET 实例，也不需要真实接入凭据。

在开发容器中运行 `make test-api` 可以验证迁移、导入、备份和恢复流程。测试使用独立临时库。

## ET Web 2.7.2 快照与新建独立网络

仅在获准迁移后处理由管理员提供的独立备份。不要把运行中数据库的主文件单独拷走，未合并的 WAL 中可能还有最新配置。优先使用 SQLite 在线备份产生的一致副本，另存原有启动参数、启停状态、实例标识、完整配置和密钥材料。脚本会拒绝伴有 WAL、SHM 或回滚日志的文件，并以 `mode=ro&immutable=1` 打开独立快照。

以下两种输入任选其一。去掉 `--out` 只输出计数和兼容性提示。转换工具没有 HTTP、RPC 或客户端连接逻辑。

```sh
python3 -B scripts/import_et.py --db .local/et-snapshot.db
python3 -B scripts/import_et.py --db .local/et-snapshot.db --name Imported --out .local/from-db.json
python3 -B scripts/import_et.py --json .local/network-configs.json --out .local/from-json.json
```

| 输入 | 处理 |
|---|---|
| ET Web 数据库 | 读取 [user_running_network_configs](https://github.com/EasyTier/EasyTier/blob/v2.7.2/easytier-web/src/db/entity/user_running_network_configs.rs) 内启用且来源为 web 的记录。跳过停用和其他来源，并报告计数。遇到多账号、同设备多实例或非空官方集中管理表时整批停止。 |
| ET JSON | 支持一个 [NetworkConfig](https://github.com/EasyTier/EasyTier/blob/v2.7.2/easytier-proto/proto/api_manage.proto#L23-L119) 对象或同一网络的对象数组，可使用 snake_case 或 lowerCamelCase。不要提交带登录信息、账户信息或整个数据库导出的外层对象。 |

显示名由 `--name` 指定。旧的网络身份、实例 UUID、设备 ID、网络密钥、对端地址和监听地址均不沿用。迁移文件保留节点名、静态 IPv4、配置与目标地址，按私密文件保存。主机名缺失时使用 Node-序号。MTU、延迟优先和 Magic DNS 根据出现次数最多的值推算默认设置，差异写入覆盖，原来相同值是显式覆盖还是继承无法从展平配置还原。打洞、中继默认关闭。简单代理子网以及监听 127.0.0.1 的 TCP/UDP 转发生成停用资源。原注释不复制。

脚本按 UTF-8 输出紧凑 JSON，预检和写文件都检查草稿是否超过导入接口的 1 MiB 上限。超限时不生成文件。Web 导入允许选择最多 2 MiB 的草稿文件，去除格式化空白后的请求正文仍须在 1 MiB 内。

EasyTier 会将单主机路由导出为不带前缀的 IPv4。转换时，`10.8.0.5` 和 `10.8.0.5/32` 都写作 `10.8.0.5/32`。该处理适用于代理网段、映射网段和手动路由，规范化后重复的条目会被拒绝。

默认生成仅含基础配置的草稿，遇到映射代理、手动路由、出口和不可移植的高级设置时拒绝转换。需要保留可移植的高级字段时，显式添加 `--managed`。这是离线转换选项，不切换控制面的运行行为。它对 JSON 和独立 SQLite 备份均有效，仍然只在本地转换文件。

```sh
python3 -B scripts/import_et.py --managed --json .local/network-configs.json
python3 -B scripts/import_et.py --managed --json .local/network-configs.json --out .local/managed-draft.json
```

| 集中管理草稿 | 处理 |
|---|---|
| 节点高级配置 | 逐节点写入 `policy.overrides[节点 ID].advanced`，新节点不会继承。保留可转换的 P2P、虚拟网卡、KCP/QUIC、纠错、线程等开关，以及压缩算法、加密算法、接收限速和套接字标记。支持 DHCPv6 及 `fc00::/7` 内前缀最长为 /126 的子网。只提供 `dhcp_ipv6_cidr` 时按 ET 语义启用 DHCPv6，显式的 `dhcpv6: false` 仍保持关闭。 |
| 子网映射 | `192.168.1.0/24->10.80.1.0/24` 分别写入实际网段和映射网段，路由初始停用。不同网关可代理相同实际网段，映射后公布的网段不得重叠。 |
| 手动路由与出口 | 保留手动接收开关、规范 IPv4 路由列表、出口开关和出口地址顺序。出口 IP 必须属于本次导入的节点。启用的手动路由、出口可能在节点接入时生效，接入前请逐项核对。 |
| SOCKS5 | 统一关闭，原监听端口不沿用。EasyTier 会监听所有 IPv4 接口，请先在宿主机限制访问来源，再到「服务 → SOCKS5 代理」重新指定端口并启用。 |

两种模式都拒绝动态 IPv4、ACL、凭证、VPN、自定义 DNS、禁用加密、XOR、未知字段、跨网络记录和冲突地址。旧的组网端点、网卡名、网络密钥、身份与注释不会写入草稿。含中继白名单或公网 IPv6 分配策略的配置也需另行处理。不要靠删掉权限规则或 VPN 配置来绕过检查。即使预览通过，仍须逐项核对网络地址、默认值、覆盖、路由、服务和访问策略。

导入预览对应 `POST /api/v1/import/preview`，正式导入对应 `POST /api/v1/import`。两者都只接受转换后的草稿。正式导入创建一个独立网络并签发新的节点凭据。不要向这两个接口提交原始数据库或完整 ET 导出。导入不会替换原实例，不能保证现网 IP、客户端管理身份、原连接、ACL 和 WireGuard 配置无损接管。使用新建隔离客户端验证，原控制面与原客户端均应保持不变。

## 保留 ET 身份的离线暂存

保留原 ET 网络身份时，使用 `stage_et.py` 与已构建的 `target/debug/layernet-server stage-import`。这条命令不使用浏览器导入接口，不启动管理监听，不连接 ET，也不向原数据库写入。以下演练只产生临时合成数据，结束后自动清理。

```sh
python3 -B scripts/stage_et.py --self-test
```

自测覆盖独立 ET SQLite 快照与 JSON 两种输入。八台模拟设备共用同一原始实例 UUID，另有五条代理网段及一条虚拟 IP 监听的服务。验证项包括同一实例 UUID 的保留、节点间配置差异、网络名和密钥保存、默认观察锁、无效记录拒绝和禁止覆盖已有库。

以下示例会读取你指定的真实备份。先核对快照，再单独指定一个尚不存在的目标数据库。可用 `--json .local/network-configs.json` 替换 `--db`。

```sh
python3 -B scripts/stage_et.py --db .local/et-snapshot.db
python3 -B scripts/stage_et.py --db .local/et-snapshot.db --dest .local/staged.db
```

- 不传 `--dest` 时只输出计数和差异，既不启动子进程也不生成过渡文件。预检和正式暂存均检查完整请求是否超过 1 MiB，包含草稿、网络身份与实例 ID 映射。指定目标后，原始网络名和密钥经匿名管道写入 Rust 子进程的标准输入，写入独立的 managed 库（权限 `0600`）。旧设备管理 Token 不转移。另行保管原始快照。
- 仅接受同一个 ET 网络的非集中 Web 配置，要求静态地址、有效实例 UUID 与完整原始网络密钥。数据库行的 `network_instance_id` 会补齐缺失的 `instance_id`。不同设备可以共用原始实例 UUID，每条记录会生成独立的 LayerNet 节点 ID。JSON 数组应由管理员核实每个配置确实对应不同设备。当前仍拒绝同一设备多实例、不同手动对端列表、带公钥的对等节点、ACL、VPN 及其他无法安全转换的字段。
- 暂存会保留等长的 IPv4 子网映射，代理路由和端口转发均设为启用。转发仅允许监听回环地址或该节点自己的虚拟 IPv4，原注释替换为生成的服务名。SOCKS5 保持关闭。
- 保留统一手动对端列表，按节点转换中继和 TCP、UDP 打洞设置。普通 UDP 打洞和对称 NAT 打洞分别保留。显式设置的 TUN、IPv6、私有模式、UPnP、网卡绑定等开关及有效网卡名按节点保留，缺省项沿用 LayerNet 托管模式默认值。
- 所有节点都只在 `0.0.0.0` 使用相同的 TCP、UDP 端口时，转换为网络级组网端口。其余情况按节点保留 `listener_urls`，显式空列表表示不监听，缺少该字段时使用 TCP、UDP 11010 并提示。预检按节点和实际传输协议核对服务端口，WS 和 WSS 占用 TCP，WG 和 QUIC 占用 UDP，映射监听不占用本地端口。

先核对终端差异提示、主机端口、路由和防火墙。**观察锁解除前不能视为已完成等价迁移。**

暂存成功后，设置 `LAYERNET_ADMIN_TOKEN` 并使用新数据库路径启动独立的 managed 控制面。所有节点初始只允许观察。先核对配置，再逐台为已离线节点轮换管理凭据。切换客户端必须事先备份旧启动参数和配置，并留有独立的恢复通道。观察期间不会补建缺失实例；若旧客户端重启后无可读取的配置，先恢复旧管理方式。验证原实例归属与配置差异后，才在节点设置中明确允许同步。不要让两个控制面同时写同一实例。
