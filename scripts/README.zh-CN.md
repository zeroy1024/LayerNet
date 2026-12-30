# 辅助脚本

[English](README.md) · **简体中文**

在仓库根目录执行命令。开发和验证优先使用 [Make 入口](../deploy/dev/README.zh-CN.md#分层验证)，测试凭据和数据由隔离环境创建。

## 运维工具

| 脚本 | 用途 |
|---|---|
| [import_et.py](import_et.py) | 把独立 ET Web 快照或 JSON 转成新网络草稿 |
| [stage_et.py](stage_et.py) | [保留原身份并暂存到新库](../docs/migration.zh-CN.md#保留-et-身份的离线暂存)，默认观察 |
| [db_snapshot.py](db_snapshot.py) | [独立 SQLite 备份和复制](../docs/backup.zh-CN.md#独立脚本)，服务端恢复另见 [restore](../docs/backup.zh-CN.md#离线恢复) |

## 开发和验证

- [release.py](release.py) 校验版本、计算镜像标签和打包发布程序。用 `make test-release-tools` 测试规则，`make package` 在本机生成发布包，详见[发布说明](../docs/release.zh-CN.md)。
- [tests/](tests/) 包含 API、迁移、备份、存储、回环联调和浏览器辅助程序。分别用 `make test-api`、`make test-postgres`、`make test-upgrade`、`make test-client`、`make test-browser` 等入口执行。需要单独调试时，在项目根目录按模块调用，例如 `python3 -B -m scripts.tests.test_contract`。
- [network/](network/) 包含 Docker 多节点编排、NAT、WireGuard、探针和演示数据。优先使用 `make preview` 或[组网专项](../deploy/lab/README.zh-CN.md)。演示使用开发卷，专项使用独立临时环境。
- [local_client.py](local_client.py) 和 [fetch_et.py](fetch_et.py) 供本机客户端联调使用。[public_control.py](public_control.py) 仅供[多主机验证](../deploy/lab/README.zh-CN.md#三台主机的在线下发验收)使用。

数据库、导出草稿、凭据、VPN 配置和测试报告应保存在仓库忽略的 `.local/` 或独立私有目录。
