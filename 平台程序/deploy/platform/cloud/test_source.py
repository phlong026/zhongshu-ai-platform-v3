import unittest
from unittest.mock import Mock
import github_source as src


F, B = "a" * 40, "b" * 40


def run(branch, sha, path, num):
    return dict(head_repository={"id": src.REPO_ID}, head_sha=sha, head_branch=branch, event="push",
                status="completed", conclusion="success", path=".github/workflows/" + path + ".yml",
                id=num, run_attempt=1, created_at="2026-12-20T00:01:00Z")


class Origin(unittest.TestCase):
    def setUp(self):
        self.ci = run("main", F, "frontend-ci", 6)
        self.pair = run("backend-main", B, "paired-release", 7)
        self.results = [self.ci, run("backend-main", B, "backend-ci", 8), self.pair]
        self.artifact = dict(name="delivery-lite", expired=False, size_in_bytes=60, id=20,
                             digest="sha256:" + "a" * 64)
        self.api = Mock()
        self.api.listing.side_effect = lambda path, field: ([self.artifact] if field=="artifacts"
                                                           else [w for w in self.results if w["head_sha"] in path])

    def test_pair_and_both_cis_required(self):
        self.assertEqual(src.candidate(self.api, F, B)["run"], 7)
        self.ci["conclusion"] = "failure"
        with self.assertRaises(src.Block):
            src.candidate(self.api, F, B)

    def test_untrusted_source_and_stale_build(self):
        for k, value in (("event", "pull_request"), ("head_branch", "other"),
                         ("head_repository", {"id": 1}), ("head_sha", F), ("status", "queued")):
            self.results[-1] = dict(self.pair, **{k: value})
            with self.assertRaises(src.Block):
                src.candidate(self.api, F, B)

    def test_run_identity_and_artifact(self):
        with self.assertRaises(src.Block):
            src.candidate(self.api, F, B, 5)
        self.artifact["expired"] = True
        with self.assertRaises(src.Block):
            src.candidate(self.api, F, B)

    def test_download_host(self):
        for url in ("http://host.blob.core.windows.net/a", "https://bad.org",
                    "https://example.com/a", "https://a.blob.core.windows.net.evil.org",
                    "https://user@a.blob.core.windows.net/x", "https://a.blob.core.windows.net:85"):
            with self.assertRaises(src.Block):
                src.validate_url(url)
        src.validate_url("https://a.blob.core.windows.net/some-file")

    def test_review_requires_owner_and_production(self):
        rows = [dict(state="approved", user={"id":src.OWNER}, environments=[{"name":"production", "id":31741320922}])]
        self.assertTrue(src.approved(rows))
        rows[0]["user"]["id"] = 10
        self.assertFalse(src.approved(rows))
        rows[0]["user"]["id"] = src.OWNER
        rows[0]["environments"] = [{"name":"dev"}]
        self.assertFalse(src.approved(rows))

    def test_title_bound_to_current_pair_and_strict_mode(self):
        valid = dict(head_repository={"id":src.REPO_ID}, head_sha=F, head_branch="main", event="workflow_dispatch",
            conclusion="success", status="completed", path=".github/workflows/cloud-release.yml",
            actor={"id":src.OWNER}, triggering_actor={"id":src.OWNER}, run_attempt=1,
            display_title="V3 deploy 7 "+F+" "+B, id=77)
        self.assertEqual(src.request(valid,F,B), ("deploy",7))
        for change in ({"event":"pull_request"},{"actor":{"id":1}},{"head_sha":B},
                       {"display_title":"V3 shell 7 "+F+" "+B},{"run_attempt":2}):
            self.assertIsNone(src.request(dict(valid, **change),F,B))
        self.assertIsNone(src.request(valid,F,F))

    def test_cannot_reuse_ambiguous_or_recreated_environment_approval(self):
        row = dict(user={"id":src.OWNER}, environments=[{"name":"production", "id":31741320922}], state="approved")
        self.assertFalse(src.approved([row,dict(row,state="rejected")]))
        self.assertFalse(src.approved([row, row]))
        self.assertFalse(src.approved([dict(row,environments=[{"name":"production", "id":1}])]))

    def test_queue_bound_to_push_branch_revision_and_protected_main(self):
        row = dict(head_repository={"id":src.REPO_ID}, head_sha=F, head_branch="main", event="workflow_run",
                   conclusion="success", status="completed", path=src.CONTROL, actor={"id":5},
                   triggering_actor={"id":5}, run_attempt=1, id=77)
        for branch, sha, mode in (("main",F,"wechat"), ("backend-main",B,"deploy")):
            row.update(display_title=f"V3 queue 7 {branch} {sha}")
            self.assertEqual(src.request(row,F,B), (mode,7))
            for change in ({"head_sha":B}, {"run_attempt":2}, {"event":"workflow_dispatch"},
                           {"display_title":f"V3 queue 7 {branch} {'e'*40}"}):
                self.assertIsNone(src.request(dict(row,**change),F,B))
