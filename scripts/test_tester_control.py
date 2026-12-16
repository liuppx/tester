"""Isolated checks for the Tester control queue and protected POST endpoint."""

import importlib.util
import json
import os
from pathlib import Path
import subprocess
import tempfile
import sys
import threading
import unittest
from datetime import datetime, time as clock_time, timedelta
from types import SimpleNamespace
from unittest.mock import patch
from zoneinfo import ZoneInfo
from urllib.error import HTTPError
from urllib.parse import quote, urlencode
from urllib.request import Request, urlopen
from http.server import ThreadingHTTPServer


SCRIPT = Path(__file__).parent / "tester-control.py"
sys.path.insert(0, str(SCRIPT.parent.resolve()))


from tests.postgres_fixture import isolated_database


class TesterControlTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        root = Path(self.temp.name)
        (root / "private/control").mkdir(parents=True)
        repo = root / "router"
        (repo / ".git").mkdir(parents=True)
        config = root / "projects.json"
        config.write_text(json.dumps({"projects": {
            "router": {"repo": str(repo), "enabled": True}
        }}), encoding="utf-8")
        self.admin_did = "did:yeying:wid_" + "a" * 32
        values = {
            "TESTER_ARTIFACT_MODE": "0",
            "TESTER_CONTROL_CONFIG": str(config),
            "TESTER_PRIVATE_REPORT_DIR": str(root / "private"),
            "TESTER_REPORT_DIR": str(root / "public"),
            "TESTER_DATABASE_URL_FILE": isolated_database(self, root),
            "TESTER_ADMIN_DID": self.admin_did,
        }
        with patch.dict(os.environ, values):
            spec = importlib.util.spec_from_file_location("tester_control_test", SCRIPT)
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
        self.module = module
        module.migrate_auth_database()
        module.bootstrap_admin()

    def test_manual_queue_deduplicates_project(self):
        control = self.module
        first = control.enqueue("router", "manual")
        second = control.enqueue("router", "manual")
        self.assertEqual(first["id"], second["id"])
        self.assertEqual(len(control.STATE["pending"]), 1)

    def test_load_state_migrates_legacy_batch_items(self):
        control = self.module
        control.STATE_FILE.write_text(json.dumps({
            "seen": {},
            "pending": [{"id": "legacy", "project": "router", "target_sha": "a" * 40}],
            "active": None,
            "recent": [],
            "poll_errors": {},
        }), encoding="utf-8")

        state = control.load_state()

        self.assertEqual(state["pending"][0]["scope"], "projects")
        self.assertEqual(state["pending"][0]["projects"], ["router"])
        self.assertEqual(state["pending"][0]["target_shas"], {"router": "a" * 40})

    def test_manual_request_reuses_an_active_task_for_the_same_scope(self):
        control = self.module
        first = control.enqueue("router", "manual", mode="test")
        control.STATE["pending"].clear()
        control.STATE["active"] = first
        repeated = control.enqueue("router", "manual", mode="test")
        self.assertEqual(repeated["id"], first["id"])
        self.assertEqual(control.STATE["pending"], [])

    def test_daily_schedule_queues_the_full_suite_once_per_day(self):
        control = self.module
        schedule = control.daily_schedule({
            "TESTER_DAILY_RUN_ENABLED": "true",
            "TESTER_DAILY_RUN_TIME": "03:00",
            "TESTER_DAILY_RUN_TIMEZONE": "Asia/Shanghai",
        })
        self.assertEqual(schedule, (clock_time(3, 0), ZoneInfo("Asia/Shanghai")))
        before = datetime(2026, 11, 20, 2, 59, tzinfo=ZoneInfo("Asia/Shanghai"))
        self.assertEqual(control.next_daily_run(before, *schedule).date(), before.date())
        after = datetime(2026, 11, 20, 3, 0, tzinfo=ZoneInfo("Asia/Shanghai"))
        self.assertEqual(
            control.next_daily_run(after, *schedule).date(),
            before.date() + timedelta(days=1),
        )
        yesterday = (after.date() - timedelta(days=1)).isoformat()
        catch_up = control.next_scheduled_daily_run(
            datetime(2026, 11, 20, 8, 0, tzinfo=ZoneInfo("Asia/Shanghai")),
            *schedule,
            yesterday,
        )
        self.assertEqual(catch_up.date(), after.date())
        already_scheduled = control.next_scheduled_daily_run(
            datetime(2026, 11, 20, 8, 0, tzinfo=ZoneInfo("Asia/Shanghai")),
            *schedule,
            after.date().isoformat(),
        )
        self.assertEqual(already_scheduled.date(), after.date() + timedelta(days=1))
        first = control.enqueue_daily_run(datetime(2026, 11, 20, 3, 0, tzinfo=ZoneInfo("Asia/Shanghai")))
        second = control.enqueue_daily_run(datetime(2026, 11, 20, 3, 0, tzinfo=ZoneInfo("Asia/Shanghai")))
        self.assertIsNone(second)
        persisted = control.load_state()
        self.assertEqual(persisted["daily_scheduled_date"], "2026-11-20")
        self.assertEqual(len(control.STATE["pending"]), 1)
        next_day = control.enqueue_daily_run(datetime(2026, 11, 21, 3, 0, tzinfo=ZoneInfo("Asia/Shanghai")))
        self.assertNotEqual(next_day["id"], first["id"])
        self.assertEqual(len(control.STATE["pending"]), 2)

    def test_daily_schedule_is_disabled_by_default_and_rejects_invalid_values(self):
        control = self.module
        self.assertIsNone(control.daily_schedule({}))
        with self.assertRaisesRegex(ValueError, "HH:MM"):
            control.daily_schedule({
                "TESTER_DAILY_RUN_ENABLED": "true",
                "TESTER_DAILY_RUN_TIME": "3am",
            })
        with self.assertRaisesRegex(ValueError, "timezone"):
            control.daily_schedule({
                "TESTER_DAILY_RUN_ENABLED": "true",
                "TESTER_DAILY_RUN_TIMEZONE": "Unknown/Timezone",
            })

    def test_manual_full_run_is_separate_from_project_and_deduplicated(self):
        control = self.module
        first = control.enqueue(control.FULL, "manual")
        self.assertEqual(control.enqueue(control.FULL, "manual")["id"], first["id"])
        control.enqueue("router", "manual")
        self.assertEqual(len(control.STATE["pending"]), 2)

    def test_manual_page_only_offers_scope_selection(self):
        page = (Path(__file__).parent.parent / "web/index.html").read_text()
        self.assertIn('id="full-scope"', page)
        self.assertIn('id="project-options"', page)
        self.assertIn('id="run"', page)
        self.assertIn('id="rerun"', page)
        self.assertNotIn('id="mode"', page)
        self.assertNotIn('id="projects"', page)

    def test_case_mind_map_source_parses_each_project_module_and_case(self):
        projects = self.module.load_test_cases()
        self.assertEqual(len(projects), 11)
        self.assertGreater(sum(project["case_count"] for project in projects), 850)
        book = next(project for project in projects if project["id"] == "book")
        self.assertTrue(book["modules"])
        case = book["modules"][0]["cases"][0]
        self.assertEqual(case["id"], "BK-DATA-001")
        self.assertEqual(case["priority"], "P0")
        self.assertTrue(case["preconditions"])
        self.assertTrue(case["steps"])
        self.assertTrue(case["expected"])
        cases_script = (Path(__file__).parent.parent / "web/assets/cases.js").read_text()
        self.assertIn("api/cases", cases_script)

    def test_public_project_dependency_map_has_valid_references_and_key_paths(self):
        topology = json.loads((Path(__file__).parent.parent / "docs/project-dependency-map.json").read_text())
        node_ids = {node["id"] for node in topology["nodes"]}
        self.assertEqual(len(node_ids), len(topology["nodes"]))
        self.assertTrue(all(edge["from"] in node_ids and edge["to"] in node_ids for edge in topology["edges"]))
        relations = {(edge["from"], edge["to"]) for edge in topology["edges"]}
        self.assertIn(("tc-chat", "svc-router"), relations)
        self.assertIn(("svc-project", "mw-mysql"), relations)
        self.assertIn(("tester", "svc-node"), relations)
        architecture_script = (Path(__file__).parent.parent / "web/assets/architecture.js").read_text()
        self.assertIn("api/architecture", architecture_script)
        raw = json.dumps(topology)
        self.assertNotRegex(raw, r"\b(?:\d{1,3}\.){3}\d{1,3}\b")

    def test_web_ui_assets_are_built_as_static_artifact(self):
        for page_name in ("index.html", "cases.html", "architecture.html"):
            page = (Path(__file__).parent.parent / "web" / page_name).read_text()
            self.assertIn("assets/", page)
            self.assertNotIn("<style>", page)
        web = Path(__file__).parent.parent / "web"
        self.assertTrue((web / "package-lock.json").is_file())
        self.assertIn("generateBundle", (web / "vite.config.js").read_text())
        self.assertNotIn("/web3-bs.js': 'http", (web / "vite.config.js").read_text())

    def test_nginx_separates_static_routes_from_control_api_proxy(self):
        config = (Path(__file__).parent.parent / "scripts/nginx-control-location.conf").read_text()
        self.assertIn("location ^~ /api/", config)
        self.assertIn("proxy_pass http://127.0.0.1:18082/api/", config)
        self.assertIn("alias /opt/deploy/static/tester-web/current/assets/", config)
        self.assertIn("location = /report/", config)
        self.assertIn("rewrite ^ /report.html last;", config)
        self.assertIn("location = /report/share", config)
        self.assertIn("alias /opt/deploy/static/tester-web/current/report-share.html;", config)
        self.assertIn("default_type text/html;", config.split("location = /report/share {", 1)[1].split("}", 1)[0])
        self.assertIn("location ^~ /report/shared/", config)
        self.assertIn("/api/reports/shared/$1 last;", config)
        report_prefix = config.index("location ^~ /report/ {")
        self.assertLess(config.index("location = /report/ {"), report_prefix)
        self.assertLess(config.index("location ^~ /report/shared/ {"), report_prefix)
        self.assertIn("location / {", config)
        self.assertIn("root /opt/deploy/static/tester-web/current;", config)
        self.assertIn("rewrite ^/report/(.*)$ /api/reports/files/$1 last;", config)

    def test_overview_reads_published_counts_and_redacts_private_state(self):
        control = self.module
        control.PUBLIC.mkdir(parents=True)
        (control.PUBLIC / "latest.json").write_text(json.dumps({
            "tests": 12, "passed": 9, "failed": 1, "skipped": 2,
            "status": "failed", "finished_at": "2026-11-23T10:00:00Z",
            "secret": "do-not-expose",
        }))
        control.STATE["recent"] = [{"project": "router", "result": "failed",
                                    "log": "/private/log", "secret": "do-not-expose"}]
        control.enqueue("router", "manual")
        value = control.overview_payload()
        self.assertEqual(value["full"]["summary"], {"total": 12, "passed": 9, "failed": 1, "skipped": 2})
        self.assertTrue(value["projects"]["router"]["busy"])
        self.assertNotIn("do-not-expose", json.dumps(value))
        self.assertNotIn("/private/log", json.dumps(value))

    def test_overview_history_uses_only_published_summary_fields(self):
        control = self.module
        report_dir = control.PUBLIC / "runs" / "2026-11-23_10-00-00+0800"
        report_dir.mkdir(parents=True)
        (report_dir / "summary.json").write_text(json.dumps({
            "run": report_dir.name, "status": "failed", "tests": 4,
            "passed": 2, "failed": 1, "skipped": 1,
            "finished_at": "2026-11-23T10:00:00+08:00", "private_log": "/private/run.log",
        }))
        unsafe = control.PUBLIC / "runs" / "unsafe"
        unsafe.mkdir()
        (unsafe / "summary.json").write_text(json.dumps({"run": "../private", "status": "failed"}))
        history = control.load_report_history()
        self.assertEqual(len(history), 1)
        self.assertEqual(history[0]["report"], "/report/runs/2026-11-23_10-00-00+0800/index.html")
        self.assertNotIn("private_log", history[0])

    def test_report_file_resolution_rejects_traversal_and_symlinks(self):
        control = self.module
        public_index = control.PUBLIC / "index.html"
        public_index.parent.mkdir(parents=True)
        public_index.write_text("published report", encoding="utf-8")
        private_file = Path(self.temp.name) / "private.html"
        private_file.write_text("private", encoding="utf-8")
        (control.PUBLIC / "private.html").symlink_to(private_file)
        self.assertEqual(control.published_report_file("index.html"), public_index)
        self.assertIsNone(control.published_report_file("../private.html"))
        self.assertIsNone(control.published_report_file("private.html"))

    def test_private_images_require_admin_and_share_reads_only_reviewed_copy(self):
        control = self.module
        run = "2026-12-16_16-24-34+0800"
        name = "a" * 40 + ".png"
        scope = "projects/wallet/runs/" + run
        path = scope + "/data/" + name
        original = control.PRIVATE.parent / "projects/wallet" / run / "data" / name
        original.parent.mkdir(parents=True)
        original.write_bytes(b"private screenshot")
        public = control.PUBLIC / path
        public.parent.mkdir(parents=True)
        (public.parent.parent / "full.html").write_bytes(b"details")
        (control.PUBLIC / "projects/wallet/latest.json").write_text(json.dumps({"run": run}))
        self.assertEqual(control.latest_report_location("projects/wallet/full.html"), f"runs/{run}/full.html")
        self.assertIsNone(control.private_report_image("runs/" + run + "/data/" + name))
        self.assertIsNone(control.private_report_image(scope + "/data/../test.log"))
        self.assertIsNone(control.private_report_image(path + ".zip"))
        server = ThreadingHTTPServer(("127.0.0.1", 0), control.Handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}/api/reports/"
        def get(url, status):
            try:
                response = urlopen(base + url, timeout=3)
            except HTTPError as exc:
                response = exc
            with response:
                self.assertEqual(response.status, status)
                return response.read()
        with patch.object(control.Handler, "current_session", return_value=None) as session, \
             patch.object(control.report_shares, "lookup_report_share", return_value={"storage_path": scope}):
            get("files/" + path, 401)
            session.return_value = ("id", {}, {"role": "member"})
            get("files/" + path, 404)
            session.return_value = ("id", {}, {"role": "admin"})
            self.assertEqual(get("files/" + path, 200), b"private screenshot")
            get("shared/example/" + path, 404)
            public.write_bytes(b"masked screenshot")
            self.assertEqual(get("shared/example/" + path, 200), b"masked screenshot")
            session.return_value = ("id", {}, {"role": "member"})
            self.assertEqual(get("files/" + path, 200), b"masked screenshot")
            get("shared/example/runs/" + run + "/data/" + name, 404)

    def test_screenshot_review_private_preview_publish_update_and_revoke(self):
        import hashlib
        import io
        from concurrent.futures import ThreadPoolExecutor
        from PIL import Image

        control = self.module
        run = "2026-12-16_16-24-34+0800"
        data = io.BytesIO()
        Image.new("RGB", (8, 6), "red").save(data, format="PNG")
        name = hashlib.sha1(data.getvalue()).hexdigest() + ".png"
        scope = "projects/wallet/runs/" + run
        params = {"run": run, "project": "wallet", "name": name}
        private = control.PRIVATE.parent / "projects/wallet" / run
        original = private / "data" / name
        original.parent.mkdir(parents=True)
        original.write_bytes(data.getvalue())
        public = control.PUBLIC / scope
        public.mkdir(parents=True)
        (public / "summary.json").write_text("{}")
        for filename in ("full.html", "full.en.html"):
            (public / filename).write_bytes(b"archive")
        server = ThreadingHTTPServer(("127.0.0.1", 0), control.Handler)
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{server.server_port}"
        headers = {"Origin": control.ORIGIN, "X-Tester-CSRF": "test"}
        api = control.SCREENSHOTS
        query = api + "?" + urlencode(params)
        guest = "/api/reports/shared/example/" + scope + "/"
        files = "/api/reports/files/" + scope + "/"

        def call(path, body=None, auth=headers):
            request = Request(base + path, headers=auth,
                              data=None if body is None else json.dumps(body).encode())
            try:
                response = urlopen(request, timeout=5)
            except HTTPError as exc:
                response = exc
            with response:
                return response.status, response.read()

        box = {"x": 1, "y": 2, "width": 3, "height": 2}
        body = {**params, "revision": "private", "regions": [box]}
        with patch.object(control.Handler, "current_session", return_value=None) as session, \
             patch.object(control.report_shares, "lookup_report_share", return_value={"storage_path": scope}):
            self.assertEqual(call(query)[0], 401)
            session.return_value = ("id", {"csrf": "test"}, {"role": "member"})
            self.assertEqual(call(query + "&view=original")[0], 403)
            self.assertEqual(call(api + ":publish", body)[0], 403)
            self.assertEqual(call(files + "full.html"), (200, b"archive"))
            session.return_value = ("id", {"csrf": "test"}, {"role": "admin", "did": self.admin_did})
            for filename in ("full.html", "full.en.html"):
                self.assertIn(b"/report-review.js", call(files + filename)[1])
                self.assertEqual(call(guest + filename), (200, b"archive"))
            for key in headers:
                self.assertEqual(call(api + ":publish", body, {**headers, key: "bad"})[0], 403)
            self.assertEqual(json.loads(call(query)[1])["revision"], "private")
            self.assertEqual(call(query + "&view=shared")[0], 404)
            self.assertEqual(call(guest + "data/" + name)[0], 404)
            for fields in ({"name": "file.txt"}, {"project": ".."}, {"run": 123}, {"regions": None},
                           {"regions": [box] * 65}, {"regions": [{**box, "x": True}]},
                           {"regions": [{**box, "width": 0}]}, {"regions": [{**box, "y": 5}]}):
                self.assertEqual(call(api + ":publish", {**body, **fields})[0], 400)
            with ThreadPoolExecutor(2) as pool:
                codes = list(pool.map(lambda _: call(api + ":publish", body)[0], range(2)))
            self.assertEqual(sorted(codes), [200, 409])
            revision = json.loads(call(query)[1])["revision"]
            updated = call(api + ":publish", {**body, "revision": revision, "regions": [{**box, "x": 5}]})
            self.assertEqual(updated[0], 200)
            with Image.open(io.BytesIO(call(guest + "data/" + name)[1])) as pixels:
                for point in [(1, 2), (3, 3), (7, 3)]:
                    self.assertEqual(pixels.getpixel(point), (23, 35, 55))
                self.assertEqual(pixels.getpixel((4, 3)), (255, 0, 0))
            with Image.open(io.BytesIO(call(query + "&view=original")[1])) as pixels:
                self.assertEqual(pixels.getpixel((1, 2)), (255, 0, 0))
            self.assertEqual(call(api + ":revoke", {**params, "revision": revision})[0], 409)
            revision = json.loads(updated[1])["revision"]
            self.assertEqual(call(api + ":revoke", {**params, "revision": revision})[0], 200)
            self.assertEqual(call(guest + "data/" + name)[0], 404)
            self.assertEqual(call(api + ":publish", body)[0], 409)
            self.assertEqual(original.read_bytes(), data.getvalue())
            (public / "data" / name).symlink_to(original)
            self.assertEqual(call(api + ":publish", body)[0], 400)
            self.assertEqual(call(query)[0], 400)

    def test_full_run_first_publication_without_masks_preserves_original(self):
        import hashlib
        import io
        from PIL import Image

        attachments = self.module.report_attachments
        run = "2026-12-16_16-24-34+0800"
        public = self.module.PUBLIC / "runs" / run
        private = self.module.PRIVATE.parent / run
        public.mkdir(parents=True)
        (public / "summary.json").write_text("{}")
        (private / "data").mkdir(parents=True)
        for suffix, fmt in [("jpg", "JPEG"), ("webp", "WEBP"), ("png", "PNG")]:
            with self.subTest(fmt=fmt):
                data = io.BytesIO()
                Image.new("RGB", (12, 12), "red").save(data, format=fmt)
                name = hashlib.sha1(data.getvalue()).hexdigest() + "." + suffix
                original = private / "data" / name
                original.write_bytes(data.getvalue())
                state = attachments.review(public, private, name, "publish", "private", [])
                self.assertTrue(state["shared"])
                with Image.open(public / "data" / name) as image:
                    self.assertEqual(image.format, fmt)
                with self.assertRaises(ValueError):
                    attachments.review(public, private, name, "publish", state["revision"], [])
                attachments.review(public, private, name, "revoke", state["revision"])
                self.assertFalse((public / "data" / name).exists())
                self.assertEqual(original.read_bytes(), data.getvalue())

    def test_full_run_review_rejects_unpublished_and_linked_batches(self):
        control = self.module
        run = "2026-12-16_16-24-34+0800"
        args = (control.PUBLIC, control.PRIVATE.parent, run, "", "a" * 40 + ".png")
        paths = control.report_attachments.review_paths
        with self.assertRaises(FileNotFoundError):
            paths(*args)
        public = control.PUBLIC / "runs" / run
        public.mkdir(parents=True)
        (public / "summary.json").write_text("{}")
        self.assertEqual(paths(*args), (public, control.PRIVATE.parent / run))
        (control.PRIVATE.parent / run).symlink_to(public)
        with self.assertRaises(ValueError):
            paths(*args)

    def test_test_only_allows_project_without_deployment_adapter(self):
        control = self.module
        control.PROJECTS["node"] = {"repo": "/tmp/node", "enabled": False}
        test = control.enqueue("node", "manual", mode="test")
        self.assertEqual(test["mode"], "test")
        with self.assertRaisesRegex(ValueError, "Deployment adapter"):
            control.enqueue("node", "manual", mode="deploy")
        deploy = control.enqueue("router", "manual", mode="deploy")
        test_same_project = control.enqueue("router", "manual", mode="test")
        self.assertNotEqual(deploy["id"], test_same_project["id"])

    def test_disabled_project_can_be_registered_without_checkout(self):
        control = self.module
        config = Path(self.temp.name) / "projects.json"
        config.write_text(json.dumps({"projects": {
            "orchestrator": {
                "repo": "/root/code/orchestrator",
                "enabled": False,
                "reason": "Deployment adapter is not configured",
            }
        }}), encoding="utf-8")
        control.CONFIG = config
        self.assertEqual(list(control.load_config()), ["orchestrator"])

    def test_legacy_books_alias_and_unsupported_watcher_are_normalized(self):
        control = self.module
        book_repo = Path(self.temp.name) / "book"
        (book_repo / ".git").mkdir(parents=True)
        agent_repo = Path(self.temp.name) / "agent"
        (agent_repo / ".git").mkdir(parents=True)
        config = Path(self.temp.name) / "projects.json"
        config.write_text(json.dumps({"projects": {
            "books": {"repo": str(book_repo), "enabled": True},
            "agent": {"repo": str(agent_repo), "enabled": True},
        }}), encoding="utf-8")
        control.CONFIG = config

        with patch.object(control, "LOCAL_SOURCE_MODE", False):
            projects = control.load_config()

        self.assertEqual(set(projects), {"book", "agent"})
        self.assertTrue(projects["book"]["enabled"])
        self.assertFalse(projects["agent"]["enabled"])

    def test_test_only_runs_single_playwright_project_without_git_or_deploy(self):
        control = self.module
        control.PROJECTS["node"] = {"repo": "/tmp/node", "enabled": False}
        item = control.enqueue("node", "manual", mode="test")
        summary = {"request_id": item["id"], "run": "2026-10-17_10-00-00+0800", "status": "passed"}
        with patch.object(control, "cooldown_until", return_value=None), \
             patch.object(control, "git_sha") as git, \
             patch.object(control, "latest_summary", return_value=summary), \
             patch.object(control.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            self.assertTrue(control.execute(item))
        git.assert_not_called()
        self.assertEqual(run.call_args.args[0], [str(control.TESTER_MAIN_RUNNER), "--project", "node"])
        self.assertEqual(control.STATE["recent"][0]["report"],
                         "/report/projects/node/runs/2026-10-17_10-00-00+0800/index.html")

    def test_local_source_mode_runs_incremental_main_project_from_full_runner(self):
        control = self.module
        control.ARTIFACT_MODE = True
        control.LOCAL_SOURCE_MODE = True
        control.PROJECTS["node"] = {"repo": "/tmp/node", "enabled": False}
        item = control.enqueue("node", "manual", mode="deploy")
        self.assertEqual(item["mode"], "deploy")
        item["source"] = "main"
        item["target_sha"] = "a" * 40
        summary = {"request_id": item["id"], "run": "2026-10-17_10-00-00+0800", "status": "passed", "target_sha": "a" * 40}
        with patch.object(control, "cooldown_until", return_value=None), \
             patch.object(control, "git_sha", return_value="a" * 40), \
             patch.object(control, "latest_summary", return_value=summary), \
             patch.object(control.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            self.assertTrue(control.execute(item))
        self.assertEqual(run.call_args.args[0], [str(control.FULL_RUNNER), "node"])

    def test_full_run_uses_existing_runner_and_records_report(self):
        control = self.module
        item = control.enqueue(control.FULL, "manual")
        summary = {"request_id": item["id"], "run": "2026-10-17_10-00-00+0800", "status": "passed"}
        with patch.object(control, "cooldown_until", return_value=None), \
             patch.object(control, "latest_summary", return_value=summary), \
             patch.object(control.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            self.assertTrue(control.execute(item))
        self.assertEqual(run.call_args.args[0], [str(control.TESTER_MAIN_RUNNER)])
        self.assertEqual(control.STATE["recent"][0]["result"], "passed")
        self.assertEqual(control.STATE["recent"][0]["report"],
                         "/report/runs/2026-10-17_10-00-00+0800/index.html")

    def test_main_change_enqueues_new_commit(self):
        control = self.module
        old = "a" * 40
        new = "b" * 40
        control.STATE["seen"]["router"] = old
        with patch.object(control, "git_sha", side_effect=[new, new]):
            control.poll_main()
        self.assertEqual(control.STATE["pending"][0]["target_shas"], {"router": new})
        self.assertEqual(control.STATE["pending"][0]["source"], "main")

    def test_all_project_changes_in_one_poll_share_a_batch(self):
        control = self.module
        control.PROJECTS["book"] = {"repo": "/tmp/book", "enabled": True}
        control.STATE["seen"].update({"router": "a" * 40, "book": "c" * 40})
        with patch.object(control, "git_sha", side_effect=["b" * 40, "a" * 40, "d" * 40, "c" * 40]):
            control.poll_main()
        self.assertEqual(len(control.STATE["pending"]), 1)
        batch = control.STATE["pending"][0]
        self.assertEqual(batch["projects"], ["book", "router"])
        self.assertEqual(batch["target_shas"], {"book": "d" * 40, "router": "b" * 40})
        self.assertEqual(batch["scope"], "projects")

    def test_new_main_commit_invalidates_only_its_stale_pending_result(self):
        control = self.module
        control.PROJECTS["book"] = {"repo": "/tmp/book", "enabled": True}
        batch = control.enqueue_batch(
            ["book", "router"], "main",
            {"book": "c" * 40, "router": "a" * 40}, mode="deploy",
        )
        batch["results"] = {
            "book": {"completed": True, "result": "passed", "target_sha": "c" * 40},
            "router": {"completed": True, "result": "passed", "target_sha": "a" * 40},
        }

        control.enqueue_batch(["router"], "main", {"router": "b" * 40}, mode="deploy")

        self.assertNotIn("router", batch["results"])
        self.assertEqual(batch["results"]["book"]["target_sha"], "c" * 40)
        self.assertEqual(batch["target_shas"]["router"], "b" * 40)

    def test_concurrent_manual_requests_reuse_one_batch(self):
        from concurrent.futures import ThreadPoolExecutor

        control = self.module
        with ThreadPoolExecutor(max_workers=8) as executor:
            batches = list(executor.map(
                lambda _: control.enqueue_batch(["router"], "manual"), range(16)
            ))
        self.assertEqual(len({batch["id"] for batch in batches}), 1)
        self.assertEqual(len(control.STATE["pending"]), 1)

    def test_artifact_mode_watches_approved_project_mains(self):
        control = self.module
        control.ARTIFACT_MODE = True
        control.ALLOW_ARTIFACT_SOURCE_DEPLOY = True
        old = "a" * 40
        new = "b" * 40
        control.STATE["seen"]["router"] = old
        with patch.object(control, "git_sha", side_effect=[new, new]):
            control.poll_main()
        item = control.STATE["pending"][0]
        self.assertEqual((item["project"], item["source"], item["target_shas"], item["mode"]),
                         ("router", "main", {"router": new}, "deploy"))

    def test_artifact_mode_requires_explicit_source_deploy_permission(self):
        control = self.module
        control.ARTIFACT_MODE = True
        control.ALLOW_ARTIFACT_SOURCE_DEPLOY = False
        with self.assertRaisesRegex(ValueError, "does not deploy"):
            control.enqueue("router", "manual", mode="deploy")

    def test_artifact_mode_routes_project_main_to_source_deployment_runner(self):
        control = self.module
        control.ARTIFACT_MODE = True
        control.ALLOW_ARTIFACT_SOURCE_DEPLOY = True
        item = control.enqueue("router", "main", "b" * 40)
        summary = {"request_id": item["id"], "run": "2026-10-17_10-00-00+0800",
                   "status": "passed", "target_sha": "b" * 40}
        with patch.object(control, "cooldown_until", return_value=None), \
             patch.object(control, "git_sha", return_value="b" * 40), \
             patch.object(control, "latest_summary", return_value=summary), \
             patch.object(control.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            self.assertTrue(control.execute(item))
        self.assertEqual(run.call_args.args[0], [str(control.RUNNER), "router", "b" * 40])
        self.assertEqual(control.STATE["recent"][0]["result"], "passed")

    def test_new_main_during_active_run_stays_queued(self):
        control = self.module
        active = control.enqueue("router", "manual", "a" * 40)
        control.STATE["active"] = control.STATE["pending"].pop(0)
        queued = control.enqueue("router", "main", "b" * 40)
        self.assertNotEqual(active["id"], queued["id"])
        self.assertEqual(active["target_sha"], "a" * 40)
        self.assertEqual(queued["target_shas"], {"router": "b" * 40})
        self.assertEqual(len(control.STATE["pending"]), 1)
        self.assertEqual(control.enqueue("router", "main", "c" * 40)["id"], queued["id"])
        self.assertEqual(queued["target_shas"], {"router": "c" * 40})

    def test_router_waits_for_shared_rate_limit_window(self):
        control = self.module
        attempt = control.PUBLIC / "projects/router/last-attempt.txt"
        attempt.parent.mkdir(parents=True)
        attempt.write_text("published", encoding="utf-8")
        os.utime(attempt, (1000, 1000))
        with patch.object(control.time, "time", return_value=1000):
            self.assertEqual(control.cooldown_until("router"), 2260)
            self.assertIsNone(control.cooldown_until("book"))
        with patch.object(control.time, "time", return_value=2260):
            self.assertIsNone(control.cooldown_until("router"))

    def test_isolated_source_router_does_not_wait_for_deployed_instance(self):
        control = self.module
        with patch.object(control, "LOCAL_SOURCE_MODE", True):
            self.assertIsNone(control.cooldown_until("router"))

    def test_deferred_project_does_not_block_ready_project(self):
        control = self.module
        control.PROJECTS["book"] = {"repo": "/tmp/book", "enabled": True}
        blocked = control.enqueue("router", "manual")
        ready = control.enqueue("book", "manual")
        blocked["retry_at"] = 2000
        with patch.object(control.time, "time", return_value=1000):
            selected = control.take_ready()
        self.assertEqual(selected["id"], ready["id"])
        self.assertEqual(control.STATE["pending"][0]["id"], blocked["id"])

    def test_new_main_commit_clears_deferred_retry(self):
        control = self.module
        item = control.enqueue("router", "main", "a" * 40)
        item["retry_at"] = 2000
        item["deferred_until"] = "later"
        control.enqueue("router", "main", "b" * 40)
        self.assertEqual(item["target_shas"], {"router": "b" * 40})
        self.assertNotIn("retry_at", item)

    def test_multi_project_manual_batch_runs_each_project_and_records_reports(self):
        from hashlib import sha256

        control = self.module
        control.PROJECTS["book"] = {"repo": "/tmp/book", "enabled": False}
        item = control.enqueue_batch(["router", "book"], "manual", mode="test")
        child_ids = [
            sha256(f"{item['id']}:{project}".encode()).hexdigest()[:24]
            for project in ("book", "router")
        ]
        summaries = [
            {"request_id": child_id, "run": f"2026-10-17_10-00-0{index}+0800", "status": "passed"}
            for index, child_id in enumerate(child_ids)
        ]
        with patch.object(control, "cooldown_until", return_value=None), \
             patch.object(control, "latest_summary", side_effect=summaries), \
             patch.object(control.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            self.assertTrue(control.execute(item))
        self.assertEqual(run.call_count, 2)
        self.assertEqual(
            {call.kwargs["env"]["TESTER_BATCH_ID"] for call in run.call_args_list},
            {item["id"]},
        )
        self.assertEqual(
            {call.kwargs["env"]["TESTER_BATCH_PROJECT"] for call in run.call_args_list},
            {"book", "router"},
        )
        self.assertEqual(control.STATE["recent"][0]["result"], "passed")
        self.assertEqual(set(control.STATE["recent"][0]["reports"]), {"book", "router"})
        self.assertEqual(control.STATE["recent"][0]["results"]["book"]["result"], "passed")

    def test_project_run_metadata_links_to_its_batch(self):
        metadata = Path(__file__).parent / "tester-run-metadata.py"
        with tempfile.TemporaryDirectory() as temporary:
            environment = dict(os.environ)
            environment.update({
                "TESTER_LOCAL_SOURCE_MODE": "0",
                "TEST_ENV": "local",
                "TESTER_BATCH_ID": "a" * 24,
                "TESTER_BATCH_PROJECT": "router",
                "TESTER_TRIGGER": "main",
            })
            subprocess.run([
                sys.executable, str(metadata), temporary,
                "2026-11-28_10-00-00+0800", "router", "published",
            ], env=environment, check=True)
            batch = json.loads((Path(temporary) / "batch.json").read_text())
        self.assertEqual(batch["batch_id"], "a" * 24)
        self.assertEqual(batch["batch_project"], "router")
        self.assertEqual(batch["trigger"], "main")

    def test_tester_main_change_queues_full_on_upstream_commit(self):
        control = self.module
        old = "a" * 40
        new = "b" * 40
        control.STATE["seen"][control.TESTER_MAIN_KEY] = old
        with patch.object(control, "git_sha", side_effect=[new, old]):
            control.poll_tester_main()
        item = control.STATE["pending"][0]
        self.assertEqual((item["project"], item["source"], item["target_sha"]),
                         (control.FULL, "tester-main", new))
        self.assertEqual(control.STATE["seen"][control.TESTER_MAIN_KEY], new)

    def test_new_tester_main_during_full_run_stays_queued(self):
        control = self.module
        active = control.enqueue(control.FULL, "tester-main", "a" * 40)
        control.STATE["active"] = control.STATE["pending"].pop(0)
        queued = control.enqueue(control.FULL, "tester-main", "b" * 40)
        self.assertNotEqual(active["id"], queued["id"])
        self.assertEqual(active["target_sha"], "a" * 40)
        self.assertEqual(control.enqueue(control.FULL, "tester-main", "c" * 40)["id"],
                         queued["id"])
        self.assertEqual(queued["target_sha"], "c" * 40)

    def test_tester_main_report_requires_matching_source_sha(self):
        control = self.module
        item = control.enqueue(control.FULL, "tester-main", "b" * 40)
        summary = {"request_id": item["id"], "run": "2026-10-17_10-00-00+0800",
                   "status": "passed", "tester_sha": "b" * 40}
        with patch.object(control, "cooldown_until", return_value=None), \
             patch.object(control, "latest_summary", return_value=summary), \
             patch.object(control.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
            self.assertTrue(control.execute(item))
        self.assertEqual(run.call_args.args[0], [str(control.TESTER_MAIN_RUNNER), "b" * 40])
        self.assertEqual(control.STATE["recent"][0]["result"], "passed")

    def test_analysis_token_and_batch_evidence(self):
        control = self.module
        server = ThreadingHTTPServer(("127.0.0.1", 0), control.Handler)
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        api = "/api/v1/analysis/"
        token_route = "/api/auth/analysis-tokens"
        control.AUTH_SESSIONS["admin"] = {"did": self.admin_did, "expires_at": 4e9, "csrf": "fixture"}
        admin = {"Cookie": "tester_session=admin", "Origin": control.ORIGIN, "X-Tester-CSRF": "fixture"}

        def request(path, headers=None, body=None):
            data = json.dumps(body).encode() if body is not None else None
            with urlopen(Request(base + path, data=data, headers=headers or {}), timeout=3) as response:
                return json.load(response)

        def assert_status(status, path, headers=None, body=None):
            with self.assertRaises(HTTPError) as error:
                request(path, headers, body)
            self.assertEqual(error.exception.code, status)

        assert_status(401, api + "overview", admin)
        assert_status(403, token_route, {**admin, "X-Tester-CSRF": "wrong"}, {"label": "fixture"})
        issued = request(token_route, admin, {"label": "fixture", "days": 1})
        token = issued["token"]
        bearer = {"Authorization": f"Bearer {token}"}
        self.assertNotIn(token, json.dumps(request(token_route, admin)))
        with control.open_auth_database() as database:
            stored = database.execute("SELECT digest FROM tester_analysis_tokens").fetchone()["digest"]
        self.assertEqual(stored, control.analysis.token_digest(token))
        assert_status(401, "/api/run", {**bearer, "Origin": control.ORIGIN}, {"project": "router"})
        assert_status(401, token_route, bearer)
        overview = request(api + "overview", bearer)
        self.assertGreater(overview["projects"]["router"]["documented_cases"], 0)
        project = api + "projects/router"
        env_file = control.PRIVATE.parent / ".env.local"
        env_file.write_text("ROUTER_PERSONAL_UPSTREAM_KEY=never-return-this-value\n")
        with patch.dict(os.environ, {"TESTER_ENV_FILE": str(env_file)}):
            configuration = request(project, bearer)["configuration"]
        self.assertIn({"name": "ROUTER_PERSONAL_UPSTREAM_KEY", "configured": True},
                      configuration["environment_variables"])
        self.assertNotIn("never-return-this-value", json.dumps(configuration))

        newest, older = "2026-11-26_10-00-00+0800", "2026-11-25_09-00-00+0800"
        for index, stamp in enumerate((newest, older)):
            scope = control.PRIVATE.parent / "projects/router" if index == 0 else control.PRIVATE.parent
            directory = scope / stamp
            directory.mkdir(parents=True)
            (directory / "batch.json").write_text(json.dumps({
                "run": stamp, "stage": "published", "mode": "deployed", "test_env": "local",
                "batch_id": "1" * 24, "batch_project": "router", "trigger": "main",
            }))
            (directory / "execution.json").write_text(json.dumps({
                "status": "passed",
                "config": {"workers": 1, "projects": {"router": {"retries": 1, "timeout_ms": 30000}}},
                "cases": [{
                    "id": "same-case", "case_ids": ["RT-API-001"], "project": "router",
                    "file": "products/router/tests/auth.spec.ts", "line": 10,
                    "expected_status": "passed", "timeout_ms": 30000,
                    "outcome": "flaky" if index == 0 else "unexpected",
                    "attempts": [
                        {"retry": 0, "status": "failed", "duration_ms": 10, "raw_error": "private"}
                    ] + ([{"retry": 1, "status": "passed", "duration_ms": 20}] if index == 0 else []),
                }],
            }))
        runs = request(project + "/runs?limit=1", bearer)
        self.assertEqual(runs["runs"][0]["run"], newest)
        earlier = request(project + "/runs?" + urlencode({"before": runs["next_cursor"]}), bearer)
        self.assertEqual(earlier["runs"][0]["scope"], "__full__")
        detail = request(project + "/runs/router/" + quote(newest, safe=""), bearer)
        self.assertEqual(detail["config"]["workers"], 1)
        self.assertEqual(detail["config"]["batch_id"], "1" * 24)
        self.assertEqual(detail["config"]["batch_project"], "router")
        self.assertEqual(detail["config"]["trigger"], "main")
        self.assertEqual(len(detail["cases"][0]["attempts"]), 2)
        self.assertNotIn("raw_error", json.dumps(detail))
        row = request(project + "/stability", bearer)["groups"][0]["cases"][0]
        self.assertEqual(row["flaky_rate"], 0.5)
        self.assertTrue(row["mixed_final_outcomes"])
        self.assertEqual(row["p95_duration_ms"], 30)
        blocked = "2026-11-26_11-00-00+0800"
        directory = control.PRIVATE.parent / blocked
        directory.mkdir()
        (directory / "batch.json").write_text(json.dumps({
            "run": blocked, "stage": "preflight-services", "mode": "deployed", "planned_projects": ["router"],
        }))
        record = request(project + "/runs?limit=1", bearer)["runs"][0]
        self.assertEqual(record["stage"], "preflight-services")
        self.assertEqual(record["scope"], "__full__")
        self.assertIsNone(record["counts"])
        self.assertNotIn(blocked, json.dumps(request(api + "projects/knowledge/runs", bearer)))
        with control.open_auth_database() as database:
            database.execute("UPDATE tester_analysis_tokens SET expires_at='2000-01-01T00:00:00+00:00'")
        assert_status(401, api + "overview", bearer)
        second = request(token_route, admin, {"label": "second"})
        request(token_route + "/revoke", admin, {"id": second["id"]})
        assert_status(401, api + "overview", {"Authorization": "Bearer " + second["token"]})

    def test_database_bootstraps_admin_and_admin_approves_members(self):
        control = self.module
        control.migrate_auth_database()
        with control.open_auth_database() as database:
            migrations = database.execute("SELECT version FROM schema_migrations ORDER BY version").fetchall()
            self.assertEqual([row["version"] for row in migrations], [0, 1, 2, 3, 4, 5])
        admin_did = self.admin_did
        member_did = "did:yeying:wid_" + "b" * 32
        admin_document = {"id": admin_did, "version": 1, "revision": 1, "controllers": [], "proof": {}}
        member_document = {"id": member_did, "version": 1, "revision": 1, "controllers": [], "proof": {}}
        server = ThreadingHTTPServer(("127.0.0.1", 0), control.Handler)
        self.addCleanup(server.server_close)
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        self.addCleanup(server.shutdown)
        base = f"http://127.0.0.1:{server.server_port}"
        origin = {"Origin": control.ORIGIN}
        with self.assertRaises(HTTPError) as error:
            urlopen(base + "/api/status", timeout=2)
        self.assertEqual(error.exception.code, 401)
        with self.assertRaises(HTTPError) as error:
            urlopen(base + "/api/cases", timeout=2)
        self.assertEqual(error.exception.code, 401)
        with urlopen(base + "/api/architecture", timeout=2) as response:
            topology = json.load(response)
        self.assertEqual(len(topology["nodes"]), 34)
        self.assertIn("svc-node-web", {node["id"] for node in topology["nodes"]})

        with patch.object(control, "verify_wallet_presentation", return_value={
            "did": admin_did,
            "username": "tester-admin",
            "email": "admin@example.test",
            "wallet_address": "0x1111111111111111111111111111111111111111",
        }) as verify:
            session_request = Request(base + "/api/auth/identity/login/session", data=b"{}", method="POST", headers=origin)
            with urlopen(session_request, timeout=2) as response:
                login = json.load(response)["data"]
            self.assertEqual(login["issuerEndpoint"], control.IDENTITY_ISSUER_URL)
            verify_request = Request(
                base + "/api/auth/identity/login/verify",
                data=json.dumps({"session_id": login["session_id"], "presentation": {"holder": admin_did, "identityDocument": admin_document}}).encode(),
                method="POST", headers={**origin, "Content-Type": "application/json"},
            )
            with urlopen(verify_request, timeout=2) as response:
                cookie = response.headers["Set-Cookie"].split(";", 1)[0]
                self.assertIn("HttpOnly", response.headers["Set-Cookie"])
                self.assertIn("Secure", response.headers["Set-Cookie"])
                self.assertIn("Path=/;", response.headers["Set-Cookie"])
            auth_request = Request(base + "/api/auth/status", headers={"Cookie": cookie})
            with urlopen(auth_request, timeout=2) as response:
                auth = json.load(response)
            self.assertEqual(auth["did"], admin_did)
            self.assertEqual(auth["role"], "admin")
            self.assertEqual(auth["username"], "tester-admin")
            self.assertEqual(auth["email"], "admin@example.test")
            self.assertEqual(auth["wallet_address"], "0x1111111111111111111111111111111111111111")
            self.assertTrue(auth["csrf"])

            users_request = Request(base + "/api/auth/users", headers={"Cookie": cookie})
            with urlopen(users_request, timeout=2) as response:
                users = json.load(response)
            self.assertEqual([(user["did"], user["status"]) for user in users], [(admin_did, "active")])

            member_session = Request(base + "/api/auth/identity/login/session", data=b"{}", method="POST", headers=origin)
            with urlopen(member_session, timeout=2) as response:
                member_login = json.load(response)["data"]
            with patch.object(control, "verify_wallet_presentation", return_value=member_did):
                member_verify = Request(
                    base + "/api/auth/identity/login/verify",
                    data=json.dumps({"session_id": member_login["session_id"], "presentation": {"holder": member_did, "identityDocument": member_document}}).encode(),
                    method="POST", headers={**origin, "Content-Type": "application/json"},
                )
                with self.assertRaises(HTTPError) as error:
                    urlopen(member_verify, timeout=2)
                self.assertEqual(error.exception.code, 403)
                self.assertIn("等待管理员审批", json.load(error.exception)["message"])

            with urlopen(users_request, timeout=2) as response:
                users = json.load(response)
            self.assertEqual(next(user for user in users if user["did"] == member_did)["status"], "pending")
            approve = Request(base + "/api/auth/users/approve", data=json.dumps({"did": member_did}).encode(), method="POST", headers={
                **origin, "Cookie": cookie, "X-Tester-CSRF": auth["csrf"], "Content-Type": "application/json",
            })
            with urlopen(approve, timeout=2) as response:
                self.assertEqual(json.load(response)["status"], "active")

            member_session = Request(base + "/api/auth/identity/login/session", data=b"{}", method="POST", headers=origin)
            with urlopen(member_session, timeout=2) as response:
                member_login = json.load(response)["data"]
            with patch.object(control, "verify_wallet_presentation", return_value=member_did) as verify:
                member_verify = Request(
                    base + "/api/auth/identity/login/verify",
                    data=json.dumps({"session_id": member_login["session_id"], "presentation": {"holder": member_did, "identityDocument": member_document}}).encode(),
                    method="POST", headers={**origin, "Content-Type": "application/json"},
                )
                with urlopen(member_verify, timeout=2) as response:
                    member_cookie = response.headers["Set-Cookie"].split(";", 1)[0]
                self.assertEqual(verify.call_args.args[3], member_document)
            member_auth_request = Request(base + "/api/auth/status", headers={"Cookie": member_cookie})
            with urlopen(member_auth_request, timeout=2) as response:
                self.assertEqual(json.load(response)["role"], "member")

            forbidden = Request(base + "/api/auth/users", headers={"Cookie": member_cookie})
            with self.assertRaises(HTTPError) as error:
                urlopen(forbidden, timeout=2)
            self.assertEqual(error.exception.code, 403)

            revoke = Request(base + "/api/auth/users/revoke", data=json.dumps({"did": member_did}).encode(), method="POST", headers={
                **origin, "Cookie": cookie, "X-Tester-CSRF": auth["csrf"], "Content-Type": "application/json",
            })
            with urlopen(revoke, timeout=2) as response:
                self.assertEqual(json.load(response)["status"], "disabled")
            with self.assertRaises(HTTPError) as error:
                urlopen(member_auth_request, timeout=2)
            self.assertEqual(error.exception.code, 401)

            status_request = Request(base + "/api/status", headers={"Cookie": cookie})
            with urlopen(status_request, timeout=2) as response:
                status = json.load(response)
            self.assertIn("router", status["projects"])
            self.assertEqual(status["queue"]["parallelism"], 1)
            control.PUBLIC.mkdir(parents=True, exist_ok=True)
            (control.PUBLIC / "index.html").write_text("<html>report center</html>", encoding="utf-8")
            report_request = Request(base + "/api/reports/files/", headers={"Cookie": cookie})
            with urlopen(report_request, timeout=2) as response:
                self.assertIn("report center", response.read().decode())
                self.assertIn("text/html", response.headers["Content-Type"])
            reports_request = Request(base + "/api/reports", headers={"Cookie": cookie})
            with urlopen(reports_request, timeout=2) as response:
                self.assertIsInstance(json.load(response)["reports"], list)
            with self.assertRaises(HTTPError) as error:
                urlopen(base + "/api/reports/files/", timeout=2)
            self.assertEqual(error.exception.code, 401)
            cases_request = Request(base + "/api/cases", headers={"Cookie": cookie})
            with urlopen(cases_request, timeout=2) as response:
                mindmap = json.load(response)
            self.assertEqual(len(mindmap), 11)
            overview_request = Request(base + "/api/overview", headers={"Cookie": cookie})
            with urlopen(overview_request, timeout=2) as response:
                overview = json.load(response)
            self.assertEqual(overview["service"]["status"], "pass")
            self.assertIn("summary", overview["full"])
            self.assertIn("router", overview["projects"])
            self.assertIsInstance(overview["history"], list)

            run_url = base + "/api/run"
            body = b'{"scope":"projects","projects":["router"]}'
            missing_csrf = Request(run_url, data=body, method="POST", headers={**origin, "Cookie": cookie})
            with self.assertRaises(HTTPError) as error:
                urlopen(missing_csrf, timeout=2)
            self.assertEqual(error.exception.code, 403)
            invalid_scope = Request(
                run_url, data=b'{"scope":"full","project":"router"}', method="POST",
                headers={**origin, "Cookie": cookie, "X-Tester-CSRF": auth["csrf"]},
            )
            with self.assertRaises(HTTPError) as error:
                urlopen(invalid_scope, timeout=2)
            self.assertEqual(error.exception.code, 400)
            run_request = Request(
                run_url, data=body, method="POST",
                headers={**origin, "Cookie": cookie, "X-Tester-CSRF": auth["csrf"]},
            )
            with urlopen(run_request, timeout=2) as response:
                self.assertEqual(response.status, 202)
                queued_batch = json.load(response)
            self.assertEqual(queued_batch["projects"], ["router"])
            self.assertEqual(queued_batch["id"], queued_batch["batch_id"])

            status_request = Request(base + "/api/status", headers={"Cookie": cookie})
            with urlopen(status_request, timeout=2) as response:
                queued_status = json.load(response)
            self.assertEqual(queued_status["projects"]["router"]["busy"], "已排队")
            queued_task = queued_status["queue"]["pending"][0]
            self.assertEqual(queued_task["project"], "router")
            self.assertEqual(queued_task["batch_id"], queued_batch["batch_id"])
            self.assertNotIn("id", queued_task)
            self.assertNotIn("log", queued_task)
            self.assertNotIn("log", queued_status["projects"]["router"]["last"] or {})

            logout = Request(base + "/api/auth/logout", data=b"", method="POST", headers={
                **origin, "Cookie": cookie, "X-Tester-CSRF": auth["csrf"],
            })
            with urlopen(logout, timeout=2) as response:
                self.assertIn("Path=/;", response.headers["Set-Cookie"])
                self.assertIn("Max-Age=0;", response.headers["Set-Cookie"])
            with self.assertRaises(HTTPError) as error:
                urlopen(auth_request, timeout=2)
            self.assertEqual(error.exception.code, 401)

            self.assertFalse((Path(self.temp.name) / "private/control/tester-auth.sqlite3").exists())

    def test_wallet_presentation_signature_verifier(self):
        result = __import__("subprocess").run(
            ["node", str(Path(__file__).parent / "test-wallet-presentation.mjs")],
            capture_output=True, text=True, timeout=10, check=False,
        )
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("issuer credential, status, and challenge verification passed", result.stdout)


class ArtifactModeBoundaryTests(unittest.TestCase):
    setUp = TesterControlTests.setUp

    def test_tester_main_polling_is_disabled_in_artifact_mode(self):
        control = self.module
        with patch.object(control, "ARTIFACT_MODE", True), \
             patch.object(control, "WATCH_UPSTREAM_MAIN", True), \
             patch.object(control, "git_sha") as git:
            control.poll_tester_main()
        git.assert_not_called()
        self.assertFalse(control.STATE["pending"])

    def test_upstream_polling_can_be_disabled_in_artifact_mode(self):
        control = self.module
        with patch.object(control, "ARTIFACT_MODE", True), \
             patch.object(control, "WATCH_UPSTREAM_MAIN", False), \
             patch.object(control, "git_sha") as git:
            control.poll_main()
            control.poll_tester_main()
        git.assert_not_called()
        self.assertFalse(control.STATE["pending"])

    def test_artifact_mode_uses_only_packaged_runner(self):
        control = self.module
        with patch.object(control, "ARTIFACT_MODE", True):
            with self.assertRaises(ValueError):
                control.enqueue("router", "manual", mode="deploy")
            item = control.enqueue("router", "manual", mode="test")
            summary = {"request_id": item["id"], "run": "fixture", "status": "passed"}
            with patch.object(control, "cooldown_until", return_value=None), patch.object(control, "git_sha") as git, patch.object(control, "latest_summary", return_value=summary), patch.object(control.subprocess, "run", return_value=SimpleNamespace(returncode=0)) as run:
                self.assertTrue(control.execute(item))
            git.assert_not_called()
            self.assertEqual(run.call_args.args[0], [str(control.FULL_RUNNER), "router"])

if __name__ == "__main__":
    unittest.main()
