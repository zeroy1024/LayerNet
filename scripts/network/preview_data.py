"""Sample data and optional UDP animation shared by preview and acceptance."""
import uuid


def demo_policy(policy, nodes, hosts):
    policy["defaults"].update(udp_punch=True, tcp_punch=True)
    for proto, port in [("tcp", 38401), ("udp", 38402)]:
        policy["services"].append(dict(
            id=str(uuid.uuid4()), node_id=nodes["Ceres"]["id"], name="内网回显 " + proto.upper(),
            enabled=True, bind_ip="127.0.0.1", bind_port=port + 1000, protocol=proto,
            target_ip=nodes["Orion"]["ip"], target_port=port))
    for source, proto, action, enabled, title in [
        ("Lyra", "tcp", "allow", True, "允许 Lyra 访问回显服务"),
        ("Nova", "udp", "deny", False, "限制 Nova 的 UDP 访问"),
    ]:
        policy["firewall"]["rules"].append(dict(
            id=str(uuid.uuid4()), enabled=enabled, name=title, sources=[nodes[source]["ip"]],
            destinations=[nodes["Vega"]["ip"]], protocols=[proto],
            ports="38401" if proto == "tcp" else "38402", action=action))
    addr = nodes["Atlas"]["ip"]
    for gate in ("Aero-Gateway", "Sol-Gateway"):
        policy["vpn"].append(dict(
            id=str(uuid.uuid4()), node_id=nodes[gate]["id"], enabled=True, name=gate,
            listen_port=51820, endpoint=hosts[gate] + ":51820", clients=[]))
    primary, secondary = policy["vpn"]
    pools = policy["vpn_networks"] = []
    for name, subnet, client, gateways in [
        ("巡展团队", "10.203.32", "mobile", [primary, secondary]),
        ("设计团队", "10.203.33", "laptop", [primary]),
    ]:
        device = dict(id=str(uuid.uuid4()), name=client, ip=subnet + ".8", enabled=True, portal_id=primary["id"])
        pools.append(dict(id=str(uuid.uuid4()), name=name, cidr=subnet + ".0/24", enabled=True,
                          portal_ids=[p["id"] for p in gateways], clients=[device], allowed_ips=[addr + "/32"]))


# Optional traffic confined to the virtual IPs of this disposable lab. Each
# process is both a sink and a source, and exits with its node container.
STREAM = """
import errno,random,socket,sys,time
local,phase,*peers=sys.argv[1:]
packet=b'LayerNet preview'.ljust(960,b'.')
# First visit the peer being checked, then shuffle without replacement.
pending=random.sample(peers[1:],len(peers)-1)+peers[:1]
previous=None
with socket.socket(socket.AF_INET,socket.SOCK_DGRAM) as sock:
    sock.bind((local,38403))
    start=time.monotonic()+1+2*int(phase)
    while True:
        now=time.monotonic()
        cycle,age=divmod(now-start,2*(len(peers)+1))
        if cycle>=0 and cycle!=previous:
            if not pending:
                pending=random.sample(peers,len(peers))
                if pending[-1]==target:
                    pending.reverse()
            target=pending.pop()
            duration=random.uniform(5,10)
            count=random.randint(3,8) if cycle==0 else random.choice((1,2,4,6,10,12))
            previous=cycle
        if cycle>=0 and age<duration:
            try:
                for _ in range(count):
                    sock.sendto(packet,(target,38403))
            except OSError as exc:
                # Applying a new network configuration may recreate the TUN.
                if exc.errno not in (errno.ENETDOWN,errno.ENETUNREACH,errno.EHOSTUNREACH,errno.EADDRNOTAVAIL):
                    raise
        until=now+1
        while (remaining:=until-time.monotonic())>0:
            sock.settimeout(remaining)
            try:
                sock.recv(1024)
            except TimeoutError:
                break
"""
