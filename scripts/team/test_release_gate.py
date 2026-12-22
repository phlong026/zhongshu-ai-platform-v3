import unittest
from pathlib import Path

import release_gate as gate

FRONT = "a" * 40
BACK = "b" * 40


class GateTest(unittest.TestCase):
    def setUp(self):
        self.run_info = dict(id=17, head_branch="backend-main", event="push",
                             head_repository={"full_name": gate.REPO}, head_sha=BACK,
                             path=".github/workflows/paired-release.yml",
                             status="completed", conclusion="success")
        self.pack = dict(name="delivery-lite", id=33, expired=False, digest="sha256:" + "1" * 64)
        self.data = {
            "branches/main": {"protected": True, "commit": {"sha": FRONT}},
            "branches/backend-main": {"protected": True, "commit": {"sha": BACK}},
            "actions/runs/17": self.run_info,
            "actions/runs/17/artifacts?per_page=100": {"total_count": 1, "artifacts": [self.pack]},
        }

    def check(self):
        return gate.verify("17", FRONT, BACK, self.data.__getitem__)

    def test_valid_mainline(self):
        self.assertEqual(self.check()["id"], 33)

    def test_reject_pr_fork_bad_workflow_stale_candidate(self):
        for change in ({"head_sha": FRONT}, {"event": "pull_request"}, {"conclusion": "cancelled"},
                       {"path": "not-paired"}, {"head_repository": {"full_name": "else/where"}}):
            with self.subTest(change=change):
                self.data["actions/runs/17"] = dict(self.run_info, **change)
                with self.assertRaises(ValueError):
                    self.check()

    def test_stale_heads_artifact_and_invalid_id(self):
        self.pack["expired"] = True
        with self.assertRaises(ValueError):
            self.check()
        self.pack["expired"] = False
        self.data["branches/main"]["commit"]["sha"] = BACK
        with self.assertRaises(ValueError):
            self.check()
        for bad in ("../", "0", "123;echo", "4a"):
            with self.assertRaises(ValueError):
                gate.verify(bad, FRONT, BACK, self.data.__getitem__)

    def test_control_is_manual_protected_and_no_untrusted_checkout(self):
        yml = (Path(__file__).resolve().parents[2] / ".github/workflows/cloud-release.yml").read_text()
        for line in ("workflow_dispatch:", "environment: production", "refs/heads/main", "github.actor_id",
                     "github.event.repository.owner.id", "persist-credentials: false", "actions: read"):
            self.assertIn(line, yml)
        self.assertNotIn("pull_request_target", yml)
        self.assertNotIn("secrets.", yml)
