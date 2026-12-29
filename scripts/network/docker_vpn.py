#!/usr/bin/env python3
"""Two independent VPN pools, two ET gateways and two real Linux WireGuard clients."""
import ipaddress
import json
import os
import signal
import subprocess
import sys
import time

sys.dont_write_bytecode = True
import docker_lab as sim
from docker_lab import check, passed, uid, wait

NODE = "Atlas"
PROTOCOLS = ("tcp", "udp")


def portal(lab, name, port):
    return dict(id=uid(), name="VPN " + name, node_id=lab.nodes[name]["id"], enabled=True,
                listen_port=port, endpoint=f"{lab.hosts[name]}:{port}", clients=[])


def verify_routes(lab, networks, proxy):
    # Read the ordinary node's Linux routing table. Only ET may install routes here.
    d = lab.d
    expected = {n["cidr"] for n in networks if n["enabled"]} | {proxy}
    inspected = {n["cidr"] for n in networks} | {proxy}

    def matches():
        links = json.loads(d.call("exec", d.containers[NODE], "ip", "-j", "-4", "addr"))
        tun = {link["ifname"] for link in links if "POINTOPOINT" in link["flags"]
               and any(addr["local"] == lab.nodes[NODE]["ip"] for addr in link["addr_info"])}
        table = json.loads(d.call("exec", d.containers[NODE], "ip", "-j", "-4", "route"))
        found = {r["dst"]: r.get("dev") for r in table if r.get("dst") in inspected}
        return len(tun) == 1 and set(found) == expected and set(found.values()) == tun

    wait("Atlas 的 ET 虚拟网卡路由 " + ", ".join(sorted(expected)), matches)


def verify_status(lab, gateways, devices):
    def matches():
        entries = lab.api(lab.base + "/telemetry")["nodes"]
        live = {n["id"]: n["stats"] for n in entries if n["online"] and n["stats"]}
        for gate in gateways:
            if gate["node_id"] not in live:
                return False
            vpn = live[gate["node_id"]].get("vpn", {})
            wanted = {c["id"]: c["ip"] for c in devices if c["portal_id"] == gate["id"]}
            if set(vpn) != set(wanted) or any(
                vpn[key]["ip"] != ip or vpn[key]["state"] != "online" for key, ip in wanted.items()
            ):
                return False
        return True
    wait("两入口分别只上报当前分配的在线设备及其地址", matches)


def exercise(lab):
    d = lab.d
    node_ip = lab.nodes[NODE]["ip"]
    proxy = lab.policy["routes"][0]
    target, _, _, _, target_ip = lab.subnets[0]
    proxy["enabled"] = True
    lab.publish()

    def check_proxy(name):
        for protocol in PROTOCOLS:
            d.allow(name, target_ip, target, protocol)

    check_proxy(NODE)
    passed("启用 VPN 前，Atlas 已能通过 Ceres 访问独立代理子网的 TCP、UDP 服务")
    a, b = portal(lab, "Aero-Gateway", 51820), portal(lab, "Sol-Gateway", 51821)
    mobile = dict(id=uid(), name="mobile", enabled=True, ip="10.203.32.8", portal_id=a["id"])
    laptop = dict(id=uid(), name="laptop", enabled=True, ip="10.203.33.8", portal_id=a["id"])
    first = dict(id=uid(), name="Roaming", cidr="10.203.32.0/24", enabled=True,
                 portal_ids=[a["id"], b["id"]], clients=[mobile])
    second = dict(id=uid(), name="Office", cidr="10.203.33.0/28", enabled=True,
                  portal_ids=[a["id"]], allowed_ips=[node_ip + "/32", proxy["cidr"]], clients=[laptop])
    defaults = [lab.draft["cidr"], first["cidr"], proxy["cidr"]]
    lab.policy["vpn"] = [a, b]
    lab.policy["vpn_networks"] = networks = [first, second]
    lab.publish()
    verify_routes(lab, networks, proxy["cidr"])
    for index, client in enumerate((mobile, laptop), 45):
        peer = client["name"]
        d.launch(peer, lab.bridge, str(sim.LAN[index]), wg=True)
        d.start(peer, sim.PROBE, "serve", peer)
        for protocol in PROTOCOLS:
            d.deny(peer, node_ip, NODE, protocol)

    def path(client):
        return lab.base + "/vpn/" + client["id"] + "/profile"

    def install(client, gate, routes, profile=None):
        if profile is None:
            def download():
                reply = lab.api(path(client), "POST", {}, expected=(200, 409))
                return reply.get("config")
            profile = wait(client["name"] + " 等待当前入口配置", download).encode()
        d.execute(client["name"], sim.WG, "up-routes", gate["endpoint"], client["ip"], *routes,
                  data=profile)
        return profile

    def state(client):
        return json.loads(d.execute(client["name"], sim.WG, "status")[1])

    def traffic(client, *, blocked=False):
        request = d.deny if blocked else d.allow
        for protocol in PROTOCOLS:
            request(client["name"], node_ip, NODE, protocol)
            request(NODE, client["ip"], client["name"], protocol)
        if not blocked:
            stats = state(client)
            check(all(stats[k] > 0 for k in ("handshake", "rx", "tx")), client["name"] + " 无有效握手或传输")

    def down(client):
        d.execute(client["name"], sim.WG, "down")

    def connected():
        traffic(mobile)
        traffic(laptop)
        check_proxy(NODE)
        check_proxy(mobile["name"])
        check_proxy(laptop["name"])
        verify_status(lab, (a, b), (mobile, laptop))

    profile = install(mobile, a, defaults)
    install(laptop, a, second["allowed_ips"])
    connected()
    passed("两个独立 VPN 网段共用入口 A，默认与网络自定义 AllowedIPs 均符合预期，两终端与 Atlas "
           "分别主动发起 TCP、UDP 并收到回显，三方均能访问原代理子网")
    for old, new, label in ((a, b, "A → B"), (b, a, "B → A")):
        mobile["portal_id"] = new["id"]
        changed = lab.publish()
        check(set(changed) == {old["node_id"], new["node_id"]}, "切换影响了无关节点")
        traffic(mobile, blocked=True)
        # Recreate the client interface to distinguish a new handshake from cached state.
        down(mobile)
        install(mobile, old, defaults, profile)
        for protocol in PROTOCOLS:
            d.deny(mobile["name"], node_ip, NODE, protocol)
        check(state(mobile)["handshake"] == 0, "旧入口仍接受切换前的配置")
        traffic(laptop)
        down(mobile)
        profile = install(mobile, new, defaults)
        connected()
        passed(f"{label} 旧连接双向失效，重新导入旧配置未握手。换用新配置后 10.203.32.8 双向 TCP、UDP "
               "恢复，入口状态一致，另一终端无需重配且代理子网仍可达")

    # Both devices retain the same client routes throughout the ACL test.
    # The pool CIDR is matched at Atlas. The reverse rule must follow the
    # device's fixed IP to the new gateway without editing either rule.
    rules = lab.policy["firewall"]["rules"]
    rules.extend([
        dict(id=uid(), enabled=True, name="Pool to host", sources=[first["cidr"]],
             destinations=[node_ip], protocols=["tcp"], ports="38401", action="deny"),
        dict(id=uid(), enabled=True, name="Host to client", sources=[node_ip],
             destinations=[mobile["ip"]], protocols=["udp"], ports="38402", action="deny"),
    ])
    lab.publish()

    def check_firewall():
        d.allow(mobile["name"], node_ip, NODE, "udp")
        d.allow(NODE, mobile["ip"], mobile["name"], "tcp")
        d.deny(mobile["name"], node_ip, NODE, "tcp")
        d.deny(NODE, mobile["ip"], mobile["name"], "udp")
        traffic(laptop)

    check_firewall()
    for gate in (b, a):
        mobile["portal_id"] = gate["id"]
        changed = lab.publish()
        check(set(changed) == {a["node_id"], b["node_id"]}, "保留规则切换入口时只应更新新旧网关")
        down(mobile)
        install(mobile, gate, defaults)
        check_firewall()
    passed("保留两条规则切换 A → B → A，仅新旧网关更新，两方向限制均继续生效")
    del rules[-2:]
    lab.publish()
    traffic(mobile)
    passed("按 VPN 网段限制到 Atlas 的 TCP，按单台设备 IP 限制反向 UDP，另一地址池保持可达，移除规则后双向恢复")

    laptop["allowed_ips"] = [node_ip + "/32"]
    lab.publish()
    down(laptop)
    install(laptop, a, laptop["allowed_ips"])
    traffic(laptop)
    for protocol in PROTOCOLS:
        d.deny(laptop["name"], target_ip, target, protocol)
    check_proxy(mobile["name"])
    passed("设备 AllowedIPs 覆盖网络默认值，laptop 仅将指定的 Atlas 路由到 VPN，mobile 仍能访问代理子网")

    mobile["enabled"] = False
    lab.publish()
    lab.api(path(mobile), "POST", {}, expected=(404,))
    traffic(mobile, blocked=True)
    traffic(laptop)
    verify_status(lab, (a, b), (laptop,))
    passed("停用 mobile 后配置不可下载，已有连接双向失效，共用入口的 laptop 保持双向通信")
    second["enabled"] = False
    lab.publish()
    lab.api(path(laptop), "POST", {}, expected=(404,))
    traffic(laptop, blocked=True)
    verify_routes(lab, networks, proxy["cidr"])
    first["enabled"] = False
    lab.publish()
    verify_routes(lab, networks, proxy["cidr"])
    check_proxy(NODE)
    passed("依次禁用两个 VPN 网络，对应的 TUN 路由逐条撤回，laptop 无法通信或下载配置，原代理路由仍可用")


def main():
    start = time.monotonic()
    sim.LAN = ipaddress.ip_network("10.236.209.0/24")
    sim.CTRL_IP = str(sim.LAN[2])
    with sim.environment() as d:
        lab = sim.Lab(d)
        for index, route in enumerate(lab.policy["routes"]):
            route["cidr"] = f"10.227.{index}.0/24"
        lab.setup()
        exercise(lab)
        for name in d.containers:
            d.isolated(name)
        passed("复核所有容器均无外部默认路由")
    report = sim.WORK / (sim.RUN + "-vpn.json")
    with report.open("x") as stream:
        json.dump(dict(image=d.image, seconds=round(time.monotonic() - start, 1), checks=sim.CHECKS),
                  stream, ensure_ascii=False, indent=2)
    print("VPN 验收报告", report)


if __name__ == "__main__":
    os.umask(0o077)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, signal.default_int_handler)
    try:
        main()
    except (KeyboardInterrupt, OSError, RuntimeError, subprocess.TimeoutExpired) as error:
        sys.exit(str(error) or "已中止")
