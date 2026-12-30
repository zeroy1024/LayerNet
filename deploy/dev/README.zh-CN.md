# LayerNet 容器开发

[English](README.md) · **简体中文**

在仓库根目录运行 `make help`。宿主机使用 Git、GNU Make 和带 Compose、Buildx 的本地 Docker，浏览器访问本机端口。当前 ET 镜像使用官方 Linux ARM64 2.7.2 发布包，要求 Docker 引擎为 Linux ARM64，支持 TUN，VPN 演示还需要内核 WireGuard。macOS 使用 Kiri 套接字，Linux 使用 `/var/run/docker.sock`。Make 不跟随远程 Docker context。

## 从开发到预览

`make dev` 启动或复用 Vite 与 Rust Debug 服务。首次启动需要联网准备镜像、按锁文件安装依赖、编译 Rust。打开命令输出的地址，主工作区默认 [127.0.0.1:5173](http://127.0.0.1:5173/)。用 `make login` 在自己的终端查看开发管理员凭据，请勿复制到日志、代码或聊天。

`make preview` 自动包含 `make dev`，首次通过管理 API 导入 OrbitLab 演示网络，之后将八个独立官方客户端接入同一控制面。只检查服务就绪和节点在线，不跑通信矩阵。重复调用复用已有网络、节点和页面修改。初始化遇到同名网络、原网络被删除、节点被撤销等情况不会自动覆盖或重新授权。离线时查看 `make status` 和控制台节点详情。

| 命令 | 作用 |
|---|---|
| `make preview-lan` | 追加五台子网服务。每个演示子网的回显目标是该网段的 .9 |
| `make preview-vpn` | 追加 mobile 和 laptop 两台 WireGuard 终端，按初始 Aero-Gateway 配置接入 |
| `make preview-all` | 同时追加子网和 VPN 终端，不开流量，不跑验收 |
| `make traffic` / `make traffic-stop` | 接入节点并开启演示 UDP 流量，或只关闭流量 |
| `make status` / `make logs` | 查看工作区服务和 ET 接入状态，或跟随前后端日志 |
| `make stop` | 停止本工作区开发服务、节点和演示终端，保留卷 |
| `make build` | 单独构建生产镜像 `layernet:local`，不启动、不推送 |

初始网络包含路由、端口转发、防火墙和两个 VPN 地址池。节点身份、配置、SQLite 和密钥在工作区专用卷中。若旧预览的节点清单不同，`make preview` 会在接入客户端前停止。可在新工作区启动 OrbitLab 预览，保留原工作区的数据。

演示流量和 WireGuard 终端按初始地址设计，手工改址或换入口后不会自动改写演示数据。后端重启后 ET 会重连，内存登录会话失效时需要重新登录。

**重置会丢失本工作区开发库、管理员凭据、ET 身份、配置和开发缓存。** 只有明确放弃这些数据时才执行 `make reset CONFIRM=reset`。这不会清理测试项目卷、宿主机旧的 .local 数据或正式部署。

### Docker 资源回收

运行 `make docker-plan` 查看可回收清单。清单为空表示未发现符合条件的资源。需要立即回收时运行 `make docker-clean`，执行时重新核对归属和占用。两条命令均不启动开发服务。

开发与测试准备镜像前会自动执行同样的检查，每次 Make 调用只执行一次。已有工具镜像时还会检查 Docker 数据盘，剩余不足 6 GiB 时提示冷编译可能失败。检测只给出提示，不会为腾空间而删除活跃缓存。

| 资源 | 生命周期 |
|---|---|
| 开发环境 | 保留所有开发卷和网络，包括数据库、管理员凭据、ET 身份及构建缓存。清理命令不会停止容器。 |
| 测试缓存 | 每个工作区保留独立的 Cargo、target、pnpm、modules 和 dist 卷。新建时标记所属 Git 仓库。工作区从 Git 登记中移除后，下一次检查才回收其无人引用的本地测试卷。 |
| 工具镜像 | 复用当前配方。所有已登记的工作区均不再需要、且没有容器引用时，才能回收本仓库构建的旧版本标签。 |
| 临时资源 | 测试容器随命令结束退出。测试用桥接网络、组网验收镜像和发布包验证镜像按次命名，成功和失败时都清理。完整验收的组网专项共用一次构建。异常中断留下的临时资源在超过 24 小时且不再使用后回收。 |

回收仅识别本仓库标记及对应的资源名称与用途。保留已停止容器引用的卷和镜像。无法核对 Git 工作区时跳过自动回收。历史无标记缓存沿用原配置，不会为了补标签而重建。显式执行 `make build`、`make test-lab-image` 生成的镜像仍保留。保护规则可用 `make test-docker-cleanup` 单独验证。

### 演示内容

演示网络使用仅转发信令的 Gateway、五条子网路由、两项转发、一条启用和一条停用的防火墙规则及两个 WireGuard 入口。巡展团队与设计团队各有独立地址池。用 `make preview-vpn` 启动两台终端，初始均连接 Aero-Gateway，巡展团队还关联 Sol-Gateway。终端不会自动导入更换入口后的新配置。用 `make preview-lan` 追加五个子网服务。独立 NAT 打洞另行验收。

运行 `make traffic` 后，八台隔离节点通过虚拟 IP 轮流收发少量 UDP 数据。约每两秒开始一次传输，持续 5 到 10 秒，速率不同。每台节点与其余七台依次通信后重新打乱顺序。默认关闭。

## 运行边界

- 前端使用 Node.js 26.15.1、pnpm 12.30.1 和 Vite HMR。后端监听 Rust、迁移、清单和 OpenAPI 文件变化，增量编译后重新启动进程。改样式不会触发 Cargo。修改锁文件或镜像配方后再运行 `make dev`，无需清空缓存。
- 开发服务使用专属凭据与持久化数据库，认证和配置规则与正式部署一致。Vite 与服务端共享网络命名空间，Vite 只绑定前端网卡，代理 `/api` 和事件流到回环 18080。只有 Vite 发布到宿主机回环。ET 管理与 Gateway 仅在隔离网卡上共用 TCP 22020。`make dev` 首次通过管理 API 填入开发网络内部地址并启用仅信令的 Gateway，后续保留 Web 中保存的选择。新建预览网络默认开启 TCP 和 UDP 打洞，不改写既有网络策略。ET 节点各自持有 TUN 和 NET_ADMIN，控制面不持有这些权限。
- Compose 项目按工作区绝对路径隔离，移动目录会使用新的项目名。额外 Git worktree 默认动态分配预览端口。可用 `DEV_PORT=5180 make preview` 指定端口。演示子网默认为 `10.<DEV_SLOT>.0.0/24` 到 `10.<DEV_SLOT>.4.0/24`，第二段按工作区生成。发生冲突时在首次初始化前指定空闲的 `DEV_SLOT`（100–199）。自定义变量请在该工作区整个会话中保持一致。并行登录不同工作区时用独立浏览器配置，避免同一主机的 Cookie 互相覆盖。

## 分层验证

在本地运行 `make ci` 可复现 GitHub 基础检查，包含格式、Clippy、前端测试与构建、Rust 单测、API 及发布规则测试。它不运行浏览器、ET 客户端、特权组网、性能测量或 PostgreSQL 专项。构建和发布见[发布说明](../../docs/release.zh-CN.md)。

选择与改动相关的验证项。下面的入口互相独立，均不以开发库为测试目标。

| 入口 | 范围 |
|---|---|
| `make unit-web CASE=traffic` | 单个 web/tests/traffic.mjs 文件 |
| `make unit-server CASE=测试名` | 匹配名称的 Rust 用例，检查实际命中数 |
| `make check` | TypeScript 与 Cargo 静态检查 |
| `make test-architecture` | 从 Cargo 元数据检查[引擎依赖边界](../../docs/architecture.zh-CN.md)，已包含在 Rust 工作区单测入口 |
| `make test-web` / `make test-server` | Web 逻辑、依赖边界、组件与 OpenAPI 契约，或 Rust 工作区单测 |
| `make test-api` | 合约、控制面、配置、采样、迁移和导入自测 |
| `make test-postgres` | 使用隔离的 PostgreSQL 18.7 临时库，验证 TLS、配置事务、真实 ET 回读、流量和独立恢复 |
| `make test-upgrade` | 从上一个正式镜像重建控制面，分别检查 SQLite 和 PostgreSQL 迁移、ET 自动重连和再次下发 |
| `make bench-storage` | 在同一隔离环境依次测量 SQLite 和 PostgreSQL 的会话锁等待、实际写入次数与总览滚动，详见[性能对比](../../docs/storage.zh-CN.md#性能对比) |
| `make test-samples-scale` / `make test-postgres SCALE=1` | 用相同规模的合成数据比较 SQLite 和 PostgreSQL 查询，后者跳过备份演练 |
| `make test-client` / `make test-browser` | 隔离客户端回环联调，或容器内 Chromium 页面流程 |
| `make test-forwarding` / `make test-firewall` | 建立独立拓扑，仅执行相应业务专项 |
| `make test-direct` | 隔离网桥内两台官方 ET 直接连接托管入口，验证签发、重连、独立撤销、轮换和批量导入，不发布宿主端口 |
| `make capture-web` / `make compare-web` | 在同一浏览器镜像中采集基准或比对固定数据的页面快照。核对截图与可访问性树，独立于真实 ET 验收。 |
| `make bench-web` | 用 8、64、512 个模拟节点测量切页、输入、配置预览、矩阵与防火墙刷新，另测嵌套地址对象排序、画布释放和监听器数量 |
| `make review-ui` | 隔离八节点界面审查。`LAYERNET_INTERACTIONS=1` 验证交互，`LAYERNET_REDUCED_MOTION=1` 检查减少动态效果 |
| `make test-network` | 一次性八节点组网、子网、转发、规则、VPN、恢复和双向通信 |
| `make test-routes` / `test-vpn` / `test-advanced` / `test-secure` / `test-nat` / `test-gateway` / `test-derp` | 对应[独立组网专项](../lab/README.zh-CN.md) |
| `make test-all` | 格式与 lint、单测、前端构建、API、客户端、浏览器、Release 构建、跨版本升级、多节点及各专项、八节点流量图。排除性能基准、公网组网和现网操作 |

PostgreSQL 专项使用 `postgres:18.7-trixie` 和独立的临时文件系统，测试容器只共享回环网络，不发布任何端口。信任认证只用于该隔离环境，应用以普通库属主连接。结束时仅停止本次创建的数据库容器。日常开发、预览和 SQLite 测试不依赖 PostgreSQL。规模测试与 PostgreSQL 专项均独立于 `test-all`。

测试使用另外一个 Compose 项目，临时生成管理员凭据。无 TUN 测试通过正常策略禁用 TUN、P2P、打洞和监听。编译缓存与开发环境分开。浏览器和回环客户端在无外部网络的容器内运行。真实组网专项由短期 driver 容器编排同级的 Docker 容器，只有 driver 挂载本机 Docker 套接字，拥有操作本机 Docker 的权限。仅对信任的工作区执行这类测试。网络验收报告保存在 `.local/docker-lab/`。部分专项共享固定网段，应串行运行。

### 跨版本升级

`make test-upgrade` 从 HEAD 的父提交开始查找最近的正式版本标签，避开当前待发布标签。也可指定 `make test-upgrade UPGRADE_FROM=v0.1.1`。本地需要对应标签和提交历史。基线镜像缺失时从 GHCR 拉取精确版本，镜像声明的提交必须与标签一致。待测镜像使用当前工作区编译的 Release 程序和生产 Dockerfile 的 `packaged` 阶段。程序版本号相同时仍核对两个镜像 ID 和各自的迁移版本。

SQLite 使用临时匿名卷，PostgreSQL 使用仅本次运行可见的临时集群和 TLS。旧镜像通过管理 API 创建网络、节点、Gateway、子网路由、端口转发、防火墙和 VPN。两台官方 ET 客户端使用同一隔离回环网络中的手动 UDP 对端，在控制面容器替换期间保持运行。测试对比升级前后的配置、版本历史和 VPN 配置，检查客户端落盘内容、直连、链路采样、再次发布和 Docker 健康状态。结束后回收临时容器、数据卷和待测镜像。该测试不接入现网，不覆盖真实 LAN、TUN 或 VPN 端到端通信。

### 前端重构对照

[前端架构检查](../../web/tests/architecture.mjs)使用项目锁定的 TypeScript 解析源文件，核对依赖方向、查询键和运行时循环。`make unit-web CASE=architecture` 可单独运行。改动引擎字段时同时执行 `make unit-web CASE=config-contract` 和 `make unit-web CASE=policy-drafts`。

在改动前运行 `make capture-web`，当前基准保存在工作区的 `.local/web-baseline/ux-v1/`，重复采集不会覆盖原图。旧版 400 组场景位于父目录，仍可独立对照。新版在保留这些场景的基础上增加 44 组运维交互截图与可访问性树，使用 `WEB_CASE=workflow` 单独核对。改动后使用 `make compare-web`，差异文件放在其 `differences/` 下，以当次命令输出的清单为准。两次操作使用同一浏览器、字体、主题和合成数据。可用 `WEB_CASE=firewall` 只匹配部分场景。对比脚本拦截 API，不使用真实会话或客户资料。概览会等待图表模块加载前后各一次，核对加载占位和绘制完成的画面。浏览器命令共享构建产物，勿在运行期间重新构建。

`make test-browser` 还会核对预览与实际提交的请求内容、顺序及次数，覆盖版本冲突、下发进度、关联资源定位、历史导航、窄屏卡片和 512 节点目标列表。普通和减少动态效果的界面审查、交互专项由 `make review-ui` 及其两个参数分别执行。性能测量宜在相同负载下重复运行，不能用截图通过替代真实的提交和回读测试。

`make bench-web` 应在同一容器镜像、没有并发构建和浏览器任务时比较多轮中位数。`editor_ms` 包括打开节点详情、点击配置和自动化工具的等待时间，`editor_paint_ms` 从点击节点配置开始计算，记录字段出现后的两帧。`refresh_ms` 包含 SSE 的 500ms 合并等待。离页后检查图表和拓扑已卸载，监听器和堆占用用于观察趋势。

### 测试范围与限制

运行 `make test-derp`。隔离环境使用不受信的临时证书，核对真实客户端的下发、拨号、握手失败、选路显示与直连回归。要验证业务流量经过 DERP 转发，需使用客户端信任的证书及可用中继。

`test_resources.py` 检查官方客户端端口绑定和释放、路由、规则、WireGuard 配置导出和撤销。`test_observe.py` 核对迁移暂存后的观察锁。`test_loopback.py` 将两台官方客户端回读后的三版配置复制到临时目录，使用限定在回环的 TCP 隧道及 KCP 代理重放，验证允许、拒绝和恢复，并保留独立的成功对照。普通 TCP、独立 TUN 与内核 WireGuard 握手由 [Docker 验收](../lab/README.zh-CN.md)覆盖。公网试验只代表当次测试链路，生产服务部署、远程管理链路和现网切换仍需另行验证。`demo.mjs` 启动八个隔离客户端并生成 `.local/eight.png` 和 `.local/eight-routes.png`。加上 `--chart` 后会等到连续两分钟有采样，再检查流量图并保存 `.local/eight-connections.png`。

## 提交信息

提交标题、正文和页脚统一使用英文。标题采用 `type(scope): summary`，跨模块时可省略范围。范围使用小写字母、数字和连字符。正文和页脚与标题之间空一行。

```text
fix(topology): align gateway icons with the node list
test(upgrade): verify client reconnection after a Docker upgrade
chore(release): release v0.1.2
feat(api)!: require a network revision
```

类型和破坏性变更规则见[项目约定（英文）](../../AGENTS.md#commit-messages)。[commit-msg](../../.githooks/commit-msg) 在本地检查标题结构、空行和整条消息的 ASCII 字符范围。英文语义由提交者核对。创建合并提交或回退提交时也需按此格式填写消息。钩子与下方的 `pre-push` 共用启用步骤。

## 推送前验收

仓库提供 [.githooks/pre-push](../../.githooks/pre-push)。Git 不会随克隆自动启用钩子。首次使用新克隆时先检查已有 hooks 配置，确认没有需要保留的钩子后可运行 `git config --local core.hooksPath .githooks`。用 `git config --get core.hooksPath` 核对。

推送的提交须指向当前 HEAD。钩子按远程目标选择检查，失败即阻止推送。删除引用时跳过该引用。

- 普通分支和非版本标签只运行 `make check-push`，用 Git 检查提交差异中的空白错误和冲突标记，不启动容器。已有引用以远程旧提交为基线，新引用默认与 `origin/main` 的共同祖先比较，找不到共同祖先时检查整个提交快照。未提交的改动不参与比较。
- 远程目标包含 `refs/tags/v*` 时，额外执行一次 `make test-all`，即使同时推送分支也只执行一次。完整验收前后都会核对 HEAD 和测试输入。请先单独推送 main，等对应提交的 CI 通过后再推送版本标签。

未启用钩子时，在对应提交的工作区手动执行上述检查。已有远程引用使用 `make check-push PUSH_BASE=<远程旧提交>`，新引用使用 `make check-push`。发布时保持测试输入干净并执行一次 `make test-all`，验收通过后再推送标签。

## 原生构建

构建生产 Docker 镜像使用 `make build`。以下命令仅用于需要原生二进制的场景，日常开发、预览与常规验收无需安装这些宿主机工具。

原生方式需要 Rust 1.95 或以上、protoc、Node.js 和 pnpm。浏览器测试使用 Node.js 24 或以上与本机 Chrome。先构建前端，再把静态资源嵌入 Rust 服务端。工作区包含 Cargo.lock 和 pnpm-lock.yaml。

```sh
mkdir -p .local/tmp
export CARGO_HOME="$PWD/.local/cargo" TMPDIR="$PWD/.local/tmp"
export CARGO_NET_GIT_FETCH_WITH_CLI=true
pnpm --dir web install --frozen-lockfile --store-dir "$PWD/.local/web-tools/store"
pnpm --dir web run build
cargo build --locked -p layernet-server
cargo build --release --locked -p layernet-server
```

服务端采用 Rust、Tokio 和 Axum，默认使用 SQLite，可选用 [PostgreSQL](../README.zh-CN.md#postgresql)。前端采用 React 19、TypeScript、Vite、Tailwind CSS、shadcn/ui（Base UI）、Lucide 和 TanStack。组件来源、布局规范和界面验收方法见[前端设计系统](../../web/DESIGN.zh-CN.md)。ET 协议依赖固定在 [v2.7.2](https://github.com/EasyTier/EasyTier/releases/tag/v2.7.2) 的 2d5d1c9e 提交。

更多入口见[脚本说明](../../scripts/README.zh-CN.md)。
