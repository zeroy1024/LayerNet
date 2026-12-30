# LayerNet 文档

[English](README.md) · **简体中文**

[返回项目首页](../README.zh-CN.md) · [部署](../deploy/README.zh-CN.md) · [接入第一对节点](guide.zh-CN.md#接入两个节点)

## 安装与使用

| 我想做什么 | 从这里开始 |
|---|---|
| 在本地看演示 | [容器开发与八节点预览](../deploy/dev/README.zh-CN.md#从开发到预览) |
| 在 Linux 部署 | [准备凭据](../deploy/README.zh-CN.md#启动配置及凭据) · [Docker Compose](../deploy/README.zh-CN.md#docker-compose) · [systemd](../deploy/README.zh-CN.md#linux-单文件与-systemd) |
| 让异地设备加入网络 | [ET 管理直连](../deploy/README.zh-CN.md#et-管理直连) · [Gateway](../deploy/README.zh-CN.md#gateway) · [手动对端与中继](guide.zh-CN.md#组网与中继) |
| 管理网络和设备 | [操作指南](guide.zh-CN.md) · [VPN 地址池](guide.zh-CN.md#使用独立-vpn-地址池) · [节点授权与撤销](contract.zh-CN.md#节点授权与撤销) |
| 从 ET Web 迁入 | [独立导入与保留原身份的区别](migration.zh-CN.md) |
| 排查故障 | [连接检查](guide.zh-CN.md#接入两个节点) · [健康检查与告警](../deploy/monitoring/README.zh-CN.md) · [流量统计口径](contract.zh-CN.md#遥测与流量采样) |
| 撤回一次配置变更 | [发布与回退](guide.zh-CN.md#发布与回退) |
| 从备份恢复整个实例 | [SQLite 自动备份](backup.zh-CN.md) · [离线恢复](backup.zh-CN.md#离线恢复) · [PostgreSQL](../deploy/README.zh-CN.md#postgresql) |

## 开发与集成

- [架构、发布流程、引擎边界与验证入口](architecture.zh-CN.md)
- [GitHub Actions、发行包与 GHCR 镜像](release.zh-CN.md)
- [开发环境和分层验证](../deploy/dev/README.zh-CN.md) · [多节点、NAT 与 VPN 验收](../deploy/lab/README.zh-CN.md) · [脚本目录](../scripts/README.zh-CN.md)
- [HTTP 接口与配置语义](contract.zh-CN.md) · [OpenAPI 3.1](openapi.zh-CN.json) · [DERP Map 示例](derp-map.example.json)
- [数据存储、采样与性能测量](storage.zh-CN.md) · [前端设计系统](../web/DESIGN.zh-CN.md) · [第三方界面组件声明](../web/public/assets/third-party.html)
- [项目许可证](../LICENSE) · [第三方声明与重新构建](../THIRD_PARTY_NOTICES.zh-CN.md)

## 仓库结构

| 目录 | 职责 |
|---|---|
| [.github](../.github/) | Actions 工作流、构建环境与 Dependabot |
| [crates/layernet-core](../crates/layernet-core/) | 网络策略、配置继承、资源引用、地址与引擎输入输出模型 |
| [crates/layernet-easytier](../crates/layernet-easytier/) | EasyTier 协议适配、编译、回读、遥测和 Gateway |
| [crates/layernet-server](../crates/layernet-server/) | HTTP API、管理会话、配置发布、监控和维护 |
| [web](../web/) | React 控制台、静态资源与浏览器测试 |
| [migrations](../migrations/) | SQLite 迁移，PostgreSQL 使用独立的 [postgres](../migrations/postgres/) 子目录 |
| [deploy](../deploy/) | 部署模板、开发容器、隔离验收环境与监控示例 |
| [scripts](../scripts/) | 运维工具、控制面测试和组网脚本 |
| [docs](./) | 操作指南、接口契约和[界面截图](assets/) |
