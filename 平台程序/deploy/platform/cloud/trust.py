"""Server-side pins for the reviewed pairing workflow and its release tools."""
import hashlib
import json
import stat
import zipfile
import zlib

import github_source as src
from github_source import need


# Update only with a reviewed server-side release. Never import these pins from the artifact.
EXECUTOR = "6ad19d6bb48a8c51e562f9dfad37e0097c758faa"
FRONTEND = {
    src.PAIR: ("100644", "blob", "1dfd15f29f7060ddd73e6203e86e7ee6ab0e3ab2"),
    "scripts/resolve-paired-release.cjs": ("100644", "blob", "6123ebb98ba100c85703c67fe2cf0566d5c89c3f"),
}
RESTORE = {
    "平台程序/deploy/platform/ops.py": ("100644", "blob", "ada31c03fe1c5f8859efb46aae2b30bc83aa1273"),
    "平台程序/deploy/platform/postgres-policy.sql": ("100644", "blob", "cf94f50ae028687fd49e1ec8aca937ac56a9afdf"),
}
BACKEND = {
    **RESTORE,
    src.PAIR: ("100644", "blob", "db2a97c2ea8932ebdcfa65f10179ccf7ca1eec22"),
    "平台程序/deploy/platform/cloud/pack_modules.py": ("100644", "blob", "31877f7fbd8a874126f9f18898c3b7c00180f78b"),
    ".github/maven-ci-settings.xml": ("100644", "blob", "63fee12a0e99d16b299cb125546c768d9764b227"),
    "平台程序/script/release-rehearsal": ("040000", "tree", "2a5356798125fdf4c047df3ec83c24b628b9eb8b"),
}


def check_tree(api, commit, pins):
    response = api.get("git/trees/" + commit + "?recursive=1")
    need(response["truncated"] is False, "incomplete_trust_tree")
    found = {}
    for item in response["tree"]:
        path = item["path"]
        if path in pins:
            need(path not in found, "duplicate_release_path")
            found[path] = (item["mode"], item["type"], item["sha"])
    need(found == pins, "reviewed_release_tools_changed")


def expected_selection(api, pkg):
    run = api.get("actions/runs/" + str(pkg["run"]))
    need(run["id"] == pkg["run"] and run["run_attempt"] == pkg["attempt"]
         and run["repository"]["id"] == run["head_repository"]["id"] == src.REPO_ID
         and run["path"] == src.PAIR and run["event"] == "push"
         and run["status"] == "completed" and run["conclusion"] == "success", "pair_run_mismatch")
    frontend, backend = pkg["frontend"], pkg["backend"]
    if (run["head_branch"], run["head_sha"]) == ("main", frontend):
        return dict(frontendRef=frontend, backendRef="backend-main", executorCommit=EXECUTOR,
                    source="explicit_inputs", markerPresent=False, requireExternalHandover=False)
    need((run["head_branch"], run["head_sha"]) == ("backend-main", backend), "pair_source_mismatch")
    return dict(frontendRef="main", backendRef=backend, executorCommit=backend,
                source="default_branches", markerPresent=False, requireExternalHandover=False)


def unique(fields):
    data = dict(fields)
    need(len(data) == len(fields), "duplicate_pair_field")
    return data


def check_evidence(pkg, path, selection):
    need(stat.S_ISREG(path.lstat().st_mode) and 0 < path.stat().st_size <= 512 * 1024**2,
         "invalid_trust_artifact")
    with path.open("rb") as stream:
        digest = hashlib.sha256()
        for block in iter(lambda: stream.read(1024**2), b""):
            digest.update(block)
        need(digest.hexdigest() == pkg["digest"], "artifact_digest_changed")
        stream.seek(0)
        with zipfile.ZipFile(stream) as bundle:
            def read(name):
                rows = [item for item in bundle.infolist() if item.filename == name]
                need(len(rows) == 1 and rows[0].orig_filename == name and 0 < rows[0].file_size <= 8 * 1024**2,
                     "invalid_pair_document")
                return json.loads(bundle.read(rows[0]), object_pairs_hook=unique)

            manifest = read("manifest.json")
            acceptance = read("acceptance.json")
            actual = read("release-pair-selection.json")
    for item in (manifest, acceptance):
        need((item["frontendCommit"], item["backendCommit"]) == (pkg["frontend"], pkg["backend"]),
             "pair_commits_mismatch")
    for evidence in (actual, acceptance["pairSelection"]):
        need(evidence == selection and evidence["markerPresent"] is False
             and evidence["requireExternalHandover"] is False, "untrusted_pair_executor")


def verify(api, pkg, zip_path):
    """Require the selected run, both frozen source trees and the approved ZIP to agree."""
    try:
        need(all(type(pkg[k]) is int and pkg[k] > 0 for k in ("run", "attempt", "id")),
             "invalid_run_identity")
        for key in ("frontend", "backend"):
            value = pkg[key]
            need(isinstance(value, str) and len(value) == 40 and all(c in "0123456789abcdef" for c in value),
                 "invalid_pair_commit")
        selection = expected_selection(api, pkg)
        check_evidence(pkg, zip_path, selection)
        check_tree(api, pkg["frontend"], FRONTEND)
        check_tree(api, pkg["backend"], BACKEND)
    except src.Block:
        raise
    except (KeyError, TypeError, ValueError, AttributeError, RuntimeError, OSError, EOFError,
            OverflowError, zipfile.BadZipFile, zlib.error):
        raise src.Block("trust_check_failed") from None


# Only privileged operations require the installed control protocol. Offline rehearsal
# and automatic preflight can also inspect a package built before this service existed.
CONTROL_FRONT = {
    src.CONTROL: ("100644", "blob", "97ed3e2cd9b46974f463735cca2f6b2aa503f0d4"),
    "scripts/team/release_gate.py": ("100644", "blob", "dfba911235f29bdcba741cd1734fc204130ba747"),
    "scripts/team/policy.py": ("100644", "blob", "6c4e88b7a882e0b80a008cfd0a0734215392bb45"),
    ".github/workflows/frontend-ci.yml": ("100644", "blob", "60eaf6ff9c98bfeb55eb86327974da56e1791271"),
}
CONTROL_BACK = {
    ".github/workflows/backend-ci.yml": ("100644", "blob", "db10e6444ffb36515360c593d0b46ad72203a39e"),
}


def check_control(api, pair):
    check_tree(api, pair[0], CONTROL_FRONT)
    check_tree(api, pair[1], CONTROL_BACK)
