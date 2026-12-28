#!/usr/bin/env python3
"""Start the development preview. --acceptance explicitly selects the old disposable lab."""
from pathlib import Path
import argparse
import os
import secrets
import signal
import socketserver
import subprocess
import tempfile

import docker_lab as sim
from preview_data import STREAM, demo_policy

# No published container ports. A short-lived docker exec process for each
# connection transports the HTTP stream to the controller's loopback socket.
PIPE = """
import os,select,socket
with socket.create_connection(('127.0.0.1',18080)) as web:
    while True:
        ready,_,_=select.select([0,web],[],[])
        if web in ready:
            chunk=web.recv(65536)
            if not chunk:break
            data=memoryview(chunk)
            while data:data=data[os.write(1,data):]
        if 0 in ready:
            chunk=os.read(0,65536)
            if not chunk:break
            web.sendall(chunk)
"""


class Host(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True
    request_queue_size = 32


class Relay(socketserver.BaseRequestHandler):
    def handle(self):
        subprocess.run(["docker", "exec", "-i", self.server.control, "python3", "-B", "-c", PIPE],
                       stdin=self.request, stdout=self.request, stderr=subprocess.DEVNULL,
                       env=self.server.docker_env)


def wait_for_topology(lab):
    # A gateway can acknowledge its new configuration before its channels
    # have reconnected. Only consider managed peers (exclude VPN devices).
    def connected():
        reports = lab.api(lab.base + "/telemetry")["nodes"]
        live = [n["stats"] for n in reports if n["online"] and n["stats"]]
        ids = {s["peer_id"] for s in live}
        if None in ids or len(ids) != len(lab.nodes):
            return False
        return all(ids - {s["peer_id"]} <= {p["peer_id"] for p in s["peers"]} for s in live)

    sim.wait("预览拓扑双向确认", connected)
    sim.passed("配置下发后，28 对直连均已由两端上报")


def seed(lab):
    for route in lab.policy["routes"]:
        route["enabled"] = True
    lab.publish()
    demo_policy(lab.policy, lab.nodes, lab.hosts)
    pools = lab.policy["vpn_networks"]
    primary = lab.policy["vpn"][0]
    addr = lab.nodes["Atlas"]["ip"]
    lab.publish()
    docker = lab.d
    for index, pool in enumerate(pools, 45):
        device = pool["clients"][0]
        peer = device["name"]
        docker.launch(peer, lab.bridge, str(sim.LAN[index]), wg=True)
        docker.start(peer, sim.PROBE, "serve", peer)
        profile = lab.api(lab.base + "/vpn/" + device["id"] + "/profile", "POST", {})["config"]
        docker.execute(peer, sim.WG, "up", primary["endpoint"], device["ip"], addr, data=profile.encode())
        del profile
        docker.allow(peer, addr, "Atlas", budget=25)
        docker.allow("Atlas", device["ip"], peer)
    for name in docker.containers:
        docker.isolated(name)
    wait_for_topology(lab)
    for proto in ("tcp", "udp"):
        docker.allow("Ceres", sim.LOCAL, "Orion", proto, mapped=True)
    for target, _, _, _, ip in lab.subnets:
        docker.allow("Vega", ip, target)
    sim.passed("两个独立 VPN 地址池共用入口，终端与 Atlas 双向连通，两条服务、五个子网目标可达")
    lab.mesh("预览环境，")


def traffic(lab):
    names = list(lab.nodes)
    secrets.SystemRandom().shuffle(names)
    addresses = [lab.nodes[name]["ip"] for name in names]

    def launch(i):
        others = addresses[i + 1:] + addresses[:i]
        lab.d.start(names[i], "-c", STREAM, addresses[i], i, *others)

    baseline = {n["id"]: n["updated_at"] for n in lab.api(lab.base + "/telemetry")["nodes"]}
    sim.parallel(launch, range(len(names)))

    # ET reports each end independently. Retain observations across polls,
    # since the first eight transfers are staggered over several samples.
    sent, received = set(), set()

    def rate(entry, peer, key):
        if entry["updated_at"] <= baseline[entry["id"]]:
            return 0
        return sum(p[key] or 0 for p in entry["stats"]["peers"] if p["peer_id"] == peer["stats"]["peer_id"])

    def measured():
        reports = {n["id"]: n for n in lab.api(lab.base + "/telemetry")["nodes"] if n["online"] and n["stats"]}
        entries = [reports.get(lab.nodes[name]["id"]) for name in names]
        if not all(entries):
            return False
        for i, target in enumerate(entries):
            source = entries[i - 1]
            if rate(source, target, "tx_bytes_per_sec") > 512:
                sent.add(names[i - 1])
            if rate(target, source, "rx_bytes_per_sec") > 512:
                received.add(names[i])
        return len(sent) == len(received) == len(names)

    try:
        sim.wait("八节点 UDP 演示流量双端上报", measured, 35)
    except RuntimeError:
        print("未测到发出", sorted(set(names) - sent), "未测到接收", sorted(set(names) - received), flush=True)
        raise
    sim.passed("八台节点均已上报演示流量的发送与接收速率，后续轮换对端")


def preview(with_traffic=False):
    os.umask(0o077)
    for sig in (signal.SIGHUP, signal.SIGTERM):
        signal.signal(sig, signal.default_int_handler)
    with Host(("127.0.0.1", 4173), Relay) as server, sim.environment() as docker, \
            tempfile.TemporaryDirectory(dir=sim.WORK, prefix="preview-" + sim.RUN + "-") as folder:
        password = Path(folder) / "admin.txt"
        with password.open("x") as stream:
            stream.write(secrets.token_hex(32))
        lab = sim.Lab(docker)
        lab.setup(preview_admin=password.read_bytes())
        seed(lab)
        if with_traffic:
            traffic(lab)
        server.control = docker.containers[sim.CONTROL]
        server.docker_env = docker.env
        print("就绪", sim.RUN, "http://127.0.0.1:4173/", password, flush=True)
        server.serve_forever()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--traffic", action="store_true", help="在八个测试节点间轮换发送少量 UDP 演示流量")
    parser.add_argument("--acceptance", action="store_true", help="显式运行旧版一次性拓扑验收并保留控制台")
    args = parser.parse_args()
    if not args.acceptance:
        os.execvp("make", ["make", "-C", str(sim.ROOT), "traffic" if args.traffic else "preview"])
    try:
        preview(args.traffic)
    except KeyboardInterrupt:
        print("已关闭预览")
