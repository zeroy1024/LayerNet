#!/usr/bin/env python3
"""Local management API and restore drill. No client, live DB or fixed port."""

import base64
from contextlib import closing, contextmanager
import copy
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import uuid

sys.dont_write_bytecode = True
from .. import db_snapshot
from .. import import_et
from ..local_client import LOCAL, env_for, stop
from .smoke import SERVER, check


def padded_json(data, size):
    # Vary only legal trailing whitespace to test the exact HTTP body limit.
    body = json.dumps(data, ensure_ascii=False, separators=(",", ":")).encode()
    check(len(body) <= size, "测试数据超过目标请求大小")
    return body.ljust(size)


def rejects_start(env, marker, **changes):
    # Invalid addresses must fail validation before either listener is bound.
    try:
        result = subprocess.run([str(SERVER)], env=dict(env, **changes), cwd=env["HOME"],
                                capture_output=True, timeout=5)
    except subprocess.TimeoutExpired:
        raise RuntimeError("非法启动参数未被拒绝") from None
    check(result.returncode != 0 and marker.encode() in result.stderr, "控制面未按预期拒绝错误启动参数")


class Api:
    def __init__(self, port, process):
        self.port, self.process = port, process
        self.cookie = None

    def connect(self, path, method="GET", data=None, logged_in=True):
        check(self.process.poll() is None, "本次控制面进程已结束")
        headers = {"Content-Type": "application/json", "X-LayerNet": "1"}
        if self.cookie and logged_in:
            headers["Cookie"] = self.cookie
        connection = http.client.HTTPConnection("127.0.0.1", self.port, timeout=5)
        body = data if data is None or isinstance(data, bytes) else json.dumps(data)
        connection.request(method, "/api/v1" + path, body, headers)
        return connection

    def __call__(self, path, method="GET", data=None, status=200, logged_in=True):
        with closing(self.connect(path, method, data, logged_in)) as connection:
            with connection.getresponse() as response:
                check(response.status == status, f"{method} {path} 预期 {status} 实际 {response.status}")
                if path == "/login" and status == 200:
                    cookie = response.getheader("Set-Cookie", "")
                    check("HttpOnly" in cookie and "SameSite=Strict" in cookie, "登录 cookie 属性不完整")
                    self.cookie = cookie.split(";", 1)[0]
                data = response.read()
                if path == "/metrics":
                    return data.decode()
                return json.loads(data) if data else None

    def login(self, token):
        self("/login", "POST", {"token": token})
        check(self("/session")["authenticated"], "管理员登录未成功")


@contextmanager
def server(env, binary=SERVER):
    # Only use the address printed by the child we launched.
    with tempfile.TemporaryFile(dir=env["HOME"]) as log:
        p = subprocess.Popen([str(binary)], env=env, cwd=env["HOME"], stdout=log, stderr=subprocess.STDOUT)
        try:
            deadline = time.monotonic() + 8
            while time.monotonic() < deadline:
                check(p.poll() is None, "本地测试控制面启动失败")
                banner = os.pread(log.fileno(), 8192, 0)
                port = re.search(rb"HTTP http://[0-9.]+:(\d+)", banner)
                if port:
                    yield Api(int(port[1]), p)
                    return
                time.sleep(0.05)
            raise RuntimeError("等待回环监听超时")
        finally:
            stop(p)


def registered_routes(api):
    """Exercise the assembled Axum router, including nested and merged routes."""
    from .test_contract import METHODS, ROOT

    schema = json.loads((ROOT / "docs/openapi.json").read_text())
    operations = 0
    for template, item in schema["paths"].items():
        path = re.sub(r"\{[^}]+\}", "1", template)
        expected = {method.upper() for method in item if method in METHODS}
        operations += len(expected)
        # A static GET fallback can also advertise GET and HEAD. Protected
        # methods must reach the auth layer with no credentials attached.
        for method in expected:
            if item[method.lower()].get("security", schema["security"]):
                with closing(api.connect(path, method, logged_in=False)) as conn, conn.getresponse() as res:
                    check(res.status == 401, f"{method} {template} 未进入管理认证，返回 {res.status}")
        if "GET" in expected:
            expected.add("HEAD")
        with closing(api.connect(path, "OPTIONS")) as conn, conn.getresponse() as res:
            allowed = {m.strip() for m in res.getheader("Allow", "").split(",")}
            check(res.status == 405 and allowed == expected,
                  f"{template} 实际注册方法 {sorted(allowed)} 与契约 {sorted(expected)} 不一致")
    print(f"✓ 运行中的 Axum 路由和认证约束与 OpenAPI 的 {operations} 个操作一致")


def address_pool_checks(api):
    net = api("/networks", "POST", {"name": "AddressPool", "cidr": "10.81.40.0/24"}, 201)
    base = "/networks/" + net["id"]

    def current():
        return next(n for n in api("/networks")["networks"] if n["id"] == net["id"])

    policy = api(base + "/policy")

    def save(status=200):
        return api(base + "/policy", "PUT", {"revision": current()["revision"], "policy": policy}, status)

    def add(name, ip=None, status=201):
        payload = {"name": name}
        if ip is not None:
            payload["ip"] = ip
        result = api(base + "/nodes", "POST", payload, status)
        if status == 201:
            return result["node"]

    check("client_dhcp" not in net, "网络不应返回已移除的动态地址开关")
    for value in (True, False):
        rejected = dict(policy, network_options=dict(client_dhcp=value))
        for suffix, method in (("/preview", "POST"), ("/policy", "PUT")):
            api(base + suffix, method, {"revision": net["revision"], "policy": rejected}, 422)
    check(current()["revision"] == net["revision"], "无效分配策略不应改变网络版本")

    for start, end in (("10.81.40.102", "10.81.40.100"), ("10.81.40.100", "10.81.41.102")):
        policy["ipv4_pool"] = dict(automatic=True, start=start, end=end)
        save(422)
    check(current()["revision"] == net["revision"], "非法地址池不应更改网络版本")
    pool = dict(automatic=False, start="10.81.40.100", end="10.81.40.102")
    policy["ipv4_pool"] = pool
    save()
    add("Missing", status=422)
    add("Blank", ip="", status=422)
    gateway = add("Gateway", "10.81.40.3")
    check(gateway["ip"] == "10.81.40.3", "关闭自动分配后应支持池外的静态地址")

    pool["automatic"] = True
    portal_id = str(uuid.uuid4())
    policy["vpn"] = [dict(id=portal_id, name="Test-VPN", enabled=True,
                          node_id=gateway["id"], listen_port=51824)]
    policy["vpn_networks"] = [dict(id=str(uuid.uuid4()), name="Mobile", enabled=True,
        cidr="10.81.41.0/24", portal_ids=[portal_id], clients=[dict(id=str(uuid.uuid4()),
        name="Test-Phone", enabled=True, portal_id=portal_id, ip="10.81.41.101")])]
    save()
    check(api(base + "/policy")["ipv4_pool"] == pool, "自定义地址池未保存")
    add("Explicit", "10.81.40.101")
    add("Conflict", "10.81.40.101", 422)
    check(add("First")["ip"] == pool["start"], "自动分配未从地址池起点开始")
    check(add("Last")["ip"] == pool["end"], "自动分配未跳过已占用的节点地址")
    full = current()
    add("Exhausted", status=409)
    check(current() == full and len(full["nodes"]) == 4, "地址池耗尽后错误分配了节点")
    print("✓ 地址池边界及耗尽、禁用自动分配、手工静态地址、VPN 独立地址池")


def reject_obsolete_backup(api, saved, original):
    # A previous configuration must not be silently converted on restore.
    legacy = saved.with_name(str(uuid.uuid4()) + ".backup")
    with legacy.open("xb") as output:
        output.write(saved.read_bytes())
    with closing(sqlite3.connect(legacy)) as db:
        db.execute("""UPDATE networks SET policy=json_set(policy, '$.network_options.secure_mode', json('true'))""")
        db.commit()
    before = legacy.read_bytes()
    api("/backups/" + legacy.stem + "/restore", "POST", status=422)
    check(legacy.read_bytes() == before and api("/networks")["networks"] == [original],
          "不支持的快照不应改写备份或运行库")


def run(work):
    db = work / "control.db"
    env = dict(env_for(work), LAYERNET_DB=str(db),
               LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
    for name in ("LAYERNET_HTTP_ADDR", "LAYERNET_ET_ADDR"):
        rejects_start(env, name, **{name: "127.0.0.2:0"})
        rejects_start(env, name, **{name: "0.0.0.0:0"})
        rejects_start(env, name, **{name: "224.0.0.1:18080"})
    rejects_start(env, "LAYERNET_ADMIN_TOKEN")
    unused_file = work / "admin.token"
    unused_file.write_text(secrets.token_hex(32) + "\n")
    rejects_start(env, "LAYERNET_ADMIN_TOKEN", LAYERNET_ADMIN_TOKEN_FILE=str(unused_file))
    rejects_start(env, "LAYERNET_ADMIN_TOKEN", LAYERNET_ADMIN_TOKEN="a" * 31)
    rejects_start(env, "LAYERNET_ADMIN_TOKEN", LAYERNET_ADMIN_TOKEN="")
    secret = secrets.token_hex(32)
    env["LAYERNET_ADMIN_TOKEN"] = secret
    same_metrics = work / "same-metrics.token"
    same_metrics.write_text(secret + "\n")
    rejects_start(env, "采集凭据", LAYERNET_METRICS_TOKEN_FILE=str(same_metrics))
    metrics = secrets.token_hex(32)
    metrics_file = work / "metrics.token"
    metrics_file.write_text(metrics + "\n")
    env["LAYERNET_METRICS_TOKEN_FILE"] = str(metrics_file)
    with socket.socket() as probe:
        probe.bind(("0.0.0.0", 0))
        open_port = probe.getsockname()[1]
    with server(dict(env, LAYERNET_DB=str(work / "open-http.db"),
                     LAYERNET_HTTP_ADDR=f"0.0.0.0:{open_port}")) as open_api:
        with closing(http.client.HTTPConnection("127.0.0.1", open_api.port, timeout=4)) as conn:
            conn.request("GET", "/api/v1/session", headers={"Host": "console.example.test", "X-LayerNet": "1"})
            check(conn.getresponse().status == 200, "非回环 HTTP 监听应接受外部 Host 头")
        with closing(http.client.HTTPConnection("127.0.0.1", open_api.port, timeout=4)) as conn:
            conn.request("GET", "/api/v1/session", headers={"Host": "console.example.test"})
            check(conn.getresponse().status == 403, "缺少 X-LayerNet 头应返回 403")
    print("✓ 入口拒绝非法地址、缺失或弱管理员环境变量，支持非回环 HTTP 监听及 X-LayerNet 校验")

    with server(env) as api:
        with closing(http.client.HTTPConnection("127.0.0.1", api.port, timeout=4)) as conn:
            conn.request("GET", "/api/v1/session", headers={"Host": "evil.example", "X-LayerNet": "1"})
            check(conn.getresponse().status == 403, "回环 HTTP 监听必须拒绝非本地 Host 头")
        check(api("/session") == {"authenticated": False},
              "管理员会话初始状态错误")
        api("/networks", status=401)
        api("/gateway", status=401)
        api("/gateway", "PUT", {}, 401)
        api("/maintenance", status=401)
        api("/backups", "POST", status=401)
        api("/status/history", status=401)
        api("/status/events", status=401)
        for endpoint, token, expected in (("status/events", metrics, 401), ("metrics", metrics, 200), ("metrics", secret, 401),
                                          ("networks", metrics, 401)):
            with closing(http.client.HTTPConnection("127.0.0.1", api.port, timeout=4)) as conn:
                conn.request("GET", "/api/v1/" + endpoint, headers={
                    "X-LayerNet": "1", "Authorization": "Bearer " + token})
                with conn.getresponse() as response:
                    check(response.status == expected, "独立采集凭据权限错误")
                    if expected == 200:
                        check(b"# TYPE layernet_online gauge" in response.read(), "指标数据异常")
        print("✓ 指标采集独立认证，拒绝复用管理凭据或访问配置")
        api("/login", "POST", {"token": "invalid-test-token"}, 401)
        api.login(secret)
        registered_routes(api)
        settings = api("/gateway")["settings"]
        check(settings == dict(revision=0, address="", enabled=False, relay_data=False), "Gateway 应默认关闭")
        api("/gateway", "PUT", dict(settings, enabled=True), 422)
        api("/gateway", "PUT", dict(settings, relay_data=True), 422)
        check(set(api("/networks")) == {"networks", "management_addr"}, "停用时不应返回 Gateway 或旧字段")
        api("/gateway", "PUT", dict(settings, address="tcp://example.com:443", enabled=True), 200)
        inventory = api("/networks")
        check(set(inventory) == {"networks", "management_addr", "gateway"} and
              inventory["gateway"] == dict(address="tcp://example.com:443", relay_data=False),
              "Gateway 启用后的网络清单不符合接口约定")
        api("/gateway", "PUT", settings, 409)
        api("/gateway", "PUT", dict(settings, revision=1))
        check(api("/gateway")["effective_address"].startswith("127.0.0.1:"), "回环地址未恢复")
        for endpoint in ("/healthz", "/readyz"):
            for _ in range(50):
                with closing(http.client.HTTPConnection("127.0.0.1", api.port, timeout=2)) as probe:
                    probe.request("GET", endpoint, headers={"X-LayerNet":"1"})
                    with probe.getresponse() as response:
                        if response.status == 204:
                            break
                time.sleep(.1)
            else:
                raise AssertionError("控制面未就绪")
        status = api("/status")
        check("mode" not in status and status["online"] == 0, "控制面状态字段或在线数错误")
        check(status["runtime"]["health"] == "healthy", "没有节点时应正常运行")
        check(api("/status/history")["points"] and api("/status/history?range=24h")["points"], "缺少控制面采样")
        api("/status/history?range=1m", status=422)
        check(api("/status/events") == {"events":[]}, "无节点时不能触发告警")
        check("layernet_ready 1" in api("/metrics"), "指标缺少就绪状态")
        print("✓ 登录、会话及未登录访问限制")

        draft = import_et.convert(import_et.demo(), "OrbitLab")
        body = padded_json(draft, 1024 * 1024)
        for endpoint in ("/import/preview", "/import"):
            error = api(endpoint, "POST", body + b" ", 413)
            check(isinstance(error.get("error"), str) and error["error"], "超限导入应返回 JSON 错误")
        check(len(api("/import/preview", "POST", body)["affected"]) == 8, "导入预览未覆盖八台节点")
        check(not api("/networks")["networks"], "预览改动了数据库")
        with closing(api.connect("/stream")) as stream, stream.getresponse() as event:
            check(event.status == 200, "SSE 订阅失败")
            imported = api("/import", "POST", body)
            check(event.readline().strip() == b"data: refresh", "导入后未通知界面刷新")
        print("✓ 导入及预览接受 1 MiB，超出 1 字节返回 JSON 413 且不写入")
        net = imported["network"]
        path = "/networks/" + net["id"]
        nodes = net["nodes"]
        tokens = {item["node"]["id"]: item["token"] for item in imported["enrollments"]}
        check(len(set(tokens.values())) == len(nodes) == 8, "接入凭据数量错误")
        derp_map = path + "/derp-map"
        source = json.dumps({"Regions": {"1": {"RegionID": 1, "RegionCode": "test",
                            "Nodes": [{"RegionID": 1, "HostName": "RELAY.test"}]}}})
        api(derp_map, "POST", {"source": source}, 401, logged_in=False)
        api("/networks/" + str(uuid.uuid4()) + "/derp-map", "POST", {"source": source}, 404)
        for invalid in ("file:///tmp/map", "http://localhost/", "https://127.0.0.1/map", "{}", " " * 1048577):
            api(derp_map, "POST", {"source": invalid}, 422)
        result = api(derp_map, "POST", {"source": source.ljust(1048576)})
        check(result == {"endpoints": [{"url": "derp://relay.test:443", "region": "test", "enabled": True}],
                         "skipped": 0}, "DERP Map 解析或大小限制错误")
        check(api("/networks")["networks"][0]["revision"] == net["revision"]
              and not api(path + "/policy").get("network_options", {}).get("derp"), "地图预览改动了网络")
        print("✓ DERP Map 鉴权、来源限制、1 MiB 边界及只读解析")

        check(len(api(path + "/policy")["routes"]) == 5, "路由数据不完整")
        api("/import", "POST", draft, 409)
        other = copy.deepcopy(draft)
        other["name"] = "Different"
        api("/import/preview", "POST", other, 409)
        api("/import", "POST", other, 409)
        check(len(api("/networks")["networks"]) == 1, "冲突导入产生残留网络")
        print("✓ 8 节点、5 路由导入，SSE 刷新，重复 ID 事务回滚")

        def current():
            return next(n for n in api("/networks")["networks"] if n["id"] == net["id"])

        mandatory = api(path + "/policy")
        check("secure_mode" not in mandatory.get("network_options", {}), "策略不应公开安全开关")
        for option in [True, False, None]:
            downgrade = copy.deepcopy(draft)
            downgrade["policy"]["network_options"] = dict(secure_mode=option)
            api("/import/preview", "POST", downgrade, 422)
            api("/import", "POST", downgrade, 422)
            change = dict(revision=net["revision"],policy=downgrade["policy"])
            api(path+"/preview","POST",change,422)
            api(path+"/policy","PUT",change,422)
            api(path,"PATCH",dict(change,mtu=1380),422)
        for setting in [dict(disable_encryption=True), dict(disable_encryption=False), dict(encryption_algorithm="xor")]:
            change = copy.deepcopy(mandatory)
            change["overrides"].setdefault(nodes[0]["id"], {})["advanced"] = setting
            api(path+"/policy","PUT",dict(revision=net["revision"],policy=change),422)
        check(current()["revision"] == net["revision"], "被拒绝的降级请求修改了网络")
        print("✓ 托管网络强制安全模式，预览、发布、网络更新、导入与节点覆盖防降级")
        v1 = net["revision"]
        history = path + "/history"
        snapshot = history + "/" + str(v1)
        restore = snapshot + "/restore"
        patch = {"revision": v1, "mtu": 1350}
        v2 = api(path, "PATCH", patch)["revision"]
        api(path, "PATCH", patch, 409)
        before = api(snapshot)
        check(before["snapshot"] == draft and before["current"]["mtu"] == 1350, "历史快照内容错误")
        check(len(before["preview"]["affected"]) == 7, "未保留 Nova 的独立覆盖")
        api(restore, "POST", {"revision": v2}, 401, logged_in=False)
        api(restore, "POST", {"revision": v1}, 409)
        api(restore, "POST", {"revision": v2})
        restored = current()
        check(restored["mtu"] == 1380 and restored["revision"] > v2, "配置恢复未建立新版本")
        check(len(api(history)["versions"]) == 3, "配置历史版本缺失")
        print("✓ 网络更新与历史版本预览、发布恢复、拒绝未授权及旧版本恢复")

        offline = api(path + "/telemetry")["nodes"]
        check(len(offline) == 8 and all(not n["online"] and n["stats"] is None for n in offline),
              "离线节点出现不真实的遥测")
        check(not api(path + "/samples")["samples"], "临时库不应包含流量")
        first, second = [row["id"] for row in offline[:2]]
        link = path + "/link-history?source=" + first + "&target="
        for period, span in [("15m", 5), ("1h", 60), ("24h", 60), ("7d", 300)]:
            query = link + second + "&range=" + period
            api(query, status=401, logged_in=False)
            series = api(query)
            check(series["points"] == [] and series["span"] == span, "链路历史时段或空状态错误")
        api(link + first + "&range=15m", status=422)
        api(link + second + "&range=all", status=422)
        api(link + str(uuid.uuid4()) + "&range=1h", status=404)
        api(link + second + "&range=1h&extra=1", status=422)
        check(api("/metrics").count("layernet_online{") == 8, "指标标签数量异常")
        original = current()
        info = api("/maintenance")
        check(info["admin"]["sessions"] == 1, "管理员状态不匹配")
        check(info["bytes"] > 0 and not info["files"] and secret not in json.dumps(info), "存储信息错误")
        item = api("/backups", "POST")["id"]
        base = Path(info["directory"])
        saved = base / (item + ".backup")
        check(saved.is_file() and not saved.stat().st_mode & 0o077, "快照权限错误")
        api("/backups/invalid/restore", "POST", status=422)
        sidecar = base / (item + ".backup-wal")
        sidecar.touch()
        api("/backups/" + item + "/restore", "POST", status=422)
        check(not list(base.glob("*.partial")), "失败的维护操作残留临时文件")
        sidecar.rename(work / "orphan-wal")
        restored_id = api("/backups/" + item + "/restore", "POST")["id"]
        clone = base / (restored_id + ".restored")
        check(saved.read_bytes() == clone.read_bytes() and current() == original, "恢复修改了原库或副本内容不匹配")
        check(len(api("/maintenance")["files"]) == 2, "备份与恢复副本未列出")
        with server(dict(env, LAYERNET_DB=str(clone))) as restored_api:
            restored_api.login(secret)
            check(restored_api("/networks")["networks"][0]["nodes"] == original["nodes"], "副本未能独立启动")
        print("✓ 控制面备份、权限、独立恢复副本启动和原库不变")
        reject_obsolete_backup(api, saved, original)
        legacy = base / (str(uuid.uuid4()) + ".backup")
        with legacy.open("xb") as output:
            output.write(saved.read_bytes())
        with closing(sqlite3.connect(legacy)) as old:
            old.execute("UPDATE controller_mode SET mode='lab'")
            old.commit()
        original_lab_bytes = legacy.read_bytes()
        rejected = api("/backups/" + legacy.stem + "/restore", "POST", status=422)
        check("快照运行模式不匹配" in rejected["error"] and legacy.read_bytes() == original_lab_bytes,
              "恢复预检必须拒绝旧实验库并保留原文件")
        legacy_db = work / "legacy-lab.db"
        db_snapshot.snapshot("restore", legacy, legacy_db)
        rejects_start(env, "旧 lab", LAYERNET_DB=str(legacy_db))
        with closing(sqlite3.connect(legacy_db)) as old:
            check(old.execute("SELECT mode FROM controller_mode").fetchone() == ("lab",), "旧库被自动接管")
        print("✓ 拒绝启动旧实验库和恢复旧实验快照，保留原有标记")
        backup = work / "snapshot.db"
        check(db_snapshot.snapshot("backup", db, backup) == [1, 8], "运行中快照数据不完整")
        print("✓ 离线遥测、采样、Prometheus 指标、在线一致备份")

        member = nodes[0]["id"]
        node = path + "/nodes/" + member
        rev = {"revision": restored["revision"]}
        api(path, "DELETE", rev, 409)
        api(path + "/nodes/" + nodes[1]["id"], "DELETE", rev, 409)
        api(node + "/revoke", "POST", rev, 401, logged_in=False)
        api(node + "/revoke", "POST", rev, 204)
        check(current()["nodes"][0]["revoked"], "离线撤销未保存")
        api(node + "/revoke", "POST", rev, 409)
        rev = {"revision": current()["revision"]}
        issued = api(node + "/rotate", "POST", rev)
        check(not issued["node"]["revoked"], "重新授权未生效")
        check(tokens[member] != issued["token"], "轮换后凭据未改变")
        api(node + "/rotate", "POST", rev, 409)
        api(node, "DELETE", {"revision": current()["revision"]}, 204)
        after = current()
        check(len(after["nodes"]) == 7 and api(snapshot)["blocked"], "旧版本应因成员变化不可用")
        api(restore, "POST", {"revision": after["revision"]}, 409)
        check(current() == after, "被拒绝的恢复改动了节点")
        temp = api("/networks", "POST", {"name": "Temp", "cidr": "10.41.1.0/24"}, 201)
        temp_path = "/networks/" + temp["id"]
        check("secure_mode" not in api(temp_path+"/policy").get("network_options", {}), "不应下发安全开关")
        api(temp_path + "/nodes/" + nodes[1]["id"] + "/rotate", "POST",
            {"revision": temp["revision"]}, 404)
        api(temp_path, "DELETE", {"revision": temp["revision"]}, 204)
        check(len(api("/networks")["networks"]) == 1, "空网络未被清理")
        events = api(path + "/events")["events"]
        check(len(events) >= 5, "缺少管理事件")
        public = json.dumps([events, after, before, offline, api(history)])
        for token in [secret, issued["token"], *tokens.values()]:
            check(token not in public, "公开查询返回了私密字段")
        print("✓ 节点引用保护、凭据轮换、离线删除、阻止跨成员恢复和跨网操作、空网络删除及事件")
        address_pool_checks(api)
        api("/logout", "POST", {})
        api("/networks", status=401)
        api("/maintenance", status=401)
        api("/backups", "POST", status=401)
        check(not api("/session")["authenticated"], "退出后会话仍有效")

    with closing(sqlite3.connect(backup.as_uri() + "?immutable=1&mode=ro", uri=True)) as db_copy:
        stored_secret, = db_copy.execute("SELECT network_secret FROM networks").fetchone()
        check(not stored_secret.startswith("v1.") and len(stored_secret) == 64, "托管网络密钥格式异常")
    restored_db = work / "restored.db"
    db_snapshot.snapshot("restore", backup, restored_db)
    legacy_cipher_db = work / "legacy-cipher.db"
    db_snapshot.snapshot("restore", backup, legacy_cipher_db)
    with closing(sqlite3.connect(legacy_cipher_db)) as old:
        old.execute("UPDATE networks SET network_secret=?", ("v1." + base64.b64encode(b"x" * 40).decode(),))
        old.commit()
    rejects_start(env, "旧版加密格式", LAYERNET_DB=str(legacy_cipher_db))
    env["LAYERNET_DB"] = str(restored_db)
    with server(env) as api:
        api.login(secret)
        check(api("/networks")["networks"][0] == restored, "恢复快照与备份时的网络不一致")
        check(api(path + "/policy") == draft["policy"], "恢复快照缺少策略")
        # Simulate clock rollback. All prior files appear newer than this operation.
        root = Path(api("/maintenance")["directory"])
        root.mkdir(mode=0o700, exist_ok=True)
        future = time.time() + 3600
        for kind in ("backup", "restored"):
            for _ in range(30):
                placeholder = root / (str(uuid.uuid4()) + "." + kind)
                placeholder.touch(exist_ok=False)
                os.utime(placeholder, (future, future))
        latest = api("/backups", "POST")["id"]
        replica = api("/backups/" + latest + "/restore", "POST")["id"]
        for kind, saved_id in (("backup", latest), ("restored", replica)):
            files = list(root.glob("*." + kind))
            check(len(files) == 30 and (root / (saved_id + "." + kind)) in files,
                  "时钟回拨后快照轮换未保留本次文件或超出 30 份")
        print("✓ 时钟回拨后两类快照各保留 30 份，最新操作结果仍可使用")
    print("✓ 退出登录、拒绝旧版加密库、新路径恢复并重新登录核对")


if __name__ == "__main__":
    os.umask(0o077)
    LOCAL.mkdir(exist_ok=True)
    try:
        with tempfile.TemporaryDirectory(prefix="control-", dir=LOCAL) as name:
            run(Path(name))
    except (RuntimeError, OSError, ValueError) as exc:
        sys.exit(str(exc))
