"""Isolated SQLite schedule, download and offline restore checks."""
import base64
from contextlib import closing
import os
from pathlib import Path
import sqlite3
import subprocess
import tempfile
import time
import uuid

from ..local_client import LOCAL, env_for
from . import test_session
from .test_control import SERVER, check, server


def wait_for(api, ready):
    deadline = time.monotonic() + 5
    while time.monotonic() < deadline:
        status = api("/maintenance")
        if ready(status):
            return status
        time.sleep(.05)
    raise RuntimeError("等待自动备份状态超时")


def run(work):
    db = work / "test.db"
    env = dict(env_for(work), **test_session.credentials(work), LAYERNET_DB=str(db),
               LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
    token = test_session.admin(env)
    endpoint = "/maintenance/backup-policy"
    with server(env) as api:
        api.login(token)
        api("/networks", "POST", dict(name="Original", cidr="10.40.50.0/24"), 201)
        info = api("/maintenance")
        root = Path(info["directory"])
        policy = info["schedule"]["policy"]
        check(policy == dict(revision=0, enabled=True, interval_hours=24, keep_count=30)
              and not info["files"] and info["schedule"]["next_at"] > time.time(), "初始备份计划异常")
        api(endpoint, "PUT", policy, 401, logged_in=False)
        api(endpoint, "PUT", dict(policy, interval_hours=1), 422)
        api(endpoint, "PUT", dict(policy, keep_count=0), 422)
        disabled = api(endpoint, "PUT", dict(policy, enabled=False, interval_hours=6, keep_count=7))
        api(endpoint, "PUT", policy, 409)
        item = api("/backups", "POST")["id"]
    manual = root / (item + ".backup")
    original = manual.read_bytes()
    past = time.time() - 8 * 3600
    os.utime(manual, (past, past))
    for i in range(7):
        old = root / ("auto-" + str(uuid.uuid4()) + ".backup")
        old.write_bytes(original)
        os.utime(old, (past + i, past + i))
    with server(env) as api:
        api.login(token)
        info = api("/maintenance")
        check(len(info["files"]) == 8 and info["schedule"]["next_at"] is None, "停用策略未保存")
        api(endpoint, "PUT", dict(disabled, enabled=True))
        info = wait_for(api, lambda data: data["schedule"]["last_at"] > past + 3600)
        current = info["files"][0]
        check(current["automatic"] and len(info["files"]) == 8 and manual.read_bytes() == original,
              "自动轮换数量错误或影响手动备份")
        check(info["schedule"]["next_at"] == current["at"] + 6 * 3600, "下次备份时间错误")
        auto = root / ("auto-" + current["id"] + ".backup")
        url = "/backups/" + current["id"]
        api(url + "/download", status=401, logged_in=False)
        with closing(api.connect(url + "/download")) as connection, connection.getresponse() as response:
            check(response.status == 200 and auto.name in response.getheader("Content-Disposition")
                  and response.read() == auto.read_bytes(), "下载内容错误")
        copy = api(url + "/restore", "POST")["id"]
        check((root / (copy + ".restored")).read_bytes() == auto.read_bytes(), "自动备份副本不一致")
        api("/networks", "POST", dict(name="Later", cidr="10.40.51.0/24"), 201)
    print("✓ 策略校验、并发版本、停用持久化、到期执行、独立轮换、下载授权与恢复副本")

    def restore(source, *args, error=None, **options):
        restore_env = {k: v for k, v in env.items() if k != "LAYERNET_ADMIN_TOKEN"}
        result = subprocess.run([str(SERVER), "restore", str(source), *args], env=dict(restore_env, **options),
                                cwd=work, capture_output=True, timeout=10)
        if error:
            check(result.returncode != 0 and error.encode() in result.stderr, "恢复应拒绝：" + error)
        else:
            check(result.returncode == 0, "离线恢复失败：" + result.stderr.decode()[:200])

    os.utime(auto, (past + 10, past + 10))
    with server(env) as api:
        api.login(token)
        wait_for(api, lambda data: data["schedule"]["last_at"] > past + 3600)
        restore(manual, "--replace", error="正在使用")
        check(len(api("/networks")["networks"]) == 2, "误改运行库")
    baseline = db.read_bytes()
    legacy = work / "legacy-cipher.backup"
    legacy.write_bytes(original)
    with closing(sqlite3.connect(legacy)) as conn:
        conn.execute("UPDATE networks SET network_secret=?", ("v1." + base64.b64encode(b"x" * 40).decode(),))
        conn.commit()
    restore(manual, error="目标已存在")
    restore(db, "--replace", error="不能覆盖备份本身")
    restore(legacy, "--replace", error="旧版加密")
    bad = work / "broken.backup"
    bad.write_bytes(original[:512])
    restore(bad, "--replace", error="快照校验失败")
    for path in (db, manual):
        log = Path(str(path) + "-wal")
        log.touch(exist_ok=False)
        restore(manual, "--replace", error="附属日志")
        log.rename(work / (path.name + "-saved"))
    check(db.read_bytes() == baseline and not list(work.glob("before-restore-*")), "失败修改了原库")
    restore(manual, LAYERNET_DB=str(work / "new.db"))
    restore(manual, "--replace")
    rollback, = work.glob("before-restore-*.backup")
    check(rollback.read_bytes() == baseline and manual.read_bytes() == original, "旧库或原快照被改写")
    check(not db.stat().st_mode & 0o077 and not list(work.glob(".restore-*")), "恢复权限或临时文件错误")
    with server(env) as api:
        api.login(token)
        check([n["name"] for n in api("/networks")["networks"]] == ["Original"], "恢复未生效")
        check(api("/maintenance")["schedule"]["policy"] == disabled, "未恢复原策略")
    print("✓ 重启补做，运行锁、旧密文拒绝、损坏快照、WAL 保护，无凭据离线恢复，旧库保留与登录核对")

    root.rename(work / "previous")
    root.touch()
    with closing(sqlite3.connect(db)) as conn:
        conn.execute("UPDATE backup_policy SET enabled=1, started_at=0")
        conn.commit()
    with server(env) as api:
        api.login(token)
        info = wait_for(api, lambda data: data["schedule"]["retry_at"])
        check(not info["schedule"]["readable"] and 1790 < info["schedule"]["retry_at"] - time.time() <= 1800,
              "备份目录失败未退避")
        api(endpoint, "PUT", dict(info["schedule"]["policy"], enabled=False))
        check(api("/maintenance")["schedule"]["retry_at"] is None, "无法在目录故障时停用")
    print("✓ 目录故障退避及维护页策略仍可用")


if __name__ == "__main__":
    os.umask(0o077)
    LOCAL.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="backup-", dir=LOCAL) as tmp:
        run(Path(tmp))
