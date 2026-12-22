"""Root-only stdin enrollment for the two V3 systemd credentials."""
import base64
import fcntl
from http.client import HTTPSConnection, HTTPException
import json
import os
from pathlib import Path
import re
import resource
import stat
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit


STORE = Path("/etc/credstore.encrypted")
REPO = "phlong026/zhongshu-ai-platform-v3"
BASE = "/repos/" + REPO


class Refused(Exception):
    """Only fixed, non-sensitive messages may be shown to the operator."""


def require(condition, message):
    if not condition:
        raise Refused(message)


def require_root():
    require(os.geteuid() == 0, "需要由受信服务器的 root 运行")


def github_get(path, token, *, probe_zip=False):
    # http.client never follows a redirect. The signed artifact URL is not a credential destination.
    connection = HTTPSConnection("api.github.com", timeout=15)
    try:
        connection.request("GET", path, headers={
            "Accept": "application/vnd.github+json",
            "Authorization": "Bearer " + token.decode("ascii"),
            "User-Agent": "zhongshu-v3-credential-check",
            "X-GitHub-Api-Version": "2026-03-10",
        })
        response = connection.getresponse()
        if probe_zip:
            location = urlsplit(response.getheader("Location") or "")
            require(response.status == 302 and location.scheme == "https" and location.hostname,
                    "无法取得制品下载许可，请核对 Actions 只读权限和制品有效期")
            return
        require(response.status == 200, f"GitHub 只读检查失败，HTTP {response.status}")
        body = response.read(512 * 1024 + 1)
        require(len(body) <= 512 * 1024, "GitHub 响应超出限制")
        return json.loads(body)
    finally:
        connection.close()


def check_github(token):
    require(github_get("/user", token).get("login"), "GitHub 账号验证失败")
    project = github_get(BASE, token)
    require(project["full_name"] == REPO and project["private"] is False, "目标仓库或可见性有变")
    # Every fine-grained PAT can see public repositories. Extra private access is unambiguous.
    require(github_get("/user/repos?visibility=private&per_page=1", token) == [],
            "发现可访问其他私有仓库，请改用仅指定本项目的令牌")
    for branch in ("main", "backend-main"):
        ref = github_get(BASE + "/git/ref/heads/" + branch, token)
        require(ref["ref"] == "refs/heads/" + branch and ref["object"]["type"] == "commit"
                and re.fullmatch("[0-9a-f]{40}", ref["object"]["sha"]), "主线读取检查失败")
    data = github_get(BASE + "/actions/artifacts?name=delivery-lite&per_page=10", token)
    for item in data["artifacts"]:
        if item["name"] == "delivery-lite" and item["expired"] is False:
            number = item["id"]
            require(type(number) is int and number > 0, "制品编号异常")
            github_get(f"{BASE}/actions/artifacts/{number}/zip", token, probe_zip=True)
            return
    raise Refused("没有可验证的未过期 delivery-lite，请先完成一次主线配对验收")


def read_input(kind, stream):
    require(not stream.isatty(), "请通过管道传入凭据，禁止在终端回显")
    limit = 256 if kind == "github" else 16384
    data = stream.read(limit + 1)
    require(0 < len(data) <= limit, "凭据为空或过长")
    if kind == "github":
        require(re.fullmatch(rb"github_pat_[A-Za-z0-9_]{32,}", data),
                "只接受无空白和控制字符的 GitHub 细粒度令牌")
    else:
        lines = data.replace(b"\r\n", b"\n").removesuffix(b"\n").split(b"\n")
        require(len(lines) >= 3 and all(lines)
                and lines[0] in (b"-----BEGIN PRIVATE KEY-----", b"-----BEGIN RSA PRIVATE KEY-----")
                and lines[-1] == lines[0].replace(b"BEGIN", b"END"), "微信上传密钥应为单个未加密的 PEM")
        payload = base64.b64decode(b"".join(lines[1:-1]), validate=True)
        require(len(payload) > 128 and payload.startswith(b"\x30"), "微信上传密钥内容异常")
    return data


def encrypt(kind, data):
    result = subprocess.run(
        ["/usr/bin/systemd-creds", "encrypt", "--name=" + kind, "-", "-"],
        input=data, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL,
        env={"PATH": "/usr/bin:/bin", "LC_ALL": "C"}, timeout=30,
    )
    require(result.returncode == 0 and result.stdout.strip() and data not in result.stdout,
            "systemd-creds 加密失败")
    return result.stdout


def install(kind, data, rotate):
    target = STORE / f"zhongshu-v3-{kind}.cred"
    STORE.mkdir(mode=0o700, exist_ok=True)
    directory = os.open(STORE, os.O_DIRECTORY | os.O_NOFOLLOW | os.O_RDONLY)
    try:
        info = os.fstat(directory)
        require(info.st_uid == os.geteuid() and not info.st_mode & 0o022, "凭据目录的所有者或权限不安全")
        fcntl.flock(directory, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            old = target.lstat()
        except FileNotFoundError:
            require(not rotate, "尚无对应密文，请使用首次录入模式")
        else:
            require(rotate, "已有对应密文，只有明确轮换才允许替换")
            require(stat.S_ISREG(old.st_mode) and old.st_nlink == 1 and old.st_uid == os.geteuid()
                    and stat.S_IMODE(old.st_mode) == 0o600, "已有密文的类型、所有者或权限异常")
        if kind == "github":
            check_github(data)
        encrypted = encrypt(kind, data)
        fd, temporary = tempfile.mkstemp(prefix=".zhongshu-v3-", dir=STORE)
        try:
            with os.fdopen(fd, "wb") as output:
                os.fchmod(fd, 0o600)
                output.write(encrypted)
                output.flush()
                os.fsync(fd)
            if rotate:
                os.replace(temporary, target)
            else:
                # An atomic first publication must never clobber another operator's file.
                os.link(temporary, target)
        finally:
            Path(temporary).unlink(missing_ok=True)
        os.fsync(directory)
    finally:
        os.close(directory)


def main(args, stream):
    if not args or args[0] not in ("github", "wechat") or args[1:] not in ([], ["--rotate"]):
        print("用法为 enroll.py github|wechat [--rotate]，仅从标准输入读取", file=sys.stderr)
        return 2
    kind = args[0]
    try:
        require_root()
        install(kind, read_input(kind, stream), bool(args[1:]))
    except Refused as exc:
        print(f"录入停止。{exc}", file=sys.stderr)
        return 1
    except (OSError, HTTPException, subprocess.SubprocessError, ValueError, KeyError, TypeError, AttributeError) as exc:
        # Raw HTTP errors, subprocess output and signed URLs may contain sensitive material.
        print(f"录入异常（{type(exc).__name__}），请核对网络及密文状态后再试", file=sys.stderr)
        return 1
    if kind == "github":
        print("GitHub 凭据已加密。两条主线和制品下载许可已验证，仍需人工核对单仓范围和只读权限。")
    else:
        print("微信凭据已加密。仅检查 PEM 格式，未调用微信或启动上传。")
    return 0


if __name__ == "__main__":
    os.umask(0o077)
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    sys.exit(main(sys.argv[1:], sys.stdin.buffer))
