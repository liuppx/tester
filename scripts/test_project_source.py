"""Exercise manual Project source selection with real local Git histories."""
import argparse
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest import mock

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))


def load_script(name):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


manager = load_script("local-source-services")


def git(repo, *args):
    return subprocess.check_output(["git", "-C", str(repo), *args], text=True, stderr=subprocess.PIPE).strip()


class ProjectSourceTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        root = self.root = Path(temporary.name)
        self.suite = "b" * 40
        (root / "release.json").write_text(json.dumps({"unit_id": "tester-service", "source_commit": self.suite}))
        environment = mock.patch.dict(os.environ, {"TESTER_SOURCE_DIR": str(root),
                                                   "PATH": os.environ["PATH"]}, clear=True)
        environment.start()
        self.addCleanup(environment.stop)
        repo = self.repo = root / "project"
        repo.mkdir()
        git(repo, "init", "-b", "main")
        git(repo, "config", "user.email", "tester@example.invalid")
        git(repo, "config", "user.name", "Tester")
        git(repo, "commit", "--allow-empty", "-m", "base")
        self.base = git(repo, "rev-parse", "HEAD")
        (repo / "product").write_text("reviewed")
        git(repo, "add", "product")
        git(repo, "commit", "-m", "PR head")
        self.head = git(repo, "rev-parse", "HEAD")
        self.merge = git(repo, "commit-tree", "HEAD^{tree}", "-p", self.base, "-p", self.head, "-m", "merge")
        git(repo, "update-ref", "refs/heads/main", self.merge)
        git(repo, "update-ref", "refs/pull/81/head", self.head)
        (repo / "product").write_text("newer")
        git(repo, "commit", "-am", "newer main")
        self.main = git(repo, "rev-parse", "HEAD")
        git(repo, "remote", "add", "upstream", str(repo))
        git(repo, "clone", str(repo), str(root / "book"))
        (repo / "product").write_text("local edits")

        self.snapshot = {
            "server_time": "2026-01-02T11:29:00+08:00",
            "review": {"project_id": 8, "task_id": 12, "revision": 4, "head_sha": self.head, "pull_number": 81,
                       "repository": "yeying-community/project", "paused": False, "goal": "private description",
                       "evidence": {"pr": {"source": "github", "status": "passed"}},
                       "tester_required": {"suite": "project", "suite_revision": self.suite, "case_ids": ["PJ-001"]}},
        }
        self.args = argparse.Namespace(
            project="project", project_review=root / "review.json", run_id="2026-01-02_11-30-00+0800",
            source_root=root, runtime=root / "runtime", env_file=None, env_output=root / "local.env",
            config=root / "config.json", manifest=root / "source-commits.json", state=root / "state.json",
        )
        self.args.config.write_text(json.dumps({
            "projects": {"project": {"repositories": ["project", "book"], "services": []}},
            "full_run_projects": ["project"], "services": {},
        }))
        self.write_review()

    def write_review(self):
        self.args.project_review.write_text(json.dumps(self.snapshot))

    def start(self):
        # Only replace the GitHub URL inspection. All ref, history and checkout operations use Git.
        real_git = manager.git

        def local_fixture(repo, *args):
            if args[:2] == ("remote", "get-url"):
                return f"git@github.com:yeying-community/{repo.name}.git"
            return real_git(repo, *args)

        with mock.patch.object(manager, "git", side_effect=local_fixture), \
             mock.patch.object(manager, "prepare_dependencies"):
            manager.start(self.args)
        return json.loads(self.args.manifest.read_text())

    def test_merged_head_not_merge_or_new_main_is_checked_out_and_recorded(self):
        manifest = self.start()
        target = manifest["project_target"]
        self.assertEqual((target["main_sha"], target["merge_sha"]), (self.main, self.merge))
        self.assertEqual((target["pull_number"], target["revision"]), (81, 4))
        self.assertEqual(manifest["source_commits"], {"project": self.head, "book": self.main})
        worktree = self.args.runtime / "worktrees/project" / self.head
        self.assertEqual(git(worktree, "rev-parse", "HEAD"), self.head)
        self.assertEqual((worktree / "product").read_text(), "reviewed")
        self.assertEqual((self.repo / "product").read_text(), "local edits")
        self.assertNotIn("private description", self.args.manifest.read_text())
        self.assertNotIn("review.json", self.args.env_output.read_text())
        subprocess.run(["bash", "-c", 'source "$1"; TEST_ENV=local TESTER_LOCAL_SOURCE_MODE=1 "$2" "$3" "$4" "$5" project published',
                        "metadata", str(self.args.env_output), sys.executable, str(SCRIPTS / "tester-run-metadata.py"),
                        str(self.root), self.args.run_id], check=True)
        batch = json.loads((self.root / "batch.json").read_text())
        self.assertEqual(batch["project_review_sha256"], target["review_sha256"])
        self.assertEqual((batch["target_sha"], batch["tester_sha"]), (self.head, self.suite))
        (worktree / "product").write_text("dirty cache")
        with self.assertRaisesRegex(RuntimeError, "Tracked changes"):
            self.start()

    def test_default_source_still_uses_main_even_if_target_sha_is_present(self):
        self.args.project_review = None
        os.environ["TESTER_TARGET_SHA"] = self.head
        manifest = self.start()
        self.assertEqual(manifest["source_commits"]["project"], self.main)
        self.assertNotIn("project_target", manifest)
        self.assertNotIn("TESTER_TARGET_SHA", self.args.env_output.read_text())

    def test_changed_pr_ref_or_unmerged_head_never_starts_services(self):
        git(self.repo, "update-ref", "refs/pull/81/head", self.main)
        with self.assertRaisesRegex(RuntimeError, "mismatched"):
            self.start()
        self.snapshot["review"]["head_sha"] = self.main
        self.write_review()
        with self.assertRaisesRegex(RuntimeError, "second parent"):
            self.start()
        self.assertFalse(self.args.runtime.exists())

    def test_merge_containing_a_different_tree_is_rejected(self):
        merge = git(self.repo, "commit-tree", "HEAD^{tree}", "-p", self.base, "-p", self.head, "-m", "changed")
        git(self.repo, "update-ref", "refs/heads/main", merge)
        with self.assertRaisesRegex(RuntimeError, "same-tree"):
            self.start()
        self.assertFalse(self.args.runtime.exists())

    def test_local_or_fork_remote_cannot_supply_reviewed_sources(self):
        with self.assertRaisesRegex(RuntimeError, "community GitHub"):
            manager.start(self.args)
        git(self.repo, "remote", "set-url", "upstream", "https://github.com/contributor/project.git")
        with self.assertRaisesRegex(RuntimeError, "community GitHub"):
            manager.community_remote(self.repo, {})
        self.assertFalse(self.args.runtime.exists())

    def test_invalid_review_and_conflicting_suite_fail_before_fetch(self):
        review = self.snapshot["review"]
        for data, key, value in [
            (review, "paused", True), (review, "revision", 0), (review, "pull_number", True),
            (review, "repository", "yeying-community/book"), (review["evidence"]["pr"], "status", "pending"),
            (review["tester_required"], "suite_revision", "c" * 40),
            (self.snapshot, "server_time", "2026-01-02T11:31:00+08:00"),
        ]:
            with self.subTest(key=key), mock.patch.object(manager, "reviewed_source_commit") as fetch:
                old, data[key] = data[key], value
                self.write_review()
                with self.assertRaises(RuntimeError):
                    manager.start(self.args)
                data[key] = old
                fetch.assert_not_called()
        self.write_review()
        for key in ("TESTER_TARGET_SHA", "TESTER_SOURCE_SHA"):
            with mock.patch.dict(os.environ, {key: "c" * 40}), self.assertRaises(RuntimeError):
                manager.start(self.args)
        self.args.project = "all"
        with self.assertRaisesRegex(RuntimeError, "one product"):
            manager.start(self.args)
        self.assertFalse(self.args.runtime.exists())

    def test_cli_passes_absolute_review_only_for_manual_single_product(self):
        runtime = load_script("service-runtime")
        env = {"TESTER_CONTROL_CONFIG": str(self.args.config)}
        argv = ["run-tests", "run", "--project", "project", "--project-review", "review.json"]
        with mock.patch.object(runtime, "environment", return_value=env), mock.patch.object(sys, "argv", argv), \
             mock.patch.object(os, "execve", side_effect=SystemExit) as execute, self.assertRaises(SystemExit):
            runtime.main()
        self.assertEqual(execute.call_args.args[1][1:], ["project", "--project-review", str(Path.cwd() / "review.json")])
        for product, mode, request in [("", "1", ""), ("project", "0", ""), ("project", "1", "scheduled")]:
            result = subprocess.run(["bash", str(SCRIPTS / "run-full-on-test-machine.sh"), product,
                                     "--project-review", str(self.args.project_review)], capture_output=True, text=True,
                                    env=dict(os.environ, TESTER_LOCAL_SOURCE_MODE=mode, TESTER_REQUEST_ID=request))
            self.assertEqual(result.returncode, 2, result.stderr)
            self.assertIn("manual single-product", result.stderr)


if __name__ == "__main__":
    unittest.main()
