"""Per-run Playwright evidence. Shared screenshots are re-encoded without metadata."""
import argparse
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


def publish_pixels(target: Path, pixels, fmt: str):
    buf = io.BytesIO()
    pixels.save(buf, format=fmt)
    if buf.tell() > MAX_BYTES:
        raise ValueError('Oversized screenshot')
    write_file(target, buf.getvalue())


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
    publish_pixels(public / 'data' / name, pixels, fmt)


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
