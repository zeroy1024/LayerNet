# CI 与版本发布

[English](release.md) · **简体中文**

[CI](../.github/workflows/ci.yml) 使用只读仓库权限。[Release](../.github/workflows/release.yml) 只处理新创建的 `v*` 标签。普通分支推送、PR 和本地打包均不会发布镜像。

## 本地检查

在仓库根目录运行，环境要求见[容器开发](../deploy/dev/README.zh-CN.md)。这些目标复用隔离测试卷，不读取开发库。

| 命令 | 用途 |
|---|---|
| `make ci` | 格式、Clippy、前端单测与组件规范、类型检查与构建、Rust 单测、API、备份和迁移、发布策略测试 |
| `make test-release-tools` | 单独检查项目版本、版本标签与发布渠道规则 |
| `make test-upgrade` | 在本地用上一正式镜像和当前工作区镜像进行[双后端升级演练](../deploy/dev/README.zh-CN.md#跨版本升级)，已包含在标签推送前的 `make test-all` 中 |
| `make package` | 生成本机 Linux 架构的压缩包，检查版本、启动临时库登录并核对内嵌首页 |
| `make build` | 从源码构建本机 Docker 镜像，供部署和调试使用 |

发布目录为仓库内的 `release/`，Git 会忽略它。验证本机包对应的镜像时，指定实际版本和架构，例如 `make verify-package RELEASE_TAG=v0.1.0 RELEASE_ARCH=arm64`。该命令检查版本，对比镜像与压缩包中程序的 SHA-256，并在隔离容器中用临时数据库和自定义 HTTP 端口确认 Docker 健康状态变为 `healthy`。

## 首次配置 GitHub

1. 使用无旧历史的源码目录初始化独立仓库，默认分支设为 `main`，保留 `.github/` 和 `.githooks/`。本地钩子需要[单独启用](../deploy/dev/README.zh-CN.md#推送前验收)。
2. 允许 GitHub Actions 使用工作流中固定到提交的 GitHub、Docker Actions，以及 `ubuntu-24.04` 和 `ubuntu-24.04-arm` 托管运行器。首轮成功后，建议在 `main` 的规则集中将 `LayerNet CI` 设为必需检查。
3. **限制 `v*` 标签的创建、更新和删除权限**，仅允许维护者发布。标签指向的提交必须属于 `main` 的历史。只有发布任务申请 `contents: write` 和 `packages: write`。使用 GitHub 自动提供的 `GITHUB_TOKEN`，无需保存个人令牌。
4. 确认组织允许创建 GHCR 包。同名包已存在时，检查该仓库的 Actions 写权限。首次发布后在包设置中核对可见性，计划公开拉取时需允许匿名读取。

## CI 触发规则

向 `main` 推送、向 `main` 发起或更新 PR 时运行。新提交会取消同一 PR 的过期任务。已知基线且仅变更工作流列出的说明文档、截图或原型时，检查仍会返回结果并跳过编译。首次推送、无法确定基线、修改 OpenAPI 或发布标签时完整执行基础检查。

云端使用一个 CI 任务，复用同一份 Rust 编译输出和前端依赖。按架构缓存工具镜像层、Cargo 与 pnpm 下载，凭据、数据库和编译产物不进入依赖缓存。浏览器、官方 ET 客户端、TUN、WireGuard 和 NAT 专项保留在本地 `make test-all`。Dependabot 每周检查 Actions、Cargo 和前端依赖，EasyTier 两个库保持同一固定提交，升级时单独验证。

## 发布一个版本

1. 同步修改 `Cargo.toml` 的工作区版本、`web/package.json`、`docs/openapi.json` 和 `docs/openapi.zh-CN.json`。版本字段不含前缀 `v`。同步更新 `Cargo.lock` 中的工作区包版本，提交到 `main`。预发布版本也必须完全一致。
2. 单独推送 `main`，等目标提交的 GitHub CI 通过后，在该提交上创建版本标签。按[推送前验收](../deploy/dev/README.zh-CN.md#推送前验收)执行检查。已启用项目钩子时，普通推送只做轻量检查，推送 `v*` 标签时钩子会额外运行一次 `make test-all`，无需提前重复运行。未启用时手动完成相同检查。下面第二条命令会触发真实发布，仅在确认目标仓库与版本无误时执行。

```sh
git tag -a v0.1.0 -m "LayerNet v0.1.0"
git push origin refs/tags/v0.1.0
```

3. 工作流检查标签、提交归属和项目版本，再对标签提交调用同一份 CI。两个原生架构并行下载 CI 生成的同一份前端资源，各编译一次 Release 程序。每个架构先验证临时实例和单架构镜像。两个任务都通过后，发布任务从压缩包提取程序、生成校验文件并发布多架构镜像，检查镜像索引后创建 GitHub Release，最后更新浮动标签。

| Git 标签 | GitHub Release | GHCR 标签 |
|---|---|---|
| `v0.1.0-alpha.1`、`v0.1.0-beta.1`、`v0.1.0-rc.1` | 预发布 | 仅精确版本，如 `0.1.0-rc.1` |
| `v0.1.0` | 正式版 | `0.1.0`，若为首个稳定版再更新 `0.1` 和 `latest` |
| 已发布 `v0.2.0` 后补发 `v0.1.2` | 历史分支补丁 | `0.1.2`，若为该系列最新则更新 `0.1`，保留 `latest` |

版本号只接受三段数字或带上述预发布后缀与数字序号的形式。一次推送一个版本，等当前发布结束再推送下一版本。已发布版本拒绝覆盖。镜像和 GitHub Release 分步写入，发生中断时检查精确版本镜像、Release 和浮动标签的实际状态。若 Release 已创建，仅按其记录的镜像摘要核对和修复缺失的别名，不要移动 Git 标签。

## 下载与核对

每个版本提供 `layernet-vX.Y.Z-linux-amd64.tar.gz`、`layernet-vX.Y.Z-linux-arm64.tar.gz` 和 `SHA256SUMS`。压缩包包含程序、启动说明、systemd 示例、许可证与第三方声明。下载匹配的压缩包及校验文件后，在 Linux 上执行 `sha256sum --ignore-missing --check SHA256SUMS`。

镜像地址为 `ghcr.io/<owner>/<repo>:<version>`，仓库名使用小写，版本去掉 `v`。正式部署建议固定精确版本或 Release 记录的摘要。使用 [deploy/compose.yaml](../deploy/compose.yaml) 直接替换 `image`（或设置 `LAYERNET_IMAGE`）并保留原有 `./data` 数据目录；从源码本地构建使用 [deploy/compose.build.yaml](../deploy/compose.build.yaml)。升级前先[备份](backup.zh-CN.md)。

每次公开分发前还需核对[第三方声明](../THIRD_PARTY_NOTICES.zh-CN.md)，确保对应源码和构建材料可供下载。
