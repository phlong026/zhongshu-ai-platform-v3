"""Check Maven source consistency and the isolated offline boot gate."""
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
import xml.etree.ElementTree as ET

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import offline_images


class MavenCacheTest(unittest.TestCase):
    def test_plugin_and_dependency_origins_agree(self):
        root = ET.parse(HERE.parents[2] / ".github/maven-ci-settings.xml")
        profile = root.find(".//{*}profile")
        self.assertEqual(root.findtext(".//{*}activeProfile"), profile.findtext("{*}id"))
        for tag in ("repository", "pluginRepository"):
            repos = profile.findall(".//{*}" + tag)
            self.assertEqual([repo.findtext("{*}id") for repo in repos], ["central-plugin-mirror", "central"])
            self.assertEqual([repo.findtext("{*}url") for repo in repos], [
                "https://maven-central.storage-download.googleapis.com/maven2",
                "https://repo.maven.apache.org/maven2",
            ])
            for repo in repos:
                self.assertEqual(repo.findtext("{*}releases/{*}checksumPolicy"), "fail")
                self.assertEqual(repo.findtext("{*}snapshots/{*}enabled"), "false")


class OfflineBootTest(unittest.TestCase):
    def exercise(self, *, images="", containers="", identity="candidate healthy", jar="expected"):
        with tempfile.TemporaryDirectory() as folder:
            lab = Path(folder)
            files = lab / "delivery/deploy/platform"
            files.mkdir(parents=True)
            (files / "postgres-policy.sql").write_bytes(b"policy")
            refs = {"library/postgres": "pg", "library/redis": "redis", "paired": "candidate"}
            calls = []

            def runner(*args, **kwargs):
                calls.append(args)
                if args[-3:] == ("image", "ls", "-aq"):
                    return images
                if args[-2:] == ("ps", "-aq"):
                    return containers
                if "sha256sum" in args:
                    return jar + "  /opt/platform/app.jar"
                if "--format" in args and "inspect" in args:
                    return identity
                return ""

            with patch.object(subprocess, "run", return_value=subprocess.CompletedProcess([], 0)):
                result = offline_images.verify_offline(runner, lambda _: "expected", lab, lab / "delivery",
                                                       lab / "keys", lab / "new.env", refs)
            self.assertEqual(result, {"initialImages": 0, "externalNetwork": "none", "digests": refs, "api": "healthy"})
            self.assertEqual([args[-1] for args in calls if "--platform" in args], list(refs.values()))
            self.assertTrue(any("--network" in args and "none" in args and "--privileged" in args for args in calls))
            self.assertTrue(any("run" in args and "--no-deps" in args and "never" in args for args in calls))
            self.assertTrue(any("--wait" in args and args[-1] == "api" for args in calls))

    def test_offline_boot_from_empty_store(self):
        self.exercise()

    def test_dirty_engine_unhealthy_or_mismatched_delivery_is_rejected(self):
        for bad in ({"images": "old"}, {"containers": "running"}, {"identity": "other healthy"},
                    {"identity": "candidate unhealthy"}, {"jar": "changed"}):
            with self.subTest(bad=bad), self.assertRaises(AssertionError):
                self.exercise(**bad)


if __name__ == "__main__":
    unittest.main()
