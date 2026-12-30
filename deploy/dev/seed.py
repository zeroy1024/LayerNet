"""Provision a private demo exactly once, using only the managed HTTP API."""
import fcntl
import json
import os
from pathlib import Path
import sys
import time

sys.path.insert(0, "/work/scripts/network")
from docker_fixture import api
from preview_data import demo_policy

DATA = Path("/data")
MANIFEST = DATA / "preview.json"
NAMES = ("Atlas", "Ceres", "Lyra", "Nova", "Orion", "Vega", "Aero-Gateway", "Sol-Gateway")


def request(path, data=None):
    status, reply = api(dict(method="GET" if data is None else "POST", path=path, data=data), DATA)
    if status not in (200, 201):
        sys.exit(f"预览初始化失败 · HTTP {status} · {reply.get('error', '未知错误')}")
    return reply


def create(inventory):
    draft = json.loads(Path("example.json").read_text())
    nodes = {n["name"]: n for n in draft["nodes"]}
    if set(nodes) != set(NAMES) or len(draft["policy"]["routes"]) != 5:
        sys.exit("示例拓扑与 Compose 服务不匹配")
    if any(n["name"] == draft["name"] for n in inventory):
        sys.exit("已存在同名网络，未接管或覆盖。请先在控制台检查。")
    for i, route in enumerate(draft["policy"]["routes"]):
        route.update(enabled=True, cidr=f"10.{os.environ['DEV_SLOT']}.{i}.0/24")
    demo_policy(draft["policy"], nodes, {n: n.lower() for n in NAMES})
    created = request("/import", draft)
    state = dict(network=created["network"]["id"], clients={})
    for item in created["enrollments"]:
        node = item["node"]
        state["clients"][node["name"]] = dict(id=node["id"], token=item["token"])
    pending = MANIFEST.with_suffix(".pending")
    pending.write_text(json.dumps(state))
    pending.replace(MANIFEST)
    return state


def main(action):
    if action == "gateway":
        settings = request("/gateway")["settings"]
        if settings["revision"] == 0:
            settings.update(address="controller:22020", enabled=True)
            status, _ = api(dict(method="PUT", path="/gateway", data=settings), DATA)
            if status != 200:
                sys.exit(f"开发 Gateway 初始化失败 · HTTP {status}")
        return
    if not MANIFEST.exists():
        if action == "status":
            print("开发控制面已启动，尚未初始化预览网络")
            return
        if action != "init":
            sys.exit("请先运行 make preview")
        inventory = request("/networks")
        state = create(inventory["networks"])
    else:
        state = json.loads(MANIFEST.read_text())
    net = state["network"]
    clients = state["clients"]
    if set(clients) != set(NAMES):
        message = "已有预览使用不同的节点清单，已保留原数据。请在新工作区启动 OrbitLab 预览。"
        if action == "status":
            print(message)
            return
        sys.exit(message)
    if action in ("mobile", "laptop"):
        policy = request(f"/networks/{net}/policy")
        devices = [d for pool in policy["vpn_networks"] for d in pool["clients"] if d["name"] == action]
        if len(devices) != 1:
            sys.exit("演示设备不存在或不唯一")
        profile = request(f"/networks/{net}/vpn/{devices[0]['id']}/profile", {})
        # Only piped into the corresponding WireGuard container.
        if sys.stdout.isatty():
            sys.exit("请使用 make preview-vpn")
        print(profile["config"], end="")
        return
    deadline = time.monotonic() + (30 if action == "wait" else 0)
    while True:
        current = next((n for n in request("/networks")["networks"] if n["id"] == net), None)
        if current is None:
            sys.exit("原预览网络已删除，未自动重新导入")
        if action == "init":
            addresses = {node["id"]: node["ip"] for node in current["nodes"]}
            for index, name in enumerate(NAMES):
                path = Path("/nodes") / name / "enrollment"
                if not path.exists():
                    if any(c["id"] not in addresses for c in clients.values()):
                        sys.exit("示例节点已删除，未重新签发接入凭据")
                    ips = [addresses[clients[n]["id"]] for n in NAMES]
                    with path.open("x") as out:
                        json.dump(dict(token=clients[name]["token"], index=index, ips=ips), out)
            return
        online = {n["id"] for n in current["nodes"] if n["online"]}
        missing = [name for name in NAMES if clients[name]["id"] not in online]
        if not missing or time.monotonic() >= deadline:
            print(f"开发网络 {current['name']} · 版本 {current['revision']} · ET 在线 {len(NAMES)-len(missing)}/{len(NAMES)}")
            if missing:
                print("未接入或已删除 · " + ", ".join(missing))
                if action == "wait":
                    sys.exit(1)
            return
        time.sleep(0.5)


if __name__ == "__main__":
    os.umask(0o077)
    with (DATA / "seed.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        try:
            main(sys.argv[1])
        except (ConnectionError, TimeoutError):
            if sys.argv[1] != "status":
                sys.exit("开发控制面暂不可用，请检查 make logs")
            print("开发控制面暂不可用，编译或启动进度可查看 make logs")
