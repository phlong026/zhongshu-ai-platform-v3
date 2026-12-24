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


def verify_pair(item, heads):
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
            for name in ("manifest.json", "acceptance.json"):
                entries = [i for i in bundle.infolist() if i.filename == name]
                if len(entries) != 1 or entries[0].orig_filename != name or not 0 < entries[0].file_size <= 8 * 1024**2:
                    raise ValueError("配对证据缺失、重复或过大")
                record = json.loads(bundle.read(entries[0]), object_pairs_hook=unique)
                if (record["frontendCommit"], record["backendCommit"]) != (heads["main"], heads["backend-main"]):
                    raise ValueError("制品中的前后端版本与当前主线不一致")


def artifact_for(number, heads, get, source=None):
    if not re.fullmatch("[1-9][0-9]{0,17}", number):
        raise ValueError("需要有效的构建运行编号")
    path = "actions/runs/" + number
    run = get(path)
    if not (run["id"] == int(number) and run["event"] == "push" and run["status"] == "completed"
            and run["head_repository"]["full_name"] == REPO and run["conclusion"] == "success"
            and run["path"] == ".github/workflows/paired-release.yml"
            and (source is None or run["head_branch"] == source)
            and run["head_branch"] in heads and run["head_sha"] == heads[run["head_branch"]]):
        raise ValueError("只能使用受保护主线的配对构建")
    data = get(path + "/artifacts?per_page=100")
    valid = [a for a in data["artifacts"] if a["name"] == "delivery-lite"]
    if (len(valid) != 1 or data["total_count"] != len(data["artifacts"]) or valid[0]["expired"]
            or not re.fullmatch("sha256:[0-9a-f]{64}", valid[0]["digest"])):
        raise ValueError("构建包缺失、过期、重复或没有摘要")
    tier = push_tier(run, get) if source else "manual"
    if tier == "none":
        return None
    verify_pair(valid[0], heads)
    if protected_heads(get) != heads:
        raise ValueError("验证期间主线已更新")
    return valid[0], tier


def verify(number, frontend, backend, get=api):
    heads = protected_heads(get)
    if heads != {"main": frontend, "backend-main": backend}:
        raise ValueError("候选已过期或提交号不完整")
    return artifact_for(number, heads, get)[0]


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
        return "manual"
    try:
        # workflow_run lacks push.before. Recover it from the latest branch activity.
        recent = get(f"activity?ref={branch}&per_page=2")
        activity = recent[0]
        before = activity["before"]
        if (activity["ref"] != "refs/heads/" + branch or activity["after"] != sha
                or activity["activity_type"] not in ("pr_merge", "push")
                or not re.fullmatch("[0-9a-f]{40}", before) or before == sha
                or any(row["after"] == sha for row in recent[1:])):
            return "manual"
        parents = [parent["sha"] for parent in data["parents"]]
        direct = parents == [before]
        if not direct:
            # A regular merge commit has two parents. Compare the whole PR against
            # the previous branch tip, not just the last commit on the topic branch.
            comparison = get(f"compare/{before}...{sha}")
            files = comparison["files"]
            if (comparison["status"] != "ahead" or len(files) >= 300
                    or comparison["base_commit"]["sha"] != before
                    or comparison["merge_base_commit"]["sha"] != before
                    or comparison["commits"][-1]["sha"] != sha):
                return "manual"
            direct = activity["activity_type"] == "pr_merge" and len(parents) == 2 and parents[0] == before
        if not files:
            return "manual"
        if branch == "backend-main":
            tier = policy.backend_release(files)
            if tier != "auto":
                return tier
            if activity["activity_type"] != "pr_merge":
                return "manual"
        elif not any(policy.application_path(branch, f["filename"])
                     or policy.application_path(branch, f.get("previous_filename", "")) for f in files):
            return "none"
        if direct and verified_push(run, before, files, get):
            return "auto"
    except (KeyError, IndexError, TypeError, AttributeError, ValueError, OSError, subprocess.SubprocessError) as exc:
        # Optional evidence can deny automation, never bypass approval or ZIP verification.
        print(f"自动发布证据不足，转人工审批（{type(exc).__name__}）。", file=sys.stderr)
    return "manual"


def automatic(number, branch, sha, trusted_main, get=api):
    heads = protected_heads(get)
    if branch not in heads or heads[branch] != sha or heads["main"] != trusted_main:
        raise ValueError("触发版本或控制工作流已过期")
    selection = artifact_for(number, heads, get, source=branch)
    if selection is None:
        return None
    mode = "wechat" if branch == "main" else "deploy"
    return mode, heads["main"], heads["backend-main"], *selection


def report(summary, number, mode, frontend, backend, artifact, tier):
    print("## 发布候选\n", file=summary)
    print(f"- MODE {mode} · {SCOPES[mode]}", file=summary)
    print(f"- PAIR_RUN [{number}](https://github.com/{REPO}/actions/runs/{number})", file=summary)
    print(f"- FRONTEND {frontend}\n- BACKEND {backend}", file=summary)
    print("- Artifact", artifact["id"], artifact["digest"], file=summary)
    print("\n已核对受保护主线、工件摘要及包内两份配对记录。云端仍会复核来源、审批及生产状态，执行结果以服务器回执为准。", file=summary)
    if tier == "auto" and mode == "wechat":
        print("\n小程序开发版自动上传申请（auto-wechat）。云端复核配对与线上后端兼容性后上传。"
              "请核对云端上传回执和微信公众平台的开发版本。体验版选择、提审和正式发布由管理员手动操作。", file=summary)
    elif tier == "auto":
        print("\n后端 PR 自动部署申请（auto-deploy）。云端复核双主线 CI、累计差异和迁移资源后增量部署。"
              "涉及数据库结构变更时须人工核对并单独安排迁移。其他需补批的情况，仓库所有者请从 Run workflow 选择 main 和上方 MODE，用最新配对编号与完整提交号重新申请。"
              "打开该次运行，点击 Review deployments，勾选 production 并确认 Approve and deploy。", file=summary)
    elif mode != "preflight":
        print("\n请仓库所有者核对版本后点击 Review deployments，勾选 production，再点击 Approve and deploy。", file=summary)


def main(env, get=api):
    number = env["PAIR_RUN"]
    if env["GITHUB_EVENT_NAME"] == "workflow_run":
        candidate = automatic(number, env["SOURCE_BRANCH"], env["SOURCE_SHA"], env["GITHUB_SHA"], get)
    elif env["GITHUB_EVENT_NAME"] == "workflow_dispatch":
        frontend, backend = env["FRONTEND"], env["BACKEND"]
        if frontend != env["GITHUB_SHA"]:
            raise ValueError("本次检出版本与申请的前端提交不一致")
        candidate = env["MODE"], frontend, backend, verify(number, frontend, backend, get), "manual"
    else:
        raise ValueError("不支持的事件")
    with open(env["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary, \
            open(env["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        if candidate is None:
            print("无应用变更，已跳过生产发布", file=summary)
            print("approve=false", file=output)
            return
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
            print("auto_wechat=true" if mode == "wechat" else "auto_deploy=true", file=output)
        print("approve=false" if mode == "preflight" or tier == "auto" else "approve=true", file=output)


if __name__ == "__main__":
    main(os.environ)
