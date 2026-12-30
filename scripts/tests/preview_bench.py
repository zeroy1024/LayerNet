"""Measure the disposable Linux server, excluding the HTTP load generator."""
from concurrent.futures import ThreadPoolExecutor
import json
import os
from pathlib import Path
from statistics import median
import tempfile
import threading
import time

from .. import import_et
from ..local_client import LOCAL, env_for
from . import test_session
from .smoke import check
from .test_control import server


def memory_kib(pid, key):
    for line in Path(f"/proc/{pid}/status").read_text().splitlines():
        if line.startswith(key + ":"):
            return int(line.split()[1])
    raise RuntimeError(f"缺少 Linux 进程指标 {key}")


def measure(directory, concurrency):
    env = dict(env_for(directory), **test_session.credentials(),
               LAYERNET_DB=str(directory / "preview.db"),
               LAYERNET_HTTP_ADDR="127.0.0.1:0", LAYERNET_ET_ADDR="127.0.0.1:0")
    with server(env) as api:
        api.login(test_session.admin(env))
        draft = import_et.convert([dict(virtual_ipv4=f"10.44.0.{i}") for i in range(1, 29)], "Preview")
        net = api("/import", "POST", draft)["network"]
        path = "/networks/" + net["id"]
        original = api(path + "/policy")
        listeners = [f"tcp://n{i}." + ("x" * 56 + ".") * 4 + "test:11010" for i in range(128)]
        ids = {n["id"] for n in net["nodes"]}
        overrides = {node: dict(advanced=dict(mapped_listeners=listeners)) for node in ids}
        payload = json.dumps(dict(revision=net["revision"], policy=dict(original, overrides=overrides)),
                             separators=(",", ":")).encode()
        check(800 * 1024 < len(payload) < 1024 * 1024, "预览样本大小不符合预期")
        barrier = threading.Barrier(concurrency, timeout=10)

        def preview():
            barrier.wait()
            result = api(path + "/preview", "POST", payload)
            check(set(result["affected"]) == ids and set(result["impacts"].values()) == {"patch"},
                  "并发预览遗漏节点或错误重建")

        pid = api.process.pid
        initial = memory_kib(pid, "VmRSS")
        start = time.monotonic()
        with ThreadPoolExecutor(max_workers=concurrency) as pool:
            tasks = [pool.submit(preview) for _ in range(concurrency)]
            for task in tasks:
                task.result()
        elapsed = time.monotonic() - start
        peak = memory_kib(pid, "VmHWM")
        check(api(path + "/policy") == original and api("/networks")["networks"][0]["revision"] == net["revision"],
              "预览修改了持久化策略或版本")
        print(f"requests={concurrency} bytes={len(payload)} rss_kib={initial} peak_kib={peak} elapsed={elapsed:.3f}s")
        return peak


if __name__ == "__main__":
    os.umask(0o077)
    LOCAL.mkdir(exist_ok=True)
    peaks = []
    for _ in range(5):
        with tempfile.TemporaryDirectory(prefix="preview-", dir=LOCAL) as directory:
            peaks.append(measure(Path(directory), 16))
    print(f"preview_peak_median_kib={median(peaks)}")
