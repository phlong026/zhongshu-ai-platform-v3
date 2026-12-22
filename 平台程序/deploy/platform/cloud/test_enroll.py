"""Offline enrollment using artificial input, mock HTTPS and mock systemd-creds."""
import base64
import contextlib
import importlib.util
import io
import json
from pathlib import Path
import stat
import subprocess
import tempfile
import unittest
from unittest.mock import patch


spec = importlib.util.spec_from_file_location("enroll", Path(__file__).with_name("enroll.py"))
enroll = importlib.util.module_from_spec(spec)
spec.loader.exec_module(enroll)
FAKE = b"github_" + b"pat_" + b"testing_only_" * 5
FAKE_PEM = (b"-----BEGIN RSA PRIVATE KEY-----\n" + base64.b64encode(b"0" + b"x" * 256)
            + b"\n-----END RSA PRIVATE KEY-----\n")
REPO = "phlong026/zhongshu-ai-platform-v3"
API = "/repos/" + REPO
ZIP = API + "/actions/artifacts/18/zip"
ARTIFACTS = API + "/actions/artifacts?name=delivery-lite&per_page=10"
PRIVATE = "/user/repos?visibility=private&per_page=1"
SIGNED = "https://temporary.invalid/download?private=do-not-display"


class Reply:
    def __init__(self, body, status=200, location=None):
        self.status = status
        self.body = json.dumps(body).encode()
        self.location = location

    def read(self, size):
        if self.status == 302:
            raise AssertionError("must not read a redirect body")
        return self.body[:size]

    def getheader(self, name, default=None):
        return self.location if name.lower() == "location" else default


class EnrollmentTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.store = Path(temp.name) / "vault"
        self.file = self.store / "zhongshu-v3-github.cred"
        self.stack = contextlib.ExitStack()
        self.addCleanup(self.stack.close)
        self.stack.enter_context(patch.object(enroll, "STORE", self.store))
        self.root = self.stack.enter_context(patch.object(enroll, "require_root"))
        self.exec = self.stack.enter_context(patch.object(enroll.subprocess, "run"))
        self.exec.return_value = subprocess.CompletedProcess([], 0, stdout=b"encrypted-only")
        self.connection = self.stack.enter_context(patch.object(enroll, "HTTPSConnection"))
        self.conn = self.connection.return_value
        self.conn.getresponse.side_effect = lambda: self.responses[self.conn.request.call_args.args[1]]
        self.responses = {
            "/user": Reply({"id": 12, "login": "example"}),
            API: Reply({"full_name": REPO, "private": False}),
            PRIVATE: Reply([]),
            ARTIFACTS: Reply({"artifacts": [
                {"id": 17, "name": "delivery-lite", "expired": True},
                {"id": 18, "name": "delivery-lite", "expired": False},
            ]}),
            ZIP: Reply(None, 302, SIGNED),
        }
        for branch in ("main", "backend-main"):
            self.responses[API + "/git/ref/heads/" + branch] = Reply({
                "ref": "refs/heads/" + branch, "object": {"type": "commit", "sha": "a" * 40}})

    def call(self, *args, data=FAKE, expected=1):
        output = io.StringIO()
        with contextlib.redirect_stdout(output), contextlib.redirect_stderr(output):
            code = enroll.main(list(args), io.BytesIO(data))
        text = output.getvalue()
        self.assertEqual(code, expected, text)
        for sensitive in (FAKE.decode(), FAKE_PEM.decode().splitlines()[1], SIGNED, "do-not-display"):
            self.assertNotIn(sensitive, text)
        return text

    def test_github_read_checks_are_pinned_and_never_follow_download_link(self):
        text = self.call("github", expected=0)
        self.assertIn("人工", text)
        self.assertEqual(self.file.read_bytes(), b"encrypted-only")
        self.assertEqual(stat.S_IMODE(self.file.stat().st_mode), 0o600)
        self.assertEqual(list(self.store.iterdir()), [self.file])
        self.assertEqual({call.args[1] for call in self.conn.request.call_args_list}, set(self.responses))
        for call in self.connection.call_args_list:
            self.assertEqual(call.args[0], "api.github.com")
            self.assertGreater(call.kwargs["timeout"], 0)
        for call in self.conn.request.call_args_list:
            self.assertEqual(call.args[0], "GET")
            self.assertEqual(call.kwargs["headers"]["Authorization"], "Bearer " + FAKE.decode())
            self.assertNotIn(FAKE.decode(), call.args[1])
        self.exec.assert_called_once()
        cmd, opts = self.exec.call_args
        self.assertEqual(cmd[0], ["/usr/bin/systemd-creds", "encrypt", "--name=github", "-", "-"])
        self.assertEqual(opts["input"], FAKE)
        self.assertNotIn(FAKE.decode(), str(opts["env"]))
        self.assertEqual(opts["stderr"], subprocess.DEVNULL)
        self.assertGreater(opts["timeout"], 0)

    def test_invalid_credentials_or_cli_never_contact_any_service(self):
        for data in (b"", b"ghp_" + b"x" * 45, FAKE + b"\n", FAKE + b" ", FAKE + b"\r",
                     FAKE + b"\x00", FAKE + b"\x7f", FAKE + b"\xff", FAKE * 512):
            self.call("github", data=data)
        self.call("github", FAKE.decode(), expected=2)
        self.call("unknown", expected=2)
        for data in (FAKE, FAKE_PEM * 2, FAKE_PEM.replace(b"RSA PRIVATE", b"PUBLIC"),
                     FAKE_PEM.replace(b"\n", b"\x00"), FAKE_PEM.replace(b"eHh4", b"????")):
            self.call("wechat", data=data)
        self.connection.assert_not_called()
        self.exec.assert_not_called()
        self.assertFalse(self.file.exists())

    def test_reject_redirects_scope_mismatch_expired_packages_and_bad_api_responses(self):
        for path, answer in (
            ("/user", Reply({"message": FAKE.decode()}, 401)),
            (API, Reply(None, 302, SIGNED)),
            (API, Reply({"full_name": "someone/fork", "private": False})),
            (PRIVATE, Reply([{"full_name": "do-not-display"}])),
            (API + "/git/ref/heads/main", Reply({"ref": "refs/heads/fork"})),
            (API + "/git/ref/heads/backend-main", Reply([], 403)),
            (ARTIFACTS, Reply({"artifacts": [{"expired": True, "id": 17, "name": "delivery-lite"}]})),
            (ZIP, Reply(None, 302, "http://other.invalid/unsafe")),
            (ZIP, Reply(None, 302)), (ZIP, Reply({}, 200)), (ZIP, Reply({}, 403)),
        ):
            with self.subTest(path=path), patch.dict(self.responses, {path: answer}):
                self.call("github")
        self.conn.getresponse.side_effect = TimeoutError(FAKE.decode())
        self.call("github")
        self.exec.assert_not_called()
        self.assertFalse(self.file.exists())

    def test_wechat_uses_a_separate_slot_and_no_network(self):
        self.call("wechat", data=FAKE_PEM, expected=0)
        self.assertEqual((self.store / "zhongshu-v3-wechat.cred").read_bytes(), b"encrypted-only")
        self.assertFalse(self.file.exists())
        self.assertIn("--name=wechat", self.exec.call_args.args[0])
        self.assertEqual(self.exec.call_args.kwargs["input"], FAKE_PEM)
        self.connection.assert_not_called()

    def test_rotation_requires_explicit_flag_and_preserves_old_file_on_failure(self):
        self.call("github", "--rotate")
        self.call("github", expected=0)
        before = self.file.stat().st_ino
        self.call("github")
        self.exec.return_value = subprocess.CompletedProcess([], 1, stdout=FAKE)
        self.call("github", "--rotate")
        self.exec.return_value = subprocess.CompletedProcess([], 0, stdout=FAKE)
        self.call("github", "--rotate")
        self.exec.side_effect = subprocess.TimeoutExpired(["test"], 2, stderr=FAKE)
        self.call("github", "--rotate")
        self.assertEqual(self.file.stat().st_ino, before)
        self.assertEqual(self.file.read_bytes(), b"encrypted-only")
        self.exec.side_effect = None
        self.exec.return_value = subprocess.CompletedProcess([], 0, stdout=b"encrypted-second")
        self.call("github", "--rotate", expected=0)
        self.assertNotEqual(self.file.stat().st_ino, before)
        self.assertEqual(self.file.read_bytes(), b"encrypted-second")
        self.assertEqual(list(self.store.iterdir()), [self.file])

    def test_no_tty_unsafe_directory_symlink_or_insecure_target(self):
        stream = io.BytesIO(FAKE)
        stream.isatty = lambda: True
        with contextlib.redirect_stderr(io.StringIO()):
            self.assertEqual(enroll.main(["github"], stream), 1)
        self.assertEqual(stream.tell(), 0)
        self.store.mkdir(exist_ok=True)
        self.store.chmod(0o777)
        self.call("github")
        self.store.chmod(0o700)
        other = self.store / "other"
        other.write_bytes(b"preserve")
        self.file.symlink_to(other)
        self.call("github", "--rotate")
        self.assertEqual(other.read_bytes(), b"preserve")
        self.file.unlink()
        self.file.write_bytes(b"old")
        self.file.chmod(0o644)
        self.call("github", "--rotate")
        self.assertEqual(self.file.read_bytes(), b"old")
        self.exec.assert_not_called()

    def test_first_write_uses_exclusive_install_and_cleans_up_failed_publication(self):
        def race(src, dest):
            self.file.write_bytes(b"another-operator")
            raise FileExistsError()
        with patch.object(enroll.os, "link", side_effect=race):
            self.call("github")
        self.assertEqual(self.file.read_bytes(), b"another-operator")
        self.assertEqual(list(self.store.iterdir()), [self.file])


if __name__ == "__main__":
    unittest.main()
