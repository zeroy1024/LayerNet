#!/usr/bin/env python3
"""Route selection, gateway publication and egress in isolated Docker bridges."""
import copy
import ipaddress
import json
import os
import signal
import sys

sys.dont_write_bytecode = True
import docker_lab as sim
from docker_lab import check, passed, uid, wait


def selection(*ids, extra=()):
    return dict(enable_manual_routes=True, route_ids=list(ids), routes=list(extra))


class RoutingLab(sim.Lab):
    def prepare(self):
        for index, route in enumerate(self.policy["routes"]):
            route["cidr"] = f"10.229.{index}.0/24"
        self.setup()
        self.ids = {name: node["id"] for name, node in self.nodes.items()}
        self.host_routes = {r["cidr"] for r in self.policy["routes"]}

    def configure(self, name, **fields):
        overrides = self.policy["overrides"]
        own = overrides.setdefault(self.ids[name], {})
        if fields:
            own["advanced"] = fields
        else:
            own.pop("advanced", None)
        if not own:
            overrides.pop(self.ids[name])

    def commit(self, names):
        expected = {self.ids[name] for name in names}
        _, old = self.versions()
        affected = self.publish()
        check(set(affected) == expected, f"预览影响节点异常，应为 {sorted(names)}，实际 "
              f"{sorted(n for n, key in self.ids.items() if key in affected)}")
        _, new = self.versions()
        check(new == {key: rev + (key in expected) for key, rev in old.items()},
              "节点版本变动与预览不符")

    def rejected(self, draft):
        versions = self.versions()
        change = dict(revision=versions[0], policy=draft)
        self.api(self.base + "/preview", "POST", change, (422,))
        self.api(self.base + "/policy", "PUT", change, (422,))
        check(versions == self.versions(), "无效策略修改了网络或节点版本")

    def table(self, name, *prefixes):
        # Test only lab prefixes on the actual ET interface. Local Docker LAN
        # routes owned by the gateway itself must not be mistaken for ET routes.
        container = self.d.containers[name]
        expected = set(prefixes)
        self.host_routes.update(expected)

        def matches():
            interfaces = json.loads(self.d.call("exec", container, "ip", "-j", "-4", "addr"))
            devices = [link["ifname"] for link in interfaces if "POINTOPOINT" in link["flags"]
                       and any(a["local"] == self.nodes[name]["ip"] for a in link["addr_info"])]
            if len(devices) != 1:
                return False
            routes = json.loads(self.d.call("exec", container, "ip", "-j", "-4", "route"))
            check(all(r.get("dst") != "default" for r in routes), "实验节点出现默认路由")
            actual = {r["dst"] for r in routes if r.get("dev") == devices[0]}
            return actual.intersection(self.host_routes) == expected

        wait(name + " 的 TUN 路由应为 " + (", ".join(sorted(expected)) or "空"), matches)

    def flow(self, source, index, *, allowed=True, mapped=None):
        dst, _, _, _, ip = self.subnets[index]
        if mapped:
            ip = str(ipaddress.ip_network(mapped)[9])
        request = self.d.allow if allowed else self.d.deny
        for protocol in ("tcp", "udp"):
            request(source, ip, dst, protocol)

    def exercise(self):
        p = self.policy
        all_nodes = set(self.nodes)
        cloud, home = p["routes"][:2]
        a, b = cloud["cidr"], home["cidr"]
        cloud["enabled"] = home["enabled"] = True
        self.commit({"Ceres", "Aero-Gateway"})
        self.table("Atlas", a, b)
        self.flow("Atlas", 0)
        self.flow("Atlas", 1)
        passed("两个网关通告后，仅网关配置版本变化，Atlas 自动安装两条路由并通过 TCP 和 UDP 收发")

        tun = self.tun_indices({"Atlas": self.nodes["Atlas"]["ip"]})
        self.configure("Atlas", **selection(cloud["id"]))
        self.configure("Vega", **selection())
        self.configure("Nova", enable_manual_routes=False)
        self.commit({"Atlas", "Vega"})
        self.table("Atlas", a)
        self.table("Vega")
        self.flow("Atlas", 0)
        self.flow("Atlas", 1, allowed=False)
        self.flow("Vega", 0, allowed=False)
        self.d.allow("Vega", self.nodes["Atlas"]["ip"], "Atlas")
        passed("按 ID 选择与明确不接收均生效，空列表未阻断节点间虚拟 IP 通信")

        for name, ids in (("Atlas", [uid()]), ("Atlas", [cloud["id"]] * 2), ("Ceres", [cloud["id"]])):
            broken = copy.deepcopy(p)
            broken["overrides"][self.ids[name]] = dict(advanced=selection(*ids))
            self.rejected(broken)
        passed("预览和发布均拒绝悬空、重复、显式选择自身发布的路由 ID，版本保持不变")

        p["defaults"]["advanced"] = selection(home["id"])
        inherited = all_nodes - {"Atlas", "Vega", "Nova"}
        self.commit(inherited)
        self.table("Lyra", b)
        self.table("Atlas", a)
        self.table("Nova", a, b)
        self.table("Aero-Gateway")
        self.flow("Lyra", 1)
        self.flow("Lyra", 0, allowed=False)
        self.configure("Vega")
        self.commit({"Vega"})
        self.table("Vega", b)
        self.flow("Vega", 1)
        passed("网络默认按 ID 选择，网关排除自身，节点可独立指定、全部接收、恢复继承")

        # A fixed CIDR list without route_ids replaces the inherited selection.
        small = b.replace("/24", "/25")
        self.configure("Vega", routes=[small])
        self.configure("Atlas", **selection(cloud["id"], extra=[small]))
        self.commit({"Vega", "Atlas"})
        self.table("Vega", small)
        self.table("Atlas", a, small)
        self.flow("Vega", 1)
        self.flow("Atlas", 1)
        passed("原始 CIDR 覆盖默认路由选择，额外网段与勾选的路由同时生效")

        cloud["name"] = "Cloud LAN"
        self.commit(set())
        mapped = "10.229.10.0/24"
        cloud["mapped_cidr"] = mapped
        self.commit({"Atlas", "Ceres"})
        self.table("Atlas", mapped, small)
        self.table("Nova", mapped, b)
        self.flow("Atlas", 0, mapped=mapped)
        self.flow("Atlas", 0, allowed=False)
        cloud["enabled"] = False
        self.commit({"Atlas", "Ceres"})
        self.table("Atlas", small)
        self.flow("Atlas", 0, mapped=mapped, allowed=False)
        self.flow("Atlas", 1)
        cloud["enabled"] = True
        self.commit({"Atlas", "Ceres"})
        self.table("Atlas", mapped, small)
        self.flow("Atlas", 0, mapped=mapped)
        check(self.tun_indices({"Atlas": self.nodes["Atlas"]["ip"]}) == tun, "接收设置重建了 Atlas 的 TUN")
        passed("改名不下发，映射、停用和恢复仅更新目标网关及按 ID 接收者，接收端保持原 TUN")

        pool = "10.229.20.0/24"
        p["vpn_networks"] = [dict(id=uid(), name="Roaming", cidr=pool, enabled=True,
                                  portal_ids=[], clients=[])]
        self.commit(all_nodes)
        self.table("Atlas", mapped, small, pool)
        self.table("Nova", mapped, b, pool)
        self.table("Aero-Gateway", pool)
        check(self.api(self.base + "/policy")["overrides"][self.ids["Atlas"]]["advanced"]
              == selection(cloud["id"], extra=[small]), "VPN 派生路由被写入用户配置")
        del p["vpn_networks"]
        self.commit(all_nodes)
        self.table("Atlas", mapped, small)
        self.table("Nova", mapped, b)
        passed("独立 VPN 回程路由在自动和指定模式下均自动维护，撤回后原选择保持不变")

        # Delete a referenced route and its selection together, exactly as the UI does.
        previous = self.current()["revision"]
        p["routes"].remove(cloud)
        self.rejected(p)
        self.configure("Atlas", **selection(extra=[small]))
        self.commit({"Atlas", "Ceres"})
        self.table("Atlas", small)
        self.flow("Atlas", 0, mapped=mapped, allowed=False)
        self.flow("Atlas", 1)
        history = self.base + "/history/" + str(previous)
        restored = self.api(history + "/restore", "POST", dict(revision=self.current()["revision"]))
        check(set(restored["affected"]) == {self.ids["Atlas"], self.ids["Ceres"]}, "还原路由影响了其他节点")
        self.verify()
        self.table("Atlas", mapped, small)
        self.flow("Atlas", 0, mapped=mapped)
        self.commit({"Atlas", "Ceres"})
        self.table("Nova", b)
        passed("拒绝单独删除仍引用的路由，联合删除和历史恢复均同步处理映射、接收选择及实际业务")

        del p["defaults"]["advanced"]
        self.configure("Vega")
        self.configure("Atlas")
        self.commit(all_nodes - {"Nova"})
        self.table("Atlas", b)
        self.flow("Atlas", 1)
        self.egress(a, p["routes"][1]["cidr"])

    def egress(self, cloud, private):
        # The two unadvertised LANs are reachable from distinct gateway
        # containers only. No host or container default route is installed.
        check(self.subnets[2][2] == "Sol-Gateway", "出口实验网归属不符")
        exits = [self.nodes[n]["ip"] for n in ("Ceres", "Sol-Gateway")]
        for name in ("Ceres", "Sol-Gateway"):
            self.configure(name, enable_exit_node=True)
        self.configure("Atlas", exit_nodes=exits)
        self.commit({"Ceres", "Sol-Gateway", "Atlas"})
        self.table("Atlas", self.policy["routes"][0]["cidr"])
        self.flow("Atlas", 0, allowed=False)
        manual = selection(extra=[cloud, private])
        self.configure("Atlas", **manual, exit_nodes=exits)
        self.commit({"Atlas"})
        self.table("Atlas", cloud, private)
        self.flow("Atlas", 0)
        self.configure("Atlas", **manual, exit_nodes=exits[::-1])
        self.commit({"Atlas"})
        self.flow("Atlas", 2)
        self.flow("Atlas", 0, allowed=False)
        self.configure("Atlas", **manual, exit_nodes=[])
        self.commit({"Atlas"})
        self.flow("Atlas", 2, allowed=False)
        self.d.allow("Sol-Gateway", self.subnets[2][4], self.subnets[2][0])
        passed("选择出口未修改默认路由，额外网段指向 TUN 后按优先顺序经不同出口收发 TCP 和 UDP，清空后停止转发")


def run():
    sim.LAN = ipaddress.ip_network("10.236.208.0/24")
    sim.CTRL_IP = str(sim.LAN[2])
    with sim.environment() as d:
        lab = RoutingLab(d)
        lab.prepare()
        lab.exercise()
        for name in d.containers:
            d.isolated(name)
    report = sim.WORK / (sim.RUN + "-routes.json")
    with report.open("x") as out:
        json.dump(dict(image=d.image, checks=sim.CHECKS), out, ensure_ascii=False, indent=2)
    print("路由验收报告", report)


if __name__ == "__main__":
    os.umask(0o077)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, signal.default_int_handler)
    run()
