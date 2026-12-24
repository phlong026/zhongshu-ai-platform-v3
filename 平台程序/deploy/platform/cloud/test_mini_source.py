"""Offline source, incremental cache and delivery-lite cross-checks."""
import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import Mock, patch
import warnings
import zipfile
import prepare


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

    def seed(self):
        self.cache = self.folder / "cache.zip"
        self.api = Mock()
        self.source = dict(id=12, size=self.archive.stat().st_size, digest="b" * 64)
        def download(source, target):
            self.assertEqual(source, self.source)
            with zipfile.ZipFile(target, "w") as bundle:
                bundle.write(self.archive, "wechat-source.tar.gz")
        self.download = download
        self.api.download.side_effect = download
        with tempfile.TemporaryDirectory(dir=self.folder) as tmp:
            stats = mini_source.assemble(self.api, self.source, self.lite, SHA, self.cache, Path(tmp) / "project")
        self.assertEqual(stats, dict(files=4, source_transport="archive", source_reused=0,
                                     source_bytes=self.source["size"]))
        self.api.download.assert_called_once()
        self.api.blob.assert_not_called()
        self.api.reset_mock()
        self.api.download.side_effect = AssertionError("unexpected archive download")

    def next_commit(self, files):
        self.next_sha = "d" * 40
        self.manifest = dict(frontendCommit=self.next_sha, files={
            "wechat-project/" + name: hashlib.sha256(data).hexdigest() for name, data in files.items()})
        self.write_lite()
        tree = [dict(path=name, type="blob", mode="100644", size=len(data), sha=f"{idx:040x}")
                for idx, (name, data) in enumerate(files.items(), 1)]
        self.api.get.return_value = {"truncated": False, "tree": tree}
        self.api.blob.side_effect = lambda sha, size: list(files.values())[int(sha, 16)-1]
        return tree

    def assemble(self):
        return mini_source.assemble(self.api, self.source, self.lite, self.next_sha, self.cache, self.output)

    def test_tools_only_change_reuses_source_across_commits_without_project_download(self):
        self.seed()
        self.next_commit(self.files)
        self.assertEqual(self.assemble(), dict(files=4, source_transport="cache", source_reused=4, source_bytes=0))
        self.api.download.assert_not_called()
        self.api.blob.assert_not_called()
        self.assertEqual((self.output / "miniprogram/app.json").read_bytes(), self.files["miniprogram/app.json"])

    def test_fetches_only_unique_changed_bytes_drops_deletions_and_reuses_renames(self):
        self.seed()
        files = dict(self.files)
        files["miniprogram/icon.png"] = files.pop("miniprogram/images/小程序.png")
        files["miniprogram/app.json"] = files["miniprogram/twin.json"] = b"changed"
        self.next_commit(files)
        stats = self.assemble()
        self.assertEqual(stats, dict(files=5, source_transport="incremental", source_reused=3, source_bytes=7))
        self.api.get.assert_called_once_with("git/trees/" + self.next_sha + "?recursive=1")
        self.api.blob.assert_called_once_with("2".zfill(40), 7)
        self.assertEqual({p.relative_to(self.output).as_posix(): p.read_bytes()
                          for p in self.output.rglob("*") if p.is_file()}, files)
        with zipfile.ZipFile(self.cache) as cache:
            self.assertEqual(set(cache.namelist()), set(self.manifest["files"].values()))

    def test_deletion_alone_needs_no_payload_and_drops_obsolete_cache_entry(self):
        self.seed()
        files = dict(self.files)
        removed = "miniprogram/images/小程序.png"
        digest = hashlib.sha256(files.pop(removed)).hexdigest()
        self.next_commit(files)
        self.assertEqual(self.assemble(), dict(files=3, source_transport="cache", source_reused=3, source_bytes=0))
        self.assertFalse((self.output / removed).exists())
        with zipfile.ZipFile(self.cache) as cache:
            self.assertNotIn(digest, cache.namelist())
        self.api.blob.assert_not_called()
        self.api.download.assert_not_called()

    def test_broken_cache_directory_is_reported_and_rebuilt_from_project_only(self):
        self.seed()
        self.cache.write_bytes(b"broken")
        self.api.download.side_effect = self.download
        self.next_sha = SHA
        with self.assertLogs("mini_source", level="WARNING") as events:
            self.assertEqual(self.assemble()["source_transport"], "archive")
        self.assertIn("wechat_cache_unreadable", events.output[0])
        self.api.download.assert_called_once()
        self.api.blob.assert_not_called()

    def test_incomplete_tree_and_invalid_cache_have_distinct_safe_reasons(self):
        self.seed()
        self.next_commit(self.files)
        self.api.get.return_value["truncated"] = True
        with self.assertRaisesRegex(prepare.Rejected, "Incomplete WeChat tree"):
            self.assemble()
        self.cache.unlink()
        self.cache.symlink_to(self.lite)
        with self.assertRaisesRegex(prepare.Rejected, "Invalid WeChat cache"):
            self.assemble()
        self.api.download.assert_not_called()

    def test_corrupt_cached_file_is_repaired_without_redownloading_the_archive(self):
        self.seed()
        self.next_commit(self.files)
        bad = hashlib.sha256(self.files["miniprogram/app.json"]).hexdigest()
        with zipfile.ZipFile(self.cache, "w") as cache:
            for data in self.files.values():
                digest = hashlib.sha256(data).hexdigest()
                cache.writestr(digest, b"wrong" if digest == bad else data)
        with self.assertLogs("mini_source", level="WARNING") as events:
            self.assertEqual(self.assemble()["source_reused"], 3)
        self.assertIn("wechat_cache_member_invalid", events.output[0])
        self.api.blob.assert_called_once()
        self.assertEqual((self.output / "miniprogram/app.json").read_bytes(), self.files["miniprogram/app.json"])

    def test_bad_tree_or_blob_does_not_replace_cache_or_expose_partial_output(self):
        self.seed()
        before = self.cache.read_bytes()
        files = dict(self.files, **{"miniprogram/app.json": b"new"})
        for change in ("truncated", "missing", "duplicate", "link", "size", "tampered", "timeout"):
            tree = self.next_commit(files)
            if change == "truncated":
                self.api.get.return_value["truncated"] = True
            elif change == "missing":
                tree.pop()
            elif change == "duplicate":
                tree.append(tree[0])
            elif change == "link":
                tree[1]["mode"] = "120000"
            elif change == "size":
                tree[1]["size"] = mini_source.MAX_FILE + 1
            elif change == "tampered":
                self.api.blob.side_effect = lambda sha, size: b"bad"
            else:
                self.api.blob.side_effect = TimeoutError
            with self.subTest(change=change), self.assertRaises((ValueError, TimeoutError)):
                self.assemble()
            self.assertFalse(self.output.exists())
            self.assertEqual(self.cache.read_bytes(), before)
        self.assertEqual(self.api.blob.call_count, 2)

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
