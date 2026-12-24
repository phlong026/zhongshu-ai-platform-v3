import unittest

from policy import backend_release, classify


class PolicyTests(unittest.TestCase):
    def test_missing_patch_blocks_regardless_of_schema_file_order(self):
        sql = {"filename": "db/migration/V1.sql"}
        code = {"filename": "平台程序/domains/order/src/main/java/Plan.java"}
        for files in ([sql, code], [code, sql]):
            self.assertEqual(backend_release(files), "blocked")

    def test_only_reviewed_paths_in_the_correct_tree(self):
        mini = ["miniprogram/pages/creation/index.wxss", "miniprogram/assets/creation-ai-cover.jpg"]
        web = ["平台程序/admin-ui/src/styles/theme.scss", "平台程序/admin-ui/src/assets/imgs/zs-logo.png"]
        for base, good, wrong in (("main", mini, web), ("backend-main", web, mini)):
            with self.subTest(base=base):
                self.assertEqual(classify(base, good + ["docs/change.md"]), "auto")
                self.assertEqual(classify(base, wrong), "manual")
                self.assertEqual(classify(base, good + ["unknown.css"]), "manual")
                self.assertEqual(classify(base, iter(["README.md", "docs/说明.md"])), "none")
        self.assertEqual(classify("backend-main", ["项目文档/同步.md"]), "none")

    def test_unknown_dangerous_and_malformed_inputs_never_qualify(self):
        for base in ("main", "backend-main"):
            for path in (
                ".github/workflows/build.yml", "scripts/team/policy.py", "docs/release.sh",
                "平台程序/deploy/platform/cloud/prepare.py", "平台程序/db/migration/V9.sql",
                "平台程序/admin-ui/src/views/Login/Login.vue", "平台程序/admin-ui/src/styles/payment.scss",
                "miniprogram/pages/admin/index.wxss", "miniprogram/pages/creation/index.js",
                "miniprogram/assets/creation-refund.png", "miniprogram/api/finance.js",
                "miniprogram/pages/wallet/index.wxss", "miniprogram/pages/account/index.wxss",
                "docs/../../README.md", "docs//test.md", "docs/hidden/.env.md", "/docs/file.md",
                "docs/test\n.md", "docs/abc\\path.md", "docs/files.js\x00.md", None,
            ):
                with self.subTest(base=base, path=path):
                    self.assertEqual(classify(base, ["README.md", path]), "manual")
        for paths in ([], None, "README.md"):
            self.assertEqual(classify("main", paths), "manual")
        self.assertEqual(classify("origin/main", ["README.md"]), "manual")


if __name__ == "__main__":
    unittest.main()
