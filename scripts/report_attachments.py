"""Per-run Playwright evidence. Only reviewed pixels enter a shared report."""
import argparse
import fcntl
import hashlib
import io
import os
from pathlib import Path
import re
import sys
import tempfile

import report_shares

PYTHON_VERSION = f'{sys.version_info.major}.{sys.version_info.minor}'
sys.path.insert(0, str(Path(__file__).resolve().parent / f'report-driver-{PYTHON_VERSION}'))

IMAGES = {'image/png': ('png',), 'image/jpeg': ('jpg', 'jpeg'), 'image/webp': ('webp',)}
IMAGE_NAME = re.compile(r'[0-9a-f]{40}\.(png|jpe?g|webp)')
MAX_BYTES = 24 * 1024 * 1024


def write_file(path: Path, data: bytes):
    if path.parent.is_symlink():
        raise ValueError('Invalid evidence directory')
    path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    fd, tmp = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            stream.write(data)
        os.replace(tmp, path)
    finally:
        Path(tmp).unlink(missing_ok=True)


def read_file(path: Path):
    if path.parent.is_symlink() or path.is_symlink() or not path.is_file() or path.stat().st_size > MAX_BYTES:
        raise ValueError(f'Missing, linked or oversized attachment: {path.name}')
    return path.read_bytes()


def read_attachment(root: Path, path: str, extensions: tuple[str, ...]) -> bytes:
    if not isinstance(path, str) or not re.fullmatch(r'data/[0-9a-f]{40}\.[a-z]+', path):
        raise ValueError('Invalid Playwright attachment path')
    file = root / path
    if file.suffix[1:] not in extensions:
        raise ValueError('Unexpected attachment type')
    data = read_file(file)
    if hashlib.sha1(data).hexdigest() != file.stem:
        raise ValueError(f'Playwright attachment checksum mismatch: {file.name}')
    return data


def decode_image(data: bytes, suffix: str):
    from PIL import Image
    expected = {'png': 'PNG', 'jpg': 'JPEG', 'jpeg': 'JPEG', 'webp': 'WEBP'}[suffix]
    with Image.open(io.BytesIO(data), formats=[expected]) as image:
        if image.width * image.height > 32_000_000 or getattr(image, 'n_frames', 1) != 1:
            raise ValueError('Only bounded still images are permitted')
        image.verify()
    with Image.open(io.BytesIO(data), formats=[expected]) as image:
        image.load()
        pixels = image.convert('RGB')
        pixels.info.clear()
        return pixels, expected


def private_batch(root: Path, run: str, project: str) -> Path:
    report_shares.report_storage_path(run, project)
    return root / 'projects' / project / run if project else root / run


class ReviewConflict(Exception):
    """The shared copy changed since the administrator opened the preview."""


def review_paths(public_root: Path, private_root: Path, run: str, project: str, name: str):
    if not all(isinstance(v, str) for v in (run, project, name)) or not IMAGE_NAME.fullmatch(name):
        raise ValueError('Invalid screenshot')
    public = public_root / report_shares.report_storage_path(run, project)
    private = private_batch(private_root, run, project)
    for root, batch in ((public_root, public), (private_root, private)):
        image = batch / 'data' / name
        if any(p.is_symlink() for p in (image, *image.parents) if p.is_relative_to(root)):
            raise ValueError('Invalid evidence directory')
    summary = public / 'summary.json'
    if summary.is_symlink() or not summary.is_file():
        raise FileNotFoundError
    return public, private


def private_revision(private: Path, name: str):
    marker = private / ('.revoked-' + name)
    return 'private-' + read_file(marker).decode('ascii') if marker.exists() else 'private'


def review_state(public: Path, private: Path, name: str):
    shared = public / 'data' / name
    original = (private / 'data' / name).is_file()
    try:
        stat = shared.stat()
    except FileNotFoundError:
        if not original:
            raise
        return {'shared': False, 'original': True, 'revision': private_revision(private, name)}
    # Atomic replacement creates a new inode even for an identical re-encoding.
    return {'shared': True, 'original': original,
            'revision': f'{stat.st_ino:x}-{stat.st_ctime_ns:x}-{stat.st_size:x}'}


def review_pixels(public, private, name, original):
    suffix = Path(name).suffix[1:]
    data = (read_attachment(private, 'data/' + name, (suffix,)) if original
            else read_file(public / 'data' / name))
    return decode_image(data, suffix)


def encode_image(pixels, fmt):
    buf = io.BytesIO()
    pixels.save(buf, format=fmt)
    return buf.getvalue()


def apply_masks(pixels, regions):
    from PIL import ImageDraw
    if not isinstance(regions, list) or len(regions) > 64:
        raise ValueError('Invalid regions')
    draw = ImageDraw.Draw(pixels)
    for box in regions:
        if not isinstance(box, dict) or set(box) != {'x', 'y', 'width', 'height'}:
            raise ValueError('Invalid region')
        if any(type(v) is not int for v in box.values()):
            raise ValueError('Expected integer coordinates')
        x, y, w, h = (box[key] for key in ('x', 'y', 'width', 'height'))
        if not (0 <= x < x+w <= pixels.width and 0 <= y < y+h <= pixels.height):
            raise ValueError('Invalid bounds')
        draw.rectangle((x, y, x+w-1, y+h-1), fill='#172337')


def review(public, private, name, action, revision, regions=None):
    # Serialize the check and replacement with other workers and CLI approvals.
    with (public / 'summary.json').open('rb') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        state = review_state(public, private, name)
        if state['revision'] != revision:
            raise ReviewConflict
        target = public / 'data' / name
        if action == 'revoke':
            if not state['shared']:
                return state
            # Invalidate any private preview that predates a publish/revoke cycle.
            revision = os.urandom(12).hex()
            write_file(private / ('.revoked-' + name), revision.encode('ascii'))
            target.unlink()
            return {'shared': False, 'original': state['original'], 'revision': 'private-' + revision}
        if action != 'publish' or (state['shared'] and not regions):
            raise ValueError('Expected additional masks')
        # Existing masks are permanent on this copy. Only a revoke allows a fresh start.
        pixels, fmt = review_pixels(public, private, name, not state['shared'])
        apply_masks(pixels, regions)
        data = encode_image(pixels, fmt)
        if len(data) > MAX_BYTES:
            raise ValueError('Oversized derivative')
        write_file(target, data)
        return review_state(public, private, name)


def approve(private: Path, public: Path, name: str, masked: Path | None = None):
    """Install an approved derivative at the URL already in both language reports."""
    match = IMAGE_NAME.fullmatch(name)
    if not match or not (public / 'summary.json').is_file():
        raise ValueError('Invalid screenshot or unpublished run')
    suffix = match[1]
    data = read_attachment(private, 'data/' + name, (suffix,))
    pixels, fmt = decode_image(data, suffix)
    if masked:
        edited, _ = decode_image(read_file(masked), suffix)
        if edited.size != pixels.size:
            raise ValueError('Masked screenshot dimensions differ')
        pixels = edited
    with (public / 'summary.json').open('rb') as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        write_file(public / 'data' / name, encode_image(pixels, fmt))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description='Share one visually reviewed screenshot with this report')
    parser.add_argument('--run', required=True)
    parser.add_argument('--project', default='')
    parser.add_argument('--reviewed-image', required=True)
    parser.add_argument('--masked', type=Path)
    args = parser.parse_args()
    scope = report_shares.report_storage_path(args.run, args.project)
    public = Path(os.environ.get('TESTER_REPORT_DIR', '/data/test-results')) / scope
    private = private_batch(Path(os.environ.get('TESTER_PRIVATE_REPORT_DIR', '/data/test-results-private')),
                            args.run, args.project)
    approve(private, public, args.reviewed_image, args.masked)
