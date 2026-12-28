"""Runs only inside the dedicated lab container. State is private tmpfs."""
import asyncio
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import signal
import sys
import time
import uuid

ROOT = Path("/tmp")
LOCAL = "127.0.0.1"
PORT = 22020


async def bridge(reader, writer):
    # Forward encrypted ET streams only. HTTP remains on container loopback.
    async def copy(src, dst):
        try:
            while buf := await src.read(65536):
                dst.write(buf)
                await dst.drain()
        finally:
            dst.close()
    try:
        local, target = await asyncio.open_connection(LOCAL, PORT)
        await asyncio.gather(copy(reader, target), copy(local, writer))
    except OSError:
        pass
    finally:
        writer.close()


async def relay(host):
    server = await asyncio.start_server(bridge, host, PORT)
    async with server:
        await server.serve_forever()


def process(name, *args, **env):
    (ROOT / "main.pid").write_text(str(os.getpid()))
    with (ROOT / "main.log").open("ab", buffering=0) as log:
        os.dup2(log.fileno(), 1)
        os.dup2(log.fileno(), 2)
    os.execvpe(name, [name, *args], dict(os.environ, **env, TOKIO_WORKER_THREADS="2"))


def controller():
    admin = ROOT / "admin"
    if not admin.exists():
        with admin.open("x") as out:
            out.write(secrets.token_hex(32))
    process("layernet-server", LAYERNET_DB=str(ROOT / "lab.db"),
            LAYERNET_ADMIN_TOKEN=admin.read_text().strip())


def node():
    url = (ROOT / "url").read_text()
    cfg = ROOT / "config"
    cfg.mkdir(exist_ok=True)
    machine = ROOT / "machine"
    if not machine.exists():
        machine.write_text(str(uuid.uuid4()))
    process("easytier-core", "--machine-id", machine.read_text(), "--state-dir", str(ROOT),
            "--config-dir", str(cfg), "--rpc-portal", "127.0.0.1:15888",
            "--secure-mode=true", "--stun-servers=", "--tcp-stun-servers=", "--stun-servers-v6=",
            ET_CONFIG_SERVER=url, ET_CONSOLE_LOG_LEVEL="info" if (ROOT / "nat-lab").exists() else "warn")


def api(req, root=ROOT):
    cache = root / "session"
    def request(method, path, data, session=None):
        conn = http.client.HTTPConnection(LOCAL, 18080, timeout=6)
        headers = {"X-LayerNet": "1", "Content-Type": "application/json"}
        if session:
            headers["Cookie"] = session
        try:
            conn.request(method, "/api/v1" + path, None if data is None else json.dumps(data), headers)
            res = conn.getresponse()
            body = res.read()
            return res.status, json.loads(body) if body else None, res.getheader("Set-Cookie")
        finally:
            conn.close()
    def send():
        return request(req["method"], req["path"], req["data"], cache.read_text())
    status, data, _ = send() if cache.exists() else (401, None, None)
    if status == 401:
        status, _, cookie = request("POST", "/login", {"token": (root / "admin").read_text()})
        if status != 200 or not cookie:
            sys.exit("login failed")
        cache.write_text(cookie.split(";")[0])
        status, data, _ = send()
    return status, data


def stop():
    pid = int((ROOT / "main.pid").read_text())
    proc = Path(f"/proc/{pid}")
    if pid < 2 or (proc / "comm").read_text().strip() not in ("layernet-server", "easytier-core"):
        sys.exit("not the lab process")
    os.kill(pid, signal.SIGINT)
    for _ in range(60):
        if not proc.exists():
            return
        time.sleep(.1)
    sys.exit("process did not stop")


if __name__ == "__main__":
    os.umask(0o077)
    if sys.argv[1] == "cohost":
        # The ordinary node shares the controller's network namespace but
        # keeps its own machine ID, state, process handle, logs and config.
        ROOT = ROOT / "cohost"
        ROOT.mkdir(exist_ok=True)
        os.environ["HOME"] = str(ROOT)
        sys.argv.pop(1)
        if sys.argv[1] not in ("enroll", "node", "stop", "diagnose"):
            sys.exit("unknown cohost command")
    cmd = sys.argv[1]
    if cmd == "relay":
        asyncio.run(relay(sys.argv[2]))
    elif cmd == "controller":
        controller()
    elif cmd == "api":
        print(json.dumps(api(json.load(sys.stdin))))
    elif cmd == "enroll-url":
        url = sys.stdin.read()
        if not re.fullmatch(r"tcp://" + re.escape(sys.argv[2]) + r"/[0-9a-f]{64}", url):
            sys.exit("invalid management URL")
        with (ROOT / "url").open("x") as out:
            out.write(url)
    elif cmd == "enroll":
        token = sys.stdin.read()
        if not re.fullmatch("[0-9a-f]{64}", token):
            sys.exit("invalid token")
        with (ROOT / "url").open("x") as out:
            out.write(f"tcp://{sys.argv[2]}:{PORT}/{token}")
    elif cmd == "node":
        node()
    elif cmd == "stop":
        stop()
    elif cmd == "diagnose":
        # No ET log excerpts, configs, tokens or raw command lines leave the container.
        log = (ROOT / "main.log").read_text(errors="replace").lower()
        print([item for item in ("panic", "permission denied", "not permitted", "failed to start",
                                 "invalid config", "not found", "failed to bind", "already in use",
                                 "heartbeat failed", "unable to", "failed to connect") if item in log])
    else:
        sys.exit("unknown lab command")
