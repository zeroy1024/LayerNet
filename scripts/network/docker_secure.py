#!/usr/bin/env python3
"""Managed-mode admission, online revocation and re-enrollment. Docker internal bridges only."""
import ipaddress
import json
import os
import signal
import time

import docker_lab as sim
from docker_lab import CONTROL, FIX, check, passed, wait


def connections(d):
    # Observe both management and Gateway sockets. A browser badge may be one telemetry
    # period behind, and peer-to-peer channels deliberately survive revocation.
    rows = d.call("exec", d.containers[CONTROL], "ss", "-Htn", "state", "established",
                  "( sport = :22020 )")
    return {row.split()[-1] for row in rows.splitlines() if row.strip()}


def peer_key(d, name, address):
    rows = json.loads(d.call("exec", d.containers[name], "easytier-cli", "-v", "-o", "json", "peer", "list"))
    for row in rows:
        route = row["route"]
        if route.get("ipv4_addr") is None or route.get("cost") != 1:
            continue
        addr = route["ipv4_addr"]["address"]["addr"]
        if str(ipaddress.ip_address(addr)) != address:
            continue
        for link in (row.get("peer") or {}).get("conns", []):
            check(link.get("secure_auth_level") == "NetworkSecretConfirmed", "实际链路未通过安全认证")
            return link.get("noise_remote_static_pubkey")
    return None


def run():
    sim.LAN = ipaddress.ip_network("10.236.211.0/24")
    sim.CTRL_IP = str(sim.LAN[2])
    address = sim.CTRL_IP + ":22020"
    with sim.environment() as d:
        lab = sim.Lab(d)
        for i, route in enumerate(lab.policy["routes"]):
            route["cidr"] = f"10.230.{i}.0/24"
        lab.setup()
        target = "Atlas"
        node = lab.nodes[target]
        path = lab.base + "/nodes/" + node["id"]
        previous = lab.current()["revision"]

        def entry():
            return next(item for item in lab.current()["nodes"] if item["id"] == node["id"])

        def active():
            return peer_key(d, "Ceres", node["ip"])

        def other_sessions(endpoints):
            return {pair for pair in endpoints if not pair.startswith(lab.hosts[target] + ":")}

        def paired(endpoints, hosts):
            return len(endpoints) == 2 * len(hosts) and all(
                sum(pair.startswith(host + ":") for pair in endpoints) == 2 for host in hosts)

        def remaining_paired():
            return paired(other_sessions(connections(d)), set(lab.hosts.values()) - {lab.hosts[target]})

        prior = wait("客户端确认 Noise 安全握手", active)
        lab.verify_gateway()
        before = connections(d)
        check(paired(before, lab.hosts.values()), "应有八组管理和 Gateway 连接")
        retained = other_sessions(before)
        passed("强制安全模式生效，8 个正式节点均已建立独立的管理和 Gateway 连接")
        lab.api(path+"/revoke", "POST", {"revision": previous-1}, (409,))
        check(connections(d) == before, "旧版本撤销影响当前连接")
        start = time.monotonic()
        lab.api(path+"/revoke", "POST", {"revision": previous}, (204,))
        elapsed = (time.monotonic()-start)*1000
        after = connections(d)
        # The official client immediately retries on the shared port. Both
        # original sockets must already be closed when revocation returns.
        check(not (after & (before - retained)), "撤销后仍有原管理或 Gateway 连接")
        check(other_sessions(after) == retained, "撤销时误断其它节点")
        current = entry()
        check(current["revoked"] and not current["online"], "撤销后仍有管理授权")
        passed(f"在线撤销返回时 22020 已断开，另外 7 组连接未重建，含 Docker CLI 的请求耗时 {elapsed:.1f} ms")
        lab.api(lab.base+f"/history/{previous}/restore", "POST", {"revision": lab.current()["revision"]})
        previous_attempts = after - retained
        for _ in range(5):
            time.sleep(1)
            now = connections(d)
            check(other_sessions(now) == retained, "其他节点的连接发生变化")
            check(not previous_attempts.intersection(now), "被撤销的客户端重新建立了持久连接")
            previous_attempts = now - retained
            check(entry()["revoked"] and not entry()["online"],
                  "旧版本恢复或旧客户端重连重新获得授权")
        passed("旧客户端持续运行，历史策略恢复和后续心跳均未恢复管理或 Gateway 授权")

        d.execute(CONTROL, FIX, "stop")
        d.call("exec", "-d", "-e", "LAYERNET_ET_ADDR="+address,
               d.containers[CONTROL], "python3", "-B", FIX, "controller")
        wait("控制面重启", lambda: lab.api("/networks", starting=True), 15)
        wait("其余七台重连", remaining_paired, 40)
        check(entry()["revoked"] and not entry()["online"], "控制面重启恢复了旧授权")
        passed("重启后已撤销身份仍失效，其余 7 台重连成功")

        issued = lab.api(path+"/rotate", "POST", {"revision": lab.current()["revision"]})
        time.sleep(3)
        check(not entry()["online"] and remaining_paired(), "重新授权恢复了旧身份")
        d.execute(target, FIX, "stop")
        d.execute(target, "-c", "from pathlib import Path; Path('/tmp/url').rename('/tmp/retired-url')")
        d.execute(target, FIX, "enroll", sim.CTRL_IP, data=issued["token"].encode())
        d.start(target, FIX, "node")
        lab.verify()
        lab.verify_gateway()
        wait("新节点密钥与旧身份不同", lambda: (key := active()) and key != prior, 35)
        check(not entry()["revoked"] and paired(connections(d), lab.hosts.values()), "重发后 Gateway 未恢复")
        d.allow("Ceres", node["ip"], target)
        d.allow(target, lab.nodes["Ceres"]["ip"], "Ceres", "udp")
        passed("重新授权轮换节点身份，官方客户端重新接入，8 条 Gateway 连接和 TCP/UDP 通信正常")
        for name in d.containers:
            d.isolated(name)
    report = sim.WORK / (sim.RUN+"-secure.json")
    with report.open("x") as out:
        json.dump(dict(image=d.image, checks=sim.CHECKS, revoke_api_ms=elapsed), out,
                  ensure_ascii=False, indent=2)
    print("安全模式与撤销验收报告", report)


if __name__ == "__main__":
    os.umask(0o077)
    for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, signal.default_int_handler)
    run()
