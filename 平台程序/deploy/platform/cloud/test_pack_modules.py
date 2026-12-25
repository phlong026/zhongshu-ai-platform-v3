"""Exercise the same CI packaging commands and Web verifier used in production."""
import gzip
import hashlib
import io
import json
import os
import subprocess
import sys
import tarfile
import tempfile
import unittest
import zipfile
from pathlib import Path

import prepare

SCRIPT = Path(__file__).with_name("pack_modules.py")


def sha(data):
    return hashlib.sha256(data).hexdigest()


def jar_fixture(version):
    def archive(files, compression):
        raw = io.BytesIO()
        with zipfile.ZipFile(raw, "w") as jar:
            for name, data in files.items():
                jar.writestr(zipfile.ZipInfo(name), data, compress_type=compression)
        return raw.getvalue()

    # Move a large, unchanged class by changing the length and inventory before it.
    files = {"Query.class": version.encode(), version + ".txt": b"resource",
             "Stable.class": hashlib.shake_256(b"stable").digest(128 * 1024)}
    return archive({"BOOT-INF/lib/yudao-module-test.jar": archive(files, zipfile.ZIP_DEFLATED),
                    "BOOT-INF/lib/vendor.jar": b"opaque" * 32000}, zipfile.ZIP_STORED)


class PackModulesTest(unittest.TestCase):
    def setUp(self):
        home = tempfile.TemporaryDirectory()
        self.addCleanup(home.cleanup)
        self.base = Path(home.name)
        self.lite = self.base / "delivery-lite"
        self.index = self.base / "delivery-index"
        self.web = self.lite / "web/admin"
        (self.web / "assets").mkdir(parents=True)
        self.files = {"index.html": b"main", "assets/a.js": b"asset" * 500,
                      "clone-upload.html": b"upload", "assets/empty": b""}
        for name, data in self.files.items():
            (self.web / name).write_bytes(data)
        self.jar = jar_fixture("new")
        (self.lite / "platform.jar").write_bytes(self.jar)
        self.inventory = {"platform.jar": sha(self.jar)}
        self.inventory.update({"web/admin/" + name: sha(data) for name, data in self.files.items()})
        (self.lite / "manifest.json").write_text(json.dumps({"files": self.inventory}))
        for name in ("external-handover-evidence.json", "release-pair-selection.json", "acceptance.json", "SHA256SUMS"):
            (self.lite / name).write_bytes(name.encode())

    def cli(self, mode, *, ok=True, **env):
        result = subprocess.run([sys.executable, "-I", "-B", SCRIPT, mode], timeout=10,
                                env=dict(os.environ, RUNNER_TEMP=str(self.base), **env),
                                text=True, capture_output=True, check=False)
        self.assertEqual(result.returncode == 0, ok, result.stderr)

    def test_artifact_binding_and_exact_web_reconstruction(self):
        self.cli("pack")
        self.cli("bind", LITE_ID="48", LITE_DIGEST="sha256:" + "3" * 64)
        evidence = set(prepare.LIMITS) - {"platform.jar", "admin-web.tgz"}
        self.assertEqual({p.name for p in self.index.iterdir()}, evidence | {"modules.json"})
        for name in evidence:
            self.assertEqual((self.index / name).read_bytes(), (self.lite / name).read_bytes())
        info = json.loads((self.index / "modules.json").read_bytes())
        rows = info.pop("web")
        records = info.pop("jar_records")
        self.assertEqual(info, {"schema": 2, "artifact_id": 48, "artifact_digest": "3" * 64,
                                "jar_size": len(self.jar)})
        self.assertEqual(len(records), 7)  # outer header, three files, two directories, vendor
        pos = 0
        for size, digest in records:
            self.assertGreater(size, 0)
            self.assertEqual(sha(self.jar[pos:pos + size]), digest)
            pos += size
        self.assertEqual(pos, len(self.jar))
        self.assertEqual([r[0] for r in rows], sorted(self.files))
        from pack_modules import web_member
        archive = self.lite / "admin-web.tgz"
        with archive.open("rb") as source:
            for name, raw_size, size, digest in rows:
                part = source.read(size)
                self.assertEqual((raw_size, digest), (len(self.files[name]), sha(part)))
                self.assertEqual(part, web_member(name, self.files[name]))
            self.assertEqual(gzip.decompress(source.read()), bytes(1024))
        with tarfile.open(archive, "r:gz") as data:
            self.assertEqual({m.name: data.extractfile(m).read() for m in data}, self.files)
        self.assertEqual(set(prepare.verify_web(self.lite, self.inventory)), set(self.files))

    def test_metadata_is_ignored_and_only_changed_member_needs_transfer(self):
        from pack_modules import pack_web
        target = self.base / "one.tgz"
        rows = pack_web(self.web, target, self.inventory)
        for name in self.files:
            os.utime(self.web / name, (123456, 123456))
            (self.web / name).chmod(0o755)
        other = self.base / "two.tgz"
        self.assertEqual(rows, pack_web(self.web, other, self.inventory))
        self.assertEqual(target.read_bytes(), other.read_bytes())
        (self.web / "assets/a.js").write_bytes(b"new")
        self.inventory["web/admin/assets/a.js"] = sha(b"new")
        changed = pack_web(self.web, self.base / "three.tgz", self.inventory)
        self.assertEqual([a[0] for a, b in zip(rows, changed) if a != b], ["assets/a.js"])

    def test_missing_or_unsafe_web_file_fails_before_upload(self):
        path = self.web / "index.html"
        path.unlink()
        self.cli("pack", ok=False)
        path.symlink_to(self.web / "clone-upload.html")
        self.cli("pack", ok=False)
        path.unlink()
        path.write_bytes(b"changed")
        self.cli("pack", ok=False)

    def test_bind_requires_valid_upload_receipt(self):
        self.cli("pack")
        for number, digest in (("", "3" * 64), ("0", "3" * 64), ("48", ""), ("48", "x" * 64)):
            self.cli("bind", ok=False, LITE_ID=number, LITE_DIGEST=digest)
            self.assertFalse((self.index / "modules.json").exists())
        self.cli("bind", LITE_ID="48", LITE_DIGEST="3" * 64)
        self.assertEqual(json.loads((self.index / "modules.json").read_bytes())["artifact_id"], 48)
