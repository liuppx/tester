"""Join the sanitized Playwright details to JUnit without reading private artifacts."""
import base64
import html
import io
import json
from pathlib import Path
import re
import zipfile


def screenshots(report: Path) -> dict:
    """Index by the same source path and title path used by the Playwright JUnit reporter."""
    if not report.is_file():
        return {}
    data = re.search(rb'data:application/zip;base64,([A-Za-z0-9+/=]+)', report.read_bytes())
    if not data:
        return {}
    index = {}
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(data[1]))) as archive:
        for filename in archive.namelist():
            if filename == 'report.json' or not filename.endswith('.json'):
                continue
            for test in json.loads(archive.read(filename)).get('tests', []):
                key = (test.get('location', {}).get('file'),
                       ' › '.join([*test.get('path', []), test.get('title', '')]))
                if key in index:
                    # Ambiguous case names must never resolve to the wrong screenshot.
                    index[key] = None
                    continue
                entries = []
                for attempt, result in enumerate(test.get('results', []), 1):
                    seen = set()
                    for item in result.get('attachments', []):
                        path = item.get('path') or ''
                        if not re.fullmatch(r'data/[a-f0-9]{40}\.(?:png|jpe?g|webp)', path):
                            continue
                        name = item.get('name', '')
                        if name.startswith('步骤 · '):
                            label = name.removeprefix('步骤 · ')
                        elif name == 'screenshot':
                            label = '失败现场'
                        else:
                            label = '附加截图'
                        if (label, path) in seen and not name.startswith('步骤 · '):
                            continue
                        seen.add((label, path))
                        entries.append(dict(attempt=attempt, label=label, path=path,
                                            shared=(report.parent / path).is_file()))
                    for annotation in result.get('annotations', []):
                        if annotation.get('type') == 'step-capture-failed':
                            entries.append(dict(attempt=attempt, label=annotation.get('description') or '步骤',
                                                path=None, shared=False))
                index[key] = entries
    return index


def gallery_button(entries: list, totals: dict) -> str:
    if not entries:
        return '<span class="no-shot">未采集</span>'
    count = sum(bool(item['path']) for item in entries)
    shared = sum(item['shared'] for item in entries)
    missed = len(entries) - count
    totals['total'] += count
    totals['shared'] += shared
    totals['cases'] += int(count > 0)
    totals['missed'] += missed
    label = f'截图 {count}' if count else '采集失败'
    if count > shared:
        label += f' · {count - shared} 受限'
    if count and missed:
        label += f' · {missed} 采集失败'
    payload = html.escape(json.dumps(entries, ensure_ascii=False, separators=(',', ':')), quote=True)
    return f'<button type="button" class="shots" aria-haspopup="dialog" data-shots="{payload}">{label}</button>'
