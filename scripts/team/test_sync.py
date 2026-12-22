"""行为测试只操作临时 bare remote 和本地 clone。"""
import fcntl
import json
import os
from pathlib import Path
import plistlib
import subprocess
import tempfile
import unittest
from unittest.mock import patch

import sync


class ScheduleTest(unittest.TestCase):
    def test_macos_and_linux_run_installed_copy_every_minute(self):
        import install_sync
        home = Path("/tmp/sync test")
        config = home / "targets.json"
        mac = install_sync.schedule(home, config, "darwin")
        job = plistlib.loads(next(iter(mac.values())))
        self.assertEqual(job["StartInterval"], 60)
        self.assertTrue(job["RunAtLoad"])
        self.assertEqual(job["ProgramArguments"][-2:], ["--config", str(config)])
        self.assertIn(str(home / ".local/share/zhongshu-v3-dev-sync/sync.py"), job["ProgramArguments"])
        linux = install_sync.schedule(home, config, "linux")
        self.assertEqual(len(linux), 2)
        service, timer = (text.decode() for text in linux.values())
        self.assertIn("OnUnitActiveSec=60s", timer)
        self.assertIn('"/tmp/sync test/targets.json"', service)
        self.assertNotIn("production-sync", service)

    def test_fetch_only_passes_a_sanitized_loopback_proxy(self):
        for proxy in ("http://127.0.0.1:7890", "https://test:secret@127.0.0.1:7890",
                      "http://untrusted.example:80"):
            with patch.object(sync, "getproxies", return_value={"https": proxy}), patch.object(sync, "git") as call:
                sync.fetch(Path("/tmp"), {"main"})
                args = call.call_args.args
                self.assertEqual(any("http.proxy=" in str(s) for s in args), proxy == "http://127.0.0.1:7890")
                self.assertNotIn("secret", str(args))
                self.assertIn("protocol.version=2", args)


def git(folder, *args):
    return subprocess.check_output(
        ["git", "-C", str(folder), "-c", "user.name=Test", "-c", "user.email=test@example.invalid",
         "-c", "core.hooksPath=/dev/null", "-c", "commit.gpgSign=false", *args],
        stderr=subprocess.PIPE, text=True, timeout=10).strip()


class SyncTest(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.base = Path(tmp.name).resolve()
        # 测试仓库永远不使用个人 Git 身份、全局配置或网络传输协议。
        env = patch.dict(os.environ, HOME=str(self.base), XDG_CONFIG_HOME=str(self.base / ".config"),
                         GIT_ALLOW_PROTOCOL="file", GIT_CONFIG_COUNT="0", GIT_CONFIG_NOSYSTEM="1")
        env.start()
        self.addCleanup(env.stop)
        self.remote = self.base / "origin.git"
        self.work = self.base / "开发 副本"
        self.source = self.base / "source"
        self.config = self.base / "targets.json"
        self.old = self.base / "old" / "targets.json"
        self.mocks = patch.multiple(sync, ORIGINS={str(self.remote)}, PRODUCTION_TARGETS=self.old,
                                    PRODUCTION_HOME=self.base / "production")
        self.mocks.start()
        self.addCleanup(self.mocks.stop)
        git(self.base, "init", "--bare", "-b", "main", str(self.remote))
        git(self.base, "clone", str(self.remote), str(self.source))
        (self.source / ".gitignore").write_text("cache\n")
        self.before = self.publish("first")
        git(self.source, "push", "origin", "main:backend-main")
        git(self.base, "clone", str(self.remote), str(self.work))
        self.row = dict(path=str(self.work), branch="main", upstream="origin/main")
        self.configure(self.row)
        self.after = self.publish("second")

    def configure(self, *rows):
        self.config.write_text(json.dumps(rows))

    def publish(self, content):
        (self.source / "a").write_text(content)
        git(self.source, "add", ".")
        git(self.source, "commit", "-m", content)
        git(self.source, "push", "origin", "main")
        return git(self.source, "rev-parse", "HEAD")

    def run_sync(self, **kwargs):
        return sync.run(self.config, **kwargs)

    def skip(self):
        head = git(self.work, "rev-parse", "HEAD")
        report = self.run_sync()
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["results"][0]["status"], "skipped")
        self.assertTrue(report["results"][0]["reason"])
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), head)

    def test_updates_both_worktrees_with_a_single_fetch_and_keeps_fetch_head(self):
        backend = self.base / "backend"
        git(self.work, "worktree", "add", "-b", "sync/backend-main", str(backend), "origin/backend-main")
        self.configure(self.row, dict(path=str(backend), branch="sync/backend-main", upstream="origin/backend-main"))
        git(self.source, "push", "origin", "main:backend-main")
        fetch_head = self.work / ".git" / "FETCH_HEAD"
        fetch_head.write_text("other task")
        with patch.object(sync, "fetch", wraps=sync.fetch) as fetch:
            report = self.run_sync()
            self.assertEqual(fetch.call_count, 1)
        self.assertEqual([r["status"] for r in report["results"]], ["updated", "updated"])
        self.assertEqual(git(backend, "rev-parse", "HEAD"), self.after)
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.after)
        self.assertEqual(fetch_head.read_text(), "other task")
        self.assertEqual(self.run_sync()["results"][0]["status"], "current")
        self.assertEqual(json.loads((self.base / "status.json").read_text())["status"], "ok")

    def test_preserves_dirty_index_untracked_and_hidden_changes(self):
        dirty = self.work / "a"
        dirty.write_text("local")
        self.skip()
        git(self.work, "add", "a")
        self.skip()
        self.assertEqual(dirty.read_text(), "local")
        git(self.work, "restore", "--staged", "a")
        git(self.work, "update-index", "--assume-unchanged", "a")
        self.skip()
        git(self.work, "update-index", "--no-assume-unchanged", "a")
        git(self.work, "restore", "a")
        (self.work / "draft").write_text("keep")
        self.skip()
        self.assertEqual((self.work / "draft").read_text(), "keep")

    def test_does_not_overwrite_ignored_file(self):
        (self.work / "cache").write_text("keep")
        (self.source / "cache").write_text("new")
        git(self.source, "add", "-f", "cache")
        self.publish("now tracked")
        self.skip()
        self.assertEqual((self.work / "cache").read_text(), "keep")

    def test_local_commit_diverged_or_ahead(self):
        git(self.work, "commit", "--allow-empty", "-m", "mine")
        self.skip()
        git(self.source, "push", "--force", "origin", self.before + ":refs/heads/main")
        self.skip()

    def test_manual_rollback_and_rewritten_remote_not_reapplied(self):
        self.assertEqual(self.run_sync()["status"], "ok")
        git(self.work, "reset", "--hard", self.before)
        self.publish("third")
        self.skip()
        git(self.source, "push", "--force", "origin", self.before + ":refs/heads/main")
        self.skip()

    def test_git_operations_and_other_branches_are_untouched(self):
        for name in ("MERGE_HEAD", "CHERRY_PICK_HEAD", "rebase-merge", "index.lock"):
            marker = self.work / ".git" / name
            marker.write_text(self.before)
            self.skip()
            marker.unlink()
        git(self.work, "switch", "-c", "feat/new")
        self.skip()
        self.assertEqual(git(self.work, "branch", "--show-current"), "feat/new")

    def test_remote_mismatch_or_different_upstream(self):
        git(self.work, "branch", "--set-upstream-to=origin/backend-main")
        self.skip()
        git(self.work, "branch", "--set-upstream-to=origin/main")
        git(self.work, "remote", "set-url", "origin", str(self.base / "wrong"))
        with patch.object(sync, "fetch") as fetch:
            self.skip()
            fetch.assert_not_called()

    def test_skips_when_worktree_changes_during_fetch(self):
        original = sync.fetch

        def late_edit(*args):
            original(*args)
            (self.work / "a").write_text("delayed edit")

        with patch.object(sync, "fetch", side_effect=late_edit):
            self.skip()
        self.assertEqual((self.work / "a").read_text(), "delayed edit")

    def test_network_failure_does_not_use_cached_tip_or_log_secrets(self):
        git(self.work, "fetch", "origin")
        with patch.object(sync, "fetch", side_effect=subprocess.TimeoutExpired(["secret-token"], 1)):
            report = self.run_sync()
        self.assertEqual(report["status"], "error")
        self.assertNotIn("secret-token", (self.base / "status.json").read_text())
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.before)

    def test_protected_directory_does_not_block_other_registered_worktrees(self):
        backend = self.base / "backend"
        git(self.work, "worktree", "add", "-b", "sync/backend-main", str(backend), "origin/backend-main")
        self.configure(self.row, dict(path=str(backend), branch="sync/backend-main", upstream="origin/backend-main"))
        git(self.source, "push", "origin", "main:backend-main")
        (self.work / "draft").write_text("unsaved")
        with patch.dict(os.environ, GIT_DIR=str(self.source / ".git"), GIT_WORK_TREE=str(self.source)):
            report = self.run_sync()
        self.assertEqual([r["status"] for r in report["results"]], ["skipped", "updated"])
        self.assertEqual(git(backend, "rev-parse", "HEAD"), self.after)
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.before)
        self.assertEqual((self.work / "draft").read_text(), "unsaved")

    def test_bad_status_checkpoint_does_not_enter_git(self):
        status = self.base / "status.json"
        status.write_text(json.dumps({"results": [dict(self.row, last_good="--help")]}))
        with self.assertRaises(ValueError):
            self.run_sync()
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.before)

    def test_old_sync_ownership_and_production_paths_are_rejected(self):
        self.old.parent.mkdir()
        self.old.write_text(self.config.read_text())
        with self.assertRaises(ValueError):
            self.run_sync()
        self.old.unlink()
        self.configure(dict(self.row, path=str(sync.PRODUCTION_HOME / "main")))
        with self.assertRaises(ValueError):
            self.run_sync()
        self.configure(dict(self.row, branch="feat/private"))
        with self.assertRaises(ValueError):
            self.run_sync()

    def test_lock_is_exclusive(self):
        with (self.base / "run.lock").open("a") as lock:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
            with self.assertRaises(BlockingIOError):
                self.run_sync()
        self.assertEqual(git(self.work, "rev-parse", "HEAD"), self.before)

    def test_new_task_has_exact_tip_and_no_shared_upstream(self):
        dest = self.base / "test 特性"
        report = self.run_sync(start=("main", "feat/sample", str(dest)))
        self.assertEqual(report["task"]["head"], self.after)
        self.assertEqual(git(dest, "rev-parse", "HEAD"), self.after)
        self.assertEqual(git(dest, "branch", "--show-current"), "feat/sample")
        self.assertEqual(git(dest, "for-each-ref", "--format=%(upstream)", "refs/heads/feat/sample"), "")
        self.assertEqual(git(self.work, "branch", "--show-current"), "main")
        for branch, path in (("feat/bad", self.work / "nested"), ("main", self.base / "new"),
                             ("fix/other", dest), ("fix/other", self.base / "production" / "new")):
            with self.assertRaises(ValueError):
                self.run_sync(start=("main", branch, str(path)))

    def test_task_must_not_touch_another_clones_working_directory(self):
        nested = self.source / "feature" / "nested"
        with self.assertRaises(ValueError):
            self.run_sync(start=("main", "feat/no-nesting", str(nested)))
        self.assertFalse(nested.parent.exists())
        self.assertFalse(git(self.work, "branch", "--list", "feat/no-nesting"))


if __name__ == "__main__":
    unittest.main()
