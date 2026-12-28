"""Preview or explicitly submit one published Tester product run to Project."""
import argparse
from datetime import datetime
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import stat
import sys
import time
from urllib.parse import urlsplit

from tester_analysis import CASE_ID, RUN_ID, SPEC, STAMP_FORMAT, read_object, validated_commit


class EvidenceError(ValueError):
    pass


def require(ok, message):
    if not ok:
        raise EvidenceError(message)


def origin(value, *, local=False):
    parts = urlsplit(value)
    secure = parts.scheme == "https" or (local and parts.scheme == "http" and parts.hostname == "127.0.0.1")
    require(secure and parts.hostname and parts.username is None and parts.password is None
            and value == f"{parts.scheme}://{parts.netloc}"
            and re.fullmatch(r"[a-zA-Z0-9.-]+(?::[0-9]+)?", parts.netloc)
            and parts.port != 0,
            "Use an HTTPS origin without credentials, paths or query strings")
    return parts


def instant(value):
    stamp = datetime.fromisoformat(value.replace("Z", "+00:00"))
    require(stamp.tzinfo is not None, "Missing time zone")
    return stamp


def verdict(cases, product, required):
    """Count every selected Playwright variant, including retries and expected failures."""
    counts = dict(passed=0, failed=0, skipped=0, flaky=0)
    observed = set()
    seen = set()
    for case in cases:
        spec = SPEC.fullmatch(case["file"])
        identifier = case["id"]
        ids = case["case_ids"]
        require(case["project"] == product and spec and spec[1] == product
                and ".." not in Path(case["file"]).parts and isinstance(identifier, str)
                and identifier and identifier not in seen and isinstance(ids, list)
                and all(CASE_ID.fullmatch(code) for code in ids), "Invalid or duplicate Playwright case")
        seen.add(identifier)
        selected = required.intersection(ids)
        if not selected:
            continue
        observed.update(selected)
        attempts = case["attempts"]
        require(isinstance(attempts, list), "Missing attempt data")
        if case["outcome"] in ("skipped", "not-run") or not attempts:
            counts["skipped"] += 1
        elif case["outcome"] == "flaky" or len(attempts) > 1:
            counts["flaky" if attempts[-1]["status"] == "passed" else "failed"] += 1
        elif (case["outcome"] == "expected" and case["expected_status"] == "passed"
              and attempts[0]["status"] == "passed" and type(attempts[0]["retry"]) is int
              and attempts[0]["retry"] == 0):
            counts["passed"] += 1
        else:
            counts["failed"] += 1
    require(observed, "No required cases were found in this run")
    return dict(case_ids=sorted(observed), missing_case_ids=sorted(required - observed), **counts)


def review_binding(snapshot, product, run):
    """Check the same contract before selecting source and before signing."""
    require(re.fullmatch(r"[a-z][a-z0-9-]*", product) and RUN_ID.fullmatch(run), "Invalid product or run")
    review = snapshot["review"]
    policy = review["tester_required"]
    binding = {k: review[k] for k in ("project_id", "task_id", "revision", "repository", "head_sha")}
    require(all(type(binding[k]) is int and binding[k] > 0 for k in ("project_id", "task_id", "revision"))
            and review["paused"] is False and binding["repository"] == f"yeying-community/{product}"
            and policy["suite"] == product, "Check task, product and repository in the pre-run review")
    ids = policy["case_ids"]
    require(isinstance(ids, list) and 1 <= len(ids) <= 100
            and all(len(code) <= 100 and CASE_ID.fullmatch(code) for code in ids)
            and len(set(ids)) == len(ids), "Invalid required cases")
    require(validated_commit(binding["head_sha"]) and validated_commit(policy["suite_revision"]),
            "Expected full product and Tester commit IDs")
    require(instant(snapshot["server_time"]) <= datetime.strptime(run, STAMP_FORMAT),
            "Read Project before starting the run")
    return binding


def reviewed_target(snapshot, binding):
    review = snapshot["review"]
    number = review["pull_number"]
    pr = review["evidence"]["pr"]
    require(type(number) is int and number > 0 and pr["source"] == "github" and pr["status"] == "passed",
            "Expected a merged PR verified by Project")
    return dict(**binding, pull_number=number, tester_sha=review["tester_required"]["suite_revision"],
                review_sha256=hashlib.sha256(encode(snapshot)).hexdigest())


def build_payload(snapshot, product, run, private, public, report_origin):
    origin(report_origin)
    binding = review_binding(snapshot, product, run)
    policy = snapshot["review"]["tester_required"]
    ids = policy["case_ids"]
    started = datetime.strptime(run, STAMP_FORMAT)

    private_run = private / "projects" / product / run
    public_run = public / "projects" / product / "runs" / run
    for base, directory in ((private, private_run), (public, public_run)):
        require(directory.resolve() == base.resolve() / directory.relative_to(base), "Unexpected run directory link")
    batch = read_object(private_run / "batch.json")
    summary = read_object(public_run / "summary.json")
    execution = read_object(private_run / "execution.json")
    sources = read_object(private_run / "source-commits.json")
    index = public_run / "index.html"
    require(batch.get("stage") == "published" and batch["mode"] == "local-source"
            and batch["run"] == summary["run"] == run and batch["project"] == summary["project"] == product
            and summary["report"] == f"runs/{run}/index.html"
            and not index.is_symlink() and index.is_file() and index.stat().st_size > 0,
            "Expected a published local-source product report")
    head = binding["head_sha"]
    suite = policy["suite_revision"]
    require(product in sources["projects"]
            and sources["source_commits"][product] == summary["source_commits"][product] == summary["target_sha"] == head
            and batch.get("target_sha") in (None, "", head)
            and batch["tester_sha"] == summary["tester_sha"] == suite,
            "Product or Tester SHA does not match the reviewed target")
    if "project_target" in sources or "project_review_sha256" in batch:
        target = sources["project_target"]
        expected = reviewed_target(snapshot, binding)
        require(all(target[key] == value for key, value in expected.items())
                and validated_commit(target["main_sha"]) and validated_commit(target["merge_sha"])
                and sources["projects"] == [product] and batch["target_sha"] == head
                and batch["project_review_sha256"] == expected["review_sha256"]
                and summary["source_commits"] == sources["source_commits"],
                "Reviewed batch does not match the original Project snapshot or source manifest")
    finished = instant(summary["finished_at"])
    require(instant(summary["started_at"]) == started <= finished <= instant(batch["finished_at"])
            and finished.timestamp() <= time.time() + 300, "Inconsistent run times")
    cases = execution["cases"]
    require(isinstance(cases, list) and cases and type(summary["tests"]) is int and len(cases) == summary["tests"]
            and execution["status"] == summary["status"] and execution["status"] in ("passed", "failed"),
            "Incomplete or inconsistent Playwright results")
    result = verdict(cases, product, set(ids))
    passed = (execution["status"] == "passed" and not result["missing_case_ids"] and result["passed"] >= len(ids)
              and not any(result[k] for k in ("failed", "flaky", "skipped")))
    details = dict(suite=product, suite_revision=suite, run_id=run, started_at=int(started.timestamp()),
                   occurred_at=int(finished.timestamp()), **result)
    require(len(encode(details)) <= 8000, "Tester evidence exceeds the Project size limit")
    return dict(**binding, kind="tester", status="passed" if passed else "failed", details=details,
                url=f"{report_origin}/report/projects/{product}/runs/{run}/index.html")


def encode(value):
    return json.dumps(value, separators=(",", ":"), sort_keys=True).encode()


def send(payload, destination, key_file):
    target = origin(destination, local=True)
    info = key_file.lstat()
    require(stat.S_ISREG(info.st_mode) and not info.st_mode & 0o077 and info.st_uid == os.getuid()
            and info.st_size <= 4096, "Use a private signing key file owned by this account")
    key = key_file.read_bytes().rstrip(b"\r\n")
    require(key and b"\n" not in key and b"\r" not in key, "Expected one non-empty signing key")
    # A changed payload for the same run must conflict instead of creating a second event.
    event = "run:" + hashlib.sha256(encode([payload["task_id"], payload["revision"],
                                          payload["details"]["run_id"]])).hexdigest()
    body = encode(payload)
    timestamp = str(int(time.time()))
    signature = hmac.new(key, timestamp.encode() + b"\n" + body, hashlib.sha256).hexdigest()
    transport = http.client.HTTPSConnection if target.scheme == "https" else http.client.HTTPConnection
    conn = transport(target.hostname, target.port, timeout=15)
    try:
        conn.request("POST", "/api/project/integration/receive", body, {
            "Content-Type": "application/json", "X-YY-Source": "tester", "X-YY-Event-ID": event,
            "X-YY-Timestamp": timestamp, "X-YY-Signature": signature,
        })
        response = conn.getresponse()
        require(response.status == 200, "No HTTP confirmation from Project. Re-read the task before retrying")
        raw = response.read(65537)
        require(len(raw) <= 65536, "Oversized receipt. Re-read the task before retrying")
        answer = json.loads(raw)
        data = answer.get("data")
        require(type(answer.get("ret")) is int and answer["ret"] == 1 and isinstance(data, dict)
                and type(data.get("event_id")) is int and data["event_id"] > 0
                and type(data.get("duplicate")) is bool, "Project did not confirm receipt. Re-read the task")
        return {"event_id": data["event_id"], "duplicate": data["duplicate"]}
    finally:
        conn.close()


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("--review", type=Path, required=True)
    parser.add_argument("--product", required=True)
    parser.add_argument("--run", required=True)
    parser.add_argument("--report-origin", required=True)
    parser.add_argument("--private", type=Path, default=os.getenv("TESTER_PRIVATE_REPORT_DIR", "/data/test-results-private"))
    parser.add_argument("--public", type=Path, default=os.getenv("TESTER_REPORT_DIR", "/data/test-results"))
    parser.add_argument("--send", action="store_true", help="POST the evidence once, without redirects or retries")
    parser.add_argument("--project-origin")
    parser.add_argument("--secret-file", type=Path)
    args = parser.parse_args(argv)
    if args.send and not (args.project_origin and args.secret_file):
        parser.error("--send requires --project-origin and --secret-file")
    try:
        payload = build_payload(read_object(args.review), args.product, args.run, args.private, args.public,
                                args.report_origin)
        output = {"preview": not args.send, "evidence": payload}
        if args.send:
            output["receipt"] = send(payload, args.project_origin, args.secret_file)
        print(json.dumps(output, indent=2))
        return 0
    except EvidenceError as exc:
        print(str(exc), file=sys.stderr)
    except (ValueError, KeyError, AttributeError, TypeError, OSError, http.client.HTTPException):
        print("Invalid evidence or unconfirmed delivery. Check the batch and re-read Project", file=sys.stderr)
    return 1


if __name__ == "__main__":
    sys.exit(main())
