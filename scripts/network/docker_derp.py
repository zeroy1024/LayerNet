#!/usr/bin/env python3
"""Offline DERP policy and TLS dial drill with the unmodified Linux ET 2.7.2 release."""
import copy
import ipaddress
import json
import os
import signal
import time

import docker_lab as sim
from docker_lab import check, passed, wait

# A private fixture presents an untrusted certificate. Record only the source
# addresses of TLS attempts. Never disable certificate verification or count
# this as an established DERP session.
TLS_FIXTURE = """
import ipaddress, socket, ssl, subprocess, sys
ip = sys.argv[1]
ipaddress.ip_address(ip)
subprocess.run(['openssl','req','-x509','-newkey','rsa:2048','-nodes','-days','1',
                '-subj','/CN=layernet.invalid','-addext','subjectAltName=IP:'+ip,
                '-addext','basicConstraints=critical,CA:FALSE','-addext','extendedKeyUsage=serverAuth',
                '-keyout','/tmp/test.key','-out','/tmp/test.crt'],check=True)
ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
ctx.load_cert_chain('/tmp/test.crt','/tmp/test.key')
with socket.create_server((ip,18443)) as server, open('/tmp/dials','x') as out:
    while True:
        conn, (addr,port) = server.accept()
        with conn:
            conn.settimeout(3)
            try:
                hello = conn.recv(6, socket.MSG_PEEK | socket.MSG_WAITALL)
                if len(hello) != 6 or hello[:2] != bytes((22, 3)) or hello[5] != 1:
                    print(addr, 'not-client-hello', flush=True, file=out)
                    continue
                with ctx.wrap_socket(conn,server_side=True):
                    print('unexpected-success',flush=True,file=out)
            except ssl.SSLError as error:
                print(addr,error.reason or type(error).__name__,flush=True,file=out)
            except OSError as error:
                print(addr,type(error).__name__,flush=True,file=out)
"""


def run():
    sim.LAN = ipaddress.ip_network("10.236.215.0/24")
    sim.CTRL_IP = str(sim.LAN[2])
    with sim.environment() as d:
        lab = sim.Lab(d)
        for i, route in enumerate(lab.policy["routes"]):
            route["cidr"] = f"10.234.{i}.0/24"
        lab.setup()
        relay = str(sim.LAN[30])
        d.launch("derp", lab.bridge, relay)
        d.start("derp", "-c", TLS_FIXTURE, relay)
        wait("测试端点监听", lambda: d.call("exec", d.containers["derp"], "python3", "-c",
             "import pathlib;print(int(pathlib.Path('/tmp/dials').exists()))") == "1", 10)

        def dials():
            records = d.call("exec", d.containers["derp"], "cat", "/tmp/dials").splitlines()
            # rustls can close after validation without sending a TLS alert.
            # Also verify the official client's own DERP handshake error.
            check(all(event.split()[-1] in ("TLSV1_ALERT_UNKNOWN_CA", "SSLV3_ALERT_CERTIFICATE_UNKNOWN",
                                             "SSLZeroReturnError", "SSLEOFError", "UNEXPECTED_EOF_WHILE_READING") for event in records),
                  f"临时测试证书未按预期被拒绝，TLS 结果 {set(event.split()[-1] for event in records)}")
            return [line.split()[0] for line in records]

        def overlays():
            rows = lab.api(lab.base + "/telemetry")["nodes"]
            result = set()
            for row in rows:
                stats = row.get("stats") or {}
                if stats.get("derp_overlay"):
                    result.add(row["id"])
                check(not any(route.get("via_derp") for route in stats.get("routes", [])),
                      "未建立 DERP 连接时显示了经 DERP 的路由")
                check(not any(peer.get("protocol") == "ring" for peer in stats.get("peers", [])),
                      "内部通道不应计入节点直连")
            # A missing report during rebuild is not confirmation that the overlay is gone.
            if len(rows) != len(lab.nodes) or not all(row["online"] and row["stats"] for row in rows):
                return None
            return result

        def invalid(policy):
            lab.api(lab.base + "/preview", "POST", dict(revision=lab.current()["revision"],
                    policy=policy), expected=(422,))

        versions = lab.versions()
        path = lab.base + "/derp-map"
        for source in ("https://127.0.0.1/map", "https://" + relay + "/", "http://relay.example/map"):
            lab.api(path, "POST", dict(source=source), expected=(422,))
        payload = dict(Regions={"1": dict(RegionID=1, RegionName="隔离区", Nodes=[
            dict(RegionID=1, HostName=relay, DERPPort=18443),
            dict(RegionID=1, HostName=relay, DERPPort=18443),
            dict(RegionID=1, HostName=relay, STUNOnly=True)])})
        result = lab.api(path, "POST", dict(source=json.dumps(payload)))
        url = f"derp://{relay}:18443"
        check(result == dict(endpoints=[dict(url=url, region="隔离区", enabled=True)], skipped=2),
              "DERP Map 转换结果错误")
        original = copy.deepcopy(lab.policy)
        policy = lab.policy
        derp = dict(enabled=True, endpoints=result["endpoints"])
        invalid(dict(policy, peers=[url]))
        invalid(dict(policy, network_options=dict(secure_mode=False, derp=derp)))
        invalid(dict(policy, network_options=dict(secure_mode=True, derp=dict(derp, endpoints=[]))))
        invalid(dict(policy, network_options=dict(secure_mode=True, derp=dict(derp, endpoints=[
            dict(url=url, enabled=True), dict(url=url + "/", enabled=False)]))))
        check(versions == lab.versions() and not dials(), "预览改变了网络版本或启动了中继")
        passed("地图解析、区域、去重、只读导入和安全模式约束正确")

        derp["enabled"] = False
        policy["network_options"] = dict(derp=derp)
        check(not lab.publish() and not dials(), "仅保存未开启的中继不应影响节点")
        lab.use_manual_peer("Ceres")
        grant = lab.nodes["Atlas"]["id"]
        policy["network_options"].update(secure_mode=True, credentials={
            grant: dict(expiry_unix=int(time.time()) + 3600, allow_relay=False, reusable=True)})
        check(len(lab.publish()) == 8, "安全模式影响范围错误")
        enabled_ids = {node["id"] for node in lab.nodes.values()} - {grant}
        derp["enabled"] = True
        check(set(lab.publish()) == enabled_ids, "DERP 应仅下发给正式网络身份的节点")
        expected = {ip for name, ip in lab.hosts.items() if name != "Atlas"}
        wait("7 个正式节点发起 TLS 且拒绝未受信证书", lambda: set(dials()) == expected, 35)
        def rejected(name):
            return d.execute(name, "-c", """from pathlib import Path
lines = Path('/tmp/main.log').read_text(errors='replace').splitlines()
print(any('DERP dial failed' in line and 'HTTPS handshake failed' in line for line in lines))
""")[1] == "True"
        wait("客户端逐一确认 DERP 握手失败", lambda: all(sim.parallel(rejected,
             [name for name in lab.nodes if name != "Atlas"])), 15)
        wait("7 个正式节点均上报本机 Overlay", lambda: overlays() == enabled_ids, 35)
        passed("7 个正式节点完成 DERP 回读并发起 TLS，凭证节点无拨号，客户端拒绝不受信证书")
        d.allow("Atlas", lab.nodes["Ceres"]["ip"], "Ceres", budget=35)
        d.allow("Lyra", lab.nodes["Nova"]["ip"], "Nova", "udp", budget=35)
        lab.mesh("DERP 握手未通过时，")
        check(overlays() == enabled_ids and set(dials()) == expected, "有节点的中继上报或拨号范围错误")
        passed("中继不可达时未误报 DERP 路由，直连仍可用")
        addresses = {name: n["ip"] for name, n in lab.nodes.items()}
        indices = lab.tun_indices(addresses)
        before_nodes = lab.versions()[1]
        derp["endpoints"][0]["region"] = "新名称"
        derp["endpoints"].append(dict(url=f"derp://{relay}:18444", enabled=False))
        check(not lab.publish() and indices == lab.tun_indices(addresses), "改地区或保存停用地址重建了实例")
        revision, node_versions = lab.versions()
        check(node_versions == before_nodes, "地区修改导致节点版本变化")
        history = lab.base + "/history/" + str(revision)
        check(lab.api(history)["snapshot"]["policy"]["network_options"]["derp"] == derp,
              "历史版本未保存 DERP 配置")
        passed("地区及停用地址写入历史，节点版本和虚拟接口不变")
        derp["enabled"] = False
        check(set(lab.publish()) == enabled_ids, "DERP 关闭影响范围错误")
        wait("停用后八台客户端均确认内部通道消失", lambda: overlays() == set(), 25)
        prior = dials()
        # Finish the first rebuild before changing the membership again.
        lab.verify_gateway()
        lab.policy = original
        lab.publish()
        lab.verify_gateway()
        # Gateway carries signaling only. Replacing the temporary credential
        # rebuilds the peers, which establish their direct channels separately.
        lab.wait_direct_mesh("移除 DERP 和凭证后，")
        lab.mesh("移除 DERP 和凭证后，")
        check(prior == dials(), "停用后仍有 DERP 拨号")
        for name in d.containers:
            d.isolated(name)
    report = sim.WORK / (sim.RUN + "-derp.json")
    report.write_text(json.dumps(dict(image=d.image, checks=sim.CHECKS), ensure_ascii=False, indent=2))
    print("DERP 验收报告", report)


if __name__ == "__main__":
    os.umask(0o077)
    for sig in (signal.SIGTERM, signal.SIGHUP):
        signal.signal(sig, signal.default_int_handler)
    run()
