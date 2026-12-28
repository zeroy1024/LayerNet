#!/usr/bin/env python3
"""Local two-node ET 2.7.2 data-plane benchmark. No LayerNet policy bypass.

Run via python3 -B scripts/network/docker_secure_perf.py. The non-secure control arm
exists only inside the disposable, unrouted Docker lab. Both arms run the
unmodified official binaries with AES-GCM over the same fixed UDP underlay.
"""
from datetime import datetime, timezone
import hashlib
import ipaddress
import json
import os
from pathlib import Path
import secrets
import select
import signal
import socket
import statistics
import sys
from time import monotonic, monotonic_ns, sleep
import zipfile

sys.dont_write_bytecode = True
LAN = ipaddress.ip_network("10.236.189.0/28")
IPS = {"a": "10.184.72.2", "b": "10.184.72.3"}
PORT = 39419
PROBE = "/tmp/docker_secure_perf.py"
ECHO = 384
SIZE, COUNT, UDP_BPS = 1200, 25000, 100_000_000
WARMUP, SECONDS = 1, 6


def check(ok, message):
    if not ok:
        raise RuntimeError(message)


def core_seconds():
    """Only the ET process, all threads, user + system. Excludes the probes."""
    pid = Path("/tmp/main.pid").read_text()
    fields = Path(f"/proc/{pid}/stat").read_text().split()
    check(fields[1] == "(easytier-core)", "ET 进程不匹配")
    return (int(fields[13]) + int(fields[14])) / os.sysconf("SC_CLK_TCK")


def read_exact(conn, size):
    data = bytearray()
    while len(data) < size:
        chunk = conn.recv(size - len(data))
        check(chunk, "TCP 连接意外关闭")
        data.extend(chunk)
    return data


def serve(ip, peer):
    with socket.create_server((ip, PORT)) as listener, socket.socket(type=socket.SOCK_DGRAM) as udp:
        listener.settimeout(14)
        udp.bind((ip, PORT))
        udp.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 4 << 20)
        Path("/tmp/ready").touch()
        conn, addr = listener.accept()
        with conn:
            check(addr[0] == peer, "非预期测试源地址")
            conn.settimeout(10)
            conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
            for _ in range(ECHO + 20):
                conn.sendall(read_exact(conn, 32))
            seqs = set()
            before = core_seconds()
            conn.sendall(b"S")
            finished = False
            while True:
                ready, _, _ = select.select([udp] if finished else [conn, udp], [], [],
                                             .1 if finished else 7)
                if finished and not ready:
                    break
                check(ready, "UDP 等待超时")
                if udp in ready:
                    data, sender = udp.recvfrom(SIZE + 1)
                    seq = int.from_bytes(data[:4], "big")
                    check(sender[0] == peer and len(data) == SIZE and seq < COUNT, "UDP 报文异常")
                    seqs.add(seq)
                if conn in ready:
                    check(read_exact(conn, 1) == b"D", "UDP 结束确认异常")
                    finished = True
                if finished and len(seqs) == COUNT:
                    break
            conn.sendall(json.dumps([len(seqs), core_seconds() - before]).encode())
        # Separate warm-up and measurement. Count fully delivered bytes, not
        # bytes queued locally. Reply only after receiving the sender's FIN.
        buf = bytearray(256 << 10)
        for _ in range(2):
            conn, addr = listener.accept()
            with conn:
                check(addr[0] == peer, "非预期测试源地址")
                conn.settimeout(10)
                total = 0
                before = core_seconds()
                while n := conn.recv_into(buf):
                    total += n
                conn.sendall(json.dumps([total, core_seconds() - before]).encode())


def run_probes(ip, peer):
    def connect():
        return socket.create_connection((peer, PORT), timeout=5, source_address=(ip, 0))

    def result(conn):
        conn.shutdown(socket.SHUT_WR)
        return json.load(conn.makefile("rb"))

    def usage(tx, rx, seconds):
        return dict(tx_cpu_seconds=tx, rx_cpu_seconds=rx, sum_cpu_percent=100 * (tx + rx) / seconds)

    with connect() as conn, socket.socket(type=socket.SOCK_DGRAM) as udp:
        conn.setsockopt(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)
        echo = os.urandom(32)
        rtt = []
        for _ in range(ECHO + 20):
            start = monotonic_ns()
            conn.sendall(echo)
            check(read_exact(conn, 32) == echo, "TCP 回显不匹配")
            rtt.append((monotonic_ns() - start) / 1e6)
        rtt = rtt[20:]
        check(read_exact(conn, 1) == b"S", "UDP 开始确认异常")
        udp.bind((ip, 0))
        udp.connect((peer, PORT))
        payload = os.urandom(SIZE - 4)
        before = core_seconds()
        start = monotonic()
        for seq in range(COUNT):
            delay = start + seq * SIZE * 8 / UDP_BPS - monotonic()
            if delay > 0:
                sleep(delay)
            check(udp.send(seq.to_bytes(4, "big") + payload) == SIZE, "UDP 未完整发出")
        elapsed = monotonic() - start
        sent_cpu = core_seconds() - before
        conn.sendall(b"D")
        received, rx_cpu = result(conn)
        rate = SIZE * COUNT * 8 / elapsed / 1e6
        check(received and abs(rate * 1e6 / UDP_BPS - 1) < .02, "UDP 实际速率偏离目标或未收到数据")
        datagrams = dict(sent=COUNT, received=received, offered_mbps=rate,
                         loss_percent=(COUNT - received) * 100 / COUNT, seconds=elapsed,
                         **usage(sent_cpu, rx_cpu, elapsed))
    block = os.urandom(128 << 10)
    for duration in (WARMUP, SECONDS):
        with connect() as conn:
            total = 0
            before = core_seconds()
            start = monotonic()
            while monotonic() - start < duration:
                conn.sendall(block)
                total += len(block)
            received, rx_cpu = result(conn)
            elapsed = monotonic() - start
            sent_cpu = core_seconds() - before
            check(received == total and total > 0, "TCP 接收总字节数不匹配")
    tcp = dict(bytes=total, seconds=elapsed, mbps=total * 8 / elapsed / 1e6,
               cpu_seconds_per_gib=(sent_cpu + rx_cpu) * (1 << 30) / total,
               **usage(sent_cpu, rx_cpu, elapsed))
    return dict(tcp=tcp, udp=datagrams, rtt=dict(median_ms=statistics.median(rtt),
                p95_ms=statistics.quantiles(rtt, n=100)[94], samples_ms=rtt))


def inspect_path(d, name, secure):
    cid = d.containers[name]
    peer = "a" if name == "b" else "b"
    r = d.cli("exec", cid, "easytier-cli", "-v", "-o", "json", "peer", "list")
    if r.returncode or not (rows := json.loads(r.stdout)):
        return None
    check(len(rows) == 1, "预期恰好一个远端节点")
    route = rows[0]["route"]
    conns = rows[0].get("peer", {}).get("conns", [])
    if not conns:
        return None
    check(route["cost"] == 1 and route["peer_id"] == route["next_hop_peer_id"]
          and len(conns) == 1 and conns[0]["tunnel"]["tunnel_type"] == "udp",
          "需要一条直连 UDP 通道")
    conn = conns[0]
    level = conn.get("secure_auth_level", "None")
    check(level == ("NetworkSecretConfirmed" if secure else "None") and
          bool(conn.get("noise_remote_static_pubkey")) == secure, "实际握手模式不匹配")
    link = json.loads(d.call("exec", cid, "ip", "-j", "link", "show", "tun0"))[0]
    path = json.loads(d.call("exec", cid, "ip", "-j", "route", "get", IPS[peer]))[0]
    check(path["dev"] == "tun0" and path["prefsrc"] == IPS[name], "业务未走 ET TUN")
    return dict(auth=level, tun_mtu=link["mtu"], connection=conn["conn_id"],
                tx=int(conn["stats"]["tx_bytes"]), rx=int(conn["stats"]["rx_bytes"]))


def trial(d, bridge, secure, src, binary):
    import docker_lab as sim
    key = secrets.token_hex(32)
    dst = "b" if src == "a" else "a"
    for idx, name in enumerate(IPS, 2):
        cid = d.launch(name, bridge, str(LAN[idx]), tun=True)
        check(d.call("exec", cid, "sha256sum", "/usr/local/bin/easytier-core").split()[0] == binary,
              "镜像内 ET 客户端与官方包不一致")
        d.execute(name, "-c", "import sys; open(sys.argv[1],'xb').write(sys.stdin.buffer.read())",
                  PROBE, data=Path(__file__).read_bytes())
        d.execute(name, "-c", "import sys,os;os.umask(0o077);open('/tmp/key','x').write(sys.stdin.read())",
                  data=key.encode())
        d.start(name, "-c", "from docker_fixture import process;import sys;"
                "process('easytier-core', *sys.argv[1:], ET_NETWORK_SECRET=open('/tmp/key').read(),"
                "ET_CONSOLE_LOG_LEVEL='warn')", "--network-name=LayerNetBench",
                f"--secure-mode={str(secure).lower()}", "--state-dir=/tmp", "--rpc-portal=127.0.0.1:15888",
                "--stun-servers=", "--stun-servers-v6=", "--tcp-stun-servers=", "--disable-p2p=true",
                "--disable-upnp=true", "--disable-ipv6=true", "--mtu=1380", "--encryption-algorithm=aes-gcm",
                "--multi-thread-count=2", "--listeners=udp://0.0.0.0:11010", f"--ipv4={IPS[name]}/24",
                *([f"--peers=udp://{LAN[2]}:11010"] if name == "b" else []))
    before = {n: sim.wait("ET 握手", lambda: inspect_path(d, n, secure), 12) for n in IPS}
    d.start(dst, PROBE, "serve", IPS[dst], IPS[src])
    sim.wait("回显服务", lambda: d.cli("exec", d.containers[dst], "test", "-f", "/tmp/ready").returncode == 0)
    result = json.loads(d.execute(src, PROBE, "measure", IPS[src], IPS[dst])[1])
    for name in IPS:
        d.isolated(name)
        after = inspect_path(d, name, secure)
        check(after and before[name]["connection"] == after["connection"], "测试期间 ET 通道发生变化")
        key_stat = "tx" if name == src else "rx"
        check(after[key_stat] - before[name][key_stat] >= result["tcp"]["bytes"], "ET 通道字节数不足")
    d.call("stop", "--time", "2", *d.containers.values())
    return dict(mode="secure" if secure else "ordinary", sender=src, channels=before, **result)


def benchmark():
    import docker_lab as sim
    from build_docker_lab import SHA256
    with sim.environment() as d:
        release = sim.WORK / "et-272.zip"
        check(hashlib.sha256(release.read_bytes()).hexdigest() == SHA256, "官方 ET 2.7.2 ARM64 包校验失败")
        with zipfile.ZipFile(release) as z:
            binary = hashlib.sha256(z.read("easytier-linux-aarch64/easytier-core")).hexdigest()
        info = d.call("info", "--format", "{{.NCPU}} {{.MemTotal}} {{.ServerVersion}}").split()
        report = dict(started=datetime.now(timezone.utc).isoformat(), run=sim.RUN, docker_image=d.image,
                      docker_version=info[2], docker_vcpu=int(info[0]), docker_memory_bytes=int(info[1]),
                      et="2.7.2 linux arm64", core_sha256=binary, mtu=1380, workers=2,
                      transport="udp direct", algorithm="aes-gcm", udp_payload=SIZE, udp_bps=UDP_BPS,
                      tcp_warmup_sec=WARMUP, tcp_target_sec=SECONDS, echo_bytes=32, trials=[], median={})
        bridge = d.network("perf", LAN)
        # ABBA then BAAB, two runs per direction and mode. Fresh ET processes each run.
        for i, secure in enumerate((False, True, True, False, True, False, False, True)):
            data = trial(d, bridge, secure, "a" if i % 4 < 2 else "b", binary)
            report["trials"].append(data)
            print(i + 1, data["mode"], data["sender"], round(data["tcp"]["mbps"], 2), "Mbps",
                  round(data["rtt"]["median_ms"], 3), "ms", data["udp"]["loss_percent"], "% UDP loss",
                  flush=True)
        check(len({p["tun_mtu"] for t in report["trials"] for p in t["channels"].values()}) == 1,
              "两组实际 TUN MTU 不一致")
        for mode in ("ordinary", "secure"):
            runs = [t for t in report["trials"] if t["mode"] == mode]
            report["median"][mode] = {
                key: {k: statistics.median(r[key][k] for r in runs) for k in fields}
                for key, fields in (("tcp", ["mbps", "sum_cpu_percent", "cpu_seconds_per_gib"]),
                                    ("udp", ["offered_mbps", "sum_cpu_percent", "loss_percent"]),
                                    ("rtt", ["median_ms", "p95_ms"]))}
    report["finished"] = datetime.now(timezone.utc).isoformat()
    path = sim.WORK / (sim.RUN + "-secure-perf.json")
    with path.open("x") as out:
        json.dump(report, out, ensure_ascii=False, indent=2)
    print(json.dumps(report["median"], indent=2))
    print("性能对照报告", path)


if __name__ == "__main__":
    os.umask(0o077)
    if len(sys.argv) == 1:
        for sig in (signal.SIGHUP, signal.SIGTERM):
            signal.signal(sig, signal.default_int_handler)
        benchmark()
    elif len(sys.argv) == 4 and set(sys.argv[2:]) == set(IPS.values()) and Path(__file__) == Path(PROBE):
        if sys.argv[1] == "serve":
            serve(*sys.argv[2:])
        elif sys.argv[1] == "measure":
            print(json.dumps(run_probes(*sys.argv[2:])))
        else:
            sys.exit("unexpected lab probe")
    else:
        sys.exit("no host arguments expected")
