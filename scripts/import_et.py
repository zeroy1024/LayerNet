#!/usr/bin/env python3
"""Convert a detached EasyTier 2.7.2 NetworkConfig snapshot to a fresh LayerNet draft.

No network I/O. Never embed ET identities, credentials, free-form comments or URLs.
Without --out, print counts and compatibility findings only.
"""

import argparse
from collections import Counter
import contextlib
from ipaddress import IPv4Address, IPv4Network, IPv6Network
import json
import os
from pathlib import Path
import re
import sqlite3
import sys
from uuid import uuid4


class Unsupported(Exception):
    """Messages are fixed labels; never put source values in them."""


def require(condition, message):
    if not condition:
        raise Unsupported(message)


def uid():
    return str(uuid4())


def _fields(pairs):
    # ET's serde exports snake_case, the web client also accepts lowerCamelCase.
    data = {}
    for key, value in pairs:
        key = re.sub("[A-Z]", lambda m: "_" + m[0].lower(), key)
        require(key not in data, "JSON 字段重复或两种命名冲突")
        data[key] = value
    return data


def decode(data):
    return json.loads(data, object_pairs_hook=_fields)


def compact_body(value, label):
    body = json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":")).encode("utf-8")
    require(len(body) <= 1024 * 1024, f"{label}超过 1 MiB，请减少本次迁移的配置量")
    return body


def read_db(path):
    # immutable=1 never touches the source directory. It can miss a live WAL,
    # so insist on a standalone SQLite backup and never open a running server DB.
    path = path.resolve(strict=True)
    require(path.is_file(), "需要独立的 SQLite 快照文件")
    require(not any(Path(str(path) + suffix).exists() for suffix in ("-wal", "-shm", "-journal")),
            "检测到 SQLite 伴随文件，请使用独立的一致性备份")
    with contextlib.closing(sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
        db.execute("PRAGMA trusted_schema=OFF")
        db.execute("PRAGMA query_only=ON")
        tables = {r[0] for r in db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        require("user_running_network_configs" in tables, "缺少 ET Web 的配置表")
        for table in ("networks", "network_members"):
            if table in tables:
                require(db.execute(f"SELECT 1 FROM {table} LIMIT 1").fetchone() is None,
                        "检测到官方集中管理记录，不能从编译后的配置还原原始策略")
        configs = []
        skipped = 0
        owners = set()
        devices = set()
        for user, device, instance, source, disabled, raw in db.execute(
            "SELECT user_id, device_id, network_instance_id, source, disabled, network_config "
            "FROM user_running_network_configs ORDER BY id"
        ):
            if source != "web" or disabled != 0:
                skipped += 1
                continue
            owners.add(user)
            require(len(owners) == 1, "发现多个账号，请逐网络导出 NetworkConfig JSON")
            require(device and device not in devices, "同一设备有多个配置或缺少设备标识")
            devices.add(device)
            cfg = decode(raw)
            require(isinstance(cfg, dict) and instance and cfg.get("instance_id") in (None, instance),
                    "实例 ID 与配置记录不一致")
            cfg["instance_id"] = instance
            configs.append(cfg)
        return configs, skipped


PRIVATE_OR_SHARED = tuple(map(IPv4Network, (
    "10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16", "100.64.0.0/10",
)))
PORTABLE = set("""
    hostname virtual_ipv4 network_length network_name network_secret instance_id
    mtu advanced_settings latency_first enable_magic_dns proxy_cidrs port_forwards
""".split())
# The detached lab deliberately replaces all underlay connectivity settings.
REPLACED = set("""
    networking_method peer_urls public_server_url listener_urls mapped_listeners peers
    no_tun disable_relay_data disable_p2p disable_upnp disable_udp_hole_punching
    disable_tcp_hole_punching disable_sym_hole_punching disable_ipv6 bind_device dev_name
""".split())
UNSUPPORTED = {
    "ACL": {"acl"},
    "VPN": {"vpn_portal_config", "enable_vpn_portal", "vpn_portal_listen_port",
            "vpn_portal_client_network_addr", "vpn_portal_client_network_len"},
    "凭据或加密": {"secure_mode", "credential_file", "managed_credentials", "disable_encryption"},
    "动态地址": {"dhcp", "dhcpv6", "dhcp_ipv4_cidr", "dhcp_ipv6_cidr"},
    "DNS 记录": {"dns", "tld_dns_zone"},
    "出口或静态路由": {"enable_exit_node", "exit_nodes", "enable_manual_routes", "routes"},
    "高级配置": set("""
        use_smoltcp enable_kcp_proxy disable_kcp_input enable_quic_proxy disable_quic_input
        relay_all_peer_rpc enable_relay_network_whitelist relay_network_whitelist
        proxy_forward_by_system enable_socks5 socks5_port enable_private_mode quic_listen_port
        p2p_only lazy_p2p need_p2p ipv6_public_addr_provider ipv6_public_addr_auto
        ipv6_public_addr_prefix enable_udp_broadcast_relay socket_mark prefer_peer_relay
        enable_udp_fec enable_udp_fec_kcp enable_udp_fec_quic
    """.split()),
}
ET_DEFAULTS = {"multi_thread": True, "encryption_algorithm": "aes-gcm", "data_compress_algo": "None",
               "instance_recv_bps_limit": "18446744073709551615"}

# Only typed, portable values may enter a managed draft. Never copy a source
# object wholesale: it may contain account credentials, listeners or peers.
MANAGED_SWITCHES = """
    no_tun use_smoltcp disable_ipv6 bind_device disable_p2p disable_upnp
    disable_sym_hole_punching relay_all_peer_rpc multi_thread enable_kcp_proxy
    disable_kcp_input proxy_forward_by_system enable_private_mode enable_quic_proxy
    disable_quic_input p2p_only lazy_p2p need_p2p enable_udp_broadcast_relay
    prefer_peer_relay enable_udp_fec enable_udp_fec_kcp enable_udp_fec_quic
    dhcpv6 enable_exit_node enable_manual_routes
""".split()
MANAGED_KEYS = set(MANAGED_SWITCHES) | {
    "socket_mark", "dhcp_ipv6_cidr", "routes", "exit_nodes", "enable_socks5", "socks5_port",
}


def check_fields(cfg, managed=False):
    require(isinstance(cfg, dict), "必须是 ET NetworkConfig 对象")
    known = PORTABLE | REPLACED | set(ET_DEFAULTS)
    for category, keys in UNSUPPORTED.items():
        known.update(keys)
        for key in keys & cfg.keys():
            if managed and key in MANAGED_KEYS:
                continue
            value = cfg[key]
            require(value is None or value is False or value == [] or value == "",
                    f"不能无损转换{category}，已拒绝整个草稿")
    require(not cfg.keys() - known, "存在不支持的 ET 字段，已拒绝整个草稿")
    if not managed:
        for key, default in ET_DEFAULTS.items():
            require(cfg.get(key, default) == default, "存在非默认高级配置")
    for key in ("latency_first", "enable_magic_dns"):
        require(type(cfg.get(key, False)) is bool, "网络开关值无效")
    for key in ("port_forwards", "proxy_cidrs"):
        require(isinstance(cfg.get(key, []), list), "代理或转发项必须为数组")


def subnet4(value):
    # ET's CIDR display omits /32 for a single host, including mapped hosts.
    require(isinstance(value, str) and re.fullmatch(r"[0-9.]+(?:/[0-9]{1,2})?", value),
            "需要 IPv4 地址或网段")
    if "/" not in value:
        value += "/32"
    try:
        network = IPv4Network(value)
    except ValueError:
        raise Unsupported("IPv4 网段格式或网络地址无效") from None
    require(str(network) == value, "网段必须使用规范 IPv4 CIDR")
    return network


def managed_advanced(cfg, members):
    advanced = {}
    for key in MANAGED_SWITCHES:
        if cfg.get(key) is not None:
            require(type(cfg[key]) is bool, "高级配置开关值无效")
            advanced[key] = cfg[key]
    if cfg.get("socket_mark") is not None:
        mark = cfg["socket_mark"]
        require(type(mark) is int and 0 <= mark < 2**32, "套接字标记无效")
        advanced["socket_mark"] = mark
    if cfg.get("instance_recv_bps_limit") is not None:
        limit = cfg["instance_recv_bps_limit"]
        require(type(limit) in (int, str) and re.fullmatch(r"[1-9][0-9]{0,19}", str(limit))
                and int(limit) < 2**64, "接收限速无效")
        advanced["instance_recv_bps_limit"] = str(limit)
    if cfg.get("data_compress_algo") is not None:
        algo = cfg["data_compress_algo"]
        codecs = {1: "none", 2: "zstd", 3: "lzo", "none": "none", "zstd": "zstd", "lzo": "lzo"}
        if isinstance(algo, str):
            algo = algo.lower()
        require(type(algo) in (int, str) and algo in codecs, "压缩算法无效")
        advanced["data_compress_algo"] = codecs[algo]
    if cfg.get("encryption_algorithm") is not None:
        algo = cfg["encryption_algorithm"]
        require(isinstance(algo, str), "加密算法无效")
        algo = algo.removeprefix("openssl-")
        if algo == "chacha20-poly1305":
            algo = "chacha20"
        require(algo in ("aes-gcm", "aes-256-gcm", "chacha20"), "不支持导入此加密算法")
        advanced["encryption_algorithm"] = algo
    if cfg.get("dhcp_ipv6_cidr") not in (None, ""):
        cidr = cfg["dhcp_ipv6_cidr"]
        require(isinstance(cidr, str) and re.fullmatch(r"[0-9a-fA-F:]+/[0-9]{1,3}", cidr),
                "DHCPv6 网段格式无效")
        try:
            network = IPv6Network(cidr)
        except ValueError:
            raise Unsupported("DHCPv6 网段无效") from None
        require(network.prefixlen <= 126 and network.subnet_of(IPv6Network("fc00::/7")),
                "仅迁移前缀最长为 /126 的 IPv6 本地唯一地址网段")
        advanced["dhcp_ipv6_cidr"] = str(network)
        # NetworkConfig::gen_config implicitly enables DHCPv6 for a CIDR.
        advanced.setdefault("dhcpv6", True)
    for key in ("routes", "exit_nodes"):
        if key not in cfg:
            continue
        values = cfg[key]
        require(isinstance(values, list) and len(values) <= 128 and all(isinstance(v, str) for v in values),
                "手动路由或出口地址最多 128 项")
        if key == "routes":
            advanced[key] = [str(subnet4(v)) for v in values]
        else:
            require(all(ip in members for ip in values), "出口地址必须是本批次的节点虚拟 IP")
            advanced[key] = list(values)
        require(len(values) == len(set(advanced[key])), "手动路由或出口地址不允许重复")
    if "enable_socks5" in cfg or "socks5_port" in cfg:
        enabled, port = cfg.get("enable_socks5", False), cfg.get("socks5_port", 0)
        require(type(enabled) is bool and type(port) is int and int(enabled) <= port <= 65535,
                "SOCKS5 端口或开关无效")
        # ET listens on all IPv4 interfaces. Never start an imported proxy.
        advanced["socks5_port"] = 0
    return advanced


def mode(values, fallback):
    counts = Counter(values)
    return max(counts, key=lambda key: (counts[key], key == fallback))


def service(raw, node, number, allow_node_bind=False):
    keys = {"bind_ip", "bind_port", "dst_ip", "dst_port", "proto"}
    require(isinstance(raw, dict) and keys <= raw.keys() <= keys | {"comment"},
            "转发字段不完整或含不支持的访问限制")
    require(raw["bind_ip"] == "127.0.0.1" or (allow_node_bind and raw["bind_ip"] == node["ip"]),
            "服务监听地址不在允许范围内")
    require(raw["proto"] in ("tcp", "udp"), "服务只支持 TCP 或 UDP")
    require(all(type(raw[k]) is int and 1 <= raw[k] <= 65535 for k in ("bind_port", "dst_port")),
            "服务端口超出范围")
    dest = raw["dst_ip"]
    require(isinstance(dest, str) and any(IPv4Address(dest) in net for net in PRIVATE_OR_SHARED),
            "服务目标必须是私有 IPv4 地址或 100.64.0.0/10 内的共享地址")
    return dict(id=uid(), name=f"Service-{number}", node_id=node["id"], enabled=False,
                bind_ip=raw["bind_ip"], bind_port=raw["bind_port"], target_ip=dest,
                target_port=raw["dst_port"], protocol=raw["proto"])


def convert(configs, name="Imported", *, allow_node_bind=False, managed=False):
    require(isinstance(configs, list) and configs, "没有可转换的网络配置")
    require(len(configs) <= 512, "每个网络最多 512 个节点")
    require(1 <= len(name.strip()) <= 48 and name.isprintable(), "网络显示名无效")
    nodes, routes, services = [], [], []
    used_ips, used_names, scopes, bindings = set(), set(), [], set()
    for index, cfg in enumerate(configs, 1):
        check_fields(cfg, managed)
        require(len(routes) + len(cfg.get("proxy_cidrs", [])) <= 512 and
                len(services) + len(cfg.get("port_forwards", [])) <= 512,
                "路由或服务超过 512 条")
        for key in ("network_name", "network_secret"):
            require(cfg.get(key) == configs[0].get(key), "配置属于不同网络或使用不同密钥")
        ip = cfg.get("virtual_ipv4")
        prefix = cfg.get("network_length", 24)
        require(isinstance(ip, str) and type(prefix) is int and 16 <= prefix <= 30, "需要静态 IPv4 和 /16 至 /30 前缀")
        addr = IPv4Address(ip)
        subnet = IPv4Network((addr, prefix), strict=False)
        require(any(subnet.subnet_of(p) for p in PRIVATE_OR_SHARED) and addr not in (subnet[0], subnet[-1]),
                "IP 必须是私有 IPv4 网段或 100.64.0.0/10 内的可用主机地址")
        require(not scopes or subnet == scopes[0], "配置跨越多个虚拟子网")
        if not scopes:
            scopes.append(subnet)
        require(addr not in used_ips, "节点 IPv4 冲突")
        used_ips.add(addr)
        host = cfg.get("hostname", f"Node-{index}")
        require(isinstance(host, str) and re.fullmatch(r"(?!-)[A-Za-z0-9-]{1,32}(?<!-)", host),
                "主机名不符合 LayerNet 节点命名约束")
        require(host.lower() not in used_names, "节点名称冲突")
        used_names.add(host.lower())
        mtu = cfg.get("mtu", 1380)
        require(type(mtu) is int and 576 <= mtu <= 9000, "MTU 数值无效")
        node = dict(id=uid(), name=host, ip=str(addr), mtu_override=mtu)
        nodes.append(node)
        originals = []
        for cidr in cfg.get("proxy_cidrs", []):
            require(isinstance(cidr, str), "代理网段格式无效")
            real, arrow, mapped = cidr.partition("->")
            require(not arrow or managed, "映射代理网段需要 --managed")
            route = subnet4(real)
            require(any(route.subnet_of(p) for p in PRIVATE_OR_SHARED)
                    and not any(route.overlaps(s) for s in originals),
                    "同一节点代理网段冲突或超出私有和共享 IPv4 地址范围")
            originals.append(route)
            published = subnet4(mapped) if arrow else route
            require(not arrow or (route != published and route.prefixlen == published.prefixlen),
                    "映射网段必须与实际网段不同且前缀长度相等")
            require(any(published.subnet_of(p) for p in PRIVATE_OR_SHARED)
                    and not any(published.overlaps(s) for s in scopes),
                    "代理网段冲突或超出私有和共享 IPv4 地址范围")
            scopes.append(published)
            routes.append(dict(id=uid(), name=f"Route-{len(routes)+1}", node_id=node["id"],
                               cidr=str(route), enabled=False))
            if arrow:
                routes[-1]["mapped_cidr"] = str(published)
        for forward in cfg.get("port_forwards", []):
            item = service(forward, node, len(services) + 1, allow_node_bind)
            binding = (node["id"], item["protocol"], item["bind_port"])
            require(binding not in bindings, "同一节点的服务监听端口冲突")
            bindings.add(binding)
            services.append(item)

    mtu = mode([n["mtu_override"] for n in nodes], 1380)
    settings = {"latency_first": "latency_first", "magic_dns": "enable_magic_dns"}
    defaults = {k: mode([c.get(key, False) for c in configs], False) for k, key in settings.items()}
    defaults.update(relay=False, udp_punch=False, tcp_punch=False)
    overrides = {}
    members = {node["ip"] for node in nodes}
    for node, cfg in zip(nodes, configs):
        if node["mtu_override"] == mtu:
            node["mtu_override"] = None
        diff = {k: cfg.get(key, False) for k, key in settings.items() if cfg.get(key, False) != defaults[k]}
        if managed:
            advanced = managed_advanced(cfg, members)
            if advanced:
                diff["advanced"] = advanced
        if diff:
            overrides[node["id"]] = diff
    return dict(name=name.strip(), cidr=str(scopes[0]), mtu=mtu, nodes=nodes, policy=dict(
        defaults=defaults, overrides=overrides, peers=[], routes=routes, services=services,
        firewall=dict(default_action="allow", rules=[]), vpn=[]))


def demo():
    raw = [dict(hostname=host, virtual_ipv4=f"10.42.0.{last}") for host, last in (
        ("Atlas", 31), ("Ceres", 37), ("Lyra", 43), ("Nova", 49), ("Orion", 55),
        ("Vega", 61), ("Aero-Gateway", 67), ("Sol-Gateway", 73))]
    raw[3].update(mtu=1300, latency_first=True)
    raw[4].update(enable_magic_dns=True)
    raw[1]["proxy_cidrs"] = ["172.28.61.0/24"]
    raw[6]["proxy_cidrs"] = ["172.28.62.0/24"]
    raw[7]["proxy_cidrs"] = [f"172.28.{i}.0/24" for i in (63, 64, 65)]
    return raw


def main():
    parser = argparse.ArgumentParser(description="离线核对 ET 2.7.2 快照，仅 --out 创建脱离旧网的草稿")
    source = parser.add_mutually_exclusive_group(required=True)
    source.add_argument("--demo", action="store_true", help="生成 OrbitLab 模拟数据")
    source.add_argument("--db", type=Path, help="独立 ET Web SQLite 备份")
    source.add_argument("--json", type=Path, help="NetworkConfig 对象或数组")
    parser.add_argument("--name", help="新网络显示名")
    parser.add_argument("--managed", action="store_true", help="为集中管理模式转换可移植高级配置和映射路由")
    parser.add_argument("--out", type=Path, help="新文件，不覆盖已有内容")
    args = parser.parse_args()
    skipped = 0
    if args.db:
        configs, skipped = read_db(args.db)
    elif args.json:
        configs = decode(args.json.read_bytes())
        if isinstance(configs, dict):
            configs = [configs]
    else:
        configs = demo()
    draft = convert(configs, args.name or ("OrbitLab" if args.demo else "Imported"), managed=args.managed)
    policy = draft["policy"]
    if args.demo:
        for item, label in zip(policy["routes"], ("展厅网络", "设计工坊", "制作中心", "素材仓库", "演示舞台")):
            item.update(name=label)
    body = compact_body(draft, "导入草稿")
    print(f"可生成独立草稿 · 节点 {len(configs)} · 路由 {len(policy['routes'])} · 服务 {len(policy['services'])} · 已跳过停用或非 Web 记录 {skipped}")
    print("重建身份及密钥，移除旧连接和监听地址。子网代理和端口转发保持停用。")
    if args.managed:
        print("集中管理草稿保留节点高级配置。接入前请逐项核对手动路由和出口设置。")
        if any(cfg.get("enable_socks5") for cfg in configs):
            print("SOCKS5 已关闭。确认宿主机访问限制后，需在服务页重新设置端口并启用。")
        if any(cfg.get("disable_p2p") and cfg.get("p2p_only") for cfg in configs):
            print("部分节点关闭自动 P2P 且要求仅直连。请核对可用的直连路径。")
    if args.out:
        with args.out.open("xb") as output:
            output.write(body)
        print("已写入私有草稿，含主机名和地址。未连接控制面。")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main()
    except Unsupported as exc:
        sys.exit(str(exc))
    except FileExistsError:
        sys.exit("目标路径已存在，未覆盖")
    except (OSError, sqlite3.Error, ValueError, TypeError, RecursionError):
        sys.exit("无法读取或转换，请检查快照格式、IPv4 地址及文件权限")
