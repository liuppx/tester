from pathlib import Path
import sqlite3
import sys
import tempfile
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import tester_database as db
from postgres_fixture import isolated_database


class PostgresMigrationTests(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        base = Path(directory.name)
        self.config = Path(isolated_database(self, base))
        self.legacy = base / "legacy.sqlite3"
        with sqlite3.connect(self.legacy) as old:
            old.execute("CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY)")
            # The last SQLite release was v4. Report shares were added in PostgreSQL.
            for index, file in enumerate(sorted((db.SCRIPTS / "migrations").glob("000[1-4]_*.sql")), 1):
                old.executescript(file.read_text())
                old.execute("INSERT INTO schema_migrations VALUES (?)", (index,))
            old.execute("INSERT INTO tester_users(did, role, status, display_name, requested_at) "
                        "VALUES ('fixture','admin','active','用户','yesterday')")
            old.execute("INSERT INTO tester_analysis_tokens VALUES ('id','hash','label','fixture','a','b',NULL)")
            old.execute("INSERT INTO tester_reports(project,run,storage_path,indexed_at) VALUES ('p','r','abc','x')")

    def test_import_and_restart_preserve_pg_edits(self):
        db.migrate(self.config, self.legacy)
        with db.connect(self.config) as pg:
            self.assertEqual(pg.execute("SELECT count(*) AS n FROM tester_report_shares").fetchone()["n"], 0)
            self.assertEqual(pg.execute("SELECT display_name FROM tester_users").fetchone()["display_name"], "用户")
            pg.execute("UPDATE tester_analysis_tokens SET revoked_at='revoked'")
        db.migrate(self.config, self.legacy)
        with db.connect(self.config) as pg:
            self.assertEqual(pg.execute("SELECT revoked_at FROM tester_analysis_tokens").fetchone()["revoked_at"], "revoked")

    def test_failed_import_rolls_back_all_tables_and_can_retry(self):
        with sqlite3.connect(self.legacy) as old:
            old.execute("UPDATE tester_analysis_tokens SET created_by='missing'")
        with self.assertRaises(db.psycopg.errors.ForeignKeyViolation):
            db.migrate(self.config, self.legacy)
        with db.connect(self.config) as pg:
            self.assertIsNone(pg.execute("SELECT to_regclass('tester_users') AS t").fetchone()["t"])
        with sqlite3.connect(self.legacy) as old:
            old.execute("UPDATE tester_analysis_tokens SET created_by='fixture'")
        db.migrate(self.config, self.legacy)
