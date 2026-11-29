import gzip
import json
import os
from pathlib import Path
import tempfile
import unittest

from audit_legacy_write_usage import AuditError, audit, parse_line

START = "2026-11-20T00:00:00+08:00"
END = "2026-11-21T00:00:00+08:00"


def line(uri, method="POST", status=200, when="20/Nov/2026:12:00:00 +0800"):
    return (f'192.0.2.10 [{when}] "{method} {uri} HTTP/2.0" {status} 10 '
            'upstream_status=200 request_time=0.010 upstream_time=0.010\n')


class LegacyWriteUsageTest(unittest.TestCase):
    def run_logs(self, api, admin):
        with tempfile.TemporaryDirectory() as directory:
            ap = Path(directory) / "api.log"
            ad = Path(directory) / "admin.log.gz"
            ap.write_text(api, encoding="utf-8")
            with gzip.open(ad, "wt", encoding="utf-8") as stream:
                stream.write(admin)
            return audit(START, END, [ap], [ad])

    def test_exact_routes_all_statuses_and_time_window(self):
        result = self.run_logs(
            line("/admin-api/franchise/customers/9007199254740999/follows", status=409)
            + line("/app-api/franchise/design-policies", status=403)
            + line("/admin-api/franchise/customers/9007199254740999/budget-confirmation", status=409)
            + line("/admin-api/franchise/design-policies/current", method="GET")
            + line("/admin-api/franchise/customers/1/follows", when="21/Nov/2026:00:00:00 +0800")
            + line("/admin-api/franchise/customers/1/schemes", status=200),
            line("/admin-api/franchise/design-pricing-policies", status=200)
            + line("/admin-api/franchise/design-policies", method="GET"))
        self.assertEqual(result["observedLegacyWriteRequests"], 2)
        self.assertEqual(result["observedPolicyConfigurationRequests"], 1)
        self.assertEqual(result["observedPricingPolicyConfigurationRequests"], 1)
        self.assertEqual(result["sources"]["admin"]["routes"]["design-pricing-policy-config-write"]["httpStatus"], {"200": 1})
        self.assertEqual(result["sources"]["api"]["routes"]["design-policy-config-write"]["httpStatus"], {"403": 1})
        self.assertEqual(result["sources"]["api"]["routes"]["customer-budget-confirmation-write"]["httpStatus"], {"409": 1})
        self.assertEqual(result["observedSchemeReplayRequests"], 1)
        self.assertEqual(result["sources"]["api"]["routes"]["customer-follow-write"]["httpStatus"], {"409": 1})
        self.assertEqual(result["result"], "MATCHES_FOUND")
        self.assertFalse(result["retirementApproved"])
        self.assertNotIn("192.0.2.10", json.dumps(result))
        self.assertNotIn("9007199254740999", json.dumps(result))

    def test_zero_observed_is_not_approval(self):
        row = line("/admin-api/franchise/customers", method="GET")
        result = self.run_logs(row, row)
        self.assertEqual(result["result"], "NO_OBSERVED_MATCHES")
        self.assertTrue(result["coverageRequiresOperatorEvidence"])
        self.assertFalse(result["retirementApproved"])

    def test_unparseable_empty_or_outside_window_never_proves_zero_usage(self):
        row = line("/admin-api/franchise/customers", method="GET")
        for other in ["unknown raw line\n", "", line("/admin-api/franchise/customers",
                    method="GET", when="21/Nov/2026:00:00:00 +0800")]:
            with self.subTest(other=other):
                self.assertEqual(self.run_logs(row, other)["result"], "INCOMPLETE_OBSERVATION")

    def test_query_params_and_prefix_neighbors_are_not_misclassified(self):
        self.assertIsNone(parse_line(line("/admin-api/franchise/design-policies?secret=do-not-output")))
        for uri in ["/admin-api/franchise/design-policies-extra", "/admin-api/franchise/customers/1/follows/history"]:
            self.assertIsNone(parse_line(line(uri))[1])

    def test_requires_both_sources_explicit_offsets_and_nonduplicate_files(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / "log"
            p.write_text(line("/admin-api/franchise/customers", method="GET"))
            with self.assertRaises(AuditError):
                audit(START, END, [p], [])
            with self.assertRaises(AuditError):
                audit("2026-11-20T00:00:00", END, [p], [p])
            with self.assertRaises(AuditError):
                audit(END, START, [p], [p])
            with self.assertRaises(AuditError):
                audit(START, END, [p, p], [p])
            with self.assertRaises(AuditError):
                audit(START, END, [p], [p.with_name("missing")])

    def test_cross_source_same_file_or_alias_never_proves_independent_coverage(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / "api.log"
            symlink = Path(directory) / "alias.log"
            hardlink = Path(directory) / "hard.log"
            symlink.symlink_to(p)
            for method in ("GET", "POST"):
                p.write_text(line("/admin-api/franchise/design-policies", method=method))
                if not hardlink.exists():
                    os.link(p, hardlink)
                for alias in (p, symlink, hardlink):
                    with self.subTest(method=method, alias=alias.name):
                        with self.assertRaisesRegex(AuditError, "Duplicate log file"):
                            audit(START, END, [p], [alias])

    def test_directories_are_not_log_files(self):
        with tempfile.TemporaryDirectory() as directory:
            p = Path(directory) / "api.log"
            p.write_text(line("/admin-api/franchise/customers", method="GET"))
            with self.assertRaisesRegex(AuditError, "not a regular file"):
                audit(START, END, [p], [Path(directory)])


if __name__ == "__main__":
    unittest.main()
