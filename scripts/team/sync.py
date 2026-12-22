#!/usr/bin/env python3
"""只将登记的空闲开发工作区快进到 GitHub 主线。"""
import argparse
from datetime import datetime
import fcntl
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
from urllib.parse import urlsplit
from urllib.request import getproxies


DEFAULT = Path.home() / ".config/zhongshu-v3-dev-sync/targets.json"
PRODUCTION_TARGETS = Path.home() / ".config/zhongshu-platform-b/production-sync/targets.json"
PRODUCTION_HOME = Path.home() / ".local/share/zhongshu-v3-production"
ORIGINS = {"https://github.com/phlong026/zhongshu-ai-platform-v3.git",
           "git@github.com:phlong026/zhongshu-ai-platform-v3.git"}
BASES = ("main", "backend-main")
PENDING = ("index.lock", "HEAD.lock", "MERGE_HEAD", "MERGE_AUTOSTASH", "CHERRY_PICK_HEAD",
           "REVERT_HEAD", "REBASE_HEAD", "rebase-apply", "rebase-merge", "sequencer",
           "BISECT_START", "AUTO_MERGE")


class Skip(Exception):
    """仅用于可直接写入状态报告的固定提示。"""


def git(folder, *args, timeout=20):
    # 即使由其他工作树的 Git 钩子间接启动，也只能访问已登记仓库。
    env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
    env.update(GIT_TERMINAL_PROMPT="0", GIT_NO_REPLACE_OBJECTS="1", GIT_OPTIONAL_LOCKS="0", LC_MESSAGES="C",
               GIT_SSH_COMMAND="ssh -o BatchMode=yes -o StrictHostKeyChecking=yes -o ConnectTimeout=8")
    cmd = ["/usr/bin/git", "-C", str(folder), "-c", "core.hooksPath=/dev/null",
           "-c", "core.fsmonitor=false", "-c", "core.untrackedCache=false",
           "-c", "submodule.recurse=false", *args]
    with subprocess.Popen(cmd, env=env, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, start_new_session=True) as job:
        try:
            out, err = job.communicate(timeout=timeout)
        except subprocess.TimeoutExpired:
            # 先给 Git 清理临时锁的机会，同时停止挂起的远端传输。
            try:
                os.killpg(job.pid, signal.SIGTERM)
                try:
                    job.communicate(timeout=3)
                except subprocess.TimeoutExpired:
                    os.killpg(job.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass  # 命令在超时和发信号之间退出。
            job.communicate()
            raise
        if job.returncode:
            raise subprocess.CalledProcessError(job.returncode, args[0], stderr=err)
        if args[0] in ("status", "ls-files") and err.strip():
            raise Skip("Git 无法完整检查工作目录")
        return os.fsdecode(out).rstrip("\n")


def fetch(folder, bases):
    options = ["-c", "protocol.version=2", "-c", "http.version=HTTP/1.1"]
    proxy = urlsplit(getproxies().get("https", ""))
    if (proxy.scheme in ("http", "https") and proxy.hostname in ("127.0.0.1", "localhost", "::1")
            and proxy.port and not proxy.username and not proxy.password):
        host = "[::1]" if proxy.hostname == "::1" else proxy.hostname
        options += ["-c", f"http.proxy={proxy.scheme}://{host}:{proxy.port}"]
    try:
        git(folder, *options, "fetch", "--atomic", "--no-prune", "--no-tags", "--no-recurse-submodules",
            "--no-write-fetch-head", "--no-auto-maintenance", "--refmap=", "origin",
            *(f"refs/heads/{base}:refs/remotes/origin/{base}" for base in sorted(bases)), timeout=50)
    except subprocess.CalledProcessError as exc:
        if b"non-fast-forward" in exc.stderr:
            raise Skip("远端主线回退或改写，请人工复核") from None
        raise


def targets(config):
    if config.parent == PRODUCTION_TARGETS.parent:
        raise ValueError("开发配置必须与生产同步目录隔离")
    protected = {PRODUCTION_HOME.resolve()}
    if PRODUCTION_TARGETS.exists():
        protected.update(Path(r["path"]).resolve() for r in json.loads(PRODUCTION_TARGETS.read_text()))
    rows = json.loads(config.read_text())
    if not isinstance(rows, list) or not rows:
        raise ValueError("需要非空开发目录清单")
    paths = set()
    for row in rows:
        path, branch = Path(row["path"]), row["branch"]
        base = branch.removeprefix("sync/")
        if base not in BASES or row["upstream"] != "origin/" + base:
            raise ValueError("仅允许 main、backend-main 及匹配的 sync/ 分支")
        if (not path.is_absolute() or path != path.resolve() or path in paths or
                any(path.is_relative_to(reserved) for reserved in protected)):
            raise ValueError("目录重复、非绝对真实路径或与生产同步范围重叠")
        if config.is_relative_to(path):
            raise ValueError("开发配置必须存放在工作区外")
        paths.add(path)
    return rows


def identity(path, row):
    if path.resolve() != path or git(path, "rev-parse", "--show-toplevel") != str(path):
        raise Skip("工作目录变化")
    if (git(path, "remote", "get-url", "--all", "origin") not in ORIGINS or
            git(path, "remote", "get-url", "--push", "--all", "origin") not in ORIGINS):
        raise Skip("origin 不匹配")
    if git(path, "branch", "--show-current") != row["branch"]:
        raise Skip("已切换分支或处于分离状态")
    upstream = git(path, "for-each-ref", "--format=%(upstream)", "refs/heads/" + row["branch"])
    if upstream != "refs/remotes/" + row["upstream"]:
        raise Skip("上游变化")
    gitdir = Path(git(path, "rev-parse", "--absolute-git-dir"))
    if any((gitdir / marker).exists() for marker in PENDING):
        raise Skip("Git 操作进行中")
    return Path(git(path, "rev-parse", "--path-format=absolute", "--git-common-dir")).resolve()


def clean(path):
    if any(item and (item[0].islower() or item[0] == "S")
           for item in git(path, "ls-files", "-v", "-z").split("\0")):
        raise Skip("存在隐藏修改标记或稀疏检出")
    if git(path, "status", "--porcelain=v1", "-uall", "--ignore-submodules=none"):
        raise Skip("有未提交、暂存或未跟踪文件")


def advance(row, common):
    path = Path(row["path"])
    if identity(path, row) != common:
        raise Skip("等待期间仓库发生变化")
    target = git(path, "rev-parse", "--verify", "refs/remotes/" + row["upstream"] + "^{commit}")
    head = git(path, "rev-parse", "HEAD")
    row.update(head=head, target=target)
    clean(path)
    last = row.get("last_good")
    if last and last != target:
        try:
            git(path, "merge-base", "--is-ancestor", last, target)
        except subprocess.CalledProcessError:
            raise Skip("远端主线回退、改写或历史不足，需人工复核") from None
    if head != target:
        ahead, behind = map(int, git(path, "rev-list", "--left-right", "--count", head + "..." + target).split())
        if ahead:
            raise Skip("本地与主线分叉" if behind else "本地领先或远端回退")
        if last and head != last:
            raise Skip("本地版本已由其他操作更改")
        # 网络等待、目录检查期间其他终端可能已经切换了分支。
        clean(path)
        if identity(path, row) != common or git(path, "rev-parse", "HEAD") != head:
            raise Skip("快进前工作区发生变化")
        try:
            git(path, "merge", "--ff-only", "--no-autostash", "--no-overwrite-ignore",
                "--no-edit", target, timeout=120)
        except subprocess.CalledProcessError:
            raise Skip("快进失败，请核对工作区及被忽略文件冲突") from None
        clean(path)
        if identity(path, row) != common or git(path, "rev-parse", "HEAD") != target:
            raise Skip("更新后工作区发生变化")
        row["from"] = head
    row.update(status="current" if head == target else "updated", head=target, last_good=target)


def new_task(rows, start):
    base, branch, folder = start
    if base not in BASES or not branch.startswith(("feat/", "fix/")):
        raise ValueError("新任务需要主线名称和 feat/ 或 fix/ 分支")
    dest = Path(folder)
    if (not dest.is_absolute() or dest != dest.resolve() or dest.exists() or dest.is_symlink()
            or dest.is_relative_to(PRODUCTION_HOME.resolve())):
        raise ValueError("新任务需要尚不存在的绝对路径，不能指向生产副本")
    source = next((r for r in rows if r["upstream"] == "origin/" + base and
                   r["status"] in ("updated", "current")), None)
    if not source:
        raise ValueError("没有可用的同步主线，已取消建立任务")
    path, target = Path(source["path"]), source["target"]
    worktrees = git(path, "worktree", "list", "--porcelain", "-z").split("\0")
    # worktree list 看不到旧开发目录和生产副本所属的其他独立仓库。
    if (any((parent / ".git").exists() or (parent / ".git").is_symlink() for parent in dest.parents)
            or any(dest.is_relative_to(Path(item[9:]).resolve()) for item in worktrees if item.startswith("worktree "))):
        raise ValueError("新工作树不能嵌入已有工作树")
    git(path, "check-ref-format", "--branch", branch)
    git(path, "worktree", "add", "--no-track", "-b", branch, "--", str(dest), target, timeout=120)
    if git(dest, "rev-parse", "HEAD") != target or git(dest, "branch", "--show-current") != branch:
        raise ValueError("新工作树版本不匹配，请保留现场排查")
    return dict(path=str(dest), branch=branch, head=target)


def problem(row, exc):
    if isinstance(exc, Skip):
        row.update(status="skipped", reason=str(exc))
        return
    reason = "Git 命令超时" if isinstance(exc, subprocess.TimeoutExpired) else "无法检查仓库或获取主线"
    if isinstance(exc, PermissionError) or b"Operation not permitted" in (getattr(exc, "stderr", None) or b""):
        reason = "访问被拒绝，请检查目录或后台权限"
    row.update(status="error", reason=reason)


def run(config, start=None):
    config = config.resolve()
    rows = targets(config)
    directory = config.parent
    with (directory / "run.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        status = directory / "status.json"
        previous = json.loads(status.read_text())["results"] if status.exists() else []
        accepted = {(r["path"], r["branch"]): r.get("last_good") for r in previous}
        for sha in accepted.values():
            if sha is not None and (len(sha) != 40 or not set(sha) <= set("0123456789abcdef")):
                raise ValueError("同步记录中的提交号无效，请复核状态文件")
        groups, results = {}, []
        for spec in rows:
            row = {k: spec[k] for k in ("path", "branch", "upstream")}
            row["last_good"] = accepted.get((row["path"], row["branch"]))
            results.append(row)
            try:
                common = identity(Path(row["path"]), row)
                groups.setdefault(common, []).append(row)
            except (OSError, subprocess.SubprocessError, Skip) as exc:
                problem(row, exc)
        for common, group in groups.items():
            try:
                fetch(Path(group[0]["path"]), {r["upstream"].split("/")[1] for r in group})
            except (OSError, subprocess.SubprocessError, ValueError, Skip) as exc:
                for row in group:
                    problem(row, exc)
                continue
            for row in group:
                try:
                    advance(row, common)
                except (OSError, subprocess.SubprocessError, Skip) as exc:
                    problem(row, exc)
        states = {r["status"] for r in results}
        state = "error" if "error" in states else "partial" if "skipped" in states else "ok"
        report = dict(time=datetime.now().astimezone().isoformat(), status=state, results=results)
        with tempfile.NamedTemporaryFile("w", dir=directory, delete=False) as tmp:
            json.dump(report, tmp, indent=2, ensure_ascii=False)
        os.replace(tmp.name, status)
        if start:
            report["task"] = new_task(results, start)
        return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--config", type=Path, default=DEFAULT)
    parser.add_argument("--start", nargs=3, metavar=("BASE", "BRANCH", "DEST"))
    args = parser.parse_args()
    os.umask(0o077)
    try:
        report = run(args.config, args.start)
    except BlockingIOError:
        print("同步已在进行，请稍后重试。", file=sys.stderr)
        return 3
    except (OSError, ValueError, KeyError, TypeError, AttributeError, subprocess.SubprocessError) as exc:
        print(str(exc) if type(exc) is ValueError else "请检查同步配置、Git 状态与文件权限。", file=sys.stderr)
        return 1
    print(json.dumps(report, indent=2, ensure_ascii=False))
    return 0 if args.start or report["status"] == "ok" else 1 if report["status"] == "error" else 2


if __name__ == "__main__":
    raise SystemExit(main())
