"""Only approved failed interactions may reach the private, expiring clip store."""
import json
import os
from pathlib import Path
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import report_videos as videos

RUN = '2026-10-13_03-00-01+0800'
SCOPE = 'projects/warehouse/runs/' + RUN
CLIP = b'\x1aE\xdf\xa3test-webm'


class VideoTests(unittest.TestCase):
    def setUp(self):
        root = tempfile.TemporaryDirectory()
        self.addCleanup(root.cleanup)
        self.root = Path(root.name)
        self.batch = videos.batch_path(self.root, SCOPE)
        self.stage = self.batch / '.video-staging'
        self.stage.mkdir(parents=True)
        self.case = {'id': 'abc-012', 'file': 'products/warehouse/tests/ui-upload-retry.spec.ts',
                     'project': 'warehouse', 'case_ids': ['WH-UI-035'], 'expected_status': 'passed',
                     'attempts': [{'retry': 0, 'status': 'failed'}, {'retry': 1, 'status': 'passed'}]}

    def archive(self):
        (self.batch / 'execution.json').write_text(json.dumps({'cases': [self.case]}))
        videos.archive(self.batch, 'warehouse')
        self.assertFalse(self.stage.exists())

    def test_first_failure_retained_separately_from_passing_retry(self):
        for suffix in ('0.webm', '1.webm', '2.partial.webm'):
            (self.stage / ('abc-012-' + suffix)).write_bytes(CLIP)
        self.archive()
        clips = videos.list_videos(self.root, SCOPE)
        self.assertEqual([(v['case_id'], v['retry']) for v in clips], [('WH-UI-035', 0)])
        self.assertEqual(clips[0]['url'], f'/api/reports/videos/{SCOPE}/WH-UI-035-0.webm')
        file = videos.video_file(self.root, SCOPE, 'WH-UI-035-0.webm')
        self.assertEqual(file.read_bytes(), CLIP)
        self.assertEqual(file.stat().st_mode & 0o777, 0o600)
        self.assertEqual(videos.list_videos(self.root, 'runs/' + RUN), [])
        self.assertIsNone(videos.video_file(self.root, SCOPE, '../WH-UI-035-0.webm'))
        self.assertIsNone(videos.video_file(self.root, 'runs/..', 'WH-UI-035-0.webm'))
        self.assertIsNone(videos.video_file(self.root, SCOPE, 'WL-UI-152-0.webm'))
        expired = time.time() - videos.LIFETIME - 1
        os.utime(file, (expired, expired))
        self.assertEqual(videos.list_videos(self.root, SCOPE), [])
        videos.prune(self.root)
        self.assertFalse(file.exists())

    def test_unapproved_cases_and_wrong_specs_are_discarded(self):
        (self.stage / 'abc-012-0.webm').write_bytes(CLIP)
        self.case['file'] = 'products/wallet/tests/popup-send-sepolia.spec.ts'
        self.archive()
        self.assertEqual(videos.list_videos(self.root, SCOPE), [])

    def test_interrupted_failed_and_invalid_files(self):
        other = self.root / 'other'
        other.write_bytes(CLIP)
        (self.stage / 'abc-012-0.webm').symlink_to(other)
        (self.stage / 'abc-012-1.webm').write_bytes(b'not a movie')
        (self.stage / 'abc-012-2.webm').write_bytes(CLIP * 10)
        self.case['attempts'] = [{'retry': i, 'status': 'timedOut'} for i in range(3)]
        with patch.object(videos, 'MAX_CLIP', len(CLIP)):
            self.archive()
        self.assertEqual(videos.list_videos(self.root, SCOPE), [])
        self.assertEqual(other.read_bytes(), CLIP)

    def test_storage_cap_and_cleanup_do_not_touch_unrelated_files(self):
        folder = self.batch / 'videos'
        folder.mkdir()
        first = folder / 'WH-UI-035-0.webm'
        second = folder / 'WH-UI-035-1.webm'
        first.write_bytes(CLIP)
        second.write_bytes(CLIP)
        past = time.time() - 12
        os.utime(first, (past, past))
        (folder / 'manual.webm').write_bytes(CLIP)
        with patch.object(videos, 'MAX_TOTAL', len(CLIP)):
            videos.prune(self.root)
        self.assertFalse(self.stage.exists())
        self.assertFalse(first.exists())
        self.assertTrue(second.exists())
        self.assertTrue((folder / 'manual.webm').exists())
        (self.root / RUN).symlink_to(self.batch)
        self.assertIsNone(videos.video_file(self.root, 'runs/' + RUN, second.name))

    def test_private_and_public_roots_must_be_disjoint(self):
        public = self.root / 'public'
        private = self.root / 'private'
        videos.validate_roots(private, public)
        for a, b in ((public, public), (public / 'sub', public), (public, public / 'sub')):
            with self.assertRaises(ValueError):
                videos.validate_roots(a, b)
        public.mkdir()
        private.symlink_to(public)
        with self.assertRaises(ValueError):
            videos.validate_roots(private, public)

    def test_single_byte_ranges(self):
        for header, expected in [('bytes=0-0', (0, 0)), ('bytes=3-', (3, 9)),
                                 ('bytes=-2', (8, 9)), ('bytes=7-20', (7, 9))]:
            self.assertEqual(videos.byte_range(header, 10), expected)
        for header in ('bytes=2-1', 'bytes=10-', 'bytes=0-1,5-6', 'bytes=-', 'bytes=-0', 'bad'):
            with self.assertRaises(ValueError):
                videos.byte_range(header, 10)
