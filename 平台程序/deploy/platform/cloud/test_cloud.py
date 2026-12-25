import hashlib
import json
import tempfile
from pathlib import Path
import unittest
from unittest.mock import Mock, patch
import cloud
import github_source as src

FRONT, BACK = "a"*40, "b"*40
PAIR = (FRONT, BACK)
PKG = dict(frontend=FRONT, backend=BACK, id=123, run=333, digest="5"*64, size=100, attempt=1)


class CloudTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.api = Mock()
        for name, path in (("STATE", self.home), ("GH", self.home/"missing"),
                           ("RELEASES",self.home/"releases")):
            patcher = patch.object(cloud, name, path)
            patcher.start()
            self.addCleanup(patcher.stop)

    def test_default_no_credential_no_network_or_deploy(self):
        with patch.object(src, "heads") as heads, patch.object(cloud, "activate") as activate:
            result = cloud.poll()
        self.assertEqual(result["status"], "github_credentials_pending")
        heads.assert_not_called()
        activate.assert_not_called()

    def test_missing_wechat_credential_never_executes_sdk(self):
        with patch.object(cloud, "WX", self.home/"missing"), patch.object(cloud, "command") as cmd:
            self.assertEqual(cloud.upload(self.api, PKG, self.home/"lite.zip", "new")["status"], "wechat_pending")
            cmd.assert_not_called()
            self.api.copy.assert_not_called()

    def test_gate_rejects_non_approved_request_and_old_response(self):
        fake = dict(id=291, path=src.CONTROL, created_at="2099-12-01T00:00:00Z")
        self.api.get.return_value = {"workflow_runs": [fake]}
        with patch.object(src, "request", return_value=("deploy", 72)):
            self.assertIsNone(cloud.intent(self.api, PAIR, 0, set()))
        fake["created_at"] = "2020-01-01T00:00:00Z"
        with patch.object(src, "request", return_value=("deploy", 72)):
            self.assertIsNone(cloud.intent(self.api, PAIR, 2200000000, set()))

    def test_same_pair_cannot_replace_receipt(self):
        cloud.once("r-17")
        with self.assertRaises((FileExistsError, src.Block)):
            cloud.once("r-17")

    def test_failed_preflight_never_deploys(self):
        with patch.object(cloud, "run_executor", side_effect=RuntimeError) as run:
            with self.assertRaises(RuntimeError):
                cloud.activate(self.api, PKG, self.home, "r-18")
            self.assertEqual([c.args[1] for c in run.call_args_list], ["preflight"])

    def test_head_change_after_preflight_cancels_release(self):
        with patch.object(src, "heads", return_value=(BACK, BACK)), patch.object(cloud, "run_executor") as run:
            with self.assertRaises(src.Block):
                cloud.activate(self.api, PKG, self.home, "r-19")
            self.assertEqual([c.args[1] for c in run.call_args_list], ["preflight"])

    def test_superseded_before_cutover_exits_cleanly_but_real_blocks_still_fail(self):
        def preflight():
            return cloud.activate(self.api, PKG, self.home, "r-19")

        with patch.object(cloud.os, "geteuid", return_value=0), patch.object(cloud.os, "umask"), \
                patch.object(cloud, "poll", side_effect=preflight), patch("builtins.print"), \
                patch.object(cloud, "run_executor"), patch.object(cloud, "backup") as backup, \
                patch.object(src, "heads", return_value=(BACK, BACK)) as heads:
            self.assertEqual(cloud.main(), 0)
            status = json.loads((self.home/"status.json").read_bytes())
            self.assertEqual((status["status"], status["reason"]), ("skipped", "stale_heads"))
            for reason in ("branch_not_protected", "obsolete_approval", "artifact_digest_changed"):
                heads.side_effect = src.Block(reason)
                self.assertEqual(cloud.main(), 1)
                status = json.loads((self.home/"status.json").read_bytes())
                self.assertEqual((status["status"], status["reason"]), ("blocked", reason))
            backup.assert_not_called()
            self.assertFalse((self.home/"inflight.json").exists())

    def test_poll_waits_without_consuming_the_request_and_resumes_after_ci(self):
        cloud.GH.touch()
        front = dict(head_repository={"id": src.REPO_ID}, head_sha=FRONT, head_branch="main", event="push",
                     path=".github/workflows/frontend-ci.yml", id=10, status="completed", conclusion="success")
        back = dict(front, head_sha=BACK, head_branch="backend-main", path=".github/workflows/backend-ci.yml",
                    id=11, status="in_progress", conclusion=None)
        pair = dict(back, path=src.PAIR, id=333, run_attempt=1, status="completed", conclusion="success")
        request = self.home/"request-77.json"
        status = self.home/"status.json"
        with patch.object(cloud.os, "geteuid", return_value=0), patch.object(cloud.os, "umask"), \
                patch.object(cloud, "poll", side_effect=lambda: cloud.reconcile(self.api)), patch("builtins.print"), \
                patch.object(src, "heads", return_value=PAIR), patch.object(cloud, "live") as live, \
                patch.object(cloud, "intent", return_value=("auto_release", 333, "request-77")), \
                patch.object(cloud.trust, "check_control") as trust, patch.object(cloud, "delivery") as delivery, \
                patch.object(cloud, "release_plan", return_value=("unchanged", "control", "control")):
            self.api.listing.side_effect = [[front], [back, pair]]
            self.assertEqual(cloud.main(), 0)
            result = json.loads(status.read_bytes())
            self.assertEqual((result["status"], result["reason"], result["ci_run"], result["ci_status"]),
                             ("waiting_ci", "backend-ci_pending", 11, "in_progress"))
            self.assertFalse(request.exists() or list(self.home.glob("pair-*.json")))
            self.assertFalse(list(self.home.glob("*.started")) or (self.home/"inflight.json").exists())
            live.assert_not_called()
            trust.assert_not_called()
            delivery.assert_not_called()

            back.update(status="completed", conclusion="failure")
            self.api.listing.side_effect = [[front], [back, pair]]
            self.assertEqual(cloud.main(), 1)
            self.assertEqual(json.loads(status.read_bytes())["status"], "blocked")
            self.assertFalse(request.exists())

            back.update(conclusion="success")
            artifact = dict(name="delivery-lite", id=20, expired=False, size_in_bytes=60,
                            digest="sha256:" + "a"*64, workflow_run=dict(id=333, head_sha=BACK))
            index = dict(artifact, name="delivery-index", id=21)
            self.api.listing.side_effect = [[front], [back, pair], [artifact, index]]
            self.assertEqual(cloud.main(), 0)
            self.assertEqual(json.loads(request.read_bytes())["status"], "unchanged")
            trust.assert_called_once_with(self.api, PAIR)
            delivery.assert_not_called()

    def test_unapproved_only_preflights_including_display_changes(self):
        for mini in ("manual", "none", "auto", "unknown"):
            for backend in ("manual", "none", "auto"):
                expected = "unchanged" if mini == backend == "none" else "preflight"
                self.assertEqual(cloud.choose(mini, backend), expected)

    def test_rule_for_symlink_or_removed_file(self):
        self.api.get.return_value = {"status":"ahead", "files":[{"status":"removed","filename":"README.md"}]}
        self.assertEqual(cloud.classification(self.api, "main", BACK, FRONT), "manual")

    def test_manual_must_be_recent_explicit_and_tied_to_exact_candidate(self):
        a = {"id": 9, "path":src.CONTROL, "created_at":"2026-12-22T12:00:00Z"}
        self.api.get.side_effect = [{"workflow_runs":[a]}, []]
        with patch.object(src, "request", return_value=("deploy", 38)):
            with self.assertRaises(src.Block):
                cloud.intent(self.api, PAIR, 1797940810, set())

    def test_backup_incomplete_does_not_touch_runtime(self):
        with patch.object(src, "heads", return_value=PAIR), patch.object(cloud, "backup", side_effect=RuntimeError), \
                patch.object(cloud, "run_executor") as run:
            with self.assertRaises(RuntimeError):
                cloud.activate(self.api, PKG, self.home, "r-22")
            self.assertEqual([c.args[1] for c in run.call_args_list], ["preflight"])

    def test_credential_cannot_reanimate_a_request_from_before_enrollment(self):
        now = 1797940810
        self.api.get.return_value = {"workflow_runs": [dict(path=src.CONTROL, id=1,
            created_at="2026-12-22T12:00:00Z")]}
        with patch.object(src, "request", return_value=("preflight", 1)):
            self.assertIsNone(cloud.intent(self.api, PAIR, now, set(), since=now-1))

    def test_only_current_approved_request_can_cut_over_after_backup(self):
        cloud.GH.touch()
        with patch.object(src, "heads", return_value=PAIR), patch.object(cloud, "backup"), \
                patch.object(src, "candidate", return_value=PKG), patch.object(cloud, "run_executor") as run, \
                patch.object(cloud, "intent", return_value=None), patch.object(cloud, "once") as marked:
            with self.assertRaisesRegex(src.Block, "obsolete_approval"):
                cloud.activate(self.api, PKG, self.home, "request-11", "deploy")
            self.assertEqual([call.args[1] for call in run.call_args_list], ["preflight"])
            marked.assert_not_called()

    def test_atomic_pair_receipt_is_authoritative_after_restart(self):
        cloud.GH.touch()
        receipt = dict(PKG, request="request-77", status="wechat_pending", backend_status="deployed")
        cloud.save(self.home / ("pair-"+"-".join(PAIR)+".json"),receipt)
        with patch.object(src, "heads", return_value=PAIR), patch.object(cloud, "intent",
                return_value=("combined",333,"request-77")), patch.object(src,"candidate") as fetch:
            self.assertEqual(cloud.reconcile(self.api), receipt)
            fetch.assert_not_called()

    def test_an_ambiguous_cutover_stops_the_next_request(self):
        cloud.GH.touch()
        cloud.save(self.home/"inflight.json", {"request":"request-1"})
        with patch.object(src,"heads",return_value=PAIR), patch.object(cloud,"intent",return_value=None):
            with self.assertRaisesRegex(src.Block, "manual_reconciliation_required"):
                cloud.reconcile(self.api)

    def test_backend_deployment_tools_alone_do_not_require_a_runtime_cutover_before_wechat(self):
        files = [{"status":"modified","filename":name} for name in
                 ("README.md",".github/workflows/backend-ci.yml","平台程序/deploy/platform/cloud/cloud.py")]
        self.api.get.return_value = {"status":"ahead","files":files}
        self.assertEqual(cloud.classification(self.api,"backend-main",BACK,FRONT),"control")
        self.assertEqual(cloud.choose("none", "control"), "preflight")
        files.append({"status":"modified","filename":"平台程序/yudao-platform-server/src/main/App.java"})
        with patch.dict("sys.modules", policy=Mock(**{"classify.return_value":"manual"})):
            self.assertEqual(cloud.classification(self.api,"backend-main",BACK,FRONT),"manual")

    def test_reviewed_restore_tools_and_isolated_tests_do_not_change_the_running_api(self):
        tools = ["平台程序/script/release-rehearsal/finance_recovery.py", "平台程序/deploy/platform/README.md",
                 "平台程序/domains/orders/src/test/java/OrderTest.java", "平台程序/deploy/platform/ops.py",
                 "平台程序/deploy/platform/postgres-policy.sql"]
        files = [dict(status="modified", filename=name) for name in tools]
        self.api.get.return_value = dict(status="ahead", files=files)
        with patch.dict("sys.modules", policy=Mock(**{"classify.return_value":"manual"})):
            self.assertEqual(cloud.classification(self.api, "backend-main", BACK, FRONT), "control")
            files.append(dict(status="added", filename="平台程序/domains/orders/src/main/resources/db/migration/V1.sql"))
            self.assertEqual(cloud.classification(self.api, "backend-main", BACK, FRONT), "manual")

    def test_no_key_holds_approved_wechat_and_never_calls_deploy(self):
        cloud.GH.touch()
        self.api.download.side_effect = lambda pkg,path:path.write_bytes(b"verified")
        root = self.home/"staging"
        root.mkdir()
        with patch.object(src,"heads",return_value=PAIR), patch.object(src,"candidate",return_value=PKG), \
                patch.object(cloud,"intent",return_value=("wechat",333,"request-89")), \
                patch.object(cloud.trust,"check_control"),patch.object(cloud.trust,"verify"), \
                patch.object(cloud,"live",return_value=dict(frontend=FRONT,backend=BACK)), \
                patch.object(cloud,"classification",side_effect=["manual","control"]), \
                patch.object(src,"trees",return_value=("tree","web")),patch.object(cloud,"stage",return_value=root), \
                patch.object(cloud,"WX",self.home/"missing"),patch.object(cloud,"run_executor") as run:
            self.assertEqual(cloud.reconcile(self.api)["wechat_status"], "wechat_pending")
            self.assertEqual(cloud.reconcile(self.api)["status"], "wechat_pending")
            run.assert_called_once_with(root,"preflight")
            self.assertFalse(root.exists())
            self.api.copy.assert_not_called()

    def test_new_skipped_control_run_cannot_fall_back_to_prior_approval(self):
        now = 1797940810
        earlier = dict(path=src.CONTROL, id=11, created_at="2026-12-22T12:00:00Z", event="workflow_dispatch",
                       head_repository={"id":src.REPO_ID}, head_branch="main", head_sha=FRONT, status="completed",
                       conclusion="success", actor={"id":src.OWNER}, triggering_actor={"id":src.OWNER},
                       run_attempt=1, display_title=f"V3 deploy 77 {FRONT} {BACK}")
        newer = dict(earlier, id=12, conclusion="skipped")
        self.api.get.side_effect = [
            {"workflow_runs":[earlier, newer]},
            [dict(user={"id":src.OWNER}, state="approved", environments=[{"name":"production","id":src.PRODUCTION}])],
            {"updated_at":"2026-12-22T11:59:59Z"}]
        self.assertIsNone(cloud.intent(self.api,PAIR,now,set()))
        self.assertEqual(self.api.get.call_count, 1)

    def test_approved_request_reuses_verified_archive_and_rechecks_trust(self):
        cache = self.home / "delivery.zip"
        self.api.download.side_effect = lambda pkg,path:path.write_bytes(b"verified")
        with patch.object(cloud.trust,"verify") as verify:
            self.assertEqual(cloud.delivery(self.api,PKG,self.home,None),cache)
            self.assertEqual(cloud.delivery(self.api,PKG,self.home,PKG),cache)
            self.assertEqual(verify.call_count,2)
            self.assertEqual(verify.call_args.args[-1],cache)
            self.api.download.assert_called_once()
            verify.side_effect = src.Block("artifact_digest_changed")
            with self.assertRaises(src.Block):
                cloud.delivery(self.api,PKG,self.home,PKG)

    def test_archive_survives_interruption_before_first_receipt_only_after_full_revalidation(self):
        cache = self.home / "delivery.zip"
        content = b"original release"
        pkg = dict(PKG, size=len(content), digest=hashlib.sha256(content).hexdigest())
        cache.write_bytes(content)
        self.api.download.side_effect = lambda pkg, path: path.write_bytes(content)
        with patch.object(cloud.trust, "verify") as verify:
            self.assertEqual(cloud.delivery(self.api, pkg, self.home, None), cache)
            verify.assert_called_once_with(self.api, pkg, cache)
            self.api.download.assert_not_called()
            verify.side_effect = src.Block("pair_run_mismatch")
            with self.assertRaisesRegex(src.Block, "pair_run_mismatch"):
                cloud.delivery(self.api, pkg, self.home, None)
            self.api.download.assert_not_called()

    def test_unrelated_cache_with_same_size_and_no_receipt_is_replaced_after_verification(self):
        cache = self.home / "delivery.zip"
        cache.write_bytes(b"old")
        pkg = dict(PKG, size=3, digest=hashlib.sha256(b"new").hexdigest())
        self.api.download.side_effect = lambda pkg, path: path.write_bytes(b"new")
        with patch.object(cloud.trust, "verify") as verify:
            self.assertEqual(cloud.delivery(self.api, pkg, self.home, None), cache)
            verify.assert_called_once_with(self.api, pkg, self.home / "incoming.zip")
            self.api.download.assert_called_once()
            self.assertEqual(cache.read_bytes(), b"new")

    def test_restart_accepts_new_pid_only_for_identical_live_artifacts(self):
        folder = cloud.RELEASES/"current"
        folder.mkdir(parents=True)
        jar = folder/"platform.jar"
        web = folder/"web"
        record = dict(active_jar=str(jar),pid=101,source=BACK,main_merge_commit=FRONT,
                      jar_sha256="1"*64,web={"path":str(web)},flyway_signature="ok")
        manifest = dict(commit=BACK,main_merge_commit=FRONT,jar_sha256="1"*64,web_index_sha256="2"*64)
        cloud.save(folder/"deployment.json",record)
        cloud.save(folder/"manifest.json",manifest)
        ex = Mock()
        ex.active_api.return_value = (205,jar)
        ex.live_web_predecessor.return_value = dict(path=web,index_sha256="2"*64)
        ex.digest.return_value = "1"*64
        with patch.dict("sys.modules",release_executor=ex):
            self.assertEqual(cloud.live()["pid"],205)
            ex.digest.return_value = "3"*64
            with self.assertRaisesRegex(src.Block,"production_drift"):
                cloud.live()


class ReleaseTierTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.api = Mock()
        for name, path in (("STATE", self.home), ("GH", self.home/"gh"), ("WX", self.home/"wx"),
                           ("UPLOAD", self.home/"sdk"), ("RELEASES", self.home)):
            p = patch.object(cloud, name, path)
            p.start()
            self.addCleanup(p.stop)
        cloud.GH.touch()
        self.previous = dict(frontend=FRONT, backend="c"*40, old_jar="e"*64)
        self.pending = dict(head_repository={"id": src.REPO_ID}, head_sha=FRONT, head_branch="main",
                            path=src.CONTROL, event="workflow_run", status="completed", conclusion="success",
                            run_attempt=1, id=77, created_at="2026-12-22T12:00:00Z",
                            display_title=f"V3 queue 333 backend-main {BACK}")
        self.source = dict(updated_at="2026-12-22T11:59:59Z", head_sha=BACK, head_branch="backend-main",
                           path=src.PAIR, event="push", id=333, status="completed", conclusion="success",
                           head_repository={"id":src.REPO_ID}, repository={"id":src.REPO_ID}, run_attempt=1)

    def test_either_completion_order_uses_newest_pair_and_checks_both_sides(self):
        # GitHub starts workflow_run in completion order. The higher queue ID
        # can belong to the older pairing, even when both heads are unchanged.
        for first in ("main", "backend-main"):
            for late in (True, False):
                with self.subTest(first=first, late=late):
                    sha = FRONT if first == "main" else BACK
                    other, second = ("backend-main", BACK) if first == "main" else ("main", FRONT)
                    newest = dict(self.pending, id=76 if late else 78, display_title=f"V3 queue 334 {first} {sha}")
                    earlier = dict(self.pending, display_title=f"V3 queue 333 {other} {second}")
                    source = dict(self.source, id=334, head_branch=first, head_sha=sha)
                    reviews = [[], []] if first == "main" else [[]]
                    self.api.get.side_effect = [{"workflow_runs": [earlier, newest]}, *reviews, source]
                    with patch.object(src, "queue_job", return_value=True):
                        self.assertEqual(cloud.intent(self.api, PAIR, 1797940810, set()),
                                         ("auto_release", 334, "request-" + str(newest["id"])))

    def test_schema_approval_for_this_pair_survives_a_later_frontend_queue(self):
        front = dict(self.pending, id=78, display_title=f"V3 queue 334 main {FRONT}")
        reviews = [dict(user={"id":src.OWNER}, state="approved",
                        environments=[{"id":src.PRODUCTION, "name":"production"}])]
        self.api.get.side_effect = [{"workflow_runs":[front,self.pending]}, reviews, reviews, self.source]
        with patch.object(src, "queue_job", return_value=True) as check:
            self.assertEqual(cloud.intent(self.api, PAIR, 1797940810, {78}), ("schema_release",333,"request-77"))
            check.assert_called_once_with(self.api, self.pending, "deploy", schema_approved=True)

    def test_late_stale_automatic_result_does_not_mask_current_pair_or_revive_manual(self):
        stale = dict(self.pending, id=80, conclusion="failure")
        previous = dict(self.pending, id=75, event="workflow_dispatch")
        self.api.get.side_effect = [{"workflow_runs":[self.pending, stale]}, [], self.source]
        with patch.object(src, "queue_job", return_value=True):
            self.assertEqual(cloud.intent(self.api, PAIR, 1797940810, set()), ("auto_release",333,"request-77"))
        for rows in ([stale,previous], [self.pending, dict(previous, id=79, status="waiting")]):
            self.api.get.side_effect = [{"workflow_runs":rows}]
            self.assertIsNone(cloud.intent(self.api, PAIR, 1797940810, set()))

    def test_successful_skip_cannot_mask_the_valid_pair_or_reactivate_manual_approval(self):
        skipped = dict(self.pending, id=78, display_title=f"V3 queue 334 backend-main {BACK}")
        manual = dict(self.pending, id=76, event="workflow_dispatch", actor=dict(id=src.OWNER),
                      triggering_actor=dict(id=src.OWNER), display_title=f"V3 preflight 332 {FRONT} {BACK}")

        def jobs(number, marker):
            return [dict(name=name, run_id=number, head_sha=FRONT, status="completed", conclusion=result)
                    for name, result in (("check", "success"), ("auto-release", marker), ("approve", "skipped"))]

        skip_jobs = jobs(78, "skipped")
        for rows in ([skipped, self.pending], [self.pending, skipped]):
            self.api.get.side_effect = [{"workflow_runs": rows}, [], [], self.source]
            self.api.listing.side_effect = [skip_jobs, jobs(77, "success")]
            self.assertEqual(cloud.intent(self.api, PAIR, 1797940810, set()), ("auto_release", 333, "request-77"))
        for rows in ([skipped], [skipped, manual], [skipped, self.pending]):
            self.api.get.side_effect = [{"workflow_runs": rows}, []]
            self.api.listing.side_effect = [skip_jobs]
            self.assertIsNone(cloud.intent(self.api, PAIR, 1797940810, {77}))
        for invalid in (jobs(78, "failure"), skip_jobs[:2], jobs(99, "skipped"),
                        [dict(skip_jobs[0], conclusion="skipped"), *skip_jobs[1:]]):
            self.api.get.side_effect = [{"workflow_runs": [skipped, self.pending]}, []]
            self.api.listing.side_effect = [invalid]
            self.assertIsNone(cloud.intent(self.api, PAIR, 1797940810, set()))

    def test_release_scope_follows_independent_success_receipts(self):
        earlier = "d"*40
        cloud.save(self.home/"wechat-last-upload.json", dict(status="wechat_uploaded", frontend=earlier))
        with patch.object(cloud, "classification", side_effect=["auto","auto"]) as risk:
            decision = cloud.release_plan(self.api, PAIR, self.previous)
            self.assertEqual(decision, ("combined", "auto", "auto"))
            self.assertEqual(risk.call_args_list[0].args[2], earlier)
            self.assertEqual(risk.call_args_list[1].args[2], self.previous["backend"])
        for mini, backend, expected in (("auto","none","wechat"), ("control","auto","deploy"),
                                        ("none","control","unchanged"), ("auto","manual","preflight")):
            with self.subTest(mini=mini, backend=backend), patch.object(cloud, "classification",
                                                                       side_effect=[mini,backend]):
                self.assertEqual(cloud.release_plan(self.api, PAIR, self.previous), (expected, mini, backend))

    def test_automatic_tools_only_receipt_does_not_transfer_or_start_actions(self):
        pkg = dict(PKG, index={"id": 9})
        with patch.object(src, "heads", return_value=PAIR), patch.object(src, "candidate", return_value=pkg), \
                patch.object(cloud, "intent", return_value=("auto_release", 333, "request-77")), \
                patch.object(cloud.trust, "check_control"), patch.object(cloud, "live", return_value=self.previous), \
                patch.object(cloud, "release_plan", return_value=("unchanged","control","control")), \
                patch.object(cloud, "delivery") as fetch:
            result = cloud.reconcile(self.api)
            self.assertEqual(result["status"], "unchanged")
            self.assertEqual(result["authorization"], "auto-release")
            self.assertEqual(json.loads((self.home/"request-77.json").read_bytes()), result)
            fetch.assert_not_called()
            self.assertFalse(list(self.home.glob("*.started")))

    def test_frontend_rename_and_deletion_are_counted_against_the_upload_receipt(self):
        policy = Mock()
        policy.application_path.side_effect = lambda branch, path: path.startswith("miniprogram/")
        policy.verified_files.return_value = True
        with patch.dict("sys.modules", policy=policy), patch.object(src, "merged_prs", return_value=True) as merged:
            for change, expected in ((dict(filename="README.md"), "control"),
                                     (dict(filename="docs/file.js", previous_filename="miniprogram/file.js"), "auto"),
                                     (dict(filename="miniprogram/old.js", status="removed"), "auto")):
                self.api.get.return_value = dict(status="ahead", files=[change])
                self.assertEqual(cloud.classification(self.api, "main", BACK, FRONT, automatic=True), expected)
                merged.assert_called_with(self.api, "main", BACK, FRONT)
                policy.verified_files.assert_called_with(BACK, FRONT, [change], self.api.get, "main")
            merged.return_value = False
            with self.assertRaisesRegex(src.Block, "unverified_cumulative_changes"):
                cloud.classification(self.api, "main", BACK, FRONT, automatic=True)

    def test_missing_or_invalid_wechat_baseline_cannot_silently_skip_an_upload(self):
        with patch.object(cloud, "classification", return_value="none"):
            self.assertEqual(cloud.release_plan(self.api, PAIR, self.previous)[0], "wechat")
            cloud.save(self.home/"wechat-last-upload.json", dict(status="wechat_pending", frontend=FRONT))
            with self.assertRaisesRegex(src.Block, "invalid_wechat_receipt"):
                cloud.release_plan(self.api, PAIR, self.previous)

    def test_auto_combined_never_uploads_after_database_refusal(self):
        cloud.WX.touch()
        cloud.UPLOAD.touch()
        with patch.object(cloud, "restricted_app_role", return_value=False), \
                patch.object(cloud, "prepare_wechat", return_value=(self.home,{})), \
                patch.object(cloud, "upload") as upload:
            result, order = self.simulate(mini="auto", mode="auto_release")
            self.assertEqual(order, ["preflight"])
            self.assertEqual(result["reason"], "database_role_requires_review")
            upload.assert_not_called()

    def test_replaced_request_after_healthy_cutover_leaves_only_wechat_pending(self):
        cloud.WX.touch()
        cloud.UPLOAD.touch()
        with patch.object(cloud, "prepare_wechat", return_value=(self.home,{})), \
                patch.object(cloud, "upload", side_effect=src.Block("stale_wechat")):
            with self.assertRaisesRegex(src.Block, "stale_wechat"):
                self.simulate(mini="auto", mode="auto_release")
        self.assertTrue((self.home/"request-77.backend.json").exists())
        self.assertFalse((self.home/"inflight.json").exists())
        self.assertFalse((self.home/"request-77-wechat.started").exists())

    def test_retry_only_resumes_unstarted_upload_with_a_matching_live_backend(self):
        key = "request-77"
        pkg = dict(PKG, index={"id": 9})
        cloud.WX.touch()
        cloud.UPLOAD.touch()
        (self.home/(key+".started")).touch()
        done = dict(pkg, request=key, backend_status="deployed", release="live")
        cloud.save(self.home/(key+".backend.json"), done)
        cloud.save(self.home/("pair-"+"-".join(PAIR)+".json"),
                   dict(done, status="wechat_pending", authorization="auto-release"))
        previous = dict(self.previous, backend=BACK, jar_path=self.home/"wrong/platform.jar")
        stage = self.home/"temporary"
        stage.mkdir()
        with patch.object(src, "heads", return_value=PAIR), patch.object(src, "candidate", return_value=pkg), \
                patch.object(cloud, "intent", return_value=("auto_release", 333, key)), \
                patch.object(cloud.trust, "check_control"), patch.object(cloud, "live", return_value=previous), \
                patch.object(cloud, "release_plan", return_value=("wechat","auto","none")), \
                patch.object(cloud, "delivery"), patch.object(src, "trees", return_value=("tree","web")), \
                patch.object(cloud, "stage", return_value=stage), patch.object(cloud, "run_executor") as executor, \
                patch.object(cloud, "activate") as activate, \
                patch.object(cloud, "upload", return_value=dict(status="wechat_uploaded")) as upload:
            with self.assertRaisesRegex(src.Block, "manual_reconciliation_required"):
                cloud.reconcile(self.api)
            previous["jar_path"] = self.home/"live/platform.jar"
            result = cloud.reconcile(self.api)
            self.assertEqual(result["backend_status"], "deployed")
            self.assertEqual(result["wechat_status"], "wechat_uploaded")
            self.assertEqual(cloud.reconcile(self.api), result)
            executor.assert_called_once_with(stage, "preflight")
            activate.assert_not_called()
            upload.assert_called_once()
            self.assertFalse(stage.exists())

    def test_auto_tier_needs_explicit_success_marker_no_approval_and_real_push(self):
        def select(reviews, source, marker=True):
            self.api.get.side_effect = [{"workflow_runs": [self.pending]}, reviews, source]
            with patch.object(src, "queue_job", return_value=marker):
                return cloud.intent(self.api, PAIR, 1797940810, set())
        self.assertEqual(select([], self.source), ("auto_release", 333, "request-77"))
        self.assertIsNone(select([], self.source, False))
        for change in (dict(id=123), dict(event="pull_request"), dict(path=src.CONTROL), dict(run_attempt=2),
                       dict(head_sha=FRONT), dict(head_repository={"id": 34}),
                       dict(updated_at="2026-12-22T12:01:00Z")):
            with self.assertRaises(src.Block):
                select([], dict(self.source, **change))
        reviewed = dict(user={"id":src.OWNER}, state="rejected",
                        environments=[{"id":src.PRODUCTION, "name":"production"}])
        with self.assertRaisesRegex(src.Block, "owner_approval_missing"):
            select([reviewed], self.source)
        with self.assertRaisesRegex(src.Block, "invalid_schema_approval"):
            select([dict(reviewed, state="approved")], self.source, False)
        self.assertEqual(select([dict(reviewed, state="approved")], self.source),
                         ("schema_release", 333, "request-77"))

    def test_database_confirmation_covers_only_the_pending_sides(self):
        cloud.save(self.home/"wechat-last-upload.json", dict(status="wechat_uploaded", frontend="d"*40))
        for mini, expected in (("auto", "combined"), ("control", "deploy")):
            with patch.object(cloud, "classification", side_effect=[mini, "manual"]):
                self.assertEqual(cloud.release_plan(self.api, PAIR, self.previous, schema_approved=True),
                                 (expected, mini, "manual"))

    def test_display_classification_needs_complete_evidence_even_for_known_path(self):
        files = [dict(status="modified", filename="view.css", sha=FRONT)]
        self.api.get.return_value = dict(status="ahead", files=files)
        with patch.dict("sys.modules", policy=Mock(**{"classify.return_value":"auto"})), \
                patch.object(src, "modified_blobs", return_value=False) as check:
            self.assertEqual(cloud.classification(self.api, "main", BACK, FRONT), "manual")
            check.assert_called_once_with(self.api, BACK, FRONT, files)
            check.return_value = True
            self.assertEqual(cloud.classification(self.api, "main", BACK, FRONT), "auto")

    def test_docs_cannot_ride_along_in_a_cumulative_display_change(self):
        # The shared policy ignores README.md when it is part of a larger set.
        policy = Mock()
        policy.classify.side_effect = lambda branch, paths: "none" if set(paths) == {"README.md"} else "auto"
        with patch.dict("sys.modules", policy=policy), patch.object(src, "modified_blobs", return_value=True):
            for branch, path in (("main", "miniprogram/pages/home/index.wxss"),
                                 ("backend-main", "平台程序/admin-ui/src/styles/theme.scss")):
                for paths, expected in (([path], "auto"), (["README.md"], "none"),
                                        ([path, "README.md"], "manual")):
                    with self.subTest(branch=branch, paths=paths):
                        files = [dict(status="modified", filename=name, sha=FRONT) for name in paths]
                        self.api.get.return_value = dict(status="ahead", files=files)
                        self.assertEqual(cloud.classification(self.api, branch, BACK, FRONT), expected)

    def test_cumulative_schema_risk_cannot_be_hidden_by_a_later_java_change(self):
        files = [dict(status="modified", filename="平台程序/domains/orders/src/main/java/Order.java", sha=FRONT)]
        self.api.get.return_value = dict(status="ahead", files=files)
        policy = Mock()
        with patch.dict("sys.modules", policy=policy), patch.object(src, "merged_prs") as merged:
            def risk():
                return cloud.classification(self.api, "backend-main", BACK, FRONT, automatic=True)
            merged.return_value = True
            policy.backend_release.return_value = "auto"
            policy.verified_files.return_value = True
            self.assertEqual(risk(), "auto")
            policy.verified_files.assert_called_once_with(BACK, FRONT, files, self.api.get, "backend-main")
            policy.verified_files.return_value = False
            with self.assertRaisesRegex(src.Block, "unverified_cumulative_changes"):
                risk()
            policy.verified_files.return_value = True
            files.append(dict(status="added", filename="db/migration/V1.sql"))
            policy.backend_release.return_value = "manual"
            self.assertEqual(risk(), "manual")
            policy.backend_release.assert_called_with(files)
            policy.backend_release.return_value = "blocked"
            with self.assertRaisesRegex(src.Block, "unverified_database_changes"):
                risk()
            merged.return_value = False
            with self.assertRaisesRegex(src.Block, "unverified_cumulative_changes"):
                risk()

    def test_only_pinned_restore_permissions_can_accompany_the_next_business_release(self):
        path = "平台程序/deploy/platform/postgres-policy.sql"
        restore = dict(status="modified", filename=path, sha="cf94f50ae028687fd49e1ec8aca937ac56a9afdf")
        business = dict(status="modified", filename="平台程序/platform/order/src/main/java/Order.java")
        policy = Mock()
        policy.backend_release.side_effect = lambda files: "auto" if files == [business] else "manual"
        policy.verified_files.return_value = True
        with patch.dict("sys.modules", policy=policy), patch.object(src, "merged_prs", return_value=True):
            for detail, expected in (({}, "auto"), (dict(sha=BACK), "manual"), (dict(status="removed"), "manual"),
                                     (dict(filename="db/migration/V2.sql"), "manual"),
                                     (dict(previous_filename="db/migration/V2.sql"), "manual")):
                files = [dict(restore, **detail), business]
                self.api.get.return_value = dict(status="ahead", files=files)
                self.assertEqual(cloud.classification(self.api, "backend-main", BACK, FRONT,
                                                      automatic=True), expected)
                policy.verified_files.assert_called_with(BACK, FRONT, files, self.api.get, "backend-main")

    def simulate(self, mini="none", backend="auto", jar="e"*64, mode="auto_release", migration=False, indexed=True):
        if mode == "auto_release":
            cloud.save(self.home/"wechat-last-upload.json", dict(status="wechat_uploaded", frontend="d"*40))
        target = self.home/"stage"
        target.mkdir()
        cloud.save(target/"manifest.json", dict(jar_sha256=jar))
        pkg = dict(PKG, index={"id": 9}) if indexed else PKG

        def assemble(api, package, path, previous, cache):
            path.write_bytes(b"pinned")
            return dict(transport="modules", download_bytes=50)
        order = []

        def execute(root, action):
            order.append(action)
            if action == "preflight":
                if migration:
                    raise src.Block("migration_change_requires_manual_release")
                return dict(jar_sha256=self.previous["old_jar"])
            return dict(source=BACK, main_merge_commit=FRONT, health={"readiness": "UP"})

        def current():
            return dict(self.previous, backend=BACK) if "deploy" in order else self.previous

        with patch.object(src, "heads", return_value=PAIR), patch.object(src, "candidate", return_value=pkg), \
                patch.object(cloud.incremental, "assemble", side_effect=assemble) as transfer, \
                patch.object(cloud, "intent", return_value=(mode, 333, "request-77")), \
                patch.object(cloud.trust, "check_control") as pins, patch.object(cloud.trust, "verify"), \
                patch.object(cloud, "live", side_effect=current), patch.object(cloud, "command", return_value=b"t"), \
                patch.object(cloud, "classification", side_effect=[mini, backend, "none"]), \
                patch.object(src, "trees", return_value=("tree","web")), patch.object(cloud, "stage", return_value=target), \
                patch.object(cloud, "run_executor", side_effect=execute), \
                patch.object(cloud, "backup", side_effect=lambda root: order.append("backup")):
            result = cloud.reconcile(self.api)
            self.assertEqual(cloud.reconcile(self.api), result)
            self.assertTrue(pins.called)
            transfer.assert_called_once()
            self.api.download.assert_not_called()
            self.assertFalse((self.home/"inflight.json").exists())
            return result, order

    def test_automatic_deploy_never_falls_back_to_full_download(self):
        with self.assertRaisesRegex(src.Block, "missing_delivery_index"):
            self.simulate(indexed=False)
        self.api.download.assert_not_called()
        self.assertFalse((self.home/"request-77.started").exists())

    def test_schema_capable_app_role_cannot_start_automatic_cutover(self):
        for output in (b"f\n", b"", b"t\nf\n"):
            with self.subTest(output=output), patch.object(cloud, "command", return_value=output) as query, \
                    patch.object(cloud, "run_executor", return_value={"jar_sha256": self.previous["old_jar"]}), \
                    patch.object(cloud, "backup") as backup:
                result = cloud.activate(self.api, PKG, self.home, "request-77", "auto_release", self.previous)
                self.assertEqual(result, cloud.manual("database_role_requires_review"))
                sql = query.call_args.args[0][-1]
                self.assertIn("BEGIN READ ONLY", sql)
                self.assertIn("has_schema_privilege", sql)
                self.assertIn("platform_app", sql)
                backup.assert_not_called()
                self.assertFalse((self.home/"request-77.started").exists())

    def test_auto_deploy_rechecks_predecessor_and_preserves_backup_and_once(self):
        result, order = self.simulate(jar="8"*64)
        self.assertEqual(order, ["preflight", "backup", "deploy"])
        self.assertTrue((self.home/"request-77.started").is_file())
        self.assertEqual(result["status"], "deployed")
        self.assertEqual(result["mode"], "deploy")
        self.assertEqual(result["authorization"], "auto-release")
        self.assertEqual(result["transfer"]["transport"], "modules")

    def test_combined_validates_wechat_source_before_starting_backend_cutover(self):
        cloud.WX.touch()
        cloud.UPLOAD.touch()
        with patch.object(src, "wechat_source", return_value={"id": 8}), \
                patch.object(cloud.mini_source, "assemble", side_effect=ValueError("changed source")), \
                patch.object(cloud, "run_upload") as worker:
            with self.assertRaisesRegex(ValueError, "changed source"):
                self.simulate(mode="combined")
        worker.assert_not_called()
        for name in ("request-77.started", "request-77-wechat.started", "inflight.json", "request-77.backend.json"):
            self.assertFalse((self.home/name).exists(), name)

    def test_combined_assembles_once_then_waits_for_healthy_backend_before_upload(self):
        self.assert_combined_release("combined")

    def test_database_confirmation_still_checks_migrations_before_cutover(self):
        result, order = self.simulate(backend="manual", migration=True, mode="schema_release")
        self.assertEqual(order, ["preflight"])
        self.assertEqual(result["reason"], "migration_change_requires_manual_release")
        self.assertEqual(result["authorization"], "schema-approved")

    def test_automatic_combined_prepares_once_and_waits_for_healthy_backend(self):
        self.assert_combined_release("auto_release")

    def assert_combined_release(self, mode):
        cloud.WX.touch()
        cloud.UPLOAD.touch()
        def assemble(api, source, lite, sha, cache, project):
            self.assertFalse((self.home/"request-77.started").exists())
            project.mkdir()
            return dict(files=100, source_transport="incremental", source_reused=99, source_bytes=123)
        def worker(project, sha, version, key):
            self.assertTrue(project.is_dir())
            backend = json.loads((self.home/"request-77.backend.json").read_bytes())
            self.assertEqual(backend["backend_status"], "deployed")
            return dict(status="uploaded", frontend=sha, version=version, robot=1,
                        total_bytes=200, main_bytes=100, package_count=2)
        with patch.object(src, "wechat_source", return_value={"id": 8}), \
                patch.object(cloud.mini_source, "assemble", side_effect=assemble) as prepare, \
                patch.object(cloud, "available_kib", return_value=10*1024**2), \
                patch.object(cloud, "run_upload", side_effect=worker) as upload:
            result, order = self.simulate(mode=mode, mini="auto")
        self.assertEqual(order, ["preflight", "backup", "deploy"])
        self.assertEqual(result["wechat_status"], "wechat_uploaded")
        self.assertEqual(result["source_reused"], 99)
        self.assertEqual(result["source_bytes"], 123)
        self.assertNotIn("source_id", result)
        prepare.assert_called_once()
        upload.assert_called_once()

    def test_combined_without_wechat_credentials_preserves_pending_status(self):
        with patch.object(src, "wechat_source") as source:
            result, order = self.simulate(mode="combined")
        self.assertEqual(order, ["preflight", "backup", "deploy"])
        self.assertEqual(result["backend_status"], "deployed")
        self.assertEqual(result["wechat_status"], "wechat_pending")
        source.assert_not_called()

    def test_combined_does_not_start_fetching_if_upload_enabled_during_deploy(self):
        pending = dict(status="wechat_pending", reason="isolated_sdk_review_required")
        with patch.object(cloud, "wechat_status", side_effect=[pending, None]), \
                patch.object(src, "wechat_source", side_effect=AssertionError("late source fetch")) as source:
            result, order = self.simulate(mode="combined")
        self.assertEqual(order, ["preflight", "backup", "deploy"])
        self.assertEqual(result["wechat_status"], "wechat_pending")
        self.assertEqual(result["reason"], pending["reason"])
        source.assert_not_called()

    def test_drift_during_backup_or_wrong_frontend_after_switch_is_detected(self):
        cloud.save(self.home/"manifest.json", dict(jar_sha256=self.previous["old_jar"]))
        before = dict(jar_sha256=self.previous["old_jar"])
        after = dict(source=BACK, main_merge_commit=FRONT, health={"readiness": "UP"})
        with patch.object(src, "heads", return_value=PAIR), patch.object(cloud, "backup"), \
                patch.object(cloud, "confirm"), patch.object(cloud, "live") as current, \
                patch.object(cloud, "command", return_value=b"t"), \
                patch.object(cloud, "run_executor", side_effect=[before, before, after]) as run:
            current.return_value = dict(self.previous, backend="3"*40)
            with self.assertRaisesRegex(src.Block, "predecessor_changed"):
                cloud.activate(self.api, PKG, self.home, "request-77", "auto_release", self.previous)
            self.assertFalse((self.home/"request-77.started").exists())
            run.assert_called_once_with(self.home, "preflight")
            current.side_effect = [self.previous, dict(frontend="4"*40, backend=BACK)]
            with self.assertRaisesRegex(src.Block, "runtime_mismatch"):
                cloud.activate(self.api, PKG, self.home, "request-77", "deploy", self.previous)
            self.assertTrue((self.home/"inflight.json").exists())

    def test_cumulative_or_packaged_migration_risk_blocks_before_backup_and_cutover(self):
        for change in (dict(backend="manual"), dict(backend="manual", mini="auto"), dict(migration=True)):
            with self.subTest(change=change):
                self.api.reset_mock()
                result, order = self.simulate(**change)
                self.assertEqual(order, ["preflight"])
                self.assertFalse((self.home/"request-77.started").exists())
                self.assertEqual(result["status"], "manual_release_required")
                self.assertEqual(result["reason"], "migration_change_requires_manual_release" if "migration" in change
                                 else "cumulative_changes_require_approval")
                for path in self.home.glob("*.json"):
                    path.unlink()

    def test_low_memory_blocks_before_attempt_and_never_claims_upload(self):
        with self.assertRaisesRegex(src.Block, "wechat_memory_low"):
            self.auto_upload({}, available=8*1024**2)
        self.assertFalse((self.home/"inflight.json").exists())
        self.assertFalse((self.home/"request-77-wechat.started").exists())

    def test_main_queue_also_selects_the_unified_automatic_request(self):
        row = dict(self.pending, display_title=f"V3 queue 333 main {FRONT}")
        push = dict(self.source, head_sha=FRONT, head_branch="main")
        self.api.get.side_effect = [{"workflow_runs":[row]}, [], push]
        with patch.object(src, "queue_job", return_value=True) as check:
            self.assertEqual(cloud.intent(self.api, PAIR, 1797940810, set()), ("auto_release",333,"request-77"))
            check.assert_called_once_with(self.api, row, "wechat")

    def test_auto_wechat_non_display_stays_pending_without_credentials_and_never_deploys(self):
        for expected in ("wechat_credentials_missing", "isolated_sdk_review_required"):
            self.api.reset_mock()
            result, order = self.simulate(mini="auto", backend="control")
            self.assertEqual(result["reason"], expected)
            self.assertEqual(result["status"], "wechat_pending")
            self.assertEqual(result["authorization"], "auto-release")
            self.assertEqual(order, ["preflight"])
            self.api.copy.assert_not_called()
            for path in self.home.glob("*.json"):
                path.unlink()
            cloud.WX.touch()

    def test_auto_wechat_requires_a_compatible_live_backend(self):
        cloud.WX.touch()
        cloud.UPLOAD.touch()
        result, order = self.simulate("auto", "manual")
        self.assertEqual(result["reason"], "cumulative_changes_require_approval")
        self.assertEqual(order, ["preflight"])
        self.api.copy.assert_not_called()

    def auto_upload(self, response, second_risk="control", available=10*1024**2):
        cloud.UPLOAD.touch()
        cloud.WX.touch()
        def project(api, source, lite, sha, cache, target):
            target.mkdir()
            return dict(files=1279, source_transport="archive", source_bytes=source["size"], source_reused=0)
        def worker(args, **opts):
            last = json.loads((self.home/"inflight.json").read_bytes())
            self.assertEqual((last["version"], last["robot"], last["frontend"]), (args[-1], 1, FRONT))
            self.assertIn("--property=DynamicUser=yes", args)
            self.assertIn("--property=PrivateTmp=yes", args)
            self.assertIn("--property=MemoryMax=6G", args)
            self.assertIn("--property=MemorySwapMax=0", args)
            self.assertIn("--property=PrivateDevices=yes", args)
            self.assertIn("--property=RuntimeMaxSec=660", args)
            self.assertEqual(opts["timeout"], 690)
            return json.dumps(dict(dict(status="uploaded", frontend=FRONT, version=args[-1], robot=1,
                                         total_bytes=203, main_bytes=100, package_count=18), **response))
        with patch.object(cloud, "classification", return_value=second_risk), \
                patch.object(cloud, "live", return_value={"backend":BACK}), \
                patch.object(src, "wechat_source", return_value={"id":8, "digest":"f"*64, "size":160}), \
                patch.object(cloud.mini_source, "assemble", side_effect=project), \
                patch.object(src, "heads", return_value=PAIR), patch.object(cloud, "confirm") as confirm, \
                patch.object(cloud, "available_kib", return_value=available), \
                patch.object(cloud, "command", side_effect=worker):
            result = cloud.upload(self.api, PKG, self.home/"lite", "request-77", "auto_release")
            confirm.assert_called_once_with(self.api, PKG, "request-77", "auto_release")
            return result

    def test_manual_archive_still_needs_current_manifest_and_approval(self):
        cloud.UPLOAD.touch()
        cloud.WX.touch()
        source = {"id":8, "digest":"f"*64, "size":160}
        with patch.object(src, "wechat_source", return_value=source) as lookup, \
                patch.object(cloud.mini_source, "assemble") as assemble, \
                patch.object(cloud, "classification", return_value="control"), patch.object(src, "heads", return_value=PAIR), \
                patch.object(cloud, "live", return_value={"backend":BACK}), patch.object(cloud, "run_upload") as worker, \
                patch.object(cloud, "confirm", side_effect=src.Block("owner_approval_missing")) as confirm:
            assemble.side_effect = ValueError("inventory mismatch")
            with self.assertRaisesRegex(ValueError, "inventory mismatch"):
                cloud.upload(self.api, PKG, self.home/"lite", "request-78")
            lookup.assert_called_once_with(self.api, "request-78", FRONT)
            self.assertEqual(assemble.call_args.args[:4], (self.api, source, self.home/"lite", FRONT))
            def project(api, source, lite, sha, cache, dest):
                dest.mkdir()
                return dict(source_transport="cache", source_reused=4, source_bytes=0, files=4)
            assemble.side_effect = project
            with self.assertRaisesRegex(src.Block, "owner_approval_missing"):
                cloud.upload(self.api, PKG, self.home/"lite", "request-78")
            confirm.assert_called_once_with(self.api, PKG, "request-78", "wechat")
            worker.assert_not_called()
            self.assertFalse((self.home/"inflight.json").exists())
            self.assertFalse((self.home/"request-78-wechat.started").exists())

    def test_no_mode_falls_back_to_a_repository_download_when_the_source_is_missing(self):
        cloud.UPLOAD.touch()
        cloud.WX.touch()
        self.api.get.return_value = {"workflow_runs":[]}
        self.api.listing.return_value = []
        for mode in ("wechat", "combined", "auto_release"):
            with self.subTest(mode=mode), patch.object(cloud, "run_upload") as worker:
                with self.assertRaisesRegex(src.Block, "missing_wechat_source"):
                    cloud.upload(self.api, PKG, self.home/"lite", "request-78", mode)
                self.api.listing.assert_called_with("actions/runs/78/artifacts", "artifacts")
                self.api.copy.assert_not_called()
                self.api.download.assert_not_called()
                worker.assert_not_called()
        self.assertFalse((self.home/"inflight.json").exists())

    def test_first_upload_accepts_control_only_difference_and_deduplicates_next_request(self):
        result = self.auto_upload({})
        baseline = json.loads((self.home/"wechat-last-upload.json").read_bytes())
        self.assertEqual(result["status"], "wechat_uploaded")
        self.assertEqual(baseline["frontend"], FRONT)
        self.assertEqual(baseline["request"], "request-77")
        self.assertEqual(result["total_bytes"], 203)
        self.assertEqual(baseline["source_bytes"], 160)
        self.assertEqual(baseline["source_transport"], "archive")
        self.assertEqual(baseline["source_id"], 8)
        self.api.copy.assert_not_called()
        repeated = cloud.upload(self.api, PKG, self.home/"lite", "request-78", "auto_release")
        self.assertEqual(repeated["status"], "wechat_already_uploaded")
        self.api.listing.assert_not_called()

    def test_ambiguous_upload_has_only_safe_timing_and_no_retry(self):
        import subprocess
        raw = json.dumps(dict(status="failed", reason="upload_timeout", stage="transfer",
                              compile_ms=68405, elapsed_ms=600010, detail="untrusted")).encode()
        with patch.object(cloud, "command", side_effect=subprocess.CalledProcessError(1, [], output=raw)):
            with self.assertRaisesRegex(src.Block, "wechat_upload_timeout"):
                cloud.run_upload(self.home, FRONT, "1.0.20261223.152950", "request-88")
        data = json.loads((self.home/"request-88-wechat-diagnostic.json").read_bytes())
        self.assertEqual(data["stage"], "transfer")
        self.assertEqual(data["compile_ms"], 68405)
        self.assertEqual(data["elapsed_ms"], 600010)
        self.assertNotIn("untrusted", str(data))
        self.assertFalse((self.home/"wechat-last-upload.json").exists())

    def test_controller_timeout_preserves_lock_and_discards_partial_output(self):
        import subprocess
        cloud.once("request-89-wechat", frontend=FRONT, version="1.0.20261224.090000", robot=1)
        error = subprocess.TimeoutExpired(["untrusted"], 690,
                                          output=b'{"status":"uploaded","stage":"receipt"}', stderr=b"private")
        with patch.object(cloud, "command", side_effect=error) as worker:
            with self.assertRaisesRegex(src.Block, "wechat_upload_timeout"):
                cloud.run_upload(self.home, FRONT, "1.0.20261224.090000", "request-89")
            with self.assertRaisesRegex(src.Block, "manual_reconciliation_required"):
                cloud.reconcile(self.api)
            worker.assert_called_once()
        data = json.loads((self.home/"request-89-wechat-diagnostic.json").read_bytes())
        self.assertEqual(set(data), {"at", "reason"})
        self.assertEqual(data["reason"], "wechat_upload_timeout")
        self.assertTrue((self.home/"request-89-wechat.started").exists())
        self.assertFalse((self.home/"wechat-last-upload.json").exists())

    def test_malformed_worker_failure_does_not_persist_arbitrary_errors(self):
        import subprocess
        for raw in (b"untrusted", b'{"status":"uploaded","stage":"secret","reason":"upload_timeout"}',
                    b'{"status":"failed","stage":"secret","elapsed_ms":true,"compile_ms":-1}'):
            with patch.object(cloud, "command", side_effect=subprocess.CalledProcessError(1, [], output=raw)):
                with self.assertRaisesRegex(src.Block, "wechat_unconfirmed"):
                    cloud.run_upload(self.home, FRONT, "1.0.20261223.152950", "request-90")
            saved = (self.home/"request-90-wechat-diagnostic.json").read_text()
            for field in ("secret", "untrusted", "elapsed_ms", "compile_ms"):
                self.assertNotIn(field, saved)

    def test_pre_upgrade_receipt_without_robot_suppresses_replay_including_combined(self):
        cloud.UPLOAD.touch()
        cloud.WX.touch()
        old = dict(status="wechat_uploaded", frontend=FRONT, request="request-10", version="1.0.20261222.215847")
        cloud.save(self.home/"wechat-last-upload.json", old)
        with patch.object(cloud, "command") as worker:
            for mode in ("auto_release", "wechat", "combined"):
                receipt = cloud.upload(self.api, PKG, self.home/"lite", "request-78", mode)
                self.assertEqual(receipt, dict(status="wechat_already_uploaded", version=old["version"]))
            worker.assert_not_called()
        self.api.copy.assert_not_called()
        self.api.download.assert_not_called()
        self.assertEqual(json.loads((self.home/"wechat-last-upload.json").read_bytes()), old)

    def test_incompatible_runtime_before_start_or_uncertain_result_blocks_replay(self):
        with self.assertRaisesRegex(src.Block, "wechat_backend_mismatch"):
            self.auto_upload({}, "manual")
        self.assertFalse((self.home/"inflight.json").exists())
        for invalid in (dict(version="other"), dict(frontend=BACK), dict(status="failed"), dict(robot=True),
                        dict(main_bytes=0), dict(total_bytes=75), dict(package_count=0)):
            with self.assertRaisesRegex(src.Block, "wechat_unconfirmed"):
                self.auto_upload(invalid)
            self.assertFalse((self.home/"wechat-last-upload.json").exists())
            with self.assertRaisesRegex(src.Block, "manual_reconciliation_required"):
                cloud.reconcile(self.api)
            (self.home/"inflight.json").unlink()
            (self.home/"request-77-wechat.started").unlink()

    def test_stage_copies_trusted_bridge_and_extends_only_switch_timeout(self):
        ex = self.home/"release_executor.py"
        ex.write_text("fixture")
        (self.home/"bridge.py").write_text("bridge")
        before = dict(self.previous, old_web="f"*64, flyway="fixture")
        with patch.object(cloud, "EXECUTOR", ex), patch.object(cloud, "BASE", self.home), \
                patch.object(cloud.shutil, "disk_usage", return_value=Mock(free=8*1024**3)), \
                patch.object(cloud.prepare, "prepare", side_effect=lambda args: args.output.mkdir()):
            root = cloud.stage(PKG, self.home/"lite.zip", "tree", "web", before)
            self.assertEqual((root/"bridge.py").read_text(), "bridge")
        with patch.object(cloud, "command", return_value=b"{}") as execute:
            cloud.run_executor(root, "deploy")
            self.assertEqual(execute.call_args.kwargs["timeout"], 900)
            cloud.run_executor(root, "preflight")
            self.assertEqual(execute.call_args.kwargs["timeout"], 420)
