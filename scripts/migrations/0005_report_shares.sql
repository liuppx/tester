CREATE TABLE tester_report_shares (
    id TEXT PRIMARY KEY,
    digest TEXT UNIQUE NOT NULL,
    storage_path TEXT NOT NULL,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    revoked_at TEXT
);

CREATE INDEX tester_report_shares_expiry_idx ON tester_report_shares(expires_at);
CREATE INDEX tester_report_shares_scope_idx ON tester_report_shares(storage_path);
