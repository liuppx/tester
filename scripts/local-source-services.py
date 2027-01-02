#!/usr/bin/env python3
"""Run selected community services directly from source checkouts.

The manager leaves shared middleware running. It requires middleware to be
ready, materializes detached worktrees at community main or a verified merged
PR head, starts product processes from those worktrees, and records exactly what
it started so the test runner can stop them afterwards.
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import re
import secrets
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
from urllib.parse import unquote, urlparse, urlunparse
from urllib.request import Request, urlopen
from uuid import uuid4

from local_test_readiness import DEFAULT_CONFIG, LOOPBACK_HOSTS, configured_source_remote, read_env, select_projects
import project_ai_fixture
import project_evidence
from tester_analysis import read_object, validated_commit


ROOT = Path(__file__).resolve().parents[1]
DEFAULT_RUNTIME = Path(os.environ.get("TESTER_LOCAL_RUNTIME_DIR", "/data/test-results-private/control/local-source"))
DEFAULT_SOURCE_ROOT = Path(os.environ.get("TESTER_SOURCE_ROOT", "/root/code"))
DEFAULT_PORTS = {
    "NODE_BASE_URL": 8991, "NODE_API_URL": 8100,
    "ROUTER_BASE_URL": 3011, "ROUTER_WEB_URL": 5181,
    "WAREHOUSE_BASE_URL": 5125, "WAREHOUSE_WEBDAV_URL": 6065, "WAREHOUSE_ADMIN_URL": 6066,
    "CHAT_BASE_URL": 3020,
    "MARKETPLACE_LOCAL_BASE_URL": 5080,
    "SOCIAL_BASE_URL": 8888, "SOCIAL_WEB_URL": 8053, "SOCIAL_IDENTITY_URL": 8901,
    "SOCIAL_SERVER_PORT": 8878, "SOCIAL_RTC_PORT": 8890,
    "PROJECT_BASE_URL": 2222,
    "KNOWLEDGE_API_URL": 8000, "KNOWLEDGE_BASE_URL": 5113,
    "ORCHESTRATOR_API_URL": 3900, "ORCHESTRATOR_BASE_URL": 5174,
}
MIDDLEWARE_NAMES = {"postgresql", "redis", "mysql", "mailpit"}
SOCIAL_BACKEND_SERVICES = {"social-platform", "social-server", "social-rtc", "social-identity"}
BUILD_CACHE_SCHEMA = "1"


def tcp_ready(host: str, port: int, timeout: float = 1.0) -> bool:
    try:
        with socket.create_connection((host, port), timeout=timeout):
            return True
    except OSError:
        return False


def private_yaml_copy(source: Path, target: Path, updates: dict[str, dict[str, str | int | list[str]]]) -> None:
    """Change selected config keys while preserving all other private settings."""
    lines = source.read_text(encoding="utf-8").splitlines()
    for section, values in updates.items():
        start, end, indent = 0, len(lines), ""
        for part in section.split("."):
            header = next((index for index in range(start, end)
                           if re.match(rf"^{indent}{re.escape(part)}:\s*(?:#.*)?$", lines[index])), None)
            if header is None:
                raise RuntimeError(f"required local config section is missing: {section}")
            start = header + 1
            end = next((index for index in range(start, end) if re.match(rf"^{indent}[^\s#]", lines[index])), end)
            indent += "  "
        for key, value in values.items():
            match_at = next((index for index in range(start, end)
                             if re.match(rf"^{indent}{re.escape(key)}:\s*", lines[index])), None)
            rendered = f"{indent}{key}: {json.dumps(value)}"
            if match_at is None:
                lines.insert(start, rendered)
                end += 1
            else:
                value_end = match_at + 1
                if isinstance(value, list):
                    for index in range(value_end, end):
                        if re.match(rf"^{indent}\s*-\s", lines[index]):
                            value_end = index + 1
                        elif lines[index].strip() and not lines[index].lstrip().startswith("#"):
                            break
                lines[match_at:value_end] = [rendered]
                end -= value_end - match_at - 1
    target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    target.write_text("\n".join(lines) + "\n", encoding="utf-8")
    target.chmod(0o600)


def replace_loopback_ports(source: Path, target: Path, ports: dict[str, int]) -> None:
    text = source.read_text(encoding="utf-8")
    for key, old in DEFAULT_PORTS.items():
        new = ports.get(key)
        if new and new != old:
            text = re.sub(rf"(localhost|127\.0\.0\.1):{old}(\b)", rf"127.0.0.1:{new}\2", text)
    target.write_text(text, encoding="utf-8")
    target.chmod(0o600)


def yaml_scalar(path: Path, section: str, key: str) -> str:
    active = False
    for line in path.read_text(encoding="utf-8").splitlines():
        if re.match(rf"^{re.escape(section)}:\s*$", line):
            active = True
            continue
        if active and re.match(r"^\S[^:]*:\s*", line):
            break
        if active and re.match(rf"^\s+{re.escape(key)}:\s*", line):
            value = line.split(":", 1)[1].strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "\"'":
                value = value[1:-1]
            return value
    raise RuntimeError(f"required local config value is missing: {section}.{key}")


def dsn_with_database(dsn: str, database: str) -> str:
    parsed = urlparse(dsn)
    if parsed.scheme not in {"postgres", "postgresql"} or not parsed.hostname or not parsed.username:
        raise RuntimeError("Router local-source mode requires a PostgreSQL sql_dsn")
    if not re.fullmatch(r"tester_router_e2e_[a-f0-9]{8}", database):
        raise RuntimeError("invalid isolated Router database name")
    return urlunparse(parsed._replace(path="/" + database))


def router_fixture_env(sources: dict[str, Path], database: str, url: str) -> dict[str, str]:
    config = sources["router"] / "config.yaml"
    dsn = urlparse(yaml_scalar(config, "database", "sql_dsn"))
    if (dsn.hostname not in {"127.0.0.1", "localhost", "::1"} or dsn.path != "/" + database
            or not dsn.username or not dsn.password or not re.fullmatch(r"tester_router_e2e_[a-f0-9]{8}", database)):
        raise RuntimeError("Router fixtures require the newly created loopback PostgreSQL database")
    fixture = {
        "ENABLED": "true", "DATABASE_DISPOSABLE": "true", "ALLOWED_ROUTER_URL": url,
        "DB_ENGINE": "postgres", "DB_HOST": dsn.hostname, "DB_PORT": str(dsn.port or 5432),
        "DB_NAME": database, "DB_USER": unquote(dsn.username), "DB_PASSWORD": unquote(dsn.password),
    }
    env = {f"ROUTER_{suite}_E2E_{key}": value for suite in ("RESPONSES", "GROUP_ROUTE")
           for key, value in fixture.items()}
    # Payment overlays must use the same revisions as this run's services.
    env["ROUTER_REPO_PATH"] = str(sources["router"].resolve())
    env["NODE_REPO_PATH"] = str(sources["node"].resolve())
    return env


def grant_project_test_role(cwd: Path, env: dict[str, str], project_url: str, fixture: dict[str, str]) -> None:
    """Register an ordinary member in the disposable instance, then grant that member the role."""
    target = urlparse(project_url)
    if target.scheme != "http" or target.hostname not in LOOPBACK_HOSTS or not target.port:
        raise RuntimeError("Project fixtures require a loopback Project URL")
    body = json.dumps({
        "type": "reg", "email": fixture["PROJECT_TEST_MEMBER_EMAIL"], "password": fixture["PROJECT_TEST_MEMBER_PASSWORD"],
    }).encode()
    request = Request(project_url.rstrip("/") + "/api/users/login", data=body,
                      headers={"Content-Type": "application/json"})
    with urlopen(request, timeout=30) as response:
        registered = json.load(response)
    if registered.get("ret") != 1 or not registered.get("data", {}).get("userid"):
        raise RuntimeError("Could not register the Project test member")
    userid = int(registered["data"]["userid"])
    subprocess.run(
        ["./cmd", "ensure-admin", f"--userid={userid}"], cwd=cwd, env=env, check=True,
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60,
    )


def local_router_identity_callback_url(router_url: str) -> str:
    parsed = urlparse(router_url)
    if parsed.scheme != "http" or parsed.hostname not in LOOPBACK_HOSTS or not parsed.port:
        raise RuntimeError("Router identity callback requires a loopback Router URL")
    return router_url.rstrip("/") + "/api/v1/public/oauth/identity/callback"


def configure_router_identity_callback(config: Path, router_url: str) -> str:
    callback_url = local_router_identity_callback_url(router_url)
    private_yaml_copy(config, config, {"identity": {"callback_url": callback_url}})
    return callback_url


def should_update_node_identity_redirect(projects: list[str]) -> bool:
    return "router" in projects


def should_create_node_fixture(services: list[str]) -> bool:
    return "node-api" in services


def configure_router_e2e_rate_limits(config: Path) -> None:
    """Keep the local full-suite API budget clear of functional test traffic.

    The Router browser suite loads several API-backed views and performs real
    wallet challenge/verify flows in bursts from loopback. Product rate-limit
    behavior has dedicated isolated fixtures, so the main E2E instance uses a
    wider budget to avoid cross-test interference during a full regression run.
    """
    private_yaml_copy(config, config, {
        "rate_limit": {
            "critical_rate_limit": 10_000,
            "critical_rate_limit_duration_seconds": 2,
            "global_api_rate_limit": 10_000,
            "global_api_rate_limit_duration_seconds": 180,
        },
    })


def start_router_redis_fixture(database: str, started: list[dict], image: str) -> str:
    name = database.replace("tester_router_e2e_", "tester-router-redis-")
    subprocess.run(
        ["docker", "run", "--detach", "--rm", "--name", name, "--publish", "127.0.0.1::6379",
         image, "redis-server", "--save", "", "--appendonly", "no"],
        check=True, stdout=subprocess.DEVNULL,
    )
    started.append({"name": "router-redis", "container": name})
    address = subprocess.check_output(["docker", "port", name, "6379/tcp"], text=True).strip()
    host, port = address.rsplit(":", 1)
    if host != "127.0.0.1" or not port.isdecimal():
        raise RuntimeError("Router Redis fixture must listen on loopback")
    url = f"redis://{address}"
    wait_port(url, timeout=15)
    return url


def create_router_test_database(source_config: Path, database: str) -> None:
    dsn = yaml_scalar(source_config, "database", "sql_dsn")
    owner = urlparse(dsn).username
    if not owner or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", owner):
        raise RuntimeError("Router database owner is not a safe PostgreSQL role name")
    sql = f'CREATE DATABASE "{database}" OWNER "{owner}"'
    result = subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "$1"', "sh", sql],
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    if result.returncode:
        raise RuntimeError("could not create isolated Router E2E database; check the PostgreSQL owner role and permissions")


def drop_router_test_database(database: str) -> None:
    if not re.fullmatch(r"tester_router_e2e_[a-f0-9]{8}", database):
        return
    sql = f'DROP DATABASE IF EXISTS "{database}" WITH (FORCE)'
    subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "$1"', "sh", sql],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=False,
        timeout=30,
    )


def run_router_migrations(repo: Path, config: Path, logs: Path) -> None:
    with (logs / "router-migrate.log").open("a", encoding="utf-8") as stream:
        try:
            subprocess.run(
                ["build/router", "--mode", "migrate", "--config", str(config), "--log-dir", str(logs / "router-migrate")],
                cwd=repo, stdout=stream, stderr=subprocess.STDOUT, check=True, timeout=300,
            )
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired) as error:
            raise RuntimeError(f"Router migration failed; see {logs / 'router-migrate.log'}") from error


def run_router_migrations_concurrently(repo: Path, config: Path, logs: Path) -> None:
    commands = [
        ["build/router", "--mode", "migrate", "--config", str(config), "--log-dir", str(logs / "router-migrate")]
        for _ in range(2)
    ]
    streams = [(logs / f"router-migrate-concurrent-{index}.log").open("a", encoding="utf-8") for index in (1, 2)]
    processes = []
    try:
        for command, stream in zip(commands, streams):
            processes.append(subprocess.Popen(command, cwd=repo, stdout=stream, stderr=subprocess.STDOUT))
        deadline = time.monotonic() + 300
        while time.monotonic() < deadline and any(process.poll() is None for process in processes):
            time.sleep(0.25)
        if any(process.poll() is None for process in processes):
            raise RuntimeError("concurrent Router migrations did not complete within 300s")
        failures = [process.returncode for process in processes if process.returncode != 0]
        if failures:
            raise RuntimeError("concurrent Router migration failed; see router-migrate-concurrent logs")
    finally:
        for process in processes:
            if process.poll() is None:
                process.kill()
                process.wait()
        for stream in streams:
            stream.close()


def verify_router_api_migration_gate(repo: Path, config: Path, logs: Path, port: int) -> None:
    with (logs / "router-api-before-migration.log").open("a", encoding="utf-8") as stream:
        result = subprocess.run(
            ["build/router", "--mode", "api", "--config", str(config), "--port", str(port)],
            cwd=repo, stdout=stream, stderr=subprocess.STDOUT, check=False, timeout=60,
        )
    if result.returncode == 0:
        raise RuntimeError(f"Router API started before its database migrations were applied; see {logs / 'router-api-before-migration.log'}")
    if tcp_ready("127.0.0.1", port):
        raise RuntimeError(f"Router API opened its listener before its database migrations were applied; see {logs / 'router-api-before-migration.log'}")


def wait_process_log(process: subprocess.Popen, log_path: Path, marker: str, name: str) -> None:
    timeout = int(os.environ.get("TESTER_LOCAL_SERVICE_START_TIMEOUT", "300"))
    deadline = time.time() + timeout
    while time.time() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"{name} exited during startup; see {log_path}")
        if log_path.is_file() and marker in log_path.read_text(encoding="utf-8", errors="replace"):
            return
        time.sleep(0.25)
    raise RuntimeError(f"{name} did not become ready within {timeout}s; see {log_path}")


def create_warehouse_test_database(source_config: Path, database: str) -> None:
    if not re.fullmatch(r"tester_warehouse_e2e_[a-f0-9]{8}", database):
        raise RuntimeError("invalid isolated Warehouse database name")
    host = yaml_scalar(source_config, "database", "host")
    port = yaml_scalar(source_config, "database", "port")
    owner = yaml_scalar(source_config, "database", "username")
    if host not in LOOPBACK_HOSTS or port != "5432" or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", owner):
        raise RuntimeError("Warehouse local-source mode requires a loopback PostgreSQL database and a safe owner role")
    sql = f'CREATE DATABASE "{database}" OWNER "{owner}"'
    result = subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "$1"', "sh", sql],
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    if result.returncode:
        raise RuntimeError("could not create isolated Warehouse E2E database; check PostgreSQL owner role and permissions")


def drop_warehouse_test_database(database: str, worktree: Path | None = None) -> None:
    if not re.fullmatch(r"tester_warehouse_e2e_[a-f0-9]{8}", database):
        return
    sql = f'DROP DATABASE IF EXISTS "{database}" WITH (FORCE)'
    subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1 -c "$1"', "sh", sql],
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        check=True,
        timeout=30,
    )
    if worktree is not None:
        data_dir = worktree / "data" / database
        if data_dir.exists():
            shutil.rmtree(data_dir)


def node_test_database(database: str, sql: str, *, connect_to_fixture: bool = False) -> None:
    if not re.fullmatch(r"tester_node_e2e_[a-f0-9]{16}", database):
        raise RuntimeError("invalid isolated Node database name")
    result = subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -c "$2"',
         "sh", database if connect_to_fixture else "postgres", sql],
        capture_output=True,
        text=True,
        timeout=30,
        check=False,
    )
    if result.returncode:
        raise RuntimeError("isolated Node database operation failed")


def start_node_fixture(
    repository: Path, original: Path, runtime: Path, database: str,
    chat_policy: dict[str, list[dict[str, str]]] | None = None,
) -> tuple[Path, str]:
    fixture = runtime / "node-fixtures" / database
    fixture.mkdir(parents=True, mode=0o700)
    try:
        result = subprocess.run(
            ["node", str(ROOT / "scripts/node-test-vault.cjs"), str(repository), str(original / "config.js"), str(fixture)],
            capture_output=True,
            text=True,
            timeout=30,
            check=False,
        )
        if result.returncode:
            raise RuntimeError("could not initialize the isolated Node vault from the local Node test configuration")
        credentials = json.loads(result.stdout)
        owner = credentials["owner"]
        if not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", owner):
            raise RuntimeError("Node database owner is not a safe PostgreSQL role name")
        # The runtime can be nested under Tester's ES module package.
        config = fixture / "config.cjs"
        overrides = {
            "database": {"database": database},
            "secrets": {"file": str(fixture / "secrets.enc.json"), "passwordFile": str(fixture / "password")},
            "audit": {"approvers": [], "requiredApprovals": 1},
            "chatPolicy": chat_policy,
        }
        config.write_text(
            "const source = require(" + json.dumps(str(repository / "config.js")) + ");\n"
            "const overrides = " + json.dumps(overrides) + ";\n"
            "const ucan = source.issuer?.ucan;\n"
            "const parse = value => typeof value === 'string' ? JSON.parse(value || 'null') : value;\n"
            "const policy = overrides.chatPolicy && { ...ucan, "
            "allowedAudiences: [...new Set([...(parse(ucan?.allowedAudiences) || []), ...Object.keys(overrides.chatPolicy)])], "
            "allowedCapabilitiesByAudience: { ...parse(ucan?.allowedCapabilitiesByAudience), ...overrides.chatPolicy } };\n"
            "module.exports = { ...source, "
            "issuer: policy ? { ...source.issuer, ucan: policy } : source.issuer, "
            "database: { ...source.database, ...overrides.database }, "
            "secrets: { ...source.secrets, ...overrides.secrets }, "
            "audit: { ...source.audit, ...overrides.audit } };\n",
            encoding="utf-8",
        )
        config.chmod(0o600)
        node_test_database(database, f'CREATE DATABASE "{database}" OWNER "{owner}"')
        return config, credentials["admin"]
    except Exception:
        shutil.rmtree(fixture)
        raise


def stop_node_fixture(runtime: Path, database: str) -> None:
    node_test_database(database, f'DROP DATABASE IF EXISTS "{database}" WITH (FORCE)')
    shutil.rmtree(runtime / "node-fixtures" / database, ignore_errors=True)


def sql_quote(value: str) -> str:
    return "'" + value.replace("'", "''") + "'"


def seed_warehouse_fixture_user(source_config: Path, database: str, username: str, password: str, wallet: str) -> None:
    """Create the password/basic-auth identity after Warehouse migrations run."""
    if not re.fullmatch(r"tester_warehouse_e2e_[a-f0-9]{8}", database):
        raise RuntimeError("invalid isolated Warehouse database name")
    hash_result = subprocess.run(
        ["htpasswd", "-niBC", "10", ""],
        input=password + "\n",
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    if hash_result.returncode != 0 or ":" not in hash_result.stdout:
        raise RuntimeError("could not generate the disposable Warehouse password hash")
    password_hash = hash_result.stdout.split(":", 1)[1].strip()
    if not password_hash.startswith("$2"):
        raise RuntimeError("htpasswd did not return a bcrypt password hash")
    host = yaml_scalar(source_config, "database", "host")
    port = yaml_scalar(source_config, "database", "port")
    owner = yaml_scalar(source_config, "database", "username")
    if host not in LOOPBACK_HOSTS or port != "5432" or not re.fullmatch(r"[A-Za-z_][A-Za-z0-9_]*", owner):
        raise RuntimeError("Warehouse fixture requires a loopback PostgreSQL database and safe owner role")
    sql = (
        "INSERT INTO users "
        "(id, username, password, identity_did, wallet_address, email, directory, permissions, quota, used_space, created_at, updated_at) "
        f"VALUES ({sql_quote('tester-warehouse-e2e-user')}, {sql_quote(username)}, {sql_quote('{bcrypt}' + password_hash)}, "
        f"NULL, {sql_quote(wallet)}, NULL, {sql_quote(username)}, 'CRUD', 0, 0, NOW(), NOW()) "
        "ON CONFLICT (username) DO NOTHING"
    )
    result = subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -c "$2"', "sh", database, sql],
        capture_output=True,
        text=True,
        check=False,
        timeout=30,
    )
    if result.returncode:
        raise RuntimeError("could not seed the disposable Warehouse E2E user")


def require_local_origin(url: str, label: str) -> None:
    try:
        parsed = urlparse(url)
        valid = (parsed.scheme == "http" and parsed.hostname in LOOPBACK_HOSTS and parsed.port
                 and parsed.username is None and parsed.password is None and not parsed.query
                 and not parsed.fragment and not parsed.params and parsed.path in ("", "/"))
    except ValueError:
        valid = False
    if not valid:
        raise RuntimeError(f"{label} must use a local loopback URL")


def create_warehouse_s3_credential(base_url: str, username: str, password: str,
                                   root_path: str) -> tuple[str, str]:
    """Issue a disposable, path-scoped S3 credential through local Warehouse."""
    require_local_origin(base_url, "Warehouse API")
    project = re.fullmatch(r"/services/project/e2e-[a-f0-9]{16}", root_path)
    if not username or not password or (not project and root_path != "/services/social/attachments"):
        raise RuntimeError("invalid local Warehouse credential fixture")

    def post(path: str, payload: dict, token: str | None = None) -> dict:
        headers = {"Content-Type": "application/json"}
        if token:
            headers["Authorization"] = f"Bearer {token}"
        request = Request(base_url.rstrip("/") + path,
                          data=json.dumps(payload).encode("utf-8"), headers=headers, method="POST")
        try:
            with urlopen(request, timeout=20) as response:
                value = json.load(response)
        except (OSError, ValueError) as error:
            raise RuntimeError("could not provision the local Warehouse credential") from error
        if not isinstance(value, dict):
            raise RuntimeError("Warehouse returned an invalid credential response")
        return value

    login = post("/api/v1/public/auth/password/login", {"username": username, "password": password})
    token = login.get("data", {}).get("token") if isinstance(login.get("data"), dict) else None
    if not isinstance(token, str) or not token:
        raise RuntimeError("could not authenticate the isolated Warehouse fixture user")
    credential = post("/api/v1/public/s3/credentials/create", {
        "name": "tester-project-e2e" if project else "tester-social-e2e",
        "rootPath": root_path,
        "permissions": ["read", "create", "update", "delete"],
    }, token)
    access_key = credential.get("accessKeyId")
    secret_key = credential.get("secret")
    if project and credential.get("rootPath") != root_path:
        raise RuntimeError("Warehouse returned an unexpected Project credential scope")
    if not isinstance(access_key, str) or not re.fullmatch(r"AK[A-Za-z0-9_-]{6,}", access_key):
        raise RuntimeError("Warehouse returned an invalid S3 access key")
    if not isinstance(secret_key, str) or len(secret_key) < 32:
        raise RuntimeError("Warehouse returned an invalid S3 secret")
    return access_key, secret_key


def project_warehouse_environment(api_url: str, s3_endpoint: str,
                                  username: str, password: str) -> dict[str, str]:
    """Only the Project server receives these values, never the browser or run manifest."""
    require_local_origin(s3_endpoint, "Warehouse S3")
    prefix = "project/e2e-" + secrets.token_hex(8)
    access, secret = create_warehouse_s3_credential(api_url, username, password, "/services/" + prefix)
    return {
        "FILE_STORAGE_DISK": "s3", "S3_ENDPOINT": s3_endpoint.rstrip("/"),
        "S3_BUCKET": "services", "S3_PREFIX": prefix, "S3_REGION": "us-east-1",
        "S3_ACCESS_KEY_ID": access, "S3_SECRET_ACCESS_KEY": secret,
        "S3_PATH_STYLE": "true", "S3_URL": "",
    }


def verify_project_warehouse(repo: Path, env: dict[str, str]) -> None:
    """Check the signed S3 path using Project's own storage adapter before running any cases."""
    require_local_origin(env.get("S3_ENDPOINT", ""), "Warehouse S3")
    if not re.fullmatch(r"project/e2e-[a-f0-9]{16}", env.get("S3_PREFIX", "")):
        raise RuntimeError("Project requires a disposable Warehouse prefix")
    if (env.get("FILE_STORAGE_DISK") != "s3" or env.get("S3_BUCKET") != "services"
            or env.get("S3_PATH_STYLE") != "true" or not env.get("S3_ACCESS_KEY_ID")
            or not env.get("S3_SECRET_ACCESS_KEY")):
        raise RuntimeError("Project requires isolated Warehouse S3 configuration")
    probe = r"""
    use App\Services\PersistentStorage as Storage;
    require 'vendor/autoload.php';
    $app = require 'bootstrap/app.php';
    $app->make(Illuminate\Contracts\Console\Kernel::class)->bootstrap();
    $s3 = config('filesystems.disks.s3');
    if (!Storage::usesS3() || $s3['bucket'] !== 'services' || !$s3['use_path_style_endpoint']
        || $s3['endpoint'] !== getenv('S3_ENDPOINT') || $s3['root'] !== getenv('S3_PREFIX')
        || $s3['key'] !== getenv('S3_ACCESS_KEY_ID') || $s3['secret'] !== getenv('S3_SECRET_ACCESS_KEY')) {
        exit(1);
    }
    $key = 'uploads/file/probe-' . bin2hex(random_bytes(16));
    $body = random_bytes(64);
    Storage::putContent($key, $body);
    try {
        $ok = Storage::size($key) === strlen($body) && Storage::getContent($key) === $body
            && in_array($key, Storage::listFiles('uploads/file/'), true);
    } finally {
        Storage::delete($key);
    }
    exit($ok && !Storage::exists($key) ? 0 : 1);
    """
    # SDK failures may include request details. Never copy them into public run output.
    try:
        result = subprocess.run(["./cmd", "php", "-r", probe], cwd=repo, env=env, timeout=60,
                                stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    except (OSError, subprocess.TimeoutExpired):
        raise RuntimeError("Project Warehouse S3 check could not complete within 60 seconds") from None
    if result.returncode:
        raise RuntimeError("Project Warehouse S3 check failed; verify path-style access, credential scope and storage settings")


def project_office_environment(project_url: str, settings: dict[str, str]) -> dict[str, str]:
    if settings.get("PROJECT_ONLYOFFICE_E2E") != "1":
        return {}
    require_local_origin(project_url, "Project")
    office = settings.get("PROJECT_ONLYOFFICE_URL") or "http://127.0.0.1:18088"
    require_local_origin(office, "ONLYOFFICE")
    office = office.rstrip("/")
    return {
        "OFFICE_ENABLED": "true",
        "OFFICE_PUBLIC_API_URL": office + "/web-apps/apps/api/documents/api.js",
        "OFFICE_INTERNAL_DOCUMENT_BASE": office,
        "OFFICE_INTERNAL_API_BASE": f"http://host.docker.internal:{urlparse(project_url).port}/api",
    }


def social_warehouse_environment(s3_endpoint: str, public_api_url: str,
                                 access_key: str, secret_key: str) -> dict[str, str]:
    """Build Social's local Warehouse S3 settings from batch-local endpoints."""
    for label, value in (("S3 endpoint", s3_endpoint), ("Social public API URL", public_api_url)):
        require_local_origin(value, f"Social {label}")
    if not access_key or not secret_key:
        raise RuntimeError("Social Warehouse S3 credentials are missing")
    return {
        "SOCIAL_WAREHOUSE_ENDPOINT": s3_endpoint,
        "SOCIAL_WAREHOUSE_REGION": "us-east-1",
        "SOCIAL_WAREHOUSE_BUCKET": "services",
        "SOCIAL_WAREHOUSE_PREFIX": "social/attachments",
        "SOCIAL_WAREHOUSE_ACCESS_KEY": access_key,
        "SOCIAL_WAREHOUSE_SECRET_KEY": secret_key,
        "SOCIAL_PUBLIC_API_URL": public_api_url,
    }


def router_identity_application_insert_sql(app_id: str, callback_url: str) -> str:
    if not re.fullmatch(r"[0-9a-fA-F-]{36}", app_id):
        raise RuntimeError("Node identity app id is not a UUID")
    if not re.fullmatch(r"http://127\.0\.0\.1:[0-9]{2,5}/api/v1/public/oauth/identity/callback", callback_url):
        raise RuntimeError("local Router identity callback must target loopback")
    return node_identity_application_insert_sql(app_id, callback_url, "router", {})


def node_identity_application_insert_sql(app_id: str, callback_url: str, product: str, policy: dict[str, list[dict[str, str]]]) -> str:
    """Build an identity client row for the disposable Node test database."""
    name = f"Tester {product.title()} E2E"
    columns = (
        "uid, did, version, owner, owner_name, network, address, name, description, code, "
        "location, service_codes, redirect_uris, ucan_audience, ucan_capabilities, avatar, "
        "created_at, updated_at, signature, code_package_path, status, is_online"
    )
    values = (
        sql_quote(app_id),
        sql_quote(f"did:yeying:tester:{product}-e2e"),
        "1",
        sql_quote("0x0000000000000000000000000000000000000001"),
        sql_quote(name),
        sql_quote("local-e2e"),
        sql_quote("0x0000000000000000000000000000000000000001"),
        sql_quote(name),
        sql_quote(f"Ephemeral identity client for local {product.title()} E2E"),
        sql_quote(f"tester-{product}-e2e"),
        sql_quote(""),
        sql_quote("[]"),
        sql_quote(callback_url),
        sql_quote(json.dumps(list(policy)) if policy else ""),
        sql_quote(json.dumps(policy) if policy else ""),
        sql_quote(""),
        sql_quote(""),
        sql_quote(""),
        sql_quote(""),
        sql_quote(""),
        sql_quote("BUSINESS_STATUS_ONLINE"),
        "true",
    )
    return f"INSERT INTO node.applications ({columns}) VALUES ({', '.join(values)})"


def chat_identity_policy(app_id: str, urls: dict[str, str]) -> dict[str, list[dict[str, str]]]:
    capability = f"app:all:{app_id}"
    router_url = urls["ROUTER_BASE_URL"]
    warehouse_url = urls["WAREHOUSE_WEBDAV_URL"]
    return {
        f"did:web:{urlparse(router_url).netloc}": [{"with": capability, "can": "invoke"}],
        f"did:web:{urlparse(warehouse_url).netloc}": [{"with": capability, "can": action} for action in ("read", "write")],
    }


def configure_chat_identity(database: str, urls: dict[str, str], app_id: str, policy: dict) -> dict[str, str]:
    callback_url = urls["CHAT_BASE_URL"] + "/central-ucan-callback.html"
    redirects = [callback_url, urls["CHAT_ACCESS_CODE_BASE_URL"] + "/central-ucan-callback.html"]
    node_test_database(database, node_identity_application_insert_sql(app_id, json.dumps(redirects), "chat", policy), connect_to_fixture=True)
    return {
        "CHAT_APPLICATION_UID": app_id,
        "CENTRAL_UCAN_AUTH_BASE_URL": urls["NODE_API_URL"],
        "CENTRAL_UCAN_REDIRECT_URI": callback_url,
        "ROUTER_BACKEND_URL": urls["ROUTER_BASE_URL"],
        "WEBDAV_BACKEND_BASE_URL": urls["WAREHOUSE_WEBDAV_URL"],
    }


def configure_chat_backend_trust(sources: dict[str, Path], urls: dict[str, str]) -> None:
    node_url = urls["NODE_API_URL"]
    with urlopen(f"{node_url}/api/v1/public/auth/central/issuer", timeout=10) as response:
        issuer = json.load(response)["data"]
    issuer_did = issuer.get("issuerDid", "")
    if not issuer.get("ready") or not re.fullmatch(r"did:key:z[1-9A-HJ-NP-Za-km-z]+", issuer_did):
        raise RuntimeError("local Node cannot issue the UCAN required by Chat")
    router_config = sources["router"] / "config.yaml"
    private_yaml_copy(router_config, router_config, {"ucan": {
        "aud": f"did:web:{urlparse(urls['ROUTER_BASE_URL']).netloc}", "trusted_issuer_dids": [issuer_did],
    }})
    warehouse_config = sources["warehouse"] / "config.yaml"
    private_yaml_copy(warehouse_config, warehouse_config, {
        "web3.ucan": {
            "audience": f"did:web:{urlparse(urls['WAREHOUSE_WEBDAV_URL']).netloc}",
            "trusted_issuer_dids": [issuer_did],
        },
        "cors": {
            "allowed_origins": [urls["CHAT_BASE_URL"], urls["CHAT_ACCESS_CODE_BASE_URL"], urls["WAREHOUSE_BASE_URL"]],
        },
    })


def update_node_identity_redirect(app_id: str, callback_url: str, database: str) -> dict[str, str | bool]:
    """Register the isolated Router callback in the disposable Node database."""
    if not re.fullmatch(r"tester_node_e2e_[a-f0-9]{16}", database or ""):
        raise RuntimeError("invalid local Node database name")
    where = f"uid = {sql_quote(app_id)}"
    query = f"SELECT 'present' || E'\\t' || COALESCE(redirect_uris, '') FROM node.applications WHERE {where}"
    result = subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d "$1" -At -v ON_ERROR_STOP=1 -c "$2"', "sh", database, query],
        capture_output=True, text=True, check=False, timeout=30,
    )
    if result.returncode:
        raise RuntimeError("could not inspect the Node identity application in the local database")
    if not result.stdout.strip():
        insert = router_identity_application_insert_sql(app_id, callback_url)
        result = subprocess.run(
            ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -c "$2"', "sh", database, insert],
            capture_output=True, text=True, check=False, timeout=30,
        )
        if result.returncode:
            raise RuntimeError("could not seed the ephemeral Node identity application for Router E2E")
        return {"database": database, "app_id": app_id, "previous": "", "callback": callback_url, "created": True}
    marker, previous = result.stdout.rstrip("\n").split("\t", 1)
    if marker != "present":
        raise RuntimeError("could not read the Node identity application's redirect URI")
    update = f"UPDATE node.applications SET redirect_uris = {sql_quote(callback_url)} WHERE {where}"
    result = subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -c "$2"', "sh", database, update],
        capture_output=True, text=True, check=False, timeout=30,
    )
    if result.returncode:
        raise RuntimeError("could not register the isolated Router identity callback")
    return {"database": database, "app_id": app_id, "previous": previous, "callback": callback_url, "created": False}


def restore_node_identity_redirect(update: dict[str, str | bool]) -> None:
    database = update.get("database", "")
    app_id = update.get("app_id", "")
    previous = update.get("previous", "")
    if not re.fullmatch(r"[a-zA-Z_][a-zA-Z0-9_]*", database) or not re.fullmatch(r"[0-9a-fA-F-]{36}", app_id):
        return
    if update.get("created"):
        query = f"DELETE FROM node.applications WHERE uid = {sql_quote(app_id)}"
    else:
        query = f"UPDATE node.applications SET redirect_uris = {sql_quote(str(previous))} WHERE uid = {sql_quote(app_id)}"
    subprocess.run(
        ["docker", "exec", "postgres", "sh", "-c", 'psql -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -c "$2"', "sh", database, query],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=30,
    )


def endpoint_port(value: str | None, key: str) -> int:
    if not value:
        port = DEFAULT_PORTS[key]
    else:
        parsed = urlparse(value)
        if parsed.hostname not in LOOPBACK_HOSTS or parsed.username or parsed.password or parsed.query or parsed.fragment:
            raise RuntimeError(f"{key} must target a loopback URL in local-source mode")
        port = parsed.port or (443 if parsed.scheme == "https" else 80)
    offset = int(os.environ.get("TESTER_LOCAL_PORT_OFFSET", "10000"))
    if offset < 0 or port + offset > 65535:
        raise RuntimeError("TESTER_LOCAL_PORT_OFFSET produces an invalid port")
    return port + offset


def local_service_ports(base: dict[str, str]) -> dict[str, int]:
    ports = {key: endpoint_port(base.get(key), key) for key in DEFAULT_PORTS}
    if ports["NODE_BASE_URL"] == ports["NODE_API_URL"]:
        # Older tester.env files used the API port for both Node endpoints.
        # Keep local source services distinct and retain the API value.
        ports["NODE_BASE_URL"] = DEFAULT_PORTS["NODE_BASE_URL"] + int(os.environ.get("TESTER_LOCAL_PORT_OFFSET", "10000"))
    return ports


def git(repo: Path, *args: str) -> str | None:
    result = subprocess.run(["git", "-C", str(repo), *args], capture_output=True, text=True, check=False)
    return result.stdout.strip() if result.returncode == 0 else None


def main_remote(repo: Path, env: dict[str, str] | None = None) -> str:
    remotes = (git(repo, "remote") or "").splitlines()
    configured = configured_source_remote(repo.name, env or {})
    if configured:
        if configured not in remotes:
            raise RuntimeError(
                f"TESTER_SOURCE_REMOTE={configured} is not configured for {repo}"
            )
        return configured
    return "upstream" if "upstream" in remotes else "origin"


def fetch_main_commit(repo: Path, env: dict[str, str]) -> str | None:
    remote = main_remote(repo, env)
    subprocess.run(["git", "-C", str(repo), "fetch", "--no-tags", remote, "main"], check=True)
    return git(repo, "rev-parse", "FETCH_HEAD")


def project_run_target(path: Path, product: str, run: str) -> dict:
    if product == "all" or not run:
        raise RuntimeError("Project review requires one product and a batch timestamp")
    snapshot = read_object(path)
    try:
        binding = project_evidence.review_binding(snapshot, product, run)
        target = project_evidence.reviewed_target(snapshot, binding)
    except project_evidence.EvidenceError as error:
        raise RuntimeError(str(error)) from error
    except (ValueError, TypeError, KeyError, AttributeError) as error:
        raise RuntimeError("Invalid Project review snapshot") from error

    # Check the actual suite, even when a launcher already supplied a commit.
    suite = Path(os.environ.get("TESTER_SOURCE_DIR") or ROOT)
    release = suite / "release.json"
    if release.exists():
        metadata = read_object(release)
        if metadata.get("unit_id") != "tester-service":
            raise RuntimeError("Expected a Tester service release")
        actual = metadata.get("source_commit")
    else:
        if git(suite, "status", "--porcelain") != "":
            raise RuntimeError("Expected a clean Tester checkout")
        actual = git(suite, "rev-parse", "HEAD")
    if actual != target["tester_sha"] or os.environ.get("TESTER_SOURCE_SHA") not in (None, "", actual):
        raise RuntimeError("Tester suite does not match the Project review")
    if os.environ.get("TESTER_TARGET_SHA") not in (None, "", target["head_sha"]):
        raise RuntimeError("Conflicting product target for Project review")
    return target


def community_remote(repo: Path, env: dict[str, str]) -> str:
    remote = main_remote(repo, env)
    url = git(repo, "remote", "get-url", remote)
    repository = f"yeying-community/{repo.name}"
    if not url or url.removesuffix(".git") not in {
        f"https://github.com/{repository}", f"git@github.com:{repository}", f"ssh://git@github.com/{repository}",
    }:
        raise RuntimeError(f"Project review needs the community GitHub remote for {repo.name}")
    return remote


def reviewed_source_commit(repo: Path, env: dict[str, str], target: dict | None) -> str:
    """Fetch only trusted main. Never fetch or run an arbitrary submitted commit."""
    remote = community_remote(repo, env)
    main_ref = "refs/heads/main"
    pull_ref = f"refs/pull/{target['pull_number']}/head" if target else None
    refs = [main_ref, pull_ref] if pull_ref else [main_ref]
    advertised = git(repo, "ls-remote", "--refs", remote, *refs)
    commits = {ref: sha for sha, ref in (line.split() for line in (advertised or "").splitlines())}
    main = commits.get(main_ref)
    if not validated_commit(main) or (target and commits.get(pull_ref) != target["head_sha"]):
        raise RuntimeError(f"Missing main or mismatched GitHub PR head for {repo.name}")
    subprocess.run(["git", "-C", str(repo), "fetch", "--no-tags", remote, main_ref], check=True)
    if git(repo, "rev-parse", "FETCH_HEAD") != main:
        raise RuntimeError(f"Community main changed while resolving {repo.name}, retry with a fresh review")
    if not target:
        return main

    # A reachable ancestor alone might never have been reviewed as a PR head.
    head = target["head_sha"]
    history = git(repo, "log", "--first-parent", "--merges", "--format=%H %P", main)
    for line in (history or "").splitlines():
        parents = line.split()
        if len(parents) == 3 and parents[2] == head:
            merge = parents[0]
            tree = git(repo, "rev-parse", f"{merge}^{{tree}}")
            if tree and tree == git(repo, "rev-parse", f"{head}^{{tree}}"):
                target.update(main_sha=main, merge_sha=merge)
                return head
    raise RuntimeError("PR head must be the second parent of a same-tree merge on community main")


def source_checkout(project: str, source_root: Path, worktree_root: Path, sha: str, ports: dict[str, int],
                    database_names: dict[str, str], *, reviewed: bool = False) -> Path:
    """Materialize one already-resolved commit in a managed worktree."""
    original = source_root / project
    if not original.is_dir() or git(original, "rev-parse", "--git-dir") is None:
        raise RuntimeError(f"source Git checkout is missing: {original}")
    worktree = worktree_root / project / sha
    marker = worktree / ".tester-source-checkout"
    if worktree.exists():
        if not marker.is_file() or marker.read_text(encoding="utf-8").strip() != sha:
            raise RuntimeError(f"refusing unmanaged local source directory: {worktree}")
        if git(worktree, "rev-parse", "HEAD") != sha:
            raise RuntimeError(f"managed source directory has the wrong commit: {worktree}")
        reset_environmental_files(project, worktree)
        if reviewed and git(worktree, "diff", "--name-only", "HEAD") != "":
            raise RuntimeError(f"Tracked changes in reviewed source worktree for {project}")
        overlay_runtime_configuration(project, original, worktree, ports, database_names)
        return worktree
    worktree.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    subprocess.run(["git", "-C", str(original), "worktree", "add", "--detach", str(worktree), sha], check=True)
    marker.write_text(sha + "\n", encoding="utf-8")
    marker.chmod(0o600)
    overlay_runtime_configuration(project, original, worktree, ports, database_names)
    return worktree


def node_web_origin(port: int) -> str:
    return f"http://localhost:{port}"


def write_node_runtime_config(original_config: Path, worktree_config: Path, api_port: int, web_port: int, chat_port: int | None = None, restricted_chat_port: int | None = None) -> None:
    """Keep Node issuer identity and browser authorization URLs on local ports."""
    worktree_config.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    api_origin = f"http://127.0.0.1:{api_port}"
    web_origin = node_web_origin(web_port)
    origins = [web_origin, f"http://127.0.0.1:{web_port}"]
    origins.extend(f"http://127.0.0.1:{port}" for port in (chat_port, restricted_chat_port) if port)
    worktree_config.write_text(
        "const source = require(" + json.dumps(str(original_config)) + ");\n"
        "const origins = " + json.dumps(origins) + ";\n"
        "module.exports = { ...source, "
        "app: { ...source.app, port: " + str(api_port) + ", "
        "corsAllowedOrigins: [...new Set([...(source.app?.corsAllowedOrigins || []), ...origins])] }, "
        "issuer: { ...source.issuer, baseUrl: " + json.dumps(api_origin) + " }, "
        "ucan: { ...source.ucan, aud: " + json.dumps(f"did:web:localhost:{api_port}") + " }, "
        "identity: { ...source.identity, publicBaseUrl: " + json.dumps(web_origin) + ", "
        "webauthn: { ...source.identity?.webauthn, rpId: 'localhost', origin: " + json.dumps(web_origin) + " } } };\n",
        encoding="utf-8",
    )
    worktree_config.chmod(0o600)


def reset_environmental_files(project: str, worktree: Path) -> None:
    paths = {
        "node": ("src/server.ts", "web/vite.config.ts"),
        "router": ("web/vite.config.mjs",),
        "warehouse": ("web/vite.config.ts",),
        "social": ("cmd", "web/vue.config.js", "web/.env.development"),
    }.get(project, ())
    tracked = [relative for relative in paths if (worktree / relative).is_file()]
    if tracked:
        subprocess.run(["git", "-C", str(worktree), "checkout", "--", *tracked], check=True)


def overlay_runtime_configuration(project: str, original: Path, worktree: Path, ports: dict[str, int], database_names: dict[str, str]) -> None:
    # Runtime configuration is ignored by Git and stays in the original checkout.
    config_files = {
        "node": ("run/secrets.enc.json", "run/.secrets-password"),
        "chat": (".env",),
        "warehouse": (".env",),
        "project": (".env",),
        "knowledge": (".env",),
    }.get(project, ())
    for relative in config_files:
        source, target = original / relative, worktree / relative
        if source.is_file() and (relative == ".env" or not target.exists()):
            target.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
            if project in {"chat", "warehouse", "project", "knowledge"} and relative == ".env":
                target.write_text(source.read_text(encoding="utf-8"), encoding="utf-8")
                target.chmod(0o600)
            else:
                if target.is_symlink():
                    target.unlink()
                target.symlink_to(source)
    if project == "node" and (original / "config.js").is_file():
        write_node_runtime_config(
            original / "config.js", worktree / "config.js", ports["NODE_API_URL"], ports["NODE_BASE_URL"], ports["CHAT_BASE_URL"],
            ports.get("CHAT_ACCESS_CODE_BASE_URL"),
        )
    if project == "node":
        server_source = worktree / "src/server.ts"
        if server_source.is_file():
            text = server_source.read_text(encoding="utf-8")
            updated, count = re.subn(r"app\.listen\(port,\s*['\"]0\.0\.0\.0['\"]", "app.listen(port, '127.0.0.1'", text, count=1)
            if count != 1:
                raise RuntimeError("Node source server bind signature changed; refusing an unisolated local run")
            server_source.write_text(updated, encoding="utf-8")
    if project == "router" and (original / "config.yaml").is_file():
        updates = {"server": {"address": "127.0.0.1", "port": ports["ROUTER_BASE_URL"]}}
        if database_names.get("router"):
            dsn = yaml_scalar(original / "config.yaml", "database", "sql_dsn")
            updates["database"] = {"sql_dsn": dsn_with_database(dsn, database_names["router"])}
        private_yaml_copy(original / "config.yaml", worktree / "config.yaml", updates)
        replace_loopback_ports(worktree / "config.yaml", worktree / "config.yaml", ports)
    if project == "warehouse" and (original / "config.yaml").is_file():
        updates = {
            "server": {"address": "127.0.0.1", "port": ports["WAREHOUSE_WEBDAV_URL"]},
            # Warehouse reads the encryption key only from YAML. Each disposable
            # database gets fresh keys, including on reuse of a cached worktree.
            "s3": {"enabled": True, "address": "127.0.0.1", "port": ports["WAREHOUSE_ADMIN_URL"],
                   "credential_master_key": base64.b64encode(secrets.token_bytes(32)).decode("ascii")},
            "webdav": {"directory": str(worktree / "data" / database_names.get("warehouse", ""))},
            "node": {"role": "standalone", "replica_directory": ""},
        }
        if re.search(r"^integrations:\s*(?:#.*)?$", (original / "config.yaml").read_text(), re.MULTILINE):
            updates["integrations"] = {"exchange_master_key": base64.b64encode(secrets.token_bytes(32)).decode("ascii")}
        if re.search(r"^replication:\s*(?:#.*)?$", (original / "config.yaml").read_text(), re.MULTILINE):
            updates["replication"] = {"enabled": False}
        if database_names.get("warehouse"):
            updates["database"] = {"host": "127.0.0.1", "port": 5432, "database": database_names["warehouse"]}
        private_yaml_copy(original / "config.yaml", worktree / "config.yaml", updates)
    if project in {"chat", "project", "knowledge"} and (worktree / ".env").is_file():
        replace_loopback_ports(worktree / ".env", worktree / ".env", ports)
    if project in {"node", "router", "warehouse", "social"}:
        web = worktree / "web"
        for pattern in ("vite.config.*", "vue.config.js"):
            for path in web.glob(pattern):
                if path.is_file():
                    replace_loopback_ports(path, path, ports)
    if project == "social" and (original / "config").is_dir():
        shutil.rmtree(worktree / "config", ignore_errors=True)
        shutil.copytree(original / "config", worktree / "config", symlinks=False)
    if project == "social" and (worktree / "config").is_dir():
        service_ports = {"platform": ports["SOCIAL_BASE_URL"], "server": ports["SOCIAL_SERVER_PORT"], "rtc": ports["SOCIAL_RTC_PORT"], "web3-identity": ports["SOCIAL_IDENTITY_URL"]}
        for service, port in service_ports.items():
            path = worktree / "config" / service / "application.yml"
            if path.is_file():
                settings = {"websocket": {"port": port}} if service == "server" else {
                    "server": {"address": "127.0.0.1", "port": port},
                }
                private_yaml_copy(path, path, settings)
                replace_loopback_ports(path, path, ports)
        web_config = worktree / "web/vue.config.js"
        if web_config.is_file():
            replace_loopback_ports(web_config, web_config, ports)
        development_env = worktree / "web/.env.development"
        if development_env.is_file():
            replace_loopback_ports(development_env, development_env, ports)
            development_env.chmod(0o600)
def service_env(overrides: dict[str, str], extra: dict[str, str] | None = None) -> dict[str, str]:
    inherited = {
        "PATH", "HOME", "USER", "LOGNAME", "LANG", "LC_ALL", "TZ", "TMPDIR",
        "JAVA_HOME", "NVM_DIR", "GOPATH", "GOMODCACHE", "UV_CACHE_DIR",
    }
    env = {key: value for key, value in os.environ.items() if key in inherited}
    env.update(overrides)
    if extra:
        env.update(extra)
    env.setdefault("PATH", "/opt/node-v24/bin:/usr/local/go/bin:/usr/local/bin:/usr/bin:/bin")
    env.setdefault("NPM_CONFIG_REGISTRY", "https://registry.npmmirror.com")
    env.setdefault("GOPROXY", "https://goproxy.cn,direct")
    env.setdefault("UV_INDEX_URL", "https://pypi.tuna.tsinghua.edu.cn/simple")
    env.setdefault("PIP_INDEX_URL", "https://pypi.tuna.tsinghua.edu.cn/simple")
    return env


def mysql_fixture_sql(sql: str) -> None:
    result = subprocess.run(
        ["docker", "exec", "-i", "mysql", "sh", "-ec",
         'MYSQL_PWD="${MYSQL_ROOT_PASSWORD:?}" exec mysql --user=root --batch'],
        input=sql, text=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        timeout=30, check=False,
    )
    if result.returncode:
        raise RuntimeError("Could not manage the Project test database in the local mysql container")


def create_project_test_database(name: str, port: int) -> dict[str, str]:
    password = secrets.token_hex(24)
    mysql_fixture_sql(f"CREATE DATABASE `{name}` CHARACTER SET utf8mb4;")
    try:
        mysql_fixture_sql(
            f"CREATE USER '{name}'@'%' IDENTIFIED BY '{password}';"
            f"GRANT ALL ON `{name}`.* TO '{name}'@'%';"
        )
    except Exception:
        drop_project_test_database(name)
        raise
    return {
        "DB_CONNECTION": "mysql", "DB_HOST": "127.0.0.1", "DB_PORT": str(port),
        "DB_DATABASE": name, "DB_USERNAME": name, "DB_PASSWORD": password,
        "DATABASE_URL": "", "DB_SOCKET": "", "CACHE_PREFIX": name, "REDIS_PREFIX": name + "_",
    }


def drop_project_test_database(name: str) -> None:
    if not re.fullmatch(r"tester_project_e2e_[0-9a-f]{8}", name):
        raise RuntimeError("Invalid Project test database name")
    mysql_fixture_sql(f"DROP USER IF EXISTS '{name}'@'%'; DROP DATABASE IF EXISTS `{name}`;")


def configure_maven_mirror(runtime: Path, env: dict[str, str]) -> None:
    settings = runtime / "configs/maven-settings.xml"
    settings.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    settings.write_text(
        "<settings xmlns=\"http://maven.apache.org/SETTINGS/1.2.0\">"
        "<mirrors><mirror><id>aliyun-public</id><mirrorOf>*</mirrorOf>"
        "<name>Aliyun Maven mirror</name>"
        "<url>https://maven.aliyun.com/repository/public</url>"
        "</mirror></mirrors></settings>\n",
        encoding="utf-8",
    )
    settings.chmod(0o600)
    env.setdefault("MAVEN_ARGS", f"--settings {settings}")


ORCHESTRATOR_BINARY = "target/debug/orchestrator"


def orchestrator_fixture_sql(sql: str) -> None:
    # Use Tester's existing local PostgreSQL middleware. SQL can contain a
    # disposable password, so keep it out of argv, logs and the batch manifest.
    result = subprocess.run(
        ["docker", "exec", "-i", "postgres", "sh", "-ec",
         'exec psql -X -U "$POSTGRES_USER" -d postgres -v ON_ERROR_STOP=1'],
        input=sql, text=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        timeout=30, check=False,
    )
    if result.returncode:
        raise RuntimeError("Cannot manage the isolated Orchestrator database and role in local PostgreSQL")


def create_orchestrator_database(name: str, port: int) -> str:
    if not re.fullmatch(r"tester_orchestrator_e2e_[a-f0-9]{16}", name):
        raise RuntimeError("Invalid isolated Orchestrator database name")
    password = secrets.token_hex(32)
    orchestrator_fixture_sql(f"CREATE ROLE {name} LOGIN PASSWORD '{password}';")
    try:
        orchestrator_fixture_sql(f"CREATE DATABASE {name} OWNER {name};")
    except Exception:
        orchestrator_fixture_sql(f"DROP ROLE IF EXISTS {name};")
        raise
    return f"postgresql://{name}:{password}@127.0.0.1:{port}/{name}"


def drop_orchestrator_database(name: str) -> None:
    if not re.fullmatch(r"tester_orchestrator_e2e_[a-f0-9]{16}", name):
        raise RuntimeError("Invalid isolated Orchestrator database name")
    orchestrator_fixture_sql(f"DROP DATABASE IF EXISTS {name} WITH (FORCE);\nDROP ROLE IF EXISTS {name};")


def orchestrator_step(backend: Path, env: dict[str, str], logs: Path, step: str) -> None:
    log_path = logs / f"orchestrator-{step}.log"
    if step == "build":
        # Scheduled runs start with a minimal PATH. Also support rustup's default location.
        cargo_bin = Path(env.get("CARGO_HOME") or Path.home() / ".cargo") / "bin"
        path = os.pathsep.join([env["PATH"], str(cargo_bin)])
        if not shutil.which("cargo", path=path):
            raise RuntimeError("Orchestrator requires Rust stable and Cargo in PATH or $CARGO_HOME/bin")
        env = {**env, "PATH": path}
        command = ["cargo", "build", "--locked", "--bin", "orchestrator", "--target-dir", "target"]
    else:
        command = [ORCHESTRATOR_BINARY, "migrate"]
    with log_path.open("w", encoding="utf-8") as stream:
        try:
            subprocess.run(command, cwd=backend, env=env, stdout=stream, stderr=subprocess.STDOUT,
                           check=True, timeout=900 if step == "build" else 60)
        except (subprocess.CalledProcessError, subprocess.TimeoutExpired, OSError) as error:
            raise RuntimeError(f"Orchestrator {step} failed; see {log_path}") from error


def check_orchestrator_ready(url: str) -> None:
    require_local_origin(url, "Orchestrator API")
    try:
        with urlopen(f"{url}/api/v1/public/ready", timeout=10) as response:
            data = json.load(response)
    except (OSError, ValueError) as error:
        raise RuntimeError("Orchestrator readiness failed; check orchestrator-api.log and orchestrator-migrate.log") from error
    if data.get("ok") is not True or data.get("storage") != "database" or not data.get("schema_version"):
        raise RuntimeError("Orchestrator requires a migrated PostgreSQL database")


def prepare_orchestrator_identity(node_url: str, work_dir: Path, web_url: str) -> dict[str, str]:
    """Trust the public signing keys from the Node started for this local batch."""
    work_dir.mkdir(parents=True, exist_ok=True, mode=0o700)
    identity_dir = Path(tempfile.mkdtemp(prefix="orchestrator-identity-", dir=work_dir))
    with urlopen(f"{node_url}/.well-known/openid-credential-issuer", timeout=10) as response:
        metadata_bytes = response.read()
    with urlopen(f"{node_url}/.well-known/jwks.json", timeout=10) as response:
        jwks_bytes = response.read()
    metadata = json.loads(metadata_bytes)
    jwks = json.loads(jwks_bytes)
    if not metadata.get("issuer") or not jwks.get("keys"):
        raise RuntimeError("local Node did not publish wallet identity issuer metadata and signing keys")
    (identity_dir / "issuer-metadata.json").write_bytes(metadata_bytes)
    (identity_dir / "jwks.json").write_bytes(jwks_bytes)
    (identity_dir / "manifest.json").write_text(json.dumps({
        "issuer": metadata["issuer"],
        "metadataSha256": hashlib.sha256(metadata_bytes).hexdigest(),
        "jwksSha256": hashlib.sha256(jwks_bytes).hexdigest(),
    }), encoding="utf-8")
    return {
        "HUB_RUNTIME_DIR": str(identity_dir / "runtime"),
        "HUB_INSTANCES_ROOT": str(identity_dir / "instances"),
        "HUB_PUBLIC_BASE_URL": web_url,
        "HUB_SESSION_SECRET": secrets.token_urlsafe(32),
        "IDENTITY_NODE_URL": node_url,
        "IDENTITY_TRUST_DIR": str(identity_dir),
    }


def start_social_short_ttl_issuer(repo: Path, runtime: Path, logs: Path, env: dict[str, str], started: list[dict]) -> str:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    command = [
        "bash", "-ec",
        'set -a; if [[ -f "$1" ]]; then source "$1"; fi; shift; exec "${JAVA_BIN:-java}" ${JAVA_OPTS:-} "$@"',
        "social-short-ttl", str(repo / "config/runtime.env"),
        "-jar", str(repo / "web3-identity/target/web3-identity.jar"),
        f"--spring.config.additional-location=file:{repo}/config/web3-identity/",
        "--server.address=127.0.0.1", f"--server.port={port}", "--jwt.accessToken.expireIn=5",
    ]
    with (logs / "social-short-ttl.log").open("a", encoding="utf-8") as stream:
        process = subprocess.Popen(command, cwd=runtime, env=env, stdout=stream,
                                   stderr=subprocess.STDOUT, start_new_session=True)
    started.append({"name": "social-short-ttl", "pid": process.pid, "cwd": str(runtime), "command": command})
    url = f"http://127.0.0.1:{port}"
    wait_port(url, process=process, log_path=logs / "social-short-ttl.log")
    return url


def start_chat_access_code_instance(primary: Path, source_root: Path, runtime: Path, sha: str, ports: dict[str, int],
                                    logs: Path, process_env: dict[str, str], started: list[dict]) -> dict[str, str]:
    # A separate worktree keeps Next's dev lock and generated assets isolated.
    variant = source_checkout("chat", source_root, runtime / "access-code-worktrees",
                              sha, ports, {})
    modules = variant / "node_modules"
    if not modules.exists():
        modules.symlink_to(primary / "node_modules", target_is_directory=True)
    gated_port = ports["CHAT_ACCESS_CODE_BASE_URL"]
    gated_url = f"http://127.0.0.1:{gated_port}"
    _, gated_command, gated_env = command_for("chat-web", {"chat": variant}, {"CHAT_BASE_URL": gated_port})
    code = secrets.token_urlsafe(24)
    with (logs / "chat-access-code.log").open("w", encoding="utf-8") as stream:
        env = {**process_env, **gated_env, "CODE": code, "ENABLE_TOOLS": "0",
               "CENTRAL_UCAN_REDIRECT_URI": gated_url + "/central-ucan-callback.html"}
        subprocess.run(["npm", "run", "skill"], cwd=variant, env=env, stdout=stream, stderr=subprocess.STDOUT, check=True)
        gated = subprocess.Popen(gated_command, cwd=variant, env=env,
                                 stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
    started.append({"name": "chat-access-code", "pid": gated.pid, "cwd": str(variant), "command": gated_command})
    wait_port(gated_url, process=gated, log_path=logs / "chat-access-code.log")
    # Next dev compiles the config route on first request. Finish this during
    # source preflight, before Playwright's API request timeout starts.
    with urlopen(gated_url + "/api/config", timeout=90) as response:
        config = json.load(response)
    if config.get("needCode") is not True or config.get("enableTools") is not False:
        raise RuntimeError("Chat access-code instance did not load the requested policies")
    return {"CHAT_ACCESS_CODE_BASE_URL": gated_url, "CHAT_ACCESS_CODE": code}


def command_for(name: str, sources: dict[str, Path], ports: dict[str, int]) -> tuple[Path, list[str], dict[str, str]] | None:
    repo = lambda project: sources[project]
    if name == "node-api":
        return repo("node"), ["scripts/starter.sh", "start"], {"APP_PORT": str(ports["NODE_API_URL"]), "RUN_DIR": str(repo("node") / "run"), "LOG_DIR": str(repo("node") / "logs")}
    if name == "node-web":
        return (
            repo("node") / "web",
            ["npm", "run", "preview", "--", "--host", "127.0.0.1", "--port", str(ports["NODE_BASE_URL"]), "--strictPort"],
            {"VITE_NODE_API_ENDPOINT": f"http://127.0.0.1:{ports['NODE_API_URL']}"},
        )
    if name == "router-api":
        return repo("router"), ["build/router", "--mode", "api", "--config", str(repo("router") / "config.yaml"), "--port", str(ports["ROUTER_BASE_URL"])], {}
    if name == "router-worker":
        return repo("router"), ["build/router", "--mode", "worker", "--config", str(repo("router") / "config.yaml")], {}
    if name == "router-web":
        return repo("router") / "web", ["npm", "run", "dev", "--", "--host", "127.0.0.1", "--port", str(ports["ROUTER_WEB_URL"])], {"VITE_SERVER": f"http://127.0.0.1:{ports['ROUTER_BASE_URL']}"}
    if name in {"warehouse-api", "warehouse-webdav", "warehouse-admin"}:
        return repo("warehouse"), ["bin/warehouse", "--config", str(repo("warehouse") / "config.yaml")], {
            "WEBDAV_NODE_ROLE": "standalone",
            "WEBDAV_NODE_REPLICA_DIRECTORY": "",
            "WAREHOUSE_S3_ENABLED": "true",
        }
    if name == "warehouse-web":
        # Vite preview inherits the worktree's /api and /dav proxies, without
        # a dependency optimizer reloading the page during wallet approval.
        return (
            repo("warehouse") / "web",
            ["npm", "run", "preview", "--", "--host", "127.0.0.1", "--port", str(ports["WAREHOUSE_BASE_URL"]), "--strictPort"],
            {"VITE_API_BASE": ""},
        )
    if name == "chat-web":
        node_bin = os.environ.get("TESTER_CHAT_NODE_BIN", "").strip() or "node"
        return repo("chat"), [
            node_bin, "node_modules/next/dist/bin/next", "dev", "--webpack", "--hostname", "127.0.0.1",
            "--port", str(ports["CHAT_BASE_URL"]),
        ], {
            "PORT": str(ports["CHAT_BASE_URL"]),
            "ENABLE_TOOLS": os.environ.get("CHAT_ENABLE_TOOLS", "1"),
        }
    if name == "marketplace-static":
        return repo("marketplace"), [
            sys.executable, "-m", "http.server", str(ports["MARKETPLACE_LOCAL_BASE_URL"]),
            "--bind", "127.0.0.1", "--directory", ".tester-catalog",
        ], {}
    if name in SOCIAL_BACKEND_SERVICES:
        web_origin = f"127.0.0.1:{ports['SOCIAL_WEB_URL']}"
        return repo("social"), ["./cmd", "local-start", "platform", "server", "rtc", "web3-identity"], {
            "JAVA_TOOL_OPTIONS": f"-Dweb3.auth.expectedDomain={web_origin}",
        }
    if name == "social-web":
        return repo("social") / "web", ["npm", "run", "serve", "--", "--host", "127.0.0.1", "--port", str(ports["SOCIAL_WEB_URL"])], {}
    if name == "project-api":
        return repo("project"), ["scripts/starter.sh", "start"], {"LARAVELS_LISTEN_IP": "127.0.0.1", "LARAVELS_LISTEN_PORT": str(ports["PROJECT_BASE_URL"])}
    if name == "knowledge-api":
        return repo("knowledge"), ["uv", "run", "uvicorn", "knowledge.main:app", "--host", "127.0.0.1", "--port", str(ports["KNOWLEDGE_API_URL"])], {}
    if name == "knowledge-web":
        return repo("knowledge") / "web", ["npm", "run", "dev", "--", "--host", "127.0.0.1", "--port", str(ports["KNOWLEDGE_BASE_URL"])], {}
    if name == "orchestrator-api":
        return repo("orchestrator") / "backend", [ORCHESTRATOR_BINARY, "serve"], {
            "HUB_BIND_ADDR": f"127.0.0.1:{ports['ORCHESTRATOR_API_URL']}",
        }
    if name == "orchestrator-web":
        return repo("orchestrator") / "web", [
            "npm", "run", "dev", "--", "--host", "127.0.0.1",
            "--port", str(ports["ORCHESTRATOR_BASE_URL"]), "--strictPort",
        ], {"ORCHESTRATOR_API_TARGET": f"http://127.0.0.1:{ports['ORCHESTRATOR_API_URL']}"}
    return None


def ensure_npm_dependencies(project: str, repo: Path, package_dir: Path, runtime: Path, env: dict[str, str], logs: Path) -> None:
    package_json = package_dir / "package.json"
    if not package_json.is_file():
        return
    lock = package_dir / "package-lock.json"
    lock_hash = hashlib.sha256(lock.read_bytes()).hexdigest() if lock.is_file() else "manifest"
    install_root = runtime / "dependency-stamps"
    relative = str(package_dir.relative_to(repo)).replace("/", "-") if package_dir != repo else "root"
    marker = install_root / f"{project}-{relative}-{lock_hash}.json"
    node_modules = package_dir / "node_modules"
    if marker.exists() and node_modules.is_dir():
        return
    command = ["npm", "ci", "--no-audit", "--no-fund"] if lock.is_file() else ["npm", "install", "--no-audit", "--no-fund", "--package-lock=false"]
    # A source-mode batch must not fail because a single package mirror or a
    # GitHub release asset resets its connection. npm's default retry policy is
    # short for large tarballs such as Chat's realtime client. Keep the exact
    # dependency tree and retry the complete install so a partially populated
    # node_modules directory cannot be mistaken for a valid build.
    command.extend([
        "--fetch-retries=5",
        "--fetch-retry-factor=2",
        "--fetch-retry-mintimeout=1000",
        "--fetch-retry-maxtimeout=30000",
    ])
    process_env = dict(env)
    process_env.setdefault("NPM_CONFIG_REGISTRY", "https://registry.npmmirror.com")
    # npm registry mirrors do not proxy dependencies declared as direct HTTPS
    # tarball URLs. Reuse an explicitly supplied Tester proxy first, then the
    # same global Git proxy used by the source checkout. This keeps GitHub
    # release assets reachable without applying proxy settings to product
    # runtime processes.
    npm_proxy = (
        process_env.get("TESTER_NPM_PROXY", "").strip()
        or process_env.get("HTTPS_PROXY", "").strip()
        or process_env.get("https_proxy", "").strip()
        or process_env.get("HTTP_PROXY", "").strip()
        or process_env.get("http_proxy", "").strip()
        or process_env.get("ALL_PROXY", "").strip()
        or process_env.get("all_proxy", "").strip()
    )
    if not npm_proxy:
        for git_proxy_key in ("https.proxy", "http.proxy"):
            proxy_result = subprocess.run(
                ["git", "config", "--global", "--get", git_proxy_key],
                capture_output=True,
                text=True,
                check=False,
            )
            candidate = proxy_result.stdout.strip()
            if proxy_result.returncode == 0 and candidate:
                npm_proxy = candidate
                break
    if npm_proxy:
        process_env["HTTPS_PROXY"] = npm_proxy
        process_env["HTTP_PROXY"] = npm_proxy
        process_env["ALL_PROXY"] = npm_proxy
    if not lock.is_file():
        # Some older source manifests expose peer graphs that npm 10 cannot
        # resolve strictly; use npm's documented compatibility mode only when
        # there is no committed lockfile to define an exact peer tree.
        process_env.setdefault("NPM_CONFIG_LEGACY_PEER_DEPS", "true")
    log_path = logs / f"npm-{project}-{package_dir.name}.log"
    logs.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        attempts = int(process_env.get("TESTER_NPM_INSTALL_ATTEMPTS", "3"))
    except ValueError as exc:
        raise RuntimeError("TESTER_NPM_INSTALL_ATTEMPTS must be a positive integer") from exc
    if attempts < 1:
        raise RuntimeError("TESTER_NPM_INSTALL_ATTEMPTS must be a positive integer")
    with log_path.open("w", encoding="utf-8") as stream:
        for attempt in range(1, attempts + 1):
            stream.write(f"npm dependency install attempt {attempt}/{attempts}: {' '.join(command)}\n")
            stream.flush()
            try:
                subprocess.run(command, cwd=package_dir, env=process_env, stdout=stream, stderr=subprocess.STDOUT, check=True)
                break
            except subprocess.CalledProcessError:
                if attempt >= attempts:
                    raise
                delay = min(30, 2 ** (attempt - 1))
                stream.write(f"npm dependency install failed, retrying in {delay}s\n")
                stream.flush()
                time.sleep(delay)
    marker.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    marker.write_text(json.dumps({"project": project, "lock_sha256": lock_hash}) + "\n", encoding="utf-8")


def ensure_composer_dependencies(project: str, repo: Path, runtime: Path, env: dict[str, str], logs: Path) -> None:
    manifest = repo / "composer.json"
    if not manifest.is_file():
        return
    lock = repo / "composer.lock"
    if not lock.is_file():
        raise RuntimeError(f"{project} source checkout has composer.json without composer.lock")
    vendor = repo / "vendor"
    if vendor.is_symlink():
        # A shared vendor symlink carries Composer's generated autoload paths
        # for the source checkout it was created from. This can make a newer
        # detached worktree load controllers from an older checkout.
        vendor.unlink()
    lock_hash = hashlib.sha256(lock.read_bytes()).hexdigest()
    marker = runtime / "dependency-stamps" / f"{project}-composer-{lock_hash}.json"
    if marker.is_file() and vendor.is_dir() and (vendor / "autoload.php").is_file():
        return
    composer = shutil.which("composer")
    if not composer:
        raise RuntimeError("Composer is required to install isolated Project source dependencies")
    command = [composer, "install", "--no-interaction", "--prefer-dist", "--no-progress"]
    process_env = dict(env)
    process_env.setdefault("COMPOSER_CACHE_DIR", str(Path.home() / ".cache/composer"))
    log_path = logs / f"composer-{project}.log"
    logs.mkdir(parents=True, exist_ok=True, mode=0o700)
    try:
        attempts = int(process_env.get("TESTER_COMPOSER_INSTALL_ATTEMPTS", "3"))
    except ValueError as exc:
        raise RuntimeError("TESTER_COMPOSER_INSTALL_ATTEMPTS must be a positive integer") from exc
    if attempts < 1:
        raise RuntimeError("TESTER_COMPOSER_INSTALL_ATTEMPTS must be a positive integer")
    try:
        timeout = int(process_env.get("TESTER_COMPOSER_INSTALL_TIMEOUT", "600"))
    except ValueError as exc:
        raise RuntimeError("TESTER_COMPOSER_INSTALL_TIMEOUT must be a positive integer") from exc
    if timeout < 1:
        raise RuntimeError("TESTER_COMPOSER_INSTALL_TIMEOUT must be a positive integer")
    with log_path.open("w", encoding="utf-8") as stream:
        for attempt in range(1, attempts + 1):
            stream.write(f"Composer dependency install attempt {attempt}/{attempts}: {' '.join(command)}\n")
            stream.flush()
            try:
                subprocess.run(
                    command, cwd=repo, env=process_env, stdout=stream, stderr=subprocess.STDOUT,
                    check=True, timeout=timeout,
                )
                break
            except (subprocess.CalledProcessError, subprocess.TimeoutExpired):
                if attempt >= attempts:
                    raise
                delay = min(30, 2 ** (attempt - 1))
                stream.write(f"Composer dependency install failed, retrying in {delay}s\n")
                stream.flush()
                time.sleep(delay)
    marker.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    marker.write_text(json.dumps({"project": project, "lock_sha256": lock_hash}) + "\n", encoding="utf-8")


def prepare_dependencies(project: str, repo: Path, services: list[str], runtime: Path, env: dict[str, str], logs: Path) -> None:
    if project == "orchestrator" and "orchestrator-api" in services:
        orchestrator_step(repo / "backend", env, logs, "build")
    package_dirs = {
        "book": [repo / "reader"],
        "node": [repo, repo / "web"],
        "router": [repo / "web"],
        "warehouse": [repo / "web"],
        "chat": [repo],
        "social": [repo / "web"],
        "project": [repo],
        "knowledge": [repo / "web"],
        "orchestrator": [repo / "web"],
    }
    project_services = {
        "node": {"node-api", "node-web"},
        "router": {"router-api", "router-worker", "router-web"},
        "warehouse": {"warehouse-api", "warehouse-webdav", "warehouse-admin", "warehouse-web"},
        "chat": {"chat-web"},
        "social": {"social-platform", "social-server", "social-rtc", "social-identity", "social-web"},
        "project": {"project-api"},
        "knowledge": {"knowledge-api", "knowledge-web"},
        "orchestrator": {"orchestrator-web"},
    }
    if project != "book" and not (set(services) & project_services.get(project, set())):
        return
    if project == "project":
        ensure_composer_dependencies(project, repo, runtime, env, logs)
    for package_dir in package_dirs.get(project, []):
        ensure_npm_dependencies(project, repo, package_dir, runtime, env, logs)


def build_for(project: str, repo: Path, stamps: Path, env: dict[str, str]) -> None:
    sha = git(repo, "rev-parse", "HEAD") or "unknown"
    stamp = stamps / f"{project}-{sha}-local-{BUILD_CACHE_SCHEMA}"
    outputs = {
        "router": "build/router",
        "warehouse": "bin/warehouse",
        "node": "dist/server.js",
        "project": "public/manifest.json",
    }
    if project not in outputs:
        return
    output = repo / outputs[project]
    if stamp.is_file() and output.is_file():
        return
    # A fresh worktree can have the same SHA as a previously removed one.
    # Do not let a partially failed rebuild inherit its success marker.
    stamp.unlink(missing_ok=True)
    commands = {
        "router": ["go", "build", "-buildvcs=false", "-o", "build/router", "./cmd/router"],
        "warehouse": ["go", "build", "-buildvcs=false", "-o", "bin/warehouse", "./cmd/warehouse"],
        "node": ["npm", "run", "build"],
        "project": ["node_modules/.bin/vite", "build", "--", "fromcmd"],
    }
    command = commands[project]
    if project == "node":
        npm_env = dict(env)
        npm_env["NPM_CONFIG_REGISTRY"] = "https://registry.npmmirror.com"
        subprocess.run(command, cwd=repo, env=npm_env, check=True)
    else:
        subprocess.run(command, cwd=repo, env=env, check=True)
    if not output.is_file():
        raise RuntimeError(f"{project} build did not produce {outputs[project]}")
    stamps.mkdir(parents=True, exist_ok=True)
    stamp.write_text("built\n", encoding="utf-8")


def build_preview_web(web: Path, sha: str, env: dict[str, str], log_path: Path) -> None:
    """Cache only completed production builds in this commit's managed worktree."""
    stamp = web / ".tester-build"
    # Include local Vite configuration after the service ports are rewritten.
    settings = {k: v for k, v in env.items() if k.startswith("VITE_") or k == "NODE_ENV"}
    inputs = ["package.json", "package-lock.json", ".env", ".env.local", ".env.production", ".env.production.local"]
    inputs.extend(path.name for path in web.glob("vite.config.*"))
    hashes = {name: hashlib.sha256((web / name).read_bytes()).hexdigest()
              for name in inputs if (web / name).is_file()}
    build_key = hashlib.sha256(json.dumps(
        [BUILD_CACHE_SCHEMA, sha, settings, hashes], sort_keys=True,
    ).encode()).hexdigest()
    index = web / "dist/index.html"
    if index.is_file() and stamp.is_file() and stamp.read_text(encoding="utf-8") == build_key:
        return
    stamp.unlink(missing_ok=True)
    index.unlink(missing_ok=True)
    with log_path.open("w", encoding="utf-8") as stream:
        result = subprocess.run(["npm", "run", "build"], cwd=web, env=env, stdout=stream, stderr=subprocess.STDOUT)
    if result.returncode or not index.is_file():
        raise RuntimeError(f"{web.parent.parent.name} Web build failed or missing dist/index.html; see {log_path}")
    stamp.write_text(build_key, encoding="utf-8")


def wait_port(url: str, timeout: float | None = None, *, process: subprocess.Popen | None = None,
              log_path: Path | None = None) -> None:
    parsed = urlparse(url)
    if parsed.hostname not in LOOPBACK_HOSTS or not parsed.port:
        return
    wait_seconds = timeout or int(os.environ.get("TESTER_LOCAL_SERVICE_START_TIMEOUT", "300"))
    deadline = time.time() + wait_seconds
    while time.time() < deadline:
        # A launcher may exit successfully after starting a background service.
        if process is not None and (code := process.poll()) not in (None, 0):
            raise RuntimeError(f"service on port {parsed.port} failed with exit code {code}; see {log_path}")
        if tcp_ready(parsed.hostname, parsed.port):
            return
        time.sleep(1)
    raise RuntimeError(f"service did not open {parsed.hostname}:{parsed.port} within {int(wait_seconds)}s")


def start_router_peer(cwd: Path, runtime: Path, logs: Path, config: Path, env: dict, started: list) -> str:
    with socket.socket() as listener:
        listener.bind(("127.0.0.1", 0))
        port = listener.getsockname()[1]
    peer_config = runtime / "configs/router-peer.yaml"
    private_yaml_copy(config, peer_config, {
        "server": {"port": port, "log_dir": str(logs / "router-peer")},
        "cache": {"memory_cache_enabled": True},
    })
    command = ["build/router", "--mode", "api", "--config", str(peer_config), "--port", str(port)]
    with (logs / "router-peer.log").open("a", encoding="utf-8") as stream:
        peer = subprocess.Popen(command, cwd=cwd, env=env, stdout=stream, stderr=subprocess.STDOUT,
                                start_new_session=True)
    started.append({"name": "router-peer", "pid": peer.pid, "cwd": str(cwd), "command": command})
    url = f"http://127.0.0.1:{port}"
    wait_port(url, process=peer, log_path=logs / "router-peer.log")
    verify_router_listener(url)
    return url


def start_router_admission_instance(
    name: str, cwd: Path, runtime: Path, logs: Path, config: Path, env: dict,
    started: list, port: int, redis_database: int,
) -> str:
    admission_config = runtime / "configs" / f"router-admission-{name}.yaml"
    redis_url = urlparse(yaml_scalar(config, "redis", "conn_string"))
    if redis_url.scheme not in {"redis", "rediss"} or not redis_url.hostname or not redis_url.port:
        raise RuntimeError("Router admission fixtures require the isolated Redis URL")
    admission_redis = urlunparse(redis_url._replace(path=f"/{redis_database}"))
    private_yaml_copy(config, admission_config, {
        "server": {"address": "127.0.0.1", "port": port, "log_dir": str(logs / f"router-admission-{name}")},
        "redis": {"conn_string": admission_redis, "master_name": "", "password": ""},
        "rate_limit": {
            "critical_rate_limit": 20,
            "critical_rate_limit_duration_seconds": 2,
            "model_api_user_rpm": 6,
            "model_api_user_concurrency": 2,
            "model_api_user_output_tps": 24,
            "model_api_token_rpm": 2,
            "model_api_token_concurrency": 0,
            "model_api_token_output_tps": 0,
            "model_api_concurrency_lease_seconds": 6,
        },
    })
    command = ["build/router", "--mode", "api", "--config", str(admission_config), "--port", str(port)]
    log_path = logs / f"router-admission-{name}.log"
    with log_path.open("a", encoding="utf-8") as stream:
        process = subprocess.Popen(command, cwd=cwd, env=env, stdout=stream, stderr=subprocess.STDOUT,
                                   start_new_session=True)
    started.append({"name": f"router-admission-{name}", "pid": process.pid, "cwd": str(cwd), "command": command})
    url = f"http://127.0.0.1:{port}"
    wait_port(url, process=process, log_path=log_path)
    verify_router_listener(url)
    return url


def verify_router_listener(url: str) -> None:
    port = urlparse(url).port
    if shutil.which("ss"):
        listeners = subprocess.check_output(["ss", "-H", "-ltn", f"sport = :{port}"], text=True)
        addresses = [line.split()[3].rsplit(":", 1)[0].strip("[]") for line in listeners.splitlines()]
    elif shutil.which("lsof"):
        listeners = subprocess.check_output(
            ["lsof", "-nP", f"-iTCP:{port}", "-sTCP:LISTEN", "-Fn"], text=True
        )
        addresses = []
        for line in listeners.splitlines():
            if not line.startswith("n"):
                continue
            address = line[1:].removesuffix(" (LISTEN)")
            if address.startswith("[") and "]" in address:
                addresses.append(address[1:address.index("]")])
            else:
                addresses.append(address.rsplit(":", 1)[0])
    else:
        raise RuntimeError("cannot verify Router loopback listener; install ss or lsof")
    if not addresses or any(host not in {"127.0.0.1", "::1"} for host in addresses):
        raise RuntimeError(f"Router must listen only on loopback for a local test (port {port})")


def start(args: argparse.Namespace) -> int:
    config = json.loads(args.config.read_text(encoding="utf-8"))
    projects = select_projects(config, args.project)
    target = None
    if getattr(args, "project_review", None):
        target = project_run_target(args.project_review, args.project, args.run_id)
        if args.project not in config["projects"][args.project]["repositories"]:
            raise RuntimeError("Reviewed product missing from source repositories")
    base = read_env(args.env_file)
    ports = local_service_ports(base)
    services = list(dict.fromkeys(service for name in projects for service in config["projects"][name]["services"]))
    project_ai_provider = project_ai_fixture.model_provider({**os.environ, **base}) if "project-ai" in services else None
    database_names = {}
    if "warehouse-webdav" in services and "warehouse-api" not in services:
        services.append("warehouse-api")
    service_ports = {}
    port_owners = {}
    for name in services:
        if name == "warehouse-webdav":
            continue  # warehouse-api serves WebDAV on the same listener.
        definition = config["services"][name]
        url_key = definition.get("url_key")
        port = ports[url_key] if url_key else definition.get("port")
        if port is None:
            continue
        if not url_key and definition.get("kind") == "product-service":
            port += int(os.environ.get("TESTER_LOCAL_PORT_OFFSET", "10000"))
        if port in port_owners:
            raise RuntimeError(f"local port {port} is configured for both {port_owners[port]} and {name}")
        service_ports[name] = port
        port_owners[port] = name
        listening = tcp_ready("127.0.0.1", port)
        if name in MIDDLEWARE_NAMES:
            if not listening:
                raise RuntimeError(f"middleware {name} is unavailable on local port {port}; start it first")
        elif listening:
            raise RuntimeError(f"local port {port} is already in use; stop the existing service before local-source testing")
    if "router-api" in services:
        database_names["router"] = f"tester_router_e2e_{secrets.token_hex(4)}"
    if "warehouse-api" in services:
        database_names["warehouse"] = f"tester_warehouse_e2e_{secrets.token_hex(4)}"
    source_root = args.source_root.resolve()
    worktree_root = args.runtime / "worktrees"
    source_projects = sorted({repo for name in projects for repo in config["projects"][name]["repositories"]})
    missing = [project for project in source_projects if not (source_root / project).is_dir()]
    if missing:
        raise RuntimeError("missing source repositories: " + ", ".join(missing))
    if "chat" in projects:
        with socket.socket() as listener:
            listener.bind(("127.0.0.1", 0))
            ports["CHAT_ACCESS_CODE_BASE_URL"] = listener.getsockname()[1]
    sources: dict[str, Path] = {}
    shas: dict[str, str] = {}
    # Resolve all commits first so a missing repository or remote branch
    # cannot leave a partially materialized full-run environment.
    fetched: dict[str, str] = {}
    for project in source_projects:
        original = source_root / project
        if target:
            sha = reviewed_source_commit(original, base, target if project == args.project else None)
        else:
            sha = fetch_main_commit(original, base)
        if not sha or len(sha) != 40:
            raise RuntimeError(f"could not resolve community main for {project}")
        fetched[project] = sha
    for project in source_projects:
        sources[project] = source_checkout(project, source_root, worktree_root, fetched[project], ports, database_names,
                                           reviewed=target is not None)
        shas[project] = fetched[project]

    overrides = {key: f"http://127.0.0.1:{value}" for key, value in ports.items()
                 if key != "MARKETPLACE_LOCAL_BASE_URL" or "marketplace-static" in services}
    if "node-web" in services:
        overrides["NODE_BASE_URL"] = node_web_origin(ports["NODE_BASE_URL"])
    if "wallet" in projects:
        overrides["WALLET_MPC_LOCAL_URL"] = overrides["NODE_API_URL"]
    if "social" in projects:
        overrides["SOCIAL_SIWE_DOMAIN"] = urlparse(overrides["SOCIAL_WEB_URL"]).netloc
        overrides["SOCIAL_RTC_URL"] = overrides["SOCIAL_RTC_PORT"]
    overrides["TEST_ENV"] = "local"
    warehouse_fixture = None
    warehouse_test_env = {}
    if "warehouse-api" in services:
        warehouse_fixture = ("tester-warehouse-e2e", secrets.token_urlsafe(24), "0x" + secrets.token_hex(20))
        warehouse_test_env = {
            "WAREHOUSE_USER": warehouse_fixture[0], "WAREHOUSE_PASS": warehouse_fixture[1], "WAREHOUSE_AUTH_TOKEN": "",
        }
    social_storage_env = {}
    project_storage_env = {}
    if "book" in sources:
        overrides["BOOK_REPO_PATH"] = str(sources["book"])
    if "marketplace" in sources:
        overrides["MARKETPLACE_REPO_PATH"] = str(sources["marketplace"])
    if "wallet" in sources:
        overrides["WALLET_REPO_PATH"] = str(sources["wallet"])
        overrides["WALLET_EXTENSION_PATH"] = str(sources["wallet"])
    args.runtime.mkdir(parents=True, exist_ok=True, mode=0o700)
    logs = args.runtime / "logs"
    logs.mkdir(parents=True, exist_ok=True, mode=0o700)
    stamps = args.runtime / "build-stamps"
    order = {name: index for index, name in enumerate((
        "postgresql", "redis", "mysql", "mailpit",
        "node-api", "node-web", "router-api", "router-worker", "router-web",
        "warehouse-api", "warehouse-webdav", "warehouse-admin", "warehouse-web",
        "chat-web", "social-platform", "social-server", "social-rtc", "social-identity", "social-web",
        "project-ai", "project-api", "knowledge-api", "knowledge-web", "orchestrator-api", "orchestrator-web",
    ))}
    services.sort(key=lambda name: order.get(name, 999))
    started: list[dict] = []
    started_groups: set[str] = set()
    # Keep the private Tester environment available to every local product
    # process.  The source-mode runner previously used only the generated
    # loopback overrides here, which silently dropped BYOK credentials and
    # other product-specific settings from TESTER_ENV_FILE.  Router then
    # started without its personal upstream and Chat could not provision a
    # live Router token.  Generated values must win over the file values so
    # each batch still uses its isolated ports and databases.
    env = service_env({**base, **overrides})
    configure_maven_mirror(args.runtime, env)
    for project, repo in sources.items():
        prepare_dependencies(project, repo, services, args.runtime, env, logs)
    local_databases: list[dict[str, str]] = []
    node_redirect_updates: list[dict[str, str | bool]] = []
    node_config = None
    node_database = None
    node_test_env = {}
    router_test_env = {}
    chat_test_env = {}
    project_test_env = {}
    chat_app_id = str(uuid4()) if "chat" in projects else None
    chat_policy = chat_identity_policy(chat_app_id, overrides) if chat_app_id else None
    try:
        if should_create_node_fixture(services):
            node_database = f"tester_node_e2e_{secrets.token_hex(8)}"
            node_config, admin_key = start_node_fixture(
                sources["node"], source_root / "node", args.runtime, node_database, chat_policy,
            )
            local_databases.append({"engine": "node-postgres", "name": node_database})
            node_test_env = {"NODE_TEST_DATABASE": node_database, "NODE_TEST_ADMIN_PRIVATE_KEY": admin_key}

        if "node-api" in services and should_update_node_identity_redirect(projects):
            router_config = sources["router"] / "config.yaml"
            configure_router_identity_callback(router_config, overrides["ROUTER_BASE_URL"])
        if database_names.get("router"):
            router_config = sources["router"] / "config.yaml"
            router_redis = start_router_redis_fixture(
                database_names["router"], started, env.get("TESTER_ROUTER_REDIS_IMAGE") or "redis:7.2.6-alpine",
            )
            private_yaml_copy(router_config, router_config, {
                "redis": {"conn_string": router_redis + "/0", "master_name": "", "password": ""},
            })
            create_router_test_database(router_config, database_names["router"])
            local_databases.append({"engine": "postgres", "name": database_names["router"]})
            if "router" in projects:
                router_config = sources["router"] / "config.yaml"
                router_test_env = router_fixture_env(sources, database_names["router"], overrides["ROUTER_BASE_URL"])
                callback_token = secrets.token_urlsafe(32)
                private_yaml_copy(router_config, router_config, {
                    "database": {"log_sql_dsn": ""},
                    "feature": {"debug": False},
                    "metrics": {"enabled": True, "queue_size": 10, "success_rate_threshold": 0.8, "auto_recover_after_seconds": 4},
                    "operation": {"top_up_mode": "redirect", "top_up_link": overrides["ROUTER_BASE_URL"] + "/fixture-cashier",
                                  "top_up_sign_secret": secrets.token_urlsafe(32), "top_up_callback_token": callback_token,
                                  "top_up_api_create_url": "", "top_up_api_query_url": ""},
                    "notify": {"provider": "", "webhook_url": "", "secret": "", "token": ""},
                })
                configure_router_e2e_rate_limits(router_config)
                router_test_env["ROUTER_LOCAL_TOPUP_CALLBACK_TOKEN"] = callback_token

            build_for("router", sources["router"], stamps, env)
            verify_router_api_migration_gate(
                sources["router"], router_config, logs, int(yaml_scalar(router_config, "server", "port")),
            )
            run_router_migrations_concurrently(sources["router"], router_config, logs)
            no_redis_config = args.runtime / "configs/router-migrate-no-redis.yaml"
            private_yaml_copy(router_config, no_redis_config, {"redis": {"conn_string": ""}})
            run_router_migrations(sources["router"], no_redis_config, logs)

        if database_names.get("warehouse"):
            create_warehouse_test_database(source_root / "warehouse" / "config.yaml", database_names["warehouse"])
            local_databases.append({"engine": "warehouse-postgres", "name": database_names["warehouse"], "worktree": str(sources["warehouse"])})

        for name in services:
            if name in MIDDLEWARE_NAMES:
                continue
            if name == "project-ai":
                project_ai_fixture.start_fixture(
                    sources["project"], "tester-project-ai-" + secrets.token_hex(8), logs, started,
                )
                continue
            group = name.split("-", 1)[0]
            if name in SOCIAL_BACKEND_SERVICES and group in started_groups:
                continue
            if name in {"warehouse-webdav", "warehouse-admin"} and "warehouse" in started_groups:
                continue
            info = command_for(name, sources, ports)
            if info is None:
                raise RuntimeError(f"no local-source adapter for {name}")
            cwd, command, extra_env = info
            if name == "warehouse-api" and warehouse_fixture:
                extra_env["WEBDAV_ADMIN_ADDRESSES"] = warehouse_fixture[2]
            if name == "node-api" and node_config:
                extra_env["APP_CONFIG_PATH"] = str(node_config)
            if not cwd.is_dir():
                raise RuntimeError(f"source directory is missing for {name}: {cwd}")
            project = next((item for item in ("node", "router", "warehouse", "chat", "social", "project", "knowledge", "orchestrator") if item in cwd.parts), None)
            process_env = service_env({**base, **overrides}, extra_env)
            if name in SOCIAL_BACKEND_SERVICES:
                app_id = str(uuid4())
                callback = overrides["SOCIAL_WEB_URL"] + "/api/identity/callback"
                node_test_database(node_database, node_identity_application_insert_sql(app_id, callback, "social", {}), connect_to_fixture=True)
                process_env["JAVA_TOOL_OPTIONS"] += (
                    f" -Didentity.nodeBaseUrl={overrides['NODE_API_URL']}"
                    f" -Didentity.appId={app_id} -Didentity.callbackUrl={callback}"
                )
                if "social" in projects:
                    process_env.update(social_storage_env)
            if name == "project-api":
                if not project_storage_env:
                    raise RuntimeError("Project requires isolated Warehouse S3 credentials")
                process_env.update(project_storage_env)
                app_id = str(uuid4())
                project_url = overrides["PROJECT_BASE_URL"]
                process_env.update(project_office_environment(project_url, {**base, **os.environ}))
                callback = project_url + "/api/passport/callback"
                node_test_database(node_database, node_identity_application_insert_sql(app_id, callback, "project", {}), connect_to_fixture=True)
                process_env.update({"APP_URL": project_url, "IDENTITY_NODE_URL": overrides["NODE_API_URL"], "IDENTITY_CLIENT_ID": app_id})
                database = f"tester_project_e2e_{secrets.token_hex(4)}"
                process_env.update(create_project_test_database(database, service_ports["mysql"]))
                local_databases.append({"engine": "mysql", "name": database})
                project_test_env = {
                    "PROJECT_TEST_MEMBER_EMAIL": "tester-member@e2e.local",
                    "PROJECT_TEST_MEMBER_PASSWORD": "Aa1!" + secrets.token_hex(12),
                }
            if name in {"node-web", "warehouse-web"}:
                build_preview_web(cwd, shas[group], process_env, logs / f"{name}-build.log")
            elif project:
                build_for(project, sources[project], stamps, env)
            if name == "orchestrator-api":
                process_env.update(prepare_orchestrator_identity(
                    overrides["NODE_API_URL"], args.state.parent, overrides["ORCHESTRATOR_BASE_URL"],
                ))
                database = f"tester_orchestrator_e2e_{secrets.token_hex(8)}"
                process_env["HUB_DATABASE_URL"] = create_orchestrator_database(database, service_ports["postgresql"])
                local_databases.append({"engine": "orchestrator-postgres", "name": database})
                orchestrator_step(cwd, process_env, logs, "migrate")
            if name == "chat-web":
                process_env.update(configure_chat_identity(node_database, overrides, chat_app_id, chat_policy))
                skill_log = (logs / "chat-skill-build.log").open("a", encoding="utf-8")
                try:
                    subprocess.run(
                        ["npm", "run", "skill"], cwd=cwd, env=process_env,
                        stdout=skill_log, stderr=subprocess.STDOUT, check=True,
                    )
                finally:
                    skill_log.close()
            if name == "marketplace-static":
                with (logs / "marketplace-build.log").open("a", encoding="utf-8") as stream:
                    subprocess.run(["npm", "run", "build"], cwd=cwd, env=process_env,
                                   stdout=stream, stderr=subprocess.STDOUT, check=True, timeout=60)
                for name_in_catalog in ("index.json", "packages.json", "tools/index.json", "tools/packages.json"):
                    public_file = cwd / ".tester-catalog" / name_in_catalog
                    public_file.parent.mkdir(parents=True, exist_ok=True)
                    shutil.copyfile(cwd / name_in_catalog, public_file)
            url_key = config["services"].get(name, {}).get("url_key")
            log_path = logs / f"{name}.log"
            stream = log_path.open("a", encoding="utf-8")
            process = subprocess.Popen(command, cwd=cwd, env=process_env, stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
            stream.close()
            started.append({"name": name, "pid": process.pid, "cwd": str(cwd), "command": command, "log": str(log_path)})
            started_groups.add(group)
            if name in SOCIAL_BACKEND_SERVICES or name == "project-api":
                timeout = int(os.environ.get("TESTER_LOCAL_SERVICE_START_TIMEOUT", "300"))
                if process.wait(timeout=timeout) != 0:
                    raise RuntimeError(f"{name} startup failed; see {log_path}")
            if name in SOCIAL_BACKEND_SERVICES:
                for key in ("SOCIAL_BASE_URL", "SOCIAL_SERVER_PORT", "SOCIAL_RTC_PORT", "SOCIAL_IDENTITY_URL"):
                    wait_port(overrides[key])
                if "social" in projects:
                    overrides["SOCIAL_SHORT_TTL_IDENTITY_URL"] = start_social_short_ttl_issuer(
                        cwd, args.runtime, logs, process_env, started,
                    )
            elif url_key:
                wait_port(overrides[url_key], process=process, log_path=log_path)
                if name == "orchestrator-api":
                    check_orchestrator_ready(overrides[url_key])
            if name == "warehouse-api" and "warehouse-admin" in services:
                wait_port(overrides["WAREHOUSE_ADMIN_URL"], process=process, log_path=log_path)
            if name == "project-api":
                with (logs / "project-seed.log").open("a", encoding="utf-8") as stream:
                    subprocess.run(
                        ["./cmd", "artisan", "db:seed", "--class=SettingsTableSeeder", "--force"],
                        cwd=cwd, env=process_env, stdout=stream, stderr=subprocess.STDOUT,
                        check=True, timeout=60,
                    )
                verify_project_warehouse(cwd, process_env)
                grant_project_test_role(cwd, process_env, overrides["PROJECT_BASE_URL"], project_test_env)
                if project_ai_provider:
                    project_ai_fixture.configure_provider(overrides["PROJECT_BASE_URL"], project_test_env, project_ai_provider)
            if name == "warehouse-api" and warehouse_fixture and database_names.get("warehouse"):
                seed_warehouse_fixture_user(
                    source_root / "warehouse" / "config.yaml",
                    database_names["warehouse"],
                    warehouse_fixture[0],
                    warehouse_fixture[1],
                    warehouse_fixture[2],
                )
                if "project" in projects:
                    project_storage_env = project_warehouse_environment(
                        overrides["WAREHOUSE_WEBDAV_URL"], overrides["WAREHOUSE_ADMIN_URL"],
                        warehouse_fixture[0], warehouse_fixture[1],
                    )
                if "social" in projects:
                    access_key, secret_key = create_warehouse_s3_credential(
                        overrides["WAREHOUSE_WEBDAV_URL"], warehouse_fixture[0],
                        warehouse_fixture[1], "/services/social/attachments",
                    )
                    social_storage_env = social_warehouse_environment(
                        overrides["WAREHOUSE_ADMIN_URL"], overrides["SOCIAL_BASE_URL"],
                        access_key, secret_key,
                    )
            if name == "router-api":
                verify_router_listener(overrides[url_key])
            if name == "router-worker":
                wait_process_log(process, log_path, "worker mode ready", name)
            if name == "chat-web" and "chat" in projects:
                chat_test_env = start_chat_access_code_instance(
                    cwd, source_root, args.runtime, shas["chat"], ports, logs, process_env, started,
                )
            if name == "router-api" and router_test_env:
                router_test_env["ROUTER_PEER_BASE_URL"] = start_router_peer(
                    cwd, args.runtime, logs, router_config, process_env, started,
                )
                admission_urls = []
                for admission_name in ("a", "b"):
                    with socket.socket() as listener:
                        listener.bind(("127.0.0.1", 0))
                        admission_port = listener.getsockname()[1]
                    admission_urls.append(start_router_admission_instance(
                        admission_name, cwd, args.runtime, logs, router_config, process_env,
                        started, admission_port, 2,
                    ))
                router_test_env["ROUTER_ADMISSION_BASE_URL"] = admission_urls[0]
                router_test_env["ROUTER_ADMISSION_PEER_BASE_URL"] = admission_urls[1]
                # Restricted API behavior needs a separate process and schema.
                with socket.socket() as listener:
                    listener.bind(("127.0.0.1", 0))
                    restricted_port = listener.getsockname()[1]
                restricted_db = f"tester_router_e2e_{secrets.token_hex(4)}"
                create_router_test_database(router_config, restricted_db)
                local_databases.append({"engine": "postgres", "name": restricted_db})
                restricted_config = args.runtime / "configs/router-restricted.yaml"
                private_yaml_copy(router_config, restricted_config, {
                    "server": {"port": restricted_port},
                    "auth": {"auto_register_enabled": False},
                    "redis": {"conn_string": router_redis + "/1"},
                    "feature": {"disable_openai_compat": True, "debug": False},
                    "rate_limit": {"critical_rate_limit": 20, "critical_rate_limit_duration_seconds": 30},
                    "database": {"sql_dsn": dsn_with_database(yaml_scalar(router_config, "database", "sql_dsn"), restricted_db)},
                })
                run_router_migrations(sources["router"], restricted_config, logs)
                restricted_command = ["build/router", "--mode", "api", "--config", str(restricted_config), "--port", str(restricted_port)]
                with (logs / "router-restricted.log").open("a", encoding="utf-8") as stream:
                    restricted = subprocess.Popen(restricted_command, cwd=cwd, env=process_env,
                                                  stdout=stream, stderr=subprocess.STDOUT, start_new_session=True)
                started.append({"name": "router-restricted", "pid": restricted.pid, "cwd": str(cwd),
                                "command": restricted_command})
                restricted_url = f"http://127.0.0.1:{restricted_port}"
                wait_port(restricted_url, process=restricted, log_path=logs / "router-restricted.log")
                verify_router_listener(restricted_url)
                router_test_env["ROUTER_RESTRICTED_BASE_URL"] = restricted_url
            if name == "node-api" and should_update_node_identity_redirect(projects):
                callback_url = yaml_scalar(sources["router"] / "config.yaml", "identity", "callback_url")
                app_id = yaml_scalar(sources["router"] / "config.yaml", "identity", "app_id")
                node_redirect_updates.append(update_node_identity_redirect(app_id, callback_url, node_database))
            if name == "node-api" and "chat" in projects:
                configure_chat_backend_trust(sources, overrides)
        for name, port in service_ports.items():
            if name in MIDDLEWARE_NAMES:
                continue
            if not tcp_ready("127.0.0.1", port):
                raise RuntimeError(f"local service {name} is not ready on port {port}")
    except Exception:
        for item in reversed(started):
            stop_item(item)
        for update in reversed(node_redirect_updates):
            restore_node_identity_redirect(update)
        for database in reversed(local_databases):
            if database["engine"] == "postgres":
                drop_router_test_database(database["name"])
            elif database["engine"] == "orchestrator-postgres":
                drop_orchestrator_database(database["name"])
            elif database["engine"] == "node-postgres":
                stop_node_fixture(args.runtime, database["name"])
            elif database["engine"] == "warehouse-postgres":
                drop_warehouse_test_database(database["name"], sources["warehouse"])
            elif database["engine"] == "mysql":
                drop_project_test_database(database["name"])
        raise
    args.state.write_text(json.dumps({"started": started, "env": overrides, "projects": projects, "local_databases": local_databases, "node_redirect_updates": node_redirect_updates}, indent=2) + "\n", encoding="utf-8")
    source_commits = {project: sha for project, sha in shas.items()}
    manifest = {
        "projects": projects,
        "source_commits": source_commits,
        "runtime_overrides": {
            "network_bind": "loopback",
            "ports": "isolated local-source port range",
            "config": "private runtime copies per source worktree",
        },
    }
    if target:
        manifest["project_target"] = target
    args.manifest.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    args.manifest.write_text(json.dumps(manifest, indent=2) + "\n", encoding="utf-8")
    exports = {**overrides, **node_test_env, **router_test_env, **warehouse_test_env, **social_storage_env, **project_test_env, **chat_test_env,
               "TESTER_LOCAL_SOURCE_MANIFEST": str(args.manifest)}
    if target:
        exports.update(TESTER_SOURCE_SHA=target["tester_sha"], TESTER_TARGET_SHA=target["head_sha"],
                       TESTER_PROJECT_REVIEW_SHA256=target["review_sha256"])
    args.env_output.write_text("".join(f"export {key}={shlex.quote(value)}\n" for key, value in exports.items()), encoding="utf-8")
    args.env_output.chmod(0o600)
    print(f"Started {len(started)} local source services for {', '.join(projects)}")
    return 0


def stop(args: argparse.Namespace) -> int:
    if not args.state.exists():
        return 0
    state = json.loads(args.state.read_text(encoding="utf-8"))
    for item in reversed(state.get("started", [])):
        stop_item(item)
    for update in reversed(state.get("node_redirect_updates", [])):
        restore_node_identity_redirect(update)
    for database in reversed(state.get("local_databases", [])):
        if database.get("engine") == "postgres":
            drop_router_test_database(database.get("name", ""))
        elif database.get("engine") == "orchestrator-postgres":
            drop_orchestrator_database(database.get("name", ""))
        elif database.get("engine") == "node-postgres":
            stop_node_fixture(args.runtime, database.get("name", ""))
        elif database.get("engine") == "warehouse-postgres":
            drop_warehouse_test_database(database.get("name", ""), Path(database["worktree"]) if database.get("worktree") else None)
        elif database.get("engine") == "mysql":
            drop_project_test_database(database["name"])
    args.state.unlink(missing_ok=True)
    args.env_output.unlink(missing_ok=True)
    return 0


def stop_item(item: dict) -> None:
    if project_ai_fixture.stop_resource(item):
        return
    if item.get("name") == "router-redis":
        name = item.get("container", "")
        if not re.fullmatch(r"tester-router-redis-[a-f0-9]{8}", name):
            raise RuntimeError("invalid Router Redis fixture name")
        subprocess.run(["docker", "rm", "--force", name], check=False, stdout=subprocess.DEVNULL)
        return
    cwd = Path(item["cwd"])
    command = item.get("command", [])
    if command and command[0] == "scripts/starter.sh":
        subprocess.run(["scripts/starter.sh", "stop"], cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    elif command and command[0] == "./cmd":
        subprocess.run(["./cmd", "local-stop"], cwd=cwd, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False)
    else:
        try:
            os.killpg(item["pid"], signal.SIGTERM)
        except (ProcessLookupError, PermissionError):
            pass
        deadline = time.time() + 10
        while time.time() < deadline:
            try:
                os.kill(item["pid"], 0)
            except ProcessLookupError:
                break
            except PermissionError:
                pass
            time.sleep(0.2)
        try:
            os.killpg(item["pid"], signal.SIGKILL)
        except (ProcessLookupError, PermissionError):
            pass


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("start", "stop"))
    parser.add_argument("project", help="one project or all")
    parser.add_argument("--source-root", type=Path, default=DEFAULT_SOURCE_ROOT)
    parser.add_argument("--env-file", type=Path, default=None)
    parser.add_argument("--runtime", type=Path, default=DEFAULT_RUNTIME)
    parser.add_argument("--state", type=Path)
    parser.add_argument("--env-output", type=Path)
    parser.add_argument("--manifest", type=Path)
    parser.add_argument("--project-review", type=Path)
    parser.add_argument("--run-id")
    parser.add_argument("--config", type=Path, default=DEFAULT_CONFIG)
    args = parser.parse_args()
    args.state = args.state or args.runtime / "state.json"
    args.env_output = args.env_output or args.runtime / "env.sh"
    args.manifest = args.manifest or args.runtime / "source-manifest.json"
    if args.env_file is None:
        candidate = ROOT / ".env.local"
        args.env_file = candidate if candidate.exists() else None
    try:
        return start(args) if args.action == "start" else stop(args)
    except (OSError, RuntimeError, subprocess.CalledProcessError, json.JSONDecodeError) as error:
        print(f"Local-source service manager failed: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
