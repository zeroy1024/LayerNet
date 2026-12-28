#!/usr/bin/env python3
"""SQLite online backup and non-destructive restore for LayerNet."""

import argparse
from contextlib import closing
from pathlib import Path
import os
import sqlite3
import sys
import tempfile
import time


def check(conn):
    conn.execute("PRAGMA trusted_schema=OFF")
    # Match LayerNet specifically. In particular, never use an ET Web DB here.
    conn.execute("SELECT network_secret, cidr, revision FROM networks LIMIT 0")
    conn.execute("SELECT token_digest, network_id, revision FROM nodes LIMIT 0")
    if conn.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise ValueError("SQLite 完整性校验失败")
    if conn.execute("PRAGMA foreign_key_check").fetchone():
        raise ValueError("数据库外键校验失败")


def has_sidecars(path):
    return any(os.path.lexists(str(path) + suffix) for suffix in ("-wal", "-shm", "-journal"))


def snapshot(action, source, destination):
    if action not in ("backup", "backup-offline", "restore"):
        raise ValueError("无效快照操作")
    source = source.resolve(strict=True)
    if not source.is_file():
        raise ValueError("源路径不是数据库文件")
    if os.path.lexists(destination) or has_sidecars(destination):
        raise FileExistsError
    # Never silently retry a live backup as an immutable read: that can
    # discard the newest transactions if SQLite hasn't checkpointed the WAL.
    offline = action != "backup"
    if offline and has_sidecars(source):
        raise ValueError("离线操作只接受没有 WAL、SHM 或回滚日志的独立快照")
    before = source.stat()
    options = "?mode=ro&immutable=1" if offline else "?mode=ro"
    deadline = time.monotonic() + 60

    def progress(status, remaining, total):
        if time.monotonic() > deadline:
            raise TimeoutError

    # Write and validate on the same filesystem. Publish once with link(2)
    # so races with another writer cannot replace an existing destination.
    with tempfile.TemporaryDirectory(dir=destination.parent, prefix=".snapshot-") as staging:
        staged = Path(staging) / "snapshot"
        with closing(sqlite3.connect(source.as_uri() + options, uri=True)) as src:
            src.execute("PRAGMA query_only=ON")
            src.execute("PRAGMA trusted_schema=OFF")
            with closing(sqlite3.connect(staged)) as dst:
                src.backup(dst, pages=256, progress=progress, sleep=0.1)
                dst.execute("PRAGMA journal_mode=DELETE")
                check(dst)
                counts = [dst.execute(f"SELECT count(*) FROM {table}").fetchone()[0]
                          for table in ("networks", "nodes")]
        staged.chmod(0o600)
        if offline:
            after = source.stat()
            if (has_sidecars(source) or not os.path.samestat(before, after)
                    or before.st_size != after.st_size or before.st_mtime_ns != after.st_mtime_ns):
                raise ValueError("源文件在离线处理期间变化，未发布快照")
        if has_sidecars(destination):
            raise FileExistsError
        os.link(staged, destination)
        return counts


if __name__ == "__main__":
    os.umask(0o077)
    cli = argparse.ArgumentParser(description="LayerNet 一致性备份与恢复，始终写入新文件")
    cli.add_argument("action", choices=("backup", "backup-offline", "restore"),
                     help="backup 用于运行中的库，backup-offline 仅用于停服且 WAL 已合并的库")
    cli.add_argument("source", type=Path)
    cli.add_argument("destination", type=Path)
    args = cli.parse_args()
    try:
        networks, nodes = snapshot(args.action, args.source, args.destination)
        print(f"新文件通过完整性与外键校验 · 网络 {networks} · 节点 {nodes} · 请按密钥材料保管")
    except FileExistsError:
        sys.exit("目标路径或 SQLite 伴随文件已存在，未覆盖")
    except TimeoutError:
        sys.exit("备份超时，请检查源数据库占用情况")
    except ValueError as exc:
        sys.exit(str(exc))
    except (OSError, sqlite3.Error):
        sys.exit("操作失败，请检查授权、路径及 SQLite 版本，源文件须为 LayerNet 数据库")
