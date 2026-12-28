#!/usr/bin/env python3
"""Small IPv4 STUN binding fixture for the isolated LayerNet Docker NAT lab."""

import argparse
import asyncio
from contextlib import ExitStack
from ipaddress import IPv4Address, IPv4Network
import socket
import struct


LAB = IPv4Network("10.236.223.0/24")
COOKIE = 0x2112A442
HEADER = struct.Struct("!HHI12s")
MAX_BODY = 4096 - HEADER.size


def lab_host(host):
    address = IPv4Address(host)
    if address not in LAB or address in (LAB.network_address, LAB.broadcast_address):
        raise ValueError("only assigned IPv4 hosts on the isolated lab network are allowed")
    return str(address)


def binding(data, peer):
    """Return (reply, change flags), or None for an invalid/unrelated datagram."""
    try:
        address = lab_host(peer[0])
    except ValueError:
        return None
    if not 0 < peer[1] <= 65535 or len(data) < HEADER.size:
        return None
    msg, size, cookie, tid = HEADER.unpack_from(data)
    if msg != 0x0001 or cookie != COOKIE or size != len(data) - HEADER.size or size > MAX_BODY or size % 4:
        return None
    change = None
    offset = HEADER.size
    while offset < len(data):
        tag, length = struct.unpack_from("!HH", data, offset)
        offset += 4
        if offset + length > len(data):
            return None
        if tag == 0x0003:  # CHANGE-REQUEST, used by the ET UDP detector
            if length != 4 or change is not None:
                return None
            change = struct.unpack_from("!I", data, offset)[0]
            if change & ~6:
                return None
        elif tag < 0x8000:
            return None
        offset += (length + 3) & ~3
    # RFC 5389 XOR-MAPPED-ADDRESS. Echo the entire transaction ID, including
    # EasyTier's prefix. The destination always comes from the accepted socket.
    mapped = struct.pack("!HHBBHI", 0x0020, 8, 0, 1, peer[1] ^ (COOKIE >> 16),
                         int(IPv4Address(address)) ^ COOKIE)
    return HEADER.pack(0x0101, len(mapped), COOKIE, tid) + mapped, change or 0


class Datagram(asyncio.DatagramProtocol):
    def __init__(self, sockets, local, alternate, port, change_port):
        self.sockets = sockets
        self.local = local
        self.alternate = alternate
        self.port = port
        self.change_port = change_port

    def datagram_received(self, data, peer):
        result = binding(data, peer)
        if result is None:
            return
        reply, flags = result
        source = self.alternate if flags & 4 else self.local
        sock = self.sockets.get((source, self.change_port if flags & 2 else self.port))
        if sock is not None:
            sock.sendto(reply, peer)


async def on_tcp(reader, writer):
    # ET sends one binding request per connection; no extra length prefix.
    try:
        peer = writer.get_extra_info("peername")
        lab_host(peer[0])
        header = await asyncio.wait_for(reader.readexactly(HEADER.size), timeout=3)
        size = HEADER.unpack(header)[1]
        if size > MAX_BODY or size % 4:
            return
        body = await asyncio.wait_for(reader.readexactly(size), timeout=3)
        result = binding(header + body, peer)
        if result is not None:
            writer.write(result[0])
            await asyncio.wait_for(writer.drain(), timeout=3)
    except (ValueError, OSError, asyncio.IncompleteReadError, asyncio.TimeoutError):
        pass
    finally:
        writer.close()


async def serve(hosts, port):
    hosts = [lab_host(host) for host in hosts]
    if not hosts or len(set(hosts)) != len(hosts) or not 1024 <= port <= 65534:
        raise ValueError("use distinct lab addresses and a main port in 1024..65534")
    loop = asyncio.get_running_loop()
    sockets = {}
    with ExitStack() as stack:
        for i, host in enumerate(hosts):
            other = hosts[(i + 1) % len(hosts)]
            for local_port, change_port in ((port, port + 1), (port + 1, port)):
                addr = (host, local_port)
                # Each UDP socket can receive a normal request, too. The
                # alternate port switches back to the primary for CHANGE-PORT.
                transport, _ = await loop.create_datagram_endpoint(
                    lambda: Datagram(sockets, host, other, local_port, change_port),
                    local_addr=addr, family=socket.AF_INET,
                )
                stack.callback(transport.close)
                sockets[addr] = transport
            server = await asyncio.start_server(on_tcp, host, port, family=socket.AF_INET, limit=4096)
            stack.callback(server.close)
        print("STUN_READY", flush=True)
        await asyncio.Event().wait()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("hosts", nargs="+", type=lab_host, help=f"assigned container IPv4 in {LAB}")
    parser.add_argument("--port", type=int, default=3478, help="TCP/UDP port, also reserves UDP port + 1")
    args = parser.parse_args()
    try:
        asyncio.run(serve(args.hosts, args.port))
    except KeyboardInterrupt:
        pass
    except (OSError, ValueError) as exc:
        parser.exit(1, f"STUN startup failed: {exc}\n")
