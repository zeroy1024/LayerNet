# LayerNet 工作约定

日常开发使用项目根目录的 Makefile。先看 `make help`，具体环境见 [开发说明](deploy/dev/README.md)。沟通用简体中文，保持已有的业务逻辑、校验与隔离边界。

## Commit messages

- Write the subject, body, and trailers in English only. Use plain ASCII punctuation. Keep a blank line between the subject and any body or trailers.
- Use `type(scope): summary` with a concise, imperative summary. Choose a lowercase module name such as `nodes`, `routing`, `firewall`, `vpn`, `topology`, `settings`, `gateway`, `storage`, or `docker`. For cross-module changes, use `web`, `server`, or omit the scope.
- Allowed types are `feat`, `fix`, `refactor`, `perf`, `style`, `docs`, `test`, `build`, `ci`, `chore`, and `revert`. Use `style` for formatting only.
- Use `chore(release): release v0.1.2` for a release, substituting the actual version. Mark breaking changes with `!` before the colon, as in `feat(api)!: require a network revision`. Explain the migration in English.
- Apply the same rules to merge and revert messages. Keep published history intact. See [commit checks](deploy/dev/README.md#提交信息).

## 按用户本次意图执行

| 请求 | 默认处理 |
|---|---|
| 咨询、评估、审查 | 只读，不启动服务或测试 |
| 编写代码、修改功能 | 用 `make status` 检查当前工作区，需要时 `make dev`。复用已有开发服务，只做和本次变更直接相关的最小验证 |
| 查看效果、启动预览 | `make preview` 复用或启动开发服务，再接入八个 ET 客户端。返回本机地址和节点状态，保持运行 |
| 看演示流量、子网或 VPN | 按需使用 `make traffic`、`make preview-lan`、`make preview-vpn`。完整演示拓扑用 `make preview-all` |
| 明确要求单项验证 | 只运行指定用例或对应专项，如 `make test-vpn`。泛称“测试一下”按当前改动选择最小范围 |
| 明确要求完整验收 | 仅为本次请求执行一次 `make test-all` |
| 提交、本地合并、切换分支 | 不触发完整验收，也不代表授权推送 |
| 已授权普通推送 | 执行 `make check-push`，不触发完整验收。推送 main 或更新 PR 后由 GitHub CI 异步检查 |
| 已授权发布 v* 标签 | 先确认目标提交的 main CI 通过。推送标签时在轻量检查后执行一次 `make test-all` |

推送检查失败则停止。启用了项目 pre-push 时交给钩子执行，不提前重复运行。未启用时按[推送前验收](deploy/dev/README.md#推送前验收)手动执行相同检查。

**测试指令只对本次请求有效。** 只有用户明确要求后续持续执行时才延续，不能从历史对话、之前的验收或改动规模推断长期要求。修复失败项优先定向复验，不循环重跑整套。下一次实际推送仍需要验证待推送版本。测试不授予推送、部署或公网操作权限。

## 开发与验证边界

- 代码、依赖、构建、浏览器自动化和 ET 联调都在容器中运行。宿主机保留编辑、Git、Make 和 Docker。已有目标能处理的工作直接用 Make，不另起一套本机进程。
- 文案和文档通常只核对内容。样式优先看热更新后的相关区域。逻辑改动优先 `make unit-web CASE=文件名` 或 `make unit-server CASE=测试名`。静态检查、整个模块回归、浏览器套件和真实组网专项均非每轮必做项。
- 开发和预览不构建 Release，不运行验收脚本、通信矩阵、专项或全量回归。预览只确认服务可用和节点接入，不能据此宣称数据面通过验收。
- 不自动重置数据库、重新导入同名网络、轮换密钥、清空卷、停止其他工作区或修改已运行的现网节点。仅用户明确要求重置本工作区且知晓影响时可使用 `make reset CONFIRM=reset`。
- 所有环境强制管理员登录。HTTP 默认监听本机（Docker 镜像内监听 `0.0.0.0:18080` 并由端口映射控制暴露范围）。ET 管理与 Gateway 复用一个 TCP 端口，二进制默认回环。非回环监听需要显式配置，签发前在「系统 → Gateway」填写接入地址。保留强制传输加密、独立节点凭据和机器绑定。只使用开发专属身份和隔离网络。无 TUN 用例通过临时网络策略限制，禁止增加免登录的测试分支。不要把管理员凭据、接入地址、WireGuard 配置或原始敏感日志写入对话和提交。
- 提交前简要说明本次修改、实际验证及影响判断的未验证项。不要把环境就绪、单项通过或过去的结果称为完整验收通过。

## 功能归属与导航

- 每项配置由一个功能模块负责编辑。节点管理节点本身的配置、身份和生命周期。路由、服务、防火墙、VPN 由各自页面管理，不在节点设置或操作菜单复制入口。
- 跨模块跳转应指向当前对象的实际关联资源，或完成当前任务所必需的前置步骤。带上网络和对象标识，落地后筛选或标出目标。无关联时隐藏区块，表格中的零值和未知值只显示文本。
- 配置来源、独立配置计数和筛选以当前表单可管理的字段为准。改动时分别检查无关联和有关联的对象，具体规则见 [界面设计](web/DESIGN.md#页面层级)。

## 信息层级与辅助文案

- 新增或修改页面、抽屉、弹窗和表单时遵循[界面文案规范](web/DESIGN.md#信息层级与辅助文案)。标题优先展示对象和数量，正文保留当前值、状态和可执行操作。删除复述标题、按钮和点击方式的说明。
- 统计口径、工作原理和继承规则合并到最近的标题或字段右侧。复用 `Header` 的 `help`、`HelpTip` 或 `HelpLabel`，每处最多一个图标。`note` 用于动态摘要或限制。字段保留标签关联和 `aria-describedby`。
- 静态填写规则、格式、取值范围、分隔符与留空行为放进字段说明。实际错误、权限、阻塞原因、风险、待发布变更与影响范围就近显示。涉及变更的提醒在恢复原值后收起。
- 排查文案时同时检查列表、详情、新建和编辑表单，覆盖 `FieldDescription`、普通段落和按条件渲染的提示。拆开混合文案，保留动态数据、空状态和必要的下一步操作。
- 说明支持悬停、键盘聚焦和触屏轻触。点击图标不得关闭当前提示、改变字段或触发行操作。按本次改动范围核对交互，沿用上文测试触发规则。
