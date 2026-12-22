"""Only repo-scoped read operations. Redirects never carry the GitHub credential."""
import hashlib
import json
import re
import urllib.error
import urllib.request
from urllib.parse import urlsplit

REPO = "phlong026/zhongshu-ai-platform-v3"
REPO_ID = 1427968107
OWNER = 247826201
PRODUCTION = 31741320922
PAIR = ".github/workflows/paired-release.yml"
CONTROL = ".github/workflows/cloud-release.yml"


class Block(RuntimeError):
    """Only use fixed, non-sensitive reason codes here."""


def need(condition, reason):
    if not condition:
        raise Block(reason)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def validate_url(url):
    parts = urlsplit(url)
    need(parts.scheme == "https" and parts.hostname and parts.port in (None, 443)
         and parts.username is None and parts.password is None
         and parts.hostname.endswith((".blob.core.windows.net", ".actions.githubusercontent.com",
                                      ".githubusercontent.com")), "untrusted_download")


class GitHub:
    def __init__(self, token):
        self.token = token
        self.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())

    def open(self, path):
        req = urllib.request.Request("https://api.github.com/repos/" + REPO + "/" + path,
                                     headers={"Authorization": "Bearer " + self.token,
                                              "User-Agent": "zhongshu-release-service",
                                              "Accept": "application/vnd.github+json"})
        return self.opener.open(req, timeout=25)

    def get(self, path):
        with self.open(path) as response:
            data = response.read(10 * 1024 * 1024)
        need(len(data) < 10 * 1024 * 1024, "api_response_too_large")
        return json.loads(data)

    def listing(self, path, field):
        # More than one full page of builds for the same commit is exceptional. Do not guess.
        body = self.get(path + ("&" if "?" in path else "?") + "per_page=100")
        need(len(body[field]) == body["total_count"], "incomplete_" + field)
        return body[field]

    def download(self, package, path):
        try:
            with self.open("actions/artifacts/%d/zip" % package["id"]):
                raise Block("unexpected_artifact_response")
        except urllib.error.HTTPError as exc:
            if exc.code != 302:
                raise
            url = exc.headers["Location"]
            exc.close()
        validate_url(url)
        self.copy(url, path, package["size"], package["digest"])

    def copy(self, url, path, limit, digest=None):
        sha = hashlib.sha256()
        length = 0
        with self.opener.open(url, timeout=60) as source, path.open("xb") as out:
            while chunk := source.read(1024 * 1024):
                length += len(chunk)
                need(length <= limit, "oversize_download")
                sha.update(chunk)
                out.write(chunk)
        if digest:
            need(length == limit and sha.hexdigest() == digest, "bad_download_digest")


def heads(api):
    items = [api.get("branches/" + branch) for branch in ("main", "backend-main")]
    need(all(x["protected"] and re.fullmatch("[a-f0-9]{40}", x["commit"]["sha"]) for x in items),
         "branch_not_protected")
    return tuple(x["commit"]["sha"] for x in items)


def trees(api, backend):
    tree = api.get("git/commits/" + backend)["tree"]["sha"]
    sub = tree
    for part in ("平台程序", "admin-ui"):
        info = api.get("git/trees/" + sub)
        need(not info["truncated"], "incomplete_tree")
        sub, = [entry["sha"] for entry in info["tree"] if entry["path"] == part and entry["type"] == "tree"]
    return tree, sub


def candidate(api, frontend, backend, number=None):
    runs = []
    for branch, sha, workflow in (("main", frontend, "frontend-ci"), ("backend-main", backend, "backend-ci")):
        rows = api.listing("actions/runs?event=push&head_sha=" + sha, "workflow_runs")
        trusted = [w for w in rows if w["event"] == "push" and w["head_branch"] == branch
                   and w["head_sha"] == sha and (w.get("head_repository") or {}).get("id") == REPO_ID]
        suite = [w for w in trusted if w["path"] == ".github/workflows/" + workflow + ".yml"]
        need(len(suite) == 1 and suite[0]["status"] == "completed" and suite[0]["conclusion"] == "success",
             workflow + "_not_green")
        runs.extend(w for w in trusted if w["path"] == PAIR and (number is None or w["id"] == number))
    need(runs, "pair_not_found")
    selected = max(runs, key=lambda w: w["id"])
    need(selected["status"] == "completed" and selected["conclusion"] == "success", "pair_not_green")
    items = api.listing("actions/runs/%d/artifacts" % selected["id"], "artifacts")
    found = [item for item in items if item["name"] == "delivery-lite"]
    need(len(found) == 1 and not found[0]["expired"], "expired_or_ambiguous_artifact")
    item = found[0]
    need(re.fullmatch("sha256:[0-9a-f]{64}", item["digest"] or "") and 0 < item["size_in_bytes"] <= 512*1024**2,
         "invalid_artifact")
    return dict(run=selected["id"], attempt=selected["run_attempt"], id=item["id"], size=item["size_in_bytes"],
                digest=item["digest"].split(":")[1], frontend=frontend, backend=backend)


def approved(history):
    # Reviews have no reliable per-review timestamp. Reject duplicate or conflicting decisions.
    reviews = [(entry, env) for entry in history for env in entry["environments"]
               if env.get("name") == "production"]
    if len(reviews) != 1:
        return False
    row, env = reviews[0]
    return env.get("id") == PRODUCTION and row["state"] == "approved" and row["user"]["id"] == OWNER


def request(row, frontend, backend):
    if not (row["head_branch"] == "main" and row["status"] == "completed"
            and row["conclusion"] == "success" and row["run_attempt"] == 1
            and row["head_sha"] == frontend and row["path"] == CONTROL
            and (row.get("head_repository") or {}).get("id") == REPO_ID):
        return None
    fields = row["display_title"].split()
    if not (len(fields) == 5 and fields[0] == "V3" and re.fullmatch("[1-9][0-9]{0,17}", fields[2])):
        return None
    if row["event"] == "workflow_run" and fields[1] == "queue":
        if fields[3:] == ["main", frontend]:
            return "wechat", int(fields[2])
        if fields[3:] == ["backend-main", backend]:
            return "deploy", int(fields[2])
    if (row["event"] == "workflow_dispatch" and row["actor"]["id"] == OWNER
            and row["triggering_actor"]["id"] == OWNER
            and fields[1] in ("preflight", "deploy", "wechat", "combined") and fields[3:] == [frontend, backend]):
        return fields[1], int(fields[2])
    return None
