import unittest
import hashlib
import json
import zipfile
from io import BytesIO, StringIO
from unittest.mock import patch
from pathlib import Path
from tempfile import TemporaryDirectory

import release_gate as gate

FRONT = "a" * 40
BACK = "b" * 40
PREVIOUS = "c" * 40
STYLE = "平台程序/admin-ui/src/styles/theme.scss"
MINI = "miniprogram/pages/home/index.wxss"


class GateTest(unittest.TestCase):
    def setUp(self):
        self.run_info = dict(id=17, head_branch="backend-main", event="push",
                             head_repository={"full_name": gate.REPO}, head_sha=BACK,
                             path=".github/workflows/paired-release.yml",
                             status="completed", conclusion="success")
        self.pack = dict(name="delivery-lite", id=33, expired=False, digest="sha256:" + "1" * 64)
        mock = patch.object(gate.subprocess, "run", side_effect=self.download)
        self.fetch = mock.start()
        self.addCleanup(mock.stop)
        self.bundle(FRONT, BACK)
        self.data = {
            "branches/main": {"protected": True, "commit": {"sha": FRONT}},
            "branches/backend-main": {"protected": True, "commit": {"sha": BACK}},
            "actions/runs/17": self.run_info,
            "actions/runs/17/artifacts?per_page=100": {"total_count": 1, "artifacts": [self.pack]},
        }

    def bundle(self, front, back):
        stream = BytesIO()
        with zipfile.ZipFile(stream,"w") as archive:
            for name in ("manifest.json", "acceptance.json"):
                archive.writestr(name, json.dumps(dict(frontendCommit=front, backendCommit=back)))
        self.zip = stream.getvalue()
        self.pack.update(size_in_bytes=len(self.zip),digest="sha256:"+hashlib.sha256(self.zip).hexdigest())

    def download(self, args, **options):
        self.assertTrue(args[-1].endswith("/actions/artifacts/33/zip"))
        self.assertLessEqual(options["timeout"],180)
        options["stdout"].write(self.zip)

    def test_stale_untriggered_side_is_rejected_for_both_modes(self):
        for branch, trigger, front, back in (("main", FRONT, FRONT, "c"*40),
                                             ("backend-main", BACK, "d"*40, BACK)):
            self.run_info.update(head_branch=branch,head_sha=trigger)
            self.bundle(front,back)
            self.diff(trigger,{"filename":"miniprogram/app.js" if branch=="main" else "平台程序/admin-ui/src/a.ts"})
            with self.assertRaises(ValueError):
                self.check()
            with self.assertRaises(ValueError):
                self.queue(branch,trigger)

    def test_digest_mismatch_and_unauthenticated_extra_bytes_fail_closed(self):
        self.pack.update(digest="sha256:"+"0"*64)
        with self.assertRaises(ValueError):
            self.check()
        self.bundle(FRONT,BACK)
        self.zip += b"extra"
        with self.assertRaises(ValueError):
            self.check()

    def check(self):
        return gate.verify("17", FRONT, BACK, self.data.__getitem__)

    def queue(self, branch="backend-main", sha=BACK, trusted=FRONT):
        return gate.automatic("17", branch, sha, trusted, self.data.__getitem__)

    def diff(self, sha, *files, page=1):
        self.data[f"commits/{sha}?per_page=100&page={page}"] = {
            "sha": sha, "files": list(files), "parents": [{"sha": PREVIOUS}]}
        branch = "main" if sha == FRONT else "backend-main"
        self.data[f"activity?ref={branch}&per_page=2"] = [
            dict(ref="refs/heads/" + branch, before=PREVIOUS, after=sha, activity_type="pr_merge")]

    def display(self, branch="backend-main"):
        sha, path = (FRONT, MINI) if branch == "main" else (BACK, STYLE)
        self.run_info.update(head_branch=branch, head_sha=sha, run_attempt=1)
        self.data[f"actions/runs?event=push&head_sha={sha}&per_page=100"] = {
            "total_count": 1, "workflow_runs": [self.run_info.copy()]}
        self.diff(sha, dict(filename=path, status="modified", sha="e"*40))
        for commit, blob in ((PREVIOUS, "d"*40), (sha, "e"*40)):
            self.data[f"git/trees/{commit}?recursive=1"] = dict(
                truncated=False, tree=[dict(path=path, mode="100644", type="blob", size=200, sha=blob)])

    def release(self, **overrides):
        with TemporaryDirectory() as folder:
            output, summary = Path(folder, "output"), Path(folder, "summary")
            env = dict(GITHUB_EVENT_NAME="workflow_run", GITHUB_SHA=FRONT, PAIR_RUN="17",
                       SOURCE_BRANCH=self.run_info["head_branch"], SOURCE_SHA=self.run_info["head_sha"],
                       GITHUB_OUTPUT=output, GITHUB_STEP_SUMMARY=summary, GITHUB_RUN_ATTEMPT="1")
            env.update(overrides)
            gate.main(env, self.data.__getitem__)
            return dict(line.split("=", 1) for line in output.read_text().splitlines()), summary.read_text()

    def assert_manual(self, **overrides):
        result, _ = self.release(**overrides)
        expected = {"approve": "true"}
        if overrides.get("MODE") in ("wechat", "combined") or (
                "MODE" not in overrides and self.run_info["head_branch"] == "main"):
            expected["wechat_source"] = "true"
        self.assertEqual(result, expected)

    def test_manual_source_only_for_verified_wechat_and_combined_requests(self):
        for mode in ("wechat", "combined", "deploy", "preflight"):
            request = dict(GITHUB_EVENT_NAME="workflow_dispatch", FRONTEND=FRONT, BACKEND=BACK, MODE=mode)
            output, _ = self.release(**request)
            self.assertEqual(output.get("wechat_source"), "true" if mode in ("wechat", "combined") else None)
            self.assertNotIn("auto_wechat", output)
            self.assertEqual(output["approve"], "false" if mode == "preflight" else "true")
            self.assertNotIn("wechat_source", self.release(**request, GITHUB_RUN_ATTEMPT="2")[0])
        with self.assertRaises(ValueError):
            self.release(GITHUB_EVENT_NAME="workflow_dispatch", FRONTEND=FRONT, BACKEND=BACK,
                         MODE="wechat", GITHUB_SHA=PREVIOUS)

    def test_verified_push_gets_only_its_own_marker_and_dispatch_still_needs_approval(self):
        for branch, mode in (("main", "wechat"), ("backend-main", "deploy")):
            with self.subTest(branch=branch):
                self.display(branch)
                result, summary = self.release()
                self.assertIn("MODE " + mode, summary)
                if mode == "wechat":
                    self.assertEqual(result, {"approve": "false", "auto_wechat": "true", "wechat_source": "true"})
                    self.assertIn("auto-wechat", summary)
                    self.assertIn("不发布正式版", summary)
                    self.assertNotIn("Approve and deploy", summary)
                else:
                    self.assertEqual(result, {"approve": "false", "auto_deploy": "true"})
                    for field in ("auto-deploy", "Run workflow", "累计"):
                        self.assertIn(field, summary)
                rerun, message = self.release(GITHUB_RUN_ATTEMPT="2")
                self.assertEqual(rerun, {"approve": "false"})
                self.assertIn("Run workflow", message)
                self.assertNotIn("Approve and deploy", message)
                self.assert_manual(GITHUB_EVENT_NAME="workflow_dispatch", FRONTEND=FRONT,
                                   BACKEND=BACK, MODE=mode)

    def backend_change(self, name, status="modified", old_name=None, patch_text="+return true;"):
        self.display()
        old = self.data[f"git/trees/{PREVIOUS}?recursive=1"]["tree"]
        new = self.data[f"git/trees/{BACK}?recursive=1"]["tree"]
        old[0]["path"], new[0]["path"] = old_name or name, name
        change = dict(filename=name, sha=new[0]["sha"], status=status, patch=patch_text)
        if status == "added":
            old.clear()
        elif status == "removed":
            change["sha"] = old[0]["sha"]
            new.clear()
        elif status == "renamed":
            change["previous_filename"] = old_name
        self.diff(BACK, change)
        return change

    def test_merged_business_code_needs_no_approval_but_direct_push_does(self):
        root = "平台程序/domains/franchise/src/main/java/"
        for status in ("modified", "added", "removed", "renamed"):
            with self.subTest(status=status):
                self.backend_change(root+"Order.java", status, root+"Old.java" if status == "renamed" else None)
                self.assertEqual(self.release()[0], {"auto_deploy":"true", "approve":"false"})
                self.data["activity?ref=backend-main&per_page=2"][0]["activity_type"] = "push"
                self.assert_manual()
        self.backend_change(STYLE)
        self.data["activity?ref=backend-main&per_page=2"][0]["activity_type"] = "push"
        self.assert_manual()

    def test_database_changes_need_approval_even_when_moved_or_mixed_with_business_code(self):
        root = "平台程序/platform/org/src/main/"
        for path in ("resources/db/migration/pf/V1.sql", "java/db/migration/pf/V2.java",
                     "java/db/callback/Before.java", "resources/db/changelog/master.xml",
                     "resources/schema.SQL", "resources/application-migration.properties"):
            with self.subTest(path=path):
                self.backend_change(root+path, "added")
                self.assert_manual()
                self.backend_change(root+path, "removed")
                self.assert_manual()
                self.backend_change(root+"java/App.java", "renamed", root+path)
                self.assert_manual()
                change = self.backend_change(root+"java/App.java")
                extra = dict(path=root+path, mode="100644", type="blob", size=15, sha="1"*40)
                self.data[f"git/trees/{BACK}?recursive=1"]["tree"].append(extra)
                self.diff(BACK, change, dict(filename=extra["path"], status="added", sha=extra["sha"]))
                self.assert_manual()
        self.backend_change("平台程序/script/patch.ddl", "added")
        self.assert_manual()
        for value in ('+jdbc.execute("ALTER TABLE payments ADD COLUMN seq INT")',
                      '+CREATE UNIQUE INDEX x ON person(id)', '+spring.flyway.enabled=true',
                      '+CREATE TEMPORARY TABLE tmp AS SELECT 1', '+ALTER\\n TABLE t ADD x INT',
                      '+ALTER\n+ TABLE t ADD x INT', None):
            self.backend_change(root+"java/App.java", patch_text=value)
            self.assert_manual()

    def test_release_policy_does_not_widen_pr_auto_merge(self):
        change = self.backend_change("平台程序/yudao-platform-server/src/main/java/Service.java")
        self.assertEqual(gate.policy.classify("backend-main", [change["filename"]]), "manual")
        self.assertEqual(self.release()[0]["auto_deploy"], "true")

    def test_wechat_includes_code_config_additions_removals_and_renames(self):
        for status, path in (("modified", "miniprogram/app.js"), ("modified", "project.config.json"),
                             ("added", "miniprogram/lib/extra.js"), ("removed", "miniprogram/old.json"),
                             ("renamed", "miniprogram/moved.js")):
            with self.subTest(status=status, path=path):
                self.display("main")
                old = self.data[f"git/trees/{PREVIOUS}?recursive=1"]["tree"]
                new = self.data[f"git/trees/{FRONT}?recursive=1"]["tree"]
                old[0]["path"] = new[0]["path"] = path
                change = dict(filename=path, status=status, sha=new[0]["sha"])
                if status == "added":
                    old.clear()
                elif status == "removed":
                    change["sha"] = old[0]["sha"]
                    new.clear()
                elif status == "renamed":
                    change["previous_filename"] = old[0]["path"] = "miniprogram/original.js"
                self.diff(FRONT, change)
                self.assertEqual(self.release()[0], {"approve": "false", "auto_wechat": "true", "wechat_source": "true"})
                self.fetch.assert_called()

    def test_standard_wechat_merge_with_other_files_requires_complete_evidence(self):
        self.display("main")
        diff = self.data[f"commits/{FRONT}?per_page=100&page=1"]
        diff["parents"].append(dict(sha=BACK))
        other = dict(path="scripts/team/release_gate.py", mode="100644", type="blob", size=55, sha="1"*40)
        self.data[f"git/trees/{FRONT}?recursive=1"]["tree"].append(other)
        comparison = dict(status="ahead", base_commit=dict(sha=PREVIOUS),
                          merge_base_commit=dict(sha=PREVIOUS), commits=[dict(sha=FRONT)],
                          files=diff["files"].copy())
        self.data[f"compare/{PREVIOUS}...{FRONT}"] = comparison
        self.assert_manual()
        comparison["files"].append(dict(filename=other["path"], status="added", sha=other["sha"]))
        self.assertEqual(self.release()[0], {"approve": "false", "auto_wechat": "true", "wechat_source": "true"})
        comparison["files"] *= 150
        self.assert_manual()

    def test_wechat_rejects_ambiguous_or_invalid_evidence(self):
        for bad in (dict(status="added"), dict(status="renamed"), dict(status="removed"),
                    dict(status="unknown"), dict(sha="2"*40), dict(previous_filename="stray")):
            with self.subTest(bad=bad):
                self.display("main")
                self.data[f"commits/{FRONT}?per_page=100&page=1"]["files"][0].update(bad)
                self.assert_manual()
        for revision in (PREVIOUS, FRONT):
            self.display("main")
            self.data[f"git/trees/{revision}?recursive=1"]["tree"][0]["mode"] = "120000"
            self.assert_manual()
            self.display("main")
            self.data[f"git/trees/{revision}?recursive=1"]["truncated"] = True
            self.assert_manual()
        self.display("main")
        self.data["activity?ref=main&per_page=2"][0]["activity_type"] = "force_push"
        self.assert_manual()
        self.display("main")
        self.data[f"actions/runs?event=push&head_sha={FRONT}&per_page=100"]["total_count"] = 2
        self.assert_manual()
        self.display("main")
        self.run_info["run_attempt"] = 2
        self.assert_manual()

    def test_only_modified_regular_files_and_no_collateral_changes(self):
        for change in (dict(status="added"), dict(status="removed"), dict(status="renamed"),
                       dict(previous_filename=MINI), dict(sha="f"*40), dict(status=None)):
            with self.subTest(change=change):
                self.display()
                self.data[f"commits/{BACK}?per_page=100&page=1"]["files"][0].update(change)
                self.assert_manual()
        for extra in ("README.md", "平台程序/admin-ui/src/index.ts", ".github/workflows/backend-ci.yml"):
            with self.subTest(extra=extra):
                self.display()
                self.data[f"commits/{BACK}?per_page=100&page=1"]["files"].append(
                    dict(filename=extra, status="modified", sha="1"*40))
                self.assert_manual()

    def test_truncated_or_mismatched_trees_and_modes_fall_back_to_approval(self):
        for commit in (PREVIOUS, BACK):
            for change in (dict(mode="120000"), dict(mode="100755"), dict(type="commit"),
                           dict(size=2**22), dict(path="missing")):
                with self.subTest(commit=commit, change=change):
                    self.display()
                    self.data[f"git/trees/{commit}?recursive=1"]["tree"][0].update(change)
                    self.assert_manual()
            self.display()
            self.data[f"git/trees/{commit}?recursive=1"]["truncated"] = True
            self.assert_manual()
        self.display()
        self.data[f"git/trees/{BACK}?recursive=1"]["tree"].append(
            dict(path="platform/other", mode="100644", type="blob", size=10, sha="f"*40))
        self.assert_manual()

    def test_ambiguous_source_never_issues_auto_marker(self):
        runs = f"actions/runs?event=push&head_sha={BACK}&per_page=100"
        activity = "activity?ref=backend-main&per_page=2"
        for change in (dict(activity_type="force_push"), dict(after=FRONT), dict(before=FRONT),
                       dict(ref="refs/heads/main")):
            self.display()
            self.data[activity][0].update(change)
            self.assert_manual()
        self.display()
        self.data[f"commits/{BACK}?per_page=100&page=1"]["parents"].append(dict(sha=FRONT))
        self.assert_manual()
        self.display()
        self.data[runs]["total_count"] = 2
        self.assert_manual()
        self.data[runs]["workflow_runs"].append(dict(self.run_info, id=18))
        self.assert_manual()
        self.display()
        self.run_info["run_attempt"] = 2
        self.assert_manual()
        self.display()
        del self.data[activity]
        self.assert_manual()

    def test_standard_pr_merge_compares_the_complete_push_to_its_first_parent(self):
        self.display()
        diff = self.data[f"commits/{BACK}?per_page=100&page=1"]
        diff["parents"].append(dict(sha=FRONT))
        comparison = dict(status="ahead", base_commit=dict(sha=PREVIOUS),
                          merge_base_commit=dict(sha=PREVIOUS), commits=[dict(sha=BACK)],
                          files=diff["files"].copy())
        self.data[f"compare/{PREVIOUS}...{BACK}"] = comparison
        self.assertEqual(self.release()[0].get("auto_deploy"), "true")
        comparison["files"].append(dict(filename="平台程序/admin-ui/src/payment.ts"))
        self.assert_manual()
        comparison["files"].pop()
        comparison["merge_base_commit"]["sha"] = FRONT
        self.assert_manual()
        comparison["merge_base_commit"]["sha"] = PREVIOUS
        self.data["activity?ref=backend-main&per_page=2"][0]["activity_type"] = "push"
        self.assert_manual()

    def test_later_pages_and_distinct_files_cannot_hide_a_manual_change(self):
        self.display()
        self.diff(BACK, *[dict(filename=STYLE, status="modified", sha="e"*40)] * 100)
        self.diff(BACK, dict(filename="平台程序/admin-ui/src/payment.ts"), page=2)
        self.assert_manual()
        self.display()
        for revision, blob in ((BACK, "1"*40), (PREVIOUS, "2"*40)):
            self.data[f"git/trees/{revision}?recursive=1"]["tree"].append(
                dict(path="other.js", mode="100644", type="blob", size=100, sha=blob))
        self.assert_manual()

    def test_fixed_job_names_and_no_deployment_rights_on_auto_marker(self):
        workflow = (Path(__file__).resolve().parents[2] / ".github/workflows/cloud-release.yml").read_text()
        jobs = workflow.split("jobs:\n")[1]
        self.assertIn("  approve:\n    name: approve\n", jobs)
        self.assertEqual(jobs.count("environment: production"), 1)
        for branch, kind, other in (("backend-main", "deploy", "wechat"), ("main", "wechat", "deploy")):
            self.assertIn(f"  auto-{kind}:\n    name: auto-{kind}\n", jobs)
            marker = jobs.split(f"  auto-{kind}:\n")[1].split("\n  auto-")[0].split("\n  approve:")[0]
            self.assertIn("github.event_name == 'workflow_run'", marker)
            self.assertIn(f"github.event.workflow_run.head_branch == '{branch}'", marker)
            self.assertIn(f"needs.check.outputs.auto_{kind} == 'true'", marker)
            self.assertIn(f"needs.check.outputs.auto_{other} != 'true'", marker)
            self.assertIn("needs.check.outputs.approve == 'false'", marker)
            self.assertIn("permissions: {}", marker)
            self.assertNotIn("environment:", marker)
            self.assertNotIn("uses:", marker)
            self.assertIn("auto_" + kind + ": ${{ steps.gate.outputs.auto_" + kind + " }}", jobs)

    def test_wechat_archive_uses_a_sparse_checkout_and_the_verified_commit(self):
        yml = (Path(__file__).resolve().parents[2] / ".github/workflows/cloud-release.yml").read_text()
        check = yml.split("  check:\n", 1)[1].split("\n  auto-deploy:", 1)[0]
        before_checkout = check.split("uses: actions/checkout@", 1)[0]
        self.assertIn("git version", before_checkout)
        self.assertIn('printf \'%s\\n\' 2.28.0 "$version" | sort -VC', before_checkout)
        self.assertIn("sparse-checkout-cone-mode: false", check)
        patterns = check.split("sparse-checkout: |\n")[1].split("      - name:", 1)[0].split()
        self.assertEqual(patterns, ["/.gitattributes", "/scripts/team/policy.py",
                                    "/scripts/team/release_gate.py", "/miniprogram/", "/project.config.json"])
        steps = check.split("run: python3 -I -B scripts/team/release_gate.py", 1)[1]
        self.assertEqual(steps.count("      - name: "), 2)
        archive, upload = (steps + "\n").split("      - name: ")[1:]
        for step in (archive, upload):
            self.assertIn("if: steps.gate.outputs.wechat_source == 'true'", step)
            self.assertNotIn("GH_TOKEN", step)
        self.assertNotIn("git archive", archive)
        for field in ("shell: bash", 'GIT_NO_LAZY_FETCH: "1"',
                      'git diff --quiet "$GITHUB_SHA" -- miniprogram project.config.json',
                      'git ls-tree -rz --name-only "$GITHUB_SHA" -- miniprogram project.config.json |',
                      'tar --null --no-recursion --transform="s,^,zhongshu-ai-platform-v3-${GITHUB_SHA}/,"',
                      '-czf "$RUNNER_TEMP/wechat-source.tar.gz" -T -'):
            self.assertIn(field, archive)
        self.assertIn("uses: actions/upload-artifact@330a01c490aca151604b8cf639adc76d48f6c5d4", upload)
        for field in ("name: wechat-source", "path: ${{ runner.temp }}/wechat-source.tar.gz",
                      "if-no-files-found: error", "retention-days: 1", "compression-level: 0"):
            self.assertIn(field + "\n", upload)
        self.assertEqual(yml.count("uses: actions/upload-artifact@"), 1)

    def test_only_application_push_selects_expected_scope_and_identifies_receipt(self):
        for branch, sha, path, mode in (
            ("main", FRONT, "miniprogram/app.js", "wechat"),
            ("main", FRONT, "project.config.json", "wechat"),
            ("backend-main", BACK, "平台程序/admin-ui/src/app.vue", "deploy"),
            ("backend-main", BACK, "平台程序/admin-ui/clone-upload.html", "deploy"),
            ("backend-main", BACK, "平台程序/yudao-platform-server/src/main/java/X.java", "deploy"),
            ("backend-main", BACK, "平台程序/domains/franchise/src/main/resources/app.yml", "deploy"),
        ):
            with self.subTest(path=path):
                self.run_info.update(head_branch=branch, head_sha=sha)
                self.diff(sha, {"filename": path})
                candidate = self.queue(branch, sha)
                self.assertEqual(candidate, (mode, FRONT, BACK, self.pack, "manual"))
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
