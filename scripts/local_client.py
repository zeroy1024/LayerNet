#!/usr/bin/env python3
"""Run the official 2.7.2 client in a macOS sandbox or a loopback-only test container."""

import argparse
import contextlib
import getpass
import hashlib
import os
from pathlib import Path
import re
import socket
import subprocess
import sys
import uuid

ROOT = Path(__file__).resolve().parents[1]
LOCAL = ROOT / ".local"
CLIENT = Path("/usr/local/bin/easytier-core") if sys.platform == "linux" else LOCAL / "bin" / "easytier-core"
SANDBOX = Path("/usr/bin/sandbox-exec")


def isolated_command(directory, profile):
    if sys.platform == "darwin" and SANDBOX.is_file():
        return [str(SANDBOX), "-D", f"CLIENT_STATE={directory}", "-p", profile]
    if (sys.platform == "linux" and Path("/.dockerenv").is_file()
            and {name for _, name in socket.if_nameindex()} == {"lo"}
            and not Path("/dev/net/tun").exists()):
        return []
    raise RuntimeError("客户端需使用 macOS 沙盒或仅含回环接口的隔离测试容器")


def available_port():
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def management_port(url):
    # Never hand an arbitrary URI (or network hostname) to EasyTier.
    match = re.fullmatch(r"tcp://127\.0\.0\.1:([1-9][0-9]{0,4})/[0-9a-f]{64}", url)
    if not match or int(match[1]) > 65535:
        raise ValueError("仅接受本机 LayerNet 签发的 tcp://127.0.0.1:端口/凭据 地址")
    return int(match[1])


def env_for(directory):
    # Do not inherit ET_CONFIG_FILE, ET_* flags, proxies, or another client's identity.
    return {
        "PATH": "/usr/bin:/bin",
        "HOME": str(directory),
        "TMPDIR": str(directory),
        "LANG": "en_US.UTF-8",
    }


def stop(process):
    if process.poll() is None:
        process.terminate()
        try:
            process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


@contextlib.contextmanager
def client(url, directory, log=subprocess.DEVNULL, *, tcp_ports=(), udp_ports=()):
    port = management_port(url)
    if not CLIENT.is_file():
        raise RuntimeError("缺少官方 ET 2.7.2 客户端")
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    configs = directory / "config"
    configs.mkdir(mode=0o700, exist_ok=True)
    machine = directory / "machine"
    if not machine.exists():
        machine.write_text(str(uuid.uuid4()))
    extra = []
    for proto, ports in (("tcp", tcp_ports), ("udp", udp_ports)):
        for number in ports:
            if type(number) is not int or not 1024 <= number <= 65535:
                raise ValueError("测试监听必须使用非特权端口")
            extra.append(f'(allow network-bind network-inbound (local {proto} "localhost:{number}"))')
    rpc = available_port()
    while rpc in tcp_ports:
        rpc = available_port()
    # ET always starts an RPC socket. Bind it to an ephemeral loopback port.
    # The only network destination the client can connect to is LayerNet.
    profile = f"""
        (version 1)
        (allow default)
        (deny network*)
        (deny mach-lookup (global-name "com.apple.dnssd.service")
                          (global-name "com.apple.mDNSResponder"))
        (allow network-outbound (remote tcp "localhost:{port}"))
        (allow network-bind network-inbound (local tcp "localhost:{rpc}"))
        {chr(10).join(extra)}
        (deny file-write*)
        (allow file-write* (subpath (param "CLIENT_STATE")) (literal "/dev/null"))
    """
    env = dict(env_for(directory), ET_CONFIG_SERVER=url)
    args = [
        *isolated_command(directory, profile),
        str(CLIENT), "--machine-id", str(uuid.UUID(machine.read_text().strip())),
        "--state-dir", str(directory), "--config-dir", str(configs),
        "--rpc-portal", f"127.0.0.1:{rpc}", "--secure-mode=true", "--stun-servers=",
        "--stun-servers-v6=", "--tcp-stun-servers=",
    ]
    process = subprocess.Popen(args, cwd=directory, env=env, stdout=log,
                               stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL)
    try:
        yield process
    finally:
        stop(process)


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser(description="本机隔离 ET 节点，不允许向外部地址发起连接")
    parser.add_argument("--tcp-port", action="append", type=int, default=[], help="额外允许绑定一个本机 TCP 端口，可重复")
    parser.add_argument("--udp-port", action="append", type=int, default=[], help="额外允许绑定一个本机 UDP 端口，可重复")
    args = parser.parse_args()
    if not sys.stdin.isatty():
        raise RuntimeError("请在交互终端运行，凭据不接受命令行参数")
    url = getpass.getpass("粘贴 LayerNet 节点接入地址（输入隐藏） › ").strip()
    key = hashlib.sha256(url.encode("utf-8")).hexdigest()[:24]
    with client(url, LOCAL / "clients" / key, tcp_ports=args.tcp_port, udp_ports=args.udp_port) as process:
        print("已启动本机隔离客户端。请在 LayerNet 确认接入和配置回读，按 Ctrl+C 停止。")
        result = process.wait()
        if result:
            raise RuntimeError(f"客户端退出，状态码 {result}。请确认客户端版本及沙盒可用性。")


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\n本机客户端已停止。")
    except (ValueError, OSError, RuntimeError) as exc:
        sys.exit(str(exc))
