"""Publish a redacted snapshot of the existing Playwright HTML report."""

import base64
import io
import json
import os
from pathlib import Path
import re
import zipfile

import report_attachments as evidence


REPO = Path(__file__).resolve().parents[1]
DEPLOY_ROOT = REPO.parent
SOURCE = Path(os.environ.get('TESTER_REPORT_SOURCE', str(REPO / 'reports/index.html')))
TARGET = Path(os.environ.get('TESTER_REPORT_TARGET', '/data/test-results/index.html'))
ENV_FILES = [
    Path(os.environ.get('TESTER_ENV_FILE') or REPO / '.env.local'),
    REPO / '.env.local',
    DEPLOY_ROOT / 'chat/.env',
    DEPLOY_ROOT / 'warehouse/.env',
    DEPLOY_ROOT / 'project/.env',
    DEPLOY_ROOT / 'node/web/.env.local',
    DEPLOY_ROOT / 'social/config/runtime.env',
]
EMBEDDED_ZIP = re.compile(rb'data:application/zip;base64,([A-Za-z0-9+/=]+)')
SECRET_NAME = re.compile(r'(KEY|PASS|TOKEN|PRIVATE|SECRET|AUTH)', re.I)
SECRET_SHAPES = [
    re.compile(rb'sk-[A-Za-z0-9_-]{12,}'),
    re.compile(rb'(?:yyak_|yysk_)[A-Za-z0-9_-]{12,}'),
    re.compile(rb'https://open\.feishu\.cn/open-apis/bot/v2/hook/[A-Za-z0-9_-]+'),
    re.compile(rb'Bearer\s+[A-Za-z0-9._~-]{12,}'),
    re.compile(rb'0x[a-fA-F0-9]{64}'),
    re.compile(rb'eyJ[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}'),
]


def configured_secrets() -> list[bytes]:
    secrets = {value.encode() for name, value in os.environ.items()
               if name.startswith('ROUTER_') and SECRET_NAME.search(name) and len(value) >= 8}
    for path in ENV_FILES:
        if not path.exists():
            continue
        for line in path.read_text(encoding='utf-8').splitlines():
            if '=' not in line or line.lstrip().startswith('#'):
                continue
            name, value = line.split('=', 1)
            if not SECRET_NAME.search(name):
                continue
            value = value.strip().strip("\"'")
            if len(value) >= 8:
                secrets.add(value.encode())
    return sorted(secrets, key=len, reverse=True)


def redact(data: bytes, secrets: list[bytes]) -> bytes:
    for secret in secrets:
        data = data.replace(secret, b'[REDACTED]')
    for pattern in SECRET_SHAPES:
        data = pattern.sub(b'[REDACTED]', data)
    return data


def assert_clean(data: bytes, secrets: list[bytes]) -> None:
    if any(secret in data for secret in secrets):
        raise RuntimeError('A configured secret remains in the report')
    if any(pattern.search(data) for pattern in SECRET_SHAPES):
        raise RuntimeError('A key-shaped value remains in the report')


def sanitize_metadata(name: str, raw: bytes, seen: set[str], secrets: list[bytes]) -> bytes:
    if not name.endswith('.json'):
        return raw
    value = json.loads(raw)
    tests = ([test for item in value.get('files', []) for test in item.get('tests', [])]
             if name == 'report.json' else value.get('tests', []))
    for test in tests:
        for result in test.get('results', []):
            # Keep indexes stable for steps referring to attachments.
            for item in result.get('attachments', []):
                mime = item.get('contentType', '')
                path = item.get('path')
                if mime in evidence.IMAGES and path:
                    if path not in seen:
                        private = Path(os.environ['TESTER_PRIVATE_RUN'])
                        if private.resolve().is_relative_to(TARGET.parent.resolve()):
                            raise ValueError('Private evidence must be outside the published run')
                        data = evidence.read_attachment(SOURCE.parent, path, evidence.IMAGES[mime])
                        evidence.decode_image(data, Path(path).suffix[1:])
                        evidence.write_file(private / path, data)
                        seen.add(path)
                    item.pop('body', None)
                elif item.get('name') == 'error-context' and mime == 'text/markdown' and path:
                    if path not in seen:
                        data = evidence.read_attachment(SOURCE.parent, path, ('md',))
                        # Never forward source excerpts, page snapshots or arbitrary files.
                        parts = re.split(rb'(?m)^# ', data)
                        clean = b''.join(b'# ' + part for part in parts
                                         if part.startswith((b'Test info\n', b'Error details\n')))
                        clean = redact(clean or b'Error context withheld.', secrets)
                        assert_clean(clean, secrets)
                        evidence.write_file(TARGET.parent / path, clean)
                        seen.add(path)
                    item.pop('body', None)
                elif not (not path and mime == 'text/plain' and item.get('name') in ('stdout', 'stderr')):
                    item.clear()
                    item.update(name='附件受限 / Restricted attachment', contentType='text/plain',
                                body='此附件不在报告中共享。 This attachment is not shared.')
    return json.dumps(value, ensure_ascii=False, separators=(',', ':')).encode()


source = SOURCE.read_bytes()
match = EMBEDDED_ZIP.search(source)
if not match:
    raise SystemExit('Expected embedded Playwright report archive not found')
secrets = configured_secrets()
archive_buffer = io.BytesIO()
seen = set()
with zipfile.ZipFile(io.BytesIO(base64.b64decode(match.group(1)))) as original:
    with zipfile.ZipFile(archive_buffer, 'w') as sanitized:
        for info in original.infolist():
            data = redact(original.read(info.filename), secrets)
            data = sanitize_metadata(info.filename, data, seen, secrets)
            assert_clean(data, secrets)
            sanitized.writestr(info, data)

clean_html = redact(source[:match.start(1)], secrets)
clean_html += base64.b64encode(archive_buffer.getvalue())
clean_html += redact(source[match.end(1):], secrets)
assert_clean(clean_html, secrets)
evidence.write_file(TARGET, clean_html)
print(f'published sanitized report: {TARGET}, attachments={len(seen)}')
