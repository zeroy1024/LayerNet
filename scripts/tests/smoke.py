#!/usr/bin/env python3
"""Exercise real ET RPC, readback and reconnects on isolated loopback ports."""

import argparse
import http.client
import json
import os
import re
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.dont_write_bytecode = True
from . import test_session
from ..local_client import LOCAL, ROOT, available_port, client, env_for, management_port, stop

SERVER = ROOT / "target/debug/layernet-server"


def check(condition, message):
    if not condition:
        raise RuntimeError(message)


def wait(label, condition, timeout=35):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if condition():
            print("✓", label, flush=True)
            return
        time.sleep(0.2)
    raise RuntimeError(f"等待超时 · {label}")


def run(directory, keep_open):
    http_port = available_port()
    et_port = available_port()
    while et_port == http_port:
        et_port = available_port()
    server_env = dict(env_for(directory), LAYERNET_HTTP_ADDR=f"127.0.0.1:{http_port}",
                      LAYERNET_ET_ADDR=f"127.0.0.1:{et_port}", LAYERNET_DB=str(directory / "smoke.db"))

    server_env.update(test_session.credentials(directory))
    headers = {}

    def request(path="", method="GET", data=None, expected_error=None):
        check(server is not None and server.poll() is None, "临时控制面已退出")
        conn = http.client.HTTPConnection("127.0.0.1", http_port, timeout=5)
        try:
            conn.request(method, "/api/v1/networks" + path, json.dumps(data) if data else None,
                         headers)
            result = conn.getresponse()
            body = json.load(result)
            if expected_error:
                check(result.status == expected_error, f"{method} 预期 {expected_error}，实际 {result.status}")
            else:
                check(200 <= result.status < 300, f"HTTP {result.status}: {body.get('error')}")
            return body
        finally:
            conn.close()

    def start():
        nonlocal server
        offset = os.fstat(server_log.fileno()).st_size
        banner = f"HTTP http://127.0.0.1:{http_port} · ET 127.0.0.1:{et_port}".encode()
        server = subprocess.Popen([str(SERVER)], cwd=ROOT, env=server_env,
                                  stdout=server_log, stderr=subprocess.STDOUT)

        def ready():
            check(server.poll() is None, f"LayerNet 提前退出 ({server.returncode})")
            if banner not in os.pread(server_log.fileno(), 8192, offset):
                return False
            try:
                headers.update(test_session.login(server_env))
                return request()["management_addr"] == server_env["LAYERNET_ET_ADDR"]
            except ConnectionRefusedError:
                return False

        wait("本机临时 LayerNet 可用", ready, 12)

    def network():
        return request()["networks"][0]

    def node():
        return network()["nodes"][0]

    def change_default(mtu):
        request(npath, "PATCH", {"revision": network()["revision"], "mtu": mtu})

    def override(mtu):
        state = network()
        request(nodepath, "PATCH", {"revision": state["nodes"][0]["revision"],
                                     "network_revision": state["revision"], "mtu_override": mtu})

    def applied(mtu, reason):
        def verified():
            check(process.poll() is None, f"ET 客户端提前退出 ({process.returncode})")
            current = node()
            if current["state"] == "error":
                raise RuntimeError(f"客户端配置失败 · {current['error']}")
            if not current["online"] or current["state"] != "applied":
                return False
            if not (current["revision"] == current["applied_revision"] and
                    current["observed_name"] == current["name"] and
                    current["observed_ip"] == current["ip"] == ip and
                    current["observed_mtu"] == current["effective_mtu"] == mtu):
                return False
            check("2.7.2" in current["version"], "不是 2.7.2 官方客户端")
            # Independent evidence from the client's own persisted file, not just the API.
            files = list((work / "config").glob("*.toml"))
            if len(files) != 1:
                return False
            config = files[0].read_text()
            return (re.search(rf"(?m)^mtu\s*=\s*{mtu}\s*$", config)
                    and re.search(r"(?m)^no_tun\s*=\s*true\s*$", config)
                    and ip in config and current["name"] in config)

        wait(f"{reason} · 回读 {ip} · MTU {mtu} · ET 本地配置一致", verified)

    server = None
    server_log = tempfile.TemporaryFile(dir=directory)
    try:
        start()
        check(not request()["networks"], "临时数据库应为空")
        n = request("", "POST", {"name": "Loopback", "cidr": "10.229.67.0/24", "mtu": 1380})
        npath = "/" + n["id"]
        policy = request(npath + "/policy")
        test_session.isolate(policy)
        request(npath + "/policy", "PUT", dict(revision=n["revision"], policy=policy))
        request(npath + "/nodes", "POST", {"name": "bad-ip", "ip": "10.229.67.255"}, 422)
        add = request(npath + "/nodes", "POST", {"name": "Lab-01"})
        url = add["management_url"]
        check(management_port(url) == et_port, "管理端口不是本次临时监听端口")
        nodepath = npath + "/nodes/" + add["node"]["id"]
        ip = add["node"]["ip"]
        request(npath + "/nodes", "POST", {"name": "duplicate-ip", "ip": ip}, 422)
        request(npath + "/nodes", "POST", {"name": "lab-01"}, 409)
        check(len(network()["nodes"]) == 1, "无效输入不应分配地址或创建节点")
        check(add["token"] not in json.dumps(request()), "获取网络时泄露管理凭据")
        work = directory / "official"
        wrong = url[:-1] + ("b" if url[-1] != "b" else "a")
        with client(wrong, work) as process:
            def denied():
                check(process.poll() is None, f"ET 客户端提前退出 ({process.returncode})")
                check(not node()["online"], "错误凭据被允许上线")
                return "ET 管理心跳拒绝接入".encode() in os.pread(server_log.fileno(), 1048576, 0)

            wait("错误凭据被管理 RPC 拒绝", denied, 15)
            check(not list((work / "config").glob("*.toml")), "错误凭据收到配置")

        with client(url, work) as process:
            applied(1380, "初次接入")
            request(nodepath, "PATCH", {"name": "Lab-02", "revision": node()["revision"],
                                       "network_revision": network()["revision"], "mtu_override": None})
            applied(1380, "PatchConfig 热更新主机名")
            old_revision = node()["revision"]
            override(1300)
            applied(1300, "节点覆盖")
            previous_net = network()["revision"]
            request(nodepath, "PATCH", {"revision": old_revision, "mtu_override": 1290,
                                         "network_revision": previous_net}, 409)
            change_default(1360)
            applied(1300, "修改网络默认值保留节点覆盖")
            request(nodepath, "PATCH", {"revision": node()["revision"], "mtu_override": None,
                                         "network_revision": previous_net}, 409)
            print("✓ 拒绝过期的节点及网络配置预览", flush=True)
            override(None)
            applied(1360, "清除覆盖，恢复继承")

        wait("客户端下线", lambda: not node()["online"])
        change_default(1330)
        change_default(1340)
        check(node()["applied_revision"] != node()["revision"], "离线节点被错误标记为已生效")
        with client(url, work) as process:
            applied(1340, "重连后同步最新配置")
            stop(server)
            start()
            change_default(1370)
            applied(1370, "控制面重启后重新接管并发布")
            peer = request(npath + "/nodes", "POST", {"name": "Lab-03", "mtu_override": 1300})
            check(management_port(peer["management_url"]) == et_port, "管理端口不匹配")
            check(peer["node"]["ip"] != ip, "重复分配了节点地址")
            with client(peer["management_url"], directory / "second") as second:
                def pair_ready():
                    check(second.poll() is None, "第二个客户端退出")
                    return all(n["state"] == "applied" and n["version"].startswith("2.7.2")
                               and n["applied_revision"] == n["revision"]
                               and n["observed_mtu"] == n["effective_mtu"]
                               and n["observed_name"] == n["name"] for n in network()["nodes"])

                wait("两个独立官方客户端同时接入", pair_ready)
                before = network()["nodes"][1]["revision"]
                change_default(1380)
                applied(1380, "网络默认 MTU 变更")
                wait("双节点发布完成", pair_ready)
                other = network()["nodes"][1]
                check(other["observed_mtu"] == 1300 and other["revision"] == before,
                      "网络发布影响了有独立覆盖的节点")
                check(add["token"].encode() not in os.pread(server_log.fileno(), 1048576, 0),
                      "服务日志包含凭据")
                print("✓ 独立覆盖节点保持 1300，配置版本不变", flush=True)
                if keep_open:
                    print(f"临时控制台 http://127.0.0.1:{http_port} · Ctrl+C 结束并清理测试数据", flush=True)
                    while all(p.poll() is None for p in (server, process, second)):
                        time.sleep(1)
                    raise RuntimeError("临时控制面或客户端已退出")
            policy = request(npath + "/policy")
            policy["network_options"] = {"credentials": {node()["id"]: {
                "expiry_unix": int(time.time()) + 3600, "allow_relay": False, "reusable": True}}}
            request(npath + "/policy", "PUT", dict(revision=network()["revision"], policy=policy))
            applied(1380, "切换到临时凭证")

        wait("凭证节点离线", lambda: not node()["online"])
        saved = next((work / "config").glob("*.toml"))
        before = saved.read_bytes()
        rotated = request(nodepath + "/rotate", "POST", {"revision": network()["revision"]})
        stop(server)
        start()
        check(saved.read_bytes() == before, "离线轮换不应改动客户端文件")
        with client(rotated["management_url"], work) as process:
            applied(1380, "保留原实例的凭证节点在离线轮换和控制面重启后完成回读")
            check(saved.read_bytes() != before, "凭证节点未更新客户端配置")
            with sqlite3.connect(f"file:{directory}/smoke.db?mode=ro", uri=True) as db:
                check(db.execute("SELECT retired_grant_public IS NULL FROM nodes WHERE id=?",
                                 (node()["id"],)).fetchone() == (1,), "成功回读后应清除旧凭证公钥")
    finally:
        if server is not None:
            stop(server)
        server_log.close()


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--keep-open", action="store_true", help="测试通过后保留两个客户端供本机操作")
    args = parser.parse_args()
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    signal.signal(signal.SIGHUP, signal.default_int_handler)
    os.umask(0o077)
    LOCAL.mkdir(exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="smoke-", dir=LOCAL) as path:
            run(Path(path), args.keep_open)
    except KeyboardInterrupt:
        print("已停止临时控制台及本次测试客户端")
    except (OSError, RuntimeError, ValueError) as exc:
        sys.exit(str(exc))
