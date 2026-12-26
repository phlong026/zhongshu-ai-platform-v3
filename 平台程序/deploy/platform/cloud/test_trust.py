"""Offline release-source trust checks. No GitHub or production access."""
import hashlib
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import Mock
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parent))
import github_source as src
import trust


FRONT = "a" * 40
BACK = "b" * 40
PIN = "171332556c5a7c9271af27e185602eec807df341"


def tree(entries):
    return {"truncated": False, "tree": [
        {"path": path, "mode": mode, "type": kind, "sha": sha}
        for path, (mode, kind, sha) in entries.items()
    ]}


class TrustTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.zip = Path(temp.name) / "delivery-lite.zip"
        self.pkg = dict(frontend=FRONT, backend=BACK, run=702, attempt=2, id=813)
        self.selection = dict(frontendRef="main", backendRef=BACK, source="default_branches",
                              executorCommit=BACK, markerPresent=False, requireExternalHandover=False)
        self.run = dict(id=702, run_attempt=2, head_branch="backend-main", head_sha=BACK, path=src.PAIR,
                        repository={"id": src.REPO_ID}, head_repository={"id": src.REPO_ID},
                        event="push", status="completed", conclusion="success")
        self.front_tree = tree(trust.FRONTEND)
        self.back_tree = tree(trust.BACKEND)
        self.responses = {
            "actions/runs/702": self.run,
            "git/trees/" + FRONT + "?recursive=1": self.front_tree,
            "git/trees/" + BACK + "?recursive=1": self.back_tree,
        }
        self.api = Mock()
        self.api.get.side_effect = self.responses.__getitem__
        self.write()

    def write(self, selection=None, acceptance=None, manifest=None):
        pair = dict(frontendCommit=FRONT, backendCommit=BACK)
        choice = self.selection if selection is None else selection
        contents = {
            "manifest.json": pair if manifest is None else manifest,
            "acceptance.json": dict(pair, pairSelection=choice) if acceptance is None else acceptance,
            "release-pair-selection.json": choice,
        }
        with zipfile.ZipFile(self.zip, "w") as z:
            for name, obj in contents.items():
                z.writestr(name, json.dumps(obj))
        self.pkg.update(digest=hashlib.sha256(self.zip.read_bytes()).hexdigest(), size=self.zip.stat().st_size)

    def verify(self):
        return trust.verify(self.api, self.pkg, self.zip)

    def reject(self):
        with self.assertRaises(src.Block):
            self.verify()

    def test_rehearsal_and_backup_restore_policy_must_match_the_reviewed_files(self):
        for path in ("平台程序/script/release-rehearsal", "平台程序/deploy/platform/ops.py",
                     "平台程序/deploy/platform/postgres-policy.sql"):
            with self.subTest(path=path):
                row = next(item for item in self.back_tree["tree"] if item["path"] == path)
                old = row["sha"]
                row["sha"] = "0"*40
                self.reject()
                row["sha"] = old

    def test_production_control_includes_the_policy_and_release_gate(self):
        for path in (src.CONTROL, "scripts/team/release_gate.py", "scripts/team/policy.py"):
            self.assertIn(path, trust.CONTROL_FRONT)
        self.responses["git/trees/" + FRONT + "?recursive=1"] = tree(trust.CONTROL_FRONT)
        self.responses["git/trees/" + BACK + "?recursive=1"] = tree(trust.CONTROL_BACK)
        trust.check_control(self.api, (FRONT, BACK))
        for row in self.responses["git/trees/" + FRONT + "?recursive=1"]["tree"]:
            if row["path"] == "scripts/team/policy.py":
                row["sha"] = "c" * 40
        with self.assertRaises(src.Block):
            trust.check_control(self.api, (FRONT, BACK))

    def test_backend_push_and_pinned_frontend_caller_each_need_three_requests(self):
        self.verify()
        self.assertEqual(self.api.get.call_count, 3)
        self.api.reset_mock()
        self.run.update(head_sha=FRONT, head_branch="main")
        self.selection.update(frontendRef=FRONT, backendRef="backend-main",
                              source="explicit_inputs", executorCommit=PIN)
        self.write()
        self.verify()
        self.assertEqual(self.api.get.call_count, 3)
        self.write({**self.selection, "executorCommit": BACK})
        self.reject()
        self.write({**self.selection, "source": "default_branches"})
        self.reject()

    def test_reused_workflow_and_both_tree_identities_are_fixed(self):
        for source in (self.front_tree, self.back_tree):
            source["truncated"] = True
            self.reject()
            source["truncated"] = False
            for entry in list(source["tree"]):
                with self.subTest(path=entry["path"]):
                    original = entry["sha"]
                    entry["sha"] = "d" * 40
                    self.reject()
                    entry["sha"] = original
                    mode = entry["mode"]
                    entry["mode"] = "120000"
                    self.reject()
                    entry["mode"] = mode
                    source["tree"].append(entry)
                    self.reject()
                    source["tree"].pop()
                    source["tree"].remove(entry)
                    self.reject()
                    source["tree"].append(entry)

    def test_run_identity_repo_ref_event_status_and_attempt_must_match(self):
        for field, value in [("id", 703), ("run_attempt", 1), ("path", src.CONTROL),
                             ("head_repository", {"id": 7}), ("repository", {"id": 8}),
                             ("event", "pull_request"), ("status", "queued"), ("conclusion", "failure"),
                             ("head_sha", FRONT), ("head_branch", "other")]:
            with self.subTest(field=field):
                original = self.run[field]
                self.run[field] = value
                self.reject()
                self.run[field] = original

    def test_rejects_wrong_executor_source_and_pair_even_when_zip_digest_matches(self):
        for key, value in [("source", "explicit_inputs"), ("frontendRef", FRONT),
                           ("backendRef", "backend-main"), ("executorCommit", PIN),
                           ("markerPresent", True), ("requireExternalHandover", True)]:
            with self.subTest(key=key):
                self.write({**self.selection, key: value})
                self.reject()
        self.write(acceptance=dict(frontendCommit=FRONT, backendCommit=BACK, pairSelection={}))
        self.reject()
        self.write(acceptance=dict(frontendCommit=FRONT, backendCommit="e" * 40, pairSelection=self.selection))
        self.reject()
        self.write(manifest=dict(frontendCommit="d" * 40, backendCommit=BACK))
        self.reject()

    def test_unreadable_or_replaced_artifact_and_bad_api_are_blocked(self):
        self.pkg.update(digest="c" * 64)
        self.reject()
        self.zip.unlink()
        self.reject()
        self.write()
        self.api.get.side_effect = OSError("private upstream detail")
        with self.assertRaises(src.Block) as result:
            self.verify()
        self.assertNotIn("private upstream detail", str(result.exception))

    def test_control_and_ci_cannot_be_replaced_by_new_mainline_code(self):
        front = tree(trust.CONTROL_FRONT)
        back = tree(trust.CONTROL_BACK)
        self.responses["git/trees/" + FRONT + "?recursive=1"] = front
        self.responses["git/trees/" + BACK + "?recursive=1"] = back
        trust.check_control(self.api, (FRONT, BACK))
        for row in front["tree"] + back["tree"]:
            before = row["sha"]
            row["sha"] = "9" * 40
            with self.assertRaises(src.Block):
                trust.check_control(self.api, (FRONT, BACK))
            row["sha"] = before


if __name__ == "__main__":
    unittest.main()
