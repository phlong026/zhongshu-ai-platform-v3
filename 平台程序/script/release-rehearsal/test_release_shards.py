import sys
import tempfile
import unittest
from pathlib import Path
from xml.etree import ElementTree as ET

sys.path.insert(0, str(Path(__file__).resolve().parent))
import release_shards as gate


class ReleaseShards(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.inputs = self.root / "shards"
        self.output = self.root / "reports"
        for group in gate.GROUPS:
            folder = self.inputs / f"backend-release-regression-reports-{group}"
            for module, suites in gate.GROUPS[group].items():
                for name, minimum in suites.items():
                    report = folder / module / "target/surefire-reports" / f"TEST-com.example.{name}.xml"
                    report.parent.mkdir(parents=True, exist_ok=True)
                    suite = report.stem.removeprefix("TEST-")
                    skipped = gate.SKIPS.get(suite.rsplit(".", 1)[-1], ())
                    xml = ET.Element("testsuite", name=suite, tests=str(minimum),
                                     skipped=str(len(skipped)), failures="0", errors="0")
                    for name in skipped:
                        case = ET.SubElement(xml, "testcase", name=name, classname=suite)
                        ET.SubElement(case, "skipped")
                    for i in range(minimum - len(skipped)):
                        ET.SubElement(xml, "testcase", name=f"test{i}", classname=suite)
                    ET.ElementTree(xml).write(report, encoding="utf-8")
                    report.with_name(f"{suite}.txt").write_text("Surefire", encoding="utf-8")
        inventory = self.inputs / "backend-release-regression-reports-a" / gate.INVENTORY
        inventory.parent.mkdir(parents=True, exist_ok=True)
        inventory.write_text("{}", encoding="utf-8")

    def test_original_selection_and_successful_assembly(self):
        names = []
        for group, expected in zip("abc", (21, 42, 45)):
            classes = gate.select(group)
            self.assertEqual(len(classes), expected)
            names.extend(classes)
        self.assertEqual(len(set(names)), 108)
        counts = [count for modules in gate.GROUPS.values()
                  for suites in modules.values() for count in suites.values()]
        self.assertEqual(len(counts), 122)
        self.assertEqual(sum(counts), 1745)
        self.assertEqual(sum(map(len, gate.SKIPS.values())), 6)
        gate.assemble(self.inputs, self.output, "success")
        self.assertEqual(len(list(self.output.rglob("TEST-*.xml"))), 122)
        self.assertEqual(len(list(self.output.rglob("*.txt"))), 122)
        self.assertTrue((self.output / gate.INVENTORY).is_file())

    def test_reject_non_successful_matrix(self):
        for status in ("skipped", "failure", "cancelled", ""):
            with self.assertRaises(ValueError):
                gate.assemble(self.inputs, self.output, status)

    def test_missing_group(self):
        (self.inputs / "backend-release-regression-reports-b").rename(self.root / "missing")
        with self.assertRaises(ValueError):
            gate.assemble(self.inputs, self.output, "success")

    def test_missing_nested_contract_and_extra_suites(self):
        for name in ("FinWorkbenchIntegrationTest$FirstReceiptTodos",
                     "WorkReportCrossDomainIT", "PaymentRecoveryTest"):
            report = next(self.inputs.rglob(f"TEST-*.{name}.xml"))
            saved = report.read_bytes()
            report.unlink()
            with self.assertRaises(ValueError):
                gate.assemble(self.inputs, self.root / name, "success")
            report.write_bytes(saved)

    def test_missing_inventory(self):
        (self.inputs / "backend-release-regression-reports-a" / gate.INVENTORY).unlink()
        with self.assertRaises(ValueError):
            gate.assemble(self.inputs, self.output, "success")

    def test_missing_text_report(self):
        next(self.inputs.rglob("*.EngProgressTest.txt")).unlink()
        with self.assertRaisesRegex(ValueError, "missing text report"):
            gate.assemble(self.inputs, self.output, "success")

    def test_reject_wrong_class_or_summary(self):
        report = next(self.inputs.rglob("TEST-*.EngProgressTest.xml"))
        for field, value in (("name", "WrongClass"), ("tests", "6"), ("skipped", "1"),
                             ("failures", "1"), ("errors", "1")):
            with self.subTest(field=field):
                suite = ET.parse(report).getroot()
                previous = suite.get(field)
                suite.set(field, value)
                ET.ElementTree(suite).write(report)
                with self.assertRaises(ValueError):
                    gate.validate(report, 5)
                suite.set(field, previous)
                ET.ElementTree(suite).write(report)

    def test_added_suite_cannot_hide_a_new_skip(self):
        report = next(self.inputs.rglob("TEST-*.WorkReportEngineTest.xml"))
        suite = ET.parse(report).getroot()
        name = "com.example.WorkReportNewTest"
        suite.set("name", name)
        for case in suite.findall("testcase"):
            case.set("classname", name)
        ET.SubElement(suite.find("testcase"), "skipped")
        suite.set("skipped", "1")
        ET.ElementTree(suite).write(report.with_name(f"TEST-{name}.xml"))
        report.with_name(f"{name}.txt").write_text("Surefire", encoding="utf-8")
        with self.assertRaisesRegex(ValueError, "unexpected or inconsistent skips"):
            gate.assemble(self.inputs, self.output, "success")

    def test_wrong_shard_or_duplicate_path(self):
        a = self.inputs / "backend-release-regression-reports-a"
        b = self.inputs / "backend-release-regression-reports-b"
        report = next(a.rglob("TEST-*.xml"))
        duplicate = b / report.relative_to(a)
        duplicate.parent.mkdir(parents=True, exist_ok=True)
        duplicate.write_bytes(report.read_bytes())
        with self.assertRaises(ValueError):
            gate.assemble(self.inputs, self.output, "success")

    def test_reject_incomplete_failed_or_skipped_cases(self):
        report = next(self.inputs.rglob("TEST-*.EngProgressTest.xml"))
        original = ET.parse(report).getroot()
        for state in ("skipped", "failure", "error", "flakyFailure", "flakyError"):
            with self.subTest(state=state):
                case = original.find("testcase")
                child = ET.SubElement(case, state)
                ET.ElementTree(original).write(report)
                with self.assertRaises(ValueError):
                    gate.validate(report, 5)
                case.remove(child)
        original.remove(original.find("testcase"))
        original.set("tests", "4")
        ET.ElementTree(original).write(report)
        with self.assertRaises(ValueError):
            gate.validate(report, 5)

    def test_cannot_substitute_a_new_skip_for_an_existing_one(self):
        report = next(self.inputs.rglob("TEST-*.WalletAccountingIntegrationTest.xml"))
        suite = ET.parse(report).getroot()
        suite.find("testcase").set("name", "newSkip")
        ET.ElementTree(suite).write(report)
        with self.assertRaises(ValueError):
            gate.validate(report, 26)


if __name__ == "__main__":
    unittest.main()
