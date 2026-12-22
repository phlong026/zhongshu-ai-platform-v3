"""Offline delivery-lite fixtures and integration with the production validator."""
import hashlib
import importlib.util
import io
import json
import stat
import subprocess
import sys
import tarfile
import tempfile
import unittest
import warnings
import zipfile
from pathlib import Path
from unittest.mock import patch


HERE = Path(__file__).resolve().parent


def module(path):
    spec = importlib.util.spec_from_file_location(path.stem, path)
    loaded = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(loaded)
    return loaded


def sha(data):
    return hashlib.sha256(data).hexdigest()


def encoded(obj):
    return json.dumps(obj).encode("utf-8")


def web_archive(files, extra=()):
    output = io.BytesIO()
    with tarfile.open(fileobj=output, mode="w:gz") as archive:
        for name in (".", "./assets"):
            info = tarfile.TarInfo(name)
            info.type = tarfile.DIRTYPE
            archive.addfile(info)
        for name, data in files.items():
            info = tarfile.TarInfo("./" + name)
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))
        for name, kind in extra:
            info = tarfile.TarInfo(name)
            info.type = kind
            if kind in (tarfile.SYMTYPE, tarfile.LNKTYPE):
                info.linkname = "index.html"
            archive.addfile(info, io.BytesIO())
    return output.getvalue()


class PrepareTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.artifact = self.root / "delivery-lite.zip"
        self.output = self.root / "cloud-bbbbbbbb-001"
        self.web = {
            "index.html": b'<script type="module" src="/admin/assets/index-1.js"></script>',
            "clone-upload.html": b'<script type="module" src="/admin/assets/clone.js"></script>',
            "assets/index-1.js": b"index",
            "assets/clone.js": b"clone",
            "assets/other.txt": b"also verified",
        }
        jar = io.BytesIO()
        with zipfile.ZipFile(jar, "w") as boot:
            boot.writestr("META-INF/MANIFEST.MF", "Manifest-Version: 1.0")
        self.pair = {"frontendCommit": "a" * 40, "backendCommit": "b" * 40}
        files = {"platform.jar": sha(jar.getvalue()), "wechat-project/project.config.json": "d" * 64}
        files.update({"web/admin/" + name: sha(data) for name, data in self.web.items()})
        self.manifest = {**self.pair, "files": files}
        self.selection = {"frontendRef": "main", "backendRef": "b" * 40, "executorCommit": "b" * 40}
        self.evidence = {
            **self.pair, "pairSelection": self.selection, "packageSha256": "e" * 64,
            "externalHandover": {"status": "passed"}, "postUpgradeRollback": True,
            "failedMigrationRestartedOriginal": True, "restoredOldDataAndAPI": True,
            "incompatibleFinanceRollbackBlocked": True, "offlineEmptyEngine": {"api": "healthy"}
        }
        self.payload = {
            "platform.jar": jar.getvalue(),
            "admin-web.tgz": web_archive(self.web),
            "manifest.json": encoded(self.manifest),
            "acceptance.json": encoded(self.evidence),
            "release-pair-selection.json": encoded(self.selection),
            "external-handover-evidence.json": encoded(self.evidence["externalHandover"]),
            "SHA256SUMS": ("e" * 64 + "  zhongshu-paired-release.tar.gz\n").encode(),
        }
        self.options = {
            "zip": self.artifact, "output": self.output, "frontend": "a" * 40, "backend": "b" * 40,
            "tree": "c" * 40, "web-tree": "d" * 40, "old-jar": "1" * 64, "old-web": "2" * 64,
            "flyway": "201|0|" + "0" * 32, "prefix": "cloud",
        }

    def build(self, *, extra=(), skip=(), **changes):
        with warnings.catch_warnings(), zipfile.ZipFile(self.artifact, "w", zipfile.ZIP_DEFLATED) as output:
            warnings.simplefilter("ignore", UserWarning)
            for name, value in {**self.payload, **changes}.items():
                if name not in skip:
                    output.writestr(name, value)
            for name, value in extra:
                output.writestr(name, value)
        self.options["digest"] = sha(self.artifact.read_bytes())

    def arguments(self, **changes):
        args = {**self.options, **changes}
        return [item for key, val in args.items() for item in ("--" + key, str(val))]

    def cli(self, **changes):
        return subprocess.run([sys.executable, "-I", "-B", HERE / "prepare.py", *self.arguments(**changes)],
                              capture_output=True, text=True, timeout=10)

    def reject(self, **changes):
        result = self.cli(**changes)
        self.assertNotEqual(result.returncode, 0, result.stdout)
        self.assertNotIn("Traceback", result.stderr)
        self.assertFalse(self.output.exists())

    def test_valid_cli_output_is_accepted_by_real_release_executor(self):
        self.build()
        result = self.cli()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["verified_web_files"], len(self.web))
        self.assertEqual({p.name for p in self.output.iterdir()},
                         {"manifest.json", "release-spec.json", "platform.jar", "admin-web.tgz"})
        for name in ("platform.jar", "admin-web.tgz"):
            self.assertEqual((self.output / name).read_bytes(), self.payload[name])
        for name in ("manifest.json", "release-spec.json"):
            self.assertEqual(stat.S_IMODE((self.output / name).stat().st_mode), 0o600)
        executor = module(HERE.parent / "release_executor.py")
        spec = executor.load_spec(self.output)
        self.assertEqual(spec["expected_old"], {"jar_sha256": "1" * 64, "web_index_sha256": "2" * 64})
        self.assertEqual(spec["flyway_signature"], self.options["flyway"])
        manifest = json.loads((self.output / "manifest.json").read_text())
        self.assertEqual(manifest["main_merge_commit"], self.options["frontend"])
        self.assertEqual(manifest["commit"], self.options["backend"])
        self.assertEqual(manifest["tree"], self.options["tree"])
        self.assertEqual(manifest["web_source_tree"], self.options["web-tree"])
        self.assertEqual(manifest["web_sha256"], sha(self.payload["admin-web.tgz"]))
        self.assertTrue(executor.release_name_pattern(spec, manifest["commit"]).fullmatch(self.output.name))
        self.assertEqual(set(executor.validate_artifacts(self.output, manifest, spec)),
                         {"assets/index-1.js", "assets/clone.js"})

    def test_external_inputs_must_be_exact_and_old_state_is_mandatory(self):
        self.build()
        for field, value in [("digest", "0" * 64), ("frontend", "b"*40), ("backend", "a"*40),
                             ("old-jar", "x"*64), ("old-web", ""), ("tree", "main"), ("web-tree", ""),
                             ("prefix", "../old"), ("flyway", "201|1|" + "0"*32), ("flyway", "201|0|bad")]:
            with self.subTest(field=field):
                self.reject(**{field: value})

    def test_rejects_missing_changed_or_duplicated_ci_evidence(self):
        for key, value in [
            ("manifest.json", encoded({**self.manifest, "backendCommit": "f"*40})),
            ("manifest.json", b'{"files": {}, ' + self.payload["manifest.json"][1:]),
            ("acceptance.json", encoded({**self.evidence, "frontendCommit": "e"*40})),
            ("acceptance.json", encoded({**self.evidence, "postUpgradeRollback": False})),
            ("release-pair-selection.json", encoded({**self.selection, "backendRef": "a"*40})),
            ("external-handover-evidence.json", encoded({"status": "not_run_legacy_pair"})),
            ("SHA256SUMS", b"unrelated"),
            ("platform.jar", b"tampered"),
        ]:
            with self.subTest(field=key):
                self.build(**{key: value})
                self.reject()
        for missing in self.payload:
            with self.subTest(missing=missing):
                self.build(skip=[missing])
                self.reject()

    def test_rejects_unsafe_zip_and_preserves_other_paths(self):
        for path in ("platform.jar", "../escaped", "/tmp/forbidden", "release_executor.py", "sub/path"):
            with self.subTest(path=path):
                self.build(extra=[(path, b"unsafe")])
                self.reject()
        link = zipfile.ZipInfo("platform.jar")
        link.external_attr = (stat.S_IFLNK | 0o777) << 16
        self.build(skip=["platform.jar"], extra=[(link, self.payload["platform.jar"])])
        self.reject()
        self.assertFalse((self.root / "escaped").exists())

    def test_corrupt_download_and_web_archive_leave_no_release(self):
        self.build()
        self.artifact.write_bytes(b"not a zip")
        self.reject(digest=sha(self.artifact.read_bytes()))
        for broken in (b"invalid", self.payload["admin-web.tgz"][:-4]):
            self.build(**{"admin-web.tgz": broken})
            self.reject()
        self.assertEqual(list(self.root.iterdir()), [self.artifact])

    def test_rejects_tar_traversal_links_device_and_duplicate_members(self):
        for path, kind in [("../escaped", tarfile.REGTYPE), ("/root", tarfile.REGTYPE),
                           ("dir\\file", tarfile.REGTYPE), ("./assets", tarfile.DIRTYPE),
                           ("index.html", tarfile.REGTYPE), ("symbolic", tarfile.SYMTYPE),
                           ("hardlink", tarfile.LNKTYPE), ("namedpipe", tarfile.FIFOTYPE)]:
            with self.subTest(path=path):
                self.build(**{"admin-web.tgz": web_archive(self.web, [(path, kind)])})
                self.reject()

    def test_checks_every_web_file_and_manifest_inventory(self):
        for value in (None, b"damaged"):
            web = dict(self.web)
            if value is None:
                del web["assets/other.txt"]
            else:
                web["assets/other.txt"] = value
            self.build(**{"admin-web.tgz": web_archive(web)})
            self.reject()
        self.build(**{"admin-web.tgz": web_archive({**self.web, "unknown.js": b"extra"})})
        self.reject()

    def test_limits_decompressed_web_and_zip_member_sizes(self):
        self.build()
        prepare = module(HERE / "prepare.py")
        for limit in ("MAX_TAR", "MAX_MEMBERS", "MAX_ZIP", "MAX_WEB_FILE"):
            with self.subTest(limit=limit), patch.object(prepare, limit, 1):
                with self.assertRaises(ValueError):
                    prepare.main(self.arguments())
                self.assertFalse(self.output.exists())
        with patch.dict(prepare.LIMITS, {"platform.jar": 1}):
            with self.assertRaises(ValueError):
                prepare.main(self.arguments())
            self.assertFalse(self.output.exists())

    def test_web_manifest_depth_is_bounded_before_expanding_directory_names(self):
        deep = "x/" * 128 + "extra.js"
        self.manifest["files"]["web/admin/" + deep] = sha(b"module")
        self.build(**{"manifest.json": encoded(self.manifest),
                      "admin-web.tgz": web_archive({**self.web, deep: b"module"})})
        self.reject()

    def test_existing_destination_and_symlink_are_not_replaced(self):
        self.build()
        source_link = self.root / "download-link"
        source_link.symlink_to(self.artifact)
        self.reject(zip=source_link)
        self.output.mkdir()
        self.assertNotEqual(self.cli().returncode, 0)
        self.assertEqual(list(self.output.iterdir()), [])
        self.output.rmdir()
        self.output.symlink_to(self.root)
        self.assertNotEqual(self.cli().returncode, 0)
        self.assertTrue(self.output.is_symlink())


if __name__ == "__main__":
    unittest.main()
