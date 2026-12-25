"""Only repo-scoped read operations. Redirects never carry the GitHub credential."""
from concurrent.futures import ThreadPoolExecutor
import gzip
import hashlib
from http.client import IncompleteRead
import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
from urllib.parse import urlsplit

CHUNK = 512 * 1024
REPO = "phlong026/zhongshu-ai-platform-v3"
REPO_ID = 1427968107
OWNER = 247826201
PRODUCTION = 31741320922
PAIR = ".github/workflows/paired-release.yml"
CONTROL = ".github/workflows/cloud-release.yml"


class Block(RuntimeError):
    """Only use fixed, non-sensitive reason codes here."""


class WaitingForCI(RuntimeError):
    """A verified run has not reached a conclusion yet."""

    def __init__(self, workflow, run):
        super().__init__(workflow + "_pending")
        self.run_id = run["id"]
        self.status = run["status"]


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

    def open(self, path, *, raw=False):
        req = urllib.request.Request("https://api.github.com/repos/" + REPO + "/" + path,
                                     headers={"Authorization": "Bearer " + self.token,
                                              "User-Agent": "zhongshu-release-service",
                                              "Accept-Encoding": "identity" if raw else "gzip",
                                              "Accept": "application/vnd.github.raw+json" if raw
                                                        else "application/vnd.github+json"})
        return self.opener.open(req, timeout=25)

    def get(self, path):
        limit = 10 * 1024 * 1024
        for attempt in range(3):
            try:
                with self.open(path) as response:
                    encoding = response.headers.get("Content-Encoding", "identity")
                    need(encoding in ("gzip", "identity"), "unexpected_api_encoding")
                    if encoding == "gzip":
                        with gzip.GzipFile(fileobj=response) as stream:
                            data = stream.read(limit)
                    else:
                        data = response.read(limit)
                need(len(data) < limit, "api_response_too_large")
                return json.loads(data)
            except (IncompleteRead, EOFError, ConnectionError, TimeoutError):
                if attempt == 2:
                    raise
                time.sleep(2 ** attempt)

    def listing(self, path, field):
        # More than one full page of builds for the same commit is exceptional. Do not guess.
        body = self.get(path + ("&" if "?" in path else "?") + "per_page=100")
        need(len(body[field]) == body["total_count"], "incomplete_" + field)
        return body[field]

    def location(self, artifact):
        try:
            with self.open("actions/artifacts/%d/zip" % artifact):
                raise Block("unexpected_artifact_response")
        except urllib.error.HTTPError as exc:
            if exc.code != 302:
                raise
            url = exc.headers["Location"]
            exc.close()
        validate_url(url)
        return url

    def fetch_ranges(self, package, stream, spans):
        """Fill disjoint half-open ranges. The caller must verify the assembled artifact."""
        size = package["size"]
        stream.flush()
        need(type(size) is int and 0 < size == os.fstat(stream.fileno()).st_size, "invalid_artifact_target")
        parts = []
        previous = 0
        for span in spans:
            need(isinstance(span, (tuple, list)) and len(span) == 2, "invalid_artifact_span")
            start, stop = span
            need(type(start) is int and type(stop) is int and previous <= start < stop <= size,
                 "invalid_artifact_span")
            parts.extend((pos, min(pos + CHUNK, stop)) for pos in range(start, stop, CHUNK))
            previous = stop

        # Short-lived read URLs are never persisted or sent with a GitHub header.
        lock = threading.Lock()
        url, expires = None, 0
        deadline = time.monotonic() + 60 * 60
        stopped = threading.Event()

        def read_part(part):
            nonlocal url, expires
            if stopped.is_set():
                return 0
            start, stop = part
            end = stop - 1  # HTTP byte ranges include the final offset.
            length = stop - start
            for attempt in range(3):
                need(time.monotonic() < deadline, "transfer_deadline")
                with lock:
                    if time.monotonic() >= expires:
                        url = self.location(package["id"])
                        expires = time.monotonic() + 40
                    active = url
                request = urllib.request.Request(active, headers={"Range": f"bytes={start}-{end}"})
                try:
                    with self.opener.open(request, timeout=45) as response:
                        need(response.status == 206 and response.headers.get("Content-Range")
                             == f"bytes {start}-{end}/{size}", "unexpected_artifact_range")
                        data = response.read(length + 1)
                        if len(data) != length:
                            raise IncompleteRead(b"")
                    break
                except urllib.error.HTTPError as exc:
                    exc.close()
                    if exc.code not in (403, 408, 500, 502, 503, 504) or attempt == 2:
                        raise
                    if exc.code == 403:
                        with lock:
                            if active == url:
                                expires = 0
                except (IncompleteRead, ConnectionError, TimeoutError, urllib.error.URLError):
                    if attempt == 2:
                        raise
                time.sleep(2 ** attempt)
            need(os.pwrite(stream.fileno(), data, start) == length, "short_artifact_write")
            return length

        with ThreadPoolExecutor(max_workers=8) as workers:
            try:
                return sum(workers.map(read_part, parts))
            finally:
                stopped.set()

    def download(self, package, path):
        size = package["size"]
        with path.open("xb") as stream:
            stream.truncate(size)
            self.fetch_ranges(package, stream, [(0, size)])
        sha = hashlib.sha256()
        with path.open("rb") as stream:
            while chunk := stream.read(1024 * 1024):
                sha.update(chunk)
        need(path.stat().st_size == size and sha.hexdigest() == package["digest"], "bad_download_digest")

    def blob(self, sha, size):
        """Read a single regular file from the frozen tree, with no redirects."""
        need(isinstance(sha, str) and re.fullmatch("[0-9a-f]{40}", sha)
             and type(size) is int and 0 <= size <= 16 * 1024**2, "invalid_wechat_blob")
        for attempt in range(3):
            try:
                with self.open("git/blobs/" + sha, raw=True) as response:
                    need(response.status == 200 and response.headers.get("Content-Encoding", "identity") == "identity",
                         "unexpected_wechat_blob")
                    data = response.read(size + 1)
                    need(len(data) == size, "invalid_wechat_blob_size")
                    return data
            except urllib.error.HTTPError as exc:
                exc.close()
                if exc.code not in (408, 500, 502, 503, 504) or attempt == 2:
                    raise
            except (IncompleteRead, ConnectionError, TimeoutError, urllib.error.URLError):
                if attempt == 2:
                    raise
            time.sleep(2 ** attempt)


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


def delivery_artifact(items, run, name, limit):
    found = [item for item in items if item["name"] == name]
    need(len(found) == 1 and found[0].get("expired") is False, "expired_or_ambiguous_artifact")
    item = found[0]
    source = item.get("workflow_run")
    digest = item.get("digest")
    need(isinstance(source, dict) and type(source.get("id")) is int and source["id"] == run["id"]
         and source.get("head_sha") == run["head_sha"]
         and type(item.get("id")) is int and item["id"] > 0
         and type(item.get("size_in_bytes")) is int and 0 < item["size_in_bytes"] <= limit
         and isinstance(digest, str) and re.fullmatch("sha256:[0-9a-f]{64}", digest), "invalid_artifact")
    return {"id": item["id"], "size": item["size_in_bytes"], "digest": digest[7:]}


def candidate(api, frontend, backend, number=None):
    runs = []
    checks = []
    for branch, sha, workflow in (("main", frontend, "frontend-ci"), ("backend-main", backend, "backend-ci")):
        rows = api.listing("actions/runs?event=push&head_sha=" + sha, "workflow_runs")
        trusted = [w for w in rows if w["event"] == "push" and w["head_branch"] == branch
                   and w["head_sha"] == sha and (w.get("head_repository") or {}).get("id") == REPO_ID]
        suite = [w for w in trusted if w["path"] == ".github/workflows/" + workflow + ".yml"]
        need(len(suite) == 1, workflow + "_not_green")
        checks.append((workflow, suite[0]))
        runs.extend(w for w in trusted if w["path"] == PAIR and (number is None or w["id"] == number))
    need(runs, "pair_not_found")
    selected = max(runs, key=lambda w: w["id"])
    checks.append(("pair", selected))
    # A running check must not hide a failure on the other branch or the selected pair.
    pending = []
    for workflow, run in checks:
        if (run["status"] in ("requested", "queued", "pending", "waiting", "in_progress")
                and run["conclusion"] is None):
            need(type(run["id"]) is int and run["id"] > 0, workflow + "_not_green")
            pending.append((workflow, run))
        else:
            need(run["status"] == "completed" and run["conclusion"] == "success", workflow + "_not_green")
    if pending:
        raise WaitingForCI(*pending[0])
    items = api.listing("actions/runs/%d/artifacts" % selected["id"], "artifacts")
    package = delivery_artifact(items, selected, "delivery-lite", 512 * 1024**2)
    if any(item["name"] == "delivery-index" for item in items):
        package["index"] = delivery_artifact(items, selected, "delivery-index", 16 * 1024**2)
        need(package["index"]["id"] != package["id"], "invalid_artifact")
    return dict(run=selected["id"], attempt=selected["run_attempt"], frontend=frontend, backend=backend, **package)


def approved(history):
    # Reviews have no reliable per-review timestamp. Reject duplicate or conflicting decisions.
    reviews = [(entry, env) for entry in history for env in entry["environments"]
               if env.get("name") == "production"]
    if len(reviews) != 1:
        return False
    row, env = reviews[0]
    return env.get("id") == PRODUCTION and row["state"] == "approved" and row["user"]["id"] == OWNER


def merged_prs(api, branch, before, after):
    """A later merge must not grant deployment rights to a pending direct push."""
    current = after
    for row in api.get(f"activity?ref={branch}&per_page=100"):
        if (row["ref"] != "refs/heads/" + branch or row["activity_type"] != "pr_merge"
                or row["after"] != current or row["before"] == current
                or not re.fullmatch("[0-9a-f]{40}", row["before"])):
            return False
        current = row["before"]
        if current == before:
            return True
    return False


def queue_job(api, row, mode, *, schema_approved=False) -> bool | None:
    """True grants the requested marker, False blocks, None is an exact no-op."""
    if mode not in ("deploy", "wechat") or row["event"] != "workflow_run" or row["run_attempt"] != 1:
        return False
    jobs = api.listing("actions/runs/%d/attempts/1/jobs" % row["id"], "jobs")
    expected = {"check": "success", "auto-release": "success", "approve": "skipped"}
    if schema_approved:
        if mode != "deploy":
            return False
        expected = {"check": "success", "auto-release": "skipped", "approve": "success"}
    # The attempt-specific endpoint also covers skipped jobs which can omit run_attempt.
    if len(jobs) != len(expected) or not all(
            job["run_id"] == row["id"] and job.get("run_attempt", 1) == 1
            and job["head_sha"] == row["head_sha"] and job["status"] == "completed" for job in jobs):
        return False
    outcomes = {job["name"]: job["conclusion"] for job in jobs}
    if not schema_approved and outcomes == {"check": "success", "auto-release": "skipped", "approve": "skipped"}:
        return None
    return outcomes == expected


def wechat_source(api, key, frontend):
    need(re.fullmatch(r"request-[1-9][0-9]{0,17}", key), "invalid_wechat_request")
    run = int(key.removeprefix("request-"))
    artifacts = api.listing(f"actions/runs/{run}/artifacts", "artifacts")
    items = [item for item in artifacts if item["name"] == "wechat-source"]
    need(len(items) == 1, "missing_wechat_source")
    item = items[0]
    source = item["workflow_run"]
    need(source["id"] == run and source["head_sha"] == frontend and item["expired"] is False
         and type(item["id"]) is int and item["id"] > 0
         and type(item["size_in_bytes"]) is int and 0 < item["size_in_bytes"] <= 80 * 1024**2
         and re.fullmatch("sha256:[0-9a-f]{64}", item["digest"] or ""), "invalid_wechat_source")
    return dict(id=item["id"], size=item["size_in_bytes"], digest=item["digest"][7:])


def modified_blobs(api, before, after, files):
    """Verify GitHub's capped comparison against both complete inventories, including modes."""
    if not files or len(files) >= 300 or any(
            f["status"] != "modified" or "previous_filename" in f for f in files):
        return False
    paths = {f["filename"] for f in files}
    if len(paths) != len(files):
        return False
    inventories = []
    for revision in (before, after):
        tree = api.get("git/trees/" + revision + "?recursive=1")
        if tree.get("truncated") is not False:
            return False
        leaves = {}
        for item in tree["tree"]:
            if item["type"] == "tree":
                continue
            path = item["path"]
            if path in leaves:
                return False
            if path in paths and not (item["mode"] == "100644" and item["type"] == "blob"
                                      and isinstance(item.get("sha"), str) and re.fullmatch("[a-f0-9]{40}", item["sha"])
                                      and type(item.get("size")) is int and 0 < item["size"] <= 2 * 1024**2):
                return False
            leaves[path] = item["mode"], item["type"], item["sha"]
        inventories.append(leaves)
    old, new = inventories
    return (old.keys() == new.keys() and {p for p in old if old[p] != new[p]} == paths
            and all(new[f["filename"]][2] == f.get("sha") for f in files))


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
