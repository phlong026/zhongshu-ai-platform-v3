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
