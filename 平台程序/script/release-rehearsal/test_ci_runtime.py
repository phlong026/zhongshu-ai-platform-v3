"""Check Maven source consistency and the isolated offline boot gate."""
from pathlib import Path
import json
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

    def test_only_project_and_ci_repository_sources_are_used(self):
        for name in ("backend-ci", "paired-release"):
            workflow = (HERE.parents[2] / f".github/workflows/{name}.yml").read_text(encoding="utf-8")
            args, = [line for line in workflow.splitlines() if "MAVEN_ARGS" in line]
            self.assertIn("--ignore-transitive-repositories --global-settings", args)
            self.assertNotIn("remoteRepositoryFilter", workflow)
            self.assertIn("!~/.m2/repository/cn/iocoder/boot/**", workflow)


class RehearsalStartupTest(unittest.TestCase):
    def test_only_the_api_jvm_gets_the_short_lived_compiler_option(self):
        from api_startup import api_overlay
        training = (HERE.parents[1] / "deploy/platform/compose.training.yaml").read_text()
        original = ["java", "-jar", "/opt/platform/app.jar"]
        tuned = api_overlay(training, original, {})
        self.assertEqual(api_overlay(training, original, {"entrypoint": None}), tuned)
        for override in ([], "", ["other"]):
            with self.subTest(override=override), self.assertRaises(ValueError):
                api_overlay(training, original, {"entrypoint": override})
        option, = [line for line in tuned.splitlines(keepends=True) if "entrypoint:" in line]
        self.assertEqual(json.loads(option.split(":", 1)[1]), ["java", "-XX:TieredStopAtLevel=1", *original[1:]])
        self.assertEqual(tuned.replace(option, ""), training)
        for source, entry in ((tuned, original), ("services: {}", original), (training, ["java", "other.jar"])):
            with self.subTest(entry=entry), self.assertRaises(ValueError):
                api_overlay(source, entry, {})

    def test_receipt_retries_stop_on_arrival_and_still_require_the_current_attempt(self):
        workflow = (HERE.parents[2] / ".github/workflows/paired-release.yml").read_text(encoding="utf-8")
        receipt = workflow.split("      - &receive", 1)[-1].split("      - name: Include only matching", 1)[0]
        self.assertNotIn("sleep 180", receipt)
        self.assertIn('[[ -s "$RUNNER_TEMP/certified/business.json" ]]', receipt)
        self.assertEqual(receipt.count("if: env.RECEIPT_READY != 'true'"), 3)
        self.assertEqual(receipt.count("      - *receive\n      - *pause"), 5)
        self.assertIn("sleep 30", receipt)
        self.assertIn("pattern: business-receipt-${{ github.run_attempt }}", receipt)
        self.assertIn("name: business-receipt-${{ github.run_attempt }}", receipt)
        self.assertEqual(receipt.count("digest-mismatch: error"), 2)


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
