#!/usr/bin/env python3
"""Isolated ET 2.7.2 advanced policy acceptance. No host routes or published ports."""
import copy
import ipaddress
import json
import os
import time
import signal
import docker_lab as sim
from docker_lab import check, passed, wait

SOCKS_TEST = """
import socket
s=socket.create_connection(('127.0.0.1',39081),3)
s.sendall(bytes.fromhex('050100'))
assert s.recv(2)==bytes.fromhex('0500')
s.sendall(bytes.fromhex('05010001')+socket.inet_aton('10.42.0.37')+(38401).to_bytes(2,'big'))
assert s.recv(10)[:2]==bytes.fromhex('0500')
nonce=b'1234567890abcdef'*2
s.sendall(b'LayerNet/1 probe '+nonce+b'\\n')
assert s.recv(256)==b'LayerNet/1 reply Ceres '+nonce+b'\\n'
"""

def leases(lab):
    # ET chooses leases after it has learned the subnet. Do not mistake a
    # matching static address or an accepted launch RPC for a verified lease.
    requested=dict(lab.policy,network_options=dict(client_dhcp=True))
    change=dict(revision=lab.current()["revision"],policy=requested)
    preview=lab.api(lab.base+"/preview","POST",change)
    check(list(preview["impacts"].values()).count("rebuild")==8,"DHCP 切换必须重建所有实例")
    lab.api(lab.base+"/policy","PUT",change)
    def read():
        net=lab.current()
        check(net.get("client_dhcp"),"服务器未标记客户端 DHCP")
        nodes=net["nodes"]
        for n in nodes:
            if n["state"]=="error":
                raise RuntimeError(n["name"]+" · "+n["error"])
            check(n["ip"]==lab.nodes[n["name"]]["ip"],"覆盖了预留地址")
        if not all(n["state"]=="applied" and n["revision"]==n["applied_revision"] for n in nodes):
            return None
        live={n["name"]:n["observed_ip"] for n in nodes}
        if len(set(live.values()))!=8:
            return None
        return live
    live=wait("八个不同的 DHCP 租约",read,65)
    check(all(ipaddress.ip_address(ip) in ipaddress.ip_network(lab.draft["cidr"]) for ip in live.values()),"DHCP 网段不符")
    lab.tun_indices(live)
    lab.d.allow("Atlas",live["Ceres"],"Ceres")
    lab.d.allow("Ceres",live["Atlas"],"Atlas","udp")
    check(len(lab.publish())==8,"恢复固定地址没有影响全部实例")
    lab.tun_indices({name:n["ip"] for name,n in lab.nodes.items()})
    passed("DHCPv4 实测 8 个独立租约，运行地址、TUN 和双向回显匹配，恢复预留地址成功")


def run():
    # A separate set of private bridges allows the current preview to stay up.
    sim.LAN = ipaddress.ip_network("10.236.213.0/24")
    sim.CTRL_IP = str(sim.LAN[2])
    with sim.environment() as d:
        lab = sim.Lab(d)
        for i,route in enumerate(lab.policy["routes"]):
            route["cidr"] = f"10.232.{i}.0/24"
        lab.setup()
        leases(lab)
        p = lab.policy
        original = copy.deepcopy(p)
        node = lab.nodes["Atlas"]["id"]
        def change(settings, expect=None):
            p["overrides"][node] = dict(advanced=settings)
            affected = lab.publish()
            if expect is not None:
                check(set(affected)==set(expect), "实际影响范围与预期不同")
        def invalid(policy):
            lab.api(lab.base+"/preview", "POST", dict(revision=lab.current()["revision"], policy=policy), expected=(400,422))
        for bad in [dict(socks5_port=11010),dict(listener_urls=["udp://0.0.0.0:22","quic://0.0.0.0:22"]),
                    dict(exit_nodes=["10.42.0.250"]),dict(instance_recv_bps_limit="18446744073709551616"),
                    dict(routes=["10.1.1.1/24"]),dict(encryption_algorithm="invalid")]:
            invalid({**p,"overrides":{node:{"advanced":bad}}})
        invalid({**p,"network_options":{"dns":{"domain":"."}}})
        passed("拒绝监听冲突、无效出口、限速溢出、错误网段、未知加密算法和错误域名")
        change(dict(enable_udp_fec=False), [])
        p["defaults"]["advanced"]=dict(enable_udp_fec=True)
        check(set(lab.publish())=={n["id"] for n in lab.nodes.values()}-{node},"显式关闭未保留")
        del p["overrides"][node]
        check(lab.publish()==[node],"恢复继承影响了其他节点")
        passed("关闭覆盖与缺省严格区分，默认 FEC 变更只影响 7 台，恢复继承只影响 1 台")
        del p["defaults"]["advanced"]
        lab.publish()
        custom=dict(listener_urls=["tcp://0.0.0.0:14115","udp://0.0.0.0:14116"],
                    dev_name="lnadv0", multi_thread=False, enable_udp_fec=True, enable_udp_fec_kcp=True,
                    enable_udp_fec_quic=True, data_compress_algo="zstd",instance_recv_bps_limit="16777216",
                    socket_mark=12, disable_sym_hole_punching=False, relay_network_whitelist=["lab-*"])
        change(custom,[node])
        lab.verify_gateway()
        check("10.42.0.31" in d.call("exec",d.containers["Atlas"],"ip","-4","addr","show","lnadv0"),"网卡名不符")
        d.allow("Ceres","10.42.0.31","Atlas")
        passed("自定义 TCP/UDP 监听、网卡名、限速、SO_MARK、压缩和纠错已回读，仅通过 Gateway 组网")
        change(dict(socks5_port=39081),[node])
        d.allow("Atlas","10.42.0.37","Ceres")
        wait("通过 SOCKS5 访问 Ceres 回显",lambda:d.execute("Atlas","-c",SOCKS_TEST,accept=(0,1))[0]==0)
        passed("SOCKS5 代理实际完成协商并转发 TCP 回显")
        change({},[node])
        route = p["routes"][0]
        route.update(enabled=True, mapped_cidr="10.238.0.0/24")
        lab.publish()
        dst = lab.subnets[0][0]
        for proto in ("tcp","udp"):
            d.allow("Vega","10.238.0.9",dst,proto)
        passed("映射子网的真实 TCP / UDP 回显验证通过")
        manual = dict(enable_manual_routes=True,routes=["10.238.0.0/24"],prefer_peer_relay=True,
                      mapped_listeners=["tcp://"+lab.hosts["Atlas"]+":11010"])
        indices = lab.tun_indices({"Atlas":"10.42.0.31"})
        change(manual,[node])
        check(lab.tun_indices({"Atlas":"10.42.0.31"})==indices,"增量配置重建了 TUN")
        d.allow("Atlas","10.238.0.9",dst)
        change(dict(enable_manual_routes=True,routes=[]),[node])
        wait("手动空列表不应安装子网",lambda:"10.238.0.0/24" not in d.call("exec",d.containers["Atlas"],"ip","route"))
        change({},[node])
        d.allow("Atlas","10.238.0.9",dst)
        passed("手动路由、映射监听与中继偏好热更新，空列表撤路由，恢复自动后重新连通")
        p["overrides"][lab.nodes["Ceres"]["id"]]={"advanced":{"enable_exit_node":True}}
        change(dict(exit_nodes=["10.42.0.37"]))
        p["overrides"].pop(lab.nodes["Ceres"]["id"])
        change({})
        passed("出口节点和使用者分别下发、回读、撤回")
        for config in (dict(enable_kcp_proxy=True,disable_quic_input=True),dict(enable_quic_proxy=True,disable_kcp_input=True),
                       dict(no_tun=True,use_smoltcp=True),dict(disable_ipv6=False,dhcpv6=True,dhcp_ipv6_cidr="fd42:44::/64")):
            change(config,[node])
        change({},[node])
        passed("KCP、QUIC、无 TUN、IPv6 与 DHCPv6 生效配置已回读，恢复后节点正常")
        lab.policy = copy.deepcopy(original)
        p = lab.policy
        p["network_options"]=dict(dns=dict(domain="home.test",zones=[dict(origin="lab.test",ttl=60,records=[
            dict(kind="A",name="nas",value="10.42.0.37")])]))
        lab.publish()
        passed("自定义 DNS 域、区域和记录完成官方客户端下发和回读")
        p["network_options"]=dict(secure_mode=True)
        lab.publish()
        lab.verify_gateway()
        d.allow("Ceres","10.42.0.31","Atlas",budget=35)
        passed("安全模式下 Gateway、普通节点和数据通道均已就绪")
        # Temporary credentials cannot use Gateway. Bind the reachable full member explicitly.
        lab.use_manual_peer("Ceres")
        p["network_options"]["credentials"]={node:dict(expiry_unix=int(time.time())+3600,allow_relay=False,reusable=True)}
        lab.publish()
        d.allow("Atlas","10.42.0.37","Ceres",budget=35)
        policy=json.dumps(lab.api(lab.base+"/policy"))
        check(not any(x in policy for x in ("private_key","network_secret","credential_secret")),"策略暴露密钥")
        passed("临时节点凭证经 ET 回读，普通节点可达，管理策略不返回密钥")
        # Validate sealed identities across a controller-only restart, not
        # just two calls that happen to share the same in-memory session.
        addresses={name:n["ip"] for name,n in lab.nodes.items()}
        previous=lab.tun_indices(addresses)
        versions=lab.versions()
        lab.api("/backups","POST",{})
        d.execute(sim.CONTROL,sim.FIX,"stop")
        coord=sim.CTRL_IP+":22020"
        d.call("exec","-d","-e","LAYERNET_ET_ADDR="+coord,
               d.containers[sim.CONTROL],"python3","-B",sim.FIX,"controller")
        wait("带凭证的控制面重启",lambda:lab.api("/networks",starting=True),12)
        lab.verify()
        lab.verify_gateway()
        check(versions==lab.versions() and previous==lab.tun_indices(addresses),"重启控制面导致节点身份改变或 TUN 重建")
        d.allow("Atlas","10.42.0.37","Ceres",budget=35)
        passed("带凭证的快照通过校验，重启控制面后无需重建节点身份和 TUN，连接恢复")
        lab.policy=original
        lab.publish()
        lab.verify_gateway()
        lab.mesh("还原全部高级设置后，")
        for name in d.containers:
            d.isolated(name)
    report=sim.WORK/(sim.RUN+"-advanced.json")
    report.write_text(json.dumps(dict(image=d.image,checks=sim.CHECKS),ensure_ascii=False,indent=2))
    print("高级配置验收报告",report)

if __name__=="__main__":
    os.umask(0o077)
    for sig in (signal.SIGTERM,signal.SIGHUP):
        signal.signal(sig,signal.default_int_handler)
    run()
