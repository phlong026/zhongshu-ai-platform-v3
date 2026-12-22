"""Bind each approval to the two verified commits. Never execute or extract the package."""
import hashlib
import json
import os
import re
import subprocess
import tempfile
import zipfile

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
    if source is not None and not has_application_change(source, heads[source], get):
        return None
    verify_pair(valid[0], heads)
    if protected_heads(get) != heads:
        raise ValueError("验证期间主线已更新")
    return valid[0]


def verify(number, frontend, backend, get=api):
    heads = protected_heads(get)
    if heads != {"main": frontend, "backend-main": backend}:
        raise ValueError("候选已过期或提交号不完整")
    return artifact_for(number, heads, get)


def application_path(branch, path):
    if path.lower().endswith((".md", ".rst", ".adoc")):
        return False
    if {"docs", ".github", "script", "scripts", "deploy", "test", "tests"} & set(path.split("/")):
        return False
    if branch == "main":
        return path == "project.config.json" or path.startswith("miniprogram/")
    if branch != "backend-main" or not path.startswith("平台程序/"):
        return False
    relative = path.removeprefix("平台程序/")
    if relative.startswith("admin-ui/"):
        ui = relative.removeprefix("admin-ui/")
        return ui.startswith(("src/", "public/", "build/", "vendor/", "types/")) or ui in {
            "index.html", "package.json", "pnpm-lock.yaml", "pnpm-workspace.yaml",
            "postcss.config.js", "vite.config.ts", "uno.config.ts", "tsconfig.json",
        }
    return relative == "pom.xml" or (
        relative.startswith(("yudao-", "platform/", "domains/", "design-capability-api/"))
        and ("/src/main/" in relative or relative.endswith("/pom.xml")))


def has_application_change(branch, sha, get):
    # GitHub's commit endpoint limits the diff to 3,000 files. Never assume a truncated diff is empty.
    for page in range(1, 31):
        data = get(f"commits/{sha}?per_page=100&page={page}")
        if data["sha"] != sha or not isinstance(data["files"], list):
            raise ValueError("无法核对本次提交差异")
        for change in data["files"]:
            if (application_path(branch, change["filename"])
                    or application_path(branch, change.get("previous_filename", ""))):
                return True
        if len(data["files"]) < 100:
            return False
    raise ValueError("变更文件过多，无法确认完整差异，请人工核对")


def automatic(number, branch, sha, trusted_main, get=api):
    heads = protected_heads(get)
    if branch not in heads or heads[branch] != sha or heads["main"] != trusted_main:
        raise ValueError("触发版本或控制工作流已过期")
    artifact = artifact_for(number, heads, get, source=branch)
    if artifact is None:
        return None
    mode = "wechat" if branch == "main" else "deploy"
    return mode, heads["main"], heads["backend-main"], artifact


def report(summary, number, mode, frontend, backend, artifact):
    print("## 发布候选\n", file=summary)
    print(f"- MODE {mode} · {SCOPES[mode]}", file=summary)
    print(f"- PAIR_RUN [{number}](https://github.com/{REPO}/actions/runs/{number})", file=summary)
    print(f"- FRONTEND {frontend}\n- BACKEND {backend}", file=summary)
    print("- Artifact", artifact["id"], artifact["digest"], file=summary)
    print("\n已核对受保护主线、工件摘要及包内两份配对记录。云端仍会复核来源、审批及生产状态，执行结果以服务器回执为准。", file=summary)


def main(env, get=api):
    number = env["PAIR_RUN"]
    if env["GITHUB_EVENT_NAME"] == "workflow_run":
        candidate = automatic(number, env["SOURCE_BRANCH"], env["SOURCE_SHA"], env["GITHUB_SHA"], get)
    elif env["GITHUB_EVENT_NAME"] == "workflow_dispatch":
        frontend, backend = env["FRONTEND"], env["BACKEND"]
        candidate = env["MODE"], frontend, backend, verify(number, frontend, backend, get)
    else:
        raise ValueError("不支持的事件")
    with open(env["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary, \
            open(env["GITHUB_OUTPUT"], "a", encoding="utf-8") as output:
        if candidate is None:
            print("无应用变更，已跳过生产发布", file=summary)
            print("approve=false", file=output)
            return
        report(summary, number, *candidate)
        mode = candidate[0]
        if env["GITHUB_EVENT_NAME"] == "workflow_run":
            print(f"label=production · {SCOPES[mode]} · 构建 {number}", file=output)
        print("approve=false" if mode == "preflight" else "approve=true", file=output)


if __name__ == "__main__":
    main(os.environ)
