#!/usr/bin/env python3
"""An empty official client must stay empty, even after staged network edits."""
import os
import secrets
import signal
import sys
import tempfile
import time
from pathlib import Path
from uuid import uuid4

sys.dont_write_bytecode = True
from .. import stage_et
from ..local_client import LOCAL, client, env_for, management_port
from . import test_session
from .smoke import check, wait
from .test_control import server


def run(work):
    name = "observe-only"
    instance = str(uuid4())
    source = [dict(instance_id=instance, hostname=name, virtual_ipv4="10.245.11.2",
                   network_name=str(uuid4()), network_secret=secrets.token_hex(32))]
    payload, _ = stage_et.prepare(source, "Staged")
    path = work / "staged.db"
    stage_et.stage(payload, path)
    env = dict(env_for(work), **test_session.credentials(work), LAYERNET_DB=str(path),
               LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
    with server(env) as api:
        api.login(test_session.admin(env))
        data = api("/networks")
        net = data["networks"][0]
        node = net["nodes"][0]
        check(node["observing"] and node["instance_id"] == instance, "未保留观察状态和原实例")
        base = "/networks/" + net["id"]
        member = base + "/nodes/" + node["id"]
        entry = api(member + "/rotate", "POST", dict(revision=net["revision"]))
        url = entry["management_url"]
        check("127.0.0.1:" + str(management_port(url)) == data["management_addr"], "拒绝外部入口")
        root = work / "observer"
        with client(url, root) as process:
            def confirmed():
                check(process.poll() is None, "ET 提前退出")
                check(not list((root / "config").glob("*.toml")), "观察期不应创建任何托管实例")
                current = api("/networks")["networks"][0]["nodes"][0]
                return current["online"] and current["observing"] and current["applied_revision"] is None and (
                    current.get("error") or "").startswith("仅观察 · 未发现原实例")

            wait("暂存身份首次接入，空客户端不启动实例", confirmed)
            rev = api("/networks")["networks"][0]["revision"]
            api(member + "/activate", "POST", dict(revision=rev, instance_id=instance,
                                                     confirm_name="wrong-name"), 422)
            updated = api(base, "PATCH", dict(revision=rev, mtu=1370))
            check(updated["nodes"][0]["observing"], "更新网络误解锁了节点")
            wait("更新目标配置后仍处于观察状态", confirmed)
            time.sleep(1.8)
            check(confirmed(), "后续心跳误触发下发")
            print("✓ 管理员核对单节点前没有写入客户端，未执行正式接管")


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    LOCAL.mkdir(exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="observe-", dir=LOCAL) as directory:
            run(Path(directory))
    except (RuntimeError, ValueError, OSError) as exc:
        sys.exit(str(exc))
