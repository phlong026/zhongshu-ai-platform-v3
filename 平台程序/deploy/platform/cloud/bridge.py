"""Serve the candidate on loopback while replacing the canonical API process."""
import json
import os
from pathlib import Path
import subprocess
import time
import zipfile

UNIT = 'zhongshu-v3-standby.service'
LINK = Path('/opt/zhongshu-platform-b-integration/release/standby.jar')
OVERRIDE = Path('/run/zhongshu-v3-route/standby.inc')
PRIMARY, STANDBY = 48081, 48082
SITE = 'platform.zszhj.com'
POLICY = '/admin-api/platform/auth/login-policy'
MARKER = 'ZHONGSHU_STANDBY_SCHEDULING_DISABLED'


def system(*args, timeout=15):
    return subprocess.run(args, capture_output=True, check=True, timeout=timeout).stdout


def pid(unit):
    return int(system('systemctl', 'show', unit, '-p', 'MainPID', '--value'))


def workers():
    master = pid('nginx.service')
    if master < 2:
        raise RuntimeError('Nginx is not running')
    children = Path(f'/proc/{master}/task/{master}/children').read_text().split()
    result = set()
    for child in children:
        try:
            if Path('/proc', child, 'cmdline').read_bytes().startswith(b'nginx: worker process'):
                result.add(int(child))
        except FileNotFoundError:
            continue  # This worker has already drained.
    if not result:
        raise RuntimeError('No Nginx workers')
    return result


def probe_route(port):
    # Only loopback clients see this upstream value. Check the actual serving worker.
    reply = system('curl','-fsS','--max-time','4','--resolve',SITE+':443:127.0.0.1',
                   '-H','tenant-id: 1','-D','-','-o','/dev/null','https://'+SITE+POLICY)
    return f'x-zs-upstream: 127.0.0.1:{port}'.encode() in reply.lower().splitlines()


def direct(port, period):
    def get(path):
        return json.loads(system('curl','-fsS','--max-time','5','-H','tenant-id: 1',
                                 f'http://127.0.0.1:{port}'+path))
    if not (get('/actuator/health/readiness')['status'] == 'UP' and get(POLICY)['code'] == 0
            and get('/admin-api/platform/posts/mine')['code'] == 401
            and get('/admin-api/franchise/home/team/focus?area=engineering&period='+period)['code'] == 401):
        raise RuntimeError('Unexpected service health')


def drain(previous, port):
    deadline = time.monotonic() + 135
    while time.monotonic() < deadline:
        if not workers().intersection(previous) and probe_route(port):
            return
        time.sleep(0.4)
    raise TimeoutError('Nginx did not finish handover')


class Bridge:
    def __init__(self, jar, period):
        self.jar, self.period = jar, period
        self.routed = False
        self.events = {}

    def check_package(self):
        with zipfile.ZipFile(self.jar) as package:
            path = 'BOOT-INF/classes/cn/iocoder/yudao/platformserver/StandbySchedulingConfiguration.class'
            if path not in package.namelist():
                raise RuntimeError('Package lacks standby support')

    def wait_standby(self):
        deadline = time.monotonic() + 120
        while time.monotonic() < deadline:
            try:
                process = pid(UNIT)
                if process > 1:
                    args = Path('/proc',str(process),'cmdline').read_bytes().split(b'\0')
                    active = Path(args[args.index(b'-jar')+1].decode()).resolve(strict=True)
                    if (active != self.jar or b'--zhongshu.release.standby=true' not in args
                            or b'--server.port=48082' not in args or b'--server.address=127.0.0.1' not in args):
                        raise RuntimeError('Standby identity changed')
                    direct(STANDBY, self.period)
                    invocation = system('systemctl','show',UNIT,'-p','InvocationID','--value').decode().strip()
                    proof = system('journalctl','--no-pager','-o','cat','_SYSTEMD_UNIT='+UNIT,
                                   '_SYSTEMD_INVOCATION_ID='+invocation,'_PID='+str(process),'--grep='+MARKER,'-n','1')
                    if MARKER.encode() in proof and pid(UNIT) == process:
                        self.events['standby_pid'] = process
                        return
            except (OSError, ValueError, KeyError, subprocess.SubprocessError):
                pass  # systemd may report a PID before Tomcat and the readiness listener start.
            time.sleep(1)
        raise TimeoutError('Standby did not pass health and scheduler checks')

    def route(self, port):
        old = workers()
        if port == STANDBY:
            self.routed = True
            with OVERRIDE.with_suffix('.tmp').open('x') as f:
                f.write('set $zs_v3_target 127.0.0.1:48082;\n')
            os.replace(OVERRIDE.with_suffix('.tmp'), OVERRIDE)
        elif port == PRIMARY:
            OVERRIDE.unlink(missing_ok=True)
        else:
            raise ValueError('Unsupported port')
        # nginx -t opens logs, which are read-only in the cloud controller namespace.
        system('systemd-run','--quiet','--wait','--collect','--pipe','/usr/sbin/nginx','-t',timeout=25)
        system('systemctl','reload','nginx.service',timeout=30)
        drain(old,port)
        self.routed = port == STANDBY
        self.events[str(port)+'_drained_at'] = int(time.time())

    def stop(self):
        system('systemctl','stop',UNIT,timeout=75)
        if pid(UNIT) != 0:
            raise RuntimeError('Standby still running')
        LINK.unlink()

    def open(self):
        if os.path.lexists(LINK) or OVERRIDE.exists() or pid(UNIT) or not probe_route(PRIMARY):
            raise RuntimeError('Unresolved transition or missing primary route')
        self.check_package()
        LINK.symlink_to(self.jar)
        try:
            system('systemctl','start',UNIT,timeout=30)
            self.wait_standby()
            self.route(STANDBY)
            if pid(UNIT) != self.events['standby_pid']:
                raise RuntimeError('Standby process changed')
        except BaseException:
            self.close()
            raise

    def close(self):
        # On an ambiguous route or an unhealthy primary, retain the serving instance.
        if self.routed:
            direct(PRIMARY, self.period)
            self.route(PRIMARY)
        self.stop()
