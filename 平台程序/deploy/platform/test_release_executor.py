"""release_executor 纯函数的单元测试（不需要 Linux/systemd/Docker）。

覆盖：spec 校验、release 目录名规则、manifest 校验、jar 内容断言（含嵌套 starter）、
candidate_web 的 web 包校验与语义标记。部署/回滚的系统触达部分不能在本机执行，
由生产发布时的 validate/preflight 只读演练与 paired-release 演练覆盖。

运行：cd 平台程序/deploy/platform && python -m unittest test_release_executor -v
"""

import hashlib
import io
import json
import tarfile
import unittest
import zipfile
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import Mock, patch

import release_executor


def sha256(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def minimal_spec(**overrides):
    spec = {
        'release_prefix': '20261215-example-feature',
        'flyway_signature': '171|0|e0522ea445f9a74f0d13acc45fc9f9e8',
        'jar_checks': [],
        'web_markers': [],
        'app_routes': [],
    }
    spec.update(overrides)
    return spec


def minimal_manifest():
    index = b'<html><body><script src="/admin/assets/app.js"></script></body></html>'
    clone = b'<html><body><script src="/admin/assets/app.js"></script></body></html>'
    app_js = b'window.app="v1"'
    manifest = {
        'commit': 'a' * 40,
        'tree': 'b' * 40,
        'web_source_tree': 'c' * 40,
        'jar_sha256': sha256(b'jar-bytes'),
        'web_sha256': sha256(b'web-archive'),
        'web_index_sha256': sha256(index),
        'web_probes': {'assets/app.js': sha256(app_js)},
    }
    return index, clone, app_js, manifest


def web_tar_bytes(index, clone, app_js):
    buffer = BytesIO()
    with tarfile.open(fileobj=buffer, mode='w:gz') as archive:
        for name, payload in (('index.html', index), ('clone-upload.html', clone),
                              ('assets/app.js', app_js)):
            info = tarfile.TarInfo(name)
            info.size = len(payload)
            archive.addfile(info, BytesIO(payload))
    return buffer.getvalue()


class ValidateSpecTest(unittest.TestCase):

    def test_minimal_spec_passes(self):
        release_executor.validate_spec(minimal_spec())

    def test_missing_required_field_is_rejected(self):
        spec = minimal_spec()
        del spec['flyway_signature']
        with self.assertRaises(AssertionError):
            release_executor.validate_spec(spec)

    def test_invalid_flyway_signature_is_rejected(self):
        with self.assertRaises(AssertionError):
            release_executor.validate_spec(minimal_spec(flyway_signature='not-a-signature'))

    def test_invalid_release_prefix_is_rejected(self):
        with self.assertRaises(AssertionError):
            release_executor.validate_spec(minimal_spec(release_prefix='2026/12/15 slash'))

    def test_jvm_args_must_look_like_jvm_options(self):
        with self.assertRaises(AssertionError):
            release_executor.validate_spec(minimal_spec(jvm_args=['not-an-option']))

    def test_web_markers_must_be_pairs(self):
        with self.assertRaises(AssertionError):
            release_executor.validate_spec(minimal_spec(web_markers=['only-one']))


class ReleaseNamePatternTest(unittest.TestCase):

    def test_full_match(self):
        spec = minimal_spec(release_prefix='20261215-order-tracking')
        pattern = release_executor.release_name_pattern(spec, 'a' * 40)
        self.assertTrue(pattern.fullmatch('20261215-order-tracking-aaaaaaaa-Ab09'))

    def test_wrong_prefix_rejected(self):
        spec = minimal_spec(release_prefix='20261215-order-tracking')
        pattern = release_executor.release_name_pattern(spec, 'a' * 40)
        self.assertIsNone(pattern.fullmatch('20261216-other-aaaaaaaa-x'))


class ValidateManifestTest(unittest.TestCase):

    def test_minimal_manifest_passes(self):
        _, _, _, manifest = minimal_manifest()
        release_executor.validate_manifest(manifest)

    def test_invalid_paired_mini_commit_rejected(self):
        _, _, _, manifest = minimal_manifest()
        manifest['main_merge_commit'] = 'main'
        with self.assertRaises(AssertionError):
            release_executor.validate_manifest(manifest)

    def test_bad_commit_rejected(self):
        _, _, _, manifest = minimal_manifest()
        manifest['commit'] = 'short'
        with self.assertRaises(AssertionError):
            release_executor.validate_manifest(manifest)


class JarEntryContainsTest(unittest.TestCase):

    def test_boot_classpath_entry(self):
        buffer = BytesIO()
        with zipfile.ZipFile(buffer, 'w') as boot:
            boot.writestr('BOOT-INF/classes/logback-spring.xml', 'pattern LOG_CORRELATION_PATTERN here')
        boot = zipfile.ZipFile(BytesIO(buffer.getvalue()))
        check = {'entry': 'BOOT-INF/classes/logback-spring.xml', 'contains': 'LOG_CORRELATION_PATTERN'}
        release_executor.jar_entry_contains(boot, check)  # 不抛即通过

    def test_nested_starter_entry(self):
        nested_buffer = BytesIO()
        with zipfile.ZipFile(nested_buffer, 'w') as nested:
            nested.writestr('cn/iocoder/yudao/framework/web/core/filter/RequestIdFilter.class',
                            b'resolveRequestId-magic')
        boot_buffer = BytesIO()
        with zipfile.ZipFile(boot_buffer, 'w') as boot:
            boot.writestr('BOOT-INF/lib/yudao-spring-boot-starter-web-1.0.jar', nested_buffer.getvalue())
        boot = zipfile.ZipFile(BytesIO(boot_buffer.getvalue()))
        check = {'starter_regex': r'BOOT-INF/lib/yudao-spring-boot-starter-web-[^/]+\.jar',
                 'entry': 'cn/iocoder/yudao/framework/web/core/filter/RequestIdFilter.class',
                 'contains': 'resolveRequestId'}
        release_executor.jar_entry_contains(boot, check)  # 不抛即通过

    def test_missing_bytes_asserts(self):
        boot = zipfile.ZipFile(BytesIO(), 'w')
        boot.writestr('BOOT-INF/classes/other.xml', 'nothing')
        check = {'entry': 'BOOT-INF/classes/other.xml', 'contains': 'expected-bytes'}
        with self.assertRaises(AssertionError):
            release_executor.jar_entry_contains(boot, check)


class CandidateWebTest(unittest.TestCase):

    def test_valid_archive_passes_and_returns_full_probe_map(self):
        index, clone, app_js, manifest = minimal_manifest()
        spec = minimal_spec(web_markers=[['v1', 'v1']])
        with tarfile.open(fileobj=BytesIO(web_tar_bytes(index, clone, app_js)), mode='r:gz') as archive:
            probes = release_executor.candidate_web(archive, manifest, spec)
        self.assertEqual(probes['assets/app.js'], sha256(app_js))

    def test_index_mismatch_asserts(self):
        index, clone, app_js, manifest = minimal_manifest()
        spec = minimal_spec()
        manifest['web_index_sha256'] = sha256(b'tampered')
        with tarfile.open(fileobj=BytesIO(web_tar_bytes(index, clone, app_js)), mode='r:gz') as archive:
            with self.assertRaises(AssertionError):
                release_executor.candidate_web(archive, manifest, spec)

    def test_missing_web_marker_asserts(self):
        index, clone, app_js, manifest = minimal_manifest()
        spec = minimal_spec(web_markers=[['new-ui-text', 'escaped']])
        with tarfile.open(fileobj=BytesIO(web_tar_bytes(index, clone, app_js)), mode='r:gz') as archive:
            with self.assertRaises(AssertionError):
                release_executor.candidate_web(archive, manifest, spec)

    def test_unsafe_archive_path_asserts(self):
        index, clone, app_js, manifest = minimal_manifest()
        spec = minimal_spec()
        buffer = BytesIO()
        with tarfile.open(fileobj=buffer, mode='w:gz') as archive:
            for name, payload in (('index.html', index), ('../evil.txt', b'x')):
                info = tarfile.TarInfo(name)
                info.size = len(payload)
                archive.addfile(info, BytesIO(payload))
        with tarfile.open(fileobj=BytesIO(buffer.getvalue()), mode='r:gz') as archive:
            with self.assertRaises(AssertionError):
                release_executor.candidate_web(archive, manifest, spec)


class ManualRollbackTest(unittest.TestCase):
    def test_manual_rollback_uses_predecessor_not_candidate(self):
        self.check_manual_rollback(other_web=False)

    def test_manual_rollback_refuses_unrelated_web_before_recovery(self):
        self.check_manual_rollback(other_web=True)

    def check_manual_rollback(self, other_web):
        with TemporaryDirectory() as work:
            base = Path(work)
            root = base / 'candidate'
            root.mkdir()
            previous_jar = base / 'previous' / 'platform.jar'
            previous_web = {'path': str(base / 'previous' / 'web'), 'index_sha256': 'a' * 64}
            protected = {'unchanged.service': 42}
            dropin = base / 'systemd' / 'z-candidate.conf'
            (root / 'deployment.json').write_text(json.dumps({
                'active_jar': str(root / 'platform.jar'),
                'web': {'path': str(root / 'web'), 'index_sha256': 'b' * 64},
                'previous_jar': str(previous_jar),
                'previous_web': previous_web,
                'protected_pids': protected,
                'systemd_dropin': str(dropin),
            }))
            web_link = Mock()
            web_link.is_symlink.return_value = True
            web_link.resolve.return_value = base / 'unrelated' if other_web else root / 'web'
            spec = minimal_spec()
            with patch.object(release_executor, 'DROPIN_DIR', dropin.parent), \
                    patch.object(release_executor, 'WEB', web_link), \
                    patch.object(release_executor, 'active_api', return_value=(123, root / 'platform.jar')), \
                    patch.object(release_executor, 'recover', return_value={}) as recovery, \
                    patch.object(release_executor, 'write_receipt') as receipt:
                if other_web:
                    with self.assertRaisesRegex(AssertionError, 'Another Web rollout'):
                        release_executor.rollback(root, spec, '2026-12')
                    recovery.assert_not_called()
                    receipt.assert_not_called()
                else:
                    self.assertEqual(release_executor.rollback(root, spec, '2026-12'), 0)
                    recovery.assert_called_once_with(root, spec, '2026-12', dropin, {
                        'active_jar': str(previous_jar),
                        'web': previous_web,
                        'protected_pids': protected,
                    })
                    receipt.assert_called_once_with(root, 'rollback.json', {})


class HandoverTest(unittest.TestCase):
    def exercise(self, failure=None):
        from contextlib import ExitStack
        events = []
        with TemporaryDirectory() as directory, ExitStack() as mocks:
            root = Path(directory)
            _, _, _, expected = minimal_manifest()
            spec = minimal_spec()
            before = dict(active_jar="/previous/platform.jar", pid=41, web={'path':'/previous/web'}, protected_pids={},
                          candidate_web_probes={}, migration_resources=9)
            slot = Mock(events={'standby_pid': 76})
            def action(name, result=None):
                def run(*args, **kwargs):
                    events.append(name)
                    if name == failure:
                        raise RuntimeError(name)
                    return result
                return run
            slot.open.side_effect = action('serve-standby')
            slot.close.side_effect = action('return-to-main')
            for name, result in [('preflight',before),('api_candidate_dropin',(root/'new.conf','definition')),
                                ('stage_web',(root/'web', 0)),('new_bridge',slot),('restart',None),
                                ('wait_ready',(42,{'readiness':'UP'})),('schema_signature',spec['flyway_signature']),
                                ('protected_processes',{}),('switch_web',None),('web_health',{}),('api_health',{}),
                                ('active_api',(42,root/'platform.jar')),('recover',{'health':{'readiness':'UP'}})]:
                mocks.enter_context(patch.object(release_executor,name,side_effect=action(name,result)))
            mocks.enter_context(patch.object(release_executor,'write_receipt',side_effect=lambda root,name,d:events.append(name)))
            release_executor.deploy(root,expected,spec,'2026-12',False)
            return events

    def test_new_primary_only_restarts_behind_standby(self):
        events = self.exercise()
        self.assertLess(events.index('serve-standby'),events.index('restart'))
        self.assertLess(events.index('wait_ready'),events.index('switch_web'))
        self.assertLess(events.index('web_health'),events.index('return-to-main'))
        self.assertEqual(events[-3:],['active_api', 'api_health', 'deployment.json'])

    def test_wait_ready_and_recovery_do_not_use_the_standby_proxy(self):
        jar = Path('/previous/platform.jar')
        def curl(origin, path, public=False):
            self.assertEqual((origin, public), (release_executor.LOCAL_API, False))
            if 'readiness' in path:
                return b'{"status":"UP"}'
            return b'{"code":0}' if 'login-policy' in path else b'{"code":401}'
        with patch.object(release_executor, 'active_api', return_value=(42, jar)), \
                patch.object(release_executor.subprocess, 'run', return_value=Mock(returncode=1)), \
                patch.object(release_executor, 'curl', side_effect=curl) as calls, \
                patch.object(release_executor.time, 'monotonic', side_effect=[0, 1, 200]), \
                patch.object(release_executor.time, 'sleep'):
            pid, health = release_executor.wait_ready(jar, '2026-12')
        self.assertEqual((pid, health['login_policy'], calls.call_count), (42, 0, 4))

    def test_unhealthy_primary_recovers_before_web_switch(self):
        events = self.exercise('wait_ready')
        self.assertNotIn('switch_web', events)
        self.assertLess(events.index('recover'), events.index('return-to-main'))
        self.assertEqual(events[-1], 'deployment-failed.json')

    def test_bad_proxy_after_return_requires_reconciliation(self):
        events = self.exercise('api_health')
        self.assertNotIn('recover', events)
        self.assertEqual(events[-1], 'deployment-failed.json')

    def test_standby_failure_leaves_old_service_untouched(self):
        events = self.exercise('serve-standby')
        self.assertNotIn('restart',events)
        self.assertNotIn('recover',events)
        self.assertEqual(events[-1],'deployment-failed.json')

    def test_recovery_runs_behind_standby(self):
        events = self.exercise('web_health')
        self.assertLess(events.index('recover'),events.index('return-to-main'))
        self.assertEqual(events[-1],'deployment-failed.json')

    def test_ambiguous_switch_back_does_not_restart_serving_primary(self):
        events = self.exercise('return-to-main')
        self.assertNotIn('recover',events)
        self.assertEqual(events[-1],'deployment-failed.json')


if __name__ == '__main__':
    unittest.main()
