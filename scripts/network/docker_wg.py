#!/usr/bin/env python3
"""Install a tightly scoped LayerNet test profile inside its own Linux container."""

import base64
from ipaddress import IPv4Address, IPv4Network
import json
import re
import subprocess
import sys

DEVICE = "lnwg"
OWNER = "layernet-docker-wg-lab"
PRIVATE = tuple(map(IPv4Network, ("10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16")))


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*args, data=None):
    # Only the private-key operation receives bytes on stdin. Never forward the
    # tool's stderr, which could echo material from a rejected profile.
    result = subprocess.run(
        args, input=data, stdin=subprocess.DEVNULL if data is None else None,
        capture_output=True, timeout=8, env={"PATH": "/usr/sbin:/usr/bin:/sbin:/bin"},
    )
    require(result.returncode == 0, f"{args[0]} {args[1]} failed ({result.returncode})")
    return result.stdout


def profile(text, endpoint, address, routes):
    host, _, port = endpoint.partition(":")
    require(re.fullmatch(r"[1-9][0-9]{0,4}", port) and int(port) <= 65535, "invalid endpoint port")
    for ip in (host, address):
        addr = IPv4Address(ip)
        require(str(addr) == ip and any(addr in net for net in PRIVATE), "expected private IPv4")
    require(host != address and 1 <= len(routes) <= 128, "unexpected endpoint or route count")
    require(len(set(routes)) == len(routes), "duplicate expected route")
    for value in routes:
        network = IPv4Network(value)
        require(str(network) == value and any(network.subnet_of(net) for net in PRIVATE),
                "expected canonical private IPv4 routes")
        require(IPv4Address(host) not in network and value != address + "/32",
                "overlapping endpoint, device or destination")
    allowed = {
        "[Interface]": {"PrivateKey", "Address"},
        "[Peer]": {"PublicKey", "AllowedIPs", "Endpoint", "PersistentKeepalive"},
    }
    groups = {}
    section = None
    for raw in text.splitlines():
        line = raw.partition("#")[0].strip()
        if not line or line.startswith(";"):
            continue
        if line in allowed:
            require(line not in groups, "duplicate WireGuard section")
            section = line
            groups[section] = {}
            continue
        key, sep, value = line.partition("=")
        key, value = key.strip(), value.strip()
        require(section and sep and value and key in allowed[section] and key not in groups[section],
                "unexpected or duplicate WireGuard field")
        groups[section][key] = value
    device, peer = groups.get("[Interface]", {}), groups.get("[Peer]", {})
    require(device.get("Address") == address + "/32", "unexpected WireGuard client address")
    require(peer.get("Endpoint") == endpoint, "unexpected WireGuard endpoint")
    actual = [v.strip() for v in peer.get("AllowedIPs", "").split(",")]
    require(sorted(actual) == sorted(routes), "unexpected WireGuard routes")
    interval = peer.get("PersistentKeepalive", "0")
    require(re.fullmatch(r"[0-9]{1,5}", interval) and int(interval) <= 65535, "invalid keepalive")
    private, public = device.get("PrivateKey", ""), peer.get("PublicKey", "")
    for encoded in (private, public):
        raw = base64.b64decode(encoded, validate=True)
        require(len(raw) == 32 and any(raw) and base64.b64encode(raw).decode() == encoded,
                "invalid WireGuard key")
    require(private != public, "invalid WireGuard key pair")
    return private, public, interval


def up(endpoint, address, routes, text=None):
    if text is None:
        text = sys.stdin.buffer.read(16385).decode("utf-8")
    require(len(text.encode("utf-8")) <= 16384, "profile too long")
    private, public, interval = profile(text, endpoint, address, routes)
    # Never replace an existing link or an existing host route. The initial
    # exclusive add is deliberately outside the cleanup block.
    run("ip", "link", "add", "dev", DEVICE, "type", "wireguard")
    try:
        run("ip", "link", "set", "dev", DEVICE, "alias", OWNER)
        run("wg", "set", DEVICE, "private-key", "/dev/stdin", "peer", public,
            "endpoint", endpoint, "allowed-ips", ",".join(routes),
            "persistent-keepalive", interval, data=(private + "\n").encode("ascii"))
        run("ip", "address", "add", address + "/32", "dev", DEVICE)
        run("ip", "link", "set", "dev", DEVICE, "up")
        for route in routes:
            run("ip", "route", "add", route, "dev", DEVICE, "src", address)
    except BaseException:
        run("ip", "link", "delete", "dev", DEVICE)
        raise


def owned():
    links = json.loads(run("ip", "-j", "-d", "link", "show", "type", "wireguard"))
    return any(link.get("ifname") == DEVICE and link.get("ifalias") == OWNER for link in links)


def status():
    require(owned(), "test WireGuard interface not present")
    # Avoid "dump" and "showconf", which would include private keys.
    handshake = run("wg", "show", DEVICE, "latest-handshakes").split()
    transfer = run("wg", "show", DEVICE, "transfer").split()
    require(len(handshake) == 2 and len(transfer) == 3 and handshake[0] == transfer[0],
            "expected one matching WireGuard peer")
    return dict(handshake=int(handshake[1]), rx=int(transfer[1]), tx=int(transfer[2]))


def main(argv):
    if len(argv) == 4 and argv[0] == "up":
        up(argv[1], argv[2], [argv[3] + "/32"])
    elif len(argv) >= 4 and argv[0] == "up-routes":
        up(argv[1], argv[2], argv[3:])
    elif argv == ["status"]:
        print(json.dumps(status()))
    elif argv == ["down"]:
        if owned():
            run("ip", "link", "delete", "dev", DEVICE)
    else:
        raise RuntimeError("use up ENDPOINT CLIENT_IP TARGET_IP | up-routes ENDPOINT CLIENT_IP CIDR... | status | down")


if __name__ == "__main__":
    try:
        main(sys.argv[1:])
    except RuntimeError as exc:
        sys.exit(str(exc))
    except (OSError, ValueError, subprocess.SubprocessError):
        sys.exit("invalid profile or WireGuard tool failure")
