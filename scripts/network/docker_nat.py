#!/usr/bin/env python3
"""Official ET 2.7.2 behind independent Linux NAT gateways. Internal Docker bridges only."""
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
from docker_lab import (environment, Lab, check, wait, uid, passed, ROOT, WORK, FIX,
                        NAT_WAN as LAN, CONTROL, PROBE, RUN, CHECKS)

CTRL_IP = str(LAN[2])
STUN = [str(LAN[i]) for i in (10, 11, 12)]
# The ET Web protocol does not carry stun_servers. Only within these disposable
# containers resolve the release's default names to our private test responders.
HOSTS = [(host, STUN[i % len(STUN)]) for i, host in enumerate((
    "stun.miwifi.com", "stun.chat.bilibili.com", "stun.hitv.com",
    "stun.hot-chilli.net", "stun.fitauto.ru", "fwa.lifesizecloud.com",
    "global.turn.twilio.com", "turn.cloudflare.com", "stun.voip.blackberry.com",
    "stun.radiojar.com"))]
SEED = str(LAN[3])
EDGES = {"A": str(LAN[20]), "B": str(LAN[21])}
VIP = {"A": "10.42.78.2", "B": "10.42.78.3", "Seed": "10.42.78.1"}


class NatLab(Lab):
    def __init__(self, docker):
        self.d = docker
        self.base = ""
        self.names = {name: uid() for name in VIP}

    def cmd(self, name, *args, data=None):
        out = self.d.cli("exec", "-i", self.d.containers[name], *args, data=data or b"")
        if out.returncode:
            raise RuntimeError(f"{name} {args[0]} · exit {out.returncode} " +
                               (out.stderr.decode(errors="replace")[:220] if args[0] in ("nft","ip") else ""))
        return out.stdout.decode().strip()

    def nft(self, name, rules):
        self.cmd(name, "nft", "-f", "-", data=rules.encode())

    def gateway(self, name, uplink, outside, inside, inner, client, *, symmetric=False):
        d = self.d
        cid = d.launch(name, uplink, outside, router=True)
        d.call("network", "connect", "--ip", inner, inside, cid)
        d.isolated(name)
        mode = " fully-random" if symmetric else ""
        other = EDGES["B" if name == "gwA" else "A"]
        self.nft(name, f"""table ip ln {{
  chain in {{ type filter hook input priority filter; policy drop; }}
  chain forward {{
    type filter hook forward priority filter; policy drop;
    ip saddr {client} ip daddr {other} counter
    ip saddr {client} ip daddr {LAN} counter accept
    ip saddr {LAN} ip daddr {client} ct state established,related counter accept
  }}
  chain post {{
    type nat hook postrouting priority srcnat; policy accept;
    ip saddr {client} ip daddr {LAN} snat to {outside}{mode}
  }}
}}
""")

    def launch_edges(self, wan, *, symmetric=False, double=False):
        """Two NAT clients on independent bridges, with only the isolated STUN fixture."""
        d = self.d
        d.launch("stun", wan, STUN[0], router=True)
        for addr in STUN[1:]:
            self.cmd("stun", "ip", "addr", "add", addr+"/32", "dev", "eth0")
        source = (ROOT / "scripts/network/nat_stun.py").read_bytes()
        self.cmd("stun", "python3", "-c", "import sys;open('/tmp/stun.py','xb').write(sys.stdin.buffer.read())",
                 data=source)
        d.start("stun", "/tmp/stun.py", *STUN)
        for i, name in enumerate(("A", "B")):
            subnet = ipaddress.ip_network(f"10.236.{224+i}.0/24")
            lan = d.network(name.lower(), subnet)
            outside = EDGES[name]
            client = str(subnet[2])
            inner = str(subnet[3])
            router = "gw"+name
            self.gateway(router, wan, outside, lan, inner, client, symmetric=symmetric)
            if name == "B" and double:
                private = d.network("inner", "10.236.226.0/24")
                self.gateway("innerB", lan, client, private, "10.236.226.3", "10.236.226.2")
                self.cmd("innerB", "ip", "route", "add", str(LAN), "via", inner)
                client, inner, lan = "10.236.226.2", "10.236.226.3", private
            d.launch(name, lan, client, tun=True, hosts=HOSTS)
            self.cmd(name, "ip", "route", "add", str(LAN), "via", inner)
            d.start(name, PROBE, "serve", name)

    def setup_nat(self, symmetric=False, double=False, late_seed=False):
        d = self.d
        wan = d.network("wan", LAN)
        d.launch(CONTROL, wan, CTRL_IP)
        d.start(CONTROL, FIX, "controller")
        d.start(CONTROL, FIX, "relay", CTRL_IP)
        d.launch("Seed", wan, SEED, tun=True, hosts=HOSTS)
        self.launch_edges(wan, symmetric=symmetric, double=double)
        status = wait("启动正式模式", lambda: self.api("/networks", starting=True))
        check(not status["networks"] and status["mode"] == "managed", "需要独立实验库")
        self.policy = dict(defaults=dict(latency_first=False, magic_dns=False, relay=False,
                           udp_punch=False, tcp_punch=False),
                           overrides={self.names["Seed"]:dict(relay=True, udp_punch=False, tcp_punch=False)},
                           peers=[], routes=[], services=[], vpn=[],
                           firewall=dict(rules=[],default_action="allow"))
        self.seed_url = f"tcp://{SEED}:11010"
        self.policy.update(peers=[self.seed_url], peer_owners={self.seed_url: self.names["Seed"]})
        draft = dict(name="NatLab", cidr="10.42.78.0/24", mtu=1380, policy=self.policy,
                     nodes=[dict(id=self.names[n], name=n, ip=ip, mtu_override=None) for n,ip in VIP.items()])
        created = self.api("/import", "POST", draft)
        self.base = "/networks/" + created["network"]["id"]
        initial = self.versions()
        for entry in created["enrollments"]:
            name = entry["node"]["name"]
            d.execute(name, FIX, "enroll", CTRL_IP, data=entry["token"].encode())
            self.cmd(name, "touch", "/tmp/nat-lab")
            if not (late_seed and name == "Seed"):
                d.start(name, FIX, "node")
        if late_seed:
            self.wait_seed(False)
            before = self.edge_interfaces()
            d.start("Seed", FIX, "node")
        self.verify()
        self.wait_seed(True)
        self.check_bootstrap(initial)
        if late_seed:
            check(self.edge_interfaces() == before, "发现新节点导致已有网络实例重建")
            passed("先接入两个 NAT 端，再上线中继，两端保留手动对端，既有 TUN 和 ET 节点 ID 不变")
        passed("Gateway 未启用，NAT 两端各收到唯一的手动对端，版本保持不变")

    def edge_interfaces(self):
        stats = self.readings()
        return (self.tun_indices({name: VIP[name] for name in EDGES}),
                {name: stats[name]["peer_id"] for name in EDGES})

    def wait_seed(self, online):
        def applied():
            stats = self.readings()
            return all(stats[name].get("peer_id") and "gateway" not in stats[name] for name in EDGES)
        wait("两端仅使用手动对端", applied)
        for name in EDGES:
            wait(name + " 客户端运行时连接器核对", lambda: self.connectors(name) == {self.seed_url})
        if online:
            check(not self.connectors("Seed"), "中继收到了自己的地址")

    def synced(self):
        nodes = self.current()["nodes"]
        for n in nodes:
            check(n["state"] != "error", f"{n['name']} · {n['error']}")
        return len(nodes) == 3 and all(n["state"] == "applied" and n["online"] and
            n["applied_revision"] == n["revision"] and n["observed_ip"] == VIP[n["name"]]
            and n["version"].startswith("2.7.2") for n in nodes)

    def readings(self):
        telemetry = self.api(self.base + "/telemetry")
        by_id = {n["id"]: n["stats"] for n in telemetry["nodes"]}
        return {name:by_id.get(key) or {} for name,key in self.names.items()}

    def channel(self, mode, nat, *, offline_seed=None):
        stats = self.readings()
        seed = offline_seed if offline_seed is not None else stats["Seed"].get("peer_id")
        if not seed:
            return None
        return self.edge_channel(stats, mode, nat, seed)

    @staticmethod
    def edge_channel(stats, mode, nat, seed):
        selected = []
        for src, dst in (("A", "B"), ("B", "A")):
            node = stats[src]
            other = stats[dst].get("peer_id")
            if not other or not node.get("peer_id"):
                return None
            if nat == "symmetric":
                if not (node.get("udp_nat_type") or "").startswith("Symmetric"):
                    return None
            elif node.get("udp_nat_type") != "PortRestricted":
                return None
            route = next((r for r in node["routes"] if r["peer_id"] == other), None)
            if not route:
                return None
            peers = [p for p in node["peers"] if p["peer_id"] == other]
            if mode == "relay":
                if route["next_hop"] != seed or peers:
                    return None
                selected.append({"via":"Seed"})
            else:
                if route["next_hop"] != other:
                    return None
                links = [p for p in peers if p.get("hole_punched") and
                         p["protocol"] in mode and (p.get("latency_ms") or 0)>0]
                if not links:
                    return None
                selected.append(dict(protocol=sorted({p["protocol"] for p in links}),
                                     rtt_ms=min(p["latency_ms"] for p in links)))
        return selected

    def flow(self, require_first=False):
        elapsed = []
        for src,dst in (("A","B"),("B","A")):
            for proto in ("tcp","udp"):
                start = time.monotonic()
                if require_first:
                    check(self.d.exchange(src, VIP[dst], dst, proto), f"{src} 到 {dst} 的 {proto} 未收到回复")
                else:
                    self.d.allow(src, VIP[dst], dst, proto, budget=20)
                elapsed.append(round(time.monotonic()-start, 2))
        return elapsed

    def observe(self, mode, nat, timeout=50):
        try:
            return wait(f"{nat} · {mode} 双端通道判定", lambda:self.channel(mode,nat), timeout)
        except RuntimeError:
            for name, node in self.readings().items():
                print(name, node.get("udp_nat_type"), node.get("tcp_nat_type"),
                      [(p.get("protocol"), p.get("hole_punched")) for p in node.get("peers", [])],flush=True)
            raise

    def direct_counts(self):
        # This anonymous counter is before SNAT and matches only traffic
        # to the *other* NAT endpoint. Seed, STUN and controller have other IPs.
        counters = []
        for gateway in ("gwA", "gwB"):
            entries = json.loads(self.cmd(gateway, "nft", "-j", "list", "chain", "ip", "ln", "forward"))
            first = next(item["rule"] for item in entries["nftables"] if "rule" in item)
            counters.append(next(field["counter"]["packets"] for field in first["expr"] if "counter" in field))
        return counters

    def manual_fallback(self):
        # Make only Seed's management stream unavailable. Its already running
        # relay remains on the isolated WAN.
        d = self.d
        seed_peer = self.readings()["Seed"]["peer_id"]
        versions = self.versions()
        self.nft("Seed", f"""table ip ln_fixture {{
  chain output {{
    type filter hook output priority filter; policy accept;
    ip daddr {CTRL_IP} tcp dport 22020 reject with tcp reset
  }}
}}
""")
        wait("中继管理连接离线", lambda: not any(
            n["online"] and n["name"] == "Seed" for n in self.current()["nodes"]))
        self.wait_seed(False)
        self.check_bootstrap(versions)

        # Do not mistake a surviving old channel for a successful bootstrap.
        # Both edge processes start from a cold instance with punching disabled.
        for name in EDGES:
            d.execute(name, FIX, "stop")
        wait("两端离线，旧链路结束", lambda: not any(n["online"] for n in self.current()["nodes"]))
        url = self.seed_url
        self.policy["defaults"]["udp_punch"] = False
        change = dict(revision=versions[0], policy=self.policy)
        affected = self.api(self.base + "/preview", "POST", change)["affected"]
        check(set(affected) == {self.names[key] for key in EDGES}, "手动对端不应下发到关联节点")
        self.api(self.base + "/policy", "PUT", change)
        for name in EDGES:
            d.start(name, FIX, "node")

        def ready():
            members = {n["name"]: n for n in self.current()["nodes"]}
            return not members["Seed"]["online"] and all(
                members[name]["online"] and members[name]["state"] == "applied"
                and members[name]["applied_revision"] == members[name]["revision"] for name in EDGES)

        wait("两端接收手动对端，关联节点仍脱离管理", ready)
        for name in EDGES:
            check(self.connectors(name) == {url}, name + " 未单独使用手动连接器")
        self.flow()
        wait("两端通过手动指定的中继转发",
             lambda: self.channel("relay", "symmetric", offline_seed=seed_peer))
        check(ready(), "手动对端验证期间中继恢复了管理连接")
        passed("中继仅断开管理通道，重启两端后，均只使用手动对端地址恢复 TCP/UDP 转发")

        self.cmd("Seed", "nft", "delete", "table", "ip", "ln_fixture")
        self.verify()
        check(not self.connectors("Seed"), "中继收到了自己的手动对端地址")
        self.wait_seed(True)
        self.flow()
        self.observe("relay", "symmetric")
        passed("中继管理连接恢复，手动对端保持有效，TCP/UDP 双向通信正常")

    def scenario(self, case):
        nat = case if case in ("double", "symmetric") else "port-restricted"
        self.setup_nat(symmetric=nat=="symmetric", double=nat=="double", late_seed=case=="udp")
        self.flow()
        self.observe("relay", nat)
        passed(f"{case} · 两端关闭打洞，双向 TCP/UDP 通过第三节点转发")
        types = ("tcp",) if case=="tcp" else ("udp","tcp") if case=="both" else ("udp",)
        for proto in types:
            self.policy["defaults"][proto+"_punch"] = True
        start = time.monotonic()
        self.publish()
        self.wait_seed(True)
        self.flow()
        if nat=="symmetric":
            # Independent, random source mappings at both gateways. Never
            # count successful delivery through the seed as a direct link.
            time.sleep(12)
            self.observe("relay",nat)
            self.flow(require_first=True)
            passed("两端对称型 NAT · UDP 开启，两端选择中继，TCP/UDP 均能双向收发")
            self.manual_fallback()
            return dict(case=case, result="relay", manual_fallback=True)
        links = self.observe(types, nat, timeout=70)
        elapsed = round(time.monotonic()-start,1)
        self.flow(require_first=True)
        passed(f"{case} · 双端确认打洞，发布至确认 {elapsed} 秒，通道 {links}")
        interfaces = self.edge_interfaces()
        versions = self.versions()
        self.d.execute("Seed", FIX, "stop")
        def detached():
            return not next(n["online"] for n in self.current()["nodes"] if n["name"]=="Seed")
        wait("停止中继", detached)
        before = self.direct_counts()
        self.flow(require_first=True)
        time.sleep(2)
        self.flow(require_first=True)
        delta = [b-a for a,b in zip(before,self.direct_counts())]
        check(min(delta) > 0, "两网关互发计数未增长")
        self.wait_seed(False)
        self.flow(require_first=True)
        check(self.edge_interfaces() == interfaces, "中继离线导致打洞端重建")
        self.check_bootstrap(versions)
        passed(f"{case} · 中继进程停止后，TCP/UDP 双向请求通过，两个网关的直连报文计数分别增加 {delta}")
        if case == "udp":
            self.d.start("Seed", FIX, "node")
            self.verify()
            self.wait_seed(True)
            self.flow(require_first=True)
            self.check_bootstrap(versions)
            check(self.edge_interfaces() == interfaces, "重新发现中继导致客户端重复重建")
            passed("中继离线期间手动对端仍在，重新上线后恢复连接，两端既有网络实例和配置版本不变")
        return dict(case=case, result="punched", elapsed_s=elapsed, links=links, packets=delta)


def run():
    choices = ["udp","tcp","both","double","symmetric"]
    parser = argparse.ArgumentParser()
    parser.add_argument("--case", choices=choices)
    parser.add_argument("--rounds", type=int, default=1, choices=range(1,6))
    args = parser.parse_args()
    start = datetime.now(timezone.utc)
    results = []
    for index in range(args.rounds):
        for case in ([args.case] if args.case else choices):
            with environment() as d:
                print(f"第 {index+1} 轮 · {case}",flush=True)
                result = NatLab(d).scenario(case)
                results.append(dict(result, image=d.image, round=index+1))
                for name in d.containers:
                    d.isolated(name)
    report = WORK / f"{RUN}-nat.json"
    with report.open("x") as f:
        json.dump(dict(started=start.isoformat(), results=results, checks=CHECKS), f, indent=2, ensure_ascii=False)
    print("NAT 验收报告", report, flush=True)


if __name__ == "__main__":
    os.umask(0o077)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, signal.default_int_handler)
    try:
        run()
    except (KeyboardInterrupt, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error) or "已中止")
