import unittest
from io import StringIO
from pathlib import Path
from tempfile import TemporaryDirectory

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

    def queue(self, branch="backend-main", sha=BACK, trusted=FRONT):
        return gate.automatic("17", branch, sha, trusted, self.data.__getitem__)

    def diff(self, sha, *files, page=1):
        self.data[f"commits/{sha}?per_page=100&page={page}"] = {"sha": sha, "files": list(files)}

    def test_only_application_push_selects_expected_scope_and_identifies_receipt(self):
        for branch, sha, path, mode in (
            ("main", FRONT, "miniprogram/app.js", "wechat"),
            ("main", FRONT, "project.config.json", "wechat"),
            ("backend-main", BACK, "平台程序/admin-ui/src/app.vue", "deploy"),
            ("backend-main", BACK, "平台程序/yudao-platform-server/src/main/java/X.java", "deploy"),
            ("backend-main", BACK, "平台程序/domains/franchise/src/main/resources/app.yml", "deploy"),
        ):
            with self.subTest(path=path):
                self.run_info.update(head_branch=branch, head_sha=sha)
                self.diff(sha, {"filename": path})
                candidate = self.queue(branch, sha)
                self.assertEqual(candidate, (mode, FRONT, BACK, self.pack))
                summary = StringIO()
                gate.report(summary, "17", *candidate)
                for field in (mode, "17", FRONT, BACK, self.pack["digest"], "33"):
                    self.assertIn(field, summary.getvalue())

    def test_infrastructure_docs_and_test_changes_never_queue(self):
        for branch, sha in (("main", FRONT), ("backend-main", BACK)):
            self.run_info.update(head_branch=branch, head_sha=sha)
            self.diff(sha, *({"filename": path} for path in (
                ".github/workflows/cloud-release.yml", "README.md", "scripts/team/release_gate.py",
                "平台程序/deploy/platform/cloud/cloud.py", "平台程序/script/test.py", "平台程序/docs/change.md",
                "平台程序/admin-ui/tests/a.ts", "平台程序/admin-ui/README.md", "miniprogram/foo/README.md",
                "平台程序/yudao-platform-server/src/test/java/X.java")))
            self.assertIsNone(self.queue(branch, sha))

    def test_approval_output_excludes_infrastructure_and_manual_preflight(self):
        with TemporaryDirectory() as folder:
            output, summary = Path(folder, "output"), Path(folder, "summary")
            env = dict(GITHUB_EVENT_NAME="workflow_run", GITHUB_SHA=FRONT, PAIR_RUN="17",
                       SOURCE_BRANCH="backend-main", SOURCE_SHA=BACK,
                       GITHUB_OUTPUT=output, GITHUB_STEP_SUMMARY=summary)
            self.diff(BACK, {"filename": "平台程序/deploy/platform/cloud/cloud.py"})
            gate.main(env, self.data.__getitem__)
            self.assertEqual(output.read_text(), "approve=false\n")
            self.assertIn("无应用变更，已跳过生产发布", summary.read_text())
            self.diff(BACK, {"filename": "平台程序/admin-ui/index.html"})
            gate.main(env, self.data.__getitem__)
            self.assertIn("approve=true\n", output.read_text())
            self.assertIn("deploy", summary.read_text())
            env.update(GITHUB_EVENT_NAME="workflow_dispatch", FRONTEND=FRONT, BACKEND=BACK)
            for mode in ("preflight", "wechat", "deploy", "combined"):
                output.write_text("")
                gate.main(dict(env, MODE=mode), self.data.__getitem__)
                self.assertIn("approve=" + ("false" if mode == "preflight" else "true"), output.read_text())

    def test_event_must_match_trusted_main_and_verified_source(self):
        for args in (("main", FRONT), ("backend-main", FRONT), ("backend-main", BACK, BACK),
                     ("feat/other", BACK)):
            with self.subTest(args=args), self.assertRaises(ValueError):
                self.queue(*args)
        self.data["branches/backend-main"]["protected"] = False
        with self.assertRaises(ValueError):
            self.queue()

    def test_check_all_pages_and_rename_source_and_refuse_wrong_diff(self):
        self.diff(BACK, *[{"filename": "README.md"}] * 100)
        self.diff(BACK, {"filename": "docs/index.html", "previous_filename": "平台程序/admin-ui/index.html"},
                  page=2)
        self.assertEqual(self.queue()[0], "deploy")
        self.data[f"commits/{BACK}?per_page=100&page=2"]["sha"] = FRONT
        with self.assertRaises(ValueError):
            self.queue()

    def test_auto_event_restricted_to_reviewed_main_and_exact_run_name(self):
        yml = (Path(__file__).resolve().parents[2] / ".github/workflows/cloud-release.yml").read_text()
        for clause in ("workflow_run:", "Paired frontend/backend verification", "Paired release rehearsal",
                       "types: [completed]", "branches: [main, backend-main]", "workflow_run.event == 'push'",
                       "workflow_run.conclusion == 'success'", "workflow_run.head_repository.id",
                       "github.event.repository.default_branch == 'main'", "github.ref_protected",
                       "format('V3 queue {0} {1} {2}', github.event.workflow_run.id, github.event.workflow_run.head_branch, github.event.workflow_run.head_sha)",
                       "format('V3 {0} {1} {2} {3}', inputs.mode, inputs.pair_run, inputs.frontend, inputs.backend)",
                       "ref: ${{ github.sha }}", "github.event_name == 'workflow_dispatch'",
                       "environment: production", "needs.check.outputs.approve == 'true'"):
            self.assertIn(clause, yml)
        for forbidden in ("download-artifact", "ref: ${{ github.event.workflow_run", "write", "pull_request_target"):
            self.assertNotIn(forbidden, yml)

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
