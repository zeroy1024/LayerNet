#!/usr/bin/env python3
"""Official ET resource round trips. No TUN, peering or packets to service targets."""

import copy
import errno
import http.client
import json
import os
from pathlib import Path
import re
import signal
import socket
import subprocess
import sys
import tempfile
import uuid

sys.dont_write_bytecode = True
from . import test_session
from ..local_client import LOCAL, ROOT, client, env_for, management_port, stop
from .smoke import SERVER, check, wait


def choose_port(kind, used):
    while True:
        with socket.socket(socket.AF_INET, kind) as sock:
            sock.bind(("127.0.0.1", 0))
            number = sock.getsockname()[1]
            if number not in used:
                used.add(number)
                return number


def listening(kind, number):
    # Only inspect whether the assigned local address is bound. Do not send traffic.
    with socket.socket(socket.AF_INET, kind) as probe:
        try:
            probe.bind(("127.0.0.1", number))
            return False
        except OSError as exc:
            if exc.errno != errno.EADDRINUSE:
                raise
            return True


def diagnostic(log):
    # ET logs can contain connection URLs and credentials. Expose known error
    # signatures only, never the original text, TOML or VPN profile.
    content = os.pread(log.fileno(), 2**20, 0).lower()
    known = ("sandbox-exec:", "operation not permitted", "address already in use",
             "failed to bind", "already exists", "permission denied", "wireguard",
             "vpn portal", "failed to start", "parse error", "heartbeat failed",
             "connection refused", "timed out", "panic", "invalid config", "invalid key",
             "port forward", "acl", "no such file", "invalid argument", "not supported")
    return ", ".join(f"{item} × {content.count(item.encode())}"
                     for item in known if item.encode() in content) or "无已知错误特征"


def run(directory, server_log, et_log):
    used = set()
    http_port = choose_port(socket.SOCK_STREAM, used)
    et_port = choose_port(socket.SOCK_STREAM, used)
    tcp = choose_port(socket.SOCK_STREAM, used)
    udp = choose_port(socket.SOCK_DGRAM, used)
    wg = choose_port(socket.SOCK_DGRAM, used)
    env = dict(env_for(directory), **test_session.credentials(directory), LAYERNET_DB=str(directory / "resources.db"),
               LAYERNET_HTTP_ADDR=f"127.0.0.1:{http_port}", LAYERNET_ET_ADDR=f"127.0.0.1:{et_port}")
    headers = {}
    server = subprocess.Popen([str(SERVER)], cwd=ROOT, env=env,
                              stdout=server_log, stderr=subprocess.STDOUT)

    def api(path, method="GET", data=None, must_reject=False):
        check(server.poll() is None, f"LayerNet 退出 ({server.returncode})")
        conn = http.client.HTTPConnection("127.0.0.1", http_port, timeout=5)
        try:
            conn.request(method, "/api/v1/networks" + path,
                         json.dumps(data) if data is not None else None,
                         headers)
            result = conn.getresponse()
            if must_reject:
                check(400 <= result.status < 500, f"{method} {path} 应拒绝，实际 {result.status}")
                return
            body = json.load(result)
            if not 200 <= result.status < 300:
                reason = body.get("error", "无错误说明")
                raise RuntimeError(f"{method} {path} HTTP {result.status} · {reason}")
            return body
        finally:
            conn.close()

    def ready():
        check(server.poll() is None, f"无法启动 LayerNet ({server.returncode})")
        if env["LAYERNET_HTTP_ADDR"].encode() not in os.pread(server_log.fileno(), 8192, 0):
            return False
        headers.update(test_session.login(env))
        data = api("")
        check(data["management_addr"] == env["LAYERNET_ET_ADDR"]
              and not data["networks"], "需要独立、空的托管数据库")
        return True

    def network():
        return api("")["networks"][0]

    def verify(label, expected, removed=()):
        def compare():
            check(process.poll() is None, f"ET 退出 ({process.returncode})")
            n = network()["nodes"][0]
            last.update(state=n["state"], revision=n["revision"], applied=n["applied_revision"])
            if n["state"] == "error":
                raise RuntimeError(f"{label} · {n['error']}")
            if n["state"] != "applied" or n["revision"] != n["applied_revision"]:
                return False
            check(n["online"] and n["version"].startswith("2.7.2"), "客户端未在线或版本不匹配")
            configs = list((work / "config").glob("*.toml"))
            if len(configs) != 1:
                return False
            config = configs[0].read_text()
            check(re.search(r"(?m)^no_tun\s*=\s*true\s*$", config), "客户端未启用隔离设置")
            last.update(missing=[key for key in expected if markers[key] not in config],
                        unexpected=[key for key in removed if markers[key] in config])
            if last["missing"] or last["unexpected"]:
                return False
            for key, kind, number in sockets:
                if key in expected or key in removed:
                    if listening(kind, number) != (key in expected):
                        last["socket_pending"] = key
                        return False
            return True

        last.clear()
        wait(label, compare)

    def publish(label, expected, removed=()):
        data = {"revision": network()["revision"], "policy": policy}
        preview = api(base + "/preview", "POST", data)
        check(isinstance(preview["affected"], list), "预览缺少影响范围")
        api(base + "/policy", "PUT", data)
        verify(label, expected, removed)

    work = directory / "client"
    route = "10.179.62.0/24"
    target = "10.179.62.7"
    user = "10.229.95.20"
    def make_id():
        return str(uuid.uuid4())

    inbound, forward, mobile = make_id(), make_id(), make_id()
    markers = {"route": route, "tcp": f"127.0.0.1:{tcp}", "udp": f"127.0.0.1:{udp}",
               "source_ports": "50000-52000",
               "vpn": f"0.0.0.0:{wg}", "mobile": mobile, "inbound": inbound, "forward": forward}
    sockets = (("tcp", socket.SOCK_STREAM, tcp), ("udp", socket.SOCK_DGRAM, udp),
               ("vpn", socket.SOCK_DGRAM, wg))
    last = {}
    try:
        wait("临时托管控制面", ready, timeout=12)
        created = api("", "POST", {"name": "LocalResources", "cidr": "10.229.94.0/24", "mtu": 1380})
        base = "/" + created["id"]
        node = api(base + "/nodes", "POST", {"name": "Lab-Gateway"})
        check(management_port(node["management_url"]) == et_port, "管理端口不匹配")
        node_id = node["node"]["id"]
        node_ip = node["node"]["ip"]
        policy = api(base + "/policy")
        test_session.isolate(policy)
        api(base + "/policy", "PUT", dict(revision=network()["revision"], policy=policy))
        initial = copy.deepcopy(policy)
        with client(node["management_url"], work, et_log, tcp_ports=(tcp,), udp_ports=(udp, wg)) as process:
            verify("官方 ET 接入 · 测试端口尚未占用", [], markers)
            policy["routes"].append(dict(id=make_id(), name="Lab-Subnet", cidr=route,
                                         node_id=node_id, enabled=True))
            publish("首次发布子网代理", ["route"])
            for name, port in (("tcp", tcp), ("udp", udp)):
                policy["services"].append(dict(id=make_id(), name="Lab-" + name,
                    node_id=node_id, protocol=name, bind_ip="127.0.0.1", bind_port=port,
                    target_ip=target, target_port=8443, enabled=True))
            active = ["route", "tcp", "udp"]
            publish("回环 TCP 与 UDP 服务均已绑定", active)
            for rule, dest, port in ((inbound, node_ip, 22), (forward, target, 8443)):
                policy["firewall"]["rules"].append(dict(id=rule, name=f"Lab-{port}", enabled=True,
                    sources=["10.229.94.2"], destinations=[dest], protocols=["tcp"],
                    source_ports=markers["source_ports"], ports=str(port), action="allow"))
            policy["firewall"]["default_action"] = "deny"
            active += ["inbound", "forward", "source_ports"]
            publish("Inbound 和 Forward 两条规则已回读", active)
            for dest, port, match in ((node_ip, 22, inbound), (target, 8443, forward), (target, 443, None)):
                result = api(base + "/check", "POST", dict(source="10.229.94.2", destination=dest,
                                                           protocol="tcp", source_port=51000, port=port))
                check(result["rule_id"] == match and result["action"] == ("allow" if match else "deny"),
                      "策略推演与预期不符")
            portal = make_id()
            policy["vpn"].append(dict(id=portal, name="Lab-VPN", node_id=node_id,
                listen_port=wg, endpoint=f"127.0.0.1:{wg}", enabled=True))
            device = dict(id=mobile, name="Lab-Phone", portal_id=portal, ip=user, enabled=True)
            policy["vpn_networks"] = [dict(id=make_id(), name="Mobile", cidr="10.229.95.0/24",
                                            enabled=True, portal_ids=[portal], clients=[device])]
            host = "10.179.63.7/32"
            policy["routes"].append(dict(id=make_id(), name="Lab-Host", cidr=host,
                                         node_id=node_id, enabled=True))
            active += ["vpn", "mobile"]
            publish("启用容器 WireGuard 入口及客户端", active)
            profile = f"{base}/vpn/{mobile}/profile"
            stats = api(base + "/telemetry")
            check("[Interface]" not in json.dumps(stats), "指标中出现 VPN 配置")
            config = api(profile, "POST", {})["config"]
            check("PrivateKey" in config and f"{user}/32" in config and f"127.0.0.1:{wg}" in config,
                  "WireGuard 配置缺少地址、私钥或正确端点")
            entries = next(line for line in config.splitlines() if line.startswith("AllowedIPs = "))
            check(host in entries.removeprefix("AllowedIPs = ").split(", "), "缺少单主机代理的 /32 路由")
            print("✓ 显式获取 WireGuard 配置，保留单主机 /32 路由 · 不打印密钥", flush=True)
            device["allowed_ips"] = [target + "/32"]
            publish("限制单个客户端的 VPN 路由", active)
            scoped = api(profile, "POST", {})["config"]
            entries = re.findall(r"(?mi)^[ \t]*AllowedIPs[ \t]*=[ \t]*(.+)$", scoped)
            check([entry.strip() for entry in entries] == [target + "/32"],
                  "WireGuard AllowedIPs 必须仅含指定的单个 /32，不能附带整网或默认路由")
            invalid = copy.deepcopy(policy)
            invalid["routes"][0]["enabled"] = False
            api(base + "/preview", "POST", {"revision": network()["revision"], "policy": invalid},
                must_reject=True)
            print("✓ AllowedIPs 仅含代理子网内指定的 /32，拒绝停用仍被引用的路由", flush=True)
            device["allowed_ips"] = []
            device["enabled"] = False
            publish("撤销单个 VPN 客户端，入口保留", active[:-1], ["mobile"])
            api(profile, "POST", {}, must_reject=True)
            policy["vpn"][0]["enabled"] = False
            policy["vpn_networks"][0]["enabled"] = False
            publish("停用 VPN 入口并释放 UDP 端口", active[:-2], ["vpn", "mobile"])
            policy["firewall"] = copy.deepcopy(initial["firewall"])
            publish("清除防火墙策略", active[:3], active[3:])
            for item in policy["routes"]:
                item["enabled"] = False
            for item in policy["services"]:
                item["enabled"] = False
            publish("停用全部路由和服务，端口释放", [], markers)
            policy = initial
            publish("清空资源并重新回读", [], markers)
            check(api(base + "/policy") == initial, "清空后策略与初始状态不一致")
    except Exception:
        print("诊断（仅本次测试的状态与字段）", last, file=sys.stderr)
        print("客户端日志特征", diagnostic(et_log), file=sys.stderr)
        print("控制面日志特征", diagnostic(server_log), file=sys.stderr)
        raise
    finally:
        stop(server)


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    signal.signal(signal.SIGHUP, signal.default_int_handler)
    LOCAL.mkdir(exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="resources-", dir=LOCAL) as directory:
            with tempfile.TemporaryFile(dir=directory) as log, tempfile.TemporaryFile(dir=directory) as client_log:
                run(Path(directory), log, client_log)
    except (OSError, RuntimeError, ValueError) as exc:
        sys.exit(str(exc))
