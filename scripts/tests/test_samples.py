#!/usr/bin/env python3
"""Check the sample API against a temporary database, with no ET clients."""

import argparse
from contextlib import closing
import json
import os
from pathlib import Path
import sqlite3
import tempfile
import time
import uuid

from . import test_session
from ..local_client import LOCAL, env_for
from .smoke import check
from .test_control import server


def minute():
    return int(time.time() // 60)


def measure(api, path, label, *, count_only=False):
    # A minute may roll over while a request is in flight. Check its exact
    # result against the possible server-side window(s), without retrying.
    before = minute()
    start = time.monotonic()
    with closing(api.connect(path)) as conn:
        conn.sock.settimeout(120)
        with conn.getresponse() as response:
            check(response.status == 200, f"{path} 返回 HTTP {response.status}")
            body = response.read()
    elapsed = time.monotonic() - start
    ends = range(before, minute() + 1)
    print(f"  {label} · {elapsed:.3f} s · {len(body) / 1024:.1f} KiB", flush=True)
    # The functional check parses all three responses. Avoid constructing
    # hundreds of thousands of Python dictionaries in the optional size probe.
    data = body.count(b'"node_id":') if count_only else json.loads(body)
    return data, len(body), ends


def fixtures(a, b, other, first, second):
    return [
        # Include the preceding baseline, an expired reading and a future pair.
        (a, -1441, 1, 1, first), (a, -1440, 10, 20, first), (a, -1439, 20, 40, first),
        (a, -16, 10, 20, first), (a, -15, 11, 22, first), (a, -14, 22, 42, first),
        (a, -13, 1, 47, first), (a, -11, 30, 70, first), (a, -10, 30, 70, first),
        (a, -9, 1000, 2000, second), (a, -8, 1003, 2004, second),
        (a, -7, 10, 10, None), (a, -6, 18, 26, None), (a, -5, 100, 100, first),
        (a, -4, 1, 2, first), (a, -3, 6, 8, first), (a, -2, 8, 1, first),
        (a, -1, 10, 10, first), (a, 0, 12, 20, first),
        (a, 5, 999, 999, first), (a, 6, 1000, 1000, first),
        (b, -15, 2, 4, first), (b, -14, 5, 12, first), (b, -13, 9, 15, first),
        (other, -1, 0, 0, first), (other, 0, 99999, 99999, first),
    ]


def seed(db, a, b, other, base):
    rows = fixtures(a, b, other, str(uuid.uuid4()), str(uuid.uuid4()))
    db.executemany("INSERT INTO samples(node_id,minute,rx,tx,counter_epoch) VALUES(?,?,?,?,?)",
                   ((node, base + offset, rx, tx, epoch) for node, offset, rx, tx, epoch in rows))
    return [dict(node_id=node, minute=base + offset, rx=rx, tx=tx, counter_epoch=epoch)
            for node, offset, rx, tx, epoch in rows if node != other]


def point(at, rx, tx):
    return dict(minute=at, rx=rx, tx=tx)


def expected_overview(a, b, base, end):
    # Hand-computed deltas. A reset in one direction keeps the other direction.
    deltas = {
        a: [(-1439, 10, 20), (-15, 1, 2), (-14, 11, 20), (-13, None, 5),
            (-10, 0, 0), (-8, 3, 4), (-4, None, None),
            (-3, 5, 6), (-2, 2, None), (-1, 2, 9), (0, 2, 10)],
        b: [(-14, 3, 8), (-13, 4, 3)],
    }
    nodes, points = {}, {}
    for node, entries in deltas.items():
        day = dict(rx=0, tx=0)
        recent = {}
        for offset, rx, tx in entries:
            at = base + offset
            if not end - 1440 < at <= end:
                continue
            total = points.setdefault(at, point(at, None, None))
            for key, value in (("rx", rx), ("tx", tx)):
                if value is not None:
                    day[key] += value
                    total[key] = (total[key] or 0) + value
            if at > end - 15:
                recent[at] = point(at, rx, tx)
        nodes[node] = dict(day=day, recent=recent)
    peaks = {}
    for duration in (15, 60, 360, 1440):
        completed = [p for t, p in points.items() if end - duration < t < end]
        peaks[str(duration)] = {
            key: max((p[key]*8/60 for p in completed if p[key] is not None), default=None)
            for key in ("rx", "tx")
        }
    return dict(points=list(points.values()), nodes=nodes, peaks=peaks)


def verify(api, path, a, b, other, base, rows):
    for query, ids in (("", {a, b}), ("?node_id=" + a, {a})):
        data, _, ends = measure(api, path + query, "节点明细" if query else "网络原始读数")
        samples = data["samples"]
        check(samples == sorted(samples, key=lambda r: r["minute"]), "样本未按分钟升序排列")
        order = lambda row: (row["minute"], row["node_id"])
        check(any(sorted(samples, key=order) == sorted(
            [r for r in rows if r["counter_epoch"] and r["node_id"] in ids and end - 1440 <= r["minute"] <= end], key=order)
            for end in ends), "样本、计数周期、时间窗口或节点过滤错误")
    check(api(path + "?node_id=" + other) == {"samples": []}, "读取了其他网络的节点数据")
    for query in ("?overview=true&node_id=" + a, "?node_id=bad", "?overview=1", "?extra=true"):
        api(path + query, status=422)
    api("/networks/" + str(uuid.uuid4()) + "/samples?overview=true", status=404)
    data, _, ends = measure(api, path + "?overview=true", "网络汇总")
    check(len(data["nodes"]) == 2, "汇总节点数量错误")
    nodes = {}
    for row in data["nodes"]:
        recent = {p["minute"]: p for p in row["recent"]}
        check(len(recent) == len(row["recent"]), "最近 15 分钟重复计入同一分钟")
        nodes[row["node_id"]] = dict(day=row["day"], recent=recent)
    actual = dict(points=data["points"], nodes=nodes, peaks=data["peaks"])
    check(any(actual == expected_overview(a, b, base, end) for end in ends),
          "汇总未正确处理分钟窗口、缺口、计数回退、缺失或变化的计数周期")
    print("✓ 原始读数、单节点过滤、网络隔离、汇总、无周期样本排除和跨周期边界")


def scale_members():
    count = 512
    return [dict(id=str(uuid.uuid4()), name=f"sample-{i}", ip=f"10.80.{i // 254}.{i % 254 + 1}")
            for i in range(count)]


def scale(env):
    members = scale_members()
    count = len(members)
    with server(env) as api:
        api.login(test_session.admin(env))
        network = api("/networks")["networks"][0]
        policy = api("/networks/" + network["id"] + "/policy")
        draft = dict(name="Scale", cidr="10.80.0.0/16", mtu=1380, nodes=members, policy=policy)
        net = api("/import", "POST", draft)["network"]["id"]
    path = "/networks/" + net + "/samples"
    with closing(sqlite3.connect(env["LAYERNET_DB"])) as db:
        base = minute()
        db.execute("""WITH RECURSIVE ticks(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM ticks WHERE i<1440)
                      INSERT INTO samples(node_id,minute,rx,tx,counter_epoch)
                      SELECT id, ?-1440+i, i*2, i*3, id FROM nodes CROSS JOIN ticks WHERE network_id=?""",
                   (base, net))
        check(db.total_changes == count * 1441, "未完整写入规模测试数据")
        db.commit()
    verify_scale(env, path, members, base)


def verify_scale(env, path, members, base):
    count = len(members)
    print(f"{count} 台节点 × 1441 条读数，以下为本地 HTTP 响应体大小与耗时")
    with server(env) as api:
        api.login(test_session.admin(env))
        node = members[-1]["id"]
        data, detail_size, ends = measure(api, path + "?node_id=" + node, "节点明细")
        check(any(data["samples"] == [
            dict(node_id=node, minute=base - 1440 + i, rx=i*2, tx=i*3, counter_epoch=node)
            for i in range(end - base, 1441)] for end in ends), "大网络单节点结果不符")
        for _ in range(3):
            data, overview_size, ends = measure(api, path + "?overview=true", "网络汇总")
            check({n["node_id"] for n in data["nodes"]} == {n["id"] for n in members}
                  and len(data["nodes"]) == count, "大网络汇总成员不符")
            check(any(data["points"] == [point(t, count*2, count*3) for t in range(end - 1439, base + 1)]
                      and all(n["day"] == dict(rx=2*len(data["points"]), tx=3*len(data["points"]))
                              and sorted(n["recent"], key=lambda p: p["minute"]) ==
                              [point(t, 2, 3) for t in range(end - 14, base + 1)] for n in data["nodes"])
                      for end in ends), "大网络分钟增量或汇总不符")
        records, raw_size, ends = measure(api, path, "网络原始读数", count_only=True)
        check(any(records == count * (1441 - (end - base)) for end in ends), "原始读数数量错误")
        check(max(detail_size, overview_size) < raw_size, "过滤和汇总未缩小响应")
    print("✓ 规模数据的窗口、汇总、节点明细与响应大小")


def run(directory, with_scale):
    env = dict(env_for(directory), **test_session.credentials(directory), LAYERNET_DB=str(directory / "samples.db"),
               LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
    with server(env) as api:
        api.login(test_session.admin(env))
        def create(name, cidr):
            net = api("/networks", "POST", dict(name=name, cidr=cidr), 201)
            return "/networks/" + net["id"]

        primary = create("Primary", "10.70.1.0/24")
        secondary = create("Secondary", "10.70.2.0/24")
        a, b, other = [api(path + "/nodes", "POST", dict(name=name), 201)["node"]["id"]
                       for path, name in [(primary, "A"), (primary, "B"), (secondary, "Other")]]
        path = primary + "/samples"
        empty_peaks = {window: dict(rx=None, tx=None) for window in ("15", "60", "360", "1440")}
        check(api(path + "?overview=true") == dict(points=[], nodes=[], peaks=empty_peaks),
              "空库生成了虚构统计或缺少峰值窗口")
    with closing(sqlite3.connect(env["LAYERNET_DB"])) as db:
        base = minute()
        rows = seed(db, a, b, other, base)
        db.commit()
    with server(env) as api:
        api.login(test_session.admin(env))
        verify(api, path, a, b, other, base, rows)
    if with_scale:
        scale(env)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="本机隔离流量样本回归")
    parser.add_argument("--scale", action="store_true", help="额外测量 512 台节点的整日样本")
    args = parser.parse_args()
    os.umask(0o077)
    LOCAL.mkdir(exist_ok=True)
    with tempfile.TemporaryDirectory(prefix="samples-", dir=LOCAL) as name:
        run(Path(name), args.scale)
