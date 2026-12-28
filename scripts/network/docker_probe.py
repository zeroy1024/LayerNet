#!/usr/bin/env python3
"""One fixture per isolated Docker container. No host networking or published ports."""

import errno
import ipaddress
import json
import math
import os
from pathlib import Path
import re
import secrets
import select
import socket
import sys
import time


PORTS = {"tcp": (38401, 39401), "udp": (38402, 39402)}
PRIVATE = tuple(map(ipaddress.IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))
STATE = Path("/tmp/layernet-probe.json")
REQUEST = re.compile(rb"LayerNet/1 probe ([0-9a-f]{32})\n")
BLOCKED = {
    errno.ECONNREFUSED, errno.ECONNRESET, errno.ECONNABORTED, errno.EPIPE,
    errno.ETIMEDOUT, errno.ENETUNREACH, errno.EHOSTUNREACH, errno.EHOSTDOWN,
}


def identity(value):
    if not re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", value):
        raise ValueError("invalid fixture ID")
    return value.encode("ascii")


def destination(protocol, target, port):
    ip = ipaddress.IPv4Address(target)
    if target != "127.0.0.1" and not any(ip in net for net in PRIVATE):
        raise ValueError("expected a private test IPv4 address or 127.0.0.1")
    if protocol not in PORTS or port not in PORTS[protocol]:
        raise ValueError("unexpected test protocol or port")
    return str(ip), port


def response(service, nonce):
    return b"LayerNet/1 reply " + service + b" " + nonce + b"\n"


def save(counts):
    # Publish before responding so the next docker exec sees the completed hit.
    pending = STATE.with_suffix(".pending")
    pending.write_text(json.dumps(counts), encoding="ascii")
    os.replace(pending, STATE)


def reply(protocol, packet, service, counts):
    match = REQUEST.fullmatch(packet)
    if not match:
        return None
    counts[protocol] += 1
    save(counts)
    return response(service, match[1])


def line(sock, deadline):
    packet = bytearray()
    while b"\n" not in packet and len(packet) < 128:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            if packet:
                break
            raise TimeoutError
        sock.settimeout(remaining)
        try:
            part = sock.recv(128 - len(packet))
        except (TimeoutError, ConnectionResetError):
            if packet:
                break  # A truncated reply is a mismatch, never a successful denial.
            raise
        if not part:
            break
        packet.extend(part)
    return bytes(packet)


def serve(service):
    counts = {"tcp": 0, "udp": 0}
    with socket.socket() as tcp, socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as udp:
        tcp.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        tcp.bind(("0.0.0.0", PORTS["tcp"][0]))
        tcp.listen()
        udp.bind(("0.0.0.0", PORTS["udp"][0]))
        save(counts)
        while True:
            ready, _, _ = select.select([tcp, udp], [], [])
            if udp in ready:
                packet, addr = udp.recvfrom(128)
                message = reply("udp", packet, service, counts)
                if message:
                    udp.sendto(message, addr)
            if tcp in ready:
                conn, _ = tcp.accept()
                with conn:
                    try:
                        packet = line(conn, time.monotonic() + 1)
                        message = reply("tcp", packet, service, counts)
                        if message:
                            conn.sendall(message)
                    except (TimeoutError, ConnectionError):
                        pass  # A disconnected probe must not stop the fixture.


def check(protocol, target, port, service, timeout):
    addr = destination(protocol, target, port)
    if not math.isfinite(timeout) or timeout <= 0:
        raise ValueError("expected a finite positive timeout")
    nonce = secrets.token_hex(16).encode("ascii")
    request = b"LayerNet/1 probe " + nonce + b"\n"
    deadline = time.monotonic() + timeout
    kind = socket.SOCK_STREAM if protocol == "tcp" else socket.SOCK_DGRAM
    try:
        with socket.socket(socket.AF_INET, kind) as sock:
            sock.settimeout(timeout)
            sock.connect(addr)
            sock.sendall(request)
            if protocol == "tcp":
                data = line(sock, deadline)
                if not data:
                    return 2  # A forwarder may close without returning any data.
            else:
                data = sock.recv(128)
    except TimeoutError:
        return 2
    except OSError as exc:
        if exc.errno in BLOCKED:
            return 2
        raise
    if data != response(service, nonce):
        print("unexpected test response", file=sys.stderr)
        return 1
    return 0


def main(args):
    if args == ["count"]:
        print(STATE.read_text(encoding="ascii"))
        return 0
    if len(args) == 2 and args[0] == "serve":
        serve(identity(args[1]))
    if len(args) in (5, 6) and args[0] == "check":
        return check(args[1], args[2], int(args[3]), identity(args[4]),
                     float(args[5]) if len(args) == 6 else 3.0)
    raise ValueError("use serve ID, count, or check tcp|udp IPv4 PORT ID [TIMEOUT]")


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except (OSError, ValueError, OverflowError) as error:
        print(error, file=sys.stderr)
        sys.exit(1)
