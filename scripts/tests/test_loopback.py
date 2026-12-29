#!/usr/bin/env python3
"""Isolated ET data-plane test. No public peers, TUN, real services or existing state.

Phase one asks a temporary LayerNet control plane to generate and read back
three revisions on two official clients. Phase two replays *copies* offline.
Use an explicit TCP listener and peer pinned to the same temporary loopback
port, and ET's KCP stream adapter. A second service is a positive control
for routing during the deny phase.
"""

import contextlib
import http.client
import json
import os
from pathlib import Path
import re
import signal
import socket
import socketserver
import subprocess
import sys
import tempfile
import threading
import time
import uuid

sys.dont_write_bytecode = True
from . import test_session
from ..local_client import CLIENT, LOCAL, ROOT, isolated_command, client, env_for, management_port, stop
from .smoke import SERVER, check, wait
from .test_resources import choose_port, diagnostic, listening

HOST = "127.0.0.1"
IP_A, IP_B = "10.229.96.1", "10.229.96.2"
REQUEST = b"layernet-local-test\n"
PHASES = ("allow", "deny", "allow")


class Reply(socketserver.BaseRequestHandler):
    def handle(self):
        self.server.hits += 1
        self.request.settimeout(2)
        try:
            if self.request.recv(len(REQUEST), socket.MSG_WAITALL) == REQUEST:
                self.request.sendall(self.server.message)
        except OSError:
            pass


@contextlib.contextmanager
def test_service():
    with socketserver.TCPServer((HOST, 0), Reply) as server:
        server.message = b"LayerNet-" + os.urandom(16)
        server.hits = 0
        worker = threading.Thread(target=server.serve_forever, args=(0.1,), daemon=True)
        worker.start()
        try:
            yield server
        finally:
            server.shutdown()
            worker.join()


def generate(root, port, management, mappings, logs, source_port):
    env = dict(env_for(root), **test_session.credentials(root), LAYERNET_DB=str(root / "test.db"),
               LAYERNET_HTTP_ADDR=f"{HOST}:{port}", LAYERNET_ET_ADDR=f"{HOST}:{management}")
    headers = {}
    server = subprocess.Popen([str(SERVER)], cwd=ROOT, env=env, stdin=subprocess.DEVNULL,
                              stdout=logs, stderr=subprocess.STDOUT)

    def api(path="", method="GET", data=None):
        check(server.poll() is None, "测试控制面已退出")
        with contextlib.closing(http.client.HTTPConnection(HOST, port, timeout=5)) as conn:
            conn.request(method, "/api/v1/networks" + path,
                         json.dumps(data) if data is not None else None,
                         headers)
            response = conn.getresponse()
            check(200 <= response.status < 300, f"测试 API {method} 返回 {response.status}")
            return json.load(response)

    def ready():
        check(server.poll() is None, "测试控制面启动失败")
        banner = f"HTTP http://{HOST}:{port} · ET {HOST}:{management}".encode()
        if banner not in os.pread(logs.fileno(), 8192, 0):
            return False
        headers.update(test_session.login(env))
        result = api()
        check(result["mode"] == "managed" and result["management_addr"] == env["LAYERNET_ET_ADDR"]
              and not result["networks"], "测试需要独立、空的隔离数据库")
        return True

    try:
        wait("本机临时控制面", ready, 12)
        net = api("", "POST", dict(name="LoopbackOnly", cidr="10.229.96.0/24", mtu=1380))
        base = "/" + net["id"]
        a, b = [api(base + "/nodes", "POST", dict(name=name, ip=ip))
                for name, ip in (("Local-A", IP_A), ("Local-B", IP_B))]
        for entry in (a, b):
            check(management_port(entry["management_url"]) == management, "管理地址不匹配")
        policy = api(base + "/policy")
        test_session.isolate(policy)
        api(base + "/policy", "PUT", dict(revision=api()["networks"][0]["revision"], policy=policy))
        check(not policy["peers"], "测试网络不能含外部对端地址")
        aid, bid = a["node"]["id"], b["node"]["id"]
        # Only B receives the isolated KCP positive control. A keeps both inputs closed.
        policy.setdefault("overrides", {})[bid] = {"advanced": {"disable_kcp_input": False}}
        policy["services"] = [
            dict(id=str(uuid.uuid4()), name=name, enabled=True, node_id=aid,
                 bind_ip=HOST, bind_port=local, protocol="tcp", target_ip=IP_B, target_port=remote)
            for name, (local, remote) in zip(("Test", "Control"), mappings)
        ]
        rule_id = str(uuid.uuid4())
        # The wrapped transport carries the original TCP client's source
        # (the test harness on 127.0.0.1), not the virtual address of A.
        rule = dict(id=rule_id, name="Loopback", sources=[HOST], destinations=[IP_B],
                    protocols=["tcp"], ports=str(mappings[0][1]), enabled=True, action="allow")
        # Restrict both fixtures to the expected source. The later allow
        # covers *both* ports so a dropped flow proves first-match ordering.
        control_rule = dict(rule, id=str(uuid.uuid4()), name="Control",
                            ports=",".join(str(remote) for _, remote in mappings))
        policy["firewall"] = dict(default_action="deny", rules=[rule, control_rule])
        entry_ports = tuple(p for p, _ in mappings)
        with client(a["management_url"], root / "a", logs, tcp_ports=entry_ports) as pa, \
             client(b["management_url"], root / "b", logs) as pb:
            for index, action in enumerate(PHASES):
                rule["action"] = action
                # Only the bound client should hit the deny. A second connection
                # to the same service must fall through to the control rule.
                rule["source_ports"] = str(source_port) if action == "deny" else ""
                revision = api()["networks"][0]["revision"]
                api(base + "/policy", "PUT", dict(policy=policy, revision=revision))
                for index_in_pair, (port_pair, expected) in enumerate(
                        zip(mappings, (rule, control_rule))):
                    decision = api(base + "/check", "POST", dict(
                        source=HOST, source_port=source_port, destination=IP_B, protocol="tcp", port=port_pair[1]))
                    check(decision["rule_id"] == expected["id"] and
                          decision["action"] == expected["action"],
                          f"第 {index_in_pair + 1} 条服务预检与规则顺序不符")

                def applied():
                    check(pa.poll() is None and pb.poll() is None, "受管客户端提前退出")
                    rows = api()["networks"][0]["nodes"]
                    for row in rows:
                        if row["state"] == "error":
                            raise RuntimeError("回读失败 · " + row["error"])
                    return len(rows) == 2 and all(
                        n["online"] and n["state"] == "applied" and
                        n["revision"] == n["applied_revision"] and n["version"].startswith("2.7.2")
                        for n in rows)

                wait(f"双客户端配置回读 · {action}", applied)
                for side, node_id in (("a", aid), ("b", bid)):
                    text = (root / side / "config" / f"{node_id}.toml").read_text()
                    check(re.search(r"(?m)^no_tun\s*=\s*true\s*$", text), "拒绝启用 TUN")
                    check(re.search(r"(?m)^disable_quic_input\s*=\s*true\s*$", text),
                          "未关闭默认 QUIC 代理入站")
                    check(bool(re.search(r"(?m)^disable_kcp_input\s*=\s*true\s*$", text)) == (side == "a"),
                          "KCP 入站默认值或节点显式覆盖未生效")
                    check("://" not in text, "配置内已有传输地址，拒绝重放")
                    if side == "a":
                        check(all(f"{HOST}:{p}" in text and f"{IP_B}:{q}" in text
                                  for p, q in mappings), "转发配置没有落盘")
                    else:
                        check(rule_id in text and f"{HOST}/32" in text and IP_B in text,
                              "防火墙规则没有落盘")
                    # Keep the persisted ACL, forwarding table, identity and flags intact.
                    dest = root / f"{index}-{side}"
                    dest.mkdir(mode=0o700)
                    (dest / "network.toml").write_text(text)
    finally:
        stop(server)


@contextlib.contextmanager
def replay(work, inbound, outbound, rpc, mesh, role, log):
    # Exactly two inbound ports for A (plus its RPC); only B may connect
    # to the fixture services. Neither process can connect to LayerNet here.
    def permissions(ports, mode):
        out = []
        for number in ports:
            check(type(number) is int and 1024 <= number <= 65535, "无效的测试端口")
            if mode == "outbound":
                out.append(f'(allow network-outbound (remote tcp "localhost:{number}"))')
            else:
                out.append(f'(allow network-bind network-inbound (local tcp "localhost:{number}"))')
        return "\n".join(out)

    profile = f"""
        (version 1)
        (allow default)
        (deny network*)
        (deny mach-lookup (global-name "com.apple.dnssd.service")
                          (global-name "com.apple.mDNSResponder"))
        {permissions([rpc] + inbound, 'inbound')}
        {permissions(outbound, 'outbound')}
        (deny file-write*)
        (allow file-write* (subpath (param "CLIENT_STATE")) (literal "/dev/null"))
    """
    endpoint = f"tcp://{HOST}:{mesh}"
    # ET 2.7.2's default TCP forwarder acquires a local port lease by
    # binding 0.0.0.0:0. Keep that forbidden and use its KCP transport over
    # this same TCP tunnel. Neither process is allowed to open UDP sockets.
    transport = (["--listeners", endpoint] if role == "b" else
                 ["--no-listener", "--enable-kcp-proxy=true", "--peers", endpoint])
    # With one explicit --config-file, ET applies the transport flags
    # without changing any persisted TOML.
    cmd = [*isolated_command(work, profile),
           str(CLIENT), "--config-file", str(work / "network.toml"),
           "--state-dir", str(work), "--machine-id", str(uuid.uuid4()),
           "--rpc-portal", f"{HOST}:{rpc}", "--stun-servers=", "--stun-servers-v6=",
           "--tcp-stun-servers=", *transport]
    process = subprocess.Popen(cmd, cwd=work, env=env_for(work), stdin=subprocess.DEVNULL,
                               stdout=log, stderr=subprocess.STDOUT)
    try:
        yield process
    finally:
        stop(process)


def response(port, sock=None):
    try:
        with sock or socket.socket() as sock:
            sock.settimeout(1.5)
            sock.connect((HOST, port))
            sock.sendall(REQUEST)
            return sock.recv(25, socket.MSG_WAITALL)
    except (TimeoutError, socket.timeout, ConnectionResetError, BrokenPipeError):
        return None


def run(root, logs):
    with test_service() as main, test_service() as control, socket.socket() as bound:
        bound.bind((HOST, 0))
        ports = [main.server_address[1], control.server_address[1]]
        used = set(ports)

        def free():
            return choose_port(socket.SOCK_STREAM, used)

        entries = [free(), free()]
        generate(root, free(), free(), list(zip(entries, ports)), logs, bound.getsockname()[1])
        for index, action in enumerate(PHASES):
            mesh = free()
            with replay(root / f"{index}-b", [mesh], ports, free(), mesh, "b", logs) as pb, \
                 replay(root / f"{index}-a", entries, [mesh], free(), mesh, "a", logs) as pa:
                def healthy():
                    check(pa.poll() is None and pb.poll() is None, "回环客户端提前退出")
                    if not all(listening(socket.SOCK_STREAM, port) for port in entries + [mesh]):
                        return False
                    try:
                        return response(entries[1]) == control.message
                    except ConnectionRefusedError:
                        return False

                wait("回环 TCP 隧道 · KCP 对照服务已连通", healthy, 20)
                count = main.hits
                if action == "deny":
                    check(response(entries[0]) == main.message, "其他源端口也被误拒绝")
                    count = main.hits
                    result = response(entries[0], bound)
                    check(result in (None, b""), "拒绝规则未阻止测试服务响应")
                    check(healthy(), "对照服务中断，拒绝结果无效")
                    check(main.hits == count, "拒绝时仍有连接到达测试服务")
                    print("✓ 拒绝 · 指定源端口被阻止，其他源端口与对照服务仍正常", flush=True)
                else:
                    result = response(entries[0])
                    check(result == main.message and main.hits > count, "测试服务未返回预期响应")
                    print("✓ 允许 · 本机入口经 A → B 收到测试服务响应", flush=True)


if __name__ == "__main__":
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    signal.signal(signal.SIGHUP, signal.default_int_handler)
    os.umask(0o077)
    LOCAL.mkdir(exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="loopback-", dir=LOCAL) as path:
            with tempfile.TemporaryFile(dir=path) as log:
                try:
                    run(Path(path), log)
                except Exception:
                    print("脱敏诊断", diagnostic(log), file=sys.stderr)
                    raise
    except (OSError, RuntimeError, ValueError) as exc:
        sys.exit(str(exc))
