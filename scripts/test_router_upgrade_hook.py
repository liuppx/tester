import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


ROUTER_ROOT = Path(__file__).resolve().parents[2] / "router"


class RouterUpgradeHookTests(unittest.TestCase):
    def setUp(self):
        self.temp_dir = tempfile.TemporaryDirectory()
        self.root = Path(self.temp_dir.name)
        self.current = self.root / "current"
        self.target = self.root / "target release"
        self.scripts = self.target / "scripts"
        (self.current / "scripts").mkdir(parents=True)
        self.scripts.mkdir(parents=True)
        (self.target / "build").mkdir()
        (self.target / "logs").mkdir()
        shutil.copy2(ROUTER_ROOT / "scripts/upgrade.sh", self.scripts / "upgrade.sh")
        shutil.copy2(ROUTER_ROOT / "scripts/migrate.sh", self.scripts / "migrate.sh")
        (self.target / "config.yaml").write_text("database:\n  sql_dsn: test\n", encoding="utf-8")
        self.capture = self.root / "migration-args.txt"
        fake_router = self.target / "build/router"
        fake_router.write_text(
            "#!/bin/sh\nprintf '%s\\n' \"$@\" > \"$ROUTER_MIGRATE_CAPTURE\"\nexit \"${ROUTER_MIGRATE_EXIT:-0}\"\n",
            encoding="utf-8",
        )
        fake_router.chmod(0o755)

    def tearDown(self):
        self.temp_dir.cleanup()

    def run_post_copy(self, exit_code="0"):
        environment = dict(os.environ)
        environment.update({
            "ROUTER_MIGRATE_CAPTURE": str(self.capture),
            "ROUTER_MIGRATE_EXIT": exit_code,
        })
        return subprocess.run(
            ["bash", str(self.scripts / "upgrade.sh"), "post-copy", str(self.current), str(self.target)],
            cwd=self.target, env=environment, capture_output=True, text=True, check=False,
        )

    def test_post_copy_runs_migrations_with_target_config(self):
        result = self.run_post_copy()

        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.capture.read_text(encoding="utf-8").splitlines(), [
            "--mode", "migrate", "--config", str(self.target / "config.yaml"),
            "--log-dir", str(self.target / "logs"),
        ])

    def test_migration_failure_is_returned_to_upgrade_runner(self):
        result = self.run_post_copy("23")

        self.assertEqual(result.returncode, 23)


if __name__ == "__main__":
    unittest.main()
