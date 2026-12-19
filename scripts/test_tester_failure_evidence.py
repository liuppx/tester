"""Published failure evidence must never fall back to private runner logs."""

import csv
from pathlib import Path
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parent))
from tester_analysis import MAX_FAILURE_RECORDS, MAX_FAILURE_TEXT, published_failures


class FailureEvidenceTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.public = Path(self.temporary.name) / "run"
        (self.public / "errors").mkdir(parents=True)
        self.csv = self.public / "errors/router.csv"

    def write(self, rows):
        with self.csv.open("w", encoding="utf-8-sig", newline="") as stream:
            writer = csv.writer(stream)
            writer.writerow(["项目", "失败用例", "测试文件", "错误摘要", "错误堆栈"])
            writer.writerows(rows)

    def test_published_export_preserves_case_identity_and_error(self):
        self.write([["router", "RT-E2E-015 cleanup", "products/router/tests/cluster.spec.ts", "expected 0", "actual 1"]])
        value = published_failures(self.public, "router")
        self.assertTrue(value["available"])
        self.assertEqual(value["items"][0]["case_ids"], ["RT-E2E-015"])
        self.assertEqual(value["items"][0]["message"], "expected 0")

    def test_missing_export_does_not_read_private_logs(self):
        (self.public / "test.log").write_text("private-secret")
        value = published_failures(self.public, "router")
        self.assertFalse(value["available"])
        self.assertEqual(value["items"], [])

    def test_project_boundary_and_path_traversal(self):
        self.write([
            ["wallet", "W-API-001", "products/wallet/tests/auth.spec.ts", "other", ""],
            ["router", "RT-API-001", "products/router/tests/../../../.env.local.spec.ts", "private", ""],
            ["router", "RT-API-002", "products/wallet/tests/auth.spec.ts", "wrong project", ""],
        ])
        self.assertEqual(published_failures(self.public, "router")["items"], [])

    def test_symlinks_are_unavailable(self):
        target = self.public.parent / "private.csv"
        target.write_text("private")
        self.csv.symlink_to(target)
        self.assertFalse(published_failures(self.public, "router")["available"])
        self.csv.unlink()
        (self.public / "errors").rmdir()
        (self.public / "errors").symlink_to(self.public.parent, target_is_directory=True)
        self.assertFalse(published_failures(self.public, "router")["available"])

    def test_limits_are_explicit(self):
        self.write([["router", "RT-API-001", "products/router/tests/auth.spec.ts", "x" * (MAX_FAILURE_TEXT + 1), ""]]
                   * (MAX_FAILURE_RECORDS + 1))
        value = published_failures(self.public, "router")
        self.assertTrue(value["truncated"])
        self.assertEqual(len(value["items"]), MAX_FAILURE_RECORDS)
        self.assertEqual(len(value["items"][0]["message"]), MAX_FAILURE_TEXT)

    def test_invalid_csv_is_unavailable(self):
        self.csv.write_text("secret,arbitrary\n1,2\n")
        self.assertFalse(published_failures(self.public, "router")["available"])


if __name__ == "__main__":
    unittest.main()
