#!/usr/bin/env python3
"""Run eight isolated official clients. All names and addresses come from the demo."""
from contextlib import ExitStack
import argparse
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time

sys.dont_write_bytecode = True
from . import test_session
from ..local_client import ROOT, LOCAL, client, env_for, management_port
from .smoke import wait, check
from .test_control import server


def lab(directory, keep, release=False, review=False):
    env = dict(env_for(directory), **test_session.credentials(directory), LAYERNET_DB=str(directory / "lab.db"),
               LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
    draft = json.loads((ROOT / "web/src/example.json").read_text())
    test_session.isolate(draft["policy"])
    binary = ROOT / "target" / ("release" if release else "debug") / "layernet-server"
    with server(env, binary=binary) as api, ExitStack() as stack:
        api.login(test_session.admin(env))
        initial = api("/networks")
        check(initial["mode"] == "managed" and not initial["networks"], "要求全新的空测试库")
        api("/import/preview", "POST", draft)
        created = api("/import", "POST", draft)
        nw = created["network"]
        path = "/networks/" + nw["id"]
        processes = []
        for enrollment in created["enrollments"]:
            url = enrollment["management_url"]
            check("127.0.0.1:" + str(management_port(url)) == initial["management_addr"], "拒绝连接其他端口")
            process = stack.enter_context(client(url, directory / enrollment["node"]["id"]))
            processes.append(process)

        def current():
            return api("/networks")["networks"][0]

        def verified():
            check(all(p.poll() is None for p in processes), "一个隔离客户端已退出")
            nodes = current()["nodes"]
            for n in nodes:
                if n["state"] == "error":
                    raise RuntimeError(n["name"] + " · " + n["error"])
            return len(nodes) == 8 and all(
                n["online"] and n["version"].startswith("2.7.2") and n["state"] == "applied"
                and n["revision"] == n["applied_revision"] and n["ip"] == n["observed_ip"]
                and n["effective_mtu"] == n["observed_mtu"] for n in nodes
            )

        wait("8 个独立 ET 进程连接并回读，包括 Nova 和 Orion 的独立配置", verified)
        policy = api(path + "/policy")
        for route in policy["routes"]:
            route["enabled"] = True
        change = dict(revision=nw["revision"], policy=policy)
        preview = api(path + "/preview", "POST", change)
        check(len(preview["affected"]) == 3, "5 条路由只应影响 3 台测试网关")
        api(path + "/policy", "PUT", change)
        wait("5 条代理子网分别在 3 个测试节点上回读", verified)
        for route in policy["routes"]:
            node = route["node_id"]
            contents = (directory / node / "config" / (node + ".toml")).read_text()
            check(route["cidr"] in contents, "代理子网没有正确落盘")
        baseline = current()
        api(path, "PATCH", dict(revision=baseline["revision"], mtu=1360))
        wait("7 个节点跟随默认值，Nova 保持 1300", verified)
        after = current()
        check([n["name"] for n in after["nodes"] if n["observed_mtu"] == 1300] == ["Nova"],
              "Nova 的覆盖配置未保留")
        check(sum(n["observed_mtu"] == 1360 for n in after["nodes"]) == 7, "默认值没有同步")
        restore = path + "/history/" + str(baseline["revision"])
        check(len(api(restore)["preview"]["affected"]) == 7, "回退预览受影响节点有误")
        api(restore + "/restore", "POST", {"revision": after["revision"]})
        wait("从历史快照恢复 1380，8 个节点均完成回读", verified)
        check(current()["mtu"] == 1380 and current()["revision"] > after["revision"], "未创建恢复版本")
        stats = api(path + "/telemetry")["nodes"]
        check(len(stats) == 8 and all(n["stats"] and n["online"] for n in stats), "遥测不完整")
        print("✓ 8 个客户端上报运行信息，测试为无 TUN 容器，不建立跨主机连接", flush=True)
        if review:
            subprocess.run(["node", "web/tests/design-review.mjs", f"http://127.0.0.1:{api.port}"],
                           cwd=ROOT, input=test_session.admin(env).encode("ascii"), check=True)
        elif keep:
            token_file = directory / "admin.token"
            with token_file.open("x", encoding="ascii") as stream:
                os.fchmod(stream.fileno(), 0o600)
                stream.write(test_session.admin(env) + "\n")
            print(f"临时凭据文件 {token_file}", flush=True)
            print(f"控制台 http://127.0.0.1:{api.port} · Ctrl+C 结束并清理临时库", flush=True)
            while api.process.poll() is None and all(p.poll() is None for p in processes):
                time.sleep(1)
            raise RuntimeError("本次控制面或客户端进程已退出")


if __name__ == "__main__":
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    task = parser.add_mutually_exclusive_group()
    task.add_argument("--keep-open", action="store_true")
    task.add_argument("--review", action="store_true")
    parser.add_argument("--release", action="store_true", help="运行已构建的发布版")
    args = parser.parse_args()
    LOCAL.mkdir(exist_ok=True)
    signal.signal(signal.SIGHUP, signal.default_int_handler)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    try:
        with tempfile.TemporaryDirectory(prefix="lab-", dir=LOCAL) as work:
            lab(Path(work), args.keep_open, args.release, args.review)
    except KeyboardInterrupt:
        print("已停止临时控制面和本次测试节点")
    except (OSError, ValueError, RuntimeError) as error:
        sys.exit(str(error))
