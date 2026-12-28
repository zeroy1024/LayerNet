"""Append the acceptance steps after this helper and pipe once to python3 -B -."""

from ipaddress import IPv4Address
import json
import os
import re
import subprocess
import uuid


def _live_docker(*args, payload=b""):
    try:
        result = subprocess.run(
            ["docker", "--host", "unix:///var/run/docker.sock", *args],
            input=payload, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
            env={"PATH": os.environ.get("PATH", os.defpath)}, timeout=15)
    except (OSError, subprocess.TimeoutExpired):
        raise RuntimeError("测试容器操作不可用或超时") from None
    if result.returncode:
        raise RuntimeError("测试容器命令失败，退出码 %d" % result.returncode)
    return result.stdout


def _container_exec():
    """Pin the local test container by ID before accessing any of its files."""
    run = os.environ.get("RUN", "")
    if not re.fullmatch(r"ln-live-[0-9a-f]{12}", run):
        raise ValueError("无效的 RUN")
    fmt = '{{.Id}} {{.Name}} {{index .Config.Labels "org.layernet.run"}} {{.State.Running}}'
    meta = _live_docker("container", "inspect", "--format", fmt, run).decode().split()
    if meta[1:] != ["/" + run, run, "true"] or not re.fullmatch("[0-9a-f]{64}", meta[0]):
        raise RuntimeError("运行标签、容器名称或运行状态不符")
    return ("exec", "-i", meta[0])


def check_local_ipv4(ip, mtu):
    """Independently check Linux local delivery and the single LiveLab TUN."""
    if not re.fullmatch(r"10\.247\.92\.[0-9]{1,3}", ip) or int(IPv4Address(ip)) % 256 in (0, 255):
        raise ValueError("不是 LiveLab 节点地址")
    cmd = _container_exec()
    table = _live_docker(*cmd, "cat", "/proc/net/fib_trie").decode()
    local = set(re.findall(r"\|-- (10\.247\.92\.\d+)\s+/32 host LOCAL\b", table))
    observed = _live_docker(*cmd, "sh", "-ec",
                            'set -- /sys/class/net/*/tun_flags; test "$#" = 1; '
                            'test -f "$1"; cat "${1%/*}/mtu"').decode().strip()
    if local != {ip} or observed != str(mtu - 28):
        raise RuntimeError(f"Linux 实际本地地址 {sorted(local)}，TUN MTU {observed}，期望 {ip} / {mtu - 28}")
    return {"local_ipv4": ip, "tun_mtu": int(observed)}


class LiveControl:
    """One login against this run's controller. Creation returns private enrollments."""

    names = ("Atlas", "Nova", "Container")

    def __init__(self):
        self._exec = _container_exec()
        self._cookie = None
        token = _live_docker(*self._exec, "cat", "/tmp/ln/admin").strip()
        if not re.fullmatch(rb"[!-~]{32,256}", token):
            raise RuntimeError("测试管理员凭据格式错误")
        self.api("/login", "POST", {"token": token.decode("ascii")})
        if not self._cookie:
            raise RuntimeError("未建立测试管理会话")

    def api(self, path, method="GET", data=None, expected=200):
        if not re.fullmatch(r"/[A-Za-z0-9_/-]+", path) or method not in ("GET", "POST", "PUT", "PATCH", "DELETE"):
            raise ValueError("仅支持本机管理 API")
        # curl's config comes through docker-exec stdin. Never put cookies,
        # JSON payloads, or the administrator credential in an argument.
        options = []
        if self._cookie:
            options.append('header = "Cookie: ln_sid=' + self._cookie + '"')
        if data is not None:
            options.append("data-binary = " + json.dumps(json.dumps(data, allow_nan=False)))
        response = _live_docker(
            *self._exec, "curl", "-q", "--silent", "--noproxy", "*", "--proto", "=http",
            "--max-time", "10", "--include", "--request", method, "--config", "-",
            "--header", "X-LayerNet: 1", "--header", "Content-Type: application/json",
            "--header", "Expect:", "--url", "http://127.0.0.1:18080/api/v1" + path,
            payload=("\n".join(options) + "\n").encode("ascii"))
        headers, sep, body = response.partition(b"\r\n\r\n")
        status = re.match(rb"HTTP/\d\.\d (\d{3})\b", headers)
        if not sep or not status:
            raise RuntimeError("测试控制面返回无效的 HTTP 响应")
        code = int(status[1])
        if code not in ((expected,) if isinstance(expected, int) else expected):
            raise RuntimeError(f"控制面 {method} 请求返回 HTTP {code}")
        if path == "/login" and code == 200:
            match = re.search(rb"(?im)^set-cookie:\s*ln_sid=([a-f0-9]{64});", headers)
            self._cookie = match[1].decode("ascii") if match else None
        if not body:
            return None
        if path == "/metrics" and code == 200:
            return body.decode("utf-8")
        try:
            return json.loads(body)
        except ValueError:
            raise RuntimeError("测试控制面 JSON 无效") from None

    def logout(self):
        if self._cookie:
            self.api("/logout", "POST", {})
            self._cookie = None

    def status(self):
        return self.api("/status")

    def create(self, bootstrap_peer, listen_port):
        peer = re.fullmatch(r"tcp://([0-9.]+):([1-9][0-9]{0,4})", bootstrap_peer)
        if not peer or int(peer[2]) > 65535 or type(listen_port) is not int or not 1 <= listen_port <= 65535:
            raise ValueError("对端地址或监听端口无效")
        host = IPv4Address(peer[1])
        if host.is_unspecified or host.is_multicast or host.is_loopback or host.is_reserved:
            raise ValueError("对端地址应为临时节点的单播 IPv4")
        inventory = self.api("/networks")
        if inventory["mode"] != "managed" or inventory["networks"]:
            raise RuntimeError("仅允许在本轮空白托管控制面创建网络")
        nodes = [dict(id=str(uuid.uuid4()), name=name, ip=f"10.247.92.{i}",
                      mtu_override=1300 if name == "Nova" else None)
                 for i, name in enumerate(self.names, 1)]
        policy = dict(defaults=dict(relay=False, tcp_punch=False, udp_punch=False,
                                    latency_first=False, magic_dns=False),
                      overrides={nodes[0]["id"]: {"relay": True}}, peers=[bootstrap_peer],
                      peer_owners={bootstrap_peer:nodes[0]["id"]},
                      listen_port=listen_port, routes=[], services=[], vpn=[],
                      firewall=dict(default_action="allow", rules=[]))
        draft = dict(name="LiveLab", cidr="10.247.92.0/24", mtu=1380, nodes=nodes, policy=policy)
        self.api("/import/preview", "POST", draft)
        return self.api("/import", "POST", draft)

    def network(self):
        inventory = self.api("/networks")
        nets = inventory["networks"]
        if (inventory["mode"] != "managed" or len(nets) != 1 or nets[0]["name"] != "LiveLab"
                or nets[0]["cidr"] != "10.247.92.0/24"):
            raise RuntimeError("未找到唯一的本轮 LiveLab 网络")
        return nets[0]

    def report(self):
        """Only verify the ET control protocol. Run check_local_ipv4 on each host too."""
        rows = self.network()["nodes"]
        if len(rows) != 3 or {n["name"] for n in rows} != set(self.names):
            raise RuntimeError("测试节点清单不匹配")
        result = {}
        for n in rows:
            ok = (n["online"] and n["state"] == "applied"
                  and n["applied_revision"] == n["revision"]
                  and n["observed_ip"] == n["ip"] and n["observed_name"] == n["name"]
                  and n["observed_mtu"] == n["effective_mtu"]
                  and (n["version"] or "").startswith("2.7.2"))
            result[n["name"]] = dict(verified=ok, online=n["online"], state=n["state"],
                                     revision=n["revision"], applied_revision=n["applied_revision"],
                                     ip=n["observed_ip"], mtu=n["observed_mtu"], version=n["version"])
        return result
