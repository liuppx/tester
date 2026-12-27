"""Private failed-attempt clips. Only the serialized runner writes or prunes these."""
from __future__ import annotations

import argparse
import json
import os
from pathlib import Path
import re
import shutil
import time

import report_shares

POLICY = json.loads((Path(__file__).resolve().parents[1] / 'shared/failure-videos.json').read_text())
MAX_CLIP = 16 * 1024 * 1024
MAX_TOTAL = 512 * 1024 * 1024
LIFETIME = 7 * 86400
NAME = re.compile(r'([A-Z0-9-]+)-([0-9]{1,3})\.webm')
SCOPE = re.compile(r'(?:projects/([a-z0-9_-]{1,64})/)?runs/([^/]+)')


def validate_roots(root: Path, public: Path):
    private = root.resolve()
    published = public.resolve()
    if root.is_symlink() or private.is_relative_to(published) or published.is_relative_to(private):
        raise ValueError('Video storage requires separate private and published directories')


def batch_path(root: Path, scope: str) -> Path | None:
    match = SCOPE.fullmatch(scope)
    if not match or not report_shares.RUN_PATTERN.fullmatch(match[2]):
        return None
    batch = root / 'projects' / match[1] / match[2] if match[1] else root / match[2]
    if any(p.is_symlink() for p in (batch, *batch.parents) if p.is_relative_to(root)):
        return None
    return batch


def video_file(root: Path, scope: str, name: str) -> Path | None:
    batch = batch_path(root, scope)
    match = NAME.fullmatch(name)
    if not batch or not match or match[1] not in POLICY:
        return None
    project = POLICY[match[1]]['spec'].split('/')[1]
    if batch.parent != root and batch.parent.name != project:
        return None
    path = batch / 'videos' / name
    try:
        if path.parent.is_symlink() or path.is_symlink() or not path.is_file():
            return None
        info = path.stat()
        if info.st_nlink == 1 and 0 < info.st_size <= MAX_CLIP and info.st_mtime > time.time() - LIFETIME:
            return path
    except OSError:
        pass
    return None


def list_videos(root: Path, scope: str) -> list[dict]:
    batch = batch_path(root, scope)
    if not batch or (batch / 'videos').is_symlink():
        return []
    clips = []
    for path in (batch / 'videos').glob('*.webm'):
        if not video_file(root, scope, path.name):
            continue
        match = NAME.fullmatch(path.name)
        clips.append({'case_id': match[1], 'retry': int(match[2]), 'label': POLICY[match[1]]['label'],
                      'url': f'/api/reports/videos/{scope}/{path.name}'})
    return sorted(clips, key=lambda clip: (clip['case_id'], clip['retry']))


def archive(batch: Path, project: str):
    stage = batch / '.video-staging'
    if stage.is_symlink() or not stage.is_dir():
        return
    try:
        if not any(stage.iterdir()):
            return
        results = json.loads((batch / 'execution.json').read_text(encoding='utf-8'))
        dest = batch / 'videos'
        if dest.is_symlink():
            raise ValueError('Invalid video directory')
        for case in results['cases']:
            ids = case.get('case_ids', [])
            if len(ids) != 1 or ids[0] not in POLICY or case.get('expected_status') != 'passed':
                continue
            spec = POLICY[ids[0]]['spec']
            if (case.get('file') != spec or case.get('project') != spec.split('/')[1]
                    or (project and project != case['project']) or not re.fullmatch(r'[\w-]{1,128}', case['id'])):
                continue
            for attempt in case['attempts']:
                retry = attempt['retry']
                if type(retry) is not int or not 0 <= retry <= 999 or attempt['status'] not in ('failed', 'timedOut'):
                    continue
                source = stage / f"{case['id']}-{retry}.webm"
                if source.is_symlink() or not source.is_file():
                    continue
                info = source.stat()
                if info.st_nlink != 1 or not 0 < info.st_size <= MAX_CLIP:
                    continue
                with source.open('rb') as stream:
                    header = stream.read(256)
                if not header.startswith(b'\x1aE\xdf\xa3') or b'webm' not in header:
                    continue
                dest.mkdir(mode=0o700, exist_ok=True)
                source.chmod(0o600)
                os.replace(source, dest / f'{ids[0]}-{retry}.webm')
    finally:
        shutil.rmtree(stage)


def prune(root: Path):
    # Called under the run lock. A stale staging directory can only be left
    # behind by an interrupted runner. Never traverse a symlink to another run.
    kept = []
    scopes = [root]
    projects = root / 'projects'
    if projects.is_dir() and not projects.is_symlink():
        scopes.extend(p for p in projects.iterdir() if report_shares.PROJECT_PATTERN.fullmatch(p.name)
                      and not p.is_symlink() and p.is_dir())
    for parent in scopes:
        for batch in parent.iterdir():
            if not report_shares.RUN_PATTERN.fullmatch(batch.name) or batch.is_symlink() or not batch.is_dir():
                continue
            stage = batch / '.video-staging'
            if not stage.is_symlink() and stage.is_dir():
                shutil.rmtree(stage)
            folder = batch / 'videos'
            if folder.is_symlink() or not folder.is_dir():
                continue
            for path in folder.glob('*.webm'):
                if NAME.fullmatch(path.name) and not path.is_symlink() and path.is_file():
                    info = path.stat()
                    kept.append((info.st_mtime, path, info.st_size))
    total = 0
    cutoff = time.time() - LIFETIME
    for mtime, path, size in sorted(kept, reverse=True):
        if mtime <= cutoff or size > MAX_CLIP or total + size > MAX_TOTAL:
            path.unlink(missing_ok=True)
        else:
            total += size


def byte_range(value: str, size: int) -> tuple[int, int]:
    match = re.fullmatch(r'bytes=(\d{0,18})-(\d{0,18})', value.strip())
    if not match or not (match[1] or match[2]):
        raise ValueError('Unsupported byte range')
    start = int(match[1]) if match[1] else max(size - int(match[2]), 0)
    end = min(size - 1, int(match[2])) if match[1] and match[2] else size - 1
    if start > end:
        raise ValueError('Unsatisfiable byte range')
    return start, end


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('root', type=Path)
    parser.add_argument('--public', type=Path, required=True)
    parser.add_argument('--run')
    parser.add_argument('--project', default='')
    args = parser.parse_args()
    validate_roots(args.root, args.public)
    if args.run:
        target = batch_path(args.root, report_shares.report_storage_path(args.run, args.project))
        if not target:
            raise ValueError('Invalid private batch')
        archive(target, args.project)
    prune(args.root)
