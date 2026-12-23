"""Render from trusted host configuration on the server. Never log unit contents."""
import os
from pathlib import Path
import subprocess
import sys

PRIMARY = 'zhongshu-platform-b-integration.service'
STANDBY = 'zhongshu-v3-standby.service'
SITE = Path('/etc/nginx/conf.d/zhongshu-platform-b-integration.conf')
LINK = '/opt/zhongshu-platform-b-integration/release/standby.jar'
MAP = '''map $remote_addr $zs_v3_probe {
    default "";
    127.0.0.1 $upstream_addr;
}
'''
ROUTE = '''        set $zs_v3_target 127.0.0.1:48081;
        include /run/zhongshu-v3-route/*.inc;
        proxy_pass http://$zs_v3_target;
        add_header X-ZS-Upstream $zs_v3_probe always;'''


def nginx(text):
    previous = '        proxy_pass http://127.0.0.1:48081;'
    if text.startswith(MAP) and text.count(ROUTE) == 1 and previous not in text:
        return text
    if text.count(previous) != 1 or '$zs_v3_' in text:
        raise ValueError('Review current Nginx route before changing it')
    return MAP + text.replace(previous, ROUTE)


def unit(text):
    # Reuse production limits, group access and credential mappings. Do not replay
    # privileged directory maintenance, old startup overrides or boot enablement.
    body = []
    launch = ''
    include = True
    for line in text.replace('\\\n', ' ').splitlines():
        line = line.strip()
        if line.startswith('['):
            include = line != '[Install]'
        key, _, value = line.partition('=')
        if not include or line.startswith(('#', ';')) or key.strip() in ('ExecStartPre', 'Description'):
            continue
        if key.strip() == 'ExecStart':
            launch = 'ExecStart=' + value.strip()
        elif line:
            body.append(line)
    if not (launch.startswith('ExecStart=/usr/bin/java ') and launch.count(' -jar ') == 1
            and launch.count('--server.port=48081') == 1 and '--server.address=127.0.0.1' in launch
            and 'zhongshu.release.standby' not in launch and 'DynamicUser=yes' in body
            and not any(s.strip().partition('=')[0].strip() in {
                'ExecStartPost', 'ExecStop', 'ExecStopPost', 'RuntimeDirectory', 'StateDirectory',
                'CacheDirectory', 'LogsDirectory', 'ConfigurationDirectory'} for s in body)):
        raise ValueError('Unexpected primary service definition')
    old = launch.split(' -jar ')[1].split()[0]
    if not old.endswith('/platform.jar'):
        raise ValueError('Unsupported JAR path')
    launch = launch.replace(old, LINK).replace('--server.port=48081', '--server.port=48082')
    launch = launch.replace('/run/credentials/' + PRIMARY + '/', '/run/credentials/' + STANDBY + '/')
    launch += (' --zhongshu.release.standby=true --spring.quartz.auto-startup=false'
               ' --spring.flyway.enabled=false --yudao.websocket.enable=false')
    return '\n'.join([*body, '[Service]', 'Restart=on-failure', launch, ''])


if __name__ == '__main__':
    os.umask(0o077)
    target = Path(sys.argv[1])
    if os.geteuid() != 0 or target.stat().st_uid or target.stat().st_mode & 0o077:
        raise SystemExit('Require a private root-owned staging directory')
    source = subprocess.check_output(['systemctl', 'cat', PRIMARY], text=True, timeout=10)
    with (target / STANDBY).open('x') as out:
        out.write(unit(source))
    with (target / SITE.name).open('x') as out:
        out.write(nginx(SITE.read_text()))
