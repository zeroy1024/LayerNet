#!/usr/bin/env python3
"""Build the LayerNet ARM64 acceptance image on a local Docker daemon only."""

import hashlib
import os
from pathlib import Path
import platform
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[2]
LOCAL = ROOT / ".local"
WORK = LOCAL / "docker-lab"
KIRI = Path("/Applications/Kiri.app/Contents/Resources/bin/cli-plugins/docker-buildx")
TAG = "layernet-lab:et272"
URL = "https://github.com/EasyTier/EasyTier/releases/download/v2.7.2/easytier-linux-aarch64-v2.7.2.zip"
SHA256 = "61e122eb92a778f8128629ebf4e606ba9f16adf1ca734e0b8a120cef0cd22234"


def docker_env():
    """Allowlist environment variables. Ignore inherited hosts, contexts and builders."""
    kiri = sys.platform == "darwin" and KIRI.is_file()
    socket = Path.home() / ".kiri/run/docker.sock" if kiri else Path("/var/run/docker.sock")
    if not socket.is_socket():
        raise RuntimeError(f"本地 Docker 套接字不可用 {socket}")
    config = LOCAL / "docker-config"
    for directory in (LOCAL, WORK, config):
        if directory.is_symlink():
            raise RuntimeError("本地工作目录不能是符号链接")
        directory.mkdir(mode=0o700, exist_ok=True)
    path = os.environ["PATH"]
    if kiri:
        path = str(KIRI.parent.parent) + os.pathsep + path
    return dict(PATH=path, HOME=str(WORK), TMPDIR=str(WORK), DOCKER_CONFIG=str(config),
                DOCKER_HOST="unix://" + str(socket), BUILDX_BUILDER="default")


def fetch_release(env):
    dest = WORK / "et-272.zip"
    if dest.is_symlink() or (dest.exists() and not dest.is_file()):
        raise RuntimeError("本地发布包路径异常，未覆盖")
    exists = dest.is_file()
    data = dest.read_bytes() if exists else subprocess.check_output(
        ["curl", "-q", "-fsSL", "--proto", "=https", "--proto-redir", "=https",
         "--max-time", "180", URL], env=env, cwd=ROOT)
    if hashlib.sha256(data).hexdigest() != SHA256:
        raise RuntimeError("ET 2.7.2 Linux ARM64 校验失败，未写入或覆盖文件")
    if not exists:
        with dest.open("xb") as stream:
            stream.write(data)


def build():
    os.umask(0o077)
    if platform.machine() not in ("arm64", "aarch64") or sys.platform not in ("darwin", "linux"):
        raise RuntimeError("本地镜像构建仅支持 macOS 或 Linux ARM64")
    if not (ROOT / "web/dist/index.html").is_file() or not any((ROOT / "web/dist/assets").glob("*.js")):
        raise RuntimeError("请先在 web 目录执行 pnpm run build")
    if not (ROOT / "deploy/lab/Dockerfile.dockerignore").is_file():
        raise RuntimeError("缺少验收构建上下文白名单")
    env = docker_env()
    buildx = [str(KIRI)] if sys.platform == "darwin" and KIRI.is_file() else ["docker", "buildx"]

    def output(args):
        return subprocess.check_output(args, env=env, cwd=ROOT, text=True).strip()

    info = output(buildx + ["inspect", "default"])
    if not any(line.split() == ["Driver:", "docker"] for line in info.splitlines()):
        raise RuntimeError("仅允许本机 default 构建器和 docker 驱动")
    cargo_env = dict(PATH=os.environ["PATH"], HOME=str(Path.home()), TMPDIR=str(WORK),
                     CARGO_HOME=str(LOCAL / "cargo"))
    for name in ("RUSTUP_HOME", "RUSTUP_TOOLCHAIN"):
        if name in os.environ:
            cargo_env[name] = os.environ[name]
    subprocess.run(["cargo", "fetch", "--locked", "--target", "aarch64-unknown-linux-gnu"],
                   cwd=ROOT, env=cargo_env, check=True)
    fetch_release(env)
    if output(["docker", "image", "ls", "--quiet", TAG]):
        label = output(["docker", "image", "inspect", "--format",
                        '{{ index .Config.Labels "org.layernet.lab" }}', TAG])
        if label != "et272":
            raise RuntimeError(f"{TAG} 已被其他镜像占用，未覆盖")
    subprocess.run(buildx + ["build", "--builder", "default", "--platform", "linux/arm64",
                             "--load", "-t", TAG, "-f", "deploy/lab/Dockerfile", "."],
                   cwd=ROOT, env=env, check=True)


if __name__ == "__main__":
    try:
        build()
    except (OSError, RuntimeError, subprocess.CalledProcessError) as error:
        sys.exit(str(error))
