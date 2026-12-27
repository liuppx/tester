import contextlib
import io
import json
from pathlib import Path
import subprocess
import tempfile
import unittest
from unittest import mock

import project_ai_fixture as fixture


class ProjectAIFixtureTests(unittest.TestCase):
    def provider_env(self):
        return {
            "ROUTER_PERSONAL_UPSTREAM_BASE_URL": "https://provider.example/v1/",
            "ROUTER_PERSONAL_UPSTREAM_KEY": "private-test-credential",
            "ROUTER_PERSONAL_UPSTREAM_MODEL": "real-model",
        }

    def test_provider_reuses_the_existing_complete_private_configuration(self):
        result = fixture.model_provider(self.provider_env())
        self.assertEqual(result, {
            "openai_base_url": "https://provider.example/v1",
            "openai_key": "private-test-credential",
            "openai_model": "real-model",
            "openai_models": "real-model",
        })

    def test_project_chat_completions_path_for_router_origins_and_explicit_api_bases(self):
        for path, expected in (
            ("", "/v1"), ("/", "/v1"), ("/v1/", "/v1"),
            ("/gateway/v1/", "/gateway/v1"), ("/v1beta/openai", "/v1beta/openai"),
        ):
            with self.subTest(path=path):
                origin = "https://provider.example:8443"
                env = {**self.provider_env(), "ROUTER_PERSONAL_UPSTREAM_BASE_URL": origin + path}
                result = fixture.model_provider(env)
                self.assertEqual(result["openai_base_url"] + "/chat/completions",
                                 origin + expected + "/chat/completions")
                self.assertEqual(env["ROUTER_PERSONAL_UPSTREAM_BASE_URL"], origin + path)

    def test_provider_rejects_missing_credentials_and_unsafe_urls(self):
        for key in self.provider_env():
            env = self.provider_env()
            env[key] = ""
            with self.subTest(key=key), self.assertRaises(RuntimeError) as error:
                fixture.model_provider(env)
            self.assertIn(key, str(error.exception))
            self.assertNotIn("private-test-credential", str(error.exception))
        for url in ("file:///tmp/provider", "https://user:password@example.com/v1", "https://example.com/v1?key=value"):
            with self.subTest(url=url), self.assertRaises(RuntimeError):
                fixture.model_provider({**self.provider_env(), "ROUTER_PERSONAL_UPSTREAM_BASE_URL": url})

    def test_requests_only_target_the_isolated_loopback_instance(self):
        with mock.patch.object(fixture, "urlopen") as opened:
            for origin in ("https://project.example", "http://127.0.0.1", "file:///tmp/project"):
                with self.subTest(origin=origin), self.assertRaises(RuntimeError):
                    fixture.project_request(origin, "/api/users/login", {})
            opened.assert_not_called()
        stream = io.BytesIO(b'{"ret":1,"data":{"ok":true}}')
        with mock.patch.object(fixture, "urlopen", return_value=contextlib.nullcontext(stream)) as opened:
            fixture.project_request("http://127.0.0.1:12222", "/api/adminmode/switch", {"mode": "admin"}, "session")
        request = opened.call_args.args[0]
        self.assertEqual(request.get_header("Token"), "session")
        self.assertEqual(request.get_header("Platform"), "web")
        self.assertEqual(json.loads(request.data), {"mode": "admin"})

    def test_request_errors_do_not_disclose_credentials(self):
        stream = io.BytesIO(b'{"ret":0,"msg":"private-test-credential"}')
        with mock.patch.object(fixture, "urlopen", return_value=contextlib.nullcontext(stream)):
            with self.assertRaises(RuntimeError) as error:
                fixture.project_request("http://127.0.0.1:12222", "/api/system/setting/aibot", {})
        self.assertNotIn("private-test-credential", str(error.exception))

    def test_provider_configuration_uses_real_authenticated_admin_api_and_logs_out(self):
        provider = fixture.model_provider(self.provider_env())
        member = {"PROJECT_TEST_MEMBER_EMAIL": "member@example.test", "PROJECT_TEST_MEMBER_PASSWORD": "secret"}
        with mock.patch.object(fixture, "project_request", side_effect=[
            {"ret": 1, "data": {"token": "session"}}, {"ret": 1}, {"ret": 1, "data": {}},
            {"ret": 1}, {"ret": 1, "data": provider}, {"ret": 1},
        ]) as request:
            fixture.configure_provider("http://127.0.0.1:12222", member, provider)
        self.assertEqual([call.args[1] for call in request.call_args_list], [
            "/api/users/login", "/api/adminmode/switch", "/api/system/setting/aibot",
            "/api/system/setting/aibot", "/api/system/setting/aibot", "/api/users/logout",
        ])
        self.assertEqual(request.call_args_list[3].args[2], {"type": "save", **provider})
        self.assertEqual(request.call_args_list[2].kwargs, {"token": "session"})
        self.assertEqual(request.call_args.kwargs, {"token": "session"})

    def test_rejected_save_still_logs_out_and_does_not_claim_success(self):
        with mock.patch.object(fixture, "project_request", side_effect=[
            {"data": {"token": "session"}}, {"ret": 1}, {"ret": 1, "data": {}},
            {"ret": 1}, {"ret": 1, "data": {}}, {"ret": 1},
        ]) as request:
            with self.assertRaisesRegex(RuntimeError, "not persisted"):
                fixture.configure_provider("http://127.0.0.1:12222", {
                    "PROJECT_TEST_MEMBER_EMAIL": "member@example.test", "PROJECT_TEST_MEMBER_PASSWORD": "secret",
                }, fixture.model_provider(self.provider_env()))
        self.assertEqual(request.call_args.args[1], "/api/users/logout")

    def test_start_requires_a_managed_worktree_and_safe_resource_name(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(fixture.subprocess, "run") as run:
            repo = Path(folder)
            for name in ("project", "tester-project-ai-1234abcd"):
                with self.subTest(name=name), self.assertRaises(RuntimeError):
                    fixture.start_fixture(repo, name, repo / "logs", [])
            run.assert_not_called()

    def test_start_records_real_resources_and_installation_after_healthy_redis(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)
            (repo / ".tester-source-checkout").write_text("a" * 40)
            started = []
            health = io.BytesIO(b'{"status":"healthy","redis":"connected"}')
            with mock.patch.object(fixture.subprocess, "run", return_value=subprocess.CompletedProcess([], 0)) as run, \
                 mock.patch.object(fixture.subprocess, "check_output", return_value="127.0.0.1:35001\n"), \
                 mock.patch.object(fixture, "urlopen", return_value=contextlib.nullcontext(health)):
                origin = fixture.start_fixture(repo, "tester-project-ai-1234567890abcdef", repo / "logs", started)
            self.assertEqual(origin, "http://127.0.0.1:35001")
            self.assertEqual([item["name"] for item in started], [
                "project-ai-network", "project-ai-container", "project-ai-container", "project-ai-installation",
            ])
            installation = repo / "docker/appstore/config/ai/config.yml"
            self.assertEqual(json.loads(installation.read_text())["status"], "installed")
            self.assertEqual(installation.stat().st_mode & 0o777, 0o600)
            commands = [call.args[0] for call in run.call_args_list]
            self.assertTrue(any("dootask/ai:0.5.4" in command and "run" in command for command in commands))
            self.assertTrue(any("redis-server" in command for command in commands))
            self.assertTrue(fixture.stop_resource(started[-1]))
            self.assertFalse(installation.exists())

    def test_failed_resource_creation_never_marks_an_existing_docker_resource_as_owned(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)
            (repo / ".tester-source-checkout").write_text("a" * 40)
            started = []
            with mock.patch.object(fixture.subprocess, "run", side_effect=[
                subprocess.CompletedProcess([], 0),
                subprocess.CompletedProcess([], 0),
                subprocess.CalledProcessError(1, ["docker", "network", "create"]),
            ]):
                with self.assertRaises(subprocess.CalledProcessError):
                    fixture.start_fixture(repo, "tester-project-ai-1234567890abcdef", repo / "logs", started)
            self.assertEqual(started, [])

    def test_ai_installation_symlink_is_preserved(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)
            (repo / ".tester-source-checkout").write_text("a" * 40)
            outside = repo / "outside-config"
            outside.write_text('{"tester_fixture":"tester-project-ai-1234567890abcdef"}')
            installation = repo / "docker/appstore/config/ai/config.yml"
            installation.parent.mkdir(parents=True)
            installation.symlink_to(outside)
            with mock.patch.object(fixture.subprocess, "run") as run:
                with self.assertRaisesRegex(RuntimeError, "symlink"):
                    fixture.start_fixture(repo, "tester-project-ai-1234567890abcdef", repo / "logs", [])
            self.assertTrue(installation.is_symlink())
            self.assertEqual(outside.read_text(), '{"tester_fixture":"tester-project-ai-1234567890abcdef"}')
            run.assert_not_called()

    def test_missing_image_does_not_write_an_installed_marker(self):
        with tempfile.TemporaryDirectory() as folder:
            repo = Path(folder)
            (repo / ".tester-source-checkout").write_text("a" * 40)
            started = []
            with mock.patch.object(fixture.subprocess, "run", return_value=subprocess.CompletedProcess([], 1)):
                with self.assertRaisesRegex(RuntimeError, "image is missing"):
                    fixture.start_fixture(repo, "tester-project-ai-1234567890abcdef", repo / "logs", started)
            self.assertEqual(started, [])
            self.assertFalse((repo / "docker/appstore/config/ai/config.yml").exists())

    def test_start_refuses_an_existing_unmanaged_installation(self):
        with tempfile.TemporaryDirectory() as folder, mock.patch.object(fixture.subprocess, "run") as run:
            repo = Path(folder)
            (repo / ".tester-source-checkout").write_text("a" * 40)
            path = repo / "docker/appstore/config/ai/config.yml"
            path.parent.mkdir(parents=True)
            path.write_text('status: installed\n')
            with self.assertRaisesRegex(RuntimeError, "unmanaged"):
                fixture.start_fixture(repo, "tester-project-ai-1234567890abcdef", repo / "logs", [])
            self.assertEqual(path.read_text(), 'status: installed\n')
            run.assert_not_called()

    def test_cleanup_only_accepts_owned_names_and_preserves_other_installations(self):
        self.assertFalse(fixture.stop_resource({"name": "node-api"}))
        with mock.patch.object(fixture.subprocess, "run") as run:
            for resource in ("redis", "tester-project-ai-1234567890abcdef-unrelated"):
                with self.subTest(resource=resource), self.assertRaises(RuntimeError):
                    fixture.stop_resource({"name": "project-ai-container", "resource": resource})
            run.assert_not_called()
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "docker/appstore/config/ai/config.yml"
            path.parent.mkdir(parents=True)
            path.write_text(json.dumps({"tester_fixture": "tester-project-ai-ffffffffffffffff"}))
            with self.assertRaisesRegex(RuntimeError, "ownership changed"):
                fixture.stop_resource({"name": "project-ai-installation", "resource": "tester-project-ai-1234567890abcdef", "path": str(path)})
            self.assertTrue(path.exists())


if __name__ == "__main__":
    unittest.main()
