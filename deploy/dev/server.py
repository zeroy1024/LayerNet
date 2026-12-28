"""Watch Rust inputs only. Keep the shared network namespace alive across rebuilds."""
from pathlib import Path
import http.client
import os
import secrets
import signal
import socket
import subprocess
import sys
import time

ROOT = Path("/work")
DATA = Path("/data")
BINARY = ROOT / "target/debug/layernet-server"


def inputs():
    paths = [ROOT / name for name in ("Cargo.toml", "Cargo.lock", "docs/openapi.json")]
    for folder in ("crates", "migrations"):
        paths.extend(p for p in (ROOT / folder).rglob("*") if p.suffix in (".rs", ".toml", ".sql"))
    stamps = {}
    for path in paths:
        try:
            stamps[path] = path.stat().st_mtime_ns
        except FileNotFoundError:
            # Editors and branch switches can replace a file between scans.
            continue
    return stamps


def stop(child):
    if child and child.poll() is None:
        child.terminate()
        try:
            child.wait(timeout=8)
        except subprocess.TimeoutExpired:
            child.kill()
            child.wait()


def serve():
    os.umask(0o077)
    admin = DATA / "admin"
    if not admin.exists():
        with admin.open("x") as out:
            out.write(secrets.token_hex(32))
    os.environ["LAYERNET_ADMIN_TOKEN"] = admin.read_text().strip()
    host = socket.gethostbyname("controller")
    os.environ["LAYERNET_ET_ADDR"] = host + ":22020"
    previous = child = None
    try:
        while True:
            current = inputs()
            if previous != current:
                stop(child)
                child = subprocess.Popen(["cargo", "build", "--locked", "-p", "layernet-server"])
                if child.wait() == 0:
                    child = subprocess.Popen([BINARY])
                elif previous is None:
                    sys.exit("首次编译失败，修复后重新运行 make dev")
                else:
                    child = None
                    print("编译失败，等待修改源码")
                previous = current
            if child and child.poll() is not None:
                sys.exit(f"控制面退出 ({child.returncode})")
            time.sleep(0.8)
    finally:
        stop(child)


def health():
    conn = http.client.HTTPConnection("127.0.0.1", 18080, timeout=2)
    conn.request("GET", "/api/v1/session", headers={"X-LayerNet": "1"})
    if conn.getresponse().status != 200:
        sys.exit(1)


if __name__ == "__main__":
    if sys.argv[1:] == ["health"]:
        health()
    else:
        signal.signal(signal.SIGTERM, signal.default_int_handler)
        try:
            serve()
        except KeyboardInterrupt:
            pass
