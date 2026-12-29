"""Contract tests for explicit Project evidence delivery from published artifacts."""
import contextlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent))
import project_evidence as evidence


class ProjectEvidenceTest(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.run = "2026-01-02_11-30-00+0800"
        self.review = {
            "server_time": "2026-01-02T03:29:57.000000Z",
            "review": {"project_id": 8, "task_id": 12, "revision": 4, "head_sha": "a" * 40,
                       "repository": "yeying-community/project", "paused": False, "goal": "private",
                       "tester_required": {"suite": "project", "suite_revision": "b" * 40,
                                           "case_ids": ["PJ-001", "PJ-002"]}},
        }
        self.summary = {
            "project": "project", "run": self.run, "report": f"runs/{self.run}/index.html",
            "source_commits": {"project": "a" * 40}, "target_sha": "a" * 40, "tester_sha": "b" * 40,
            "status": "passed", "started_at": "2026-01-02T11:30:00+08:00",
            "finished_at": "2026-01-02T11:35:00+08:00", "tests": 2,
        }
        self.batch = {"run": self.run, "project": "project", "stage": "published", "mode": "local-source",
                      "finished_at": "2026-01-02T03:35:01+00:00", "tester_sha": "b" * 40, "target_sha": None}
        self.sources = {"projects": ["project"], "source_commits": {"project": "a" * 40}}
        self.cases = [
            {"id": str(i), "project": "project", "file": "products/project/tests/review.spec.ts",
             "case_ids": [f"PJ-00{i}"], "outcome": "expected", "expected_status": "passed",
             "attempts": [{"retry": 0, "status": "passed"}]} for i in [1, 2]
        ]
        self.private = self.root / "private/projects/project" / self.run
        self.public = self.root / "public/projects/project/runs" / self.run
        self.private.mkdir(parents=True)
        self.public.mkdir(parents=True)
        (self.public / "index.html").write_text("Project")
        self.args = ["--review", str(self.root / "snapshot.json"), "--product", "project",
                     "--run", self.run, "--report-origin", "https://tester.example.org",
                     "--private", str(self.root / "private"), "--public", str(self.root / "public")]
        self.write()

    def write(self):
        for path, data in [
            (self.root / "snapshot.json", self.review),
            (self.private / "batch.json", self.batch),
            (self.private / "execution.json", {"cases": self.cases, "status": self.summary["status"]}),
            (self.private / "source-commits.json", self.sources),
            (self.public / "summary.json", self.summary),
        ]:
            path.write_text(json.dumps(data))

    def invoke(self, *options, ok=True):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            result = evidence.main([*self.args, *options])
        self.assertEqual(result, 0 if ok else 1, err.getvalue())
        self.assertNotIn("private", out.getvalue())
        if not ok:
            self.assertEqual(out.getvalue(), "")
            return
        return json.loads(out.getvalue())

    def test_preview_never_sends_or_reads_a_secret(self):
        with mock.patch.object(evidence, "send") as send:
            output = self.invoke("--secret-file", "/nonexistent")
            send.assert_not_called()
        self.assertTrue(output["preview"])
        payload = output["evidence"]
        self.assertEqual(payload["url"], f"https://tester.example.org/report/projects/project/runs/{self.run}/index.html")
        self.assertEqual(payload["status"], "passed")
        self.assertEqual(payload["details"]["passed"], 2)
        self.assertEqual(payload["revision"], 4)

    def test_pinned_run_is_bound_to_its_original_review_and_all_sources(self):
        review = self.review["review"]
        review.update(pull_number=81, evidence={"pr": {"source": "github", "status": "passed"}})
        target = evidence.reviewed_target(self.review, evidence.review_binding(self.review, "project", self.run))
        self.sources["project_target"] = dict(target, main_sha="c" * 40, merge_sha="d" * 40)
        self.sources["source_commits"]["node"] = "e" * 40
        self.summary["source_commits"]["node"] = "e" * 40
        self.batch.update(project_review_sha256=target["review_sha256"], target_sha=review["head_sha"])
        self.write()
        self.assertEqual(self.invoke()["evidence"]["status"], "passed")
        for data, field, value in [
            (review, "task_id", 20), (review, "revision", 5), (review, "pull_number", 82),
            (review["tester_required"], "case_ids", ["PJ-001"]),
            (self.review, "server_time", "2026-01-02T03:29:58Z"),
            (self.sources["project_target"], "merge_sha", ""), (self.batch, "target_sha", None),
            (self.summary["source_commits"], "node", "f" * 40),
        ]:
            with self.subTest(field=field):
                old, data[field] = data[field], value
                self.write()
                self.invoke(ok=False)
                data[field] = old
        for data, key in [(self.sources, "project_target"), (self.batch, "project_review_sha256")]:
            old = data.pop(key)
            self.write()
            self.invoke(ok=False)
            data[key] = old

    def test_missing_required_case_is_explicit_failure(self):
        self.cases.pop()
        self.summary["tests"] = 1
        self.write()
        payload = self.invoke()["evidence"]
        self.assertEqual(payload["status"], "failed")
        self.assertEqual(payload["details"]["missing_case_ids"], ["PJ-002"])
        self.cases[0]["case_ids"] = ["PJ-099"]
        self.write()
        self.invoke(ok=False)

    def test_all_variants_must_pass_on_first_attempt(self):
        self.summary["tests"] = 3
        for change in [
            {"outcome": "expected-failure", "expected_status": "failed"},
            {"attempts": [{"retry": 0, "status": "failed"}, {"retry": 1, "status": "passed"}]},
            {"attempts": [{"retry": 1, "status": "passed"}]},
            {"outcome": "skipped"}, {"outcome": "not-run", "attempts": []},
            {"outcome": "interrupted"}, {"outcome": "unexpected"},
        ]:
            with self.subTest(change=change):
                self.cases[2:] = [{**self.cases[0], "id": "variant", **change}]
                self.write()
                self.assertEqual(self.invoke()["evidence"]["status"], "failed")

    def test_failed_product_run_cannot_certify_green_cases(self):
        self.summary["status"] = "failed"
        self.write()
        self.assertEqual(self.invoke()["evidence"]["status"], "failed")

    def test_mismatched_or_unpublished_inputs_never_reach_transport(self):
        for item, field, value in [
            (self.review, "server_time", "2026-01-02T03:30:01Z"), (self.review["review"], "paused", True),
            (self.review["review"], "repository", "other/project"), (self.review["review"], "revision", True),
            (self.review["review"], "head_sha", "c" * 40), (self.batch, "stage", "running"),
            (self.batch, "mode", "deployed"), (self.batch, "run", "other"), (self.batch, "target_sha", "c" * 40),
            (self.summary, "tester_sha", "d" * 40), (self.summary, "tests", 3),
            (self.summary, "source_commits", {"project": "d" * 40}), (self.summary, "report", "latest"),
            (self.cases[1], "project", "chat"), (self.cases[1], "id", "1"),
        ]:
            with self.subTest(field=field), mock.patch.object(evidence, "send") as send:
                old, item[field] = item[field], value
                self.write()
                self.invoke("--send", "--project-origin", "https://project.example.org", "--secret-file", "x", ok=False)
                item[field] = old
                send.assert_not_called()

    def test_requires_real_index_and_private_playwright_results(self):
        (self.public / "index.html").unlink()
        self.invoke(ok=False)
        (self.public / "index.html").symlink_to(self.public / "summary.json")
        self.invoke(ok=False)
        (self.public / "index.html").unlink()
        (self.public / "index.html").write_text("ok")
        (self.private / "execution.json").unlink()
        self.invoke(ok=False)

    def test_origin_is_not_a_share_link_or_an_insecure_destination(self):
        for url in ("https://user@host", "https://host/report", "https://host?token=private",
                    "https://host#share", "http://host", "http://127.0.0.1"):
            with self.subTest(url=url), self.assertRaises(evidence.EvidenceError):
                evidence.origin(url)
        self.assertEqual(evidence.origin("http://127.0.0.1:8080", local=True).port, 8080)

    def test_send_requires_private_key_exact_receipt_and_no_redirects(self):
        key = self.root / "test.key"
        key.write_text("private")
        key.chmod(0o644)
        options = ("--send", "--project-origin", "https://project.example.org", "--secret-file", str(key))
        with mock.patch.object(evidence.http.client, "HTTPSConnection") as transport:
            self.invoke(*options, ok=False)
            transport.assert_not_called()
            key.chmod(0o600)
            conn = transport.return_value
            response = conn.getresponse.return_value
            response.status = 307
            self.invoke(*options, ok=False)
            self.assertEqual(conn.request.call_count, 1)
            response.status = 200
            for answer in [{"ret": 0}, {"ret": True, "data": {"event_id": 6, "duplicate": False}},
                           {"ret": 1, "data": {"event_id": True, "duplicate": False}},
                           {"ret": 1, "data": {"event_id": 6, "duplicate": 1}}]:
                response.read.return_value = json.dumps(answer).encode()
                self.invoke(*options, ok=False)
            response.read.return_value = b'{"ret":1,"data":{"event_id":6,"duplicate":true,"raw":"private"}}'
            output = self.invoke(*options)
            self.assertEqual(output["receipt"], {"event_id": 6, "duplicate": True})
            method, endpoint, body, headers = conn.request.call_args.args
            self.assertEqual((method, endpoint), ("POST", "/api/project/integration/receive"))
            self.assertEqual(json.loads(body), output["evidence"])
            self.assertEqual(headers["X-YY-Source"], "tester")
            self.assertEqual(headers["X-YY-Event-ID"], conn.request.call_args_list[0].args[3]["X-YY-Event-ID"])


if __name__ == "__main__":
    unittest.main()
