"""Provide the real AI Assistant dependency for an isolated Project batch.

The model provider comes from the existing private E2E upstream settings.
Only the disposable Project database receives those credentials. Containers,
installation metadata and the Docker network belong to this batch.
"""

from __future__ import annotations

import json
from pathlib import Path
import re
import subprocess
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse
from urllib.request import Request, urlopen


AI_IMAGE = "dootask/ai:0.5.4"
REDIS_IMAGE = "redis:7.2.6-alpine"
FIXTURE_PATTERN = r"tester-project-ai-[a-f0-9]{16}"


def model_provider(env: dict[str, str]) -> dict[str, str]:
    """Use one complete provider configuration, without mixing credentials."""
    keys = ("ROUTER_PERSONAL_UPSTREAM_BASE_URL", "ROUTER_PERSONAL_UPSTREAM_KEY", "ROUTER_PERSONAL_UPSTREAM_MODEL")
    values = {key: env.get(key, "").strip() for key in keys}
    missing = [key for key, value in values.items() if not value]
    if missing:
        raise RuntimeError("Project AI generation requires private E2E settings: " + ", ".join(missing))
    parsed = urlparse(values[keys[0]])
    if parsed.scheme not in {"http", "https"} or not parsed.hostname or parsed.username or parsed.password:
        raise RuntimeError("Project AI upstream must be an HTTP(S) URL without embedded credentials")
    if parsed.query or parsed.fragment:
        raise RuntimeError("Project AI upstream must not contain query parameters or a fragment")
    # Router BYOK accepts a service origin. Project appends /chat/completions
    # directly to the API base, so supply /v1 only for a bare origin. Preserve
    # explicit provider paths (e.g. /v1beta/openai) and the shared BYOK setting.
    base_url = values[keys[0]].rstrip("/")
    if not parsed.path.strip("/"):
        base_url += "/v1"
    return {
        "openai_base_url": base_url,
        "openai_key": values[keys[1]],
        "openai_model": values[keys[2]],
        "openai_models": values[keys[2]],
    }


def project_request(origin: str, path: str, payload: dict | None = None, token: str = "") -> dict:
    parsed = urlparse(origin)
    if parsed.scheme != "http" or parsed.hostname not in {"127.0.0.1", "localhost", "::1"} or not parsed.port:
        raise RuntimeError("Project AI setup requires a loopback Project instance")
    headers = {"Content-Type": "application/json", "platform": "web"}
    if token:
        headers["token"] = token
    request = Request(origin.rstrip("/") + path, data=json.dumps(payload).encode() if payload is not None else None,
                      headers=headers)
    try:
        with urlopen(request, timeout=30) as response:
            result = json.load(response)
    except (OSError, ValueError):
        # Responses can contain provider credentials. Keep them out of logs.
        raise RuntimeError(f"Project AI setup request failed at {path}") from None
    if not isinstance(result, dict) or result.get("ret") != 1:
        raise RuntimeError(f"Project AI setup was rejected at {path}")
    return result


def configure_provider(origin: str, member: dict[str, str], provider: dict[str, str]) -> None:
    logged_in = project_request(origin, "/api/users/login", {
        "email": member["PROJECT_TEST_MEMBER_EMAIL"], "password": member["PROJECT_TEST_MEMBER_PASSWORD"],
    })
    token = str(logged_in.get("data", {}).get("token", ""))
    if not token:
        raise RuntimeError("Project AI setup login did not return a session")
    try:
        project_request(origin, "/api/adminmode/switch", {"mode": "admin"}, token)
        # Follow the settings page lifecycle. Its initial read creates the
        # defaults in a brand-new disposable database before the first save.
        project_request(origin, "/api/system/setting/aibot", token=token)
        project_request(origin, "/api/system/setting/aibot", {"type": "save", **provider}, token)
        saved = project_request(origin, "/api/system/setting/aibot", token=token)
        values = saved.get("data")
        missing = [key for key, value in provider.items() if not isinstance(values, dict) or values.get(key) != value]
        if missing:
            raise RuntimeError("Project AI provider settings were not persisted for fields " + ", ".join(missing))
    finally:
        project_request(origin, "/api/users/logout", token=token)


def start_fixture(repo: Path, fixture: str, logs: Path, started: list[dict]) -> str:
    """Start real AI and Redis services before recording an installed app."""
    if not re.fullmatch(FIXTURE_PATTERN, fixture):
        raise RuntimeError("invalid Project AI fixture name")
    marker = repo / ".tester-source-checkout"
    if not marker.is_file():
        raise RuntimeError("Project AI fixtures require a managed source worktree")
    installation = repo / "docker/appstore/config/ai/config.yml"
    if installation.is_symlink():
        raise RuntimeError("refusing to replace a symlink Project AI installation")
    if installation.exists():
        try:
            previous = json.loads(installation.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            raise RuntimeError("refusing to replace an unmanaged Project AI installation") from None
        if not isinstance(previous, dict) or not re.fullmatch(FIXTURE_PATTERN, str(previous.get("tester_fixture", ""))):
            raise RuntimeError("refusing to replace an unmanaged Project AI installation")
    logs.mkdir(parents=True, exist_ok=True, mode=0o700)
    log_path = logs / "project-ai.log"
    with log_path.open("a", encoding="utf-8") as stream:
        for image in (AI_IMAGE, REDIS_IMAGE):
            inspected = subprocess.run(["docker", "image", "inspect", image], stdout=subprocess.DEVNULL,
                                       stderr=stream, check=False, timeout=15)
            if inspected.returncode:
                raise RuntimeError(f"Project AI fixture image is missing; pull {image} before running Project E2E")
        subprocess.run(["docker", "network", "create", fixture], stdout=stream, stderr=subprocess.STDOUT,
                       check=True, timeout=30)
        started.append({"name": "project-ai-network", "resource": fixture})
        redis_name = fixture + "-redis"
        subprocess.run([
            "docker", "run", "--detach", "--rm", "--pull", "never", "--name", redis_name,
            "--network", fixture, "--network-alias", "redis", REDIS_IMAGE,
            "redis-server", "--save", "", "--appendonly", "no",
        ], stdout=stream, stderr=subprocess.STDOUT, check=True, timeout=30)
        started.append({"name": "project-ai-container", "resource": redis_name})
        ai_name = fixture + "-service"
        subprocess.run([
            "docker", "run", "--detach", "--rm", "--pull", "never", "--name", ai_name,
            "--network", fixture, "--publish", "127.0.0.1::5001",
            "--env", "REDIS_HOST=redis", "--env", "REDIS_PORT=6379", "--env", "REDIS_PASSWORD=",
            "--env", "RAG_ENABLED=false", AI_IMAGE,
        ], stdout=stream, stderr=subprocess.STDOUT, check=True, timeout=30)
        started.append({"name": "project-ai-container", "resource": ai_name})
        address = subprocess.check_output(["docker", "port", ai_name, "5001/tcp"], text=True, timeout=15).strip()
        if not re.fullmatch(r"127\.0\.0\.1:[0-9]{1,5}", address):
            raise RuntimeError("Project AI fixture must listen only on a loopback port")
        origin = "http://" + address
        deadline = time.monotonic() + 90
        while time.monotonic() < deadline:
            try:
                with urlopen(origin + "/health", timeout=2) as response:
                    health = json.load(response)
                if health.get("status") == "healthy" and health.get("redis") == "connected":
                    break
            except (HTTPError, URLError, OSError, ValueError):
                pass
            time.sleep(0.5)
        else:
            subprocess.run(["docker", "logs", ai_name], stdout=stream, stderr=subprocess.STDOUT,
                           check=False, timeout=15)
            raise RuntimeError(f"Project AI fixture did not become healthy; see {log_path}")
    installation.parent.mkdir(parents=True, exist_ok=True, mode=0o700)
    started.append({"name": "project-ai-installation", "resource": fixture, "path": str(installation)})
    installation.write_text(json.dumps({
        "id": "ai", "status": "installed", "install_version": "0.5.4",
        "tester_fixture": fixture, "tester_health_url": origin + "/health",
    }) + "\n", encoding="utf-8")
    installation.chmod(0o600)
    return origin


def stop_resource(item: dict) -> bool:
    """Return whether this is an owned AI resource, with strict name checks."""
    kind = item.get("name", "")
    if kind not in {"project-ai-network", "project-ai-container", "project-ai-installation"}:
        return False
    resource = item.get("resource", "")
    pattern = FIXTURE_PATTERN + (r"-(?:redis|service)" if kind == "project-ai-container" else "")
    if not re.fullmatch(pattern, resource):
        raise RuntimeError("invalid Project AI cleanup resource")
    if kind == "project-ai-installation":
        path = Path(item.get("path", ""))
        if path.parts[-5:] != ("docker", "appstore", "config", "ai", "config.yml"):
            raise RuntimeError("invalid Project AI installation cleanup path")
        if path.is_symlink():
            raise RuntimeError("Project AI installation must not be a symlink")
        if path.exists():
            contents = json.loads(path.read_text(encoding="utf-8"))
            if contents.get("tester_fixture") != resource:
                raise RuntimeError("Project AI installation ownership changed")
            path.unlink()
    else:
        command = ["docker", "network", "rm", resource] if kind == "project-ai-network" else ["docker", "rm", "--force", resource]
        subprocess.run(command, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, check=False, timeout=30)
    return True
