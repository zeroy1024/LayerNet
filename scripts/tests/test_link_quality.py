"""Quality observations on an isolated, no-TUN pair of official ET clients."""
import os
from pathlib import Path
import signal
import socket
import tempfile

from ..local_client import LOCAL, client, env_for
from . import test_session
from .smoke import check, wait
from .test_control import server


def run(work):
    env = dict(env_for(work), **test_session.credentials(), LAYERNET_DB=str(work / "quality.db"),
               LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
    with server(env) as api:
        api.login(test_session.admin(env))
        net = api("/networks", "POST", dict(name="Quality", cidr="10.203.34.0/24", mtu=1380), 201)
        base = "/networks/" + net["id"]
        a, b = [api(base + "/nodes", "POST", dict(name=name), 201) for name in ("Alpha", "Beta")]
        source, target = a["node"]["id"], b["node"]["id"]
        path = base + "/link-history?source=" + source + "&target=" + target + "&range="
        policy = api(base + "/policy")
        test_session.isolate(policy)
        # The container has only lo. Permit one manual UDP peer inside it.
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as sock:
            sock.bind(("127.0.0.1", 0))
            port = sock.getsockname()[1]
        udp = f"udp://127.0.0.1:{port}"
        policy["defaults"]["advanced"].update(enable_udp_fec=True)
        policy.update(peers=[udp], peer_owners={udp: target}, overrides={
            target: {"advanced": {"listener_urls": [udp]}}})
        rev = api("/networks")["networks"][0]["revision"]
        api(base + "/policy", "PUT", dict(revision=rev, policy=policy))
        with client(b["management_url"], work / "b", udp_ports=(port,)) as beta:
            with client(a["management_url"], work / "a") as alpha:
                def observed():
                    check(alpha.poll() is None and beta.poll() is None, "测试节点提前退出")
                    report = api(base + "/telemetry")
                    if report["summary"]["direct"] != 1:
                        return False
                    for n in report["nodes"]:
                        other = target if n["id"] == source else source
                        if other not in n["quality"]:
                            return False
                        peers = n["stats"]["peers"]
                        check(len(peers) == 1 and peers[0]["protocol"] == "udp", "隔离通道类型不符")
                        c = peers[0]
                        check("conn_id" not in c and "features" not in c, "不应返回内部标识")
                        check(isinstance(c["channel"], int), "缺少通道编号")
                        if c["observed_seconds"] == 0 or c["jitter_ms"] is None:
                            return False
                        check(c["fec"] and c["fec"]["active"] and c["fec"]["delta"] is not None,
                              "未获得协商后的 FEC 实测增量")
                        check(c["is_default"] in (True, None), "唯一通道的默认标记不正确")
                        if c["loss_rate"] is None or c["loss_rate"] > 0.02:
                            return False
                    for n in report["nodes"]:
                        other = target if n["id"] == source else source
                        quality = n["quality"][other]
                        check(quality["state"] == "healthy" and quality["reason"] == "measured",
                              "正常直连不应依赖默认或活跃通道标记")
                        check(quality["pair_state"] == "healthy", "双向直连的节点对质量应正常")
                    check(report["summary"]["quality"]["healthy"] == 1, "拓扑应统计一对正常直连")
                    return True

                wait("ET 2.7.2 双向单 UDP 通道、FEC 运行状态、增量和 RTT 波动", observed)
                for period in ("15m", "1h", "24h", "7d"):
                    points = api(path + period)["points"]
                    check(points and "fec" in points[-1]["protocols"]["UDP"], "链路历史缺少 FEC 样本")
                check(api("/networks")["networks"][0]["degraded"] == 0, "不应产生通信异常")
            wait("节点断开后当前直连数归零", lambda: api(base + "/telemetry")["summary"]["direct"] == 0)
            check(api(path + "15m")["points"], "断开后丢失历史观测")
    with server(env) as api:
        api.login(test_session.admin(env))
        check(not api(path + "15m")["points"], "不应将旧通道跨进程接续")
        for period in ("1h", "7d"):
            saved = api(path + period)["points"]
            check(any("fec" in p["protocols"].get("UDP", {}) for p in saved),
                  "重启后未保留 UDP 聚合")
        print("✓ 进程重启后分钟和五分钟聚合可查询，短时窗口重新采样")


if __name__ == "__main__":
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    LOCAL.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="quality-", dir=LOCAL) as directory:
        run(Path(directory))
