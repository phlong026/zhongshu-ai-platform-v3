import contextlib
import io
import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import pr


STYLE = "miniprogram/pages/creation/index.wxss"
BRANCH = "feat/creation-style"
REPO = "phlong026/zhongshu-ai-platform-v3"
ORIGIN = "https://github.com/" + REPO + ".git"


class SubmitTests(unittest.TestCase):
    def git(self, *args):
        return subprocess.check_output(["git", *args], text=True, stderr=subprocess.PIPE).strip()

    def commit(self, path="README.md", content="说明"):
        file = Path(path)
        file.parent.mkdir(exist_ok=True, parents=True)
        file.write_text(content)
        self.git("add", path)
        self.git("commit", "-qm", "改进界面")
        return self.git("rev-parse", "HEAD")

    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(temp.name)
        env = patch.dict(os.environ, GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1",
                         GIT_ALLOW_PROTOCOL="file", GIT_CONFIG_COUNT="0")
        env.start()
        self.addCleanup(env.stop)
        self.git("init", "-qb", "main")
        self.git("config", "user.name", "Tests")
        self.git("config", "user.email", "tests@example.invalid")
        self.git("remote", "add", "origin", ORIGIN)
        self.base = self.commit()
        self.git("update-ref", "refs/remotes/origin/main", self.base)
        self.git("switch", "--orphan", "backend-main")
        self.backend = self.commit("README.md", "后端")
        self.git("update-ref", "refs/remotes/origin/backend-main", self.backend)
        self.git("switch", "-qc", BRANCH, "main")
        self.sha = self.commit(STYLE, ".title { color: red; }")
        self.calls = []
        self.info = {"full_name": REPO, "permissions": {"maintain": True, "push": True},
                     "allow_merge_commit": True, "allow_auto_merge": True}
        self.checks = {"strict": True, "checks": [
            {"context": name, "app_id": 15368} for name in (
                "Mini program checks", "resolve-pair", "verify-pair / rehearse", "extra")]}
        self.rules = {"required_status_checks": self.checks, "enforce_admins": {"enabled": True},
                      "required_pull_request_reviews": {"required_approving_review_count": 0},
                      "allow_force_pushes": {"enabled": False}, "allow_deletions": {"enabled": False}}
        self.current = self.base
        self.open = False
        self.pull = {
            "number": 7, "state": "open", "draft": False, "merged": False,
            "user": {"login": "maintainer"}, "body": "", "auto_merge": None,
            "base": {"ref": "main", "repo": {"full_name": REPO}, "sha": self.base},
            "head": {"ref": BRANCH, "repo": {"full_name": REPO}, "sha": self.sha},
            "mergeable_state": "blocked", "html_url": "https://github.com/" + REPO + "/pull/7",
        }
        self.local_run = pr.run
        commands = patch.object(pr, "run", side_effect=self.mock_command)
        commands.start()
        self.addCleanup(commands.stop)

    def mock_command(self, *args):
        if args[0] == "git":
            if "push" in args:
                self.calls.append(args)
                return ""
            return self.local_run(*args)
        self.assertEqual(args[0], "gh")
        self.calls.append(args)
        if args[1] == "api":
            route = args[-1]
            if route == "user":
                return '{"login":"maintainer"}'
            self.assertTrue(route.startswith("repos/" + REPO))
            path = route[len("repos/" + REPO):]
            if path.startswith("/pulls?"):
                return json.dumps([self.pull] if self.open else [])
            data = {"": self.info, "/pulls/7": self.pull,
                    "/branches/main": {"protected": True, "commit": {"sha": self.current}},
                    "/branches/main/protection": self.rules,
                    "/branches/backend-main": {"protected": True, "commit": {"sha": self.backend}}}
            return json.dumps(data[path])
        self.assertIn("github.com/" + REPO, args)
        if args[2] == "create":
            self.pull["body"] = args[args.index("--body") + 1]
            self.open = True
        elif args[2] == "merge":
            self.pull["auto_merge"] = {"enabled_by": {"login": "maintainer"}}
        else:
            self.fail(args)
        return ""

    def invoke(self, *args, base="main", expect=0):
        buf = io.StringIO()
        with contextlib.redirect_stdout(buf), contextlib.redirect_stderr(buf):
            code = pr.main(["--base", base, *args])
        self.assertEqual(code, expect, buf.getvalue())
        return buf.getvalue()

    def writes(self):
        return [args for args in self.calls if args[1] != "api"]

    def test_default_is_strictly_offline_even_with_auto(self):
        self.assertIn("auto", self.invoke("--auto"))
        self.assertEqual(self.calls, [])
        self.invoke(base="backend-main", expect=1)
        self.assertEqual(self.calls, [])

    def test_trusted_cli_can_run_from_another_worktree_despite_inherited_git_paths(self):
        env = dict(os.environ, GIT_DIR="/missing/repo", GIT_INDEX_FILE="/missing/index")
        result = subprocess.run([sys.executable, "-I", "-B", pr.__file__, "--base", "main"],
                                env=env, capture_output=True, text=True, timeout=15)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn(self.sha, result.stdout)

    def test_clean_task_and_known_origin_required(self):
        Path("note.log.local").touch()
        self.invoke("--submit", expect=1)
        Path("note.log.local").unlink()
        self.git("branch", "-m", "sync/main")
        self.invoke("--submit", expect=1)
        self.git("branch", "-m", BRANCH)
        Path(".git/MERGE_HEAD").write_text(self.base)
        self.invoke("--submit", expect=1)
        Path(".git/MERGE_HEAD").unlink()
        self.git("remote", "set-url", "--add", "--push", "origin", ORIGIN)
        self.git("remote", "set-url", "--add", "--push", "origin", "https://example.invalid/other")
        self.invoke("--submit", expect=1)
        self.assertEqual(self.calls, [])

    def test_renaming_unknown_file_or_using_symlink_forces_review(self):
        self.git("rm", STYLE)
        Path(STYLE).parent.mkdir(exist_ok=True, parents=True)
        Path(STYLE).symlink_to("other")
        self.git("add", STYLE)
        self.git("commit", "-qm", "link")
        self.assertIn("manual", self.invoke())
        self.git("switch", "-qc", "fix/rename", "main")
        before = self.commit("script.sh", "echo hello")
        self.git("update-ref", "refs/remotes/origin/main", before)
        Path(STYLE).parent.mkdir(exist_ok=True, parents=True)
        self.git("mv", "script.sh", STYLE)
        self.git("commit", "-qm", "rename")
        self.assertIn("manual", self.invoke())

    def test_submit_binds_refspec_pair_repo_and_expected_commit_and_is_idempotent(self):
        self.invoke("--submit", "--auto", "--paired-sha", self.backend)
        push, create, merge = self.writes()
        self.assertIn(self.sha + ":refs/heads/" + BRANCH, push)
        self.assertNotIn("--force", push)
        self.assertEqual(create[create.index("--head") + 1], BRANCH)
        self.assertEqual(create[create.index("--base") + 1], "main")
        self.assertIn("Paired-Backend-SHA: " + self.backend, self.pull["body"].splitlines())
        self.assertIn("--auto", merge)
        self.assertNotIn("--admin", merge)
        self.assertEqual(merge[merge.index("--match-head-commit") + 1], self.sha)
        self.calls.clear()
        self.invoke("--submit", "--auto", "--paired-sha", self.backend)
        self.assertFalse(self.writes())

    def test_backend_pair_and_unlisted_change_stays_manual(self):
        self.git("switch", "-qc", "fix/backend-review", "backend-main")
        head = self.commit("平台程序/db/migration/V10.sql")
        self.pull["base"].update(ref="backend-main", sha=self.backend)
        self.pull["head"].update(ref="fix/backend-review", sha=head)
        self.assertIn("manual", self.invoke("--submit", "--auto", "--paired-sha", self.base,
                                            base="backend-main"))
        self.assertIn("Paired-Frontend-SHA: " + self.base, self.pull["body"].splitlines())
        self.assertEqual(len(self.writes()), 2)

    def test_stale_baseline_malformed_or_wrong_pair_rejected_before_push(self):
        self.invoke("--submit", "--paired-sha", self.base, expect=1)
        self.invoke("--submit", "--paired-sha", "HEAD", expect=1)
        self.invoke("--submit", "--paired-sha", "", expect=1)
        self.invoke("--submit", "--body", "Paired-Backend-SHA: " + self.backend, expect=1)
        self.current = "a" * 40
        self.invoke("--submit", expect=1)
        self.assertFalse(self.writes())

    def test_submit_only_does_not_merge_even_when_gates_pass(self):
        self.invoke("--submit")
        self.assertEqual(len(self.writes()), 2)
        self.calls.clear()
        self.invoke("--submit")
        self.assertEqual(self.writes(), [])
        self.invoke("--submit", "--auto")
        self.assertEqual(len(self.writes()), 1)
        self.assertEqual(self.writes()[0][:3], ("gh", "pr", "merge"))

    def test_missing_or_weak_protection_never_arms_auto(self):
        for mapping, field, bad in (
            (self.info, "allow_auto_merge", False), (self.info, "permissions", {"push": True}),
            (self.rules, "enforce_admins", {"enabled": False}),
            (self.rules, "required_pull_request_reviews", None),
            (self.rules, "allow_force_pushes", {"enabled": True}),
            (self.checks, "strict", False), (self.checks, "checks", self.checks["checks"][1:]),
            (self.checks["checks"][0], "app_id", -1),
        ):
            with self.subTest(field=field), patch.dict(mapping, {field: bad}):
                self.invoke("--submit", "--auto", expect=1)
                self.assertFalse(self.writes())

    def test_foreign_stale_or_conflicting_pr_is_not_mutated(self):
        self.open = True
        for mapping, field, bad in (
            (self.pull["head"], "repo", {"full_name": "other/fork"}),
            (self.pull["base"], "ref", "backend-main"),
            (self.pull["user"], "login", "other"),
            (self.pull, "draft", True), (self.pull, "mergeable_state", "dirty"),
            (self.pull, "body", "Paired-Backend-SHA: " + self.backend),
        ):
            with self.subTest(field=field), patch.dict(mapping, {field: bad}):
                self.invoke("--submit", "--auto", expect=1)
                self.assertFalse(self.writes())
        self.pull.update(auto_merge={"enabled_by": {"login": "maintainer"}})
        self.pull["head"]["sha"] = self.base
        self.invoke("--submit", expect=1)
        self.assertFalse(self.writes())

    def test_pr_head_changed_after_creation_never_merges(self):
        self.pull["head"]["sha"] = "b" * 40
        self.invoke("--submit", "--auto", expect=1)
        self.assertEqual(len(self.writes()), 2)


if __name__ == "__main__":
    unittest.main()
