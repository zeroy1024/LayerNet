"""Run one instrumented local client for web/tests/smoke.mjs over private stdin."""
import os
import sys
import tempfile

from ..local_client import LOCAL, client

if __name__ == "__main__":
    os.umask(0o077)
    if sys.stdin.isatty():
        sys.exit("请使用 scripts/local_client.py 进行交互接入")
    url = sys.stdin.readline(256).strip()
    with tempfile.TemporaryDirectory(prefix="browser-et-", dir=LOCAL) as directory:
        from pathlib import Path

        with client(url, Path(directory)) as process:
            sys.stdin.read()
            if process.poll() is not None:
                sys.exit("客户端在网页联调期间意外退出")
