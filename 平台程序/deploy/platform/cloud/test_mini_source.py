"""Offline codeload-to-delivery-lite cross-checks."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch
import warnings
import zipfile


spec = importlib.util.spec_from_file_location("mini_source", Path(__file__).with_name("mini_source.py"))
mini_source = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mini_source)

SHA = "a" * 40
ROOT = "zhongshu-ai-platform-v3-" + SHA


class MiniSourceTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.folder = Path(temp.name)
        self.archive = self.folder / "source.tar.gz"
        self.lite = self.folder / "delivery-lite.zip"
        self.output = self.folder / "wechat-project"
        self.files = {
            "project.config.json": b'{"miniprogramRoot":"miniprogram/"}',
            "miniprogram/app.json": b'{"pages":["home"]}',
            "miniprogram/config/env.js": b'throw Error("never execute me");',
            "miniprogram/images/小程序.png": b"image",
        }
        self.manifest = {"frontendCommit": SHA, "files": {
            "wechat-project/" + name: hashlib.sha256(data).hexdigest() for name, data in self.files.items()
        }}
        self.manifest["files"]["platform.jar"] = "b" * 64
        self.write_lite()
        self.write_source()

    def write_lite(self, data=None, duplicate=False):
        with zipfile.ZipFile(self.lite, "w") as lite, warnings.catch_warnings():
            warnings.simplefilter("ignore", UserWarning)
            for _ in range(2 if duplicate else 1):
                lite.writestr("manifest.json", data or json.dumps(self.manifest))

    def write_source(self, *, files=None, extra=(), root=ROOT):
        with tarfile.open(self.archive, "w:gz") as tar:
            for path in ("", "miniprogram/", "miniprogram/config/"):
                info = tarfile.TarInfo(root + "/" + path)
                info.type = tarfile.DIRTYPE
                tar.addfile(info)
            payload = {"scripts/run.sh": b"not part of the project", **(self.files if files is None else files)}
            for name, data in payload.items():
                info = tarfile.TarInfo(root + "/" + name)
                info.size = len(data)
                info.mode = 0o777
                tar.addfile(info, io.BytesIO(data))
            for path, kind in extra:
                info = tarfile.TarInfo(path)
                info.type = kind
                if kind in (tarfile.SYMTYPE, tarfile.LNKTYPE):
                    info.linkname = ROOT + "/project.config.json"
                tar.addfile(info)

    def extract(self, sha=SHA):
        return mini_source.extract(self.archive, self.lite, sha, self.output)

    def reject(self, sha=SHA):
        with self.assertRaises((ValueError, OSError, EOFError, tarfile.TarError, zipfile.BadZipFile)):
            self.extract(sha)
        self.assertFalse(self.output.exists())
        self.assertEqual(set(self.folder.iterdir()), {self.archive, self.lite})

    def test_reviewed_single_archive_matches_the_independent_manifest(self):
        wrapper = self.folder / "artifact.zip"
        target = self.folder / "source-from-action.tar.gz"
        with zipfile.ZipFile(wrapper, "w") as bundle:
            bundle.write(self.archive, "wechat-source.tar.gz")
        mini_source.unwrap(wrapper, target)
        self.assertEqual(mini_source.extract(target, self.lite, SHA, self.output), len(self.files))
        for names in (["../wechat-source.tar.gz"], ["wechat-source.tar.gz", "extra"], []):
            with zipfile.ZipFile(wrapper, "w") as bundle:
                for name in names:
                    bundle.write(self.archive, name)
            with self.assertRaises(ValueError):
                mini_source.unwrap(wrapper, self.folder / "refused")
            self.assertFalse((self.folder / "refused").exists())

    def test_only_verified_wechat_files_are_published(self):
        self.assertEqual(self.extract(), len(self.files))
        found = {p.relative_to(self.output).as_posix(): p.read_bytes()
                 for p in self.output.rglob("*") if p.is_file()}
        self.assertEqual(found, self.files)
        self.assertFalse((self.output / "miniprogram/config/env.js").stat().st_mode & 0o111)

    def test_exact_sha_is_required_in_argument_manifest_and_source_prefix(self):
        for sha in ["main", SHA[:8], SHA.upper(), "b" * 40]:
            self.reject(sha)
        for root in [ROOT[:-1], "other-project-" + SHA, ROOT + "/nested"]:
            self.write_source(root=root)
            self.reject()

    def test_missing_tampered_and_extra_files_are_rejected(self):
        changed = dict(self.files)
        del changed["miniprogram/app.json"]
        for files in (changed, {**self.files, "miniprogram/config/env.js": b"changed"},
                      {**self.files, "miniprogram/other.js": b"file"}):
            self.write_source(files=files)
            self.reject()

    def test_rejects_links_special_members_duplicate_paths_and_traversal(self):
        for path, kind in [
            ("../outside", tarfile.REGTYPE), (ROOT + "/miniprogram/../file", tarfile.REGTYPE),
            (ROOT + "/project.config.json", tarfile.REGTYPE), (ROOT + "/miniprogram/", tarfile.DIRTYPE),
            (ROOT + "/dir\\file", tarfile.REGTYPE), (ROOT + "//other", tarfile.REGTYPE),
            (ROOT + "/miniprogram/link", tarfile.SYMTYPE), (ROOT + "/dir/link", tarfile.LNKTYPE),
            (ROOT + "/miniprogram/socket", tarfile.FIFOTYPE), ("/etc/test-invalid", tarfile.REGTYPE),
        ]:
            with self.subTest(path=path):
                self.write_source(extra=[(path, kind)])
                self.reject()

    def test_manifest_must_be_unique_and_confined_to_mini_files(self):
        self.write_lite(duplicate=True)
        self.reject()
        self.write_lite(data='{"files":{},' + json.dumps(self.manifest)[1:])
        self.reject()
        for name in ["wechat-project/other.js", "wechat-project/miniprogram/../../bad"]:
            self.manifest["files"][name] = "a" * 64
            self.write_lite()
            self.reject()
            del self.manifest["files"][name]

    def test_resource_limits_and_truncation_leave_no_partial_output(self):
        for field in ("MAX_SOURCE", "MAX_TAR", "MAX_MEMBERS", "MAX_FILE", "MAX_PROJECT", "MAX_MANIFEST"):
            with self.subTest(field=field), patch.object(mini_source, field, 1):
                self.reject()
        self.archive.write_bytes(self.archive.read_bytes()[:-4])
        self.reject()

    def test_existing_output_and_symlink_are_never_replaced(self):
        self.output.mkdir()
        with self.assertRaises((ValueError, OSError)):
            self.extract()
        self.assertEqual(list(self.output.iterdir()), [])
        self.output.rmdir()
        self.output.symlink_to(self.folder)
        with self.assertRaises((ValueError, OSError)):
            self.extract()
        self.assertTrue(self.output.is_symlink())


if __name__ == "__main__":
    unittest.main()
