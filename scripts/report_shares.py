"""Issue and verify short-lived bearer links scoped to one published report."""

from datetime import datetime, timedelta, timezone
import hashlib
import re
import secrets
import sys
from pathlib import Path, PurePosixPath

SCRIPTS = Path(__file__).resolve().parent

TOKEN_PATTERN = re.compile(r"[A-Za-z0-9_-]{43}")
SHARE_ID_PATTERN = re.compile(r"[A-Za-z0-9_-]{20,64}")
RUN_PATTERN = re.compile(r"\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}[+-]\d{4}")
PROJECT_PATTERN = re.compile(r"[a-z0-9_-]{1,64}")


def token_digest(token: str) -> str:
    return hashlib.sha256(token.encode("ascii")).hexdigest()


def report_storage_path(run: str, project: str = "") -> str:
    if not RUN_PATTERN.fullmatch(run):
        raise ValueError("Invalid report run")
    if project:
        if not PROJECT_PATTERN.fullmatch(project):
            raise ValueError("Invalid report project")
        return f"projects/{project}/runs/{run}"
    return f"runs/{run}"


def issue_report_share(storage_path: str, connection_file, ttl_days: int = 30) -> dict:
    """Create an independently revocable share grant for a published report scope."""
    path = PurePosixPath(storage_path)
    parts = path.parts
    valid = (
        len(parts) == 2 and parts[0] == "runs" and RUN_PATTERN.fullmatch(parts[1])
    ) or (
        len(parts) == 4 and parts[0] == "projects" and PROJECT_PATTERN.fullmatch(parts[1])
        and parts[2] == "runs" and RUN_PATTERN.fullmatch(parts[3])
    )
    if not valid or str(path) != storage_path:
        raise ValueError("Invalid report share scope")
    if not 1 <= ttl_days <= 365:
        raise ValueError("Report share lifetime must be between 1 and 365 days")

    sys.path.insert(0, str(SCRIPTS))
    import tester_database
    token = secrets.token_urlsafe(32)
    share_id = secrets.token_urlsafe(18)
    created_at = datetime.now(timezone.utc)
    expires_at = created_at + timedelta(days=ttl_days)
    with tester_database.connect(connection_file) as database:
        database.execute(
            "DELETE FROM tester_report_shares WHERE expires_at<=%s OR revoked_at IS NOT NULL",
            (created_at.isoformat(),),
        )
        database.execute(
            """INSERT INTO tester_report_shares(id,digest,storage_path,created_at,expires_at,revoked_at)
               VALUES(%s,%s,%s,%s,%s,NULL)""",
            (share_id, token_digest(token), storage_path,
             created_at.isoformat(), expires_at.isoformat()),
        )
    return {"id": share_id, "token": token, "storage_path": storage_path,
            "expires_at": expires_at.isoformat()}


def lookup_report_share(share_id: str, token: str, connection_file):
    sys.path.insert(0, str(SCRIPTS))
    import tester_database
    if not SHARE_ID_PATTERN.fullmatch(share_id) or not TOKEN_PATTERN.fullmatch(token):
        return None
    with tester_database.connect(connection_file) as database:
        row = database.execute(
            """SELECT storage_path,expires_at FROM tester_report_shares
               WHERE id=%s AND digest=%s AND revoked_at IS NULL AND expires_at>%s""",
            (share_id, token_digest(token), datetime.now(timezone.utc).isoformat()),
        ).fetchone()
    return row
