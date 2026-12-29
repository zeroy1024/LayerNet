#!/usr/bin/env python3
"""LayerNet Gateway with ET 2.7.2. Reuse only the isolated Docker NAT lab."""
import argparse
import ipaddress
import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone

sys.dont_write_bytecode = True
from docker_lab import CHECKS, CONTROL, FIX, PROBE, RUN, WORK, check, environment, passed, uid, wait
from docker_nat import CTRL_IP, EDGES, HOSTS, LAN, VIP, NatLab

PORT = 22020
SERVICE = f"{CTRL_IP}:{PORT}"
LOCAL_VIP = "10.42.78.4"
OTHER_VIP = "10.42.79.2"


class GatewayLab(NatLab):
    def __init__(self, docker):
        super().__init__(docker)
        self.names = {name: uid() for name in EDGES}
        self.addresses = {name: VIP[name] for name in EDGES}

    def current(self):
        return next(net for net in self.api("/networks")["networks"] if "/networks/"+net["id"] == self.base)

    def verify(self):
        def synced():
            nodes = self.current()["nodes"]
            check({n["name"]: n["id"] for n in nodes} == self.names, "网络成员不符，Gateway 不能占用节点")
            for node in nodes:
                check(node["state"] != "error", node["name"] + " 运行配置核对失败")
            return all(n["state"] == "applied" and n["online"] and n["revision"] == n["applied_revision"]
                       and n["observed_ip"] == self.addresses[n["name"]] and n["version"].startswith("2.7.2")
                       for n in nodes)
        wait("托管业务节点配置回读", synced, 48)

    def channel(self, mode, nat):
        return self.edge_channel(self.readings(), mode, nat, seed=None)

    def client_peers(self, name):
        return json.loads(self.cmd(name, "easytier-cli", "-o", "json", "peer", "list"))

    def peer_ips(self, name):
        return {row["ipv4"] for row in self.client_peers(name)
                if row.get("ipv4") and not ipaddress.IPv4Address(row["ipv4"]).is_unspecified}

    def verify_gateway_connections(self, connected, members):
        def ready():
            stats = self.readings()
            for name in members:
                if not stats[name] or stats[name].get("gateway") != ("connected" if connected else None):
                    return False
            return True
        try:
            wait("Gateway 连接" + ("恢复" if connected else "断开"), ready, 48)
        except RuntimeError:
            stats = self.readings()
            for name in members:
                print(name, stats[name].get("gateway"), stats[name].get("udp_nat_type"), flush=True)
            raise
        for name in members:
            expected = {f"tcp://{SERVICE}#layernet-{self.names[name]}"} if connected else set()
            check(self.connectors(name) == expected, name + " 收到了 Gateway 以外的对端地址")

    def start_controller(self):
        self.d.call("exec", "-d", "-e", "LAYERNET_ET_ADDR=0.0.0.0:22020",
                    self.d.containers[CONTROL], "python3", "-B", FIX, "controller")

    def setup(self, relay, double=False):
        d = self.d
        self.wan = d.network("wan", LAN)
        d.launch(CONTROL, self.wan, CTRL_IP, tun=not relay, hosts=HOSTS)
        self.launch_edges(self.wan, double=double)
        self.start_controller()
        status = wait("启动 Gateway 控制面", lambda: self.api("/networks", starting=True), 15)
        check(not status["networks"], "必须使用新的隔离托管库")
        self.configure_gateway(SERVICE, relay_data=relay)
        gateway = self.api("/networks").get("gateway") or {}
        check(gateway.get("address") == "tcp://"+SERVICE and gateway.get("relay_data") is relay,
              "Gateway 或业务中继开关与系统设置不符")
        if not relay:
            self.configure_gateway(SERVICE, enabled=False)
        self.policy = dict(defaults=dict(relay=False, udp_punch=False, tcp_punch=False,
                                         latency_first=False, magic_dns=False),
                           overrides={}, peers=[], routes=[], services=[], vpn=[],
                           firewall=dict(default_action="allow", rules=[]))
        draft = dict(name="GatewayLab", cidr="10.42.78.0/24", mtu=1380, policy=self.policy,
                     nodes=[dict(id=self.names[n], name=n, ip=VIP[n], mtu_override=None) for n in EDGES])
        created = self.api("/import", "POST", draft)
        self.base = "/networks/" + created["network"]["id"]
        versions = self.versions()
        for entry in created["enrollments"]:
            name = entry["node"]["name"]
            d.execute(name, FIX, "enroll", CTRL_IP, data=entry["token"].encode())
            d.start(name, FIX, "node")
        self.verify()
        if not relay:
            self.verify_gateway_connections(False, EDGES)
            before = self.edge_interfaces()
            for name in EDGES:
                check(self.peer_ips(name) == {VIP[name]}, name + " 在 Gateway 不可达时发现了其他业务节点")
            passed("两个业务节点均在独立 NAT 后，管理和 STUN 保持可达，Gateway 停用时客户端未发现对端")
            self.configure_gateway(SERVICE)
        self.verify_gateway_connections(True, EDGES)
        # Check the RPC-learned peer on the official client, even though business
        # telemetry must not present the RPC-only route as a working relay.
        wait("官方客户端通过 Gateway 互相发现", lambda: all(
            self.peer_ips(name) == set(self.addresses.values()) for name in EDGES))
        if relay:
            self.relay_data()
            before = self.edge_interfaces()
            self.configure_gateway(SERVICE, relay_data=False)
            wait("关闭业务中继后撤回业务路由", lambda: all(not n["routes"] and not n["peers"]
                 for n in self.readings().values()), 45)
            self.verify_gateway_connections(True, EDGES)
            for src, dst in (("A", "B"), ("B", "A")):
                for proto in ("tcp", "udp"):
                    d.deny(src, VIP[dst], dst, proto)
            self.configure_gateway(SERVICE, relay_data=True)
            self.verify_gateway_connections(True, EDGES)
            self.relay_data()
            check(before == self.edge_interfaces(), "切换业务中继导致节点重建")
            passed("在线切换中继，信令连接恢复，业务按设置停止转发和恢复")
            self.check_bootstrap(versions)
            return
        for src, dst in (("A","B"), ("B","A")):
            for proto in ("tcp","udp"):
                d.deny(src, VIP[dst], dst, proto)
        check(all(not n["peers"] and not n["routes"] for n in self.readings().values()),
              "控制面将仅可达的 Gateway 信令误报为业务连接")
        self.check_bootstrap(versions)
        check(before == self.edge_interfaces(), "恢复 Gateway 导致业务网络重建")
        passed("仅恢复 Gateway 即可学习对端，打洞关闭时双向 TCP/UDP 均未转发，目标计数不变")

    def relay_data(self):
        def relayed():
            stats = self.readings()
            hops = set()
            for src, dst in (("A","B"), ("B","A")):
                node, peer = stats[src], stats[dst]
                if node.get("peers") or len(node.get("routes", [])) != 1:
                    return False
                route = node["routes"][0]
                if route["peer_id"] != peer.get("peer_id") or route["cost"] != 2:
                    return False
                if route["next_hop"] in (node["peer_id"], peer["peer_id"]):
                    return False
                hops.add(route["next_hop"])
            return len(hops) == 1
        wait("两个业务端经同一 Gateway 中继，拓扑只含业务地址", relayed)
        for src, dst in (("A","B"), ("B","A")):
            rows = self.client_peers(src)
            check(any(r.get("ipv4") == VIP[dst] and r["cost"] == "relay(2)" for r in rows),
                  src + " 原生客户端未确认经 Gateway 中继")
        self.flow(require_first=True)
        check(relayed(), "业务请求期间路径改变")
        passed("开启业务中继，双方关闭打洞，客户端和控制面都确认经同一 Gateway 转发，双向 TCP/UDP 通过")

    def establish(self, kind):
        start = time.monotonic()
        self.policy["defaults"].update(udp_punch=kind != "tcp", tcp_punch=kind != "udp")
        self.publish()
        versions = self.versions()
        self.verify_gateway_connections(True, EDGES)
        allowed = ("tcp","udp") if kind == "both" else (kind,)
        links = self.observe(allowed, "port-restricted", timeout=90)
        elapsed = round(time.monotonic()-start, 1)
        self.flow(require_first=True)
        self.check_bootstrap(versions)
        passed(f"{kind} · 全部业务节点位于 NAT 后，双端确认打洞与直接下一跳，双向 TCP/UDP 通过，发布至确认 {elapsed} 秒")
        return dict(mode=kind, elapsed_s=elapsed, links=links)

    def detached(self):
        versions = self.versions()
        before = self.edge_interfaces()
        self.configure_gateway(SERVICE, enabled=False)
        self.verify_gateway_connections(False, EDGES)
        self.observe(("tcp","udp"), "port-restricted")
        counters = self.direct_counts()
        self.flow(require_first=True)
        delta = [end-start for start, end in zip(counters, self.direct_counts())]
        check(min(delta)>0, "隔离 Gateway 后两个网关直连计数未增长")
        self.configure_gateway(SERVICE)
        self.verify_gateway_connections(True, EDGES)
        self.flow(require_first=True)
        self.check_bootstrap(versions)
        check(before == self.edge_interfaces(), "Gateway 连接变化导致 ET 实例重建")
        passed(f"隔离 Gateway 后双向 TCP/UDP 继续收发，网关直连计数分别增加 {delta}，恢复后接口和节点 ID 未变")

    def local_mesh(self):
        self.verify()
        self.verify_gateway_connections(True, self.names)
        for name in EDGES:
            for proto in ("tcp","udp"):
                self.d.allow(name, LOCAL_VIP, CONTROL, proto)
                self.d.allow(CONTROL, VIP[name], name, proto)

    def recovery(self):
        # Reload the same managed database with Gateway disabled, then enabled.
        # Neither change may be mistaken for a business configuration publish.
        versions = self.versions()
        before = self.edge_interfaces()
        for enable in (False, True):
            self.configure_gateway(SERVICE, enabled=enable)
            self.d.execute(CONTROL, FIX, "stop")
            self.flow(require_first=True)
            self.start_controller()
            status = wait("控制面重启", lambda: self.api("/networks", starting=True), 15)
            check(("gateway" in status) == enable, "控制面未应用 Gateway 模式")
            self.verify()
            if enable:
                self.verify_gateway_connections(True, EDGES)
            else:
                wait("停用后清除 Gateway 连接器", lambda: all(not self.connectors(n) for n in EDGES))
                check(all("gateway" not in v for v in self.readings().values()),
                      "停用后仍在上报 Gateway 状态")
            self.check_bootstrap(versions)
            self.observe(("udp",), "port-restricted")
            self.flow(require_first=True)
            check(self.edge_interfaces() == before, "控制面重启改变了现有 ET 实例或接口")
        passed("一端双层 NAT，控制面停机时双向收发正常，停用再启用 Gateway 后自动撤回和恢复连接器，版本、TUN、节点 ID 均不变")

    def cohost(self):
        d = self.d
        pid = self.cmd(CONTROL, "cat", "/tmp/main.pid")
        check(not self.cmd(CONTROL, "ip", "tuntap", "show"), "Gateway 占用了业务 TUN")
        entry = self.api(self.base+"/nodes", "POST", dict(name=CONTROL, ip=LOCAL_VIP))
        self.names[CONTROL] = entry["node"]["id"]
        self.addresses[CONTROL] = LOCAL_VIP
        versions = self.versions()
        d.start(CONTROL, PROBE, "serve", CONTROL)
        d.execute(CONTROL, FIX, "cohost", "enroll", "127.0.0.1", data=entry["token"].encode())
        d.start(CONTROL, FIX, "cohost", "node")
        self.local_mesh()
        before = self.edge_interfaces()
        passed("控制面与普通官方客户端同一容器、同一网络命名空间运行，普通节点与两个 NAT 端双向 TCP/UDP 可达")
        d.execute(CONTROL, FIX, "cohost", "stop")
        wait("同机业务节点离线", lambda: not next(
            n["online"] for n in self.current()["nodes"] if n["name"] == CONTROL))
        check(not self.cmd(CONTROL, "ip", "tuntap", "show"), "同机节点停止后仍有 TUN")
        self.verify_gateway_connections(True, EDGES)
        self.flow(require_first=True)
        check(before == self.edge_interfaces(), "停同机普通节点影响了其他实例")
        # Eliminate any pre-existing direct links. Prove the service still
        # coordinates a fresh bootstrap after the local business node exits.
        for name in EDGES:
            d.execute(name, FIX, "stop")
        wait("排除旧直连", lambda: not any(n["online"] for n in self.current()["nodes"]))
        for name in EDGES:
            d.start(name, FIX, "node")
        self.verify_gateway_connections(True, EDGES)
        self.observe(("udp","tcp"), "port-restricted", timeout=90)
        self.flow(require_first=True)
        passed("停止同机业务节点，两个 NAT 端全部退出再冷启动，仍通过 Gateway 重新打洞，双向 TCP/UDP 通过")
        d.start(CONTROL, FIX, "cohost", "node")
        self.local_mesh()
        self.check_bootstrap(versions)
        check(self.cmd(CONTROL, "cat", "/tmp/main.pid") == pid, "控制面进程发生变化")
        passed("同机业务节点重新启动并恢复通信，控制面进程与所有配置版本未变化")

    def isolation(self):
        d = self.d
        d.launch("Other", self.wan, str(LAN[4]), tun=True, hosts=HOSTS)
        d.start("Other", PROBE, "serve", "Other")
        other = self.api("/networks", "POST", dict(name="OtherNetwork", cidr="10.42.79.0/24"))
        base = "/networks/" + other["id"]
        entry = self.api(base+"/nodes", "POST", dict(name="Other", ip=OTHER_VIP))
        d.execute("Other", FIX, "enroll", CTRL_IP, data=entry["token"].encode())
        d.start("Other", FIX, "node")
        def joined():
            rows = self.api(base+"/telemetry")["nodes"]
            check(len(rows) == 1 and rows[0]["id"] == entry["node"]["id"], "独立网络成员异常")
            info = rows[0]["stats"] or {}
            return info.get("gateway") == "connected"
        wait("第二个网络使用同一 Gateway", joined)
        self.verify()
        self.verify_gateway_connections(True, self.names)
        d.deny("Other", VIP["A"], "A")
        d.deny("A", OTHER_VIP, "Other")
        self.flow(require_first=True)
        check(self.peer_ips("Other") == {OTHER_VIP}, "Gateway 向第二个网络泄露了业务节点")
        for name in self.names:
            check(self.peer_ips(name) == set(self.addresses.values()), "实际 ET 路由中的网络成员不匹配")
        check(joined(), "第二个网络 Gateway 连接中断")
        passed("两个网络共享 Gateway 监听，客户端成员各自隔离，跨网无业务可达，原网络继续收发")


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument("--case", choices=("gateway", "relay", "recovery"))
    args = parser.parse_args()
    start = datetime.now(timezone.utc)
    results = []
    for case in ([args.case] if args.case else ["gateway", "relay", "recovery"]):
        for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
            signal.signal(sig, signal.default_int_handler)
        with environment() as d:
            lab = GatewayLab(d)
            lab.setup(case == "relay", double=case == "recovery")
            if case == "gateway":
                results.extend(lab.establish(mode) for mode in ("udp","tcp","both"))
                lab.detached()
                lab.cohost()
                lab.isolation()
            elif case == "recovery":
                result = lab.establish("udp")
                lab.recovery()
                results.append(dict(result, double_nat=True, restart=True))
            else:
                results.append(dict(mode="relay", via="gateway"))
            for name in d.containers:
                d.isolated(name)
            passed("本次所有容器无外部默认路由")
    report = WORK / f"{RUN}-gateway.json"
    with report.open("x") as f:
        json.dump(dict(started=start.isoformat(), image=d.image, results=results, checks=CHECKS),
                  f, indent=2, ensure_ascii=False)
    print("Gateway 验收报告", report, flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    try:
        run()
    except (KeyboardInterrupt, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error) or "已中止")
