"""Cross-image upgrade probes. Run only in the private loopback runner in upgrade.sh."""
from contextlib import ExitStack, closing
import hashlib
import http.client
import json
import os
from pathlib import Path
import socket
import sqlite3
import sys
import time
import uuid

from ..local_client import client
from . import test_session
from .smoke import check, wait
from .test_resources import listening

ROOT = Path("/tmp")
HOST = "127.0.0.1"
PORT = 18080
ENROLLMENTS = ROOT / "clients.json"
SNAPSHOT = ROOT / "snapshot.json"


def uid():
    return str(uuid.uuid4())


def ready():
    try:
        with closing(http.client.HTTPConnection(HOST, PORT, timeout=3)) as conn:
            conn.request("GET", "/readyz", headers={"X-LayerNet": "1"})
            status = conn.getresponse().status
            check(status in (204, 503), f"就绪检查 HTTP {status}")
            return status == 204
    except (OSError, http.client.HTTPException):
        return False


def login(backend):
    wait("控制面就绪", ready, 25)
    headers = test_session.login(dict(os.environ, LAYERNET_HTTP_ADDR=f"{HOST}:{PORT}"))

    def api(path, method="GET", data=None):
        with closing(http.client.HTTPConnection(HOST, PORT, timeout=6)) as conn:
            conn.request(method, "/api/v1" + path, json.dumps(data) if data is not None else None, headers)
            with conn.getresponse() as response:
                check(200 <= response.status < 300, f"{method} {path} HTTP {response.status}")
                body = response.read()
                return json.loads(body) if body else None

    check(api("/status")["sqlite"] == (backend == "sqlite"), "数据库后端与预期不符")
    return api


def seed(api):
    check(not api("/networks")["networks"], "测试库必须为空")
    api("/gateway", "PUT", dict(revision=0, enabled=True, relay_data=False, address="upgrade.test:22020"))
    net = api("/networks", "POST", dict(name="Upgrade", cidr="10.229.94.0/24", mtu=1380))
    base = "/networks/" + net["id"]
    enrollments = [api(base + "/nodes", "POST", dict(name=name)) for name in ("Alpha", "Beta")]
    a, b = [item["node"] for item in enrollments]
    policy = api(base + "/policy")
    test_session.isolate(policy)
    peer = "udp://127.0.0.1:21010"
    policy.update(peers=[peer], peer_owners={peer: b["id"]},
                  overrides={b["id"]: {"advanced": {"listener_urls": [peer]}}})
    policy["routes"].append(dict(id=uid(), name="LAN", node_id=a["id"], enabled=True,
                                 cidr="10.179.62.0/24"))
    policy["services"].append(dict(id=uid(), name="Web", node_id=a["id"], enabled=True, protocol="tcp",
                                   bind_ip=HOST, bind_port=18443, target_ip="10.179.62.7", target_port=443))
    policy["firewall"]["rules"].append(dict(id=uid(), name="Block", enabled=True, action="deny",
                                             sources=[b["ip"]], destinations=[a["ip"]], protocols=["tcp"], ports="22"))
    portal = uid()
    policy["vpn"].append(dict(id=portal, name="VPN", node_id=a["id"], enabled=True,
                              endpoint="127.0.0.1:51820", listen_port=51820))
    mobile = dict(id=uid(), name="Phone", ip="10.229.95.20", enabled=True, portal_id=portal)
    policy["vpn_networks"] = [dict(id=uid(), name="Mobile", cidr="10.229.95.0/24", enabled=True,
                                   portal_ids=[portal], clients=[mobile])]
    payload = dict(revision=api("/networks")["networks"][0]["revision"], policy=policy)
    api(base + "/preview", "POST", payload)
    api(base + "/policy", "PUT", payload)
    # Only these two tokens are issued. The same clients run through the replacement.
    ENROLLMENTS.write_text(json.dumps([item["token"] for item in enrollments]))


def clients():
    # local_client accepts only literal loopback destinations. The configured
    # test Gateway hostname also resolves to loopback within this namespace.
    with ExitStack() as stack:
        processes = [stack.enter_context(client(f"tcp://127.0.0.1:22020/{token}", ROOT / str(i)))
                     for i, token in enumerate(json.loads(ENROLLMENTS.read_text()))]
        while all(p.poll() is None for p in processes):
            time.sleep(.25)
        raise RuntimeError("ET 客户端提前退出")


def verify(api, upgraded):
    def network():
        rows = api("/networks")["networks"]
        check(len(rows) == 1, "原网络未保留")
        return rows[0]

    net = network()
    base = "/networks/" + net["id"]

    def synced(mtu):
        check(not (ROOT / "failed").exists(), "ET 客户端进程已退出")
        nodes = network()["nodes"]
        check(not any(n["state"] == "error" for n in nodes), "ET 节点回读错误")
        return len(nodes) == 2 and all(
            n["online"] and n["state"] == "applied" and n["revision"] == n["applied_revision"]
            and n["observed_ip"] == n["ip"] and n["observed_name"] == n["name"]
            and n["observed_mtu"] == mtu and n["version"].startswith("2.7.2") for n in nodes)

    wait("原 ET 双节点自动重连并回读" if upgraded else "旧版 ET 双节点首次同步", lambda: synced(1380))
    wait("隔离网内 ET 直连", lambda: api(base + "/telemetry")["summary"]["direct"] == 1)
    net = network()
    nodes = sorted(net["nodes"], key=lambda n: n["name"])
    a, b = nodes
    policy = api(base + "/policy")
    check(all(policy[k] for k in ("routes", "services", "vpn", "vpn_networks")), "资源缺失")
    check(policy["firewall"]["rules"], "防火墙规则缺失")
    config = (ROOT / "0" / "config" / (a["instance_id"] + ".toml")).read_text()
    check(all(value in config for value in (
        policy["routes"][0]["cidr"], policy["firewall"]["rules"][0]["id"],
        "127.0.0.1:18443", "0.0.0.0:51820",
    )), "客户端落盘配置缺少子网、规则、转发或 VPN 入口")
    check(listening(socket.SOCK_STREAM, 18443), "端口转发未监听")
    decision = api(base + "/check", "POST", dict(source=b["ip"], destination=a["ip"],
                                                 protocol="tcp", source_port=51000, port=22))
    check(decision["action"] == "deny" and decision["rule_id"] == policy["firewall"]["rules"][0]["id"],
          "防火墙决策错误")
    device = policy["vpn_networks"][0]["clients"][0]["id"]
    profile = api(f"{base}/vpn/{device}/profile", "POST", {})["config"]
    check("PrivateKey" in profile and "10.229.95.20/32" in profile, "VPN 配置不完整")
    snapshot = {
        "网络": {k: net[k] for k in ("id", "name", "cidr", "mtu", "revision")},
        "节点": [{k: n[k] for k in ("id", "instance_id", "name", "ip", "revision", "mtu_override")} for n in nodes],
        "策略": policy, "Gateway": api("/gateway")["settings"], "版本历史": api(base + "/history"),
        "VPN 配置": hashlib.sha256(profile.encode()).hexdigest(),
    }
    check(snapshot["Gateway"]["enabled"] and snapshot["版本历史"]["versions"], "Gateway 或版本历史缺失")
    if not upgraded:
        SNAPSHOT.write_text(json.dumps(snapshot))
        return

    previous = json.loads(SNAPSHOT.read_text())
    for key, value in snapshot.items():
        check(previous[key] == value, key + "升级前后不一致")
    print("✓ 网络、节点身份、完整策略、Gateway、版本历史、VPN 配置保持一致")
    path = base + "/link-history?source=" + a["id"] + "&target=" + b["id"] + "&range=1h"
    wait("新版链路历史可读取实际样本", lambda: api(path)["points"])
    api(base, "PATCH", dict(revision=net["revision"], mtu=1360))
    wait("升级后发布新 MTU，两个客户端均回读新值", lambda: synced(1360))


def schema():
    # Both controllers are stopped whenever this read-only check runs.
    with closing(sqlite3.connect("file:/data/managed.db?mode=ro", uri=True)) as db:
        check(db.execute("PRAGMA integrity_check").fetchall() == [("ok",)], "SQLite 完整性检查失败")
        check(not db.execute("PRAGMA foreign_key_check").fetchall(), "SQLite 外键检查失败")
        print(db.execute("SELECT max(version) FROM _sqlx_migrations WHERE success").fetchone()[0])


if __name__ == "__main__":
    os.umask(0o077)
    check(Path("/.dockerenv").is_file() and {name for _, name in socket.if_nameindex()} == {"lo"}
          and not Path("/dev/net/tun").exists(), "仅允许在无 TUN 且仅有回环接口的测试容器运行")
    action = sys.argv[1]
    if action == "clients":
        try:
            clients()
        finally:
            (ROOT / "failed").touch()
    elif action == "schema":
        schema()
    elif action == "seed":
        seed(login(sys.argv[2]))
    elif action in ("before", "after"):
        verify(login(sys.argv[2]), action == "after")
    else:
        sys.exit("未知升级测试阶段")
