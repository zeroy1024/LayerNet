#!/usr/bin/env python3
"""Fetch the upstream macOS arm64 CLI for the local-only integration test."""

import hashlib
import io
import os
import platform
import subprocess
import sys
import zipfile
from pathlib import PurePosixPath

sys.dont_write_bytecode = True
from local_client import CLIENT

URL = "https://github.com/EasyTier/EasyTier/releases/download/v2.7.2/easytier-macos-aarch64-v2.7.2.zip"
# https://api.github.com/repos/EasyTier/EasyTier/releases/tags/v2.7.2 -> assets[].digest
SHA256 = "03f862277038030a58b875c2d091a3933727669bc1ad1ec77dda90bd15ccf9ab"


def fetch():
    if sys.platform != "darwin" or platform.machine() != "arm64":
        sys.exit("此测试客户端仅支持 macOS arm64")
    archive = subprocess.check_output([
        "/usr/bin/curl", "-q", "-fsSL", "--proto", "=https", "--max-time", "180", URL,
    ])
    if hashlib.sha256(archive).hexdigest() != SHA256:
        sys.exit("官方发布包 SHA-256 校验失败，未安装")
    with zipfile.ZipFile(io.BytesIO(archive)) as package:
        binaries = [p for p in package.namelist() if PurePosixPath(p).name == CLIENT.name]
        if len(binaries) != 1:
            sys.exit("官方发布包内容不符合预期，未安装")
        binary = package.read(binaries[0])
    CLIENT.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    if CLIENT.exists():
        if CLIENT.is_symlink() or CLIENT.read_bytes() != binary:
            sys.exit("目标位置已有不同的文件，未覆盖")
    else:
        with CLIENT.open("xb") as target:
            target.write(binary)
            os.fchmod(target.fileno(), 0o700)
    print(f"EasyTier 2.7.2 · macOS arm64 · ZIP SHA-256 验证通过 · {CLIENT}")


if __name__ == "__main__":
    fetch()
