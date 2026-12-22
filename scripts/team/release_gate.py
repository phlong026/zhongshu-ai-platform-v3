"""Check mainline identity before asking for deployment approval. No production access."""
import json
import os
import re
import subprocess

REPO = "phlong026/zhongshu-ai-platform-v3"


def api(path):
    return json.loads(subprocess.check_output(
        ["gh", "api", "--hostname", "github.com", "repos/" + REPO + "/" + path], timeout=30))


def verify(number, frontend, backend, get=api):
    if not re.fullmatch("[1-9][0-9]{0,17}", number) or not all(
            re.fullmatch("[0-9a-f]{40}", sha) for sha in (frontend, backend)):
        raise ValueError("需要构建运行编号和两个完整提交号")
    heads = {"main": frontend, "backend-main": backend}
    for branch, sha in heads.items():
        info = get("branches/" + branch)
        if not info["protected"] or info["commit"]["sha"] != sha:
            raise ValueError("候选已过期或主线缺少保护")
    path = "actions/runs/" + number
    run = get(path)
    if not (run["id"] == int(number) and run["event"] == "push" and run["status"] == "completed"
            and run["head_repository"]["full_name"] == REPO and run["conclusion"] == "success"
            and run["path"] == ".github/workflows/paired-release.yml"
            and run["head_branch"] in heads and run["head_sha"] == heads[run["head_branch"]]):
        raise ValueError("只能使用受保护主线的配对构建")
    data = get(path + "/artifacts?per_page=100")
    valid = [a for a in data["artifacts"] if a["name"] == "delivery-lite"]
    if (len(valid) != 1 or data["total_count"] != len(data["artifacts"]) or valid[0]["expired"]
            or not re.fullmatch("sha256:[0-9a-f]{64}", valid[0]["digest"])):
        raise ValueError("构建包缺失、过期、重复或没有摘要")
    return valid[0]


if __name__ == "__main__":
    artifact = verify(os.environ["PAIR_RUN"], os.environ["FRONTEND"], os.environ["BACKEND"])
    with open(os.environ["GITHUB_STEP_SUMMARY"], "a", encoding="utf-8") as summary:
        print("## 发布候选\n", file=summary)
        for field in ("MODE", "PAIR_RUN", "FRONTEND", "BACKEND"):
            print(f"- {field} {os.environ[field]}", file=summary)
        print("- Artifact", artifact["id"], artifact["digest"], file=summary)
        print("\n这里只核对构建来源。云端还会校验实际版本、验收记录及生产状态，执行结果以服务器回执为准。", file=summary)
