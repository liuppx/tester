import argparse
import base64
import contextlib
import json
import importlib.util
import io
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest import mock


ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))


def load_manager():
    path = ROOT / "scripts/local-source-services.py"
    spec = importlib.util.spec_from_file_location("tester_local_source_services", path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class LocalSourceModeTests(unittest.TestCase):
    def test_warehouse_preview_uses_static_build_and_batch_proxy(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "warehouse" / ("a" * 40)
            web = repo / "web"
            web.mkdir(parents=True)
            config = web / "vite.config.ts"
            config.write_text("proxy: { '/api': 'http://localhost:6065', '/dav': 'http://localhost:6065' }")
            ports = {**manager.DEFAULT_PORTS, "WAREHOUSE_BASE_URL": 15125, "WAREHOUSE_WEBDAV_URL": 16065}
            manager.overlay_runtime_configuration("warehouse", repo, repo, ports, {})
            cwd, command, env = manager.command_for("warehouse-web", {"warehouse": repo}, ports)
            self.assertEqual(config.read_text().count("127.0.0.1:16065"), 2)
            self.assertEqual(cwd, web)
            self.assertEqual(command, ["npm", "run", "preview", "--", "--host", "127.0.0.1",
                                       "--port", "15125", "--strictPort"])
            self.assertEqual(env["VITE_API_BASE"], "")

    def test_preview_cache_binds_build_inputs_and_never_reuses_failed_output(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            web = Path(folder)
            (web / "dist").mkdir()
            index = web / "dist/index.html"
            def build(command, **kwargs):
                self.assertEqual(command, ["npm", "run", "build"])
                index.write_text("built")
                return subprocess.CompletedProcess(command, 0)

            def preview(sha="a", endpoint=""):
                manager.build_preview_web(web, sha, {"VITE_API_BASE": endpoint}, web / "build.log")

            with mock.patch.object(manager.subprocess, "run", side_effect=build) as run:
                preview()
                preview()
                self.assertEqual(run.call_count, 1)
                (web / "package-lock.json").write_text("changed")
                preview()
                (web / "vite.config.ts").write_text("changed")
                preview()
                preview("b")
                preview("b", "/test")
                index.unlink()
                preview("b", "/test")
                self.assertEqual(run.call_count, 6)
                run.side_effect = None
                for code in (1, 0):
                    run.return_value = subprocess.CompletedProcess([], code)
                    with self.assertRaisesRegex(RuntimeError, "dist/index.html"):
                        preview()
                    self.assertFalse((web / ".tester-build").exists())

    def test_orchestrator_build_migrate_and_serve_share_the_locked_rust_binary(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as directory:
            repo = Path(directory)
            env = {"PATH": "/bin", "HUB_DATABASE_URL": "postgresql://temporary@127.0.0.1/test"}
            cwd, command, extra = manager.command_for(
                "orchestrator-api", {"orchestrator": repo}, {"ORCHESTRATOR_API_URL": 13900},
            )
            self.assertEqual(cwd, repo / "backend")
            self.assertEqual(extra["HUB_BIND_ADDR"], "127.0.0.1:13900")
            self.assertEqual(command, ["target/debug/orchestrator", "serve"])
            with mock.patch.object(manager.shutil, "which", return_value="/bin/cargo"), \
                    mock.patch.object(manager.subprocess, "run") as run:
                manager.prepare_dependencies("orchestrator", repo, ["orchestrator-api"], repo, env, repo)
                manager.orchestrator_step(cwd, env, repo, "migrate")
            build, migrate = run.call_args_list
            self.assertEqual(build.args[0], ["cargo", "build", "--locked", "--bin", "orchestrator", "--target-dir", "target"])
            self.assertEqual(migrate.args[0], [command[0], "migrate"])
            self.assertEqual(migrate.kwargs["env"]["HUB_DATABASE_URL"], env["HUB_DATABASE_URL"])
            self.assertEqual(build.kwargs["cwd"], migrate.kwargs["cwd"])

    def test_orchestrator_database_is_isolated_and_credentials_stay_off_argv(self):
        manager = load_manager()
        name = "tester_orchestrator_e2e_0123456789abcdef"
        with mock.patch.object(manager.subprocess, "run", return_value=mock.Mock(returncode=0)) as run:
            url = manager.urlparse(manager.create_orchestrator_database(name, 15432))
            self.assertEqual((url.scheme, url.hostname, url.port, url.username, url.path),
                             ("postgresql", "127.0.0.1", 15432, name, "/" + name))
            self.assertTrue(url.password)
            self.assertNotIn(url.password, str(run.call_args_list[0].args))
            self.assertIn(url.password, run.call_args_list[0].kwargs["input"])
            manager.drop_orchestrator_database(name)
            self.assertIn(f"DROP DATABASE IF EXISTS {name}", run.call_args.kwargs["input"])
            self.assertIn(f"DROP ROLE IF EXISTS {name}", run.call_args.kwargs["input"])
            for operation in (lambda: manager.create_orchestrator_database("postgres", 5432),
                              lambda: manager.drop_orchestrator_database("postgres")):
                with self.assertRaises(RuntimeError):
                    operation()
            self.assertEqual(run.call_count, 3)

    def test_orchestrator_cleans_role_on_database_creation_failure(self):
        manager = load_manager()
        name = "tester_orchestrator_e2e_0123456789abcdef"
        with mock.patch.object(manager, "orchestrator_fixture_sql", side_effect=[None, RuntimeError(), None]) as sql:
            with self.assertRaises(RuntimeError):
                manager.create_orchestrator_database(name, 5432)
            sql.assert_called_with(f"DROP ROLE IF EXISTS {name};")

    def test_orchestrator_readiness_rejects_json_fallback_or_missing_migrations(self):
        manager = load_manager()
        url = "http://127.0.0.1:13900"
        for data in ({"ok": True, "storage": "json"}, {"ok": True, "storage": "database"}):
            with mock.patch.object(manager, "urlopen", return_value=io.BytesIO(json.dumps(data).encode())):
                with self.assertRaises(RuntimeError):
                    manager.check_orchestrator_ready(url)
        with mock.patch.object(manager, "urlopen", return_value=io.BytesIO(
                b'{"ok":true,"storage":"database","schema_version":"0012_machine_enrollment"}')) as get:
            manager.check_orchestrator_ready(url)
            get.assert_called_once_with(url + "/api/v1/public/ready", timeout=10)

    def test_social_source_stack_uses_warehouse_s3_instead_of_minio(self):
        config = json.loads((ROOT / "local-test-dependencies.json").read_text(encoding="utf-8"))
        social = config["projects"]["social"]
        self.assertIn("warehouse", social["repositories"])
        self.assertIn("warehouse-api", social["services"])
        self.assertNotIn("minio", social["services"])
        self.assertNotIn("minio", config["services"])

    def test_social_warehouse_credential_is_scoped_and_uses_local_endpoints(self):
        manager = load_manager()
        responses = [
            io.BytesIO(b'{"data":{"token":"fixture-session"}}'),
            io.BytesIO(b'{"accessKeyId":"AK1234567890","secret":"' + b's' * 43 + b'"}'),
        ]
        with mock.patch.object(manager, "urlopen", side_effect=[
            contextlib.nullcontext(responses[0]), contextlib.nullcontext(responses[1]),
        ]) as opened:
            access_key, secret_key = manager.create_warehouse_s3_credential(
                "http://127.0.0.1:6065", "tester-social", "ephemeral-password",
                "/services/social/attachments",
            )

        self.assertEqual(access_key, "AK1234567890")
        self.assertEqual(secret_key, "s" * 43)
        self.assertEqual(opened.call_count, 2)
        login_request, credential_request = (call.args[0] for call in opened.call_args_list)
        self.assertTrue(login_request.full_url.endswith("/api/v1/public/auth/password/login"))
        self.assertEqual(json.loads(login_request.data), {
            "username": "tester-social", "password": "ephemeral-password",
        })
        self.assertEqual(credential_request.get_header("Authorization"), "Bearer fixture-session")
        self.assertEqual(json.loads(credential_request.data)["rootPath"], "/services/social/attachments")

    def test_social_warehouse_credential_rejects_remote_or_unscoped_configuration(self):
        manager = load_manager()
        with mock.patch.object(manager, "urlopen") as opened:
            with self.assertRaises(RuntimeError):
                manager.create_warehouse_s3_credential(
                    "https://warehouse.example.org", "tester-social", "fixture",
                    "/services/social/attachments",
                )
            with self.assertRaises(RuntimeError):
                manager.create_warehouse_s3_credential(
                    "http://127.0.0.1:6065", "tester-social", "fixture", "/services",
                )
        opened.assert_not_called()

    def test_social_warehouse_environment_uses_the_product_public_api_setting(self):
        manager = load_manager()
        env = manager.social_warehouse_environment(
            "http://127.0.0.1:6066", "http://127.0.0.1:18888", "AKfixture", "fixture-secret",
        )
        self.assertEqual(env["SOCIAL_WAREHOUSE_ENDPOINT"], "http://127.0.0.1:6066")
        self.assertEqual(env["SOCIAL_WAREHOUSE_BUCKET"], "services")
        self.assertEqual(env["SOCIAL_WAREHOUSE_PREFIX"], "social/attachments")
        self.assertEqual(env["SOCIAL_PUBLIC_API_URL"], "http://127.0.0.1:18888")
        self.assertNotIn("SOCIAL_WAREHOUSE_PUBLIC_API_URL", env)
        with self.assertRaises(RuntimeError):
            manager.social_warehouse_environment(
                "https://s3.example.org", "http://127.0.0.1:18888", "AKfixture", "fixture-secret",
            )

    def test_project_grants_the_registered_member_without_a_password_argument(self):
        manager = load_manager()
        fixture = {"PROJECT_TEST_MEMBER_EMAIL": "fixture@example.test", "PROJECT_TEST_MEMBER_PASSWORD": "fixture-value"}
        with mock.patch.object(manager, "urlopen") as opened, mock.patch.object(manager.subprocess, "run") as run:
            opened.return_value.__enter__.return_value.read.return_value = b'{"ret":1,"data":{"userid":42}}'
            manager.grant_project_test_role(ROOT, {}, "http://127.0.0.1:2222", fixture)
            self.assertEqual(json.loads(opened.call_args.args[0].data)["type"], "reg")
            self.assertEqual(run.call_args.args[0], ["./cmd", "ensure-admin", "--userid=42"])

    def test_project_fails_closed_if_registration_fails_or_target_is_not_local(self):
        manager = load_manager()
        fixture = {"PROJECT_TEST_MEMBER_EMAIL": "fixture@example.test", "PROJECT_TEST_MEMBER_PASSWORD": "fixture-value"}
        with mock.patch.object(manager, "urlopen") as opened, mock.patch.object(manager.subprocess, "run") as run:
            with self.assertRaises(RuntimeError):
                manager.grant_project_test_role(ROOT, {}, "https://project.example.org", fixture)
            opened.assert_not_called()
            opened.return_value.__enter__.return_value.read.return_value = b'{"ret":0}'
            with self.assertRaises(RuntimeError):
                manager.grant_project_test_role(ROOT, {}, "http://127.0.0.1:2222", fixture)
            run.assert_not_called()

    def test_project_source_dependency_includes_real_ai_fixture(self):
        manifest = json.loads((ROOT / "local-test-dependencies.json").read_text(encoding="utf-8"))
        self.assertIn("project-ai", manifest["projects"]["project"]["services"])
        self.assertEqual(manifest["services"]["project-ai"]["kind"], "fixture")
        self.assertEqual(manifest["services"]["project-ai"]["image"], "dootask/ai:0.5.4")

    def test_project_uses_a_new_warehouse_s3_prefix_and_scoped_credential(self):
        manager = load_manager()
        config = json.loads((ROOT / "local-test-dependencies.json").read_text(encoding="utf-8"))
        self.assertIn("warehouse-admin", config["projects"]["project"]["services"])
        prefix = "project/e2e-" + "a" * 16
        response = {"accessKeyId": "AK1234567890", "secret": "s" * 43, "rootPath": "/services/" + prefix}
        with mock.patch.object(manager.secrets, "token_hex", return_value="a" * 16), \
             mock.patch.object(manager, "urlopen", side_effect=[
                 io.BytesIO(b'{"data":{"token":"fixture-session"}}'),
                 io.BytesIO(json.dumps(response).encode()),
             ]) as opened:
            env = manager.project_warehouse_environment(
                "http://127.0.0.1:16065", "http://127.0.0.1:16066", "project", "password",
            )
        self.assertEqual(env["S3_PREFIX"], prefix)
        self.assertEqual(env["FILE_STORAGE_DISK"], "s3")
        self.assertEqual(env["S3_ENDPOINT"], "http://127.0.0.1:16066")
        self.assertEqual(env["S3_BUCKET"], "services")
        self.assertEqual(env["S3_PATH_STYLE"], "true")
        self.assertEqual(env["S3_URL"], "")
        self.assertEqual(env["S3_ACCESS_KEY_ID"], response["accessKeyId"])
        self.assertEqual(env["S3_SECRET_ACCESS_KEY"], response["secret"])
        req = opened.call_args.args[0]
        self.assertEqual(req.full_url, "http://127.0.0.1:16065/api/v1/public/s3/credentials/create")
        self.assertEqual(json.loads(req.data)["rootPath"], "/services/" + env["S3_PREFIX"])
        self.assertEqual(req.get_header("Authorization"), "Bearer fixture-session")

    def test_project_disallows_remote_warehouse_and_unexpected_credential_scope(self):
        manager = load_manager()
        with mock.patch.object(manager, "urlopen") as opened:
            for endpoint in ("https://s3.example.org", "http://user@localhost:6066", "http://localhost:6066/x"):
                with self.assertRaises(RuntimeError):
                    manager.project_warehouse_environment("http://127.0.0.1:16065", endpoint, "user", "password")
            with self.assertRaises(RuntimeError):
                manager.create_warehouse_s3_credential("http://127.0.0.1:16065", "user", "password", "/services/project")
            opened.assert_not_called()
        with mock.patch.object(manager, "urlopen", side_effect=[
            io.BytesIO(b'{"data":{"token":"fixture-session"}}'),
            io.BytesIO(b'{"rootPath":"/services"}'),
        ]):
            with self.assertRaisesRegex(RuntimeError, "scope"):
                manager.project_warehouse_environment(
                    "http://127.0.0.1:16065", "http://127.0.0.1:16066", "user", "password",
                )

    def test_project_warehouse_probe_only_runs_inside_the_disposable_prefix(self):
        manager = load_manager()
        with mock.patch.object(manager, "create_warehouse_s3_credential", return_value=("AKfixture", "fixture-secret")):
            env = manager.project_warehouse_environment("http://localhost:16065", "http://127.0.0.1:16066", "user", "pw")
        repo = ROOT / "test-project"
        with mock.patch.object(manager.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)) as run:
            for name, value in (
                ("S3_ENDPOINT", "https://s3.example.org"), ("S3_ENDPOINT", "http://localhost:99999"),
                ("S3_PREFIX", "project"), ("S3_PREFIX", env["S3_PREFIX"] + "/../"),
                ("S3_BUCKET", "private"), ("S3_PATH_STYLE", "false"), ("FILE_STORAGE_DISK", "local"),
                ("S3_ACCESS_KEY_ID", ""), ("S3_SECRET_ACCESS_KEY", ""),
            ):
                with self.subTest(setting=name, value=value), self.assertRaises(RuntimeError):
                    manager.verify_project_warehouse(repo, {**env, name: value})
            run.assert_not_called()
            manager.verify_project_warehouse(repo, env)
        run.assert_called_once()
        command = run.call_args.args[0]
        options = run.call_args.kwargs
        self.assertEqual(command[:3], ["./cmd", "php", "-r"])
        self.assertEqual(options["cwd"], repo)
        self.assertEqual(options["env"], env)
        self.assertEqual(options["stdout"], subprocess.DEVNULL)
        self.assertEqual(options["stderr"], subprocess.DEVNULL)
        for key in ("S3_ACCESS_KEY_ID", "S3_SECRET_ACCESS_KEY"):
            self.assertNotIn(env[key], command[-1])
        for method in ("putContent", "size", "getContent", "listFiles", "delete", "exists"):
            self.assertIn("Storage::" + method + "(", command[-1])

    def test_project_warehouse_probe_hides_storage_errors_and_timeouts(self):
        manager = load_manager()
        with mock.patch.object(manager, "create_warehouse_s3_credential", return_value=("AKfixture", "fixture-secret")):
            env = manager.project_warehouse_environment("http://localhost:16065", "http://127.0.0.1:16066", "user", "pw")
        for result in (
            subprocess.CompletedProcess([], 1, stderr=b"fixture-secret"),
            subprocess.TimeoutExpired(["fixture-secret"], 60), OSError("fixture-secret"),
        ):
            with self.subTest(result=type(result).__name__), mock.patch.object(manager.subprocess, "run", side_effect=[result]):
                with self.assertRaisesRegex(RuntimeError, "Project Warehouse S3 check") as error:
                    manager.verify_project_warehouse(ROOT, env)
                self.assertNotIn("fixture-secret", str(error.exception))

    def test_office_uses_the_isolated_project_callback_port_and_original_secret(self):
        manager = load_manager()
        project = "http://127.0.0.1:12222"
        self.assertEqual(manager.project_office_environment(project, {}), {})
        settings = {"PROJECT_ONLYOFFICE_E2E": "1"}
        env = manager.project_office_environment(project, settings)
        self.assertEqual(env["OFFICE_INTERNAL_API_BASE"], "http://host.docker.internal:12222/api")
        self.assertEqual(env["OFFICE_INTERNAL_DOCUMENT_BASE"], "http://127.0.0.1:18088")
        self.assertNotIn("OFFICE_JWT_SECRET", env)
        settings["PROJECT_ONLYOFFICE_URL"] = "http://127.0.0.1:18089/"
        self.assertEqual(manager.project_office_environment(project, settings)["OFFICE_PUBLIC_API_URL"],
                         "http://127.0.0.1:18089/web-apps/apps/api/documents/api.js")
        settings["PROJECT_ONLYOFFICE_URL"] = "https://office.example.test"
        with self.assertRaises(RuntimeError):
            manager.project_office_environment(project, settings)

    def test_local_warehouse_s3_is_a_separate_opt_in_service_port(self):
        import local_test_readiness as readiness

        config = json.loads((ROOT / "local-test-dependencies.json").read_text(encoding="utf-8"))
        config["projects"]["project"].update({"repositories": [], "services": ["warehouse-admin"]})
        env = {"WAREHOUSE_ADMIN_URL": "http://127.0.0.1:6066"}
        with mock.patch.object(readiness, "tcp_ready", return_value=False) as ready:
            result = readiness.plan(config, ROOT, ["project"], env, True, 10000, True)
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["services"][0]["name"], "warehouse-admin")
        self.assertEqual(result["services"][0]["detail"], "isolated local port is available")
        ready.assert_called_once_with("127.0.0.1", 16066)

    def test_office_is_a_real_opt_in_loopback_dependency(self):
        import local_test_readiness as readiness

        config = json.loads((ROOT / "local-test-dependencies.json").read_text(encoding="utf-8"))
        config["projects"]["project"].update({"repositories": [], "services": []})
        env = {"PROJECT_ONLYOFFICE_E2E": "1", "PROJECT_ONLYOFFICE_URL": "http://127.0.0.1:18089"}
        with mock.patch.object(readiness, "tcp_ready", return_value=True) as ready:
            def plan(settings):
                return readiness.plan(config, ROOT, ["project"], settings, True, 10000, True)

            self.assertEqual(plan({})["services"], [])
            self.assertEqual(plan(env)["status"], "ready")
            ready.assert_called_once_with("127.0.0.1", 18089)
            env["PROJECT_ONLYOFFICE_URL"] = "https://office.example.test"
            self.assertEqual(plan(env)["status"], "blocked")
            self.assertEqual(ready.call_count, 1)

    def test_office_preflight_honors_explicit_environment_like_playwright(self):
        import local_test_readiness as readiness

        env = {"PROJECT_ONLYOFFICE_E2E": "1", "PROJECT_ONLYOFFICE_URL": "http://127.0.0.1:18089"}
        with mock.patch.dict(os.environ, env), mock.patch.object(sys, "argv", ["readiness", "project", "--json"]), \
             mock.patch.object(readiness, "read_env", return_value={"PROJECT_ONLYOFFICE_E2E": "0"}), \
             mock.patch.object(readiness, "plan", return_value={"status": "ready"}) as run, \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(readiness.main(), 0)
            self.assertEqual(run.call_args.args[3], env)

    def test_local_source_readiness_does_not_require_a_fixed_ai_fixture_port(self):
        from local_test_readiness import plan
        import local_test_readiness as readiness

        config = {
            "projects": {"project": {"repositories": ["project"], "services": ["project-ai"]}},
            "services": {"project-ai": {"kind": "fixture", "image": "dootask/ai:0.5.4"}},
        }
        with mock.patch.object(readiness, "repository_status", return_value={"status": "ready"}), \
             mock.patch.object(readiness, "tcp_ready") as ready:
            result = plan(config, Path("/source"), ["project"], {}, True, 10000, True)
        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["services"][0]["name"], "project-ai")
        ready.assert_not_called()

    def test_manager_delegates_project_fixture_cleanup_to_its_ownership_checks(self):
        manager = load_manager()
        item = {"name": "project-ai-container", "resource": "tester-project-ai-1234abcd-service"}
        with mock.patch.object(manager.project_ai_fixture, "stop_resource", return_value=True) as stop, \
             mock.patch.object(manager.subprocess, "run") as run:
            manager.stop_item(item)
        stop.assert_called_once_with(item)
        run.assert_not_called()

    def test_full_run_selection_uses_validated_configured_projects(self):
        from local_test_readiness import select_projects

        config = {"full_run_projects": ["node", "wallet"], "projects": {"node": {}, "wallet": {}}}
        with mock.patch.dict(os.environ, {"TESTER_FULL_PROJECTS": " wallet, node,wallet "}):
            self.assertEqual(select_projects(config, "all"), ["wallet", "node"])
            self.assertEqual(select_projects(config, "node"), ["node"])
        with mock.patch.dict(os.environ, {"TESTER_FULL_PROJECTS": "node,missing"}):
            with self.assertRaises(ValueError):
                select_projects(config, "all")
        with mock.patch.dict(os.environ, {"TESTER_FULL_PROJECTS": ""}):
            self.assertEqual(select_projects(config, "all"), ["node", "wallet"])

    def test_chat_source_server_uses_the_isolated_port_directly(self):
        manager = load_manager()
        source = {"chat": Path("/source/chat")}
        with mock.patch.dict(os.environ, {"CHAT_ENABLE_TOOLS": "0", "TESTER_CHAT_NODE_BIN": ""}):
            cwd, command, extra_env = manager.command_for(
                "chat-web", source, {"CHAT_BASE_URL": 13020}
            )

        self.assertEqual(cwd, Path("/source/chat"))
        self.assertEqual(command[:4], ["node", "node_modules/next/dist/bin/next", "dev", "--webpack"])
        self.assertEqual(command[-2:], ["--port", "13020"])
        self.assertEqual(extra_env, {"PORT": "13020", "ENABLE_TOOLS": "0"})

    def test_chat_source_server_uses_configured_compatible_node_binary(self):
        manager = load_manager()
        source = {"chat": Path("/source/chat")}
        with mock.patch.dict(os.environ, {"TESTER_CHAT_NODE_BIN": "/usr/local/bin/node"}):
            _, command, _ = manager.command_for(
                "chat-web", source, {"CHAT_BASE_URL": 13020}
            )

        self.assertEqual(command[:3], ["/usr/local/bin/node", "node_modules/next/dist/bin/next", "dev"])

    def test_runtime_template_pins_chat_to_the_compatible_node_binary(self):
        template = json.loads((ROOT / "runtime.json.template").read_text(encoding="utf-8"))

        self.assertEqual(template["TESTER_CHAT_NODE_BIN"], "/usr/local/bin/node")

    def test_repository_readiness_prefers_community_upstream_main(self):
        path = ROOT / "scripts/local_test_readiness.py"
        spec = importlib.util.spec_from_file_location("tester_local_test_readiness", path)
        readiness = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(readiness)
        remote_head = "a" * 40
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "warehouse"
            repo.mkdir()
            completed = subprocess.CompletedProcess(
                args=[], returncode=0, stdout=f"{remote_head}\trefs/heads/main\n", stderr=""
            )
            with mock.patch.object(readiness, "run_git", side_effect=[".git", "origin\nupstream"]), \
                 mock.patch.object(readiness.subprocess, "run", return_value=completed) as run:
                result = readiness.repository_status("warehouse", repo)

        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["remote"], "upstream")
        self.assertEqual(result["main_commit"], remote_head[:12])
        self.assertIn("upstream/main", result["detail"])
        self.assertEqual(run.call_args.args[0][4], "upstream")

    def test_repository_readiness_falls_back_to_origin_without_upstream(self):
        path = ROOT / "scripts/local_test_readiness.py"
        spec = importlib.util.spec_from_file_location("tester_local_test_readiness", path)
        readiness = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(readiness)
        remote_head = "b" * 40
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "warehouse"
            repo.mkdir()
            completed = subprocess.CompletedProcess(
                args=[], returncode=0, stdout=f"{remote_head}\trefs/heads/main\n", stderr=""
            )
            with mock.patch.object(readiness, "run_git", side_effect=[".git", "origin"]), \
                 mock.patch.object(readiness.subprocess, "run", return_value=completed) as run:
                result = readiness.repository_status("warehouse", repo)

        self.assertEqual(result["remote"], "origin")
        self.assertIn("origin/main", result["detail"])
        self.assertEqual(run.call_args.args[0][4], "origin")

    def test_repository_readiness_uses_explicit_source_remote(self):
        path = ROOT / "scripts/local_test_readiness.py"
        spec = importlib.util.spec_from_file_location("tester_local_test_readiness_explicit_remote", path)
        readiness = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(readiness)
        remote_head = "c" * 40
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "chat"
            repo.mkdir()
            completed = subprocess.CompletedProcess(
                args=[], returncode=0, stdout=f"{remote_head}\trefs/heads/main\n", stderr=""
            )
            with mock.patch.object(readiness, "run_git", side_effect=[".git", "origin\nupstream"]), \
                 mock.patch.object(readiness.subprocess, "run", return_value=completed) as run:
                result = readiness.repository_status("chat", repo, "origin")

        self.assertEqual(result["status"], "ready")
        self.assertEqual(result["remote"], "origin")
        self.assertEqual(run.call_args.args[0][4], "origin")

    def test_repository_readiness_accepts_project_remote_override_from_environment(self):
        path = ROOT / "scripts/local_test_readiness.py"
        spec = importlib.util.spec_from_file_location("tester_local_test_readiness_project_remote", path)
        readiness = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(readiness)
        remote_head = "d" * 40
        config = {
            "full_run_projects": ["chat"],
            "projects": {"chat": {"repositories": ["chat"], "services": []}},
            "services": {},
        }
        completed = subprocess.CompletedProcess(
            args=[], returncode=0, stdout=f"{remote_head}\trefs/heads/main\n", stderr=""
        )
        with tempfile.TemporaryDirectory() as folder, \
             mock.patch.object(readiness, "run_git", side_effect=[".git", "origin\nupstream"]), \
             mock.patch.object(readiness.subprocess, "run", return_value=completed) as run, \
             mock.patch.object(readiness, "tcp_ready", return_value=False):
            (Path(folder) / "chat").mkdir()
            result = readiness.plan(
                config,
                Path(folder),
                ["chat"],
                {"TESTER_SOURCE_REMOTE_CHAT": "origin"},
                False,
                0,
            )

        self.assertEqual(result["repositories"][0]["remote"], "origin")
        self.assertEqual(run.call_args.args[0][4], "origin")

    def test_source_manager_uses_explicit_source_remote(self):
        manager = load_manager()
        with mock.patch.object(manager, "git", return_value="origin\nupstream"), \
             mock.patch.dict(os.environ, {"TESTER_SOURCE_REMOTE": "origin"}):
            self.assertEqual(manager.main_remote(Path("/source/chat")), "origin")

    def test_project_source_remote_overrides_global_source_remote(self):
        manager = load_manager()
        with mock.patch.object(manager, "git", return_value="origin\nupstream\ncandidate"), \
             mock.patch.dict(os.environ, {
                 "TESTER_SOURCE_REMOTE": "upstream",
                 "TESTER_SOURCE_REMOTE_CHAT": "candidate",
             }):
            self.assertEqual(manager.main_remote(Path("/source/chat")), "candidate")

    def test_local_source_readiness_requires_middleware_and_free_product_ports(self):
        path = ROOT / "scripts/local_test_readiness.py"
        spec = importlib.util.spec_from_file_location("tester_local_test_readiness", path)
        readiness = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(readiness)
        config = {
            "projects": {"node": {"repositories": ["node"], "services": ["postgresql", "node-api"]}},
            "services": {
                "postgresql": {"port": 5432, "kind": "middleware"},
                "node-api": {"url_key": "NODE_API_URL", "default_port": 8100},
            },
        }
        source_root = Path("/source")
        env = {"NODE_API_URL": "http://localhost:8100"}
        with mock.patch.object(readiness, "repository_status", return_value={"name": "node", "status": "ready"}), \
             mock.patch.object(readiness, "tcp_ready", side_effect=lambda host, port: port == 5432):
            result = readiness.plan(config, source_root, ["node"], env, True, 10000, True)

        self.assertEqual(result["status"], "ready")
        self.assertEqual(
            {service["name"]: service["status"] for service in result["services"]},
            {"postgresql": "ready", "node-api": "ready"},
        )

    def test_local_source_readiness_blocks_busy_isolated_product_port(self):
        path = ROOT / "scripts/local_test_readiness.py"
        spec = importlib.util.spec_from_file_location("tester_local_test_readiness", path)
        readiness = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(readiness)
        config = {
            "projects": {"node": {"repositories": ["node"], "services": ["postgresql", "node-api"]}},
            "services": {
                "postgresql": {"port": 5432, "kind": "middleware"},
                "node-api": {"url_key": "NODE_API_URL", "default_port": 8100},
            },
        }
        source_root = Path("/source")
        env = {"NODE_API_URL": "http://localhost:8100"}
        with mock.patch.object(readiness, "repository_status", return_value={"name": "node", "status": "ready"}), \
             mock.patch.object(readiness, "tcp_ready", return_value=True):
            result = readiness.plan(config, source_root, ["node"], env, True, 10000, True)

        self.assertEqual(result["status"], "blocked")
        node_api = next(service for service in result["services"] if service["name"] == "node-api")
        self.assertIn("already in use", node_api["detail"])

    def test_dependency_manifest_covers_safe_full_projects(self):
        manifest = json.loads((ROOT / "local-test-dependencies.json").read_text())
        self.assertEqual(len(manifest["full_run_projects"]), 11)
        for project in manifest["full_run_projects"]:
            self.assertIn(project, manifest["projects"])
            self.assertTrue(manifest["projects"][project]["repositories"])

    def test_source_start_rejects_shared_product_ports_before_fetch(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            env_file = Path(folder) / ".env.local"
            env_file.write_text(
                "WAREHOUSE_BASE_URL=http://localhost:5173\n"
                "KNOWLEDGE_BASE_URL=http://localhost:5173\n",
                encoding="utf-8",
            )
            args = argparse.Namespace(project="all", env_file=env_file, config=manager.DEFAULT_CONFIG)
            with mock.patch.dict(os.environ, {"TESTER_FULL_PROJECTS": "warehouse,knowledge", "TESTER_LOCAL_PORT_OFFSET": "10000"}), \
                 mock.patch.object(manager, "tcp_ready", side_effect=lambda host, port: port == 5432):
                with self.assertRaisesRegex(RuntimeError, r"local port 15173 is configured for both warehouse-web and knowledge-web"):
                    manager.start(args)

    def test_product_dependency_closures_include_cross_product_services(self):
        manifest = json.loads((ROOT / "local-test-dependencies.json").read_text())
        self.assertIn("router", manifest["projects"]["chat"]["repositories"])
        self.assertIn("warehouse", manifest["projects"]["chat"]["repositories"])
        self.assertIn("warehouse-api", manifest["projects"]["project"]["services"])
        self.assertIn("node-api", manifest["projects"]["wallet"]["services"])
        self.assertNotIn("warehouse-admin", manifest["projects"]["wallet"]["services"])
        self.assertIn("node-web", manifest["projects"]["router"]["services"])

    def test_local_manager_and_readiness_have_help(self):
        for script in ("scripts/local-source-services.py", "scripts/local_test_readiness.py"):
            result = subprocess.run([sys.executable, str(ROOT / script), "--help"], capture_output=True, text=True)
            self.assertEqual(result.returncode, 0, result.stderr)
        result = subprocess.run(["bash", "-n", str(ROOT / "scripts/run-full-on-test-machine.sh")], capture_output=True, text=True)
        self.assertEqual(result.returncode, 0, result.stderr)

    def test_local_manager_uses_domestic_package_mirrors(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            env = manager.service_env({})
            manager.configure_maven_mirror(Path(folder), env)
            self.assertEqual(env["NPM_CONFIG_REGISTRY"], "https://registry.npmmirror.com")
            self.assertEqual(env["GOPROXY"], "https://goproxy.cn,direct")
            self.assertIn("pypi.tuna.tsinghua.edu.cn", env["UV_INDEX_URL"])
            self.assertIn("aliyun-public", Path(env["MAVEN_ARGS"].split(" ", 1)[1]).read_text())

    def test_local_service_environment_preserves_private_product_settings(self):
        manager = load_manager()
        env_file_values = {
            "ROUTER_PERSONAL_UPSTREAM_BASE_URL": "https://provider.example/v1",
            "ROUTER_PERSONAL_UPSTREAM_KEY": "private-key",
            "OPENAI_API_KEY": "private-openai-key",
            "ROUTER_BASE_URL": "http://127.0.0.1:3011",
        }
        generated = {"ROUTER_BASE_URL": "http://127.0.0.1:13011"}
        service_env = manager.service_env({**env_file_values, **generated})

        self.assertEqual(service_env["ROUTER_PERSONAL_UPSTREAM_BASE_URL"], "https://provider.example/v1")
        self.assertEqual(service_env["ROUTER_PERSONAL_UPSTREAM_KEY"], "private-key")
        self.assertEqual(service_env["OPENAI_API_KEY"], "private-openai-key")
        self.assertEqual(service_env["ROUTER_BASE_URL"], "http://127.0.0.1:13011")

    def test_unlocked_npm_dependencies_use_legacy_peer_resolution(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "node"
            repo.mkdir()
            (repo / "package.json").write_text('{"name":"node-test"}\n')
            with mock.patch.object(manager.subprocess, "run") as run:
                manager.ensure_npm_dependencies("node", repo, repo, Path(folder) / "runtime", {}, Path(folder) / "logs")
            self.assertEqual(run.call_args.kwargs["env"]["NPM_CONFIG_LEGACY_PEER_DEPS"], "true")
            self.assertIn("--fetch-retries=5", run.call_args.args[0])
            self.assertIn("--fetch-retry-maxtimeout=30000", run.call_args.args[0])

    def test_npm_dependency_install_retries_transient_download_failure(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "chat"
            repo.mkdir()
            (repo / "package.json").write_text('{"name":"chat-test"}\n')
            npm_results = iter([subprocess.CalledProcessError(1, ["npm"]), None])
            def run_command(command, **kwargs):
                if command[:2] == ["git", "config"]:
                    return subprocess.CompletedProcess(command, 1, "", "")
                result = next(npm_results)
                if isinstance(result, BaseException):
                    raise result
                return subprocess.CompletedProcess(command, 0)

            with mock.patch.object(manager.subprocess, "run", side_effect=run_command) as run, \
                 mock.patch.object(manager.time, "sleep") as sleep:
                manager.ensure_npm_dependencies("chat", repo, repo, Path(folder) / "runtime", {}, Path(folder) / "logs")
            npm_calls = [call for call in run.call_args_list if call.args[0][0] == "npm"]
            self.assertEqual(len(npm_calls), 2)
            sleep.assert_called_once_with(1)
            log = (Path(folder) / "logs" / "npm-chat-chat.log").read_text()
            self.assertIn("attempt 1/3", log)
            self.assertIn("retrying in 1s", log)

    def test_npm_dependency_install_reuses_explicit_proxy_for_direct_tarballs(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "chat"
            repo.mkdir()
            (repo / "package.json").write_text('{"name":"chat-test"}\n')
            with mock.patch.object(manager.subprocess, "run") as run:
                manager.ensure_npm_dependencies(
                    "chat", repo, repo, Path(folder) / "runtime",
                    {"TESTER_NPM_PROXY": "socks5h://127.0.0.1:1080"},
                    Path(folder) / "logs",
                )
            self.assertEqual(run.call_args.kwargs["env"]["HTTPS_PROXY"], "socks5h://127.0.0.1:1080")
            self.assertEqual(run.call_args.kwargs["env"]["HTTP_PROXY"], "socks5h://127.0.0.1:1080")
            self.assertEqual(run.call_args.kwargs["env"]["ALL_PROXY"], "socks5h://127.0.0.1:1080")

    def test_source_build_cache_requires_the_actual_service_artifact(self):
        manager = load_manager()
        for project, output in (("node", "dist/server.js"), ("warehouse", "bin/warehouse"),
                                ("router", "build/router"), ("project", "public/manifest.json")):
            with self.subTest(project=project), tempfile.TemporaryDirectory() as folder:
                repo = Path(folder)
                artifact = repo / output
                artifact.parent.mkdir()
                stamps = repo / "stamps"
                with mock.patch.object(manager, "git", return_value="a" * 40), \
                     mock.patch.object(manager.subprocess, "run") as build:
                    build.side_effect = lambda *args, **kwargs: artifact.touch()
                    manager.build_for(project, repo, stamps, {})
                    manager.build_for(project, repo, stamps, {})
                    self.assertEqual(build.call_count, 1)
                    artifact.unlink()
                    build.side_effect = None
                    with self.assertRaisesRegex(RuntimeError, "did not produce"):
                        manager.build_for(project, repo, stamps, {})
                    self.assertEqual(list(stamps.iterdir()), [])
                    build.side_effect = lambda *args, **kwargs: artifact.touch()
                    manager.build_for(project, repo, stamps, {})
                    self.assertEqual(build.call_count, 3)

    def test_go_build_disables_worktree_vcs_stamp_only(self):
        source = (ROOT / "scripts/local-source-services.py").read_text()
        self.assertIn('"router": ["go", "build", "-buildvcs=false"', source)
        self.assertIn('"warehouse": ["go", "build", "-buildvcs=false"', source)

    def test_router_payment_fixtures_use_this_runs_independent_worktrees(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            sources = {name: Path(folder) / name / (revision * 40)
                       for name, revision in (("router", "a"), ("node", "b"))}
            for path in sources.values():
                path.mkdir(parents=True)
            database = "tester_router_e2e_01234567"
            (sources["router"] / "config.yaml").write_text(
                f"database:\n  sql_dsn: postgresql://test:fixture@localhost:5432/{database}\n")
            env = manager.router_fixture_env(sources, database, "http://127.0.0.1:13011")
            self.assertEqual(Path(env["ROUTER_REPO_PATH"]), sources["router"].resolve())
            self.assertEqual(Path(env["NODE_REPO_PATH"]), sources["node"].resolve())
            self.assertEqual(env["ROUTER_GROUP_ROUTE_E2E_DB_NAME"], database)
            self.assertEqual(env["ROUTER_RESPONSES_E2E_DB_NAME"], database)

    def test_router_source_services_use_independent_api_and_worker_modes(self):
        manager = load_manager()
        sources = {"router": Path("/source/router")}
        _, api_command, _ = manager.command_for("router-api", sources, {"ROUTER_BASE_URL": 13011})
        _, worker_command, _ = manager.command_for("router-worker", sources, {})

        self.assertEqual(api_command[1:3], ["--mode", "api"])
        self.assertEqual(worker_command[1:3], ["--mode", "worker"])
        self.assertNotIn("--port", worker_command)

    def test_router_main_e2e_instance_has_a_separate_high_api_budget(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "router.yaml"
            config.write_text(
                "rate_limit:\n"
                "  critical_rate_limit: 20\n"
                "  critical_rate_limit_duration_seconds: 1200\n"
                "  global_api_rate_limit: 480\n"
                "  global_api_rate_limit_duration_seconds: 180\n"
                "  global_web_rate_limit: 240\n"
            )

            manager.configure_router_e2e_rate_limits(config)

            contents = config.read_text()
            self.assertIn("critical_rate_limit: 10000", contents)
            self.assertIn("critical_rate_limit_duration_seconds: 2", contents)
            self.assertIn("global_api_rate_limit: 10000", contents)
            self.assertIn("global_api_rate_limit_duration_seconds: 180", contents)
            self.assertIn("global_web_rate_limit: 240", contents)

    def test_router_admission_instances_use_loopback_and_a_shared_isolated_redis_db(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "router.yaml"
            source.write_text(
                'server:\n  address: "0.0.0.0"\n  port: 3011\n'
                'redis:\n  conn_string: "redis://router:secret@127.0.0.1:6379/0"\n'
                '  master_name: "router-master"\n  password: "secret"\n'
                'rate_limit:\n  model_api_user_rpm: 0\n'
                '  model_api_user_concurrency: 0\n  model_api_token_rpm: 0\n'
                '  model_api_token_concurrency: 0\n  model_api_concurrency_lease_seconds: 120\n'
            )
            logs = root / "logs"
            logs.mkdir()
            started = []
            process = mock.Mock(pid=12345)
            with mock.patch.object(manager.subprocess, "Popen", return_value=process) as popen, \
                 mock.patch.object(manager, "wait_port") as wait_port, \
                 mock.patch.object(manager, "verify_router_listener") as verify_listener:
                url = manager.start_router_admission_instance(
                    "a", root, root, logs, source, {}, started, 13021, 2,
                )

            self.assertEqual(url, "http://127.0.0.1:13021")
            self.assertEqual(started[0]["name"], "router-admission-a")
            self.assertEqual(popen.call_args.args[0][-2:], ["--port", "13021"])
            wait_port.assert_called_once()
            verify_listener.assert_called_once_with(url)
            runtime_config = (root / "configs/router-admission-a.yaml").read_text()
            self.assertIn('address: "127.0.0.1"', runtime_config)
            self.assertIn('conn_string: "redis://router:secret@127.0.0.1:6379/2"', runtime_config)
            self.assertIn("critical_rate_limit: 20", runtime_config)
            self.assertIn("critical_rate_limit_duration_seconds: 2", runtime_config)
            self.assertIn("model_api_user_rpm: 6", runtime_config)
            self.assertIn("model_api_user_concurrency: 2", runtime_config)
            self.assertIn("model_api_user_output_tps: 24", runtime_config)
            self.assertIn("model_api_token_rpm: 2", runtime_config)
            self.assertIn("model_api_token_output_tps: 0", runtime_config)
            self.assertIn("model_api_concurrency_lease_seconds: 6", runtime_config)

    def test_router_peer_uses_api_mode_without_removed_node_role(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "router.yaml"
            source.write_text('server:\n  address: "127.0.0.1"\n  port: 3011\ncache:\n  memory_cache_enabled: false\n')
            logs = root / "logs"
            logs.mkdir()
            started = []
            with mock.patch.object(manager.subprocess, "Popen", return_value=mock.Mock(pid=12346)) as popen, \
                 mock.patch.object(manager, "wait_port"), \
                 mock.patch.object(manager, "verify_router_listener"):
                manager.start_router_peer(root, root, logs, source, {}, started)

            command = popen.call_args.args[0]
            self.assertEqual(command[1:3], ["--mode", "api"])
            runtime_config = (root / "configs/router-peer.yaml").read_text()
            self.assertIn("memory_cache_enabled: true", runtime_config)
            self.assertNotIn("slave", runtime_config)
            self.assertNotIn("node:", runtime_config)

    def test_router_source_dependencies_include_a_dedicated_worker(self):
        manifest = json.loads((ROOT / "local-test-dependencies.json").read_text(encoding="utf-8"))

        self.assertIn("router-worker", manifest["projects"]["router"]["services"])
        self.assertEqual(manifest["services"]["router-worker"]["kind"], "background")

    def test_router_starter_tracks_api_and_worker_processes_independently(self):
        with tempfile.TemporaryDirectory() as folder:
            package = Path(folder)
            (package / "scripts").mkdir()
            (package / "build").mkdir()
            shutil.copy2(ROOT.parent / "router/scripts/starter.sh", package / "scripts/starter.sh")
            executable = package / "build/router"
            executable.write_text("#!/bin/sh\nexec sleep 60\n", encoding="utf-8")
            executable.chmod(0o755)
            environment = dict(os.environ)
            environment.update({"STOP_TIMEOUT_SECONDS": "2", "FORCE_STOP_TIMEOUT_SECONDS": "2"})

            def service(mode, action):
                service_env = {**environment, "ROUTER_MODE": mode}
                return subprocess.run(
                    ["bash", str(package / "scripts/starter.sh"), action],
                    cwd=package, env=service_env, capture_output=True, text=True, check=False,
                )

            try:
                self.assertEqual(service("api", "start").returncode, 0)
                self.assertEqual(service("worker", "start").returncode, 0)
                self.assertTrue((package / "run/router-api.pid").is_file())
                self.assertTrue((package / "run/router-worker.pid").is_file())
            finally:
                service("api", "stop")
                service("worker", "stop")

    def test_service_start_wait_has_migration_headroom(self):
        source = (ROOT / "scripts/local-source-services.py").read_text()
        self.assertIn('TESTER_LOCAL_SERVICE_START_TIMEOUT", "300"', source)

    def test_local_warehouse_fixture_enables_s3_with_ephemeral_master_key(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "warehouse"
            repo.mkdir()
            sources = {"warehouse": repo}
            original = Path(folder) / "source"
            original.mkdir()
            source = original / "config.yaml"
            legacy = ("server:\n  port: 6065\ns3:\n  enabled: false\n  credential_master_key: old\n"
                      "webdav:\n  directory: /data/files\nnode:\n  role: active\n"
                      "database:\n  host: localhost\nintegrations:\n  exchange_master_key: old\n")
            source.write_text(legacy)
            keys = set()
            for batch in ("batch1", "batch2"):
                manager.overlay_runtime_configuration("warehouse", original, repo, manager.DEFAULT_PORTS, {"warehouse": batch})
                config = repo / "config.yaml"
                self.assertEqual(config.stat().st_mode & 0o777, 0o600)
                self.assertEqual(manager.yaml_scalar(config, "s3", "enabled"), "true")
                for section, key in (("s3", "credential_master_key"), ("integrations", "exchange_master_key")):
                    value = manager.yaml_scalar(config, section, key)
                    self.assertEqual(len(base64.b64decode(value, validate=True)), 32)
                    keys.add(value)
            self.assertEqual(len(keys), 4)
            self.assertEqual(source.read_text(), legacy)
            cwd, command, env = manager.command_for("warehouse-api", sources, manager.DEFAULT_PORTS)

        self.assertEqual(cwd, repo)
        self.assertEqual(command[0], "bin/warehouse")
        self.assertEqual(env["WAREHOUSE_S3_ENABLED"], "true")
        self.assertNotIn("WAREHOUSE_S3_CREDENTIAL_MASTER_KEY", env)
        self.assertEqual(env["WEBDAV_NODE_ROLE"], "standalone")
        self.assertEqual(env["WEBDAV_NODE_REPLICA_DIRECTORY"], "")

    def test_warehouse_fixture_replaces_legacy_cluster_settings_in_private_copy(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            original = Path(folder) / "source"
            worktree = Path(folder) / "worktree"
            original.mkdir()
            worktree.mkdir()
            config = original / "config.yaml"
            legacy = ('server:\n  port: 6065\ns3:\n  port: 6066\n'
                      'webdav:\n  directory: /data/files\n'
                      'node:\n  role: "active"\n  replica_directory: /data/replica\n'
                      'replication:\n  enabled: true\n')
            config.write_text(legacy)
            manager.overlay_runtime_configuration(
                "warehouse", original, worktree, manager.DEFAULT_PORTS, {}
            )
            runtime_config = (worktree / "config.yaml").read_text()
            self.assertIn('role: "standalone"', runtime_config)
            self.assertIn('replica_directory: ""', runtime_config)
            self.assertIn('enabled: false', runtime_config)
            self.assertEqual(config.read_text(), legacy)

    def test_project_runtime_overlay_does_not_reuse_shared_composer_vendor(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            original = root / "source"
            worktree = root / "worktree"
            (original / "vendor").mkdir(parents=True)
            worktree.mkdir()
            manager.overlay_runtime_configuration("project", original, worktree, manager.DEFAULT_PORTS, {})

            self.assertFalse((worktree / "vendor").exists())
            self.assertFalse((worktree / "vendor").is_symlink())

    def test_project_composer_dependencies_are_installed_for_the_source_worktree(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            repo = root / "worktree"
            runtime = root / "runtime"
            logs = runtime / "logs"
            shared_vendor = root / "shared-vendor"
            repo.mkdir()
            (repo / "vendor").symlink_to(shared_vendor, target_is_directory=True)
            (repo / "composer.json").write_text('{"name":"test/project"}\n')
            (repo / "composer.lock").write_text('{"packages":[]}\n')

            install_attempts = []

            def install(command, *, cwd, env, stdout, stderr, check, timeout):
                self.assertEqual(cwd, repo)
                self.assertEqual(command[0], "/usr/bin/composer")
                self.assertEqual(command[1], "install")
                self.assertEqual(timeout, 600)
                self.assertFalse((repo / "vendor").is_symlink())
                self.assertEqual(env["COMPOSER_CACHE_DIR"], str(Path.home() / ".cache/composer"))
                install_attempts.append(command)
                if len(install_attempts) == 1:
                    raise manager.subprocess.TimeoutExpired(command, timeout)
                (repo / "vendor").mkdir()
                (repo / "vendor/autoload.php").write_text("<?php // generated for this worktree\n")

            with mock.patch.object(manager.shutil, "which", return_value="/usr/bin/composer"), \
                 mock.patch.object(manager.subprocess, "run", side_effect=install) as run, \
                 mock.patch.object(manager.time, "sleep") as sleep:
                manager.ensure_composer_dependencies("project", repo, runtime, {}, logs)
                self.assertEqual(run.call_count, 2)
                sleep.assert_called_once_with(1)
                manager.ensure_composer_dependencies("project", repo, runtime, {}, logs)
                self.assertEqual(run.call_count, 2)

            markers = list((runtime / "dependency-stamps").glob("project-composer-*.json"))
            self.assertEqual(len(markers), 1)
            self.assertTrue((repo / "vendor/autoload.php").is_file())
            log = (logs / "composer-project.log").read_text()
            self.assertIn("Composer dependency install failed, retrying in 1s", log)
            self.assertTrue((logs / "composer-project.log").is_file())

    def test_project_composer_dependencies_require_a_lockfile(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder) / "worktree"
            repo.mkdir()
            (repo / "composer.json").write_text('{"name":"test/project"}\n')
            with self.assertRaisesRegex(RuntimeError, "without composer.lock"):
                manager.ensure_composer_dependencies("project", repo, Path(folder) / "runtime", {}, Path(folder) / "logs")

    def test_project_dependency_preparation_runs_composer_for_project_api(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            repo = root / "project"
            repo.mkdir()
            with mock.patch.object(manager, "ensure_composer_dependencies") as composer, \
                 mock.patch.object(manager, "ensure_npm_dependencies") as npm:
                manager.prepare_dependencies("project", repo, ["project-api"], root / "runtime", {}, root / "logs")

            composer.assert_called_once_with("project", repo, root / "runtime", {}, root / "logs")
            npm.assert_called_once_with("project", repo, repo, root / "runtime", {}, root / "logs")

    def test_local_service_start_failure_is_terminal_and_lock_contention_is_retryable(self):
        runner = (ROOT / "scripts/run-full-on-test-machine.sh").read_text()
        self.assertRegex(runner, r"write_attempt 'blocked: local source services[^\n]+\n\s+exit 78")
        self.assertIn("exit 75", runner)

    def test_warehouse_database_isolated_to_loopback_postgres(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "config.yaml"
            config.write_text(
                "database:\n  host: 127.0.0.1\n  port: 5432\n  username: warehouse_app\n"
            )
            with mock.patch.object(manager.subprocess, "run", return_value=subprocess.CompletedProcess([], 0, "", "")) as run:
                manager.create_warehouse_test_database(config, "tester_warehouse_e2e_a1b2c3d4")
            self.assertIn('CREATE DATABASE "tester_warehouse_e2e_a1b2c3d4" OWNER "warehouse_app"', run.call_args.args[0][-1])
            with self.assertRaisesRegex(RuntimeError, "loopback PostgreSQL"):
                config.write_text(
                    "database:\n  host: 203.0.113.5\n  port: 5432\n  username: warehouse_app\n"
                )
                manager.create_warehouse_test_database(config, "tester_warehouse_e2e_a1b2c3d4")

    def test_warehouse_database_cleanup_only_accepts_managed_name(self):
        manager = load_manager()
        with mock.patch.object(manager.subprocess, "run") as run:
            manager.drop_warehouse_test_database("webdav")
            run.assert_not_called()
            manager.drop_warehouse_test_database("tester_warehouse_e2e_a1b2c3d4")
        self.assertIn('DROP DATABASE IF EXISTS "tester_warehouse_e2e_a1b2c3d4" WITH (FORCE)', run.call_args.args[0][-1])

    def test_warehouse_fixture_user_sql_uses_bcrypt_and_unlimited_quota(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "config.yaml"
            config.write_text(
                "database:\n  host: 127.0.0.1\n  port: 5432\n  username: warehouse_app\n"
            )
            completed = subprocess.CompletedProcess([], 0, ":$2y$10$hash\n", "")
            with mock.patch.object(manager.subprocess, "run", side_effect=[completed, completed]) as run:
                manager.seed_warehouse_fixture_user(
                    config,
                    "tester_warehouse_e2e_a1b2c3d4",
                    "tester-warehouse-e2e",
                    "tester-e2e-pass",
                    "0x" + "a" * 40,
                )
            sql = run.call_args.args[0][-1]
            self.assertIn("'{bcrypt}$2y$10$hash'", sql)
            self.assertIn("'CRUD', 0, 0", sql)
            self.assertIn("ON CONFLICT (username) DO NOTHING", sql)

    def test_node_fixture_loads_inside_tester_es_module_directory(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            (root / "package.json").write_text('{"type":"module"}')
            repo = root / "node"
            repo.mkdir()
            (repo / "package.json").write_text('{"type":"commonjs"}')
            (repo / "config.js").write_text("module.exports = { database: { database: 'original' } };")
            vault = subprocess.CompletedProcess([], 0, '{"owner":"tester","admin":"fixture"}', "")
            with mock.patch.object(manager.subprocess, "run", return_value=vault), \
                 mock.patch.object(manager, "node_test_database"):
                config, _ = manager.start_node_fixture(repo, repo, root, "isolated")
            result = subprocess.check_output([
                "node", "-e", "console.log(require(process.argv[1]).database.database)", str(config),
            ], text=True)
            self.assertEqual(result.strip(), "isolated")
            self.assertEqual(config.stat().st_mode & 0o777, 0o600)

    def test_port_wait_detects_failed_launcher_without_waiting_for_timeout(self):
        manager = load_manager()
        process = mock.Mock()
        process.poll.return_value = 1
        with mock.patch.object(manager, "tcp_ready", return_value=False), \
             mock.patch.object(manager.time, "sleep") as sleep:
            with self.assertRaisesRegex(RuntimeError, "exit code 1.*node-api.log"):
                manager.wait_port("http://127.0.0.1:18100", process=process, log_path=Path("node-api.log"))
            sleep.assert_not_called()

    def test_port_wait_accepts_successful_background_launcher(self):
        manager = load_manager()
        process = mock.Mock()
        process.poll.return_value = 0
        with mock.patch.object(manager, "tcp_ready", side_effect=[False, True]), \
             mock.patch.object(manager.time, "sleep"):
            manager.wait_port("http://127.0.0.1:18100", process=process, log_path=Path("node-api.log"))

    def test_node_local_config_rewrites_identity_origins_with_isolated_ports(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            original = root / "config.js"
            generated = root / "worktree/config.js"
            original.write_text(
                "module.exports = { app: { port: 8100, corsAllowedOrigins: [] }, "
                "issuer: { baseUrl: 'http://localhost:8100' }, "
                "ucan: { aud: 'did:web:localhost:8100' }, "
                "identity: { publicBaseUrl: 'http://localhost:8100', "
                "webauthn: { origin: 'http://identity.localhost:8991', rpId: 'identity.localhost' } } };\n"
            )
            manager.write_node_runtime_config(original, generated, 18100, 18991)
            result = subprocess.check_output([
                "node", "-e",
                "const c=require(process.argv[1]); console.log(JSON.stringify({port:c.app.port, "
                "issuer:c.issuer.baseUrl, public:c.identity.publicBaseUrl, "
                "ucanAudience:c.ucan.aud, "
                "origin:c.identity.webauthn.origin, rpId:c.identity.webauthn.rpId, "
                "cors:c.app.corsAllowedOrigins}))",
                str(generated),
            ], text=True)
            values = json.loads(result)
            self.assertEqual(values["port"], 18100)
            self.assertEqual(values["issuer"], "http://127.0.0.1:18100")
            self.assertEqual(values["public"], "http://localhost:18991")
            self.assertEqual(values["ucanAudience"], "did:web:localhost:18100")
            self.assertEqual(values["origin"], manager.node_web_origin(18991))
            self.assertEqual(values["rpId"], "localhost")
            self.assertIn("http://127.0.0.1:18991", values["cors"])
            self.assertEqual(generated.stat().st_mode & 0o777, 0o600)

    def test_local_router_run_keeps_the_isolated_api_url(self):
        script = (ROOT / "scripts/run-full-on-test-machine.sh").read_text()
        self.assertIn('if [[ "$project" == router && "$TESTER_LOCAL_SOURCE_MODE" != 1 ]]; then', script)

    def test_node_endpoint_collision_uses_distinct_local_web_port(self):
        manager = load_manager()
        with mock.patch.dict(manager.os.environ, {"TESTER_LOCAL_PORT_OFFSET": "10000"}, clear=False):
            ports = manager.local_service_ports({
                "NODE_API_URL": "http://localhost:8100",
                "NODE_BASE_URL": "http://localhost:8100",
            })
            self.assertEqual(ports["NODE_API_URL"], 18100)
            self.assertEqual(ports["NODE_BASE_URL"], 18991)

    def test_local_config_copy_changes_only_requested_keys(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "source.yaml"
            target = root / "runtime/config.yaml"
            source.write_text("server:\n  address: \\\"0.0.0.0\\\"\ndatabase:\n  password: keep-this-secret\n")
            manager.private_yaml_copy(source, target, {"server": {"address": "127.0.0.1", "port": 16065}})
            result = target.read_text()
            self.assertIn('address: "127.0.0.1"', result)
            self.assertIn("port: 16065", result)
            self.assertIn("password: keep-this-secret", result)
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)

    def test_public_local_source_docs_do_not_contain_ip_addresses(self):
        for path in (ROOT / "docs/operations/local-source-mode.md", ROOT / "local-test-dependencies.json"):
            self.assertIsNone(re.search(r"\b(?:\d{1,3}\.){3}\d{1,3}\b", path.read_text()), path)

    def test_main_worktree_is_detached_from_dirty_original_checkout(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source_root = root / "code"
            original = source_root / "node"
            original.mkdir(parents=True)
            bare = root / "origin.git"
            subprocess.run(["git", "init", "--initial-branch=main", str(original)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(original), "config", "user.email", "tester@example.invalid"], check=True)
            subprocess.run(["git", "-C", str(original), "config", "user.name", "Tester"], check=True)
            (original / "source.txt").write_text("main source\n")
            (original / "config.js").write_text("module.exports = {}\n")
            subprocess.run(["git", "-C", str(original), "add", "source.txt"], check=True)
            subprocess.run(["git", "-C", str(original), "commit", "-m", "main source"], check=True, capture_output=True)
            subprocess.run(["git", "clone", "--bare", str(original), str(bare)], check=True, capture_output=True)
            subprocess.run(["git", "-C", str(original), "remote", "add", "origin", str(bare)], check=True)
            head = subprocess.check_output(["git", "-C", str(original), "rev-parse", "HEAD"], text=True).strip()
            subprocess.run(["git", "-C", str(original), "update-ref", "refs/remotes/origin/main", head], check=True)
            (original / "source.txt").write_text("local change stays here\n")

            ports = dict(manager.DEFAULT_PORTS)
            worktree = manager.source_checkout("node", source_root, root / "managed", head, ports, {})
            sha = head

            self.assertEqual((worktree / "source.txt").read_text(), "main source\n")
            self.assertEqual((original / "source.txt").read_text(), "local change stays here\n")
            self.assertFalse((worktree / "config.js").is_symlink())
            self.assertIn(str(original / "config.js"), (worktree / "config.js").read_text())
            self.assertEqual(manager.git(worktree, "rev-parse", "HEAD"), sha)

    def test_router_e2e_dsn_rewrites_database_without_exposing_credentials(self):
        manager = load_manager()
        source = "postgres://router_app:keep-secret@127.0.0.1:5432/router?sslmode=disable"
        result = manager.dsn_with_database(source, "tester_router_e2e_a1b2c3d4")
        self.assertEqual(result, "postgres://router_app:keep-secret@127.0.0.1:5432/tester_router_e2e_a1b2c3d4?sslmode=disable")
        self.assertNotIn("keep-secret", manager.dsn_with_database(source, "tester_router_e2e_a1b2c3d4").split("@")[-1])
        with self.assertRaisesRegex(RuntimeError, "invalid isolated"):
            manager.dsn_with_database(source, "router")

    def test_router_identity_callback_uses_local_router_api(self):
        manager = load_manager()
        router_url = "http://127.0.0.1:13011/"
        callback = manager.local_router_identity_callback_url(router_url)
        self.assertEqual(callback, "http://127.0.0.1:13011/api/v1/public/oauth/identity/callback")
        with self.assertRaisesRegex(RuntimeError, "loopback"):
            manager.local_router_identity_callback_url("https://router.example.invalid")
        with tempfile.TemporaryDirectory() as folder:
            config = Path(folder) / "router.yaml"
            config.write_text("identity:\n  callback_url: \"\"\n")
            configured = manager.configure_router_identity_callback(config, router_url)
            self.assertEqual(configured, callback)
            self.assertEqual(manager.yaml_scalar(config, "identity", "callback_url"), callback)

    def test_router_listener_verification_uses_lsof_when_ss_is_unavailable(self):
        manager = load_manager()
        which = lambda name: "/usr/sbin/lsof" if name == "lsof" else None
        with mock.patch.object(manager.shutil, "which", side_effect=which), \
             mock.patch.object(manager.subprocess, "check_output", return_value="p123\nn127.0.0.1:13011\n") as check_output:
            manager.verify_router_listener("http://127.0.0.1:13011")
        check_output.assert_called_once_with(
            ["lsof", "-nP", "-iTCP:13011", "-sTCP:LISTEN", "-Fn"], text=True
        )

        with mock.patch.object(manager.shutil, "which", side_effect=which), \
             mock.patch.object(manager.subprocess, "check_output", return_value="p123\nn*:13011\n"):
            with self.assertRaisesRegex(RuntimeError, "must listen only on loopback"):
                manager.verify_router_listener("http://127.0.0.1:13011")

    def test_wallet_dependency_does_not_require_router_identity_app(self):
        manager = load_manager()
        self.assertFalse(manager.should_update_node_identity_redirect(["wallet"]))
        self.assertTrue(manager.should_update_node_identity_redirect(["router"]))
        self.assertTrue(manager.should_update_node_identity_redirect(["wallet", "router"]))

    def test_any_node_api_dependency_uses_an_isolated_node_fixture(self):
        manager = load_manager()
        self.assertTrue(manager.should_create_node_fixture(["node-api"]))
        self.assertFalse(manager.should_create_node_fixture(["warehouse-api"]))

    def test_router_identity_app_fixture_is_limited_to_the_loopback_callback(self):
        manager = load_manager()
        app_id = "2cef5638-2997-4895-8ad8-7b4022dd2d0e"
        callback = "http://127.0.0.1:13011/api/v1/public/oauth/identity/callback"
        sql = manager.router_identity_application_insert_sql(app_id, callback)
        self.assertIn("INSERT INTO node.applications", sql)
        self.assertIn(app_id, sql)
        self.assertIn(callback, sql)
        self.assertIn("BUSINESS_STATUS_ONLINE", sql)
        with self.assertRaisesRegex(RuntimeError, "loopback"):
            manager.router_identity_application_insert_sql(app_id, "https://router.example.invalid/callback")

    def test_router_private_config_points_to_the_ephemeral_database(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            source = root / "source.yaml"
            target = root / "runtime/config.yaml"
            source.write_text(
                'server:\n  address: "0.0.0.0"\n  port: 3011\n'
                'database:\n  sql_dsn: "postgres://router_app:keep-secret@127.0.0.1:5432/router?sslmode=disable"\n'
            )
            manager.private_yaml_copy(source, target, {
                "server": {"address": "127.0.0.1", "port": 13011},
                "database": {"sql_dsn": manager.dsn_with_database(
                    manager.yaml_scalar(source, "database", "sql_dsn"),
                    "tester_router_e2e_a1b2c3d4",
                )},
            })
            result = target.read_text()
            self.assertIn("tester_router_e2e_a1b2c3d4", result)
            self.assertIn("keep-secret", result)
            self.assertNotIn("127.0.0.1:5432/router?", result)
            self.assertEqual(target.stat().st_mode & 0o777, 0o600)

    def test_restricted_router_database_is_migrated_before_service_start(self):
        source = (ROOT / "scripts/local-source-services.py").read_text(encoding="utf-8")
        database_created = source.index("create_router_test_database(router_config, restricted_db)")
        config_written = source.index("private_yaml_copy(router_config, restricted_config")
        migration_run = source.index(
            'run_router_migrations(sources["router"], restricted_config, logs)'
        )
        service_started = source.index("restricted_command =", migration_run)

        self.assertLess(database_created, config_written)
        self.assertLess(config_written, migration_run)
        self.assertLess(migration_run, service_started)

    def test_private_yaml_copy_replaces_list_with_comments_between_entries(self):
        manager = load_manager()
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "config.yaml"
            path.write_text(
                "cors:\n"
                "  allowed_origins:\n"
                "    # First origin\n"
                "    - https://first.example\n"
                "\n"
                "    # Second origin\n"
                "    - https://second.example\n"
                "  # Applies to all origins\n"
                "  credentials: true\n"
            )
            manager.private_yaml_copy(path, path, {
                "cors": {"allowed_origins": ["http://127.0.0.1:13020"]},
            })
            self.assertEqual(
                path.read_text(),
                'cors:\n  allowed_origins: ["http://127.0.0.1:13020"]\n'
                "  # Applies to all origins\n  credentials: true\n",
            )


if __name__ == "__main__":
    unittest.main()
