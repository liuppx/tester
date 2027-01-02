"""Offline checks for public reports and Feishu links; no external calls."""

import base64
import csv
import importlib.util
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import unquote
import zipfile
import xml.etree.ElementTree as ET


SCRIPTS = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(SCRIPTS))
STAMP = '2026-10-13_03-00-01+0800'
FINISHED = '2026-10-13T03:10:01+08:00'
REPORT_URL = 'https://tester.example.com/report/'
JUNIT = '''<testsuites><testsuite>
<testcase classname="products/chat/tests/a.spec.ts" name="first"/>
<testcase classname="products/chat/tests/a.spec.ts" name="second"><failure/></testcase>
<testcase classname="products/router/tests/b.spec.ts" name="third"><skipped/></testcase>
</testsuite></testsuites>'''


def load_module(name, filename):
    spec = importlib.util.spec_from_file_location(name, SCRIPTS / filename)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


notifier = load_module('report_notifier', 'notify-feishu-report.py')
report_shares = load_module('report_shares', 'report_shares.py')
project_report = load_module('project_report', 'publish-project-report.py')
full_report = load_module('full_report', 'publish-bilingual-report.py')


def html_fixture(text=''):
    archive = io.BytesIO()
    with zipfile.ZipFile(archive, 'w') as output:
        output.writestr('report.json', json.dumps({'text': text}))
    encoded = base64.b64encode(archive.getvalue()).decode()
    return f'<html><head></head><body>{text}<script>data:application/zip;base64,{encoded}</script></body></html>'


class NotificationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / STAMP).mkdir()
        (self.root / STAMP / 'junit.xml').write_text(JUNIT, encoding='utf-8')
        self.summary = self.root / 'latest.json'
        self.data = {
            'run': STAMP, 'tests': 3, 'passed': 1, 'failed': 1, 'skipped': 1,
            'full_report': f'runs/{STAMP}/full.html', 'finished_at': FINISHED,
        }
        self.write_summary()

    def write_summary(self):
        self.summary.write_text(json.dumps(self.data), encoding='utf-8')

    def card(self):
        return notifier.make_payload(STAMP, 'published: test runner exit code 1',
                                     REPORT_URL, self.summary, self.root,
                                     share_link_factory=lambda _url, _scope:
                                     'https://tester.example.com/report/share#id=share&token=secret')

    def test_project_counts_links_and_both_times(self):
        payload = self.card()
        self.assertEqual(payload['msg_type'], 'interactive')
        elements = payload['card']['body']['elements']
        self.assertIn('开始：2026-10-13 03:00:01', elements[0]['content'])
        self.assertIn('结束：2026-10-13 03:10:01', elements[0]['content'])
        rows = elements[1]['rows']
        self.assertEqual([row['project'] for row in rows], ['chat', 'router'])
        self.assertTrue(rows[0]['failed'].startswith('[1]('))
        self.assertIn('/report/share#id=share&token=secret', rows[0]['failed'])
        self.assertIn('/report/share#id=share&token=secret', rows[1]['skipped'])
        self.assertNotIn('/report/runs/', rows[0]['failed'])

    def test_coverage_warning_is_distinct_from_failed_and_fully_passed_runs(self):
        self.assertEqual(self.card()['card']['header']['template'], 'red')
        passing = JUNIT.replace('<failure/>', '')
        (self.root / STAMP / 'junit.xml').write_text(passing)
        self.data.update(passed=2, failed=0)
        self.write_summary()
        card = self.card()['card']
        self.assertEqual(card['header']['template'], 'orange')
        self.assertIn('覆盖不完整', card['body']['elements'][0]['content'])
        (self.root / STAMP / 'junit.xml').write_text(passing.replace('<skipped/>', ''))
        self.data.update(passed=3, skipped=0)
        self.write_summary()
        self.assertEqual(self.card()['card']['header']['template'], 'green')

    def test_document_service_error_is_a_dependency_failure(self):
        case = ET.fromstring('<testcase><failure>Error: [ONLYOFFICE environment] Editor API is unavailable</failure></testcase>')
        self.assertEqual(project_report.failure_hint(case)[0], '环境或依赖异常')

    def test_single_project_uses_project_scoped_share_path(self):
        self.data['project'] = 'chat'
        self.write_summary()
        scopes = []
        payload = notifier.make_payload(
            STAMP, 'published: test runner exit code 1', REPORT_URL,
            self.summary, self.root, project='chat',
            share_link_factory=lambda _url, scope: scopes.append(scope) or
            'https://tester.example.com/report/share#id=project&token=secret')
        self.assertEqual(scopes, [f'projects/chat/runs/{STAMP}'])
        self.assertIn('/report/share#id=project&token=secret',
                      payload['card']['body']['elements'][2]['content'])

    def test_project_version_snapshot_and_real_dependency_commits(self):
        self.data.update(project='wallet', tester_sha='a' * 40, trigger='main',
                         source_commits={'wallet': 'b' * 40, 'node': 'c' * 40, 'bad': 'not-a-commit'})
        self.write_summary()
        (self.root / STAMP / 'batch.json').write_text(json.dumps({
            'run': STAMP, 'project': 'wallet', 'tester_version': '0.1.92',
            'tester_main_sha': 'd' * 40, 'trigger': 'main',
        }))
        payload = notifier.make_payload(
            STAMP, 'published: test runner exit code 1', REPORT_URL, self.summary, self.root,
            project='wallet', share_link_factory=lambda *_: 'https://tester.example.com/share')
        content = payload['card']['body']['elements'][0]['content']
        for value in ['增量测试', 'v0.1.92 aaaaaaa', 'ddddddd', '与运行版本不同',
                      'node ccccccc', 'wallet bbbbbbb']:
            self.assertIn(value, content)
        self.assertNotIn('not-a-commit', content)

    def test_blocked_full_run_uses_its_own_metadata_even_without_summary(self):
        path = self.root / STAMP / 'batch.json'
        batch = {'run': STAMP, 'project': '__full__', 'trigger': 'daily-schedule',
                 'tester_sha': 'a' * 40, 'tester_main_sha': 'a' * 40, 'tester_version': '1.2.3'}
        def text():
            path.write_text(json.dumps(batch))
            return notifier.make_payload(STAMP, 'blocked: local source services', '', self.summary,
                                         self.root, FINISHED)['content']['text']
        self.assertIn('定时全量测试', text())
        self.assertIn('与运行版本一致', text())
        batch.update(tester_main_sha=None, tester_version='invalid-link')
        self.assertIn('未获取', text())
        self.assertNotIn('invalid-link', text())
        batch.update(run='other')
        self.assertNotIn('aaaaaaa', text())

    def test_wrong_run_or_counts_are_rejected(self):
        self.data['passed'] = 2
        self.write_summary()
        with self.assertRaisesRegex(ValueError, 'counts'):
            self.card()
        self.data['passed'] = 1
        self.data['run'] = 'another-run'
        self.write_summary()
        with self.assertRaisesRegex(ValueError, 'match this run'):
            self.card()

    def test_skipped_run_uses_status_text_and_no_old_counts(self):
        payload = notifier.make_payload(STAMP, 'skipped: low memory', '',
                                        finished_at=FINISHED)
        self.assertEqual(payload['msg_type'], 'text')
        self.assertIn('上一份报告保留', payload['content']['text'])
        self.assertNotIn('通过 1', payload['content']['text'])

    def test_environment_config_without_private_file(self):
        with patch.object(notifier, 'CONFIG', self.root / 'absent.env'):
            with patch.dict(os.environ, {'TESTER_REPORT_URL': REPORT_URL}):
                self.assertEqual(notifier.load_config()['TESTER_REPORT_URL'], REPORT_URL)

    def test_local_service_failure_reports_terminal_environment_error(self):
        payload = notifier.make_payload(
            STAMP, 'blocked: local source services could not be started; previous report retained',
            '', finished_at=FINISHED)
        message = payload['content']['text']
        self.assertIn('测试环境启动失败，本批次结束', message)
        self.assertIn('本地源码服务启动失败', message)
        self.assertIn('test.log', message)

    def test_no_network_send_when_constructing_card(self):
        with patch.object(notifier, 'urlopen', side_effect=AssertionError('Unexpected network')):
            self.card()

    def test_share_scope_accepts_only_run_or_project_run(self):
        self.assertEqual(report_shares.report_storage_path(STAMP), f'runs/{STAMP}')
        self.assertEqual(report_shares.report_storage_path(STAMP, 'wallet'),
                         f'projects/wallet/runs/{STAMP}')
        for project in ('../wallet', 'Wallet', 'wallet/logs'):
            with self.subTest(project=project), self.assertRaises(ValueError):
                report_shares.report_storage_path(STAMP, project)
        for scope in (f'runs/{STAMP}/../other', f'projects/wallet/runs/{STAMP}/logs',
                      f'projects/wallets/runs/{STAMP}/'):
            with self.subTest(scope=scope), self.assertRaises(ValueError):
                report_shares.issue_report_share(scope, Path('/unused'))

    def test_dry_run_share_link_uses_redacted_token_placeholder(self):
        parsed = notifier.urlsplit(REPORT_URL)
        link = f'{parsed.scheme}://{parsed.netloc}/report/share#id=dry-run&token=REDACTED'
        payload = notifier.make_payload(
            STAMP, 'published: test runner exit code 0', REPORT_URL,
            self.summary, self.root, share_link_factory=lambda *_: link)
        serialized = json.dumps(payload)
        self.assertIn('token=REDACTED', serialized)
        self.assertNotIn('token=secret', serialized)


class PublicationTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory()
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        self.junit = self.root / 'junit.xml'
        self.junit.write_text(JUNIT, encoding='utf-8')

    def run_script(self, filename, *args, env=None):
        return subprocess.run([sys.executable, str(SCRIPTS / filename), *map(str, args)],
                              env=env, capture_output=True, text=True)

    def test_orchestrator_missing_url_skip_is_environment_category(self):
        case = ET.Element('testcase')
        ET.SubElement(case, 'skipped')
        properties = ET.SubElement(case, 'properties')
        ET.SubElement(properties, 'property', {
            'name': 'skip', 'value': 'ORCHESTRATOR_BASE_URL not configured',
        })
        self.assertEqual(
            project_report.skip_info(case),
            ('environment', 'ORCHESTRATOR_BASE_URL not configured'),
        )

    @unittest.skipUnless(hasattr(os, 'fchmod'), 'Linux publication permissions')
    def test_redacts_html_zip_and_retains_old_on_invalid_source(self):
        fake_key = 'sk-' + 'syntheticcredential123456789'
        fake_ak = 'yyak_' + 'syntheticaccesskey123456789'
        fake_sk = 'yysk_' + 'syntheticsecretkey123456789'
        password = 'E2E-password-2099'
        recipient = 'wallet-e2e-0123456789abcdefabcd@example.test'
        values = (fake_key, fake_ak, fake_sk, password, recipient, recipient.replace('@', '%40'))
        secret_text = ' '.join(values[:-1]) + ' /search?q=to%3A' + values[-1]
        source = self.root / 'input.html'
        target = self.root / 'public.html'
        source.write_text(html_fixture(secret_text), encoding='utf-8')
        env = {**os.environ, 'TESTER_REPORT_SOURCE': str(source),
               'TESTER_REPORT_TARGET': str(target)}
        result = self.run_script('publish-sanitized-report.py', env=env)
        self.assertEqual(result.returncode, 0, result.stderr)
        rendered = target.read_bytes()
        match = re.search(rb'data:application/zip;base64,([A-Za-z0-9+/=]+)', rendered)
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(match.group(1)))) as archive:
            embedded = archive.read('report.json')
        for value in values:
            self.assertNotIn(value.encode(), rendered)
            self.assertNotIn(value.encode(), embedded)
        source.write_text('invalid report', encoding='utf-8')
        result = self.run_script('publish-sanitized-report.py', env=env)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(target.read_bytes(), rendered)

    def publish_fixture(self, attachments, private=None, *, tests=None, policy=None):
        source = self.root / 'source/index.html'
        source.parent.mkdir(exist_ok=True)
        tests = tests or [{'results': [{'attachments': attachments}]}]
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as output:
            output.writestr('report.json', json.dumps({'metadata': {'screenshotPolicy': policy}, 'files': [{'tests': tests}]}))
            output.writestr('detail.json', json.dumps({'tests': tests}))
        source.write_bytes(b'<html>data:application/zip;base64,' +
                           base64.b64encode(archive.getvalue()) + b'</html>')
        return self.run_script('publish-sanitized-report.py', env={
            **os.environ, 'TESTER_REPORT_SOURCE': str(source),
            'TESTER_PRIVATE_RUN': str(private or self.root / 'private' / STAMP),
            'TESTER_REPORT_TARGET': str(self.root / 'public/runs' / STAMP / 'full.html'),
        })

    def file_attachment(self, name, content_type, suffix, data):
        relative = 'data/' + hashlib.sha1(data).hexdigest() + '.' + suffix
        path = self.root / 'source' / relative
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        return {'name': name, 'contentType': content_type, 'path': relative}

    def test_shares_only_protected_screenshots_and_restrictions_win_across_tests(self):
        from PIL import Image, PngImagePlugin

        def image(number, name='screenshot'):
            buffer = io.BytesIO()
            meta = PngImagePlugin.PngInfo()
            meta.add_text('description', 'fixture metadata')
            Image.new('RGB', (8, 8), (number, 20, 30)).save(buffer, format='PNG', pnginfo=meta)
            return self.file_attachment(name, 'image/png', 'png', buffer.getvalue())

        def case(*items, project='wallet', spec='dapp-warehouse', tags=None, annotations=None):
            return {'projectName': project, 'location': {'file': f'products/{project}/tests/{spec}.spec.ts'},
                    'tags': tags or [], 'results': [{'status': 'failed', 'attachments': items, 'annotations': annotations or []}]}

        ordinary, tagged, mixed, automatic, imported, channel = [image(n) for n in range(6)]
        custom = image(6, 'masked-screenshot')
        arbitrary = image(7, 'upload')
        unmarked = image(8, 'masked-screenshot')
        tests = [case(ordinary, mixed, arbitrary, unmarked), case(tagged, mixed, tags=['@private-screenshot']),
                 case(automatic, custom, annotations=[{'type': 'custom-screenshot-mask'}]),
                 case(imported, spec='popup-import-privatekey'),
                 case(image(9), spec='identity-email-verification-local'),
                 case(channel, project='router', spec='personal-channel-ui')]
        result = self.publish_fixture([], tests=tests, policy='masked-v1')
        self.assertEqual(result.returncode, 0, result.stderr)
        public = self.root / 'public/runs' / STAMP
        private = self.root / 'private' / STAMP
        self.assertEqual(len(list((private / 'data').iterdir())), 10)
        self.assertEqual({f.name for f in (public / 'data').iterdir()},
                         {Path(a['path']).name for a in [ordinary, custom]})
        for item in [ordinary, custom]:
            with Image.open(public / item['path']) as shared:
                self.assertNotIn('description', shared.info)
                self.assertEqual(shared.getpixel((0, 0))[1:], (20, 30))

    def test_retry_panel_shares_only_the_step_image_not_recordings(self):
        from PIL import Image

        buffer = io.BytesIO()
        Image.new('RGB', (30, 12), 'white').save(buffer, format='PNG')
        label = '断网后上传任务失败'
        image = self.file_attachment('步骤 · ' + label, 'image/png', 'png', buffer.getvalue())
        video = self.file_attachment('video', 'video/webm', 'webm', b'private-video')
        trace = self.file_attachment('trace', 'application/zip', 'zip', b'private-trace')
        case = {
            'projectName': 'warehouse',
            'location': {'file': 'products/warehouse/tests/ui-upload-retry.spec.ts'},
            'results': [{'status': 'passed', 'attachments': [image, video, trace],
                         'annotations': [{'type': 'step-screenshot', 'description': label}]}],
        }
        result = self.publish_fixture([], tests=[case], policy='masked-v1')
        self.assertEqual(result.returncode, 0, result.stderr)
        public = self.root / 'public/runs' / STAMP
        self.assertEqual(list((public / 'data').iterdir()), [public / image['path']])
        match = re.search(rb'data:application/zip;base64,([A-Za-z0-9+/=]+)', (public / 'full.html').read_bytes())
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(match.group(1)))) as archive:
            for name in archive.namelist():
                raw = archive.read(name)
                self.assertNotIn(video['path'].encode(), raw)
                self.assertNotIn(trace['path'].encode(), raw)

    def test_step_screenshots_require_matching_attempt_and_reviewed_spec(self):
        from PIL import Image

        tests = []
        for i in range(7):
            buffer = io.BytesIO()
            Image.new('RGB', (12, 9), (i, 30, 60)).save(buffer, format='PNG')
            image = self.file_attachment('步骤 · 保存成功', 'image/png', 'png', buffer.getvalue())
            annotations = [{'type': 'step-screenshot', 'description': '保存成功'}]
            test = {'projectName': 'project', 'title': str(i),
                    'location': {'file': 'products/project/tests/project-ui.spec.ts'},
                    'results': [{'status': 'passed', 'attachments': [image], 'annotations': annotations}]}
            if i == 1:
                test['tags'] = ['@private-screenshot']
            if i == 2:
                annotations[0]['description'] = '其他步骤'
            if i == 3:
                test['location']['file'] = 'products/project/tests/unknown.spec.ts'
            if i == 4:
                annotations.append({'type': 'private-screenshot'})
            if i == 5:
                del test['results'][0]['status']
            if i == 6:
                annotations.append({'type': 'custom-screenshot-mask'})
            tests.append(test)
        # Only the cropped and masked step can be shared. Playwright's later
        # automatic failure image does not inherit any of its locator masks.
        attempt = tests[0]['results'][0]
        attempt['status'] = 'failed'
        attempt['annotations'].append({'type': 'step-requires-mask'})
        buffer = io.BytesIO()
        Image.new('RGB', (12, 9), 'white').save(buffer, format='PNG')
        attempt['attachments'].append(self.file_attachment('screenshot', 'image/png', 'png', buffer.getvalue()))
        result = self.publish_fixture([], tests=tests, policy='masked-v1')
        self.assertEqual(result.returncode, 0, result.stderr)
        public = self.root / 'public/runs' / STAMP
        self.assertEqual(len(list((self.root / 'private' / STAMP / 'data').glob('*.png'))), 8)
        self.assertEqual(list((public / 'data').glob('*.png')),
                         [public / tests[0]['results'][0]['attachments'][0]['path']])

    def test_gallery_distinguishes_retries_restrictions_missing_and_failed_capture(self):
        from PIL import Image
        def image(color):
            buf = io.BytesIO()
            Image.new('RGB', (10, 9), color).save(buf, format='PNG')
            return self.file_attachment('screenshot', 'image/png', 'png', buf.getvalue())
        allowed, private = image('red'), image('blue')
        tests = [{'projectName': 'chat', 'title': 'first', 'location': {'file': 'products/chat/tests/a.spec.ts'},
                  'results': [{'status': 'failed', 'attachments': [allowed, allowed]},
                              {'status': 'passed', 'attachments': [private], 'annotations': [
                                  {'type': 'step-capture-failed', 'description': '<unexpected>'}]}]}]
        result = self.publish_fixture([], tests=tests, policy='masked-v1')
        self.assertEqual(result.returncode, 0, result.stderr)
        directory = self.root / 'public/runs' / STAMP
        page = project_report.render(self.junit, STAMP, directory)
        self.assertEqual(json.loads((directory / 'screenshots.json').read_text()),
                         {'total': 2, 'shared': 1, 'cases': 1, 'missed': 1})
        self.assertIn('截图 2 · 1 受限 · 1 采集失败', page)
        self.assertIn('未采集', page)
        self.assertNotIn('<unexpected>', page)
        self.assertIn('&quot;attempt&quot;:2', page)
        self.assertNotIn(str(self.root), page)

    def test_screenshots_archived_once_reviewed_after_publication_and_context_redacted(self):
        from PIL import Image
        buffer = io.BytesIO()
        Image.new('RGB', (5, 8), 'red').save(buffer, format='PNG')
        image = self.file_attachment('screenshot', 'image/png', 'png', buffer.getvalue())
        context = self.file_attachment('error-context', 'text/markdown', 'md',
            b'# Error details\nBearer syntheticcredential123456789\n# Page snapshot\nprivate-tree\n# Test source\nprivate-code')
        trace = self.file_attachment('trace', 'application/zip', 'zip', b'private-trace')
        video = self.file_attachment('video', 'video/webm', 'webm', b'private-video')
        result = self.publish_fixture([image, image, context, trace, video])
        self.assertEqual(result.returncode, 0, result.stderr)
        public = self.root / 'public/runs' / STAMP
        private = self.root / 'private' / STAMP
        stored = private / image['path']
        self.assertEqual(stored.read_bytes(), buffer.getvalue())
        self.assertEqual(stored.stat().st_mode & 0o777, 0o600)
        self.assertEqual(list((private / 'data').iterdir()), [stored])
        self.assertEqual(list((public / 'data').iterdir()), [public / context['path']])
        self.assertEqual((public / context['path']).read_bytes(), b'# Error details\n[REDACTED]\n')
        rendered = (public / 'full.html').read_bytes()
        match = re.search(rb'data:application/zip;base64,([A-Za-z0-9+/=]+)', rendered)
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(match.group(1)))) as archive:
            for name in archive.namelist():
                raw = archive.read(name)
                self.assertIn(image['path'].encode(), raw)
                self.assertNotIn(trace['path'].encode(), raw)
                self.assertNotIn(video['path'].encode(), raw)
                self.assertIn(b'Restricted attachment', raw)
        (public / 'summary.json').write_text('{}')
        masked = self.root / 'masked.png'
        Image.new('RGB', (5, 8), 'black').save(masked)
        result = self.run_script('report_attachments.py', '--run', STAMP, '--reviewed-image',
                                 stored.name, '--masked', masked, env={
                                     **os.environ, 'TESTER_PRIVATE_REPORT_DIR': str(private.parent),
                                     'TESTER_REPORT_DIR': str(self.root / 'public')})
        self.assertEqual(result.returncode, 0, result.stderr)
        with Image.open(public / image['path']) as reviewed:
            self.assertEqual(reviewed.getpixel((0, 0)), (0, 0, 0))
        self.assertEqual(stored.read_bytes(), buffer.getvalue())
        self.assertEqual((public / 'full.html').read_bytes(), rendered)

    def test_rejects_bad_evidence_without_replacing_prior_report(self):
        target = self.root / 'public/runs' / STAMP / 'full.html'
        target.parent.mkdir(parents=True)
        target.write_text('previous report')
        invalid = self.file_attachment('screenshot', 'image/png', 'png', b'not a png')
        self.assertNotEqual(self.publish_fixture([invalid]).returncode, 0)
        path = self.root / 'source' / invalid['path']
        path.write_bytes(b'changed bytes')
        self.assertIn('checksum mismatch', self.publish_fixture([invalid]).stderr)
        path.unlink()
        self.assertIn('Missing', self.publish_fixture([invalid]).stderr)
        path.symlink_to(target)
        self.assertIn('linked', self.publish_fixture([invalid]).stderr)
        invalid['path'] = '../file.png'
        self.assertIn('Invalid Playwright', self.publish_fixture([invalid]).stderr)
        self.assertEqual(target.read_text(), 'previous report')

    def test_failure_hints_group_timeouts_and_failures_by_frame_without_error_payload(self):
        root = ET.Element('testsuite')
        for tag, message in [('error', 'TimeoutError: locator.click: Timeout'),
                             ('failure', 'Error: expect(locator).toBeVisible() failed'),
                             ('error', 'connect ECONNREFUSED'), ('failure', 'Error: expect(received).toBe(expected)'),
                             ('failure', 'Unknown')]:
            case = ET.SubElement(root, 'testcase', classname='products/chat/tests/auth.spec.ts', name='test')
            ET.SubElement(case, tag).text = message + '\n    at products/chat/helpers/chat-auth.ts:11:2\nprivate payload'
        ET.ElementTree(root).write(self.junit)
        page = project_report.render(self.junit, STAMP)
        self.assertIn('chat · 定位器与页面行为待核对 · products/chat/helpers/chat-auth.ts:11<strong>2 项', page)
        for label in ('环境或依赖异常', '业务断言不符', '待归因'):
            self.assertIn(label, page)
        self.assertNotIn('private payload', page)

    def test_project_overview_escapes_titles_and_preserves_skips(self):
        self.junit.write_text(JUNIT.replace('first', '&lt;script&gt;bad&lt;/script&gt;'),
                              encoding='utf-8')
        rendered = project_report.render(self.junit, STAMP)
        self.assertIn('&lt;script&gt;bad&lt;/script&gt;', rendered)
        self.assertNotIn('<script>bad</script>', rendered)
        self.assertIn('id="project-chat"', rendered)
        self.assertIn('未标注跳过', rendered)
        self.assertIn('<span>跳过</span><b>1</b>', rendered)

    def test_project_downloads_are_isolated_bilingual_and_redacted(self):
        secret = 'sk-syntheticcredential123456789'
        root = ET.Element('testsuites')
        suite = ET.SubElement(root, 'testsuite')
        failed = ET.SubElement(suite, 'testcase', {
            'classname': 'products/router/tests/example.spec.ts',
            'name': 'router failure', 'time': '0.2',
        })
        ET.SubElement(failed, 'failure', {'message': '=HYPERLINK("bad")'}).text = secret
        ET.SubElement(suite, 'testcase', {
            'classname': 'products/chat/tests/example.spec.ts',
            'name': 'chat success', 'time': '0.1',
        })
        ET.ElementTree(root).write(self.junit, encoding='unicode')
        with patch.object(project_report, 'configured_secrets', return_value=[secret.encode()]):
            page = project_report.render(self.junit, STAMP)
            self.assertEqual(project_report.write_project_logs(
                self.junit, STAMP, self.root / 'logs'), {'router', 'chat'})
            self.assertEqual(project_report.write_error_exports(
                self.junit, self.root / 'errors'), {'router'})

        self.assertIn('id="log-language"', page)
        self.assertIn(f'runs/{STAMP}/logs/router.log', page)
        self.assertIn('data-log-en="logs/router.en.log"', page)
        self.assertIn(f'runs/{STAMP}/errors/router.csv', page)
        self.assertIn('data-export="errors/router.csv"', page)
        self.assertIn('const prefix = archived ?', page)
        for name in ('router.log', 'router.en.log'):
            content = (self.root / 'logs' / name).read_text(encoding='utf-8')
            self.assertIn('router failure', content)
            self.assertNotIn('chat success', content)
            self.assertNotIn(secret, content)
        self.assertIn('Tester project log',
                      (self.root / 'logs' / 'router.en.log').read_text(encoding='utf-8'))
        self.assertFalse((self.root / 'errors' / 'chat.csv').exists())
        with (self.root / 'errors' / 'router.csv').open(encoding='utf-8-sig', newline='') as file:
            rows = list(csv.reader(file))
        self.assertEqual(len(rows), 2)
        self.assertTrue(rows[1][3].startswith("'="))
        self.assertNotIn(secret, rows[1][4])

    def test_english_report_reuses_original_results_and_errors(self):
        location = {'file': 'products/router/tests/example.spec.ts', 'line': 12, 'column': 1}
        chinese = {'suites': [{**location, 'title': '', 'specs': [{
            **location, 'title': '中文用例', 'tests': [{'projectName': 'router'}],
        }]}]}
        english = {'suites': [{**location, 'title': '', 'specs': [{
            **location, 'title': 'English case', 'tests': [{'projectName': 'router'}],
        }]}]}
        title_map = full_report.paired_titles(chinese, english)
        test = {'testId': 'stable-id', 'title': '中文用例', 'path': [],
                'projectName': 'router', 'location': location,
                'errors': [{'message': 'original failure'}]}
        archive_bytes = io.BytesIO()
        with zipfile.ZipFile(archive_bytes, 'w') as archive:
            archive.writestr('report.json', json.dumps({'files': [{'tests': [test]}]}))
            archive.writestr('detail.json', json.dumps({'tests': [test]}))
        encoded = base64.b64encode(archive_bytes.getvalue()).decode()
        source = self.root / 'full.html'
        target = self.root / 'full.en.html'
        source.write_text('<html><script id="tester-report-language-script"></script>'
                          f'data:application/zip;base64,{encoded}</html>')
        count, _ = full_report.publish(source, target, title_map)
        self.assertEqual(count, 1)
        match = re.search(rb'data:application/zip;base64,([A-Za-z0-9+/=]+)', target.read_bytes())
        with zipfile.ZipFile(io.BytesIO(base64.b64decode(match.group(1)))) as archive:
            summary = json.loads(archive.read('report.json'))['files'][0]['tests'][0]
            detail = json.loads(archive.read('detail.json'))['tests'][0]
        for converted in (summary, detail):
            self.assertEqual(converted['title'], 'English case')
            self.assertEqual(converted['testId'], 'stable-id')
            self.assertEqual(converted['errors'][0]['message'], 'original failure')
        self.assertEqual(test['title'], '中文用例')

    @unittest.skipUnless(hasattr(os, 'fchmod'), 'Linux publication permissions')
    def test_project_menu_links_and_rejects_duplicate(self):
        report = self.root / 'full.html'
        report.write_text(html_fixture(), encoding='utf-8')
        result = self.run_script('add-project-menu.py', '--report', report, '--junit', self.junit)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn('full.html?view=chat#?q=p%3Achat', report.read_text())
        saved = report.read_bytes()
        result = self.run_script('add-project-menu.py', '--report', report, '--junit', self.junit)
        self.assertNotEqual(result.returncode, 0)
        self.assertEqual(report.read_bytes(), saved)


@unittest.skipUnless(sys.platform.startswith('linux'), 'Linux scheduled runner')
class RunnerTests(unittest.TestCase):
    def fixture(self, root, source_html=None):
        repo = root / 'repo'
        scripts = repo / 'scripts'
        scripts.mkdir(parents=True)
        (repo / 'shared').mkdir()
        shutil.copyfile(SCRIPTS.parent / 'shared/failure-videos.json', repo / 'shared/failure-videos.json')
        for source in SCRIPTS.glob('*.py'):
            shutil.copyfile(source, scripts / source.name)
        for asset in ('report-language.js', 'report-gallery.js', 'report-gallery.css'):
            shutil.copyfile(SCRIPTS / asset, scripts / asset)
        # The real translator is exercised above; this fixture checks the runner's
        # publication sequence without running Playwright test collection.
        (scripts / 'publish-bilingual-report.py').write_text('''
import argparse
from pathlib import Path
p = argparse.ArgumentParser()
for name in ('report', 'output', 'tester', 'node-bin'):
    p.add_argument('--' + name, required=True)
p.add_argument('--project', default='')
args = p.parse_args()
Path(args.output).write_bytes(Path(args.report).read_bytes())
''')
        shutil.copyfile(SCRIPTS / 'run-full-on-test-machine.sh',
                        scripts / 'run-full-on-test-machine.sh')
        shutil.copyfile(SCRIPTS / 'tester-run-metadata.py', scripts / 'tester-run-metadata.py')
        # Namespace behavior is checked separately on Linux; this suite uses
        # a synthetic runner and only verifies report publication semantics.
        (scripts / 'browser-runtime.sh').write_text('exec "$@"\n')
        (repo / '.env.local').write_text('# Synthetic fixture only\n')
        cli = repo / 'node_modules' / '@playwright' / 'test' / 'cli.js'
        cli.parent.mkdir(parents=True)
        cli.write_text('Synthetic runner marker')
        source = root / 'source.html'
        source.write_text(html_fixture() if source_html is None else source_html)
        junit = root / 'source.xml'
        junit.write_text(JUNIT)
        fake_bin = root / 'bin'
        fake_bin.mkdir()
        commands = {
            'free': "printf 'Mem: 17179869184 0 0 0 0 8589934592\\n'\n",
            'df': "printf 'Avail\\n10737418240\\n'\n",
            'ps': "printf 'STAT COMMAND\\n'\n",
            'node': '''mkdir -p reports
cp "$FAKE_HTML" reports/index.html
cp "$FAKE_JUNIT" junit.xml
exit "${FAKE_EXIT:-1}"
''',
        }
        for name, content in commands.items():
            executable = fake_bin / name
            executable.write_text('#!/bin/sh\n' + content)
            executable.chmod(0o700)
        public = root / 'public'
        public.mkdir()
        (public / 'index.html').write_text('previous report')
        env = {**os.environ,
               'TESTER_NODE_BIN': str(fake_bin / 'node'),
               'TESTER_REPORT_DIR': str(public),
               'TESTER_PRIVATE_REPORT_DIR': str(root / 'private'),
               'TESTER_LOCK_FILE': str(root / 'run.lock'),
               'TESTER_FEISHU_CONFIG': str(root / 'absent.env'),
               'TESTER_FEISHU_WEBHOOK_URL': '',
               'TESTER_STUCK_CHROME_LIMIT': '0',
               'FAKE_HTML': str(source), 'FAKE_JUNIT': str(junit), 'FAKE_EXIT': '1'}
        return scripts, public, env

    def run_fixture(self, scripts, env):
        return subprocess.run(['bash', str(scripts / 'run-full-on-test-machine.sh')],
                              env=env, capture_output=True, text=True, timeout=15)

    def test_failed_suite_still_publishes_matching_archived_report(self):
        with tempfile.TemporaryDirectory() as temporary:
            scripts, public, env = self.fixture(Path(temporary))
            result = self.run_fixture(scripts, env)
            self.assertEqual(result.returncode, 1, result.stderr)
            summary = json.loads((public / 'latest.json').read_text())
            self.assertEqual((summary['passed'], summary['failed'], summary['skipped']),
                             (1, 1, 1))
            self.assertEqual(summary['status'], 'failed')
            self.assertTrue((public / summary['report']).is_file())
            self.assertTrue((public / summary['full_report']).is_file())
            self.assertTrue((public / 'full.en.html').is_file())
            self.assertTrue((public / 'runs' / summary['run'] / 'full.en.html').is_file())
            self.assertIn('project-chat', (public / 'index.html').read_text())
            self.assertIn('tester-project-menu', (public / 'full.html').read_text())
            self.assertLessEqual(summary['started_at'], summary['finished_at'])

    def test_full_and_project_runs_publish_masked_screenshots(self):
        from PIL import Image
        buffer = io.BytesIO()
        Image.new('RGB', (4, 4)).save(buffer, format='PNG')
        screenshot = buffer.getvalue()
        name = hashlib.sha1(screenshot).hexdigest() + '.png'
        attachment = {'name': 'screenshot', 'path': 'data/' + name, 'contentType': 'image/png'}
        archive = io.BytesIO()
        with zipfile.ZipFile(archive, 'w') as zipped:
            test = {'projectName': 'chat', 'location': {'file': 'products/chat/tests/user-flow.spec.ts'},
                    'results': [{'attachments': [attachment]}]}
            zipped.writestr('report.json', json.dumps({'metadata': {'screenshotPolicy': 'masked-v1'},
                                                        'files': [{'tests': [test]}]}))
        encoded = base64.b64encode(archive.getvalue()).decode()
        html = f'<html><head></head><body>data:application/zip;base64,{encoded}</body></html>'
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            scripts, public, env = self.fixture(root, html)
            source = scripts.parent / 'reports/data' / name
            source.parent.mkdir(parents=True)
            source.write_bytes(screenshot)
            for args, prefix in [([], ''), (['chat'], 'projects/chat')]:
                result = subprocess.run(['bash', str(scripts / 'run-full-on-test-machine.sh'), *args],
                                        env=env, capture_output=True, text=True, timeout=15)
                self.assertEqual(result.returncode, 1, result.stderr)
                summary = json.loads((public / prefix / 'latest.json').read_text())
                stored = root / 'private' / prefix / summary['run'] / 'data' / name
                self.assertEqual(stored.read_bytes(), screenshot)
                self.assertTrue((public / prefix / 'runs' / summary['run'] / 'data' / name).is_file())

    def test_manual_review_reaches_source_manager_and_stays_out_of_public_summary(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            scripts, public, env = self.fixture(root)
            review = root / 'private review.json'
            review.write_text('private task')
            env.update(TESTER_LOCAL_SOURCE_MODE='1', TESTER_FAILURE_VIDEO_ENABLED='false')
            # Source selection has real Git tests. This fixture checks argument and report boundaries.
            (scripts / 'local-source-services.py').write_text('''
import json, sys
from pathlib import Path
if sys.argv[1] == "stop":
    sys.exit(0)
def arg(key):
    return sys.argv[sys.argv.index(key) + 1]
assert sys.argv[2] == "chat" and Path(arg("--project-review")).read_text() == "private task"
manifest = Path(arg("--manifest"))
assert manifest.parent.name == arg("--run-id")
manifest.write_text(json.dumps({"project_target": {"task_id": 123}, "source_commits": {"chat": "a"*40}}))
Path(arg("--env-output")).write_text(
    f"export TESTER_LOCAL_SOURCE_MANIFEST='{manifest}' TESTER_TARGET_SHA={'a'*40} "
    f"TESTER_SOURCE_SHA={'b'*40} TESTER_PROJECT_REVIEW_SHA256={'c'*64}")
''')
            result = subprocess.run(['bash', str(scripts / 'run-full-on-test-machine.sh'), 'chat',
                                     '--project-review', str(review)], env=env, capture_output=True,
                                    text=True, timeout=15)
            self.assertEqual(result.returncode, 1, result.stderr)  # Synthetic suite has one failed case.
            summary = json.loads((public / 'projects/chat/latest.json').read_text())
            batch = json.loads((root / 'private/projects/chat' / summary['run'] / 'batch.json').read_text())
            self.assertEqual(batch['project_review_sha256'], 'c' * 64)
            self.assertEqual(batch['stage'], 'published')
            self.assertEqual((summary['target_sha'], summary['tester_sha']), ('a' * 40, 'b' * 40))
            for value in ('project_target', 'task_id', 'private task', 'review.json', 'c' * 64):
                self.assertNotIn(value, json.dumps(summary))

    def test_failed_publication_retains_previous_report(self):
        with tempfile.TemporaryDirectory() as temporary:
            scripts, public, env = self.fixture(Path(temporary), 'not a report')
            result = self.run_fixture(scripts, env)
            self.assertEqual(result.returncode, 1)
            self.assertEqual((public / 'index.html').read_text(), 'previous report')
            self.assertFalse((public / 'latest.json').exists())
            self.assertIn('not published:', (public / 'last-attempt.txt').read_text())

    def test_missing_dependencies_retains_old_report(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            scripts = root / 'repo' / 'scripts'
            scripts.mkdir(parents=True)
            for name in ('run-full-on-test-machine.sh', 'notify-feishu-report.py'):
                shutil.copyfile(SCRIPTS / name, scripts / name)
            public = root / 'public'
            public.mkdir()
            report = public / 'index.html'
            report.write_text('previous report', encoding='utf-8')
            env = {**os.environ,
                   'TESTER_REPORT_DIR': str(public),
                   'TESTER_PRIVATE_REPORT_DIR': str(root / 'private'),
                   'TESTER_LOCK_FILE': str(root / 'run.lock'),
                   'TESTER_FEISHU_CONFIG': str(root / 'absent.env'),
                   'TESTER_FEISHU_WEBHOOK_URL': '',
                   'TESTER_NODE_BIN': '/not-an-installed-node'}
            result = subprocess.run(['bash', str(scripts / 'run-full-on-test-machine.sh')],
                                    env=env, capture_output=True, text=True, timeout=15)
            self.assertEqual(result.returncode, 0, result.stderr)
            self.assertEqual(report.read_text(), 'previous report')
            self.assertIn('skipped:', (public / 'last-attempt.txt').read_text())


if __name__ == '__main__':
    unittest.main()
