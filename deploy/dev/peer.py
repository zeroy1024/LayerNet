"""Run only in a preview peer's isolated network namespace."""
import json
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import time
import uuid

import docker_probe
import docker_wg
from preview_data import STREAM

STATE = Path("/state")
TRAFFIC = Path("/tmp/send-traffic")


def node(name):
    entry = json.loads((STATE / "enrollment").read_text())
    if not re.fullmatch("[a-f0-9]{64}", entry["token"]):
        sys.exit("节点凭据无效")
    machine = STATE / "machine"
    if not machine.exists():
        machine.write_text(str(uuid.uuid4()))
    (STATE / "config").mkdir(exist_ok=True)
    env = dict(os.environ, ET_CONFIG_SERVER=f"tcp://controller:22020/{entry['token']}",
               ET_CONSOLE_LOG_LEVEL="warn", TOKIO_WORKER_THREADS="2")
    probe = subprocess.Popen(["python3", "/devtools/docker_probe.py", "serve", name])
    client = subprocess.Popen([
        "easytier-core", "--machine-id", str(uuid.UUID(machine.read_text())),
        "--config-dir", "/state/config", "--state-dir", "/state",
        "--rpc-portal", "127.0.0.1:15888", "--secure-mode=true", "--stun-servers=",
        "--stun-servers-v6=", "--tcp-stun-servers=",
    ], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
    stream = None
    while client.poll() is None and probe.poll() is None:
        if TRAFFIC.exists() and stream is None:
            i, ips = entry["index"], entry["ips"]
            stream = subprocess.Popen(["python3", "-c", STREAM, ips[i], str(i), *ips[i+1:], *ips[:i]])
        if stream and not TRAFFIC.exists():
            stream.terminate()
            stream.wait()
            stream = None
        if stream and stream.poll() is not None:
            print("演示流量退出，请检查节点虚拟地址")
            TRAFFIC.unlink(missing_ok=True)
            stream = None
        time.sleep(1)
    sys.exit("客户端或回显服务异常退出")


def vpn(name):
    profile = sys.stdin.read(16385)
    endpoint = "aero-gateway:51820"
    address = socket.gethostbyname("aero-gateway") + ":51820"
    ip = {"mobile": "10.203.32.8", "laptop": "10.203.33.8"}[name]
    profile = profile.replace("Endpoint = " + endpoint, "Endpoint = " + address)
    if docker_wg.owned():
        docker_wg.profile(profile, address, ip, ["10.42.0.31/32"])
    else:
        docker_wg.up(address, ip, ["10.42.0.31/32"], profile)


if __name__ == "__main__":
    os.umask(0o077)
    action, name = sys.argv[1:]
    if action == "node":
        node(name)
    elif action == "serve":
        docker_probe.serve(docker_probe.identity(name))
    elif action == "traffic":
        if name == "on":
            TRAFFIC.touch()
        else:
            TRAFFIC.unlink(missing_ok=True)
    elif action == "vpn":
        vpn(name)
    else:
        sys.exit("未知操作")
