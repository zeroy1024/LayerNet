"""Release metadata and packaging. Publishing permissions stay in GitHub Actions."""
from contextlib import closing
import http.client
import io
import json
import os
from pathlib import Path
import platform
import re
import subprocess
import sys
import tarfile
import tempfile
import tomllib

NUMBER = r"(?:0|[1-9][0-9]*)"
TAG = re.compile(rf"v({NUMBER})\.({NUMBER})\.({NUMBER})(?:-(?:alpha|beta|rc)\.{NUMBER})?")
ROOT = Path(__file__).resolve().parents[1]


def version():
    cargo = tomllib.loads((ROOT / "Cargo.toml").read_text())["workspace"]["package"]["version"]
    web = json.loads((ROOT / "web/package.json").read_text())["version"]
    api = json.loads((ROOT / "docs/openapi.json").read_text())["info"]["version"]
    if not (cargo == web == api and TAG.fullmatch("v" + cargo)):
        raise ValueError("请统一 Cargo.toml、web/package.json 和 docs/openapi.json 的版本")
    return "v" + cargo


def release_info(tag, previous):
    match = TAG.fullmatch(tag)
    if not match or len(tag) > 128:
        raise ValueError("只支持 vX.Y.Z 或 vX.Y.Z-{alpha,beta,rc}.N")
    number = tuple(map(int, match.groups()))
    stable = []
    for old in previous:
        if old == tag:
            raise ValueError("此版本已经发布，拒绝覆盖")
        if "-" not in old and (parsed := TAG.fullmatch(old)):
            stable.append(tuple(map(int, parsed.groups())))
    prerelease = "-" in tag
    newest = not prerelease and all(number > n for n in stable)
    aliases = []
    if not prerelease and all(number > n for n in stable if number[:2] == n[:2]):
        aliases.append(".".join(match.groups()[:2]))
    if newest:
        aliases.append("latest")
    return dict(version=tag[1:], prerelease=str(prerelease).lower(),
                latest=str(newest).lower(), aliases=" ".join(aliases))


def smoke(binary, tag):
    from .local_client import LOCAL, env_for
    from .tests import test_session
    from .tests.test_control import server

    actual = subprocess.check_output([binary, "--version"], text=True, timeout=10)
    if not actual.startswith("LayerNet " + tag[1:] + " "):
        raise RuntimeError("程序版本与发布版本不符")
    with tempfile.TemporaryDirectory(dir=LOCAL) as tmp:
        work = Path(tmp)
        env = dict(env_for(work), **test_session.credentials(work),
                   LAYERNET_DB=str(work / "smoke.db"), LAYERNET_HTTP_ADDR="127.0.0.1:0",
                   LAYERNET_ET_ADDR="127.0.0.1:0")
        with server(env, binary) as api:
            api.login(test_session.admin(env))
            if api("/status")["version"] != tag[1:]:
                raise RuntimeError("控制面版本不符")
            index = (ROOT / "web/dist/index.html").read_bytes()
            with closing(http.client.HTTPConnection("127.0.0.1", api.port, timeout=5)) as conn:
                conn.request("GET", "/")
                response = conn.getresponse()
                if response.status != 200 or b"/assets/" not in index or response.read() != index:
                    raise RuntimeError("发布程序未嵌入本次构建的 Web 界面")


def package():
    tag = version()
    if os.getenv("RELEASE_TAG", tag) != tag:
        raise ValueError("标签与程序版本不符")
    arch = {"x86_64": "amd64", "aarch64": "arm64"}[platform.machine()]
    if os.getenv("RELEASE_ARCH", arch) != arch:
        raise ValueError("发布架构与构建环境不符")
    binary = ROOT / "target/release/layernet-server"
    smoke(binary, tag)
    folder = f"layernet-{tag}-linux-{arch}"
    source = os.getenv("RELEASE_SOURCE", "")
    files = ["LICENSE", "THIRD_PARTY_NOTICES.md", "licenses/GPL-3.0.txt",
             "licenses/LGPL-3.0.txt", "web/public/assets/third-party.html",
             "deploy/layernet.service"]
    readme = f"""# LayerNet {tag} · Linux {arch}

解压后设置管理员凭据环境变量即可启动（32 至 256 个可见 ASCII 字符，可用 openssl rand -hex 16 生成并妥善保存）：

    export LAYERNET_ADMIN_TOKEN='<填入生成的凭据>'
    ./layernet-server

打开 http://127.0.0.1:18080/ 登录。
systemd 部署示例见 deploy/layernet.service。许可和重新构建说明见 LICENSE 与 THIRD_PARTY_NOTICES.md。

对应源码见 {source or '构建本包的 LayerNet 源码目录'}。
"""
    with tarfile.open(fileobj=sys.stdout.buffer, mode="w|gz") as archive:
        archive.add(binary, arcname=f"{folder}/layernet-server")
        for name in files:
            archive.add(ROOT / name, arcname=f"{folder}/{name}")
        data = readme.encode()
        info = tarfile.TarInfo(f"{folder}/README.md")
        info.size = len(data)
        archive.addfile(info, io.BytesIO(data))


if __name__ == "__main__":
    if sys.argv[1:] == ["package"]:
        package()
    elif sys.argv[1:] == ["plan"]:
        tag = os.environ["RELEASE_TAG"]
        if tag != version():
            sys.exit("版本标签与源码版本不一致")
        for key, value in release_info(tag, sys.stdin.read().splitlines()).items():
            print(f"{key}={value}")
    else:
        sys.exit("usage: python3 -m scripts.release {plan|package}")
