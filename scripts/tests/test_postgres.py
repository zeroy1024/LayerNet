"""Run only inside the isolated cluster created by make test-postgres."""
from concurrent.futures import ThreadPoolExecutor
from contextlib import closing
import os
from pathlib import Path
import socket
import sys
import tempfile
import time

from . import test_session
from ..local_client import LOCAL, client, env_for
from .smoke import check, wait
from . import test_config
from .test_control import server, rejects_start, address_pool_checks
from . import test_samples


def managed(env, root):
    env.update(LAYERNET_BACKUP_MAX_AGE_SECONDS="60", **test_session.credentials(root))
    secret = test_session.admin(env)
    bad = root / "bad-url"
    bad.write_text("postgresql://layernet@127.0.0.1/managed")
    rejects_start(env, "连接 PostgreSQL 失败", LAYERNET_POSTGRES_URL_FILE=str(bad))
    with server(env) as api:
        api.login(secret)
        wait("PostgreSQL 控制面首轮采样", lambda: api("/status")["runtime"] is not None, 10)
        status = api("/status")
        runtime = status["runtime"]
        check(not status["sqlite"] and runtime["health"] == "healthy", "后端或健康状态错误")
        check(runtime["db_bytes"] > 0 and runtime["wal_bytes"] is None
              and runtime["backup_limit"] is None, "PostgreSQL 不应使用本地文件指标")
        check(api("/status/history?range=24h")["points"], "PostgreSQL 缺少控制面历史")
        check(api("/status/events") == {"events": []}, "PostgreSQL 产生了虚假告警")
        info = api("/maintenance")
        check(not info["sqlite"] and not info["files"] and info["bytes"] > 0, "存储状态错误")
        check(info["schedule"] is None, "PostgreSQL 不应启动本地自动备份")
        api("/maintenance/backup-policy", "PUT", dict(enabled=True, revision=0, interval_hours=24, keep_count=7), 409)
        api("/backups/12345678-1234-4123-8123-123456789abc/download", status=409)
        api("/backups", "POST", status=409)
        api("/backups/12345678-1234-4123-8123-123456789abc/restore", "POST", status=409)
        test_config.verify(api)
        test_config.verify_batch_mtu(api)
        test_config.verify_vpn_networks(api)
        test_config.verify_large_policy(api)
        address_pool_checks(api)
        gateway = api("/gateway", "PUT", dict(revision=0, address="et.example.test:443",
                                               enabled=True, relay_data=True))
        before = api("/networks")["networks"]
    with server(env) as api:
        api.login(secret)
        check(api("/gateway")["settings"] == gateway["settings"], "重启后 Gateway 设置错误")
        check(api("/networks")["networks"] == before, "重启后配置错误")
    print("✓ PostgreSQL 托管配置、维护与重启")


def prepare(env, root, scale):
    with server(env) as api:
        api.login(test_session.admin(env))
        def create(name, cidr):
            net = api("/networks", "POST", dict(name=name, cidr=cidr), 201)
            return "/networks/" + net["id"]

        primary = create("Primary", "10.70.1.0/24")
        secondary = create("Secondary", "10.70.2.0/24")
        api("/networks", "POST", dict(name="PRIMARY", cidr="10.71.0.0/24"), 409)
        for path, name in [(primary, "A"), (primary, "B"), (secondary, "Other")]:
            api(path + "/nodes", "POST", dict(name=name), 201)
        api(primary + "/nodes", "POST", dict(name="a"), 409)
        et = create("Client", "10.72.0.0/24")
        policy = api(et + "/policy")
        test_session.isolate(policy)
        def client_network():
            return next(n for n in api("/networks")["networks"] if n["name"] == "Client")

        api(et + "/policy", "PUT", dict(revision=client_network()["revision"], policy=policy))
        entry = api(et + "/nodes", "POST", dict(name="ET"), 201)
        member = entry["node"]["id"]
        path = et + "/nodes/" + member

        def reporting():
            node = client_network()["nodes"][0]
            return node["state"] == "applied" and api(et + "/samples")["samples"]

        with client(entry["management_url"], root / "et"):
            wait("PostgreSQL 真实 ET 回读和遥测入库", reporting)
            api(et + "/nodes", "POST", dict(name="Full"), 201)
            policy["network_options"] = {"credentials": {member: {
                "expiry_unix": int(time.time()) + 3600, "allow_relay": False, "reusable": True}}}
            api(et + "/policy", "PUT", dict(revision=client_network()["revision"], policy=policy))
            wait("PostgreSQL 凭证节点回读", reporting)
            api(path + "/revoke", "POST", dict(revision=client_network()["revision"]), 204)
        rotated = api(path + "/rotate", "POST", dict(revision=client_network()["revision"]))
        with client(rotated["management_url"], root / "et"):
            wait("PostgreSQL 重新授权后保留原客户端实例并回读新配置", reporting)
        revision = api("/networks")["networks"][0]["revision"]

        def concurrent(name):
            with closing(api.connect(primary + "/nodes", "POST", dict(name=name, revision=revision))) as conn:
                with conn.getresponse() as response:
                    return response.status
        with ThreadPoolExecutor(2) as workers:
            check(sorted(workers.map(concurrent, ("X", "Y"))) == [201, 409], "同版本并发写入冲突错误")
        net = api("/networks")["networks"][0]
        check(net["revision"] == revision+1 and len(net["nodes"]) == 3, "冲突事务未回滚")
        node = primary + "/nodes/" + net["nodes"][-1]["id"]
        api(node + "/revoke", "POST", dict(revision=revision+1), 204)
        api(node + "/rotate", "POST", dict(revision=revision+2))
        api(node, "DELETE", dict(revision=revision+3), 204)
        if scale:
            draft = dict(name="Scale", cidr="10.80.0.0/16", mtu=1380, nodes=test_samples.scale_members(),
                         policy=api(primary + "/policy"))
            api("/import/preview", "POST", draft)
            api("/import", "POST", draft)
            api("/import", "POST", draft, 409)
    print("✓ PostgreSQL 名称唯一性、并发分配、撤销、轮换与删除")


def fixtures(base, scale):
    # All values come from the fixed synthetic fixture, never from user input.
    print("CREATE TEMP TABLE fixture(name text, minute bigint, rx bigint, tx bigint, epoch text);")
    print("COPY fixture FROM STDIN WITH (FORMAT csv);")
    for row in test_samples.fixtures("A", "B", "Other", "first", "second"):
        name, offset, rx, tx, epoch = row
        print(f"{name},{base+offset},{rx},{tx},{epoch or ''}")
    print(r"\.")
    print("""INSERT INTO samples(node_id,minute,rx,tx,counter_epoch)
              SELECT n.id,f.minute,f.rx,f.tx,f.epoch FROM fixture f JOIN nodes n ON n.name=f.name;""")
    if scale:
        print(f"""INSERT INTO samples(node_id,minute,rx,tx,counter_epoch)
            SELECT id,{base}-1440+i,i*2,i*3,id FROM nodes CROSS JOIN generate_series(0,1440) i
            WHERE network_id=(SELECT id FROM networks WHERE name='Scale');""")


def verify(env, base, scale):
    with server(env) as api:
        api.login(test_session.admin(env))
        networks = {n["name"]: n for n in api("/networks")["networks"]}
        a, b = [n["id"] for n in networks["Primary"]["nodes"]]
        other = networks["Secondary"]["nodes"][0]["id"]
        rows = [dict(node_id=node, minute=base+offset, rx=rx, tx=tx, counter_epoch=epoch)
                for node, offset, rx, tx, epoch in test_samples.fixtures(a, b, other, "first", "second")
                if node != other]
        test_samples.verify(api, "/networks/" + networks["Primary"]["id"] + "/samples", a, b, other, base, rows)
    if scale:
        net = networks["Scale"]
        test_samples.verify_scale(env, "/networks/" + net["id"] + "/samples", net["nodes"], base)


if __name__ == "__main__":
    os.umask(0o077)
    check({n for _, n in socket.if_nameindex()} == {"lo"}, "需要独立回环环境")
    case, scale = sys.argv[1], sys.argv[-1] == "1"
    with tempfile.TemporaryDirectory(dir=LOCAL) as directory:
        root = Path(directory)
        url = root / "url"
        cert = root / "server.crt"
        cert.write_bytes(sys.stdin.buffer.read())
        db = "restored" if case == "restored" else ("managed" if case == "managed" else "samples")
        url.write_text(f"postgresql://layernet@127.0.0.1/{db}?sslrootcert={cert}")
        env = dict(env_for(root), LAYERNET_POSTGRES_URL_FILE=str(url),
                   LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
        if case in ("prepare", "verify", "restored"):
            env.update(test_session.credentials(root))
        if case == "managed":
            managed(env, root)
        elif case == "prepare":
            prepare(env, root, scale)
        elif case == "fixtures":
            fixtures(int(sys.argv[2]), scale)
        elif case in ("verify", "restored"):
            verify(env, int(sys.argv[2]), scale)
        else:
            raise ValueError(case)
