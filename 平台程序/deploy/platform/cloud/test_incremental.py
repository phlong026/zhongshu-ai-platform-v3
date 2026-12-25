"""Exercise the real CI payload contract without a network or production credentials."""
import hashlib
import io
import json
import os
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch

import github_source as src
import prepare
import test_prepare as fixtures
from test_pack_modules import jar_fixture

import cloud


def bundle(contents):
    raw = io.BytesIO()
    with zipfile.ZipFile(raw, "w") as archive:
        for name, data in contents.items():
            archive.writestr(name, data)
    return raw.getvalue()


def package(number, data):
    return {"id": number, "digest": hashlib.sha256(data).hexdigest(), "size": len(data)}


class Deployment(unittest.TestCase):
    def setUp(self):
        work = tempfile.TemporaryDirectory()
        self.addCleanup(work.cleanup)
        self.root = Path(work.name)
        patcher = patch.object(cloud, "STATE", self.root)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.fixture = fixtures.PrepareTest()
        self.fixture.setUp()
        self.addCleanup(self.fixture.doCleanups)
        self.front = "a" * 40
        self.back = "b" * 40
        self.jar = self.root / "platform.jar"
        self.web = self.root / "admin"
        self.stats = {}
        self.previous = {"jar_path": self.jar, "web_root": self.web}
        self.downloads, self.spans = [], []

    def test_new_workflow_is_control_only_when_accompanied_by_no_business_changes(self):
        from unittest.mock import Mock
        api = Mock()
        files = [{"status": "modified", "filename": src.PAIR}]
        api.get.return_value = {"status": "ahead", "files": files}
        self.assertEqual(cloud.classification(api, "backend-main", self.front, self.back), "control")
        files.append({"status": "modified", "filename": "平台程序/admin-ui/src/main.ts"})
        with patch.dict("sys.modules", policy=Mock(**{"classify.return_value": "manual"})):
            self.assertEqual(cloud.classification(api, "backend-main", self.front, self.back), "manual")

    def build(self, *, records=False):
        import pack_modules
        data = self.fixture.payload
        (self.web / "assets").mkdir(parents=True)
        # Real nested ZIP, with a payload large enough to make accidental full transfers visible.
        data["platform.jar"] = (jar_fixture("new-version") if records
                                else bundle({"BOOT-INF/resource": b"large" * 65536}))
        self.jar.write_bytes(data["platform.jar"])
        self.fixture.web["assets/other.txt"] = os.urandom(50000)
        files = self.fixture.manifest["files"]
        files["platform.jar"] = fixtures.sha(self.jar.read_bytes())
        for name, raw in self.fixture.web.items():
            (self.web / name).write_bytes(raw)
            files["web/admin/" + name] = fixtures.sha(raw)
        data["manifest.json"] = fixtures.encoded(self.fixture.manifest)
        target = self.root / "web.tgz"
        rows = pack_modules.pack_web(self.web, target, files)
        data["admin-web.tgz"] = target.read_bytes()
        self.lite = bundle(data)
        self.pkg = dict(package(20, self.lite), frontend=self.front, backend=self.back, run=99, attempt=1)
        self.docs = {name: value for name, value in data.items() if name not in ("admin-web.tgz", "platform.jar")}
        self.modules = {"schema": 1, "artifact_id": 20, "artifact_digest": self.pkg["digest"],
                        "jar_size": self.jar.stat().st_size, "web": rows}
        if records:
            with self.jar.open("rb") as source:
                self.modules.update(schema=2, jar_records=pack_modules.jar_records(source))
        self.bind()

    def bind(self):
        self.index = bundle({**self.docs, "modules.json": fixtures.encoded(self.modules)})
        self.pkg["index"] = package(21, self.index)

    def download(self, pkg, dest):
        self.downloads.append(pkg["id"])
        dest.write_bytes(self.index if pkg["id"] == 21 else self.lite)

    def fetch_ranges(self, pkg, stream, spans):
        self.assertEqual(pkg, self.pkg)
        for start, end in spans:
            self.spans.append((start, end))
            os.pwrite(stream.fileno(), self.lite[start:end], start)
        return sum(b - a for a, b in spans)

    def deliver(self, prior=None):
        def verify(api, pkg, path):
            src.need(fixtures.sha(path.read_bytes()) == pkg["digest"], "artifact_digest_changed")
        with patch.object(cloud.trust, "verify", side_effect=verify):
            return cloud.delivery(self, self.pkg, self.root, prior, previous=self.previous, stats=self.stats)

    def test_new_pair_reuses_all_modules_but_passes_existing_full_validator(self):
        self.build()
        result = self.deliver()
        self.assertEqual(result.read_bytes(), self.lite)
        self.assertEqual(self.downloads, [21])
        self.assertEqual(self.stats["web_reused"], len(self.fixture.web))
        self.assertTrue(self.stats["jar_reused"])
        self.assertLess(self.stats["download_bytes"], len(self.lite) // 10)
        self.assertEqual(self.stats["download_bytes"], len(self.index) + sum(b-a for a, b in self.spans))
        self.fixture.options.update(zip=result, digest=self.pkg["digest"])
        self.assertEqual(self.fixture.cli().returncode, 0)
        self.assertEqual(self.deliver(prior=self.pkg), result)
        self.assertEqual(self.stats["download_bytes"], 0)
        self.assertEqual(self.stats["transport"], "cache")

    def test_only_changed_web_member_is_fetched_and_historical_assets_untouched(self):
        self.build()
        (self.web / "assets/other.txt").write_bytes(b"previous" * 6250)
        history = self.web / "assets/legacy.js"
        history.write_bytes(b"keep")
        self.assertEqual(self.deliver().read_bytes(), self.lite)
        self.assertEqual(history.read_bytes(), b"keep")
        self.assertEqual(self.stats["web_reused"], len(self.fixture.web) - 1)
        self.assertTrue(self.stats["jar_reused"])
        self.assertTrue(50000 <= self.stats["download_bytes"] < 70000)

    def test_changed_nested_class_reuses_moved_records_and_preserves_original(self):
        self.build(records=True)
        old = jar_fixture("old")
        self.previous["old_jar"] = fixtures.sha(old)
        self.jar.write_bytes(old)
        result = self.deliver()
        self.assertEqual(result.read_bytes(), self.lite)
        self.assertEqual(self.jar.read_bytes(), old)
        self.assertEqual(self.stats["jar_source"], "records")
        self.assertFalse(self.stats["jar_reused"])
        self.assertEqual(self.stats["jar_reused_records"], 2)
        self.assertEqual(self.stats["jar_records"], 7)
        self.assertGreater(self.stats["jar_reused_bytes"], 300000)
        self.assertEqual(self.stats["jar_reused_bytes"] + self.stats["jar_download_bytes"], self.modules["jar_size"])
        self.assertEqual(self.stats["download_bytes"], len(self.index) + sum(b-a for a, b in self.spans))
        self.assertLess(self.stats["download_bytes"], 15000)
        self.fixture.options.update(zip=result, digest=self.pkg["digest"])
        self.assertEqual(self.fixture.cli().returncode, 0)
        first = json.loads((self.root / "last-transfer.json").read_bytes())["transfer"]
        self.assertEqual(first, self.stats)
        self.assertGreaterEqual(first["elapsed_ms"], 0)
        self.deliver(self.pkg)
        self.assertEqual(self.stats["download_bytes"], 0)
        self.assertEqual(json.loads((self.root / "last-transfer.json").read_bytes())["transfer"], first)

    def test_invalid_record_inventory_rejected_before_payload(self):
        self.build(records=True)
        size = self.modules["jar_size"]
        digest = "4" * 64
        for rows in ([], [[True, digest], [size-1, digest]], [[0, digest], [size, digest]],
                     [[-1, digest], [size+1, digest]], [[size, "z"*64]], [[size-1, digest]],
                     [[size+1, digest]], [[size, digest, "../file"]], [[1, digest]] * 32769):
            with self.subTest(count=len(rows)), patch.dict(self.modules, jar_records=rows):
                self.bind()
                with tempfile.TemporaryDirectory(dir=self.root) as folder, patch.object(self, "root", Path(folder)), \
                        self.assertRaisesRegex(src.Block, "invalid_jar_records"):
                    self.deliver()
                self.assertFalse(self.spans)

    def test_wrong_record_digest_rejected_even_if_whole_zip_matches(self):
        self.build(records=True)
        self.modules["jar_records"][0][1] = "0" * 64
        self.bind()
        with self.assertRaisesRegex(src.Block, "jar_record_mismatch"):
            self.deliver()
        self.assertFalse((self.root / "delivery.zip").exists())
        self.assertFalse((self.root / "last-transfer.json").exists())

    def test_missing_baseline_downloads_jar_but_verifies_records(self):
        self.build(records=True)
        self.jar.unlink()
        self.assertEqual(self.deliver().read_bytes(), self.lite)
        self.assertEqual(self.stats["jar_source"], "download")
        self.assertEqual(self.stats["jar_reused_bytes"], 0)
        self.assertEqual(self.stats["jar_download_bytes"], self.modules["jar_size"])

    def test_corrupt_changed_class_cannot_replace_verified_cache(self):
        self.build(records=True)
        old = jar_fixture("old")
        self.jar.write_bytes(old)
        self.previous["old_jar"] = fixtures.sha(old)
        cache = self.root / "delivery.zip"
        prior = bundle(dict(self.fixture.payload, **{"platform.jar": old}))
        cache.write_bytes(prior)
        offset = self.lite.index(b"Query.class") + len(b"Query.class")
        self.lite = self.lite[:offset] + bytes([self.lite[offset] ^ 1]) + self.lite[offset+1:]
        with self.assertRaisesRegex(src.Block, "jar_record_mismatch"):
            self.deliver()
        self.assertEqual(cache.read_bytes(), prior)
        self.assertEqual(self.jar.read_bytes(), old)
        self.assertEqual(self.downloads, [21])
        self.assertFalse((self.root / "last-transfer.json").exists())

    def test_legacy_changed_jar_is_fetched_whole_without_rewriting_live_or_redownloading_web(self):
        self.build()
        self.jar.write_bytes(b"p" * self.jar.stat().st_size)
        self.assertEqual(self.deliver().read_bytes(), self.lite)
        self.assertEqual(self.jar.read_bytes()[:4], b"pppp")
        self.assertFalse(self.stats["jar_reused"])
        self.assertEqual(self.stats["web_reused"], len(self.fixture.web))
        self.assertTrue(self.jar.stat().st_size <= self.stats["download_bytes"] < len(self.lite))

    def test_blocked_preflight_does_not_redownload_new_jar_without_pair_receipt(self):
        self.build()
        self.jar.unlink()
        self.deliver()
        self.assertFalse(self.stats["jar_reused"])
        self.assertTrue((self.root / "last-transfer.json").is_file())
        self.spans.clear()
        with tempfile.TemporaryDirectory(dir=self.root) as t, patch.object(cloud.trust, "verify") as verify:
            cloud.delivery(self, self.pkg, t, None, previous=self.previous, stats=self.stats)
            verify.assert_called_once_with(self, self.pkg, self.root / "delivery.zip")
        self.assertEqual(self.downloads, [21])
        self.assertFalse(self.spans)
        self.assertEqual(self.stats["download_bytes"], 0)

    def test_same_jar_from_another_pair_is_only_data_not_approval(self):
        self.build()
        self.jar.unlink()
        previous = dict(self.fixture.payload, **{"acceptance.json": b"not an approval"})
        (self.root / "delivery.zip").write_bytes(bundle(previous))
        self.assertEqual(self.deliver().read_bytes(), self.lite)
        self.assertEqual(self.stats["jar_source"], "cache")
        self.assertLess(self.stats["download_bytes"], len(self.lite) // 10)

    def test_unmatched_cached_jar_does_not_replace_candidate_bytes(self):
        self.build()
        self.jar.unlink()
        wrong = b"x" * self.modules["jar_size"]
        previous = dict(self.fixture.payload, **{"platform.jar": wrong})
        (self.root / "delivery.zip").write_bytes(bundle(previous))
        self.assertEqual(self.deliver().read_bytes(), self.lite)
        self.assertEqual(self.stats["jar_source"], "download")
        self.assertGreater(self.stats["download_bytes"], len(wrong))

    def test_migration_denial_is_distinct_and_no_diagnostics_leak(self):
        import subprocess
        message = b"Packaged migration differs from live B\n"
        failure = subprocess.CalledProcessError(1, [], stderr=message)
        with patch.object(cloud, "command", side_effect=failure):
            with self.assertRaisesRegex(src.Block, "^migration_change_requires_manual_release$"):
                cloud.run_executor(self.root, "preflight")
            with self.assertRaises(subprocess.CalledProcessError):
                cloud.run_executor(self.root, "deploy")
            failure.stderr = b"other private error\n"
            with self.assertRaises(subprocess.CalledProcessError):
                cloud.run_executor(self.root, "preflight")

    def test_bad_index_recovery_or_origin_binding_stops_before_remote_payload(self):
        self.build()
        for field, value in (("artifact_id", 5), ("artifact_digest", "4"*64), ("schema", True),
                             ("web", self.modules["web"][:-1]), ("jar_size", -1)):
            with self.subTest(field=field), patch.dict(self.modules, {field: value}):
                self.bind()
                with tempfile.TemporaryDirectory(dir=self.root) as folder, patch.object(self, "root", Path(folder)), \
                        self.assertRaises((src.Block, prepare.Rejected)):
                    self.deliver()
                self.assertFalse(self.spans)
        self.docs["acceptance.json"] = fixtures.encoded(dict(self.fixture.evidence, postUpgradeRollback=False))
        self.bind()
        with self.assertRaises(prepare.Rejected):
            self.deliver()
        self.assertFalse(self.spans)

    def test_symlinks_and_missing_local_files_are_never_trusted(self):
        self.build()
        self.jar.unlink()
        target = self.web / "assets/other.txt"
        target.rename(self.root / "outside")
        target.symlink_to(self.root / "outside")
        self.assertEqual(self.deliver().read_bytes(), self.lite)
        self.assertEqual(self.stats["web_reused"], len(self.fixture.web)-1)
        self.assertFalse(self.stats["jar_reused"])

    def test_bad_index_digest_cannot_trigger_full_package_fallback(self):
        self.build()
        self.index += b"substituted"
        with self.assertRaisesRegex(src.Block, "artifact_digest_changed"):
            self.deliver()
        self.assertFalse(self.spans)
        self.assertEqual(self.downloads, [21])

    def test_compressor_difference_fetches_exact_members_instead_of_using_similar_bytes(self):
        self.build()
        with patch("pack_modules.web_member", return_value=b"other zlib"):
            self.assertEqual(self.deliver().read_bytes(), self.lite)
        self.assertEqual(self.stats["web_reused"], 0)
        self.assertTrue(self.stats["jar_reused"])

    def test_tampered_range_never_replaces_old_cache(self):
        self.build()
        cache = self.root / "delivery.zip"
        cache.write_bytes(b"previous")
        self.lite = b"?" + self.lite[1:]
        with self.assertRaises(src.Block):
            self.deliver()
        self.assertEqual(cache.read_bytes(), b"previous")
        self.assertEqual(self.downloads, [21])
