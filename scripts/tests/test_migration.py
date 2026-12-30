"""Offline migration tests. All examples and credentials are disposable."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import subprocess
import sys
import tempfile
import unittest
import uuid

sys.dont_write_bytecode = True
from .. import db_snapshot
from .. import import_et
from .. import stage_et

ROOT = Path(__file__).resolve().parents[2]


class Migration(unittest.TestCase):
    def setUp(self):
        local = ROOT / ".local"
        local.mkdir(exist_ok=True)
        tmp = tempfile.TemporaryDirectory(dir=local)
        self.addCleanup(tmp.cleanup)
        self.dir = Path(tmp.name)
        self.db = self.dir / "et.db"
        self.out = self.dir / "draft.json"

    def cli(self, *args):
        return subprocess.run([sys.executable, "-B", str(ROOT / "scripts/import_et.py"), *args],
                              capture_output=True, text=True, cwd=self.dir)

    def test_sqlite_snapshot(self):
        secret, device, instance = (str(uuid.uuid4()) for _ in range(3))
        config = {"hostname": "Lab1", "virtual_ipv4": "10.9.0.3", "network_secret": secret,
                  "instance_id": instance, "network_length": 24, "networking_method": "Manual",
                  "peer_urls": ["tcp://127.0.0.1:2222/secret"], "proxy_cidrs": ["10.8.0.0/16"],
                  "port_forwards": [{"bind_ip": "127.0.0.1", "bind_port": 4017, "proto": "tcp",
                                     "dst_ip": "10.8.1.1", "dst_port": 80, "comment": secret}]}
        with closing(sqlite3.connect(self.db)) as db:
            db.execute("""CREATE TABLE user_running_network_configs(
                id INTEGER PRIMARY KEY, user_id, device_id, network_instance_id,
                source, disabled, network_config)""")
            db.executemany("INSERT INTO user_running_network_configs VALUES (NULL,1,?,?,?,?,?)",
                           [(device, instance, source, disabled, json.dumps(config))
                            for source, disabled in (("web", 0), ("web", 1), ("user", 0))])
            db.commit()
        before = self.db.read_bytes()
        preview = self.cli("--db", self.db)
        self.assertEqual(preview.returncode, 0, preview.stderr)
        self.assertNotIn("10.9.0.3", preview.stdout)
        self.assertNotIn("Lab1", preview.stdout)
        self.assertEqual(list(self.dir.iterdir()), [self.db])
        run = self.cli("--db", self.db, "--out", self.out)
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertEqual(before, self.db.read_bytes())
        self.assertEqual(self.out.stat().st_mode & 0o777, 0o600)
        raw = self.out.read_text()
        for private in (secret, device, instance, "tcp://", "network_secret"):
            self.assertNotIn(private, raw + run.stdout + run.stderr)
        draft = json.loads(raw)
        self.assertEqual(len(draft["nodes"]), 1)
        for kind in ("services", "routes"):
            item, = draft["policy"][kind]
            self.assertFalse(item["enabled"])
            self.assertEqual(item["node_id"], draft["nodes"][0]["id"])
        self.assertNotEqual(self.cli("--demo", "--out", self.out).returncode, 0)
        self.assertEqual(raw, self.out.read_text())
        with closing(sqlite3.connect(self.db)) as db:
            db.executescript("CREATE TABLE networks(id); INSERT INTO networks VALUES(1)")
        self.assertNotEqual(self.cli("--db", self.db).returncode, 0)

    def test_json_and_demo(self):
        source = self.dir / "snapshot.json"
        source.write_text('{"virtualIpv4":"10.10.0.1","networkLength":26,"enableMagicDns":true}')
        run = self.cli("--json", source, "--out", self.out)
        self.assertEqual(run.returncode, 0, run.stderr)
        draft = json.loads(self.out.read_text())
        self.assertTrue(draft["policy"]["defaults"]["magic_dns"])
        self.assertEqual(draft["cidr"], "10.10.0.0/26")
        draft = import_et.convert(import_et.demo())
        self.assertEqual((len(draft["nodes"]), len(draft["policy"]["routes"])), (8, 5))
        self.assertEqual(draft["mtu"], 1380)
        self.assertEqual(draft["nodes"][3]["mtu_override"], 1300)
        self.assertEqual(len(draft["policy"]["overrides"]), 2)

    def test_demo_matches_web_example(self):
        run = self.cli("--demo", "--out", self.out)
        self.assertEqual(run.returncode, 0, run.stderr)
        generated = json.loads(self.out.read_text())
        example = json.loads((ROOT / "web/src/example.json").read_text())

        # The CLI generates fresh IDs. Compare ownership by node name instead.
        for draft in (generated, example):
            names = {node.pop("id"): node["name"] for node in draft["nodes"]}
            policy = draft["policy"]
            policy["overrides"] = {names[key]: value for key, value in policy["overrides"].items()}
            for route in policy["routes"]:
                route.pop("id")
                route["node_id"] = names[route["node_id"]]
        self.assertEqual(generated, example)

    def test_compact_output_and_size_preflight(self):
        run = self.cli("--demo", "--name", "演练", "--out", self.out)
        self.assertEqual(run.returncode, 0, run.stderr)
        body = self.out.read_bytes()
        self.assertEqual(body, json.dumps(json.loads(body), ensure_ascii=False, separators=(",", ":")).encode())
        # Count encoded bytes, including the JSON quotes and multibyte text.
        value = "中" + "a" * (1024 * 1024 - 5)
        self.assertEqual(len(import_et.compact_body(value, "导入草稿")), 1024 * 1024)
        with self.assertRaisesRegex(import_et.Unsupported, "超过 1 MiB"):
            import_et.compact_body(value + "a", "导入草稿")

        source = self.dir / "large.json"
        routes = [f"203.0.113.{i}/32" for i in range(128)]
        configs = [self.staged_node(f"10.42.{i // 254}.{i % 254 + 1}", network_length=16,
                                    routes=routes, enable_manual_routes=True) for i in range(512)]
        source.write_text(json.dumps(configs))
        large = self.dir / "large-draft.json"
        for args in ((), ("--out", large)):
            result = self.cli("--managed", "--json", source, *args)
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("导入草稿超过 1 MiB", result.stderr)
            self.assertFalse(large.exists())
        with self.assertRaisesRegex(import_et.Unsupported, "暂存请求超过 1 MiB"):
            stage_et.prepare(configs, "Large")

    def test_host_routes_and_implicit_dhcpv6(self):
        cfg = dict(virtual_ipv4="10.42.0.2", proxy_cidrs=["10.1.0.1", "10.1.0.2->10.2.0.2"],
                   enable_manual_routes=True, routes=["203.0.113.1", "10.1.0.5/32"],
                   dhcp_ipv6_cidr="fd00:42::/64")
        for flag, enabled in (({}, True), ({"dhcpv6": True}, True), ({"dhcpv6": False}, False)):
            policy = import_et.convert([dict(cfg, **flag)], managed=True)["policy"]
            first, mapped = policy["routes"]
            self.assertEqual(first["cidr"], "10.1.0.1/32")
            self.assertEqual((mapped["cidr"], mapped["mapped_cidr"]), ("10.1.0.2/32", "10.2.0.2/32"))
            adv = next(iter(policy["overrides"].values()))["advanced"]
            self.assertEqual(adv["routes"], ["203.0.113.1/32", "10.1.0.5/32"])
            self.assertEqual(adv["dhcp_ipv6_cidr"], cfg["dhcp_ipv6_cidr"])
            self.assertIs(adv["dhcpv6"], enabled)
        for routes in (["10.1.0.5", "10.1.0.5/32"], ["10.1.0"], ["10.1.0.5/032"]):
            with self.subTest(routes=routes), self.assertRaises(import_et.Unsupported):
                import_et.convert([dict(cfg, routes=routes)], managed=True)

    @staticmethod
    def staged_node(ip, **fields):
        return dict(virtual_ipv4=ip, network_name="Fixture", network_secret="disposable-snapshot",
                    instance_id=str(uuid.uuid4()), networking_method="Manual", **fields)

    def test_shared_ipv4_import_and_staging(self):
        service = dict(bind_ip="127.0.0.1", bind_port=4017, proto="tcp", dst_ip="100.127.255.254", dst_port=80)
        cfg = self.staged_node("100.64.0.1", network_length=16, proxy_cidrs=["100.127.255.252/30"],
                               port_forwards=[service])
        draft = import_et.convert([cfg])
        self.assertEqual(draft["cidr"], "100.64.0.0/16")
        self.assertEqual(draft["policy"]["routes"][0]["cidr"], "100.127.255.252/30")
        self.assertEqual(draft["policy"]["services"][0]["target_ip"], service["dst_ip"])

        cfg = self.staged_node("100.127.255.254", network_length=30, proxy_cidrs=["100.64.0.0/24->100.65.0.0/24"],
                               port_forwards=[dict(service, dst_ip="100.65.0.1")])
        payload, _ = stage_et.prepare([cfg], "Staged")
        self.assertEqual(payload["draft"]["cidr"], "100.127.255.252/30")
        policy = payload["draft"]["policy"]
        self.assertEqual(policy["routes"][0]["mapped_cidr"], "100.65.0.0/24")
        self.assertTrue(policy["services"][0]["enabled"])

    def test_shared_ipv4_bounds(self):
        cfg = dict(virtual_ipv4="10.42.0.2", proxy_cidrs=["100.64.0.0/10"])
        self.assertEqual(import_et.convert([cfg])["policy"]["routes"][0]["cidr"], "100.64.0.0/10")
        for ip in ("100.63.255.254", "100.128.0.1"):
            with self.subTest(ip=ip), self.assertRaises(import_et.Unsupported):
                import_et.convert([dict(virtual_ipv4=ip)])
            service = dict(bind_ip="127.0.0.1", bind_port=4017, proto="tcp", dst_ip=ip, dst_port=80)
            with self.subTest(target=ip), self.assertRaises(import_et.Unsupported):
                import_et.convert([dict(cfg, port_forwards=[service])])
        for ip, prefix in (("100.64.0.1", 15), ("100.64.0.1", 31), ("100.64.0.0", 24), ("100.127.255.255", 24)):
            with self.subTest(ip=ip, prefix=prefix), self.assertRaises(import_et.Unsupported):
                import_et.convert([dict(virtual_ipv4=ip, network_length=prefix)])
        for cidr in ("100.0.0.0/9", "100.64.0.1/24", "100.128.0.0/16", "10.1.0.0/24->100.63.255.0/24"):
            with self.subTest(cidr=cidr), self.assertRaises(import_et.Unsupported):
                import_et.convert([dict(cfg, proxy_cidrs=[cidr])], managed=True)
        with self.assertRaisesRegex(import_et.Unsupported, "代理网段冲突"):
            import_et.convert([dict(virtual_ipv4="100.64.0.1", proxy_cidrs=["10.1.0.0/24->100.64.0.0/24"])],
                              managed=True)

    def test_stage_preserves_distinct_listeners_and_options(self):
        def pair(port):
            return [f"{proto}://0.0.0.0:{port}" for proto in ("udp", "tcp")]

        configs = [
            self.staged_node("10.42.0.2", listener_urls=pair(12001), disable_udp_hole_punching=False,
                             disable_sym_hole_punching=True, proxy_cidrs=["10.2.0.1->10.3.0.1"],
                             disable_ipv6=False, no_tun=True, dev_name="tun1"),
            self.staged_node("10.42.0.3", listener_urls=pair(12002)),
            self.staged_node("10.42.0.4", listener_urls=[]),
            self.staged_node("10.42.0.5"),
        ]
        payload, warnings = stage_et.prepare(configs, "Staged")
        draft = payload["draft"]
        policy = draft["policy"]
        self.assertNotIn("listen_port", policy)
        self.assertTrue(any("11010" in msg for msg in warnings))
        for node, cfg in zip(draft["nodes"], configs):
            adv = policy["overrides"].get(node["id"], {}).get("advanced", {})
            self.assertEqual(adv.get("listener_urls"), cfg.get("listener_urls"))
        first = policy["overrides"][draft["nodes"][0]["id"]]["advanced"]
        self.assertTrue(first["disable_sym_hole_punching"])
        self.assertTrue(policy["defaults"]["udp_punch"])
        self.assertTrue(first["no_tun"])
        self.assertFalse(first["disable_ipv6"])
        self.assertEqual(first["dev_name"], "tun1")
        self.assertTrue(policy["routes"][0]["enabled"])
        self.assertEqual(policy["routes"][0]["mapped_cidr"], "10.3.0.1/32")
        same, _ = stage_et.prepare([configs[0], dict(configs[1], listener_urls=pair(12001))], "Staged")
        self.assertEqual(same["draft"]["policy"]["listen_port"], 12001)

    def test_stage_checks_node_specific_listener_transports(self):
        def check(settings, proto, port):
            service = dict(bind_ip="127.0.0.1", bind_port=port, proto=proto, dst_ip="10.42.0.3", dst_port=53)
            node = self.staged_node("10.42.0.2", port_forwards=[service], **settings)
            other = self.staged_node("10.42.0.3", listener_urls=[f"{proto}://0.0.0.0:{port}"])
            return stage_et.prepare([node, other], "Staged")

        for url, proto, port in (("udp://0.0.0.0:20000", "udp", 20000),
                                 ("tcp://[::]:20000", "tcp", 20000),
                                 ("quic://0.0.0.0", "udp", 11012), ("wg://0.0.0.0", "udp", 11011),
                                 ("ws://example.test", "tcp", 80), ("wss://example.test", "tcp", 443)):
            settings = {"listener_urls": [url]}
            with self.subTest(url=url):
                with self.assertRaisesRegex(import_et.Unsupported, "端口冲突"):
                    check(settings, proto, port)
                check(settings, "udp" if proto == "tcp" else "tcp", port)
                check(settings, proto, 11010)
        check(dict(listener_urls=[], mapped_listeners=["tcp://example.test:11010"]), "tcp", 11010)
        check(dict(listener_urls=[], mapped_listeners=["wg://example.test"]), "udp", 11011)
        check(dict(listener_urls=["tcp://[::]:80", "tcp://0.0.0.0:80"]), "udp", 80)
        check(dict(listener_urls=["tcp://192.168.0.2:80", "ws://192.168.0.3"]), "udp", 80)
        with self.assertRaisesRegex(import_et.Unsupported, "监听地址冲突"):
            check(dict(listener_urls=["quic://0.0.0.0", "udp://192.168.0.1:11012"]), "tcp", 80)
        with self.assertRaisesRegex(import_et.Unsupported, "端口冲突"):
            check({}, "tcp", 11010)

    def test_refuses_ambiguous_or_nonportable_records(self):
        with self.assertRaises(import_et.Unsupported):
            import_et.decode('{"virtual_ipv4":"10.1.0.2","virtualIpv4":"10.1.0.3"}')
        for patch in ({"acl": {}}, {"vpn_portal_config": {}}, {"virtual_ipv4": import_et.demo()[1]["virtual_ipv4"]},
                      {"network_secret": "different"}, {"dhcp": True}, {"enable_exit_node": True},
                      {"proxy_cidrs": ["10.12.0.0/24->10.13.0.0/24"]}, {"custom": True}):
            with self.subTest(field=next(iter(patch))), self.assertRaises(import_et.Unsupported):
                cfg = import_et.demo()
                cfg[0].update(patch)
                import_et.convert(cfg)

    def test_managed_draft_is_opt_in_scoped_and_detached(self):
        secret = str(uuid.uuid4())
        configs = [
            dict(hostname="Gateway", virtualIpv4="10.42.0.2", networkSecret=secret,
                 listenerUrls=[f"tcp://127.0.0.1:9000/{secret}"], devName=secret,
                 proxyCidrs=["192.168.55.0/24->10.20.0.0/24"], enableExitNode=True,
                 enableSocks5=True, socks5Port=1080, enableKcpProxy=True, multiThread=False,
                 disableP2p=True, p2pOnly=True),
            dict(hostname="Client", virtualIpv4="10.42.0.3", networkSecret=secret,
                 proxyCidrs=["192.168.55.0/24->10.21.0.0/24"], enableManualRoutes=True,
                 routes=["10.20.0.0/24", "203.0.113.1/32"], exitNodes=["10.42.0.2"],
                 dataCompressAlgo="Zstd", encryptionAlgorithm="chacha20-poly1305", socketMark=0,
                 instanceRecvBpsLimit="18446744073709551615", dhcpv6=True, dhcpIpv6Cidr="fd99::/64"),
        ]
        source = self.dir / "managed.json"
        source.write_text(json.dumps(configs))
        self.assertNotEqual(self.cli("--json", source).returncode, 0)
        preview = self.cli("--managed", "--json", source)
        self.assertEqual(preview.returncode, 0, preview.stderr)
        self.assertIn("SOCKS5 已关闭", preview.stdout)
        self.assertIn("关闭自动 P2P", preview.stdout)
        self.assertNotIn("10.42.0.2", preview.stdout)
        self.assertFalse(self.out.exists())
        run = self.cli("--managed", "--json", source, "--out", self.out)
        self.assertEqual(run.returncode, 0, run.stderr)
        raw = self.out.read_text()
        for value in (secret, "tcp://", "network_secret", "listener_urls", "dev_name"):
            self.assertNotIn(value, raw + run.stderr + run.stdout)
        draft = json.loads(raw)
        gateway, client = draft["nodes"]
        policy = draft["policy"]
        self.assertNotIn("advanced", policy["defaults"])
        self.assertEqual(policy["overrides"][gateway["id"]]["advanced"], {
            "enable_exit_node": True, "enable_kcp_proxy": True, "multi_thread": False, "socks5_port": 0,
            "disable_p2p": True, "p2p_only": True,
        })
        self.assertEqual(policy["overrides"][client["id"]]["advanced"], {
            "enable_manual_routes": True, "routes": ["10.20.0.0/24", "203.0.113.1/32"],
            "exit_nodes": ["10.42.0.2"], "socket_mark": 0, "data_compress_algo": "zstd",
            "encryption_algorithm": "chacha20", "instance_recv_bps_limit": "18446744073709551615",
            "dhcpv6": True, "dhcp_ipv6_cidr": "fd99::/64",
        })
        self.assertEqual([r["mapped_cidr"] for r in policy["routes"]], ["10.20.0.0/24", "10.21.0.0/24"])
        for route in policy["routes"]:
            self.assertEqual(route["cidr"], "192.168.55.0/24")
            self.assertFalse(route["enabled"])

    def test_managed_draft_rejects_nonportable_or_unsafe_fields(self):
        for patch in (
            {"acl": {}}, {"vpn_portal_config": {}}, {"dhcp": True}, {"secure_mode": {"private_key": "secret"}},
            {"credential_file": "secret"}, {"managed_credentials": [{"credential_secret": "secret"}]},
            {"disable_encryption": True}, {"encryption_algorithm": "xor"}, {"socket_mark": True},
            {"instance_recv_bps_limit": "18446744073709551616"}, {"data_compress_algo": "other"},
            {"enable_kcp_proxy": "true"}, {"p2p_only": 1},
            {"exit_nodes": ["10.42.0.44"]}, {"exit_nodes": [import_et.demo()[1]["virtual_ipv4"]] * 2},
            {"routes": ["10.0.0.1/24"]}, {"routes": ["secret"]}, {"socks5_port": -1},
            {"routes": [f"10.1.0.{i}/32" for i in range(129)]},
            {"enable_socks5": True}, {"dhcp_ipv6_cidr": "fd00::/128"},
            {"proxy_cidrs": ["10.12.0.0/24->10.42.0.0/24"]},
            {"proxy_cidrs": ["10.12.0.0/24->10.13.0.0/25"]},
            {"proxy_cidrs": ["10.12.0.0/24->10.12.0.0/24"]},
            {"proxy_cidrs": ["10.12.0.0/24->203.0.113.0/24"]},
            {"proxy_cidrs": ["10.12.0.0/24->10.13.0.0/24", "10.12.0.0/24->10.14.0.0/24"]},
            {"proxy_cidrs": ["10.12.0.0/24->10.13.0.0/24->10.15.0.0/24"]},
        ):
            with self.subTest(field=next(iter(patch))):
                cfg = import_et.demo()
                cfg[0].update(patch)
                with self.assertRaises(import_et.Unsupported) as result:
                    import_et.convert(cfg, managed=True)
                self.assertNotIn("secret", str(result.exception))

    def test_live_wal_backup_then_new_file_restore(self):
        live = self.dir / "layernet.db"
        backup = self.dir / "snapshot"
        restored = self.dir / "restored.db"
        with closing(sqlite3.connect(live)) as db:
            db.execute("PRAGMA journal_mode=WAL")
            db.execute("PRAGMA wal_autocheckpoint=0")
            for sql in sorted((ROOT / "migrations").glob("*.sql")):
                db.executescript(sql.read_text())
            db.execute("""INSERT INTO networks(id,name,cidr,mtu,network_secret)
                VALUES ('n','Demo','10.84.1.0/24',1380,'dummy')""")
            db.execute("""INSERT INTO nodes(id,network_id,name,ip,token_digest)
                VALUES ('node','n','Atlas','10.84.1.2',X'1234')""")
            db.commit()
            self.assertTrue(db_snapshot.has_sidecars(live))
            self.assertEqual(db_snapshot.snapshot("backup", live, backup), [1, 1])
            db.execute("UPDATE networks SET mtu=1300")
            db.commit()
            with self.assertRaises(FileExistsError):
                db_snapshot.snapshot("restore", backup, live)
        self.assertFalse(db_snapshot.has_sidecars(backup))
        self.assertEqual(backup.stat().st_mode & 0o777, 0o600)
        self.assertEqual(db_snapshot.snapshot("restore", backup, restored), [1, 1])
        with closing(sqlite3.connect(restored)) as db:
            self.assertEqual(db.execute("SELECT mtu FROM networks").fetchone(), (1380,))
            self.assertEqual(db.execute("SELECT name FROM nodes").fetchone(), ("Atlas",))


if __name__ == "__main__":
    unittest.main(verbosity=2)
