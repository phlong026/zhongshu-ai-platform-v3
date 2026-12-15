import contextlib
import io
import json
import sys
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parent))
import verify_r01 as gate


class EvidenceChecks(unittest.TestCase):
    def setUp(self):
        quiet = contextlib.redirect_stdout(io.StringIO())
        quiet.__enter__()
        self.addCleanup(quiet.__exit__, None, None, None)
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)

    def report(self, module, name, methods):
        full_name = f"cn.iocoder.yudao.module.franchise.{module}.{name}"
        folder = self.root / f"franchise-{module}"
        target = folder / f"target/surefire-reports/TEST-{full_name}.xml"
        target.parent.mkdir(parents=True, exist_ok=True)
        report = ET.Element("testsuite", name=full_name, tests=str(len(methods)),
                            skipped="0", failures="0", errors="0")
        for method in methods:
            ET.SubElement(report, "testcase", name=method, classname=full_name)
        ET.ElementTree(report).write(target, encoding="utf-8")
        source = folder / f"src/test/java/cn/iocoder/yudao/module/franchise/{module}/{name}.java"
        source.parent.mkdir(parents=True, exist_ok=True)
        source.write_text("\n".join(methods), encoding="utf-8")
        return source

    def candidate(self, include=()):
        for (module, name), tests in gate.REQUIRED.items():
            extra = [t for key, (owner, methods) in gate.INCOMING.items()
                     if key in include and owner == name for t in methods]
            self.report(module, name, tests + extra)

    def test_missing_reports_cannot_pass(self):
        with self.assertRaises(FileNotFoundError):
            gate.verify_suites(self.root, False)

    def test_predecessor_is_not_final_acceptance(self):
        self.candidate()
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            gate.verify_suites(self.root, False)
        self.assertIn("NOT READY FOR FINAL ACCEPTANCE: F01, F04, F05", output.getvalue())
        with self.assertRaisesRegex(ValueError, "NOT READY"):
            gate.verify_suites(self.root, True)
        self.candidate(gate.INCOMING)
        gate.verify_suites(self.root, True)

    def test_partial_or_unselected_rollback_suite_blocks_candidate(self):
        self.candidate()
        key = ("finance", gate.PROJECT)
        method = gate.INCOMING["F01"][1][0]
        self.report(*key, gate.REQUIRED[key] + [method])
        with self.assertRaisesRegex(ValueError, "F01"):
            gate.verify_suites(self.root, False)
        source = self.report(*key, gate.REQUIRED[key])
        source.write_text(method, encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "not executed"):
            gate.verify_suites(self.root, False)

    def test_skipped_failed_duplicate_and_zero_node_matches_do_not_pass(self):
        for tag in ("skipped", "failure", "error", "flakyFailure", "flakyError", "duplicate", "zero"):
            with self.subTest(tag=tag):
                report = ET.Element("testsuite")
                if tag != "zero":
                    case = ET.SubElement(report, "testcase", name=gate.NODE_CASE)
                    if tag == "duplicate":
                        ET.SubElement(report, "testcase", name=gate.NODE_CASE)
                    else:
                        ET.SubElement(case, tag)
                with self.assertRaises(ValueError):
                    gate.selected_cases(report, [gate.NODE_CASE], "node")

    def test_pair_requires_frozen_commit_project_and_exact_java_and_node_cases(self):
        self.report("finance", gate.PROJECT, [gate.MANAGER])
        backend = "a" * 40
        fixture, junit = self.root / "fixture.json", self.root / "node.xml"
        junit.write_text(f'<testsuite><testcase name="{gate.NODE_CASE}"/></testsuite>', encoding="utf-8")

        def row(phase, section=None):
            suffix = f"?section={section}" if section else ""
            return dict(phase=phase, method="GET", status=200, body={"code": 0},
                        path="/franchise/finance/projects/9007199254740999/ledger/manager" + suffix)

        data = dict(backendSha=backend, projectId="9007199254740999",
                    http=[row(p) for p in ("default", "granted", "revoked")],
                    breakdown=[row(p, p) for p in ("receipts", "receivables", "payments", "payables", "costs")]
                              + [row("revoked", "costs")])
        fixture.write_text(json.dumps(data), encoding="utf-8")
        gate.verify_pair(self.root, fixture, backend, junit)
        with self.assertRaisesRegex(ValueError, "SHA"):
            gate.verify_pair(self.root, fixture, "b" * 40, junit)
        data["http"][1]["path"] = "/franchise/finance/projects/99/ledger/manager"
        fixture.write_text(json.dumps(data), encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "granted"):
            gate.verify_pair(self.root, fixture, backend, junit)


if __name__ == "__main__":
    unittest.main()
