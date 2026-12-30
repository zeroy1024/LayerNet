#!/usr/bin/env python3
"""Offline ET 2.7.2 identity staging. Only the local Rust process receives the secret."""

import argparse
from contextlib import closing
from ipaddress import IPv6Address
import json
import os
from pathlib import Path
import re
import secrets
import sqlite3
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from uuid import UUID, uuid4

sys.dont_write_bytecode = True
if __package__:
    from . import db_snapshot
    from .import_et import Unsupported, compact_body, convert, decode, demo, mode, read_db, require
else:
    import db_snapshot
    from import_et import Unsupported, compact_body, convert, decode, demo, mode, read_db, require

ROOT = Path(__file__).resolve().parents[1]

# ET 2.7.2 protocol_default_port and the transport groups in validation::sockets.
LISTENERS = {
    "tcp": ("tcp", 11010), "ws": ("tcp", 80), "wss": ("tcp", 443),
    "udp": ("udp", 11010), "wg": ("udp", 11011), "quic": ("udp", 11012),
    "faketcp": ("faketcp", 11013),
}


def resolve_server(override=None):
    if override:
        path = Path(override)
        require(path.is_file(), "指定的 layernet-server 可执行文件不存在")
        return path
    candidates = [
        p for p in (ROOT / "target/release/layernet-server", ROOT / "target/debug/layernet-server")
        if p.is_file()
    ]
    require(bool(candidates), "未找到已构建的 layernet-server（target/release 或 target/debug）")
    return max(candidates, key=lambda p: p.stat().st_mtime)


def mesh_port(cfg):
    listeners = cfg.get("listener_urls", [])
    require(isinstance(listeners, list) and all(isinstance(v, str) for v in listeners),
            "ET 监听配置格式无效")
    matches = [re.fullmatch(r"(tcp|udp)://0\.0\.0\.0:([0-9]{1,5})/?", v) for v in listeners]
    if len(matches) != 2 or not all(matches):
        return None
    ports = {int(m[2]) for m in matches}
    if len(ports) != 1 or {m[1] for m in matches} != {"tcp", "udp"}:
        return None
    value = ports.pop()
    require(1 <= value <= 65535, "ET 监听端口无效")
    return value


def listener_ports(values, *, mapped=False):
    require(isinstance(values, list) and len(values) <= 128, "每节点最多 128 个监听地址")
    binds = {}
    for value in values:
        require(isinstance(value, str) and len(value.encode()) <= 260
                and not re.search(r"[\s\x00-\x1f\x7f\\?#@]", value), "监听地址格式无效")
        try:
            url = urlsplit(value)
            port = url.port
        except ValueError:
            raise Unsupported("监听地址或端口无效") from None
        require(url.scheme in LISTENERS and url.hostname and url.path in ("", "/") and port != 0,
                "监听地址缺少有效的组网协议、主机或端口")
        if mapped:
            continue
        protocol, default = LISTENERS[url.scheme]
        hosts = binds.setdefault((protocol, port if port is not None else default), set())
        host = url.hostname
        if ":" in host:
            host = str(IPv6Address(host))
        wildcard = "::" if ":" in host else "0.0.0.0"
        require(not any((":" in other) == (":" in host)
                        and (host == other or wildcard in (host, other)) for other in hosts),
                "同一节点上多个组网监听地址冲突")
        hosts.add(host)
    return set(binds)


def endpoint(value):
    require(isinstance(value, str) and len(value) <= 260 and value.isascii()
            and not re.search(r"[\s\\?#@%]", value), "对端地址含凭据或不支持的内容")
    url = urlsplit(value)
    require(url.scheme in ("tcp", "udp", "quic", "ws", "wss") and url.hostname
            and re.fullmatch(r"[a-z0-9.:-]+", url.hostname) and url.path in ("", "/")
            and (url.port or (url.port is None and url.scheme in ("ws", "wss"))),
            "对端地址仅支持协议、主机和端口")
    return value


def peers(cfg):
    structured = cfg.get("peers", [])
    simple = cfg.get("peer_urls", [])
    require(isinstance(structured, list) and isinstance(simple, list), "手动对端配置必须为数组")
    urls = []
    for peer in structured:
        require(isinstance(peer, dict) and peer.keys() <= {"uri", "peer_public_key"}
                and not peer.get("peer_public_key"), "不支持带公钥或其他限制的对等节点")
        urls.append(endpoint(peer.get("uri")))
    simple = [endpoint(uri) for uri in simple]
    require(not (urls and simple and urls != simple), "两种手动对端配置不一致")
    method = cfg.get("networking_method")
    require(type(method) in (str, int, type(None)) and method in
            (0, 1, 2, "PublicServer", "Manual", "Standalone", None), "组网方式不受支持")
    if cfg.get("public_server_url"):
        public = endpoint(cfg["public_server_url"])
        require(method in (None, 0, "PublicServer") and not simple and not urls,
                "公共入口与手动对端不一致")
        urls = [public]
    if method in (0, "PublicServer"):
        require(bool(urls), "公共组网缺少有效对端地址")
    urls = urls or simple
    require(len(urls) <= 32 and not (urls and method in (2, "Standalone")), "手动对端过多或组网方式冲突")
    return urls


def prepare(configs, name):
    require(isinstance(configs, list) and configs and all(isinstance(c, dict) for c in configs),
            "需要一个或多个完整的 NetworkConfig 对象")
    network = configs[0].get("network_name")
    secret = configs[0].get("network_secret")
    require(isinstance(network, str) and network.isprintable() and network.strip()
            and len(network.encode()) <= 255, "原 ET 网络名缺失或格式无效")
    require(isinstance(secret, str) and secret.strip() and len(secret.encode()) <= 4096
            and secret.lower() not in ("<redacted>", "[redacted]") and set(secret) != {"*"},
            "缺少未脱敏的 ET 网络密钥")
    draft = convert(configs, name, allow_node_bind=True, managed=True)
    policy = draft["policy"]
    common_peers = peers(configs[0])
    warnings = set()
    mesh = {mesh_port(c) for c in configs}
    if len(mesh) == 1 and None not in mesh:
        policy["listen_port"] = mesh.pop()
    ports = {}
    instances = {}
    flags = []
    for node, cfg in zip(draft["nodes"], configs):
        raw_id = cfg.get("instance_id")
        require(isinstance(raw_id, str) and UUID(raw_id).int != 0, "节点缺少原始 ET 实例 UUID")
        instances[node["id"]] = str(UUID(raw_id))
        require(peers(cfg) == common_peers, "各节点的手动对端列表不同，无法合并为同一份网络配置")
        for key in ("disable_relay_data", "disable_udp_hole_punching", "disable_sym_hole_punching",
                    "disable_tcp_hole_punching", "bind_device", "enable_private_mode",
                    "disable_upnp", "disable_ipv6", "disable_p2p", "no_tun"):
            require(type(cfg.get(key, False)) is bool, "底层网络开关格式无效")
        udp = not cfg.get("disable_udp_hole_punching", False)
        symmetric = not cfg.get("disable_sym_hole_punching", False)
        flags.append(dict(relay=not cfg.get("disable_relay_data", False),
                          udp_punch=udp, tcp_punch=not cfg.get("disable_tcp_hole_punching", False)))
        adv = policy["overrides"].get(node["id"], {}).get("advanced", {})
        if "mapped_listeners" in cfg:
            listener_ports(cfg["mapped_listeners"], mapped=True)
            adv["mapped_listeners"] = list(cfg["mapped_listeners"])
        if cfg.get("dev_name"):
            dev = cfg["dev_name"]
            require(isinstance(dev, str) and len(dev.encode()) <= 64 and dev.strip() == dev
                    and "/" not in dev and "\\" not in dev and dev not in (".", ".."),
                    "虚拟网卡名称无效")
            adv["dev_name"] = dev
        if "listen_port" not in policy and "listener_urls" in cfg:
            # Preserve even a standard TCP+UDP pair when other nodes differ.
            adv["listener_urls"] = list(cfg["listener_urls"])
            ports[node["id"]] = listener_ports(adv["listener_urls"])
            warnings.add("组网监听已按节点保留，空列表表示不监听")
        else:
            if "listen_port" not in policy:
                warnings.add("部分节点缺少监听配置，将使用默认 TCP、UDP 11010")
            port = policy.get("listen_port", 11010)
            ports[node["id"]] = {("tcp", port), ("udp", port)}
        if udp != symmetric:
            adv["disable_sym_hole_punching"] = not symmetric
        if adv:
            policy["overrides"].setdefault(node["id"], {})["advanced"] = adv
        if not cfg.get("hostname"):
            warnings.add("缺失的节点名已自动生成，需复核主机名")
        if cfg.get("networking_method") not in (1, "Manual"):
            warnings.add("组网配置统一转换为手动对端，需核对可达性")
    if not common_peers:
        warnings.add("未提供手动对端，需另行确认组网方式")
    policy["peers"] = common_peers
    for key in flags[0]:
        value = mode([flag[key] for flag in flags], True)
        policy["defaults"][key] = value
        for node, flag in zip(draft["nodes"], flags):
            if flag[key] != value:
                policy["overrides"].setdefault(node["id"], {})[key] = flag[key]
    for resource in policy["routes"] + policy["services"]:
        resource["enabled"] = True
    require(all((s["protocol"], s["bind_port"]) not in ports[s["node_id"]] for s in policy["services"]),
            "服务端口与组网监听端口冲突")
    if policy["services"]:
        warnings.add("转发保留监听、目标与协议，原注释替换为生成的服务名")
    # A secret copied into another field must not reach the plaintext policy
    # or history. Short values are checked by exact JSON string equality.
    public = json.dumps(draft, ensure_ascii=False)
    require(json.dumps(secret, ensure_ascii=False) not in public
            and (len(secret) < 8 or secret not in public), "草稿字段意外包含原密钥，已停止")
    payload = dict(draft=draft, network_name=network, network_secret=secret, instance_ids=instances)
    compact_body(payload, "暂存请求")
    return payload, warnings


def stage(payload, dest, server_bin=None):
    server_path = resolve_server(server_bin)
    require(not any(os.path.lexists(str(dest) + suffix) for suffix in ("", "-wal", "-shm", "-journal")),
            "目标数据库或伴随文件已存在，未覆盖")
    require(dest.parent.is_dir(), "需要现有目标目录")
    env = dict(PATH="/usr/bin:/bin", LAYERNET_DB=str(dest.absolute()),
               LAYERNET_HTTP_ADDR="offline", LAYERNET_ET_ADDR="offline")
    body = compact_body(payload, "暂存请求")
    result = subprocess.run([str(server_path), "stage-import"], input=body, env=env, cwd=ROOT,
                            capture_output=True, timeout=30)
    # Never forward child output that could contain a parser diagnostic.
    require(result.returncode == 0 and dest.is_file(),
            "暂存失败，请检查版本和目标目录。若生成了文件，请保留并换新路径复测")


def main():
    cli = argparse.ArgumentParser(description="保留 ET 身份的离线预检，只有指定 --dest 才会新建观察库")
    inputs = cli.add_mutually_exclusive_group(required=True)
    inputs.add_argument("--db", type=Path, help="离线 ET Web 独立备份")
    inputs.add_argument("--json", type=Path, help="原始 NetworkConfig 对象或数组")
    inputs.add_argument("--self-test", action="store_true", help="临时伪造样例演练，完全离线")
    cli.add_argument("--name", default="Staged", help="LayerNet 显示名，独立于原始 ET 网络名")
    cli.add_argument("--dest", type=Path, help="尚不存在的新数据库")
    cli.add_argument("--server", type=Path, help="layernet-server 可执行文件路径（默认自动选择 release/debug）")
    args = cli.parse_args()
    if args.self_test:
        require(not args.dest, "自测只使用独立临时目录")
        return self_test(args.server)
    skipped = 0
    if args.db:
        configs, skipped = read_db(args.db)
    else:
        configs = decode(args.json.read_bytes())
        if isinstance(configs, dict):
            configs = [configs]
    payload, warnings = prepare(configs, args.name)
    policy = payload["draft"]["policy"]
    print(f"节点 {len(configs)} · 路由 {len(policy['routes'])} · 服务 {len(policy['services'])} · 已跳过停用或非 Web 记录 {skipped}")
    for message in sorted(warnings):
        print("注意 ·", message)
    if args.dest:
        stage(payload, args.dest, args.server)
        print("已在独立新库暂存，全部节点保持观察锁定。需在控制台单独轮换节点接入凭据。")
    else:
        print("预检完成，未创建数据库或连接旧节点。")


def self_test(server_bin=None):
    local = ROOT / ".local"
    local.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(dir=local, prefix="stage-") as folder:
        base = Path(folder)
        secret = secrets.token_hex(32)
        network = secrets.token_hex(16)
        configs = demo()
        shared = str(uuid4())
        for cfg in configs:
            cfg.update(network_name=network, network_secret=secret, networking_method="Manual",
                       listener_urls=["udp://0.0.0.0:14987", "tcp://0.0.0.0:14987"],
                       peer_urls=["tcp://127.0.0.1:19999"], instance_id=shared)
        configs[0].update(disable_relay_data=True, disable_tcp_hole_punching=True)
        configs[1].update(port_forwards=[dict(proto="tcp", bind_ip=configs[1]["virtual_ipv4"],
                            bind_port=9988, dst_ip=configs[0]["virtual_ipv4"], dst_port=80)])
        source = base / "et.db"
        with closing(sqlite3.connect(source)) as db:
            db.execute("""CREATE TABLE user_running_network_configs(
                id INTEGER PRIMARY KEY,user_id,device_id,network_instance_id,source,disabled,network_config)""")
            for cfg in configs:
                raw = dict(cfg)
                raw.pop("instance_id")
                db.execute("INSERT INTO user_running_network_configs VALUES(NULL,1,?,?,'web',0,?)",
                           (str(uuid4()), shared, json.dumps(raw)))
            db.commit()
        original = source.read_bytes()
        records, _ = read_db(source)
        require(source.read_bytes() == original, "样例源快照意外变更")
        dest = base / "staged.db"
        for data, output in ((records, dest), (decode(json.dumps(configs)), base / "json.db")):
            payload, _ = prepare(data, "Staged")
            stage(payload, output, server_bin)
            # stage-import has closed its sole writer and checkpointed the WAL.
            with closing(sqlite3.connect(output.as_uri() + "?mode=ro&immutable=1", uri=True)) as db:
                count, = db.execute("SELECT count(*) FROM nodes WHERE observing=1 AND et_instance=?", (shared,)).fetchone()
                label, key, text = db.execute("SELECT et_name, network_secret, policy FROM networks").fetchone()
                require(count == 8 and label == network and key == secret, "观察锁或网络身份存储异常")
                policy = json.loads(text)
                require(policy.get("listen_port") == 14987 and len(policy["routes"]) == 5
                        and all(r["enabled"] for r in policy["routes"])
                        and policy["services"][0]["enabled"] and policy["defaults"]["relay"]
                        and policy["overrides"][payload["draft"]["nodes"][0]["id"]]["relay"] is False,
                        "资源或覆盖转换失败")
        if not db_snapshot.has_sidecars(dest):
            backup = base / "backup.db"
            require(db_snapshot.snapshot("backup-offline", dest, backup) == [1, 8], "离线备份不完整")
            require(db_snapshot.snapshot("restore", backup, base / "rehearsal.db") == [1, 8], "恢复不完整")
        try:
            stage(payload, dest, server_bin)
        except Unsupported:
            pass
        else:
            raise Unsupported("未拒绝覆盖已存在的数据库")
        for invalid in (dict(network_secret=""), dict(peer_urls=["tcp://a:b@localhost:11010"]),
                        dict(instance_id=None), dict(acl={}), dict(network_name="different")):
            try:
                prepare([dict(configs[0], **invalid), *configs[1:]], "Staged")
            except Unsupported:
                continue
            raise Unsupported("缺少预期的拒绝行为")
        print("✓ ET 快照与 JSON 暂存 · 8 节点共享原实例 ID · 5 路由 · 1 服务 · 观察锁 · 拒绝异常输入和已有路径")


if __name__ == "__main__":
    os.umask(0o077)
    try:
        main()
    except Unsupported as exc:
        sys.exit(str(exc))
    except (OSError, ValueError, TypeError, sqlite3.Error, subprocess.TimeoutExpired, RecursionError):
        sys.exit("离线处理失败，请检查快照、配置字段、实例 UUID 和文件权限")
