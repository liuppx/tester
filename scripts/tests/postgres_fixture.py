"""Private per-test schemas on a PostgreSQL test database."""
import os
from pathlib import Path
import uuid

import tester_database
from psycopg import sql
from psycopg.conninfo import make_conninfo


def isolated_database(test, directory):
    dsn = os.environ.get("TESTER_TEST_POSTGRES_DSN")
    if not dsn:
        raise RuntimeError("Set TESTER_TEST_POSTGRES_DSN to a dedicated PostgreSQL test database")
    schema = "tester_test_" + uuid.uuid4().hex
    with tester_database.psycopg.connect(dsn) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))

    def cleanup():
        with tester_database.psycopg.connect(dsn) as admin:
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))

    test.addCleanup(cleanup)
    config = Path(directory) / "postgresql.conf"
    config.touch(mode=0o600)
    config.write_text(make_conninfo(dsn, options="-c search_path=" + schema))
    return str(config)
