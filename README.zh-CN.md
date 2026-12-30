<p align="center"><img src="web/public/mark.svg" width="64" height="64" alt=""></p>
<h1 align="center">LayerNet</h1>
<p align="center"><strong>自托管的 EasyTier 网络控制面</strong><br>
查看节点之间的实际路径，预览配置变更，逐台核对客户端应用结果。</p>

<p align="center">
  <a href="https://github.com/zeroy1024/LayerNet/releases"><img src="https://img.shields.io/github/v/release/zeroy1024/LayerNet?label=release" alt="最新版本"></a>
  <a href="https://github.com/zeroy1024/LayerNet/actions/workflows/ci.yml"><img src="https://github.com/zeroy1024/LayerNet/actions/workflows/ci.yml/badge.svg?branch=main" alt="主分支构建"></a>
  <a href="https://github.com/EasyTier/EasyTier/releases/tag/v2.7.2"><img src="https://img.shields.io/badge/EasyTier-2.7.2-165dff" alt="EasyTier 2.7.2"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-167d65" alt="Apache 2.0"></a>
</p>

<p align="center">
  <a href="README.md">English</a> · <strong>简体中文</strong>
</p>
<p align="center">
  <a href="#快速部署">快速部署</a> · <a href="#接入两个节点">接入两个节点</a> · <a href="#界面预览">界面预览</a> · <a href="docs/README.zh-CN.md">文档</a> · <a href="docs/migration.zh-CN.md">从 ET Web 迁移</a>
</p>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/overview-dark.png">
  <img src="docs/assets/overview.png" width="100%" alt="LayerNet 网络概览，包含六节点拓扑、吞吐曲线和节点流量">
</picture>

LayerNet 用**一个 Rust 进程**提供 Web 控制台、管理 API 和可选的 Gateway。官方 [EasyTier](https://github.com/EasyTier/EasyTier) 2.7.2 客户端负责建立隧道和传输流量，可直接接入，无需额外安装 Agent 或 ET Web。

- **排查连接慢的原因。** 两台设备都在线，访问 NAS 却很慢？对照实际选路与可用直连通道，分别检查两个方向的延迟、丢包和中继情况。
- **发布网络变更。** 设置网络默认值和节点例外，发布前预览受影响的节点，发布后核对客户端回读，需要时恢复历史版本。
- **共享内网资源。** 发布子网、选择出口、转发 TCP 和 UDP 端口，推演防火墙规则。手机和笔记本可通过 WireGuard 接入，使用独立地址池。

## 快速部署

准备 Git 和 Docker Compose v2。用 `openssl rand -hex 16` 生成管理员凭据，存入密码管理器，再替换下方的 `<admin-token>`。凭据长度为 32 至 256 个可见 ASCII 字符。

```sh
git clone https://github.com/zeroy1024/LayerNet.git
cd LayerNet
export LAYERNET_ADMIN_TOKEN='<admin-token>'
docker compose -f deploy/compose.yaml up -d
```

在 Docker 宿主机打开 **[Web 控制台](http://127.0.0.1:18080/)**，用刚才的凭据登录。

| Compose 默认配置 | 使用说明 |
| --- | --- |
| `127.0.0.1:18080` | 控制台和 API 仅映射到宿主机回环地址。 |
| `22020/tcp` | ET 管理与 Gateway 共用这个对外映射端口，请将访问范围限制在可信网络内。 |
| `deploy/data/` | 保存 SQLite 数据库和备份，包含私钥。升级时保留原目录。 |

> [!IMPORTANT]
> 对公网开放 TCP 22020 前请阅读[管理通道的安全边界](deploy/README.zh-CN.md#et-管理直连)。EasyTier 2.7.2 使用加密连接，但客户端无法验证预设的服务端身份。

[固定镜像版本或本地构建](deploy/README.zh-CN.md#docker-compose) · [Linux 单文件安装](deploy/README.zh-CN.md#linux-单文件与-systemd) · [使用 PostgreSQL](deploy/README.zh-CN.md#postgresql) · [升级前备份](docs/backup.zh-CN.md)

## 接入两个节点

1. 在「系统 → Gateway」填写两台设备组网前就能访问的地址。开启 Gateway 帮助节点发现彼此，或[配置手动对端](docs/guide.zh-CN.md#组网与中继)。业务中继按需开启。
2. 在顶部网络选择器中新建网络，选择与现有局域网和 VPN 地址池不重叠的私有或共享 IPv4 子网。
3. 在「节点 → 接入节点」为每台设备分别签发凭据。运行各自的启动命令，或在官方客户端填写配置服务器地址并开启安全模式。命令含长期凭据，请勿分享。
4. 两端在线并同步后，到「连接 → 网络拓扑」查看链路。通过对端虚拟 IP 访问已知服务，[验证实际通信](docs/guide.zh-CN.md#接入两个节点)。

## 界面预览

| [网络拓扑](docs/assets/topology.png) | [路径分析](docs/assets/path.png) |
| :---: | :---: |
| [![网关下的子网和 VPN 网络](docs/assets/topology.png)](docs/assets/topology.png) | [![双向通道报告与 TCP、UDP 延迟趋势](docs/assets/path.png)](docs/assets/path.png) |
| **[节点管理](docs/assets/nodes.png)** | **[WireGuard VPN](docs/assets/vpn.png)** |
| [![角色、地址与配置来源](docs/assets/nodes.png)](docs/assets/nodes.png) | [![设备分配和 VPN 接入网关](docs/assets/vpn.png)](docs/assets/vpn.png) |

*截图展示的是虚构的六节点网络 Orbit Demo，流量为模拟数据。点击图片可查看原图。*

## 文档与开发

| 目标 | 相关文档 |
| --- | --- |
| 组建网络 | [使用指南](docs/guide.zh-CN.md) · [部署](deploy/README.zh-CN.md) · [从 ET Web 迁移](docs/migration.zh-CN.md) |
| 维护控制面 | [监控](deploy/monitoring/README.zh-CN.md) · [备份与恢复](docs/backup.zh-CN.md) · [存储](docs/storage.zh-CN.md) |
| 集成与开发 | [接口说明](docs/contract.zh-CN.md) · [OpenAPI](docs/openapi.zh-CN.json) · [架构](docs/architecture.zh-CN.md) · [全部文档](docs/README.zh-CN.md) |

[本地开发](deploy/dev/README.zh-CN.md)使用 GNU Make 和 Docker。运行 `make dev` 启动服务，使用 `make login` 查看本机凭据。支持 TUN 的 Linux ARM64 环境可以运行 `make preview` 接入八个演示客户端。

[报告问题](https://github.com/zeroy1024/LayerNet/issues)时请附上版本、部署方式和复现步骤，并隐去接入地址、令牌、私钥和 WireGuard 配置。

## 许可与致谢

LayerNet 是基于 EasyTier 的独立项目。感谢 EasyTier 社区提供组网引擎和协议库。LayerNet 自有代码采用 [Apache-2.0](LICENSE)，链接的 EasyTier 库沿用 [LGPL-3.0](licenses/LGPL-3.0.txt)。详见[第三方声明与重新构建说明](THIRD_PARTY_NOTICES.zh-CN.md)。
