"""Tester PostgreSQL storage and transactional import of historical SQLite data."""
from contextlib import closing
from datetime import datetime, timezone
from pathlib import Path
import sqlite3
import sys

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS / "pg-driver"))
import psycopg
from psycopg import sql
from psycopg.rows import dict_row

TABLES = ("tester_users", "tester_reports", "tester_analysis_tokens")


def connection_string(path):
    if path.is_symlink() or not path.is_file() or path.stat().st_mode & 0o077:
        raise ValueError(f"Tester PostgreSQL connection file must be private: {path}")
    value = path.read_text().strip()
    if not value:
        raise ValueError("Tester PostgreSQL connection file is empty")
    return value


def connect(path):
    return psycopg.connect(connection_string(path), connect_timeout=10, row_factory=dict_row)


def import_legacy(database, source, migrations):
    # All SELECTs observe the same WAL snapshot. Deployment stops the old writer first.
    with closing(sqlite3.connect(source.resolve().as_uri() + "?mode=ro", uri=True)) as old:
        old.execute("BEGIN")
        versions = [row[0] for row in old.execute("SELECT version FROM schema_migrations ORDER BY version")]
        if not versions or versions != list(range(1, versions[-1] + 1)) or versions[-1] > 4:
            raise ValueError("Unexpected legacy Tester schema version")
        with closing(sqlite3.connect(":memory:")) as snapshot:
            old.backup(snapshot)
            for path in migrations:
                version = int(path.name.split("_")[0])
                if versions[-1] < version <= 4:
                    snapshot.executescript(path.read_text())
            for table in TABLES:
                name = sql.Identifier(table)
                cursor = snapshot.execute(f"SELECT * FROM {table}")
                columns = [field[0] for field in cursor.description]
                fields = sql.SQL(", ").join(map(sql.Identifier, columns))
                with database.cursor() as target:
                    with target.copy(sql.SQL("COPY {} ({}) FROM STDIN").format(name, fields)) as copy:
                        for row in cursor:
                            copy.write_row(row)
                # Compare every imported field, including nullable values and token digests.
                expected = set(snapshot.execute(f"SELECT * FROM {table}"))
                rows = database.execute(sql.SQL("SELECT {} FROM {}").format(fields, name))
                if expected != {tuple(row.values()) for row in rows}:
                    raise ValueError(f"Tester import verification failed for {table}")


def migrate(connection_file, legacy, explicit_source=False):
    migrations = sorted((SCRIPTS / "migrations").glob("[0-9][0-9][0-9][0-9]_*.sql"))
    with connect(connection_file) as database:
        database.execute("SELECT pg_advisory_xact_lock(1718613108, 1)")
        database.execute("CREATE TABLE IF NOT EXISTS schema_migrations "
                         "(version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)")
        applied = {row["version"] for row in database.execute("SELECT version FROM schema_migrations")}
        for path in migrations:
            version = int(path.name.split("_")[0])
            if version in applied:
                continue
            database.execute(path.read_text())
            database.execute("INSERT INTO schema_migrations VALUES (%s,%s,%s)",
                             (version, path.name, datetime.now(timezone.utc).isoformat()))
        # Schema creation, imported rows, and this marker commit together.
        if 0 not in applied:
            if legacy.is_symlink() or (explicit_source and not legacy.is_file()):
                raise ValueError("Missing or unsafe legacy SQLite source")
            if legacy.exists():
                import_legacy(database, legacy, migrations)
            database.execute("INSERT INTO schema_migrations VALUES (0,%s,%s)",
                             ("postgres-initialization", datetime.now(timezone.utc).isoformat()))
