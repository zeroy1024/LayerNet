"""Private credentials and ordinary managed policies for disposable test controllers."""
from contextlib import closing
import http.client
import json
from pathlib import Path
import secrets
import socket
import sys


def credentials(_root=None):
    return dict(LAYERNET_ADMIN_TOKEN=secrets.token_hex(32))


def admin(env):
    return env["LAYERNET_ADMIN_TOKEN"]


def login(env):
    host, port = env["LAYERNET_HTTP_ADDR"].split(":")
    if host != "127.0.0.1":
        raise RuntimeError("仅接受测试控制面回环地址")
    headers = {"Content-Type": "application/json", "X-LayerNet": "1"}
    with closing(http.client.HTTPConnection(host, int(port), timeout=5)) as conn:
        conn.request("POST", "/api/v1/login", json.dumps({"token": admin(env)}), headers)
        with conn.getresponse() as response:
            if response.status != 200 or not response.getheader("Set-Cookie"):
                raise RuntimeError("临时测试管理员登录失败")
            headers["Cookie"] = response.getheader("Set-Cookie").split(";", 1)[0]
    return headers


def isolate(policy):
    # This policy is only for clients in the network-less browser container.
    if (sys.platform != "linux" or not Path("/.dockerenv").exists()
            or {name for _, name in socket.if_nameindex()} != {"lo"}
            or Path("/dev/net/tun").exists()):
        raise RuntimeError("无 TUN 联调只允许在仅有回环接口的隔离容器中运行")
    if policy.get("peers"):
        raise RuntimeError("隔离测试不得设置外部对端")
    defaults = policy["defaults"]
    defaults.update(relay=False, udp_punch=False, tcp_punch=False)
    defaults.setdefault("advanced", {}).update(no_tun=True, disable_p2p=True, listener_urls=[])
