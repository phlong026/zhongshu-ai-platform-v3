"""Smoke and failure tests for an isolated, loopback-only transition."""
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import bridge
import install_bridge


class BridgeTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.home = Path(tmp.name)
        self.slot = bridge.Bridge(self.home/'platform.jar', '2026-12')
        for key, path in [('OVERRIDE', self.home/'standby.inc'), ('LINK', self.home/'standby.jar')]:
            p = patch.object(bridge,key,path)
            p.start()
            self.addCleanup(p.stop)

    def test_render_only_loopback_and_mandatory_standby(self):
        conf = 'location ~ ^/(?:admin-api|app-api) {\n        proxy_pass http://127.0.0.1:48081;\n}'
        rendered = install_bridge.nginx(conf)
        self.assertIn('include /run/zhongshu-v3-route/*.inc;', rendered)
        self.assertIn('default "";', rendered)
        self.assertIn('127.0.0.1 $upstream_addr;', rendered)
        with self.assertRaises(ValueError):
            install_bridge.nginx(conf + conf)
        with self.assertRaises(ValueError):
            install_bridge.nginx('unrelated')
        self.assertEqual(install_bridge.nginx(rendered),rendered)

    def test_unit_derives_credentials_without_transferring_pre_start(self):
        unit = ('[Unit]\nDescription=primary\n[Service]\nDynamicUser=yes\nLoadCredential=abc:/etc/original\n'
                'ExecStartPre=+/usr/bin/chmod secret\nExecStart=/usr/bin/java -jar /old/platform.jar\n'
                'ExecStart=\nExecStart=/usr/bin/java -jar /prod/platform.jar '
                '--spring.config.additional-location=file:/run/credentials/zhongshu-platform-b-integration.service/a '
                '--server.address=127.0.0.1 --server.port=48081\n[Install]\nWantedBy=multi-user.target\n')
        data = install_bridge.unit(unit)
        self.assertNotIn('ExecStartPre',data)
        self.assertNotIn('chmod', install_bridge.unit(unit.replace('ExecStartPre=', '  ExecStartPre = ')))
        self.assertNotIn('WantedBy',data)
        self.assertEqual(data.count('ExecStart='),1)
        self.assertIn('LoadCredential=abc:/etc/original',data)
        self.assertIn('--server.port=48082',data)
        self.assertIn('--zhongshu.release.standby=true',data)
        self.assertIn('/run/credentials/zhongshu-v3-standby.service/a',data)
        self.assertNotIn('/prod/',data)
        with self.assertRaises(ValueError):
            install_bridge.unit(unit.replace("127.0.0.1","0.0.0.0"))

        for setting in ('RuntimeDirectory', 'StateDirectory', 'CacheDirectory', 'LogsDirectory', 'ConfigurationDirectory'):
            with self.subTest(setting=setting), self.assertRaises(ValueError):
                install_bridge.unit(unit.replace('DynamicUser=yes', 'DynamicUser=yes\n' + setting + '=primary'))

    def test_no_traffic_without_standby_attestation(self):
        with patch.object(self.slot,'check_package'), patch.object(bridge,'probe_route',return_value=True), \
                patch.object(bridge,'system'), patch.object(bridge,'pid',return_value=0), \
                patch.object(self.slot,'wait_standby',side_effect=RuntimeError('not ready')), \
                patch.object(self.slot,'route') as route:
            with self.assertRaisesRegex(RuntimeError,'not ready'):
                self.slot.open()
            route.assert_not_called()
            self.assertFalse(bridge.LINK.is_symlink())

    def test_drain_required_for_both_transitions(self):
        events=[]
        def invoke(*args,**kw):
            events.append(args[0])
        with patch.object(bridge,'workers',return_value={22}),patch.object(bridge,'system',side_effect=invoke), \
                patch.object(bridge,'drain',side_effect=lambda p,port:events.append((p,port))):
            self.slot.route(48082)
            self.assertTrue(bridge.OVERRIDE.exists())
            self.assertIn('127.0.0.1:48082',bridge.OVERRIDE.read_text())
            self.slot.route(48081)
        self.assertFalse(bridge.OVERRIDE.exists())
        self.assertEqual(events,['systemd-run','systemctl',({22},48082),'systemd-run','systemctl',({22},48081)])

    def test_live_bridge_remains_if_primary_readiness_or_drain_fails(self):
        bridge.LINK.symlink_to(self.home/'platform.jar')
        self.slot.routed=True
        with patch.object(bridge,'direct',side_effect=RuntimeError('not ready')),patch.object(bridge,'system') as launch:
            with self.assertRaises(RuntimeError):
                self.slot.close()
            launch.assert_not_called()
        with patch.object(bridge,'direct'),patch.object(self.slot,'route',side_effect=RuntimeError('drain')), \
                patch.object(bridge,'system') as launch:
            with self.assertRaises(RuntimeError):
                self.slot.close()
            launch.assert_not_called()
            self.assertTrue(bridge.LINK.is_symlink())

    def test_no_stopping_preexisting_standby(self):
        bridge.LINK.symlink_to('unexpected')
        with patch.object(self.slot,'check_package'),patch.object(bridge,'system') as launch:
            with self.assertRaises(RuntimeError):
                self.slot.open()
        launch.assert_not_called()

    def test_unmarked_jar_never_starts(self):
        import zipfile
        with zipfile.ZipFile(self.home/'platform.jar', 'w') as jar:
            jar.writestr('BOOT-INF/classes/Application.class',b'x')
        with self.assertRaises(RuntimeError):
            self.slot.check_package()

    def test_worker_timeout_fails_closed(self):
        with patch.object(bridge,'probe_route',return_value=True), patch.object(bridge,'workers',return_value={43}), \
                patch.object(bridge.time,'monotonic',side_effect=[0,400]):
            with self.assertRaises(TimeoutError):
                bridge.drain({43},48082)
