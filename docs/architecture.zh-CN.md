# LayerNet 架构与维护

[English](architecture.md) · **简体中文**

[文档首页](README.zh-CN.md) · [接口与配置语义](contract.zh-CN.md) · [存储与采样](storage.zh-CN.md) · [开发与验证](../deploy/dev/README.zh-CN.md)

生产环境运行一个 `layernet-server`。它提供前端静态文件、管理 API、EasyTier 管理连接和可选 Gateway。节点运行官方 EasyTier 客户端。直连业务在节点间传输，只有显式启用 Gateway 业务中继时，这部分流量才由内置 Gateway 转发。

```text
 Browser (React, TanStack)
       |  /api/v1 + SSE
       v
 +---------------------- layernet-server -------------------------+
 | api ----> application ----> domain                             |
 |              |                 |                               |
 |              |                 +----> layernet-core            |
 |              |                        policy / engine / subnet |
 |              v                                                 |
 | database <---+----> control <---- Handler ----+                |
 |  SQLx                 |                       |                |
 |                       v                       |                |
 |                    runtime               layernet-easytier     |
 |                   observations           management / compile  |
 |                                          reconcile / gateway   |
 +----+-----------------------------------------+-----------------+
      |                                         | TCP
 SQLite or PostgreSQL                           |
                                       +--------+---------+
                                       |                  |
                                   ET node A <========> ET node B
```

图中箭头表示调用和数据流。Rust 工作区的编译依赖是 `server → core`、`server → easytier → core`。ET 长连接、管理员会话和实时窗口仍由单个服务端进程持有。使用 PostgreSQL 时也只运行一个控制面。

## 代码归属

| 要改的内容 | 从这里开始 |
|---|---|
| 管理 API、认证层顺序、请求体限制 | [api.rs](../crates/layernet-server/src/api.rs)、[请求检查](../crates/layernet-server/src/api/guard.rs)、[管理员认证](../crates/layernet-server/src/auth.rs) |
| 网络、节点、导入、历史与采样查询、变更命令和 VPN 导出 | [application](../crates/layernet-server/src/application/) |
| 网络快照、跨资源校验和影响预览 | [domain](../crates/layernet-server/src/domain/) |
| 策略结构、配置继承、资源归属、地址分配 | [core/policy](../crates/layernet-core/src/policy/)、[subnet.rs](../crates/layernet-core/src/subnet.rs) |
| 引擎输入、影响等级与回读值 | [core/engine.rs](../crates/layernet-core/src/engine.rs) |
| ET 客户端准入、配置协议和遥测 | [management](../crates/layernet-easytier/src/management/)、[compile.rs](../crates/layernet-easytier/src/compile.rs)、[reconcile.rs](../crates/layernet-easytier/src/reconcile.rs)、[telemetry.rs](../crates/layernet-easytier/src/telemetry.rs) |
| 管理会话与身份、下发结果和在线状态 | [control](../crates/layernet-server/src/control/) |
| Gateway 设置、网络隔离和动态连接器 | [服务端设置](../crates/layernet-server/src/gateway.rs)、[运行时](../crates/layernet-easytier/src/gateway/)、[连接器](../crates/layernet-easytier/src/gateway_connector.rs) |
| 实时快照、趋势和丢包事件 | [runtime.rs](../crates/layernet-server/src/runtime.rs)、[runtime](../crates/layernet-server/src/runtime/) |
| 存储、监控、备份与离线恢复 | [database](../crates/layernet-server/src/database/)、[observability](../crates/layernet-server/src/observability/)、[maintenance.rs](../crates/layernet-server/src/maintenance.rs) |
| 浏览器会话、页面状态、业务组件、请求 | [app](../web/src/app/)、[features](../web/src/features/)、[api](../web/src/api/)、[界面规范](../web/DESIGN.zh-CN.md) |

## 配置如何生效

```text
 edit / restore
      |
      v
 Blueprint + base revision
      |
      +--> validation --> candidates --> ET comparison --> Preview
      |                                    |                 |
      |                           Unchanged / Patch / Rebuild |
      v                                                      |
 check revision again <--------------------------------------+
      |
      +-- preview only --> return
      |
      v
 transaction --> commit --> notify member IDs
                                  |
 heartbeat / reconnect -----------+
                                  v
 recheck identity --> Desired --> inspect --> validate --> apply
                                    |                      |
                                    +------ read back <----+
                                                |
                                      verify runtime + report
```

1. [配置命令](../crates/layernet-server/src/application/configuration.rs)先限制编辑范围。网络、单节点和整份策略有不同的权限范围和版本检查。恢复历史版本同样要通过现有成员清单和当前规则的校验。
2. [ChangePlan](../crates/layernet-server/src/domain/planning.rs)绑定基准版本、前后两份快照和预览。命令把草稿移入编译任务，发布成功后直接取回目标策略，避免额外复制整份草稿。编译在数据库写事务和生命周期写锁之外执行。预览与正式发布分别计算，服务端不信任浏览器提供的影响列表。
3. [资源引用](../crates/layernet-core/src/policy/dependencies.rs)从当前快照派生。停用的服务仍有所属节点。ACL 和服务目标中的字面 IP 保留自己的含义。候选筛选要考虑路由接收者、VPN 回程和凭证分发等间接影响。
4. [编译器](../crates/layernet-easytier/src/compile.rs)比较有效配置。预览只使用 `InstancePlan`，按身份归属判断是否需要重建。实际运行时另行装配凭据。显式覆盖与继承即使值相同也要保存，只有有效配置变化才增加相应节点的运行版本。
5. [发布事务](../crates/layernet-server/src/application/deployment.rs)重新核对版本、名称和 DERP 身份约束。网络变化、节点版本、历史和变更事件在同一事务内提交。提交后通过内存广播通知受影响的成员，心跳和重连会重新核对数据库。浏览器的 SSE 通知是另一条通道。
6. [协调任务](../crates/layernet-easytier/src/reconcile/worker.rs)每个管理会话串行执行。客户端当前状态可能与预览输入不同。执行时先检查实例归属，再根据实际配置决定是否写入。复合补丁失败可能已有部分字段生效，保留原有的完整配置重建路径。关键写入前检查目标是否已被更新版本替换。
7. 管理在线、配置回读一致、实例运行和业务连通是四种不同证据。同一会话处理过的版本出现漂移时继续报告。手动重试只接受当前版本失败的在线托管节点，产生独立的新版本。仅观察节点需完成归属核对和管理员确认才能接管。

## 会话与锁

[会话表](../crates/layernet-server/src/control/session.rs)和[身份准入](../crates/layernet-server/src/control/admission.rs)共同保护在线状态。原始会话表仅供 `control` 内部使用。应用命令通过 `SessionChange` 访问成员，获取成员时必须已持有生命周期写锁。

- 同时需要生命周期锁与会话表时，先取生命周期锁。心跳和回报持读锁，撤销、断开、切换 Gateway 和发布变更持写锁。全量认证与首次绑定期间保留针对同一节点的互斥。
- 心跳快速路径先取出节点标识，释放会话表后查数据库，再次取表核对会话、凭据摘要、机器、客户端版本、网络版本、节点版本和观察模式。任一条件不匹配都重新鉴权。
- 回报和采样先克隆该会话的 Worker，释放全局会话表后等待 Worker。数据库 I/O 期间生命周期读锁仍在，断开与撤销会等待当前任务退出。旧会话与旧版本不得确认新配置。
- [撤销和删除](../crates/layernet-server/src/application/lifecycle.rs)在提交前使连接和 Gateway 授权失效。正式节点改为凭证节点时也要清除旧的正式身份和缓存。即使事务回滚，连接也可能已断开，下一次心跳必须依据持久化状态重新鉴权。不要把这部分移到提交后通知逻辑。
- Gateway 设置有独立版本。保存成功后替换实例、关闭旧实例、清除会话目标缓存。动态连接器仅管理带归属标识的入口，保留手动对端。网关切换不应更改网络或节点的业务版本。

## 遥测与界面

[拓扑采集](../crates/layernet-easytier/src/telemetry/topology.rs)负责将 ET 运行数据转换为受控字段，按通道标识计算增量。[状态与指标](../crates/layernet-server/src/observability/status.rs)使用独立会话快照，取出节点标识、版本、时间和不可变统计的共享引用后释放表锁，再计算指标并生成文本。快照不包含认证缓存、VPN 配置或连接句柄。

VPN 配置与普通统计分开保存，只允许从已核对当前版本、遥测有效的对应入口导出。读取时使用 `Profiles`，在策略读取、校验、生成和审计提交期间保留同一会话表锁。禁止把客户端完整响应或密钥写入普通 API、事件和日志。

[实时窗口](../crates/layernet-server/src/runtime/windows.rs)按 5 秒记录 15 分钟。节点报告仅在当前版本且未满 30 秒时有效。计数周期变化、断连和缺测不能用零值补齐。[历史缓存](../crates/layernet-server/src/runtime/traffic_history.rs)只缓存已结束的分钟，在同一读快照中补入当前分钟。迟到写入和取消的写入都要考虑缓存失效。聚合口径见[存储说明](storage.zh-CN.md)。

[链路质量](../crates/layernet-server/src/runtime/quality/)复用 ET 管理 RPC。适配器匹配连接身份、计算计数差并生成本地通道编号。各会话独立判定通道角色、持续丢包和恢复。汇总时重新核对目标的配置版本、Peer ID 与计数周期。默认通道、活跃通道和当前选路分别展示。前端消费同一份方向和节点对状态，不自行计算告警阈值。历史只按需查询一个方向，控制面不会据此变更 ET 选路。

## 前端边界

```text
main → Gate → App → Workspace
                         |
            +------------+-------------+
            |            |             |
          Layout       Content      Overlays
                         |             |
                         +-- features -+
                                |
                  +-------------+-------------+
                  |             |             |
              components      queries        lib
                  |             |             |
                 UI            api      engine / policy
                                |
                           /api/v1 + SSE
```

[工作区](../web/src/app/workspace.tsx)持有网络清单、全局操作目标和导入会话。[导航](../web/src/lib/navigation.ts)从地址栏还原当前网络和资源。打开节点详情时保留列表的筛选和选择，切换节点时重建详情。导入校验随页面结束，创建结果随工作区保留，直到用户完成凭据确认。

| 修改内容 | 代码归属与约束 |
|---|---|
| 业务入口和跳转 | [页面组合](../web/src/app/workspace-content.tsx)和[全局弹层](../web/src/app/workspace-overlays.tsx)负责装配。[业务模块](../web/src/features/)通过回调跳转，模块之间不直接导入页面。 |
| 组件和交互 | 业务页从 [UI 入口](../web/src/components/ui.tsx)取控件。[共享组件](../web/src/components/)组合控件，[hooks](../web/src/hooks/)维护交互生命周期。[纯计算](../web/src/lib/)不导入 React。 |
| 读取、写入和刷新 | [API](../web/src/api/)实现 HTTP 契约。[查询键](../web/src/queries/keys.ts)区分网络、版本和预览内容，[刷新规则](../web/src/queries/invalidation.ts)决定缓存范围。普通读取可以取消，已提交的写入独立完成，超时后不得自动重发。 |
| 会话和实时数据 | [事件订阅](../web/src/app/event-stream.ts)按 500ms 合并刷新，断线后间隔 5 秒重新连接。登录失效清空缓存，旧会话迟到的响应不能清除新会话。[节点报告](../web/src/lib/runtime.ts)和[链路速率](../web/src/lib/link-traffic.ts)分别使用 30 秒和 15 秒有效期，缺测和零值分别展示。 |
| 模块加载 | 登录后加载工作区及常用清单。系统、导入、历史详情和配置面板按需加载。[加载组件](../web/src/components/deferred.tsx)只复用模块，操作目标与草稿留在组件实例中。当前页面失败时保留工作区导航。 |

[列表状态](../web/src/hooks/use-list-history.tsx)在当前工作区内按浏览器记录恢复列表控件与滚动位置，最多保留 64 条。勾选节点单独按网络隔离。搜索、勾选和滚动数据不写入 URL 或持久存储，编辑器、待发布策略和凭据不进入列表缓存。

[链路指标](../web/src/lib/connectivity.ts)按来源构建对端索引。矩阵、目标列表和路径分析共用通道分类与统计，选路取自同一方向的路由报告。[路由通告](../web/src/lib/route-plan.ts)核对网关身份、配置版本和接收节点的有效上报。服务详情和访问检查共用[虚拟网入口判断](../web/src/lib/firewall.ts)，实际规则决策仍由服务端执行。

### 草稿与发布

1. 打开时记录基准版本。后台刷新可以使草稿过期，不能替换其基准。节点配置还核对节点版本、标识及实例。[策略页](../web/src/app/policy-page.tsx)在刷新失败时保留现有编辑器，阻止提交。
2. [通用发布](../web/src/components/use-publication.ts)和[配置预览](../web/src/hooks/use-config-preview.ts)共用[状态判断](../web/src/lib/policy/publication.ts)。直接保存也要核对预览，重建实例或同时存在受影响节点与警告时转入确认。仅改名称的专用配置表单保留直接提交路径。
3. 网络和节点字段与策略合并为同一次 PATCH。整份策略使用 PUT，批量恢复时只向 `reset_mtu` 写入所选且设置了独立 MTU 的节点。预览不得写入，提交必须使用预览对应的草稿和版本。
4. 历史恢复、导入、备份和 Gateway 沿用各自命令，复用[提交锁](../web/src/hooks/use-submission.ts)。导入创建失败需要重新校验，历史恢复冲突需要重新比较。[VPN 配置](../web/src/features/vpn/use-vpn-profile.ts)仅在当前弹层中读取，按版本和设备绑定判断有效性，关闭时清理下载资源。

版本变化后，旧草稿不能重新提交。[配置冲突对照](../web/src/features/nodes/config-conflict.tsx)只读最新策略，明确放弃旧稿后重建编辑器。通用策略发布、节点配置、接管、重试和历史恢复成功后，[发布进度](../web/src/lib/policy/deployment.ts)按现有服务端版本递增规则核对涉及的节点。每个网络最多保留五次记录，只存节点标识、实例标识和版本号。重载工作区后清除。进度复用网络清单的回读结果，不新增发布、探测或重试请求。

## 未来接入 EasyTier Fork

当前仅提供官方 ET 适配实现。兼容原协议的 Fork 可以共用现有适配层。随着协议出现实际差异，再在以下位置处理。

1. [工作区依赖](../Cargo.toml)固定核心库和协议库来源。服务端链接的库、[联调镜像中的客户端](../deploy/dev/Dockerfile)和用户实际安装的客户端是三个独立输入。更换 Cargo 依赖不会更新后两者。
2. [兼容性判断](../crates/layernet-easytier/src/compatibility.rs)集中处理心跳能力与特定版本的观测语义。保留加密和配置来源要求。当前按客户端版本第一个 `-` 前的部分识别 `2.7.2`，包括带构建后缀的版本。仅对该版本推断打洞和 DERP 内部通道，并把零延迟理解为尚未采样。其他版本保留上报的延迟值，不推断打洞和 DERP。Fork 若沿用版本号但更改语义，接入前必须提供可区分的标识。修改对外版本标记时也要核对发行脚本和文档。
3. 新增配置时检查模型、显式覆盖和继承、校验、候选节点、编译、补丁、客户端回读与 UI。涉及新增强制能力时，先定义缺少能力或离线时的行为，避免静默丢失规则。ET 特有类型及[稀疏回读的默认值](../crates/layernet-easytier/src/advanced.rs)留在适配层，业务快照只表达可持久化意图。工作区内使用 `layernet_easytier::policy` 的 `validate_advanced`、`validate_network_options` 和 `impact` 做引擎校验与比较。这三个函数接替原来的两个 `validate` 方法和 `impact_from` 方法。
4. 前端从[引擎类型](../web/src/api/engine.ts)和[字段归属](../web/src/lib/engine/fields.ts)开始。节点及网络默认编辑器共用高级参数定义，路由接收、出口与代理保留独立入口。同步更新[默认值、继承、校验与变更展示](../web/src/lib/engine/)、[导入规则](../web/src/features/import/import-schema.ts)和 [OpenAPI](openapi.zh-CN.json)。用 `make unit-web CASE=config-contract` 和 `make unit-web CASE=policy-drafts` 核对字段与显式覆盖。仅增加字段不需要改工作区、会话或发布流程。
5. 独立验证官方客户端、Fork 客户端和混合组网。管理协议可用不能证明身份握手、数据面或中继兼容。确认上游和 Fork 的许可证与重新构建说明仍适用。

## 验证入口

| 变更 | 针对性验证 |
|---|---|
| 工作区与模块依赖 | `make test-architecture` 检查 Cargo 直接依赖、HTTP 与存储、会话访问、遥测版本判断，已包含在 `make test-server` |
| 资源、继承和编译 | `make unit-server CASE=mixed_policy_projections`、`make unit-server CASE=domain::` |
| 并发预览内存 | `make bench-preview` 对 5 个临时进程分别发起 16 个并发预览，检查影响范围、策略与版本，报告服务端峰值常驻内存中位数。相同构建和并发条件下比较。 |
| 会话、发布和旧回报 | `make unit-server CASE=control::`、`make unit-server CASE=reconcile::` |
| 管理接口、导入和恢复 | `make test-api` |
| 客户端协议和 Gateway | `make test-client`、`make test-gateway`、`make test-secure`、`make test-derp` |
| 采样与存储 | `make test-postgres`、`make test-samples-scale`、`make bench-storage` |
| 前端依赖与配置 | [模块依赖检查](../web/tests/architecture.mjs)、[配置契约](../web/tests/config-contract.mjs)、[请求契约](../web/tests/api-contract.mjs)均随 `make test-web` 执行 |
| 页面、会话和刷新 | `make unit-web CASE=session`、`make test-web`、`make test-browser` |

按[开发与分层验证](../deploy/dev/README.zh-CN.md)选择本次变更所需的用例。完整验收 `make test-all` 与 PostgreSQL、规模和存储基准分别执行。
