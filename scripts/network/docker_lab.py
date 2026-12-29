#!/usr/bin/env python3
"""End-to-end LayerNet acceptance in disposable local Linux network namespaces."""
import argparse
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from datetime import datetime, timezone
import io
import ipaddress
import json
import os
import signal
import subprocess
import sys
import tarfile
import time
import uuid

sys.dont_write_bytecode = True
from build_docker_lab import ROOT, WORK, TAG, docker_env
from nat_stun import LAB as NAT_WAN

RUN = "ln-" + uuid.uuid4().hex[:10]
LABEL = "org.layernet.run=" + RUN
FIX = "/tmp/docker_fixture.py"
PROBE = "/tmp/docker_probe.py"
WG = "/tmp/docker_wg.py"
CONTROL = "control"
LOCAL = "127.0.0.1"
LAN = ipaddress.ip_network("10.236.219.0/24")
CTRL_IP = str(LAN[2])
CHECKS = []


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def passed(message):
    print("✓", message, flush=True)
    CHECKS.append(message)


def uid():
    return str(uuid.uuid4())


def wait(label, fn, timeout=35):
    end = time.monotonic() + timeout
    while True:
        value = fn()
        if value:
            return value
        if time.monotonic() >= end:
            raise RuntimeError("等待超时 · " + label)
        time.sleep(.45)


def parallel(fn, items):
    with ThreadPoolExecutor(max_workers=4) as pool:
        return list(pool.map(fn, items))


class Docker:
    def __init__(self):
        self.env = docker_env()
        self.containers = {}
        tag = os.environ.get("LAYERNET_LAB_IMAGE", TAG)
        self.image = self.call("image", "inspect", "--format",
                               '{{.Id}} {{.Architecture}} {{index .Config.Labels "org.layernet.lab"}}', tag)
        digest, arch, label = self.image.split()
        check(arch == "arm64" and label == "et272", "请先构建专用 ARM64 测试镜像")
        self.image = digest
        buf = io.BytesIO()
        with tarfile.open(fileobj=buf, mode="w") as tar:
            for name in (FIX, PROBE, WG):
                program = ROOT / "scripts" / "network" / name.split("/")[-1]
                check(not program.is_symlink(), "测试脚本不能是符号链接")
                tar.add(program, arcname=program.name, recursive=False)
        self.files = buf.getvalue()

    def cli(self, *args, data=None, timeout=25):
        return subprocess.run(["docker", *args], cwd=ROOT, env=self.env, input=data,
                              capture_output=True, timeout=timeout)

    def call(self, *args, data=None):
        r = self.cli(*args, data=data)
        if r.returncode:
            message = r.stderr.decode(errors="replace")[:260] if args[0] != "exec" else "容器命令失败"
            raise RuntimeError("Docker " + args[0] + " · " + message)
        return r.stdout.decode().strip()

    def network(self, name, cidr):
        token = self.call("network", "create", "--internal", "--driver", "bridge",
                          "--label", LABEL, "--subnet", str(cidr), RUN + "-" + name)
        status = self.call("network", "inspect", "--format", "{{.Internal}} {{.Driver}}", token)
        check(status == "true bridge", "测试网未隔离")
        return token

    def launch(self, name, network, addr, *, tun=False, wg=False, hosts=(), router=False):
        options = ["--network", network, "--ip", addr, "--dns", LOCAL, "--read-only",
                   "--tmpfs", "/tmp:rw,nosuid,nodev,noexec,size=64m,mode=1777",
                   "--cap-drop", "ALL", "--pids-limit", "128", "--log-driver", "none",
                   "--security-opt", "no-new-privileges:true", "--init", "--label", LABEL,
                   "--name", RUN + "-" + name.lower()]
        for host, ip in hosts:
            check(ipaddress.ip_address(ip) in NAT_WAN, "DNS 替代地址必须位于隔离 NAT 实验网")
            options += ["--add-host", f"{host}:{ip}"]
        if router:
            options += ["--sysctl", "net.ipv4.ip_forward=1"]
        if tun or wg or router:
            options += ["--cap-add", "NET_ADMIN"]
        if tun:
            options += ["--device", "/dev/net/tun:/dev/net/tun:rw"]
        cid = self.call("run", "--pull", "never", "-d", "--rm", *options, self.image)
        self.containers[name] = cid
        self.call("exec", "-i", cid, "tar", "-C", "/tmp", "-xf", "-",
                  "--no-same-owner", data=self.files)
        self.isolated(name)
        return cid

    def isolated(self, name):
        check(not self.call("exec", self.containers[name], "ip", "-4", "route", "show", "default"),
              name + " 不应存在默认路由")

    def execute(self, name, *args, data=None, detached=False, accept=(0,)):
        opts = ["-d"] if detached else (["-i"] if data is not None else [])
        r = self.cli("exec", *opts, self.containers[name], "python3", "-B", *map(str, args), data=data)
        if r.returncode not in accept:
            # Never echo stdout from management APIs or full ET logs.
            err = r.stderr.decode(errors="replace").strip().splitlines()
            safe = err[-1][:140] if err and args[0] in (PROBE, WG) else "exit " + str(r.returncode)
            raise RuntimeError(f"{name} {args[1]} · {safe}")
        return r.returncode, r.stdout.decode().strip()

    def start(self, name, *args):
        self.execute(name, *args, detached=True)

    def count(self, name, protocol):
        return json.loads(self.execute(name, PROBE, "count")[1])[protocol]

    def exchange(self, src, ip, dst, protocol="tcp", *, mapped=False, timeout=1.8):
        port = (39401 if mapped else 38401) + int(protocol == "udp")
        return self.execute(src, PROBE, "check", protocol, ip, port, dst, timeout,
                            accept=(0, 2))[0] == 0

    def allow(self, src, ip, dst, protocol="tcp", *, mapped=False, budget=20):
        wait(f"{src} → {dst} {protocol} {ip}", lambda: self.exchange(
            src, ip, dst, protocol, mapped=mapped), budget)

    def deny(self, src, ip, dst, protocol="tcp", *, mapped=False):
        before = self.count(dst, protocol)
        check(not self.exchange(src, ip, dst, protocol, mapped=mapped),
              f"{src} → {dst} {protocol} 不应可达")
        check(self.count(dst, protocol) == before, f"{dst} 仍收到了应阻止的请求")

    def clean(self):
        # Only resources with this random run label are eligible, even after interrupted startup.
        names = self.call("ps", "-aq", "--no-trunc", "--filter", "label=" + LABEL).split()
        if names:
            self.call("stop", "--time", "2", *names)
        for net in self.call("network", "ls", "-q", "--no-trunc", "--filter", "label="+LABEL).split():
            self.call("network", "rm", net)
        for cmd in (["ps", "-aq"], ["network", "ls", "-q"]):
            check(not self.call(*cmd, "--filter", "label=" + LABEL), "本次 Docker 资源未清理")
        passed("本次测试容器和隔离网络已全部退出并回收")


@contextmanager
def environment():
    docker = Docker()
    print("本机 ARM64 验收 ·", RUN, docker.image[:19], flush=True)
    try:
        yield docker
    finally:
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, signal.SIG_IGN)
        docker.clean()


class Lab:
    def __init__(self, docker):
        self.d = docker
        self.draft = json.loads((ROOT / "web/src/example.json").read_text())
        self.nodes = {n["name"]: n for n in self.draft["nodes"]}
        self.hosts = {name: str(LAN[i]) for i, name in enumerate(self.nodes, 10)}
        self.policy = self.draft["policy"]
        self.subnets = []
        self.base = ""
        check(len(self.nodes) == 8 and len(self.policy["routes"]) == 5 and not
              any(self.policy[key] for key in ("peers", "services", "vpn")), "只支持八节点演练草稿")

    def api(self, path, method="GET", data=None, expected=(200, 201, 204), starting=False):
        req = json.dumps(dict(method=method, path=path, data=data)).encode()
        code, text = self.d.execute(CONTROL, FIX, "api", data=req, accept=(0, 1) if starting else (0,))
        if code:
            return None
        status, body = json.loads(text)
        if status not in expected:
            reason = body.get("error", "") if isinstance(body, dict) else ""
            raise RuntimeError(f"{method} {path} HTTP {status} {reason}")
        return body

    def configure_gateway(self, address, enabled=True, relay_data=False):
        revision = self.api("/gateway")["settings"]["revision"]
        return self.api("/gateway", "PUT", dict(revision=revision, address=address,
                                                enabled=enabled, relay_data=relay_data))

    def current(self):
        return self.api("/networks")["networks"][0]

    def versions(self):
        net = self.current()
        return net["revision"], {n["id"]: n["revision"] for n in net["nodes"]}

    def check_bootstrap(self, versions):
        policy = self.api(self.base + "/policy")
        check(policy["peers"] == self.policy["peers"] and
              (policy.get("peer_owners") or {}) == (self.policy.get("peer_owners") or {}), "手动对端配置发生变化")
        check(self.versions() == versions, "连接期间网络或节点版本发生变化")

    def connectors(self, name):
        # Independently read the official client's runtime connector manager.
        # Its saved peer_urls would not reveal additions made via PatchConfig.
        raw = self.d.call("exec", self.d.containers[name], "easytier-cli", "-o", "json", "connector", "list")
        entries = json.loads(raw)
        urls = {c["url"]["url"] for c in entries}
        check(len(urls) == len(entries), name + " 有重复的运行时连接器")
        return urls

    def tun_indices(self, addresses):
        def read(name):
            links = json.loads(self.d.call("exec", self.d.containers[name], "ip", "-j", "-4", "addr"))
            matches = [link["ifindex"] for link in links if "POINTOPOINT" in link["flags"] and
                       any(a["local"] == addresses[name] for a in link["addr_info"])]
            check(len(matches) == 1, name + " 的虚拟接口不存在或不唯一")
            return name, matches[0]
        return dict(parallel(read, addresses))

    def verify_gateway(self):
        names = {node["id"]: name for name, node in self.nodes.items()}
        grants = self.policy.get("network_options", {}).get("credentials", {})

        def ready():
            entries = self.api(self.base + "/telemetry")["nodes"]
            return len(entries) == len(names) and all(
                n["online"] and n["stats"] and
                n["stats"].get("gateway") == (None if n["id"] in grants else "connected")
                for n in entries)

        wait("八台客户端 Gateway 状态与身份一致", ready, 45)
        def runtime(name):
            member = self.nodes[name]["id"]
            expected = {url for url in self.policy["peers"] if self.policy.get("peer_owners", {}).get(url) != member}
            if member not in grants:
                expected.add(f"tcp://{CTRL_IP}:22020#layernet-{member}")
            check(self.connectors(name) == expected, name + " 应只收到 Gateway 和指定的手动对端")
        parallel(runtime, self.nodes)

    def use_manual_peer(self, name):
        url = f"tcp://{self.hosts[name]}:11010"
        self.policy.update(peers=[url], peer_owners={url: self.nodes[name]["id"]})

    def synced(self):
        entries = self.current()["nodes"]
        for n in entries:
            if n["state"] == "error":
                raise RuntimeError(n["name"] + " · " + n["error"])
        return len(entries) == 8 and all(
            n["online"] and n["state"] == "applied" and n["revision"] == n["applied_revision"]
            and n["version"].startswith("2.7.2") and n["observed_mtu"] == n["effective_mtu"]
            and n["observed_ip"] == self.nodes[n["name"]]["ip"] for n in entries)

    def verify(self):
        try:
            wait("8 个客户端回读", self.synced, 48)
        except RuntimeError:
            for n in self.current()["nodes"]:
                if n["state"] != "applied":
                    print(n["name"], n["state"], self.d.execute(n["name"], FIX, "diagnose",
                                                            accept=(0, 1))[1], flush=True)
            raise

    def publish(self):
        change = dict(revision=self.current()["revision"], policy=self.policy)
        preview = self.api(self.base + "/preview", "POST", change)
        self.api(self.base + "/policy", "PUT", change)
        self.verify()
        return preview["affected"]

    def start_controller(self):
        self.d.call("exec", "-d", "-e", f"LAYERNET_ET_ADDR={CTRL_IP}:22020",
                    self.d.containers[CONTROL], "python3", "-B", FIX, "controller")

    def setup(self, *, preview_admin=None):
        d = self.d
        self.bridge = d.network("underlay", LAN)
        d.launch(CONTROL, self.bridge, CTRL_IP)
        if preview_admin is not None:
            d.execute(CONTROL, "-c",
                      "import os,sys;os.umask(0o077);open('/tmp/admin','xb').write(sys.stdin.buffer.read())",
                      data=preview_admin)
        self.start_controller()
        ready = wait("托管控制面", lambda: self.api("/networks", starting=True), 12)
        self.configure_gateway(f"{CTRL_IP}:22020")
        check(ready["mode"] == "managed" and not ready["networks"], "需要全新托管测试库")
        passed("Linux 托管控制面已启动，管理登录成功，未发布宿主端口")
        check(not self.policy.get("peer_owners"), "Gateway 验收禁止预设手动对端")
        self.policy["defaults"].update(udp_punch=True, tcp_punch=True)
        # Keep the example overlay. Each LAN is a distinct Docker bridge with one gateway.
        for index, route in enumerate(self.policy["routes"]):
            route["enabled"] = False
            subnet = ipaddress.IPv4Network(route["cidr"])
            check(subnet.is_private and subnet.prefixlen == 24, "需要独立的私有 /24 实验子网")
            gateway = next(k for k, n in self.nodes.items() if n["id"] == route["node_id"])
            target = "lan" + str(index)
            token = d.network(target, subnet)
            self.subnets.append((target, token, gateway, str(subnet[2]), str(subnet[9])))
        created = self.api("/import", "POST", self.draft)
        self.base = "/networks/" + created["network"]["id"]
        actual = self.api(self.base + "/policy")
        check(actual.get("network_options", {}).get("secure_mode") is True, "托管网络未启用安全模式")
        self.policy["network_options"] = actual["network_options"]
        versions = self.versions()
        creds = {v["node"]["name"]: v["token"] for v in created["enrollments"]}
        def launch(name):
            cid = d.launch(name, self.bridge, self.hosts[name], tun=True)
            for _, token, gateway, address, _ in self.subnets:
                if name == gateway:
                    d.call("network", "connect", "--ip", address, token, cid)
            d.isolated(name)
            d.execute(name, FIX, "enroll", CTRL_IP, data=creds[name].encode())
            d.start(name, PROBE, "serve", name)
            d.start(name, FIX, "node")

        def target(row):
            name, token, gateway, _, ip = row
            d.launch(name, token, ip)
            d.start(name, PROBE, "serve", name)
            d.allow(gateway, ip, name)

        parallel(launch, self.nodes)
        parallel(target, self.subnets)
        self.verify()
        self.tun_mtu(1380)
        passed("8 个官方 ET 2.7.2 独立实例已回读，TUN 地址与实测 MTU 均符合预期（1380 → 1352，1300 → 1272）")
        self.verify_gateway()
        self.check_bootstrap(versions)
        passed("未配置手动对端时组网，8 台 ET 仅使用 Gateway 连接器，未写入手动对端地址或增加配置版本")

    def tun_mtu(self, default):
        d = self.d

        def tun(name):
            addresses = json.loads(d.call("exec", d.containers[name], "ip", "-j", "-4", "addr"))
            ip = self.nodes[name]["ip"]
            match = [link for link in addresses if any(a["local"] == ip for a in link["addr_info"])]
            check(len(match) == 1 and "POINTOPOINT" in match[0]["flags"], name + " 未获得 TUN 地址")
            # ET 2.7.2 NicCtx::virtual_nic_config, encryption on and UDP FEC off.
            expected = (self.nodes[name]["mtu_override"] or default) - 28
            actual = match[0]["mtu"]
            check(actual == expected, f"{name} Linux TUN MTU 预期 {expected}，实测 {actual}")
        parallel(tun, self.nodes)

    def mesh(self, phase):
        d = self.d
        def test(name):
            for other in self.nodes:
                if name != other:
                    for proto in ("tcp", "udp"):
                        d.allow(name, self.nodes[other]["ip"], other, proto)
        parallel(test, self.nodes)
        passed(phase + "八台节点两两双向收发，56 个方向的 TCP、UDP 共 112 项请求响应全部通过")

    def static_ip(self):
        # A successful RPC or a matching TOML does not guarantee that Linux
        # actually replaced the address on the existing network interface.
        d = self.d
        name, peer = "Nova", "Atlas"
        node = self.nodes[name]
        original = node["ip"]
        alternate = str(ipaddress.IPv4Network(self.draft["cidr"])[213])
        check(alternate not in {n["ip"] for n in self.nodes.values()}, "测试地址已被占用")

        for address in (alternate, original):
            previous = node["ip"]
            before = self.current()
            revisions = {n["id"]: n["revision"] for n in before["nodes"]}
            self.api(self.base + "/nodes/" + node["id"], "PATCH", dict(
                revision=revisions[node["id"]], network_revision=before["revision"],
                ip=address, mtu_override=node["mtu_override"]))
            node["ip"] = address
            self.verify()
            changed = [n for n in self.current()["nodes"] if n["revision"] != revisions[n["id"]]]
            check(len(changed) == 1 and changed[0]["id"] == node["id"]
                  and changed[0]["mtu_override"] == node["mtu_override"]
                  and changed[0]["observed_name"] == name, "单独修改地址误改了节点或覆盖设置")

            def tun_updated():
                links = json.loads(d.call("exec", d.containers[name], "ip", "-j", "-4", "addr"))
                addresses = [(link, a["local"]) for link in links for a in link["addr_info"]]
                return (all(ip != previous for _, ip in addresses)
                        and any(ip == address and "POINTOPOINT" in link["flags"]
                                and link["mtu"] == node["mtu_override"] - 28
                                for link, ip in addresses))

            wait(f"{name} TUN 切换 {previous} → {address} 并释放旧地址", tun_updated, 12)
            for protocol in ("tcp", "udp"):
                d.allow(peer, address, name, protocol)
                d.allow(name, self.nodes[peer]["ip"], peer, protocol)
                d.deny(peer, previous, name, protocol)
            passed(f"{name} 单独改 IP {previous} → {address}，Linux TUN 与回读一致，"
                   f"{peer} 双向 TCP、UDP 正常，旧地址均不可达")

    def routes(self):
        d = self.d
        for target, _, _, _, ip in self.subnets:
            d.deny("Vega", ip, target)
        passed("无代理路由时五个目标均不可达，所属网关可访问对应目标")
        for route in self.policy["routes"]:
            route["enabled"] = True
        check(len(self.publish()) == 3, "应只影响三个网关节点")
        for target, _, _, _, ip in self.subnets:
            for proto in ("tcp", "udp"):
                d.allow("Vega", ip, target, proto)
        passed("三个网关发布五条路由，五台独立目标的 TCP 和 UDP 均收到真实请求")
        # Check withdrawal on a multi-subnet gateway without disrupting the adjacent route.
        route = self.policy["routes"][-1]
        target, _, gate, _, ip = self.subnets[-1]
        other, _, _, _, control_ip = self.subnets[-2]
        route["enabled"] = False
        self.publish()
        def withdrawn():
            return route["cidr"] not in d.call("exec", d.containers["Vega"], "ip", "-4", "route")
        wait("Vega 删除已撤销的子网路由", withdrawn)
        d.deny("Vega", ip, target)
        d.allow(gate, ip, target)
        d.allow("Vega", control_ip, other)
        route["enabled"] = True
        self.publish()
        d.allow("Vega", ip, target)
        passed("单独撤销并恢复实验网络，源节点内核路由和实际可达性随之改变，相邻子网保持连通")


    def services(self):
        gateway = "Ceres"
        d = self.d
        node = "Orion"
        target = self.nodes[node]["ip"]
        d.allow(gateway, target, node)
        for proto in ("tcp", "udp"):
            d.deny(gateway, LOCAL, node, proto, mapped=True)
        for proto, port in (("tcp", 38401), ("udp", 38402)):
            self.policy["services"].append(dict(id=uid(), name="demo-" + proto,
                enabled=True, node_id=self.nodes[gateway]["id"], bind_ip=LOCAL,
                bind_port=port + 1000, target_ip=target, target_port=port, protocol=proto))
        virtual = self.nodes[gateway]["ip"]
        host = self.hosts[gateway]
        for bind in (LOCAL, virtual, "0.0.0.0", host):
            for service in self.policy["services"]:
                service["bind_ip"] = bind
            check(self.publish() == [self.nodes[gateway]["id"]], "端口转发影响了非入口节点")
            for proto in ("tcp", "udp"):
                for source, address in ((gateway, LOCAL), ("Atlas", virtual), ("Atlas", host)):
                    probe = d.allow if bind in (address, "0.0.0.0") else d.deny
                    probe(source, address, node, proto, mapped=True)
            passed(f"Ceres 监听 {bind} 转发至 Orion，TCP、UDP 的回环、虚拟网络和物理网络访问范围均符合预期")
        self.policy["services"].clear()
        self.publish()
        for proto in ("tcp", "udp"):
            d.deny("Atlas", host, node, proto, mapped=True)
            d.allow(gateway, target, node, proto)
        passed("撤销服务后映射端口不可达，目标原服务仍正常")

    def firewall(self):
        d = self.d
        origin, other, dst = "Lyra", "Nova", "Vega"
        client = self.nodes[origin]["ip"]
        target, _, _, _, ip = self.subnets[1]
        destinations = [self.nodes[dst]["ip"], ip]
        paths = [(dst, self.nodes[dst]["ip"]), (target, ip)]
        for dest, addr in paths:
            d.allow(origin, addr, dest)
        rule = dict(id=uid(), enabled=True, name="限制测试", sources=[client],
                    destinations=destinations, protocols=["tcp"], ports="38401", action="deny")
        permit = dict(rule, id=uid(), name="后续允许", action="allow")
        rules = self.policy["firewall"]["rules"]
        rules.extend([rule, permit])
        self.publish()
        for dest, addr in paths:
            decision = self.api(self.base + "/check", "POST",
                        dict(source=client, source_port=51000, destination=addr, protocol="tcp", port=38401))
            check(decision["rule_id"] == rule["id"] and decision["action"] == "deny", "规则推演错误")
            d.deny(origin, addr, dest)
            d.allow(origin, addr, dest, "udp")
            d.allow(other, addr, dest)
        passed("防火墙拒绝指定源访问节点及代理网段，目标未收到请求，UDP 和另一来源 TCP 仍通过")
        rules.reverse()
        self.publish()
        for dest, addr in paths:
            d.allow(origin, addr, dest)
        passed("只交换两条防火墙规则的先后顺序，原来源的两条 TCP 路径均恢复")
        self.policy["firewall"]["default_action"] = "deny"
        self.publish()
        for dest, addr in paths:
            d.allow(origin, addr, dest)
            d.deny(other, addr, dest)
        passed("默认拒绝生效，显式允许的来源仍能访问节点和子网，其他来源均被阻止")
        rules.clear()
        self.policy["firewall"]["default_action"] = "allow"
        self.publish()

    def vpn(self):
        d = self.d
        gate, peer, dest = "Aero-Gateway", "mobile", "Atlas"
        addr = self.nodes[dest]["ip"]
        endpoint = self.hosts[gate] + ":51820"
        device = dict(id=uid(), name="Mobile", ip="10.42.0.218", enabled=True, allowed_ips=[addr+"/32"])
        portal = dict(id=uid(), node_id=self.nodes[gate]["id"], enabled=True, name="Test VPN",
                      listen_port=51820, endpoint=endpoint, clients=[device])
        self.policy["vpn"].append(portal)
        self.publish()
        d.launch(peer, self.bridge, str(LAN[45]), wg=True)
        d.deny(peer, addr, dest)
        path = self.base + "/vpn/" + device["id"] + "/profile"
        config = self.api(path, "POST", {})["config"]
        d.execute(peer, WG, "up", endpoint, device["ip"], addr, data=config.encode())
        del config
        d.allow(peer, addr, dest, budget=25)
        d.allow(peer, addr, dest, "udp")
        state = json.loads(d.execute(peer, WG, "status")[1])
        check(state["handshake"] > 0 and state["rx"] and state["tx"], "WireGuard 没有握手或没有传输")
        passed("独立 Linux WireGuard 设备导入单个 /32，握手成功并经 Aero-Gateway 访问 Atlas 的 TCP 与 UDP")
        device["enabled"] = False
        self.publish()
        self.api(path, "POST", {}, expected=(404,))
        d.deny(peer, addr, dest)
        d.deny(peer, addr, dest, "udp")
        d.allow(gate, addr, dest)
        d.execute(peer, WG, "down")
        self.policy["vpn"].clear()
        self.publish()
        passed("撤销 VPN 设备后原连接不能再访问目标，配置不可导出，网关到目标保持连通")


    def recovery(self):
        d = self.d
        target, _, _, _, ip = self.subnets[0]
        d.allow("Vega", ip, target)
        versions = self.versions()
        addresses = {name: n["ip"] for name, n in self.nodes.items()}
        links = self.tun_indices(addresses)
        d.execute(CONTROL, FIX, "stop")
        # Direct and proxy data paths must not depend on a running controller.
        d.allow("Lyra", self.nodes["Atlas"]["ip"], "Atlas", budget=6)
        d.allow("Vega", ip, target, budget=6)
        self.start_controller()
        wait("控制面重启", lambda: self.api("/networks", starting=True), 12)
        self.verify()
        self.verify_gateway()
        self.check_bootstrap(versions)
        check(self.api(self.base+"/policy") == self.policy, "重启后配置有变化")
        check(self.tun_indices(addresses) == links, "控制面重启导致客户端重复重建虚拟接口")
        passed("控制面停机时节点和子网仍能通信，重启后八台 Gateway 连接恢复，配置、版本与 TUN 接口均不变")

        name = "Vega"
        snapshot = self.current()
        def state():
            return next(n for n in self.current()["nodes"] if n["name"] == name)
        d.execute(name, FIX, "stop")
        wait("Vega 断开", lambda: not state()["online"], 15)
        for mtu in (1360, 1340):
            entry = state()
            self.api(self.base + "/nodes/" + entry["id"], "PATCH",
                     dict(revision=entry["revision"], network_revision=self.current()["revision"],
                          mtu_override=mtu))
        check(state()["observed_mtu"] == 1380 and not state()["online"], "离线节点错误确认配置")
        d.start(name, FIX, "node")
        self.verify()
        check(state()["observed_mtu"] == 1340, "未应用离线期间的最新配置")
        self.verify_gateway()
        d.allow(name, ip, target)
        passed("Vega 离线期间连续更新两次，重连后回读最新的 1340，代理网段恢复可达")

        history = self.base + "/history/" + str(snapshot["revision"])
        self.api(history + "/restore", "POST", {"revision": self.current()["revision"]})
        self.verify()
        check(state()["mtu_override"] is None, "Vega 恢复继承失败")
        before = self.current()
        self.api(self.base, "PATCH", {"revision": before["revision"], "mtu": 1360})
        self.verify()
        self.tun_mtu(1360)
        changed = self.current()
        same = [a["name"] for a, b in zip(before["nodes"], changed["nodes"])
                if a["revision"] == b["revision"]]
        check(same == ["Nova"], "默认值的影响范围错误")
        d.allow(name, ip, target)
        restore = self.base + "/history/" + str(before["revision"])
        check(len(self.api(restore)["preview"]["affected"]) == 7, "恢复影响范围错误")
        self.api(restore + "/restore", "POST", {"revision": changed["revision"]})
        self.verify()
        self.tun_mtu(1380)
        d.allow(name, ip, target)
        passed("修改网络默认 MTU 再回退，七台 TUN 同步变化，Nova 保持覆盖，子网访问正常")

    def wait_direct_mesh(self, phase):
        members = {node["id"] for node in self.nodes.values()}

        def connected():
            stats = self.api(self.base + "/telemetry")
            if {n["id"] for n in stats["nodes"]} != members:
                return None
            if not all(n["online"] and n["stats"] and n["stats"]["peers"] for n in stats["nodes"]):
                return None
            ids = {n["stats"]["peer_id"] for n in stats["nodes"]}
            if len(ids) != len(members) or None in ids:
                return None
            # Wait for both sides of every pair to report a link after rebuilding.
            for entry in stats["nodes"]:
                node = entry["stats"]
                peers = {p["peer_id"] for p in node["peers"]}
                if peers != ids - {node["peer_id"]}:
                    return None
            return stats
        stats = wait(phase + "八台节点各自上报其余七台的直连", connected)
        passed(phase + "八台客户端分别上报其余七台，28 对直连全部经两端确认")
        return stats

    def collect(self):
        stats = self.wait_direct_mesh("回退后")
        return dict(overview=self.api("/networks"), telemetry=stats, samples=self.api(self.base + "/samples"))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--case", choices=("forwarding", "firewall"))
    case = parser.parse_args().case
    started = datetime.now(timezone.utc)
    # Keep both the underlay and the routed subnets separate from existing previews.
    global LAN, CTRL_IP
    LAN = ipaddress.ip_network("10.236.212.0/24")
    CTRL_IP = str(LAN[2])
    with environment() as d:
        lab = Lab(d)
        for i, route in enumerate(lab.policy["routes"]):
            route["cidr"] = f"10.231.{i}.0/24"
        lab.setup()
        if case == "forwarding":
            lab.services()
            return
        if case == "firewall":
            for route in lab.policy["routes"]:
                route["enabled"] = True
            lab.publish()
            lab.firewall()
            return
        lab.mesh("初次组网后，")
        lab.static_ip()
        lab.routes()
        lab.services()
        lab.firewall()
        lab.vpn()
        lab.recovery()
        lab.mesh("配置回退后，")
        snapshot = lab.collect()
        for name in d.containers:
            d.isolated(name)
        passed("验收结束前复核全部 15 个容器均无外部默认路由")
    # Only store the read-only views, never a policy, client config or enrollment.
    safe = json.dumps(snapshot, ensure_ascii=False)
    check(not any(k in safe for k in ("PrivateKey", "network_secret", "management_url",
                                     '"token"', "client_config", "private_key")), "禁止保存凭据")
    dest = WORK / RUN
    dest.mkdir(mode=0o700)
    (dest / "snapshot.json").write_text(safe)
    end = datetime.now(timezone.utc)
    lines = ["# LayerNet Docker 隔离验收", "", f"本次验收通过，共 {len(CHECKS)} 项检查。",
             "", f"- 时间为 {started.isoformat(timespec='seconds')}，耗时 {(end-started).total_seconds():.1f} 秒",
             f"- 运行标识为 `{RUN}`", f"- 本机 Linux ARM64 测试镜像为 `{d.image}`",
             "- 独立托管库，8 个官方 EasyTier 2.7.2 客户端、5 个子网服务和 1 个 Linux WireGuard 终端。",
             "", "## 实测结果", "", *["- " + msg for msg in CHECKS],
             "", "## 验收边界", "", "容器共用本机 Linux 内核与内部网桥。未测试公网 NAT、跨运营商链路、真实设备和现网迁移。"]
    (dest / "report.md").write_text("\n".join(lines) + "\n")
    print("验收报告", dest / "report.md", flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, signal.default_int_handler)
    try:
        main()
    except (KeyboardInterrupt, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error) or "已中止")
