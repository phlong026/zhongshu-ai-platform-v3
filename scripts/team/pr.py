"""Submit a clean, committed V3 worktree. No network or writes without --submit."""

import argparse
import json
import os
from pathlib import Path
import re
import subprocess
import sys
from typing import NamedTuple
from urllib.parse import urlencode
from urllib.request import getproxies

# Also support running this trusted copy with python3 -I from the backend worktree.
sys.path.insert(0, str(Path(__file__).resolve().parent))
from policy import classify


REPO = "phlong026/zhongshu-ai-platform-v3"
HOST_REPO = "github.com/" + REPO
ORIGINS = {prefix + REPO + suffix for prefix in (
    "https://github.com/", "git@github.com:", "ssh://git@github.com/"
) for suffix in ("", ".git")}
CHECKS = {
    "main": {"Mini program checks", "resolve-pair", "verify-pair / rehearse"},
    "backend-main": {"Finance and content tests (PostgreSQL)", "Design domain tests (Testcontainers)",
                     "Release regressions (PostgreSQL and Redis)", "File-backed browser upload", "rehearse"},
}


class Task(NamedTuple):
    base: str
    branch: str
    head: str
    start: str
    risk: str
    marker: str


def require(ok, message):
    if not ok:
        raise RuntimeError(message)


def run(*args):
    env = dict(os.environ, GIT_NO_REPLACE_OBJECTS="1", GIT_TERMINAL_PROMPT="0",
               GH_PROMPT_DISABLED="1", GH_HOST="github.com")
    # Hooks and other launchers may pass the paths of a different worktree.
    for key in ("GIT_DIR", "GIT_COMMON_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_NAMESPACE",
                "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG_PARAMETERS",
                "GIT_CONFIG_COUNT"):
        env.pop(key, None)
    action = " ".join(args[:2])
    try:
        result = subprocess.run(args, stdin=subprocess.DEVNULL, capture_output=True, env=env, timeout=90)
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"{action} 超时。请先核对远端状态，再重试") from None
    require(result.returncode == 0, f"{action} 失败（退出码 {result.returncode}），请核对权限、网络和分支")
    return result.stdout.decode().rstrip("\n")


def inspect(base, pair):
    for flags in ([], ["--push"]):
        require(run("git", "remote", "get-url", "--all", *flags, "origin") in ORIGINS,
                "origin 必须只有一个指向众墅之家 V3 的拉取地址和推送地址")
    branch = run("git", "symbolic-ref", "--short", "HEAD")
    require(branch.startswith(("fix/", "feat/")), "只接受 feat/ 或 fix/ 独立任务分支")
    gitdir = Path(run("git", "rev-parse", "--absolute-git-dir"))
    for name in ("MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-apply", "rebase-merge",
                 "sequencer", "BISECT_LOG", "index.lock", "HEAD.lock", "MERGE_AUTOSTASH",
                 "REBASE_HEAD", "BISECT_START", "AUTO_MERGE"):
        require(not (gitdir / name).exists(), f"工作区有进行中的 Git 操作（{name}）")
    require(not run("git", "--no-optional-locks", "status", "--porcelain", "-uall", "--ignore-submodules=none"),
            "请先处理工作区改动及未跟踪文件")
    head = run("git", "rev-parse", "HEAD")
    start = run("git", "rev-parse", "--verify", "refs/remotes/origin/" + base)
    require(run("git", "merge-base", start, head) == start, f"需要先同步并合入最新 origin/{base}")
    require(not run("git", "rev-list", "--max-parents=0", start + ".." + head), "分支混入其他历史")
    raw = run("git", "diff", "--raw", "-z", "--no-renames", "--no-relative", "--no-ext-diff",
              "--no-textconv", "--ignore-submodules=none", start, head, "--")
    require(raw, "与目标主线没有差异")
    # Disable rename detection to classify removed paths too. Links and mode changes require review.
    fields = raw.removesuffix("\x00").split("\x00")
    require(len(fields) % 2 == 0, "无法解析 Git 差异")
    risk = classify(base, fields[1::2])
    if any(not meta.startswith((":100644 100644 ", ":000000 100644 ")) for meta in fields[::2]):
        risk = "manual"
    marker = ""
    if pair is not None:
        require(re.fullmatch("[0-9a-f]{40}", pair), "配对提交须为 40 位小写 SHA")
        other, label = ("backend-main", "Backend") if base == "main" else ("main", "Frontend")
        run("git", "merge-base", "refs/remotes/origin/" + other, pair)
        marker = f"Paired-{label}-SHA: {pair}"
    return Task(base, branch, head, start, risk, marker)


def get(path):
    return json.loads(run("gh", "api", "--hostname", "github.com", "--method", "GET", path))


def repo(path):
    return get("repos/" + REPO + path)


def check_auto(task, info, branch):
    permissions = info["permissions"]
    require(permissions.get("maintain") or permissions.get("admin"), "自动合并仅限本仓库维护者")
    require(info.get("allow_auto_merge") and info.get("allow_merge_commit"), "仓库未开启自动合并或合并提交")
    require(branch.get("protected"), "主线未受保护")
    rules = repo("/branches/" + task.base + "/protection")
    checks = rules.get("required_status_checks") or {}
    trusted = {item["context"] for item in checks.get("checks", []) if item.get("app_id") == 15368}
    require(checks.get("strict") and CHECKS[task.base] <= trusted, "缺少严格的 GitHub Actions 必检项")
    require(isinstance(rules.get("required_pull_request_reviews"), dict)
            and rules.get("enforce_admins", {}).get("enabled") is True
            and rules.get("allow_force_pushes", {}).get("enabled") is False
            and rules.get("allow_deletions", {}).get("enabled") is False,
            "主线需要强制 PR、约束管理员并禁止强推和删除")
    if task.marker:
        other = "backend-main" if task.base == "main" else "main"
        require(repo("/branches/" + other)["commit"]["sha"] == task.marker.split()[-1],
                "自动合并仅接受对侧主线当前版本。联合开发请移除 --auto 走人工审查")


def existing(task, login):
    query = urlencode({"state": "open", "head": REPO.split("/")[0] + ":" + task.branch, "per_page": 2})
    matches = repo("/pulls?" + query)
    require(len(matches) <= 1, "同一分支存在多个 PR，请人工核对")
    if not matches:
        return None
    pull = repo("/pulls/" + str(matches[0]["number"]))
    require(pull["state"] == "open" and not pull["draft"] and pull["user"]["login"] == login,
            "仅接受当前用户的开放非草稿 PR")
    for side, ref in (("base", task.base), ("head", task.branch)):
        obj = pull[side]
        require(obj["ref"] == ref and (obj["repo"] or {}).get("full_name") == REPO,
                "PR 来源仓库、任务分支或目标主线不匹配")
    require(pull["base"]["sha"] == task.start, "PR 目标主线已更新，请先同步")
    lines = [line.strip() for line in (pull["body"] or "").splitlines()
             if "paired-backend-sha" in line.lower() or "paired-frontend-sha" in line.lower()]
    require(lines == ([task.marker] if task.marker else []), "PR 配对标记与 --paired-sha 不一致")
    if pull.get("auto_merge"):
        require(pull["head"]["sha"] == task.head and task.risk == "auto",
                "该 PR 已开启自动合并，请先在 GitHub 取消自动合并再更新")
    return pull


def submit(task, options):
    info = repo("")
    require(info["full_name"] == REPO and info["permissions"].get("push"), "请核对目标仓库与写权限")
    login = get("user")["login"]
    branch = repo("/branches/" + task.base)
    require(branch["commit"]["sha"] == task.start, "远端主线已更新，请先获取最新主线")
    auto = options.auto and task.risk == "auto"
    if auto:
        check_auto(task, info, branch)
    pull = existing(task, login)
    if not pull or pull["head"]["sha"] != task.head:
        proxy = getproxies().get("https", "")
        flags = ["-c", "http.proxy=" + proxy] if re.fullmatch(r"https?://127\.0\.0\.1:[0-9]+/?", proxy) else []
        run("git", *flags, "push", "--no-follow-tags", "--recurse-submodules=no",
            "origin", task.head + ":refs/heads/" + task.branch)
        if not pull:
            title = options.title or run("git", "log", "-1", "--format=%s", task.head)
            body = (options.body or f"提交 {task.head}，目标分支 {task.base}。") + "\n\n" + task.marker
            run("gh", "pr", "create", "--repo", HOST_REPO, "--base", task.base,
                "--head", task.branch, "--title", title, "--body", body, "--no-maintainer-edit")
        pull = existing(task, login)
    require(pull and pull["head"]["sha"] == task.head, "未确认 PR 的实际提交，请核对后重试")
    number = str(pull["number"])
    print(f"https://{HOST_REPO}/pull/{number}")
    if pull.get("auto_merge"):
        print("该 PR 已开启自动合并，无需重复申请")
    elif auto:
        require(pull.get("mergeable") is not False and pull.get("mergeable_state") not in
                {"dirty", "behind", "unstable", "draft"}, "存在冲突、失败检查或过期基线，请先处理")
        run("gh", "pr", "merge", number, "--repo", HOST_REPO, "--auto", "--merge",
            "--match-head-commit", task.head)
        print("已提交合并请求，实际合并及部署状态请查看 GitHub")
    else:
        print("PR 等待人工审查，未申请自动合并")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--base", choices=CHECKS, required=True)
    parser.add_argument("--paired-sha")
    parser.add_argument("--title")
    parser.add_argument("--body")
    parser.add_argument("--submit", action="store_true", help="推送任务提交并创建或复用 PR")
    parser.add_argument("--auto", action="store_true", help="仅低风险变更申请自动合并")
    options = parser.parse_args(argv)
    try:
        require(not re.search("Paired-(Backend|Frontend)-SHA", options.body or "", re.I),
                "配对标记请使用 --paired-sha")
        task = inspect(options.base, options.paired_sha)
        print(f"{task.branch} ({task.head}) → {task.base}，分类 {task.risk}")
        if options.submit:
            submit(task, options)
        else:
            print("仅本地预检，没有推送或修改 PR")
    except (RuntimeError, OSError) as exc:
        print(f"操作已停止。{exc}", file=sys.stderr)
        return 1
    except (KeyError, TypeError, ValueError) as exc:
        print(f"操作已停止。命令返回数据异常（{type(exc).__name__}）", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
