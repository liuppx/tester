"""Config backups contain private config only and preserve verifiable copies."""

import io
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sqlite3
import tarfile
import tempfile
import unittest
from unittest.mock import patch


SCRIPT = Path(__file__).resolve().parents[1] / "config-backup.py"
SPEC = importlib.util.spec_from_file_location("tester_config_backup", SCRIPT)
MODULE = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(MODULE)


class ConfigBackupTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.policy = Path(directory.name)
        self.passphrase = self.policy / ".passphrase-file"
        self.passphrase.write_text("fixture-only\n")
        self.passphrase.chmod(0o600)
        environment = patch.dict(os.environ, {
            "TESTER_BACKUP_POLICY_DIR": directory.name,
            "GNUPGHOME": directory.name,
        })
        environment.start()
        self.addCleanup(environment.stop)

    def open_archive(self, path):
        self.assertTrue(path.name.endswith(".conf.tar.gz.gpg"))
        data = subprocess.check_output([
            "gpg", "--batch", "--pinentry-mode", "loopback",
            "--passphrase-file", str(self.passphrase), "--decrypt", str(path),
        ])
        return tarfile.open(fileobj=io.BytesIO(data), mode="r:gz")

    def test_missing_passphrase_leaves_no_upload_artifact(self):
        self.passphrase.unlink()
        snapshot = self.policy / "snapshot"
        snapshot.mkdir()
        archive_dir = self.policy / "archives"
        with patch.object(MODULE, "archive_directory", return_value=archive_dir):
            with self.assertRaises(subprocess.CalledProcessError):
                MODULE.create_upload_archive(snapshot)
        self.assertEqual(list(archive_dir.iterdir()), [])

    def test_runtime_and_referenced_configs_are_backed_up_private_and_checksummed(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runtime = root / "runtime.json"
            projects = root / "projects.json"
            env_file = root / ".env.local"
            private_report = root / "reports"
            backup_root = root / "backups"
            archive_root = root / "opt-backup"
            projects.write_text('{"projects":{}}\n')
            env_file.write_text("TESTER_TOKEN=secret-value\n")
            runtime.write_text(json.dumps({
                "TESTER_CONTROL_CONFIG": str(projects),
                "TESTER_ENV_FILE": str(env_file),
                "TESTER_PRIVATE_REPORT_DIR": str(private_report),
                "TESTER_CONFIG_BACKUP_DIR": str(backup_root),
                "TESTER_CONFIG_ARCHIVE_DIR": str(archive_root),
            }))
            with patch.object(MODULE, "STANDARD_CONFIG_FILES", ()), patch.dict(os.environ, {
                "TESTER_RUNTIME_CONFIG": str(runtime),
                "TESTER_CONFIG_BACKUP_DIR": "",
                "TESTER_CONFIG_ARCHIVE_DIR": "",
                "TESTER_BACKUP_ROOT": "",
            }, clear=False):
                archive = MODULE.backup()

            self.assertEqual(list(archive_root.iterdir()), [archive])
            self.assertEqual(archive.parent, archive_root)
            self.assertEqual(archive.stat().st_mode & 0o777, 0o600)
            snapshots = list(backup_root.glob("tester-config-*"))
            self.assertEqual(len(snapshots), 1)
            snapshot = snapshots[0]
            self.assertEqual(snapshot.stat().st_mode & 0o777, 0o700)
            self.assertEqual((snapshot / "runtime.json").read_bytes(), runtime.read_bytes())
            self.assertEqual((snapshot / "projects.json").read_bytes(), projects.read_bytes())
            self.assertEqual((snapshot / ".env.local").read_bytes(), env_file.read_bytes())
            self.assertFalse((snapshot / "reports").exists())
            self.assertTrue(all(path.stat().st_mode & 0o777 == 0o600 for path in snapshot.iterdir()))
            metadata = json.loads((snapshot / "manifest.json").read_text())
            self.assertEqual(len(metadata["files"]), 3)
            self.assertNotIn("secret-value", (snapshot / "manifest.json").read_text())
            with self.open_archive(archive) as compressed:
                names = compressed.getnames()
                self.assertIn(f"{snapshot.name}/runtime.json", names)
                self.assertIn(f"{snapshot.name}/manifest.json", names)
                self.assertIn("secret-value", compressed.extractfile(f"{snapshot.name}/.env.local").read().decode())

    def test_backup_rejects_symlinked_configuration(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            secret = root / "secret"
            secret.write_text("private\n")
            link = root / "runtime.json"
            link.symlink_to(secret)
            with patch.dict(os.environ, {
                "TESTER_RUNTIME_CONFIG": str(link),
                "TESTER_CONFIG_BACKUP_DIR": str(root / "backups"),
                "TESTER_CONFIG_ARCHIVE_DIR": str(root / "archives"),
            }, clear=False):
                with self.assertRaisesRegex(ValueError, "regular file"):
                    MODULE.backup()

    def test_uses_packaged_service_runtime_artifact_without_environment(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runtime = root / "runtime-artifact.json"
            backup_root = root / "backups"
            runtime.write_text(json.dumps({
                "TESTER_CONFIG_BACKUP_DIR": str(backup_root),
                "TESTER_CONFIG_ARCHIVE_DIR": str(root / "archives"),
                "TESTER_CONTROL_PORT": "18082",
            }))
            with patch.object(MODULE, "systemd_runtime_path", return_value=None), patch.object(
                MODULE, "STANDARD_RUNTIME_CONFIGS", (runtime,)
            ), patch.dict(
                os.environ,
                {
                    "TESTER_RUNTIME_CONFIG": "",
                    "TESTER_CONFIG_BACKUP_DIR": "",
                    "TESTER_CONFIG_ARCHIVE_DIR": "",
                    "TESTER_BACKUP_ROOT": "",
                },
                clear=False,
            ):
                archive = MODULE.backup()

            with self.open_archive(archive) as compressed:
                self.assertTrue(any(name.endswith("/runtime.json") for name in compressed.getnames()))
            snapshot = next((root / "backups").glob("tester-config-*"))
            self.assertEqual(
                json.loads((snapshot / "manifest.json").read_text())["files"][0]["source"],
                str(runtime.resolve()),
            )

    def test_uses_runtime_path_from_systemd_when_it_is_not_the_standard_location(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runtime = root / "runtime.json"
            runtime.write_text(json.dumps({"TESTER_CONTROL_PORT": "18082"}))
            with patch.object(MODULE, "STANDARD_RUNTIME_CONFIGS", ()), patch.dict(
                os.environ,
                {"TESTER_RUNTIME_CONFIG": "", "TESTER_CONFIG_BACKUP_DIR": str(root / "backups")},
                clear=False,
            ), patch.object(
                MODULE.subprocess,
                "run",
                return_value=subprocess.CompletedProcess(
                    ["systemctl"], 0,
                    stdout=f"TESTER_RUNTIME_CONFIG={runtime} PYTHONUNBUFFERED=1\n",
                    stderr="",
                ),
            ):
                self.assertEqual(MODULE.runtime_config_path(), runtime)

    def test_includes_tester_backup_and_auth_database_configuration(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runtime = root / "runtime.json"
            backup_policy = root / "backup.conf"
            nginx = root / "tester.conf"
            auth_database = root / "tester-auth.sqlite3"
            backup_policy.write_text("BACKUP_CONF_FLAG=False\n")
            nginx.write_text("server {}\n")
            with sqlite3.connect(auth_database) as database:
                database.execute("CREATE TABLE tester_users(did TEXT PRIMARY KEY)")
                database.execute("INSERT INTO tester_users VALUES('did:yeying:wid_example')")
            runtime.write_text(json.dumps({
                "TESTER_CONTROL_PORT": "18082",
                "TESTER_AUTH_DATABASE": str(auth_database),
            }))
            with patch.object(
                MODULE,
                "STANDARD_CONFIG_FILES",
                (backup_policy, nginx),
            ), patch.object(MODULE, "SYSTEMD_UNITS", ()), patch.object(
                MODULE, "STANDARD_RUNTIME_CONFIGS", (runtime,)
            ), patch.dict(
                os.environ,
                {"TESTER_RUNTIME_CONFIG": str(runtime)},
                clear=False,
            ):
                names = {name for name, _ in MODULE.configured_files()}
            self.assertIn("backup.conf", names)
            self.assertIn("tester.conf", names)
            self.assertIn("tester-auth.sqlite3", names)

    def test_live_auth_database_is_backed_up_with_sqlite_snapshot_api(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            runtime = root / "runtime.json"
            database_path = root / "tester-auth.sqlite3"
            backup_root = root / "backups"
            runtime.write_text(json.dumps({
                "TESTER_AUTH_DATABASE": str(database_path),
                "TESTER_CONFIG_BACKUP_DIR": str(backup_root),
                "TESTER_CONFIG_ARCHIVE_DIR": str(root / "archives"),
            }))
            with sqlite3.connect(database_path) as database:
                database.execute("PRAGMA journal_mode=WAL")
                database.execute("CREATE TABLE tester_users(did TEXT PRIMARY KEY)")
                database.execute("INSERT INTO tester_users VALUES('did:yeying:wid_member')")
            with patch.object(MODULE, "STANDARD_CONFIG_FILES", ()), patch.dict(os.environ, {
                "TESTER_RUNTIME_CONFIG": str(runtime),
                "TESTER_CONFIG_BACKUP_DIR": "",
                "TESTER_CONFIG_ARCHIVE_DIR": "",
                "TESTER_BACKUP_ROOT": "",
            }, clear=False):
                archive = MODULE.backup()
            snapshot = next(backup_root.glob("tester-config-*")) / "tester-auth.sqlite3"
            with sqlite3.connect(snapshot) as database:
                self.assertEqual(database.execute("SELECT did FROM tester_users").fetchone()[0], "did:yeying:wid_member")
            self.assertEqual(snapshot.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
