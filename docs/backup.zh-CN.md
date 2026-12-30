# SQLite 备份与恢复

[English](backup.md) · **简体中文**

## 自动备份

SQLite 默认每 24 小时备份，保留最近 30 份自动备份。在「系统 → 系统维护 → 自动备份」设置开关、间隔（6、12、24 小时或 7 天）和保留数量（7、14、30、60 份）。策略对整个控制面生效，随数据库一起恢复。PostgreSQL 继续使用[数据库端备份](../deploy/README.zh-CN.md#postgresql)。

控制面每分钟检查一次，从最近一份手动或自动备份的文件修改时间起算。没有备份时从首次创建策略的时间起算。启动或修改策略时检查到期情况，错过多个周期只补一次。失败记录到系统日志并触发备份告警，本次进程等待 30 分钟后重试。关闭计划保留已有文件，手动备份仍可用。

备份存放在数据库旁的 `<数据库文件名>.snapshots/` 目录中，目录权限为 `0700`，文件为 `0600`。自动备份名为 `auto-<UUID>.backup`，手动备份为 `<UUID>.backup`，Web 生成的恢复副本为 `<UUID>.restored`。新文件校验并发布后才轮换同类文件。手动备份和恢复副本各保留最近 30 份。不要把运行库放在轮换目录里，也不要修改快照的时间戳。

每份快照都是完整数据库，规划磁盘空间时还需预留下一份快照及恢复临时文件。**同盘备份无法应对磁盘损坏。** 定期从维护页下载备份，或将已完成的备份另存到其他主机。快照含网络密钥、节点私钥、配置和记录，未做整库加密，异地保存时请妥善保护并保护好管理员凭据。Web 端「生成恢复副本」只创建校验过的副本，不切换运行库。

## 离线恢复

使用生成备份时的 LayerNet 版本，先停止目标实例并隔离客户端接入。当前版本要求快照具备所需的表、字段和有效的策略，不自动转换旧格式。显式指定目标 `LAYERNET_DB` 即可，离线恢复不依赖管理员登录凭据。输入可以是本机或下载的备份，也可以是独立恢复副本。优先恢复到**新路径**，保留原库便于回退。

```sh
LAYERNET_DB=/data/recovered.db layernet-server restore /data/snapshot.backup
```

使用 Compose 时，下面的例子假定备份已保存到挂载目录 `./data/snapshot.backup`：

```sh
docker compose -f deploy/compose.yaml stop layernet
docker compose -f deploy/compose.yaml run --rm --no-deps -e LAYERNET_DB=/data/recovered.db layernet restore /data/snapshot.backup
```

恢复到新路径后，启动时将服务的 `LAYERNET_DB` 也改为该路径。若需继续使用已有数据库路径，可在停服后选择以下替换方式，Compose 镜像默认目标为 `/data/managed.db`。

```sh
docker compose -f deploy/compose.yaml run --rm --no-deps layernet restore /data/snapshot.backup --replace
```

命令在目标目录的临时文件中校验完整性、外键、运行模式、网络密钥格式和策略，并执行迁移和启动检查。目标已存在时必须显式传入 `--replace`。切换前先用硬链接保留同目录的 `before-restore-<UUID>.backup`，再原子替换。此文件不参与自动清理。原库正在运行、源或目标带有 WAL、SHM 或回滚日志时会拒绝恢复。不要手动删除日志或锁文件，先正常关闭数据库，无法确认时改用独立备份和新路径。文件系统需要支持硬链接及文件锁。

重启后先登录核对网络、节点、Gateway 地址、备份策略和配置版本，复查快照之后撤销或轮换的凭据，再开放节点接入。若需回退，停服并切回原库路径，或将保留的 `before-restore-<UUID>.backup` 作为恢复输入。恢复控制面不会撤销客户端已执行的变更。

## 独立脚本

也可使用仓库中的 [db_snapshot.py](../scripts/db_snapshot.py)。执行 `backup` 时源库可以处于运行中，`restore` 需要独立的备份文件。备份使用 SQLite backup API 包含 WAL 中已提交的数据，验证完整性和外键后才创建目标。两个命令都拒绝覆盖已存在的文件。目标目录需要可写并支持硬链接。

```sh
python3 -B scripts/db_snapshot.py backup .local/dev.db .local/snapshot.db
python3 -B scripts/db_snapshot.py restore .local/snapshot.db .local/rehearsal.db
```

已正常停服且 WAL 已合并时，如本机只读 SQLite 无法打开 WAL 模式主文件，可将上述备份命令的 `backup` 换为 `backup-offline`。该选项只用于无人访问且没有任何伴随文件的独立数据库。绝不能通过删除 WAL 或 SHM 文件来满足条件。运行中的数据库始终使用 `backup`，它不会回退到可能遗漏事务的静态读取。

恢复演练使用新数据库路径、独立回环端口与单独的管理员登录凭据。先验证登录、网络、节点、策略和配置版本，禁止在演练环境同时接管原客户端。

升级时记录原程序版本，保留升级前的数据库快照。发生问题时先停止更新进程，使用旧程序及恢复到新路径的备份。数据库回滚不会自动恢复客户端上已执行的改动。重新允许连接前核对差异，尤其要防止恢复旧快照后仍使用已撤销的接入凭据。
