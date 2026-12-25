"""Bind each approval to the two verified commits. Never execute or extract the package."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import zipfile

# The workflow runs Python in isolated mode and checks out the protected main revision.
sys.path.insert(0, str(Path(__file__).resolve().parent))
import policy

REPO = "phlong026/zhongshu-ai-platform-v3"
SCOPES = {
    "preflight": "只预检，不发布",
    "deploy": "仅部署后端 API 与管理台",
    "wechat": "仅上传微信开发版，不提审、不发布正式版",
    "combined": "部署后端与管理台，验证通过后上传微信开发版",
}


class Superseded(ValueError):
    """The protected branch advanced past a known revision."""


def require_current(branch, revision, head, get):
    if revision == head:
        return
    if not isinstance(revision, str) or not re.fullmatch("[0-9a-f]{40}", revision):
        raise ValueError("提交号不完整")
    comparison = get(f"compare/{revision}...{head}")
    if (comparison["status"] == "ahead" and comparison["base_commit"]["sha"] == revision
            and comparison["merge_base_commit"]["sha"] == revision
            and comparison["commits"][-1]["sha"] == head):
        raise Superseded(f"`{branch}` 已从 `{revision}` 前进到 `{head}`。")
    raise ValueError("无法确认候选提交是当前主线的祖先")


def api(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", "--hostname", "github.com", "repos/" + REPO + "/" + path], timeout=30))


def protected_heads(get):
    heads = {}
    for branch in ("main", "backend-main"):
        info = get("branches/" + branch)
        sha = info["commit"]["sha"]
        if info["protected"] is not True or not re.fullmatch("[0-9a-f]{40}", sha):
            raise ValueError("无法确认受保护主线")
        heads[branch] = sha
    return heads


def unique(pairs):
    record = dict(pairs)
    if len(record) != len(pairs):
        raise ValueError("配对记录存在重复字段")
    return record


def verify_pair(item):
    # GitHub records only the triggering branch. Read the other frozen SHA from
    # the digest-bound evidence, without extracting the ZIP into the workspace.
    size = item["size_in_bytes"]
    if type(item["id"]) is not int or item["id"] <= 0 or not 0 < size <= 512 * 1024**2:
        raise ValueError("制品编号或体积异常")
    path = f"repos/{REPO}/actions/artifacts/{item['id']}/zip"
    with tempfile.TemporaryFile() as file:
        subprocess.run(["gh", "api", "--hostname", "github.com", path], stdout=file,
                       stderr=subprocess.DEVNULL, check=True, timeout=150)
        if file.tell() != size:
            raise ValueError("制品大小与 GitHub 记录不符")
        file.seek(0)
        digest = hashlib.sha256()
        while chunk := file.read(1024**2):
            digest.update(chunk)
        if "sha256:" + digest.hexdigest() != item["digest"]:
            raise ValueError("制品摘要与 GitHub 记录不符")
        with zipfile.ZipFile(file) as bundle:
            pairs = []
            for name in ("manifest.json", "acceptance.json"):
                entries = [i for i in bundle.infolist() if i.filename == name]
                if len(entries) != 1 or entries[0].orig_filename != name or not 0 < entries[0].file_size <= 8 * 1024**2:
                    raise ValueError("配对证据缺失、重复或过大")
                record = json.loads(bundle.read(entries[0]), object_pairs_hook=unique)
                pairs.append({"main": record["frontendCommit"], "backend-main": record["backendCommit"]})
            if pairs[0] != pairs[1]:
                raise ValueError("制品清单与验收记录中的配对版本不一致")
            return pairs[0]


def paired_run(number, get):
    if not re.fullmatch("[1-9][0-9]{0,17}", number):
        raise ValueError("需要有效的构建运行编号")
    run = get("actions/runs/" + number)
    if not (run["id"] == int(number) and run["event"] == "push" and run["status"] == "completed"
            and run["head_repository"]["full_name"] == REPO and run["conclusion"] == "success"
            and run["path"] == ".github/workflows/paired-release.yml"
            and run["head_branch"] in ("main", "backend-main")
            and re.fullmatch("[0-9a-f]{40}", run["head_sha"])):
        raise ValueError("只能使用受保护主线的配对构建")
    return run


def artifact_for(run, heads, get, *, automatic=False):
    data = get(f"actions/runs/{run['id']}/artifacts?per_page=100")
    valid = [a for a in data["artifacts"] if a["name"] == "delivery-lite"]
    if (len(valid) != 1 or data["total_count"] != len(data["artifacts"]) or valid[0]["expired"]
            or not re.fullmatch("sha256:[0-9a-f]{64}", valid[0]["digest"])):
        raise ValueError("构建包缺失、过期、重复或没有摘要")
    tier = push_tier(run, get) if automatic else "manual"
    pair = verify_pair(valid[0])
    if pair[run["head_branch"]] != run["head_sha"]:
        raise ValueError("制品与触发构建的提交不一致")
    if pair != heads:
        if not automatic:
            raise ValueError("制品中的前后端版本与当前主线不一致")
        other = "backend-main" if run["head_branch"] == "main" else "main"
        require_current(other, pair[other], heads[other], get)
    latest = protected_heads(get)
    if latest != heads:
        if not automatic:
            raise ValueError("验证期间主线已更新")
        for branch in heads:
            require_current(branch, heads[branch], latest[branch], get)
    return valid[0], tier


def verify(number, frontend, backend, get=api):
    heads = protected_heads(get)
    if heads != {"main": frontend, "backend-main": backend}:
        raise ValueError("候选已过期或提交号不完整")
    run = paired_run(number, get)
    if run["head_sha"] != heads[run["head_branch"]]:
        raise ValueError("构建提交与手动申请不一致")
    return artifact_for(run, heads, get)[0]


def verified_push(run, before, files, get):
    branch, sha = run["head_branch"], run["head_sha"]
    if run.get("run_attempt") != 1 or branch not in ("main", "backend-main"):
        return False
    history = get(f"actions/runs?event=push&head_sha={sha}&per_page=100")
    runs = history["workflow_runs"]
    paired = [row for row in runs if row["path"] == run["path"] and row["head_branch"] == branch]
    if (history["total_count"] != len(runs) or len(paired) != 1
            or any(paired[0][k] != run[k] for k in ("id", "head_sha", "event", "run_attempt", "conclusion"))):
        return False
    return policy.verified_files(before, sha, files, get, branch)


def push_tier(run, get):
    branch, sha = run["head_branch"], run["head_sha"]
    files = []
    # Retain the complete change list, including paths after the first application file.
    for page in range(1, 31):
        data = get(f"commits/{sha}?per_page=100&page={page}")
        if data["sha"] != sha or not isinstance(data["files"], list):
            raise ValueError("无法核对本次提交差异")
        files.extend(data["files"])
        if len(data["files"]) < 100:
            break
    else:
        raise ValueError("提交差异超过可核验范围")
    try:
        # workflow_run lacks push.before. Recover it from the latest branch activity.
        recent = get(f"activity?ref={branch}&per_page=2")
        activity = recent[0]
        before = activity["before"]
        if activity["after"] != sha:
            require_current(branch, sha, protected_heads(get)[branch], get)
            raise ValueError("主线活动与构建提交不匹配")
        if (activity["ref"] != "refs/heads/" + branch
                or activity["activity_type"] != "pr_merge"
                or not re.fullmatch("[0-9a-f]{40}", before) or before == sha
                or any(row["after"] == sha for row in recent[1:])):
            raise ValueError("无法确认最近一次主线更新来自 PR 合并")
        parents = [parent["sha"] for parent in data["parents"]]
        if parents != [before]:
            if len(parents) != 2 or parents[0] != before:
                raise ValueError("合并提交的父版本不匹配")
            # A regular merge commit has two parents. Compare the whole PR against
            # the previous branch tip, not just the last commit on the topic branch.
            comparison = get(f"compare/{before}...{sha}")
            files = comparison["files"]
            if (comparison["status"] != "ahead" or len(files) >= 300
                    or comparison["base_commit"]["sha"] != before
                    or comparison["merge_base_commit"]["sha"] != before
                    or comparison["commits"][-1]["sha"] != sha):
                raise ValueError("无法核对完整的合并差异")
        if not files or not verified_push(run, before, files, get):
            raise ValueError("无法确认首次配对来源或完整文件树")
        if branch == "backend-main":
            tier = policy.backend_release(files)
            if tier == "manual":
                return "schema"
            if tier not in ("auto", "none"):
                raise ValueError("数据库风险判定证据不足")
    except (KeyError, IndexError, TypeError, AttributeError) as exc:
        raise ValueError("自动发布来源证据缺失或格式异常") from exc
    # A docs-only merge can still carry a previously unpublished application change.
    return "auto"


def automatic(number, branch, sha, trusted_main, get=api):
    heads = protected_heads(get)
    run = paired_run(number, get)
    if (branch, sha) != (run["head_branch"], run["head_sha"]) or run.get("run_attempt") != 1:
        raise ValueError("触发事件与首次配对构建不匹配")
    require_current(branch, sha, heads[branch], get)
    require_current("main", trusted_main, heads["main"], get)
    artifact, tier = artifact_for(run, heads, get, automatic=True)
    return "combined", heads["main"], heads["backend-main"], artifact, tier


def report(summary, number, mode, frontend, backend, artifact, tier):
    print("## 发布候选\n", file=summary)
    scope = SCOPES[mode]
    if tier == "auto":
        scope = "按累计差异发布，微信开发版不提审、不发布正式版"
    elif tier == "schema":
        scope = "数据库变更需人工确认。核实迁移条件后按需部署后端，微信有变更时再上传开发版，不自动迁移或提审"
    print(f"- MODE {mode} · {scope}", file=summary)
    print(f"- PAIR_RUN [{number}](https://github.com/{REPO}/actions/runs/{number})", file=summary)
    print(f"- FRONTEND {frontend}\n- BACKEND {backend}", file=summary)
    print("- Artifact", artifact["id"], artifact["digest"], file=summary)
    print("\n已核对受保护主线、工件摘要及包内两份配对记录。云端仍会复核来源、审批及生产状态，执行结果以服务器回执为准。", file=summary)
    if tier == "auto":
        print("\n双主线自动发布申请（auto-release）。云端按线上部署和上次微信成功回执核对累计差异，"
              "按需部署 API 和管理台、上传微信开发版。体验版选择、提审和正式发布由管理员手动操作。", file=summary)
    elif mode != "preflight":
        print("\n请仓库所有者核对版本后点击 Review deployments，勾选 production，再点击 Approve and deploy。", file=summary)


def main(env, get=api):
    number = env["PAIR_RUN"]
    if env["GITHUB_EVENT_NAME"] == "workflow_run":
        try:
            candidate = automatic(number, env["SOURCE_BRANCH"], env["SOURCE_SHA"], env["GITHUB_SHA"], get)
        except Superseded as reason:
            with open(env["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
                print(f"## 已跳过过期的自动发布申请\n\n配对构建 {number}。{reason}\n\n"
                      "本次不打包、不审批、不授权发布。请查看最新主线的配对申请。", file=summary)
            with open(env["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
                print("auto_release=false\napprove=false\nwechat_source=false", file=output)
            return
    elif env["GITHUB_EVENT_NAME"] == "workflow_dispatch":
        frontend, backend = env["FRONTEND"], env["BACKEND"]
        if frontend != env["GITHUB_SHA"]:
            raise ValueError("本次检出版本与申请的前端提交不一致")
        candidate = env["MODE"], frontend, backend, verify(number, frontend, backend, get), "manual"
    else:
        raise ValueError("不支持的事件")
    with open(env["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary, \
            open(env["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        mode, frontend, backend, artifact, tier = candidate
        if env.get("GITHUB_RUN_ATTEMPT", "1") != "1":
            print("云端不接受重跑的申请。请核对上一轮执行结果后，用 Run workflow 在 main 重新申请。", file=summary)
            print("approve=false", file=output)
            return
        report(summary, number, mode, frontend, backend, artifact, tier)
        # Creating a source artifact never grants permission to upload it.
        if mode in ("wechat", "combined"):
            print("wechat_source=true", file=output)
        if tier == "auto":
            print("auto_release=true", file=output)
        print("approve=false" if mode == "preflight" or tier == "auto" else "approve=true", file=output)


if __name__ == "__main__":
    main(os.environ)
