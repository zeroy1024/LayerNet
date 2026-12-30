<h1 align="center"><img src="web/public/mark.svg" width="29" height="29" alt=""> LayerNet</h1>

<p align="center">
  <strong>轻量、自托管的 EasyTier 网络控制面</strong><br>
  在一个控制台里管理多张网络，查看节点之间的实际路径，预览并发布配置。
</p>

<p align="center">
  <a href="https://github.com/EasyTier/EasyTier"><code>EasyTier 2.7.2</code></a>
  <a href="LICENSE"><code>Apache-2.0</code></a>
</p>

<p align="center">
  <strong>简体中文</strong> · <a href="README.en.md">English</a>
  <br>
  <a href="#快速部署">快速部署</a> · <a href="#接入节点">接入节点</a> · <a href="docs/README.md">文档</a> · <a href="docs/migration.md">从 ET Web 迁移</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <img src="docs/assets/overview.png" width="100%" alt="Orbit Demo 网络概览，包含六节点拓扑、吞吐曲线和节点流量">
</picture>

## 为什么选择 LayerNet

两台设备都在线，访问家里的 NAS 却很慢。点开拓扑图上两台设备之间的连线，就能查到流量走直连还是中继。再看双向延迟、丢包和下一跳，判断该检查哪一段链路。

如果要调整子网路由，可以先看哪些节点会受影响，发布后逐台核对客户端实际应用的配置。需要撤回时，从配置历史预览并恢复旧版本。

- **网络与节点**　为每台设备单独签发凭据，集中管理地址、DNS 和网络默认配置，为个别节点保留例外。
- **路由与访问控制**　发布子网、配置出口和 TCP/UDP 端口转发，用防火墙规则限制访问，推演新连接会命中哪条规则。
- **WireGuard VPN**　给手机和笔记本分配独立地址池中的固定 IP，选择接入网关，按设备导出配置。
- **运行与恢复**　查看控制面运行状态和告警，按需接入 Prometheus。SQLite 默认每天备份，保留最近 30 份自动快照。

## 界面预览

| 网络拓扑 · 直连、中继与网关下的子网 | 节点管理 · 配置来源与同步状态 |
| :---: | :---: |
| [![网络拓扑中的代理子网与 VPN 网络](docs/assets/topology.png)](docs/assets/topology.png) | [![节点角色、虚拟地址和独立配置](docs/assets/nodes.png)](docs/assets/nodes.png) |
| **路径分析 · 双向延迟与下一跳** | **WireGuard VPN · 设备与接入网关** |
| [![两端上报的通道质量与来源节点路由表](docs/assets/path.png)](docs/assets/path.png) | [![移动办公地址池中的终端、接入权限和两个网关](docs/assets/vpn.png)](docs/assets/vpn.png) |

*截图来自六节点演示环境，链路、流量和 VPN 设备数据为模拟数据。点击缩略图可查看原图。*

## 快速部署

Web 控制台、管理服务和 Gateway 运行在同一个 Rust 进程中。默认使用 SQLite，也可连接 [PostgreSQL](deploy/README.md#postgresql)。

### Docker Compose（推荐）

准备 Docker Compose v2。使用 GHCR 预构建镜像时，直接设置管理员凭据启动（32 至 256 个可见 ASCII 字符，可用 `openssl rand -hex 16` 生成；生产建议在 [deploy/compose.yaml](deploy/compose.yaml) 或 `LAYERNET_IMAGE` 中固定精确版本）：

```sh
# 用 openssl rand -hex 16 生成 32 位随机凭据并妥善保存
export LAYERNET_ADMIN_TOKEN='<填入生成的凭据>'
docker compose -f deploy/compose.yaml up -d
```

如需从仓库源码本地构建镜像，改用 [deploy/compose.build.yaml](deploy/compose.build.yaml)（需要 Docker BuildKit）：

```sh
export LAYERNET_ADMIN_TOKEN='<填入生成的凭据>'
docker compose -f deploy/compose.build.yaml up -d --build
```

打开 [http://127.0.0.1:18080](http://127.0.0.1:18080/)，使用 `LAYERNET_ADMIN_TOKEN` 登录。Compose 默认只将控制台端口 `18080` 映射到本机 `127.0.0.1`，并映射 `22020` 供节点接入；数据保存在同目录 `./data` 中。数据库和快照含网络密钥与私钥，请妥善保管并参阅[备份与离线恢复](docs/backup.md)。

### Linux 二进制（amd64 和 arm64）

从源码部署时，按[单文件与 systemd 部署](deploy/README.md#linux-单文件与-systemd)编译并安装服务。如果所选版本提供了 [Linux 压缩包](docs/release.md#下载与核对)，校验解压后设置 `LAYERNET_ADMIN_TOKEN` 并运行 `./layernet-server` 即可。

## 接入节点

1. **准备入口。** ET 管理和 Gateway 默认共用 `127.0.0.1:22020`。跨主机接入前，按[直连说明](deploy/README.md#et-管理直连)设置监听地址和防火墙，在「系统 → Gateway」填写客户端组网前就能访问的地址。
2. **创建网络。** 在顶部网络选择器中新建网络，使用私有 IPv4 或 `100.64.0.0/10` 内的子网，避开已有路由和 VPN 地址池。启用 [Gateway](deploy/README.md#gateway) 帮助节点发现彼此，或配置[手动对端](docs/guide.md#组网与中继)。Gateway 和业务中继默认关闭，可以只开启 Gateway。
3. **逐台接入。** 在「节点 → 接入节点」分别创建设备。运行各自的启动命令，或在官方客户端填写配置服务器地址并开启安全模式。命令含长期凭据，请勿分享。
4. **验证连通性。** 两台节点在线且已同步后，在「连接 → 网络拓扑」查看链路，再用对方的虚拟 IP 访问已知服务。[节点在线只说明管理连接已建立](docs/guide.md#接入两个节点)。

> **公网接入前**请阅读[管理通道的安全边界](deploy/README.md#et-管理直连)。LayerNet 强制加密，但 EasyTier 2.7.2 客户端无法验证预设的服务端身份。需要验证该身份时，请使用可信管理链路。

## 与 EasyTier 的关系

LayerNet 是基于 [EasyTier](https://github.com/EasyTier/EasyTier) 的独立项目。官方 **2.7.2** 客户端直接接入，无需额外 Agent 或 ET Web。LayerNet 负责管理和下发配置，EasyTier 客户端负责建立隧道和传输流量。

已经在用 ET Web？先阅读[迁移指南](docs/migration.md)，选择创建独立网络或保留原网络身份，避免两个控制面同时管理同一实例。

## 文档与参与开发

[使用指南](docs/guide.md) · [部署与升级](deploy/README.md) · [控制面监控](deploy/monitoring/README.md) · [OpenAPI](docs/openapi.json) · [版本发布](docs/release.md)

使用 Git、GNU Make 和本地 Docker 开发。运行 `make dev` 启动开发服务，`make login` 查看本机开发凭据。支持 TUN 的 Linux ARM64 Docker 环境可用 `make preview` 接入八个演示节点。详见[开发与验证](deploy/dev/README.md)。

欢迎提交 Issue 或 PR。报告问题时请附上版本、部署方式和复现步骤，隐去接入地址、令牌、密钥和 WireGuard 配置。

## 许可与致谢

感谢 EasyTier 社区提供组网引擎和协议库。LayerNet 自有代码采用 [Apache-2.0](LICENSE)，链接的 EasyTier 核心库和协议库沿用 [LGPL-3.0](licenses/LGPL-3.0.txt)。详见[第三方声明与重新构建说明](THIRD_PARTY_NOTICES.md)。
