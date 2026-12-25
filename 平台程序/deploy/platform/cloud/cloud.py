"""Pull-only V3 deployment controller. Run with python3 -I -B from a trusted install."""
from argparse import Namespace
from datetime import datetime, timezone
from pathlib import Path
import fcntl
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import uuid

QUEUE_MODES = ("auto_release", "schema_release")
BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
import github_source as src
from github_source import need
import incremental
import mini_source
import prepare
import trust

STATE = Path("/var/lib/zhongshu-v3-cloud")
RELEASES = Path("/mnt/datadisk0/zhongshu-platform-b-releases")
GH = Path("/etc/credstore.encrypted/zhongshu-v3-github.cred")
WX = GH.with_name("zhongshu-v3-wechat.cred")
UPLOAD = BASE / "allow-wechat"
EXECUTOR = BASE / "release_executor.py"
POSTGRES = "zhongshu-platform-b-integration-postgres-b-1"


def command(argv, timeout=60, **options):
    return subprocess.run(argv, check=True, timeout=timeout, stderr=subprocess.PIPE,
                          stdout=options.pop("stdout", subprocess.PIPE), **options).stdout


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def sync_directory(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def save(path, record):
    with tempfile.NamedTemporaryFile("w", dir=path.parent, delete=False) as out:
        json.dump(record, out, ensure_ascii=False, indent=2)
        out.flush()
        os.fsync(out.fileno())
    os.replace(out.name, path)
    sync_directory(path.parent)


def once(key, **details):
    # Never replay an ambiguous cutover or upload after losing the acknowledgement.
    path = STATE / (key + ".started")
    with path.open("x") as file:
        file.write(timestamp())
        file.flush()
        os.fsync(file.fileno())
    sync_directory(STATE)
    save(STATE / "inflight.json", dict(request=key, at=timestamp(), **details))


def live():
    import release_executor as ex
    process, jar = ex.active_api()
    need(jar.parent.parent == RELEASES and jar.name == "platform.jar", "unexpected_live_jar")
    record = json.loads((jar.parent / "deployment.json").read_bytes())
    manifest = json.loads((jar.parent / "manifest.json").read_bytes())
    ex.validate_manifest(manifest)
    web = ex.live_web_predecessor()
    # A normal systemd restart changes the PID while keeping the same release.
    need(process > 1 and record["active_jar"] == str(jar)
         and record["source"] == manifest["commit"]
         and record["main_merge_commit"] == manifest["main_merge_commit"]
         and record["jar_sha256"] == manifest["jar_sha256"] == ex.digest(jar)
         and record["web"]["path"] == str(web["path"])
         and manifest["web_index_sha256"] == web["index_sha256"], "production_drift")
    return dict(frontend=manifest["main_merge_commit"], backend=manifest["commit"],
                old_jar=manifest["jar_sha256"], old_web=manifest["web_index_sha256"],
                flyway=record["flyway_signature"], pid=process, jar_path=jar, web_root=web["path"] / "admin")


def stage(pkg, archive, tree, web_tree, previous):
    need(shutil.disk_usage(RELEASES).free >= 4 * 1024**3, "insufficient_disk")
    prefix = datetime.now(timezone.utc).strftime("%Y%m%d-cloud")
    root = RELEASES / (prefix + "-" + pkg["backend"][:8] + "-" + uuid.uuid4().hex[:12])
    args = Namespace(zip=archive, digest=pkg["digest"], output=root,
                     frontend=pkg["frontend"], backend=pkg["backend"], tree=tree, web_tree=web_tree,
                     old_jar=previous["old_jar"], old_web=previous["old_web"],
                     flyway=previous["flyway"], prefix=prefix)
    prepare.prepare(args)
    shutil.copyfile(EXECUTOR, root / "release_executor.py")
    shutil.copyfile(BASE / "bridge.py", root / "bridge.py")
    save(root / "cloud-source.json", pkg)
    return root


def run_executor(root, action):
    try:
        raw = command(["/usr/bin/python3", "-I", "-B", str(root / "release_executor.py"), action],
                      timeout=900 if action == "deploy" else 420)
    except subprocess.CalledProcessError as exc:
        if action == "preflight" and (exc.stderr or b"").strip() == b"Packaged migration differs from live B":
            raise src.Block("migration_change_requires_manual_release") from None
        raise
    return json.loads(raw)


def backup(root):
    private = root / "private"
    private.mkdir(mode=0o700)
    path = private / "pre-deploy.dump"
    with path.open("xb") as stream:
        command(["docker", "exec", "-u", "postgres", POSTGRES, "pg_dump", "-Fc",
                 "--lock-wait-timeout=10s", "-d", "zhongshu_platform_b"], stdout=stream, timeout=240)
        stream.flush()
        os.fsync(stream.fileno())
    with path.open("rb") as stream:
        listing = command(["docker", "exec", "-i", "-u", "postgres", POSTGRES, "pg_restore", "-l"],
                          stdin=stream, timeout=90)
    need(b"TABLE DATA" in listing, "backup_content_missing")


class Superseded(src.Block):
    """Protected heads changed before a side effect could start."""


def require_current(api, pair, reason):
    if src.heads(api) != pair:
        raise Superseded(reason)


def confirm(api, pkg, key, mode):
    pair = (pkg["frontend"], pkg["backend"])
    require_current(api, pair, "stale_after_preflight")
    need(src.candidate(api, *pair, number=pkg["run"]) == pkg, "replaced_candidate")
    need(intent(api, pair, time.time(), set(), GH.stat().st_mtime) == (mode, pkg["run"], key),
         "obsolete_approval")


def manual(reason):
    return {"status": "manual_release_required", "reason": reason}


def restricted_app_role():
    # Reject permission drift even when a Java change has no migration file.
    sql = """BEGIN READ ONLY;
             SELECT NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls
                   OR has_database_privilege(oid, current_database(), 'CREATE')
                   OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = r.oid)
                   OR EXISTS (SELECT 1 FROM pg_namespace n
                              WHERE has_schema_privilege(r.oid, n.oid, 'CREATE'))
                   OR EXISTS (SELECT 1 FROM pg_class WHERE relowner = r.oid)
                   OR EXISTS (SELECT 1 FROM pg_proc WHERE proowner = r.oid)
                   OR EXISTS (SELECT 1 FROM pg_type WHERE typowner = r.oid))
             FROM pg_roles r WHERE rolname = 'platform_app';
             ROLLBACK;"""
    result = command(["docker", "exec", "-u", "postgres", POSTGRES, "psql", "-XAtq",
                      "-v", "ON_ERROR_STOP=1", "-d", "zhongshu_platform_b", "-c", sql], timeout=15)
    return result.strip() == b"t"


def activate(api, pkg, root, key, mode="deploy", previous=None):
    before = run_executor(root, "preflight")
    if mode in QUEUE_MODES:
        # Preflight authenticates the candidate against its manifest and compares
        # packaged migrations. Its returned digest belongs to the running predecessor.
        need(before["jar_sha256"] == previous["old_jar"], "predecessor_changed")
        if not restricted_app_role():
            return manual("database_role_requires_review")
    pair = (pkg["frontend"], pkg["backend"])
    require_current(api, pair, "stale_heads")
    backup(root)
    confirm(api, pkg, key, mode)
    if previous is not None:
        need(live() == previous, "predecessor_changed")
    once(key)
    result = run_executor(root, "deploy")
    need(result["source"] == pkg["backend"] and result["main_merge_commit"] == pkg["frontend"]
         and result["health"]["readiness"] == "UP", "cutover_unconfirmed")
    current = live()
    need((current["frontend"], current["backend"]) == pair, "runtime_mismatch")
    return {"status": "deployed", "release": root.name}


def available_kib():
    for row in Path("/proc/meminfo").read_text().splitlines():
        if row.startswith("MemAvailable:"):
            return int(row.split()[1])
    raise src.Block("wechat_memory_unknown")


def worker_command(project, frontend, version):
    # Some SDK builds start extra compiler workers even with threads=1. Bound the entire process tree.
    return ["systemd-run", "--quiet", "--collect", "--wait", "--pipe",
            "--property=DynamicUser=yes", "--property=PrivateTmp=yes", "--property=PrivateDevices=yes",
            "--property=ProtectSystem=strict", "--property=ProtectHome=yes", "--property=NoNewPrivileges=yes",
            "--property=ProtectProc=invisible", "--property=ProtectKernelModules=yes",
            "--property=ProtectKernelTunables=yes", "--property=ProtectControlGroups=yes",
            "--property=RestrictSUIDSGID=yes", "--property=LockPersonality=yes", "--property=LimitCORE=0",
            "--property=MemoryMax=6G", "--property=MemoryHigh=5G", "--property=MemorySwapMax=0",
            "--property=TasksMax=96", "--property=CPUQuota=200%", "--property=Nice=10",
            "--property=RuntimeMaxSec=660", "--property=UMask=0077",
            "--property=InaccessiblePaths=/etc/zhongshu-platform-b-integration /mnt/datadisk0 "
            "/etc/credstore.encrypted /var/lib/zhongshu-v3-cloud -/run/docker.sock -/run/dbus",
            "--property=RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX",
            "--property=IPAddressDeny=169.254.0.0/16 fe80::/10 10.0.0.0/8 172.16.0.0/12 "
            "192.168.0.0/16 127.0.0.1/32 ::1/128 fc00::/7",
            "--property=LoadCredentialEncrypted=wechat:" + str(WX),
            "--property=BindReadOnlyPaths=" + str(project) + ":/run/zs-project",
            "/usr/bin/python3", "-I", "-B", str(BASE / "wx_worker.py"), frontend, version]


def timings(result):
    data = {}
    if result.get("stage") in ("transfer", "receipt"):
        data["stage"] = result["stage"]
        for field in ("compile_ms", "elapsed_ms"):
            value = result.get(field)
            if type(value) is int and 0 <= value <= 690000:
                data[field] = value
    return data


def run_upload(project, frontend, version, key):
    diagnostic = STATE / (key + "-wechat-diagnostic.json")
    try:
        output = command(worker_command(project, frontend, version), timeout=690)
    except subprocess.TimeoutExpired:
        # The worker may still be shutting down. Never trust a partial receipt or replay it.
        save(diagnostic, dict(at=timestamp(), reason="wechat_upload_timeout"))
        raise src.Block("wechat_upload_timeout") from None
    except subprocess.CalledProcessError as exc:
        # A worker exit is not proof that WeChat rejected the version. Keep the in-flight lock.
        failure = {}
        if exc.stdout and len(exc.stdout) <= 1024:
            try:
                value = json.loads(exc.stdout)
            except (ValueError, UnicodeError):
                value = None
            if isinstance(value, dict) and value.get("status") == "failed":
                failure = value
        reason = "wechat_upload_timeout" if failure.get("reason") == "upload_timeout" else "wechat_unconfirmed"
        save(diagnostic, dict(at=timestamp(), reason=reason, **timings(failure)))
        raise src.Block(reason) from None
    return json.loads(output)


def wechat_status(frontend):
    if not WX.is_file():
        return {"status": "wechat_pending", "reason": "wechat_credentials_missing"}
    if not UPLOAD.is_file():
        return {"status": "wechat_pending", "reason": "isolated_sdk_review_required"}
    # A backend pairing receipt cannot stand in for a successful WeChat upload.
    baseline = STATE / "wechat-last-upload.json"
    previous = json.loads(baseline.read_bytes()) if baseline.is_file() else {}
    if previous.get("status") == "wechat_uploaded" and previous.get("frontend") == frontend:
        # Older successful receipts predate the robot field. Never infer it or replay an upload.
        receipt = dict(status="wechat_already_uploaded", version=previous["version"])
        if "robot" in previous:
            receipt["robot"] = previous["robot"]
        return receipt
    return None


def prepare_wechat(api, pkg, lite, key, temp):
    source = src.wechat_source(api, key, pkg["frontend"])
    spool = STATE / "wechat"
    spool.mkdir(mode=0o700, exist_ok=True)
    project = Path(temp) / "project"
    transfer = mini_source.assemble(api, source, lite, pkg["frontend"], spool / "cache.zip", project)
    if transfer["source_transport"] == "archive":
        transfer.update(source_id=source["id"], source_digest=source["digest"])
    return project, transfer


def upload(api, pkg, lite, key, mode="wechat", *, prepared=None):
    frontend = pkg["frontend"]
    status = wechat_status(frontend)
    if status:
        return status
    # The worker is a separate, unprivileged service. Its credentials and dependencies
    # are never loaded into the GitHub client, nor is project code run by this service.
    with tempfile.TemporaryDirectory(dir=STATE) as temp:
        project, transfer = prepared or prepare_wechat(api, pkg, lite, key, temp)
        for entry in project.rglob("*"):
            entry.chmod(0o755 if entry.is_dir() else 0o644)
        project.chmod(0o755)
        require_current(api, (frontend, pkg["backend"]), "stale_wechat")
        compatible = ("none", "control")
        risk = classification(api, "backend-main", live()["backend"], pkg["backend"],
                              automatic=mode in QUEUE_MODES)
        need(risk in compatible, "wechat_backend_mismatch")
        version = datetime.now(timezone.utc).strftime("1.0.%Y%m%d.%H%M%S")
        confirm(api, pkg, key, mode)
        need(available_kib() >= 9 * 1024**2, "wechat_memory_low")
        once(key + "-wechat", frontend=frontend, version=version, robot=1)
        result = run_upload(project, frontend, version, key)
        fields = ("robot", "main_bytes", "total_bytes", "package_count")
        need(isinstance(result, dict) and result.get("status") == "uploaded"
             and result.get("frontend") == frontend and result.get("version") == version
             and all(type(result.get(k)) is int and result[k] > 0 for k in fields)
             and result["robot"] == 1 and result["total_bytes"] >= result["main_bytes"], "wechat_unconfirmed")
        receipt = dict(status="wechat_uploaded", version=version, **transfer,
                       **{name:result[name] for name in fields}, **timings(result))
        save(STATE / "wechat-last-upload.json", dict(receipt, frontend=frontend, request=key, at=timestamp()))
        return receipt


def latest_request(api, runs, pair, skipped):
    # Queue IDs follow completion order. A slower build from the first merge
    # cannot supersede the current pair or revive a previous manual approval.
    queued = []
    seen_queue = False
    for row in sorted(runs, key=lambda r: r["id"], reverse=True):
        if row["path"] != src.CONTROL:
            continue
        if row.get("event") != "workflow_run":
            if not seen_queue:
                return row
            break
        seen_queue = True
        # A skipped queue still separates this batch from earlier manual approvals.
        if row["id"] in skipped:
            continue
        chosen = src.request(row, *pair)
        if chosen:
            queued.append((chosen[1], row["id"], row))
    if not queued:
        return None
    newest = max(queued)[2]
    # Only the backend event can hold a schema approval for this exact pair.
    # A concurrent frontend check cannot authorize or discard that decision.
    if newest["display_title"].split()[3] == "main":
        for _, number, row in queued:
            if row["display_title"].split()[3] == "backend-main" and src.approved(
                    api.get(f"actions/runs/{number}/approvals")):
                return row
    return newest


def intent(api, pair, now, consumed, since=0):
    runs = api.get("actions/runs?branch=main&head_sha=" + pair[0] + "&per_page=50")["workflow_runs"]
    skipped = set()
    while row := latest_request(api, runs, pair, skipped):
        created = datetime.fromisoformat(row["created_at"].replace("Z", "+00:00")).timestamp()
        if created < since or not 0 <= now - created <= 7200 or row["id"] in consumed:
            return None
        chosen = src.request(row, *pair)
        if not chosen:
            return None
        mode, run = chosen
        key = "request-" + str(row["id"])
        if mode == "preflight":
            return mode, run, key
        reviews = api.get("actions/runs/%d/approvals" % row["id"])
        if reviews == [] and row.get("event") == "workflow_run":
            marker = src.queue_job(api, row, mode)
            if marker is None:
                skipped.add(row["id"])
                continue
            if not marker:
                return None
            mode = "auto_release"
        else:
            need(src.approved(reviews), "owner_approval_missing")
            if row.get("event") == "workflow_run":
                need(src.queue_job(api, row, mode, schema_approved=True), "invalid_schema_approval")
                mode = "schema_release"
        source = api.get("actions/runs/%d" % run)
        completed = datetime.fromisoformat(source["updated_at"].replace("Z", "+00:00")).timestamp()
        need(completed <= created, "candidate_rebuilt_after_request")
        if row["event"] == "workflow_run":
            need(source["id"] == run and source["path"] == src.PAIR and source["event"] == "push"
                 and source["run_attempt"] == 1
                 and source["repository"]["id"] == source["head_repository"]["id"] == src.REPO_ID
                 and source["status"] == "completed" and source["conclusion"] == "success"
                 and [source["head_branch"], source["head_sha"]] == row["display_title"].split()[3:],
                 "wrong_queue_source")
        return mode, run, key
    return None


def reviewed_restore(item):
    # Restore-only permissions are never applied by a deployment. A new revision needs review.
    pin = trust.RESTORE.get(item["filename"])
    return (pin is not None and item.get("sha") == pin[2]
            and item["status"] == "modified" and "previous_filename" not in item)


def classification(api, branch, before, after, *, automatic=False):
    if before == after:
        return "none"
    compare = api.get("compare/" + before + "..." + after)
    need(compare["status"] == "ahead", "not_descendant")
    files = compare["files"]
    if automatic:
        import policy
        need(len(files) < 300 and src.merged_prs(api, branch, before, after)
             and policy.verified_files(before, after, files, api.get, branch), "unverified_cumulative_changes")
        if branch == "main":
            changed = any(policy.application_path(branch, path) for item in files
                          for path in (item["filename"], item.get("previous_filename", "")))
            return "auto" if changed else "control"
        tier = policy.backend_release([item for item in files if not reviewed_restore(item)])
        need(tier in ("none", "auto", "manual"), "unverified_database_changes")
        return "control" if tier == "none" else tier
    if not files or len(files) >= 300 or any(
            x["status"] not in ("added", "modified") or "previous_filename" in x for x in files):
        return "manual"
    paths = {x["filename"] for x in files}
    # First install changes the deployment tools without changing the live API.
    if branch == "backend-main" and paths != {"README.md"} and all(
            p in ("README.md", "平台程序/deploy/platform/README.md", ".github/workflows/backend-ci.yml", src.PAIR)
            or p in trust.RESTORE
            or p.startswith(("平台程序/deploy/platform/cloud/", "平台程序/script/release-rehearsal/"))
            or ("/src/test/java/" in p and p.endswith("Test.java"))
            for p in paths):
        return "control"
    import policy
    result = policy.classify(branch, paths)
    # The shared PR policy tolerates accompanying docs. Automatic releases do not.
    if result == "auto" and any(policy.classify(branch, [path]) != "auto" for path in paths):
        return "manual"
    if result == "manual" or not src.modified_blobs(api, before, after, files):
        return "manual"
    return result


def release_plan(api, pair, previous, *, schema_approved=False):
    # A paired frontend SHA in an API deployment says nothing about WeChat.
    path = STATE / "wechat-last-upload.json"
    if path.is_file():
        receipt = json.loads(path.read_bytes())
        need(receipt.get("status") == "wechat_uploaded" and prepare.hex_value(receipt.get("frontend"), 40),
             "invalid_wechat_receipt")
        mini = classification(api, "main", receipt["frontend"], pair[0], automatic=True)
    else:
        # First upload still needs verified history from the trusted production pair.
        classification(api, "main", previous["frontend"], pair[0], automatic=True)
        mini = "auto"
    backend = classification(api, "backend-main", previous["backend"], pair[1], automatic=True)
    if backend == "manual" and not schema_approved:
        mode = "preflight"
    elif backend in ("auto", "manual"):
        mode = "combined" if mini == "auto" else "deploy"
    else:
        mode = "wechat" if mini == "auto" else "unchanged"
    return mode, mini, backend


def choose(mini, backend):
    # Path classification may skip a build. It never grants production permission.
    return "unchanged" if mini == backend == "none" else "preflight"


def poll():
    if not GH.is_file():
        return {"status": "github_credentials_pending"}
    token = command(["/usr/bin/systemd-creds", "decrypt", "--name=github", str(GH), "-"], timeout=12)
    client = src.GitHub(token.decode("ascii"))
    return reconcile(client)


def delivery(api, pkg, temp, prior, *, previous=None, stats=None):
    # Bound disk use to one cached bundle. Even a cache hit must pass all source checks.
    start = time.monotonic()
    cache = STATE / "delivery.zip"
    last = STATE / "last-transfer.json"
    same = (prior and prior.get("status") != "unchanged" and prior.get("digest") == pkg["digest"]
            and prior.get("index") == pkg.get("index"))
    # A transfer is not an approval. A blocked preflight can reuse bytes, but must run again.
    if not same and "index" in pkg and last.is_file():
        same = json.loads(last.read_bytes())["package"] == pkg
    # A crash may leave a verified bundle without a pair receipt.
    if not prior and "index" not in pkg and not cache.is_symlink() and cache.is_file() and cache.stat().st_size == pkg["size"]:
        with cache.open("rb") as stream:
            same = prepare.copy_digest(stream, pkg["size"]) == pkg["digest"]
    if same and cache.is_file():
        trust.verify(api, pkg, cache)
        report = dict(transport="cache", download_bytes=0)
    else:
        archive = Path(temp) / "incoming.zip"
        if "index" in pkg:
            report = incremental.assemble(api, pkg, archive, previous, cache)
        else:
            api.download(pkg, archive)
            report = dict(transport="full", download_bytes=pkg["size"])
        trust.verify(api, pkg, archive)
        os.replace(archive, cache)
    report.update(full_bytes=pkg["size"], elapsed_ms=round((time.monotonic() - start) * 1000))
    if "index" in pkg and report["transport"] != "cache":
        save(last, dict(package=pkg, transfer=report, at=timestamp()))
    if stats is not None:
        stats.clear()
        stats.update(report)
    return cache


def reconcile(api):
    inflight = STATE / "inflight.json"
    need(not inflight.exists(), "manual_reconciliation_required")
    pair = src.heads(api)
    pair_key = "pair-" + "-".join(pair)
    pair_path = STATE / (pair_key + ".json")
    prior = json.loads(pair_path.read_bytes()) if pair_path.exists() else None
    consumed = set()
    retry = (prior and prior.get("authorization") in ("auto-release", "schema-approved")
             and prior["status"] == "wechat_pending"
             and WX.is_file() and UPLOAD.is_file())
    if prior and not retry and prior["request"].startswith("request-"):
        consumed.add(int(prior["request"].split("-")[1]))
    selected = intent(api, pair, time.time(), consumed, GH.stat().st_mtime)
    if prior and (not selected or (not retry and selected[2] == prior["request"])):
        return prior
    pkg = src.candidate(api, *pair, number=selected[1] if selected else None)
    if selected and selected[0] != "preflight":
        trust.check_control(api, pair)
    automatic = bool(selected and selected[0] in QUEUE_MODES)
    schema_approved = bool(selected and selected[0] == "schema_release")
    if automatic:
        need("index" in pkg, "missing_delivery_index")
    previous = live()
    if automatic:
        mode, mini, backend = release_plan(api, pair, previous, schema_approved=schema_approved)
    else:
        mini = classification(api, "main", previous["frontend"], pair[0])
        backend = classification(api, "backend-main", previous["backend"], pair[1])
        mode = selected[0] if selected else choose(mini, backend)
    intent_mode, _, key = selected or (mode, pkg["run"], pair_key)
    meta = dict(pkg, mode=mode, request=key, at=timestamp(), mini_risk=mini, backend_risk=backend)
    if automatic:
        meta["authorization"] = "schema-approved" if schema_approved else "auto-release"
    if mode == "unchanged":
        record = dict(meta, status="unchanged")
        save(pair_path, record)
        if selected:
            save(STATE / (key + ".json"), record)
        return record
    backend_receipt = STATE / (key + ".backend.json")
    started = STATE / (key + ".started")
    need(not (STATE / (key + "-wechat.started")).exists(), "manual_reconciliation_required")
    if started.exists():
        # Retry only an unstarted upload after a proven, healthy cutover.
        need(automatic and mode == "wechat" and backend_receipt.is_file(), "manual_reconciliation_required")
        done = json.loads(backend_receipt.read_bytes())
        need(done["request"] == key and done["backend_status"] == "deployed"
             and all(done[name] == pkg[name] for name in ("frontend", "backend", "run", "digest"))
             and previous["backend"] == pair[1] and previous["frontend"] == pair[0]
             and previous["jar_path"].parent.name == done["release"], "manual_reconciliation_required")
        meta.update(backend_status="deployed", release=done["release"])
    if mode == "wechat":
        need(backend in ("none", "control"), "production_backend_differs")
    if mode in ("deploy", "combined"):
        need(previous["backend"] != pair[1], "backend_already_active")
    with tempfile.TemporaryDirectory(dir=STATE) as temp:
        meta["transfer"] = {}
        archive = delivery(api, pkg, temp, prior, previous=previous, stats=meta["transfer"])
        tree, web_tree = src.trees(api, pair[1])
        root = stage(pkg, archive, tree, web_tree, previous)
        try:
            result = {"status": "preflight_passed"}
            # Do not start a new source transfer after the backend cutover.
            deferred = wechat_status(pair[0]) if mode == "combined" else None
            prepared = None
            if mode == "combined" and not deferred:
                prepared = prepare_wechat(api, pkg, archive, key, temp)
            if automatic and mode == "preflight":
                run_executor(root, "preflight")
                result = manual("cumulative_changes_require_approval")
            elif mode in ("deploy", "combined"):
                result = activate(api, pkg, root, key, intent_mode, previous)
                result["backend_status"] = result["status"]
            else:
                run_executor(root, "preflight")
            if mode == "combined" and result["status"] == "deployed":
                # Commit the backend fact before a new heads check can interrupt the upload.
                save(backend_receipt, dict(meta, **result))
                inflight.unlink()
                sync_directory(STATE)
            if mode == "wechat" or (mode == "combined" and result["status"] == "deployed"):
                result.update(deferred or upload(api, pkg, archive, key, intent_mode, prepared=prepared))
                result["wechat_status"] = result["status"]
        except src.Block as error:
            if (not automatic or str(error) != "migration_change_requires_manual_release"
                    or (STATE / (key + ".started")).exists()):
                raise
            result = manual(str(error))
        finally:
            # Never clean a directory once an actual cutover might have started.
            if mode not in ("deploy", "combined") or not started.exists():
                shutil.rmtree(root)
    record = dict(meta, **result)
    save(pair_path, record)
    if selected:
        save(STATE / (key + ".json"), record)
    if inflight.exists():
        inflight.unlink()
        sync_directory(STATE)
    return record


def main():
    os.umask(0o077)
    need(sys.flags.isolated and __debug__ and os.geteuid() == 0, "isolated_root_service_required")
    with (STATE / "service.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        try:
            result = poll()
        except src.WaitingForCI as wait:
            result = {"status": "waiting_ci", "reason": str(wait), "ci_run": wait.run_id, "ci_status": wait.status}
        except Superseded as error:
            result = {"status": "skipped", "reason": str(error)}
        except Exception as error:
            # Never persist HTTP headers, signed URLs, credential buffers or subprocess output.
            reason = str(error) if isinstance(error, (src.Block, prepare.Rejected)) else type(error).__name__
            result = {"status": "blocked", "reason": reason}
        save(STATE / "status.json", dict(result, checked=timestamp()))
        print(result["status"], result.get("reason", ""))
        return int(result["status"] == "blocked")


if __name__ == "__main__":
    sys.exit(main())
