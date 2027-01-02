"""Offline checks for standardized selectors, failures, cleanup and rotation."""
import argparse
import contextlib
import importlib.util
import io
import json
import logging
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[1]

def module(name):
    spec = importlib.util.spec_from_file_location("contract_" + name.replace("-", "_"), ROOT / "scripts" / (name + ".py"))
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result

def arguments(**changes):
    values = dict(command="test", suite="unit", timeout=5, case=[], list_cases=False,
                  fail_fast=False, quiet=False, keep_data=False, retries=0, interval=0,
                  project=None, format="json", output=None, environment="test", level="liveness")
    values.update(changes)
    return argparse.Namespace(**values)

class ServiceContractTests(unittest.TestCase):
    def setUp(self):
        self.runtime = module("service-runtime")

    def test_shell_stop_timeout_precedence_and_validation(self):
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "runtime.json"
            config.write_text(json.dumps({"TESTER_PID_FILE": str(Path(folder) / "control.pid"),
                                          "TESTER_LOCK_FILE": str(Path(folder) / "run.lock")}))
            for overrides, expected in (({}, 0), ({"TESTER_STOP_TIMEOUT": "-1"}, 2),
                    ({"TESTER_STOP_TIMEOUT": "-1", "STOP_TIMEOUT_SECONDS": "7"}, 0),
                    ({"TESTER_FORCE_STOP_TIMEOUT": "-1", "FORCE_STOP_TIMEOUT_SECONDS": "2"}, 0)):
                result = subprocess.run(["bash", str(ROOT / "scripts/starter.sh"), "stop",
                    "--config", str(config)], env=dict(os.environ, **overrides), capture_output=True)
                self.assertEqual(result.returncode, expected, result.stderr)

    @unittest.skipUnless(sys.platform.startswith("linux"), "Linux cron passes the lock via /proc/self/fd")
    def test_stop_reuses_only_the_inherited_tester_run_lock(self):
        import fcntl

        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            config = root / "runtime.json"
            config.write_text("{}")
            lock = root / "run.lock"
            env = dict(os.environ, TESTER_PID_FILE=str(root / "control.pid"),
                       TESTER_LOCK_FILE=str(lock))
            with lock.open("a") as owner, lock.open("a") as separate, (root / "other.lock").open("a") as other:
                fcntl.flock(owner, fcntl.LOCK_EX | fcntl.LOCK_NB)
                for source, expected in ((owner, 0), (separate, 3), (other, 3)):
                    fd = source.fileno()
                    result = subprocess.run(
                        ["bash", "-c", 'exec bash "$1" stop --config "$2" 8>&"$3"',
                         "upgrade", str(ROOT / "scripts/starter.sh"), str(config), str(fd)],
                        env=env, pass_fds=(fd,), capture_output=True, timeout=10)
                    self.assertEqual(result.returncode, expected, result.stderr)
                # The upgrade still owns the lock after the stop hook exits.
                with lock.open("a") as contender, self.assertRaises(BlockingIOError):
                    fcntl.flock(contender, fcntl.LOCK_EX | fcntl.LOCK_NB)

    def test_unknown_case_is_rejected_before_any_command(self):
        with patch.object(self.runtime, "run_command") as command:
            with self.assertRaises(ValueError):
                self.runtime.checks(arguments(case=["UNKNOWN"]), {})
        command.assert_not_called()

    def test_stop_succeeds_if_pid_file_is_removed_during_cleanup(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            pidfile = root / "control.pid"
            pidfile.write_text("2147483647\n")
            config = root / "runtime.json"
            config.write_text(json.dumps({"TESTER_PID_FILE": str(pidfile),
                                          "TESTER_LOCK_FILE": str(root / "run.lock")}))
            # Model the service manager unlinking its PID file just before the shell does.
            remover = root / "rm"
            remover.write_text('#!/bin/sh\n/bin/rm -f -- "$TESTER_PID_FILE"\nexec /bin/rm "$@"\n')
            remover.chmod(0o700)
            result = subprocess.run(["bash", str(ROOT / "scripts/starter.sh"), "stop",
                                     "--config", str(config)], capture_output=True,
                                    env=dict(os.environ, TESTER_PID_FILE=str(pidfile),
                                             TESTER_LOCK_FILE=str(root / "run.lock"),
                                             PATH=folder + os.pathsep + os.environ["PATH"]))
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertFalse(pidfile.exists())

    def test_known_case_selection_returns_one_json_result(self):
        stdout = io.StringIO()
        with patch.object(self.runtime, "run_command"), contextlib.redirect_stdout(stdout):
            code = self.runtime.checks(arguments(case=["UNIT-TESTER-SCRIPTS"]), {})
        self.assertEqual(code, 0)
        self.assertEqual(json.loads(stdout.getvalue())["summary"]["passed"], 1)

    def test_timeout_returns_four_and_preserves_failure(self):
        stdout = io.StringIO()
        with patch.object(self.runtime, "run_command", side_effect=subprocess.TimeoutExpired("unit", 1)), contextlib.redirect_stdout(stdout):
            code = self.runtime.checks(arguments(), {})
        self.assertEqual(code, 4)
        self.assertEqual(json.loads(stdout.getvalue())["summary"]["failed"], 1)

    def test_health_retry_is_explicit_and_success_clears_failure(self):
        from http.server import BaseHTTPRequestHandler, HTTPServer
        from threading import Thread
        class Handler(BaseHTTPRequestHandler):
            calls = 0

            def do_GET(self):
                Handler.calls += 1
                self.send_response(503 if Handler.calls == 1 else 200)
                self.end_headers()
                self.wfile.write(b'{"status":"pass","unit":"tester"}')

            def log_message(self, *_):
                pass

        with HTTPServer(("127.0.0.1", 0), Handler) as server:
            worker = Thread(target=server.serve_forever)
            worker.start()
            try:
                result = subprocess.run(["bash", str(ROOT / "scripts/health-check.sh"),
                    "--level", "liveness", "--base-url", f"http://127.0.0.1:{server.server_port}",
                    "--retries", "1", "--interval", "0", "--format", "json"], capture_output=True)
            finally:
                server.shutdown()
                worker.join()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(result.stdout)["checks"][0]["attempts"], 2)

    def test_test_failures_are_not_retried_and_fail_fast_stops(self):
        stdout = io.StringIO()
        with patch.object(self.runtime, "get_json", side_effect=OSError()) as check, contextlib.redirect_stdout(stdout):
            code = self.runtime.checks(arguments(suite="smoke", fail_fast=True), {})
        self.assertEqual(code, 1)
        self.assertEqual(check.call_count, 1)
        self.assertEqual(json.loads(stdout.getvalue())["summary"]["total"], 1)

    def test_cleanup_failure_returns_five(self):
        stdout = io.StringIO()
        with patch.object(self.runtime, "browser_fixture", side_effect=self.runtime.CleanupError()), contextlib.redirect_stdout(stdout):
            code = self.runtime.checks(arguments(suite="integration"), {})
        self.assertEqual(code, 5)
        self.assertEqual(json.loads(stdout.getvalue())["status"], "fail")

    def test_invalid_flags_and_prod_keep_data_return_two(self):
        for flags in [("--timeout", "nan"), ("--retries", "1"),
                      ("--case", "UNKNOWN"), ("--keep-data", "--environment", "prod")]:
            result = subprocess.run([sys.executable, str(ROOT / "scripts/service-runtime.py"), "test", *flags],
                                    capture_output=True, text=True)
            self.assertEqual(result.returncode, 2, result.stderr)

    def test_json_and_junit_preserve_skipped_counts(self):
        value = {"status": "pass", "summary": {"total": 2, "passed": 1, "failed": 0, "skipped": 1},
                 "cases": [{"id": "one", "status": "pass", "duration_ms": 1, "message": "ok"},
                           {"id": "two", "status": "skip", "duration_ms": 0, "message": "not applicable"}]}
        self.assertEqual(json.loads(self.runtime.format_result(value, "json"))["summary"]["skipped"], 1)
        self.assertIn("<skipped ", self.runtime.format_result(value, "junit"))

    def test_rotating_logs_have_bounded_size_and_backups(self):
        supervisor = module("service-supervisor")
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "control.log"
            handler = supervisor.rotating_handler(path, max_bytes=1024, backups=2)
            logger = logging.Logger("rotation-fixture")
            logger.addHandler(handler)
            try:
                for _ in range(80):
                    logger.info("x" * 100)
            finally:
                handler.close()
            self.assertTrue(path.with_suffix(".log.1").exists())
            self.assertLessEqual(len(list(Path(folder).glob("control.log*"))), 3)
            self.assertTrue(all(p.stat().st_size <= 1024 for p in Path(folder).glob("control.log*")))


    def test_timeout_stops_descendant_processes(self):
        import signal
        import time
        with tempfile.TemporaryDirectory() as folder:
            info = Path(folder) / "processes.json"
            child_code = "import signal,time;signal.signal(signal.SIGTERM,signal.SIG_IGN);time.sleep(20)"
            parent_code = "import subprocess,sys,os,time,json;from pathlib import Path;p=subprocess.Popen([sys.executable,'-c'," + repr(child_code) + "]);Path(" + repr(str(info)) + ").write_text(json.dumps([os.getpid(),p.pid]));time.sleep(20)"
            group = None
            try:
                with self.assertRaises(subprocess.TimeoutExpired):
                    self.runtime.run_command([sys.executable, "-c", parent_code], os.environ.copy(), 0.5, quiet=True)
                group, descendant = json.loads(info.read_text())
                limit = time.monotonic() + 1
                while self.runtime.alive(descendant) and time.monotonic() < limit:
                    time.sleep(0.02)
                self.assertFalse(self.runtime.alive(descendant), "timed-out descendant still running")
            finally:
                if group is not None:
                    try:
                        os.killpg(group, signal.SIGKILL)
                    except ProcessLookupError:
                        pass

    def test_tag_changes_only_release_commit_and_pushes_only_to_local_fixture(self):
        import shutil
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            origin, repo = root / "origin.git", root / "source"
            def git(*args, cwd=repo):
                return subprocess.check_output(["git", "-c", "user.name=Fixture",
                    "-c", "user.email=fixture@example.invalid", "-C", str(cwd), *args],
                    text=True, stderr=subprocess.DEVNULL).strip()
            repo.mkdir(); git("init", "-b", "main")
            (repo / "scripts").mkdir()
            for name in ("tag.sh", "tag-release.py"):
                shutil.copy2(ROOT / "scripts" / name, repo / "scripts" / name)
            (repo / "package.json").write_text('{"version":"0.1.0"}')
            git("config", "user.name", "Fixture")
            git("config", "user.email", "fixture@example.invalid")
            git("add", "."); git("commit", "-m", "fixture")
            # A local bare clone contains the object database and ref without
            # starting Apple Git's file:// receive-pack helper.
            subprocess.run(["git", "clone", "--bare", str(repo), str(origin)], check=True,
                           capture_output=True)
            git("remote", "add", "origin", str(origin))
            baseline = git("rev-parse", "HEAD")
            git("update-ref", "refs/remotes/origin/main", baseline)
            subprocess.run(["bash", "scripts/tag.sh", "--bump", "minor", "--unit-version", "tester-service=7.8.9"],
                           cwd=repo, check=True, capture_output=True)
            self.assertEqual(git("rev-parse", "HEAD"), baseline)
            self.assertEqual(git("rev-parse", "refs/heads/main", cwd=origin), baseline)
            self.assertIn("Source-Commit: " + baseline, git("for-each-ref", "--format=%(contents)", "refs/tags/v0.2.0"))
            self.assertEqual(json.loads(git("show", "v0.2.0:package.json"))["version"], "0.2.0")
            self.assertEqual(git("show", "v0.2.0:scripts/artifact-versions.conf"), "tester-service 7.8.9")

    def test_deployed_project_runs_use_the_packaged_tester_runner(self):
        import shutil
        with tempfile.TemporaryDirectory() as folder:
            tester = Path(folder)
            scripts = tester / "scripts"
            scripts.mkdir()
            helper = scripts / "run-project-tests-after-deploy.sh"
            shutil.copy2(ROOT / "scripts/run-project-tests-after-deploy.sh", helper)
            helper.chmod(0o755)
            for name in ("run-full-on-test-machine.sh", "test-tester-main.sh"):
                runner = scripts / name
                runner.write_text(
                    "#!/usr/bin/env bash\n"
                    "printf '%s\\n' \"$0\" \"$@\" > \"$TESTER_TEST_DISPATCH_OUTPUT\"\n",
                    encoding="utf-8",
                )
                runner.chmod(0o755)

            for artifact_mode, expected in (
                ("1", [str(scripts / "run-full-on-test-machine.sh"), "router"]),
                ("0", [str(scripts / "test-tester-main.sh"), "--project", "router"]),
            ):
                output = tester / "dispatch.txt"
                environment = dict(os.environ, TESTER_ARTIFACT_MODE=artifact_mode,
                                   TESTER_TEST_DISPATCH_OUTPUT=str(output))
                subprocess.run([str(helper), "router"], env=environment, check=True)
                self.assertEqual(output.read_text(encoding="utf-8").splitlines(), expected)

    def test_e2e_report_parser_keeps_skips_and_stable_ids(self):
        report = {"suites": [{"title": "root", "specs": [
            {"title": "RT-API-001 fixture", "file": "products/router/tests/x.spec.ts", "line": 2,
             "tests": [{"projectName": "router", "results": [{"status": "skipped"}]}]}]}]}
        cases = self.runtime.specs_from_report(report)
        self.assertEqual(cases[0][0], "RT-API-001")
        self.assertEqual(cases[0][2]["results"][0]["status"], "skipped")

    def test_e2e_selection_lists_without_browsers_then_executes_in_namespace(self):
        report = {"suites": [{"specs": [
            {"title": "RT-API-999 isolation regression", "file": "fixture.spec.ts", "line": 1,
             "tests": [{"projectName": "router", "results": []}]}]}]}
        executed = []

        def run(command, env, timeout, quiet=False):
            if "--list" in command:
                # Collection must not depend on Xvfb or launch any browser.
                self.assertEqual(command[0], "node")
            else:
                # This is the direct test.sh E2E path that previously bypassed bwrap.
                self.assertEqual(command[:2], ["bash", str(ROOT / "scripts/browser-runtime.sh")])
                report["suites"][0]["specs"][0]["tests"][0]["results"] = [{"status": "passed"}]
                executed.append(command)
            Path(env["PLAYWRIGHT_JSON_OUTPUT_FILE"]).write_text(json.dumps(report))

        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "fixture.env"
            config.write_text("")
            stdout = io.StringIO()
            with patch.object(self.runtime, "run_command", side_effect=run), contextlib.redirect_stdout(stdout):
                code = self.runtime.checks(arguments(suite="e2e", case=["RT-API-999"]),
                                           {"TESTER_ENV_FILE": str(config)})
        self.assertEqual(code, 0)
        self.assertEqual(len(executed), 1)
        self.assertEqual(json.loads(stdout.getvalue())["summary"]["passed"], 1)

    def test_upgrade_copies_private_config_without_overwriting_target(self):
        with tempfile.TemporaryDirectory() as folder:
            current, target = [Path(folder) / name for name in ("old", "new")]
            current.mkdir()
            target.mkdir()
            (current / "runtime.json").write_text('{"TESTER_CONTROL_PORT":"1"}')
            (current / "projects.json").write_text('{"projects":{}}')
            (target / "runtime.json").write_text('{"TESTER_CONTROL_PORT":"2"}')
            for _ in range(2):
                subprocess.run(["bash", str(ROOT / "scripts/upgrade.sh"), "copy-config", str(current), str(target)], check=True)
            self.assertIn('"2"', (target / "runtime.json").read_text())
            for release in (current, target):
                runtime = json.loads((release / "runtime.json").read_text())
                self.assertEqual(runtime["TESTER_CHAT_NODE_BIN"], "/usr/local/bin/node")
            self.assertEqual((current / "projects.json").read_bytes(), (target / "projects.json").read_bytes())
            self.assertEqual((target / "projects.json").stat().st_mode & 0o777, 0o600)

    def test_upgrade_preserves_explicit_chat_node_binary(self):
        with tempfile.TemporaryDirectory() as folder:
            current, target = [Path(folder) / name for name in ("old", "new")]
            current.mkdir()
            target.mkdir()
            for release, binary in ((current, "/opt/node22/bin/node"), (target, "/srv/node22/bin/node")):
                (release / "runtime.json").write_text(json.dumps({"TESTER_CHAT_NODE_BIN": binary}))

            for _ in range(2):
                subprocess.run(["bash", str(ROOT / "scripts/upgrade.sh"), "copy-config", str(current), str(target)], check=True)

            self.assertEqual(json.loads((current / "runtime.json").read_text())["TESTER_CHAT_NODE_BIN"], "/opt/node22/bin/node")
            self.assertEqual(json.loads((target / "runtime.json").read_text())["TESTER_CHAT_NODE_BIN"], "/srv/node22/bin/node")

if __name__ == "__main__":
    unittest.main()
