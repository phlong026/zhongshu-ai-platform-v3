"""Exercise media provisioning without touching system packages or the network."""
import hashlib
import io
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))
import media_deps as media


URI = "http://archive.ubuntu.com/ubuntu/pool/main/f/ffmpeg/ffmpeg_1_amd64.deb"
NAME = "ffmpeg_2%3a1_amd64.deb"
DATA = b"valid deb"
DIGEST = hashlib.sha256(DATA).hexdigest()
ROW = f"'{URI}' {NAME} {len(DATA)} SHA256:{DIGEST}"
PLAN = f"0 upgraded, 1 newly installed, 0 to remove and 0 not upgraded.\n{ROW}\n"
PACKAGES = ["ffmpeg", "libheif-examples", "libheif-plugin-libde265",
            "libheif-plugin-x265", "libheif-plugin-aomdec"]


class MediaDepsTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.output = self.root / "output"
        self.cache = self.root / "media-debs"
        self.commands = []
        self.plan = PLAN
        self.response = DATA
        self.unavailable = set()
        self.status = "install ok installed\n" * len(PACKAGES)
        self.archives = {}
        runner = patch.object(subprocess, "run", side_effect=self.run_command)
        runner.start()
        self.addCleanup(runner.stop)

    def run_command(self, args, **kwargs):
        self.assertGreater(kwargs["timeout"], 0)
        self.commands.append(args)
        result = ""
        if "--print-uris" in args:
            result = self.plan
        elif args[0] == "curl":
            if args[-1] in self.unavailable:
                raise subprocess.TimeoutExpired(args, kwargs["timeout"])
            Path(args[args.index("--output") + 1]).write_bytes(self.response)
        elif args[0] == "dpkg-query":
            result = self.status
        elif "install" in args:
            self.assertIn("--no-download", args)
            self.assertIn("--no-install-recommends", args)
            self.assertEqual(args[-5:], PACKAGES)
            option = next(arg for arg in args if arg.startswith("Dir::Cache::archives="))
            directory = Path(option.split("=", 1)[1])
            self.archives = {p.name: p.read_bytes() for p in directory.glob("*.deb")}
        return subprocess.CompletedProcess(args, 0, stdout=result)

    def provision(self):
        media.plan(self.root, self.output)
        with redirect_stdout(io.StringIO()) as log:
            media.install(self.root)
        return log.getvalue()

    def test_plan_uses_fresh_apt_and_content_key(self):
        media.plan(self.root, self.output)
        self.assertEqual(self.commands[0][:2], ["sudo", "apt-get"])
        self.assertIn("update", self.commands[0])
        self.assertIn("Acquire::ForceHash=sha256", self.commands[1])
        self.assertEqual(self.commands[1][-5:], PACKAGES)
        key = self.output.read_text()
        self.assertRegex(key, r"^key=[0-9a-f]{64}\n$")
        self.plan = PLAN.replace("archive.ubuntu.com", "security.ubuntu.com")
        media.plan(self.root, self.output)
        self.assertEqual(self.output.read_text(), key * 2)
        self.plan = PLAN.replace(DIGEST, "a" * 64)
        media.plan(self.root, self.output)
        self.assertNotEqual(self.output.read_text(), key * 3)

    def test_hosted_runner_mirror_list_keeps_the_signed_package_identity(self):
        prefix = "mirror+file:/etc/apt/apt-mirrors.txt/"
        self.plan = PLAN.replace("http://archive.ubuntu.com/ubuntu/", prefix)
        self.provision()
        [download] = [args[-1] for args in self.commands if args[0] == "curl"]
        self.assertEqual(download, URI.replace("http:", "https:"))
        self.assertEqual(self.archives, {NAME: DATA})
        for invalid in ("mirror+file:/tmp/fake/pool/", prefix + "other/"):
            with self.assertRaises(ValueError):
                media.parse_plan(self.plan.replace(prefix + "pool/", invalid))

    def test_missing_or_weak_hash_and_unsafe_name_fail_before_cache(self):
        for bad in (PLAN.replace("SHA256:", "MD5Sum:"), PLAN.replace(DIGEST, "a"),
                    PLAN.replace(NAME, "../bad.deb"), PLAN.replace(ROW, ""),
                    PLAN + ROW, PLAN.replace(URI, "file:///etc/passwd")):
            with self.subTest(bad=bad):
                self.plan = bad
                with self.assertRaises(ValueError):
                    media.plan(self.root, self.output)
                self.assertFalse(self.output.exists())

    def test_cold_then_warm_install_with_extra_files(self):
        self.assertIn("hits=0/1", self.provision())
        self.assertEqual((self.cache / NAME).read_bytes(), DATA)
        (self.cache / "extra.deb").write_bytes(b"untrusted")
        self.commands.clear()
        log = self.provision()
        self.assertIn("hits=1/1", log)
        self.assertIn("bytes=9/9", log)
        self.assertEqual(self.archives, {NAME: DATA})
        self.assertFalse(any(args[0] == "curl" for args in self.commands))
        self.assertEqual(self.commands[-1][0], "dpkg-query")

    def test_corrupt_cache_is_replaced_only_after_verification(self):
        self.cache.mkdir()
        for data in (b"short", b"x" * len(DATA)):
            (self.cache / NAME).write_bytes(data)
            self.assertIn("hits=0/1", self.provision())
            self.assertEqual(self.archives, {NAME: DATA})
            self.assertEqual((self.cache / NAME).read_bytes(), DATA)

    def test_staged_bytes_are_checked_even_if_source_changes(self):
        self.cache.mkdir()
        cached = self.cache / NAME
        cached.write_bytes(DATA)
        copy = media.shutil.copyfile

        def poison(source, target):
            if source == cached:
                cached.write_bytes(b"x" * len(DATA))
            copy(source, target)

        with patch.object(media.shutil, "copyfile", side_effect=poison):
            self.assertIn("hits=0/1", self.provision())
        self.assertEqual(self.archives, {NAME: DATA})

    def test_link_cannot_be_reused_or_overwritten_through_target(self):
        self.cache.mkdir()
        target = self.root / "target"
        target.write_bytes(DATA)
        link = self.cache / NAME
        if os.name == "nt":
            # Windows users without the symlink privilege can still exercise the rejection.
            link.write_bytes(DATA)
            symlinks = patch.object(Path, "is_symlink", lambda path: path == link)
            symlinks.start()
            self.addCleanup(symlinks.stop)
        else:
            link.symlink_to(target)
        self.assertIn("hits=0/1", self.provision())
        if os.name != "nt":
            self.assertFalse(link.is_symlink())
        self.assertEqual(target.read_bytes(), DATA)

    def test_mirror_timeout_retries_with_same_digest(self):
        self.unavailable.add(URI)
        self.provision()
        downloads = [args[-1] for args in self.commands if args[0] == "curl"]
        self.assertEqual(downloads, [URI, URI.replace("http:", "https:")])
        self.assertEqual(self.archives, {NAME: DATA})

    def test_failed_apt_update_does_not_produce_output(self):
        with patch.object(subprocess, "run", side_effect=subprocess.CalledProcessError(1, "apt-get")):
            with self.assertRaises(subprocess.CalledProcessError):
                media.plan(self.root, self.output)
        self.assertFalse(self.output.exists())

    def test_bad_download_never_reaches_apt(self):
        self.response = b"x" * len(DATA)
        with self.assertRaises(RuntimeError):
            self.provision()
        self.assertFalse(self.archives)
        self.assertFalse((self.cache / NAME).exists())
        self.assertTrue(any("archive.ubuntu.com" in args[-1] for args in self.commands))
        self.assertTrue(any("security.ubuntu.com" in args[-1] for args in self.commands))

    def test_missing_package_fails_after_apt(self):
        self.status = "install ok installed\n" * 4
        with self.assertRaises(RuntimeError):
            self.provision()

    def test_empty_plan_still_runs_install_and_checks_status(self):
        self.plan = "0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n"
        self.assertIn("hits=0/0", self.provision())
        self.assertIn("install", self.commands[-2])
        self.assertEqual(self.commands[-1][0], "dpkg-query")


if __name__ == "__main__":
    unittest.main()
