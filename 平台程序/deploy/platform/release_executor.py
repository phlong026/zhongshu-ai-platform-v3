"""B 端发布执行器：validate / preflight / deploy / rollback。

[审计 raw/04 C-38 / D11，Codex 评审同意] 本脚本取代「每轮发布在 release 目录手写
deploy_pair.py 定制副本」的做法：全部发布动作逻辑集中在本入库文件，随版本评审；
每轮的差异（前任版本指纹、Flyway 签名、jar 内容断言、web 语义标记、SPA 探针路由、
JVM 附加参数、release 目录名前缀）收进发布目录内的 ``release-spec.json``，发布人只填
数据、不碰代码。

用法（在 release 目录内执行，目录须含 manifest.json / platform.jar / admin-web.tgz /
release-spec.json）::

    python3 release_executor.py validate      # 只读：校验制品与 spec
    python3 release_executor.py preflight     # 只读：预检运行中的前任版本与全部前置条件
    python3 release_executor.py deploy        # 执行发布；失败自动回滚并写 deployment-failed.json
    python3 release_executor.py rollback      # 依据 deployment.json 回退到前任版本

前任版本不手填：preflight/deploy 从运行中的服务实测（活动 jar 与 web 符号链接），
spec 的 ``expected_old``（可选）用于交叉核对，防止在意外的生产状态上启动发布。

行为基准：20261201-request-log-e21f4c36-Qq9lHeuc 轮的手写 deploy_pair.py
（本文件与其逐函数对齐；差异仅在于常量改为 spec 驱动、前任改为实测派生）。
"""

import argparse
import hashlib
import io
import json
import os
import re
import shutil
import sys
import tarfile
import subprocess
import time
import zipfile
from contextlib import ExitStack
from datetime import datetime, timezone
from pathlib import Path, PurePosixPath
from tempfile import TemporaryDirectory


# ===== 机器级常量（极少变化；如迁移服务器需同步修改） =====
UNIT = 'zhongshu-platform-b-integration.service'
OTHER_UNITS = ('zhongshu.service', 'zhongshu-runtime.service',
               'zhongshu-platform-b-integration-provider.service',
               'zhongshu-platform-b-integration-provider-bridge.service')
WEB = Path('/opt/zhongshu-platform-b-integration/release/web-current')
DROPIN_DIR = Path('/etc/systemd/system') / (UNIT + '.d')
LOCKS = (Path('/run/lock/zhongshu-platform-b-delta.lock'),
         WEB.parent / '.member-appointments-release.lock',
         WEB.parent / '.announcement-web-deploy.lock',
         WEB.parent / '.web-release.lock')
LOCAL_API = 'http://127.0.0.1:48081'
PUBLIC_HOST = 'https://platform.zszhj.com'
PUBLIC_RESOLVE = 'platform.zszhj.com:443:127.0.0.1'
POSTGRES = 'zhongshu-platform-b-integration-postgres-b-1'
RELEASES = Path('/mnt/datadisk0/zhongshu-platform-b-releases')

SPEC_FILE = 'release-spec.json'


# ===== spec 读取与校验（纯函数，可在任意环境单测） =====

def load_spec(root):
    spec = json.loads((root / SPEC_FILE).read_text())
    validate_spec(spec)
    return spec


def validate_spec(spec):
    for field in ('release_prefix', 'flyway_signature'):
        assert isinstance(spec.get(field), str) and spec[field], 'Missing spec field: ' + field
    assert re.fullmatch(r'[0-9a-z-]+', spec['release_prefix']), 'Invalid release_prefix'
    assert re.fullmatch(r'\d+\|0\|[0-9a-f]{32}', spec['flyway_signature']), 'Invalid flyway_signature'
    expected_old = spec.get('expected_old')
    if expected_old is not None:
        assert re.fullmatch(r'[0-9a-f]{64}', expected_old.get('jar_sha256', '')), \
            'expected_old.jar_sha256 must be a sha256 hex digest'
        assert re.fullmatch(r'[0-9a-f]{64}', expected_old.get('web_index_sha256', '')), \
            'expected_old.web_index_sha256 must be a sha256 hex digest'
    for field in ('jar_checks', 'web_markers', 'app_routes'):
        assert isinstance(spec.get(field), list), 'Missing spec list field: ' + field
    for check in spec['jar_checks']:
        assert isinstance(check.get('entry'), str) and check['entry'], 'jar_checks entry required'
        assert isinstance(check.get('contains'), str) and check['contains'], 'jar_checks contains required'
        if 'starter_regex' in check:
            re.compile(check['starter_regex'])  # 语法检查
    for pair in spec['web_markers']:
        assert isinstance(pair, list) and len(pair) == 2 and all(isinstance(x, str) for x in pair), \
            'web_markers must be [utf8, escaped] string pairs'
    for route in spec['app_routes']:
        assert route.startswith('/admin/') or route.startswith('/app-api/'), 'Invalid app route: ' + route
    jvm_args = spec.get('jvm_args', [])
    assert isinstance(jvm_args, list) and all(isinstance(x, str) and x.startswith('-') for x in jvm_args), \
        'jvm_args must be a list of JVM option strings'


def release_name_pattern(spec, commit):
    return re.compile(re.escape(spec['release_prefix']) + '-' + commit[:8] + r'-[A-Za-z0-9]+')


# ===== 通用工具 =====

def run(*args, timeout=15):
    return subprocess.run(args, check=True, capture_output=True, timeout=timeout).stdout


def digest(path):
    checksum = hashlib.sha256()
    with path.open('rb') as source:
        for chunk in iter(lambda: source.read(1024 * 1024), b''):
            checksum.update(chunk)
    return checksum.hexdigest()


def pid(unit):
    return int(run('systemctl', 'show', unit, '--property=MainPID', '--value'))


def active_api():
    process = pid(UNIT)
    assert process > 1
    args = Path('/proc', str(process), 'cmdline').read_bytes().split(b'\x00')
    return process, Path(args[args.index(b'-jar') + 1].decode()).resolve(strict=True)


def protected_processes():
    return {unit: pid(unit) for unit in OTHER_UNITS}


def curl(origin, path, public=False):
    resolve = ('--resolve', PUBLIC_RESOLVE) if public else ()
    return run('curl', '-fsS', '--max-time', '8', '-H', 'tenant-id: 1',
               *resolve, origin + path)


def api_health(period, direct=False):
    # Nginx still serves the standby during primary startup and recovery.
    origin = LOCAL_API if direct else PUBLIC_HOST
    readiness = json.loads(curl(LOCAL_API, '/actuator/health/readiness'))['status']
    login = json.loads(curl(origin, '/admin-api/platform/auth/login-policy', not direct))['code']
    posts = json.loads(curl(origin, '/admin-api/platform/posts/mine', not direct))['code']
    focus = json.loads(curl(origin, '/admin-api/franchise/home/team/focus?area=engineering&period=' + period, not direct))['code']
    assert (readiness, login, posts, focus) == ('UP', 0, 401, 401), 'API health or authorization probe failed'
    return {'readiness': readiness, 'login_policy': login, 'anonymous_posts': posts, 'anonymous_focus': focus}


def web_health(path, index_hash, probes=None, spec=None):
    assert WEB.is_symlink() and WEB.resolve(strict=True) == path, 'Unexpected live Web target'
    local_index = digest(WEB / 'admin/index.html')
    public_index = hashlib.sha256(curl(PUBLIC_HOST, '/admin/', True)).hexdigest()
    assert local_index == public_index == index_hash, 'Unexpected live Web index'
    if probes:
        for name, checksum in probes.items():
            actual = hashlib.sha256(curl(PUBLIC_HOST, '/admin/' + name, True)).hexdigest()
            assert actual == checksum, 'Live Web asset differs from staged artifact: ' + name
        for route in (spec or {}).get('app_routes', []):
            assert hashlib.sha256(curl(PUBLIC_HOST, route, True)).hexdigest() == index_hash, 'Unexpected SPA deep link'
    return {'path': str(path), 'index_sha256': local_index, 'verified_assets': list(probes or {})}


def schema_signature():
    sql = """SELECT count(*) || chr(124) || count(*) FILTER (WHERE NOT success)
             || chr(124) || md5(string_agg(concat_ws(chr(124),installed_rank,version,script,checksum,success),
                                           chr(10) ORDER BY installed_rank))
             FROM flyway_schema_history"""
    value = run('docker', 'exec', '-u', 'postgres', POSTGRES, 'psql', '-XAtq',
                '-d', 'zhongshu_platform_b', '-v', 'ON_ERROR_STOP=1', '-c', sql).decode().strip()
    assert re.fullmatch(r'\d+\|0\|[0-9a-f]{32}', value), 'Invalid Flyway state'
    return value


def migration_inventory(jar):
    result = {}
    with zipfile.ZipFile(jar) as archive:
        for name in archive.namelist():
            if name.startswith('BOOT-INF/classes/db/migration/') and not name.endswith('/'):
                result['app', name] = hashlib.sha256(archive.read(name)).hexdigest()
            if name.startswith('BOOT-INF/lib/') and name.endswith('.jar'):
                with zipfile.ZipFile(io.BytesIO(archive.read(name))) as library:
                    for entry in library.namelist():
                        if entry.startswith('db/migration/') and not entry.endswith('/'):
                            result[name, entry] = hashlib.sha256(library.read(entry)).hexdigest()
    assert result, 'Missing packaged migrations'
    return result


def wait_ready(jar, period):
    deadline = time.monotonic() + 110
    while time.monotonic() < deadline:
        if subprocess.run(['systemctl', 'is-failed', UNIT], capture_output=True).returncode == 0:
            # 启动频率限制已触发，继续等待只会延长中断，立即交给回滚
            raise RuntimeError('Backend service entered the failed state (start limit hit)')
        try:
            process, active = active_api()
            if active == jar:
                return process, api_health(period, direct=True)
        except (AssertionError, OSError, ValueError, KeyError, subprocess.SubprocessError):
            pass
        time.sleep(1)
    raise RuntimeError('Expected backend artifact did not become ready')


def restart():
    run('systemctl', 'daemon-reload', timeout=30)
    # 候选进程崩溃循环会触发 systemd 的启动频率限制，此后 restart 直接返回失败、旧版本拉不起来；先清掉失败状态
    subprocess.run(['systemctl', 'reset-failed', UNIT], capture_output=True)
    run('systemctl', 'restart', UNIT, timeout=90)


def write_receipt(root, name, record):
    path = root / name
    temp = path.with_suffix('.tmp')
    descriptor = os.open(temp, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    with os.fdopen(descriptor, 'w') as target:
        json.dump(record, target, indent=2, sort_keys=True)
        target.write('\n')
        target.flush()
        os.fsync(target.fileno())
    os.replace(temp, path)
    print(json.dumps(record, sort_keys=True))


# ===== 制品校验 =====

def validate_manifest(expected):
    if 'main_merge_commit' in expected:
        assert re.fullmatch(r'[0-9a-f]{40}', expected['main_merge_commit']), 'Invalid paired mini commit'
    for field in ('commit', 'tree', 'web_source_tree'):
        assert re.fullmatch(r'[0-9a-f]{40}', expected[field]), 'Invalid commit/tree identity: ' + field
    for field in ('jar_sha256', 'web_sha256', 'web_index_sha256'):
        assert re.fullmatch(r'[0-9a-f]{64}', expected[field]), 'Invalid artifact hash: ' + field
    probes = expected.get('web_probes', {})
    assert isinstance(probes, dict), 'web_probes must be an object'
    for name, checksum in probes.items():
        assert re.fullmatch(r'assets/[A-Za-z0-9_@.-]+\.(js|css)', name), 'Invalid Web probe path'
        assert re.fullmatch(r'[0-9a-f]{64}', checksum), 'Invalid Web probe hash'


def jar_entry_contains(boot_archive, check):
    """按 spec 断言 jar 条目字节。starter_regex 给定时在嵌套 starter jar 内查找。"""
    names = boot_archive.namelist()
    if 'starter_regex' in check:
        starter = [name for name in names if re.fullmatch(check['starter_regex'], name)]
        assert len(starter) == 1, 'Nested starter jar missing or ambiguous: ' + check['starter_regex']
        with zipfile.ZipFile(io.BytesIO(boot_archive.read(starter[0]))) as library:
            payload = library.read(check['entry'])
    else:
        payload = boot_archive.read(check['entry'])
    assert check['contains'].encode('utf-8') in payload, \
        'Expected bytes missing in ' + check['entry'] + ': ' + check['contains']


def candidate_web(archive, expected, spec):
    entries = {}
    for member in archive.getmembers():
        path = PurePosixPath(member.name)
        assert not path.is_absolute() and '..' not in path.parts, 'Unsafe archive path'
        assert not any(part.startswith('._') or part == '.DS_Store' for part in path.parts), 'Archive metadata entry'
        assert member.isfile() or member.isdir(), 'Unsafe archive member type'
        if member.isfile():
            name = str(path)
            assert path.parts and name not in entries, 'Duplicate archive member'
            entries[name] = member

    html = {}
    for name in ('index.html', 'clone-upload.html'):
        with archive.extractfile(entries[name]) as stream:
            html[name] = stream.read()
    assert hashlib.sha256(html['index.html']).hexdigest() == expected['web_index_sha256'], 'Web archive index mismatch'
    entry_assets = set()
    for source in html.values():
        references = set(re.findall(rb'(?:src|href)="(/admin/assets/[A-Za-z0-9_@.-]+)"', source))
        assert references, 'Expected /admin/ asset references missing'
        entry_assets.update(reference.decode().removeprefix('/admin/') for reference in references)

    probes = dict(expected.get('web_probes', {}))
    scanned = []
    for name, checksum in probes.items():
        with archive.extractfile(entries[name]) as stream:
            payload = stream.read()
        assert hashlib.sha256(payload).hexdigest() == checksum, 'Web JS archive checksum differs'
        scanned.append(payload)
    for name in entry_assets:
        with archive.extractfile(entries[name]) as stream:
            payload = stream.read()
        checksum = hashlib.sha256(payload).hexdigest()
        assert name not in probes or probes[name] == checksum, 'Web probe/entry checksum differs'
        probes[name] = checksum
        scanned.append(payload)
    markers = [form.encode('utf-8') for pair in spec.get('web_markers', []) for form in pair]
    if markers:
        assert any(marker in payload for payload in scanned for marker in markers), \
            'Delivered admin Web lacks the spec web_markers'
    return dict(sorted(probes.items()))


def validate_artifacts(root, expected, spec):
    validate_manifest(expected)
    jar = root / 'platform.jar'
    web = root / 'admin-web.tgz'
    for item, checksum in ((jar, expected['jar_sha256']), (web, expected['web_sha256'])):
        assert item.is_file() and not item.is_symlink() and digest(item) == checksum, 'Artifact hash mismatch: ' + item.name
    with zipfile.ZipFile(jar) as boot:
        for check in spec.get('jar_checks', []):
            jar_entry_contains(boot, check)
    with tarfile.open(web, 'r:gz') as archive:
        probes = candidate_web(archive, expected, spec)
    return probes


# ===== 部署 =====

def stage_web(root, old_web):
    destination = root / 'web'
    assert not destination.exists() and not destination.is_symlink(), 'Web stage already exists; use a fresh directory'
    with TemporaryDirectory(prefix='.release-web-stage-', dir=root) as temp:
        stage = Path(temp) / 'web'
        admin = stage / 'admin'
        admin.mkdir(parents=True)
        with tarfile.open(root / 'admin-web.tgz', 'r:gz') as archive:
            archive.extractall(admin, filter='data')
        for path in (stage, *stage.rglob('*')):
            assert not path.is_symlink() and (path.is_file() or path.is_dir()), 'Unsafe staged Web artifact'
            path.chmod(0o755 if path.is_dir() else 0o644)

        retained = 0
        for entry in (old_web / 'admin/assets').iterdir():
            if not entry.is_file() or entry.is_symlink() or entry.name.startswith('._'):
                continue
            target = admin / 'assets' / entry.name
            if target.exists():
                assert target.is_file() and digest(target) == digest(entry), 'Existing hashed Web asset collision'
            else:
                shutil.copyfile(entry, target)
                target.chmod(0o644)
                retained += 1
        os.rename(stage, destination)
    return destination, retained


def switch_web(destination):
    assert WEB.is_symlink(), 'Current Web pointer is not a symlink'
    with TemporaryDirectory(prefix='.release-web-switch-', dir=WEB.parent) as temp:
        pending = Path(temp) / 'web'
        pending.symlink_to(destination)
        os.replace(pending, WEB)


def api_candidate_dropin(root, old_jar, spec):
    unit_text = run('systemctl', 'cat', UNIT).decode().replace('\\\n', ' ')
    starts = [line.removeprefix('ExecStart=') for line in unit_text.splitlines()
              if line.startswith('ExecStart=') and line.removeprefix('ExecStart=').strip()]
    launch = starts[-1]
    assert launch.count(str(old_jar)) == 1, 'Unexpected active B service command'
    loaded = run('systemctl', 'show', UNIT, '--property=DropInPaths', '--value').decode().split()
    dropin_names = {Path(path).name for path in loaded} | {path.name for path in DROPIN_DIR.glob('*.conf')}
    longest_z = max((len(name) - len(name.lstrip('z')) for name in dropin_names), default=0)
    dropin = DROPIN_DIR / ('z' * (longest_z + 1) + '-' + root.name + '.conf')
    assert not dropin.exists() and all(dropin.name > name for name in dropin_names), 'Drop-in order verification failed'
    candidate = launch.replace(str(old_jar), str(root / 'platform.jar'))
    assert candidate.count(' -jar ') == 1, 'Unexpected backend launch shape'
    for arg in reversed(spec.get('jvm_args', [])):
        candidate = candidate.replace(' -jar ', ' ' + arg + ' -jar ')
    definition = '[Service]\nExecStart=\nExecStart=' + candidate + '\n'
    return dropin, definition


# ===== 前任版本：从运行状态实测派生（不手填） =====

def live_predecessor():
    process, jar = active_api()
    assert jar.is_relative_to(RELEASES), 'Active B artifact is outside the releases directory'
    return {'pid': process, 'jar': jar, 'jar_sha256': digest(jar)}


def live_web_predecessor():
    assert WEB.is_symlink(), 'Current Web pointer is not a symlink'
    path = WEB.resolve(strict=True)
    return {'path': path, 'index_sha256': digest(path / 'admin/index.html')}


def check_expected_old(spec, old, old_web):
    """spec.expected_old（可选）与实测前任交叉核对：防在意外的生产状态上启动发布。"""
    expected_old = spec.get('expected_old')
    if not expected_old:
        return
    assert old['jar_sha256'] == expected_old['jar_sha256'], \
        'Live B jar digest differs from spec.expected_old (unexpected production state?)'
    assert old_web['index_sha256'] == expected_old['web_index_sha256'], \
        'Live Web index differs from spec.expected_old (unexpected production state?)'


def preflight(root, expected, spec, period):
    probes = validate_artifacts(root, expected, spec)
    old = live_predecessor()
    old_web = live_web_predecessor()
    check_expected_old(spec, old, old_web)
    jar = root / 'platform.jar'
    old_migrations = migration_inventory(old['jar'])
    assert old_migrations == migration_inventory(jar), 'Packaged migration differs from live B'
    assert schema_signature() == spec['flyway_signature'], \
        'Production migration history differs from spec (flyway_signature)'
    protected = protected_processes()
    assert all(process > 1 for process in protected.values()), 'Protected unit inactive before rollout'
    record = {
        'active_jar': str(old['jar']), 'pid': old['pid'], 'jar_sha256': old['jar_sha256'],
        'web': web_health(old_web['path'], old_web['index_sha256'], spec=spec), 'health': api_health(period),
        'migration_resources': len(old_migrations), 'flyway_signature': spec['flyway_signature'],
        'protected_pids': protected, 'candidate_web_probes': probes
    }
    return record


def recover(root, spec, period, dropin, before):
    outcomes = {}
    old_jar = Path(before['active_jar'])
    old_web = Path(before['web']['path'])
    old_web_index = before['web']['index_sha256']
    new_web = root / 'web'
    try:
        active_web = WEB.resolve(strict=False)
        assert WEB.is_symlink() and active_web in (new_web, old_web), 'Unexpected live Web target; rollback refused'
        if active_web == new_web:
            switch_web(old_web)
        outcomes['web'] = web_health(old_web, old_web_index, spec=spec)
    except Exception as error:
        outcomes['web_error'] = type(error).__name__
    try:
        if dropin.exists():
            dropin.unlink()
            restart()
        outcomes['pid'], outcomes['health'] = wait_ready(old_jar, period)
        outcomes['active_jar'] = str(old_jar)
    except Exception as error:
        outcomes['api_error'] = type(error).__name__
    try:
        outcomes['flyway_signature'] = schema_signature()
        assert outcomes['flyway_signature'] == spec['flyway_signature'], 'Migration state changed'
        outcomes['protected_pids'] = protected_processes()
        assert outcomes['protected_pids'] == before['protected_pids'], 'Protected unit changed'
    except Exception as error:
        outcomes['verification_error'] = type(error).__name__
    return outcomes


def new_bridge(jar, period):
    # The controller copies this module from the reviewed installation. Never load ZIP code.
    sys.path.insert(0, str(Path(__file__).resolve().parent))
    from bridge import Bridge
    return Bridge(jar, period)


def deploy(root, expected, spec, period, preview):
    before = preflight(root, expected, spec, period)
    if preview:
        return write_receipt(root, 'preflight.json', before)
    jar = root / 'platform.jar'
    dropin, definition = api_candidate_dropin(root, Path(before['active_jar']), spec)
    new_web, retained = stage_web(root, Path(before['web']['path']))
    installed = False
    handover = new_bridge(jar, period)
    serving = False
    returning = False
    try:
        handover.open()
        serving = True
        descriptor = os.open(dropin, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        installed = True
        with os.fdopen(descriptor, 'w') as output:
            output.write(definition)
            output.flush()
            os.fsync(output.fileno())
        restart()
        process, _ = wait_ready(jar, period)
        assert schema_signature() == spec['flyway_signature'], 'Unexpected Flyway history after activation'
        assert protected_processes() == before['protected_pids'], 'Protected services changed during activation'
        switch_web(new_web)
        web = web_health(new_web, expected['web_index_sha256'], before['candidate_web_probes'], spec=spec)
        assert protected_processes() == before['protected_pids'], 'Protected services changed after Web switch'
        assert active_api() == (process, jar), 'Unexpected active API after Web switch'
        # Once the proxy can point at the new primary, do not restart it on a
        # cleanup/receipt error. Preserve both generations for reconciliation.
        returning = True
        handover.close()
        assert active_api() == (process, jar), 'Primary changed during handover'
        health = api_health(period)
        return write_receipt(root, 'deployment.json', {
            'handover': handover.events,
            **({'main_merge_commit': expected['main_merge_commit']} if 'main_merge_commit' in expected else {}),
            'source': expected['commit'], 'source_tree': expected['tree'], 'web_source_tree': expected['web_source_tree'],
            'previous_jar': before['active_jar'], 'previous_web': before['web'], 'previous_pid': before['pid'],
            'active_jar': str(jar), 'jar_sha256': expected['jar_sha256'], 'pid': process,
            'systemd_dropin': str(dropin), 'health': health, 'web': web, 'web_sha256': expected['web_sha256'],
            'retained_assets': retained, 'protected_pids': before['protected_pids'],
            'jvm_args': spec.get('jvm_args', []),
            'flyway_signature': spec['flyway_signature'], 'migration_resources': before['migration_resources'],
            'at': datetime.now(timezone.utc).isoformat()
        })
    except BaseException as failure:
        rollback = {'manual_reconciliation_required': True} if returning else {}
        if serving and not returning:
            try:
                if installed:
                    rollback = recover(root, spec, period, dropin, before)
                if 'api_error' not in rollback:
                    handover.close()
            except Exception as error:
                rollback['error'] = type(error).__name__
        write_receipt(root, 'deployment-failed.json',
                      {'error': type(failure).__name__, 'rollback': rollback, 'at': datetime.now(timezone.utc).isoformat()})
        return 1


def rollback(root, spec, period):
    deployed = json.loads((root / 'deployment.json').read_text())
    dropin = Path(deployed['systemd_dropin'])
    assert dropin.parent == DROPIN_DIR and dropin.name.endswith('-' + root.name + '.conf'), 'Unexpected drop-in'
    _, jar = active_api()
    assert jar in (root / 'platform.jar', Path(deployed['previous_jar'])), 'Another B rollout is currently active'
    # Deployment receipts describe both the live candidate and its predecessor.
    # Recovery expects the predecessor in the same shape as the preflight record.
    before = {
        'active_jar': deployed['previous_jar'],
        'web': deployed['previous_web'],
        'protected_pids': deployed['protected_pids'],
    }
    previous_web = Path(before['web']['path'])
    assert WEB.is_symlink() and WEB.resolve(strict=False) in (root / 'web', previous_web), \
        'Another Web rollout is currently active'
    # Older receipts predate standby support. For a new release its own known
    # candidate can keep serving requests while its predecessor is restored.
    handover = new_bridge(root / 'platform.jar', period) if 'handover' in deployed and dropin.exists() else None
    if handover:
        handover.open()
    outcome = recover(root, spec, period, dropin, before)
    if handover and 'api_error' not in outcome:
        handover.close()
        assert active_api() == (outcome['pid'], Path(before['active_jar'])), 'Primary changed during rollback'
        outcome['health'] = api_health(period)
    write_receipt(root, 'rollback.json', outcome)
    return int(any(name.endswith('error') for name in outcome))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('action', choices=('validate', 'preflight', 'deploy', 'rollback'))
    parser.add_argument('--spec', default=SPEC_FILE, help='发布规格文件（默认：当前目录 ' + SPEC_FILE + '）')
    args = parser.parse_args()
    root = Path(__file__).resolve().parent
    expected = json.loads((root / 'manifest.json').read_text())
    spec = load_spec(root) if (root / SPEC_FILE).exists() else load_spec(Path(args.spec).resolve(strict=True).parent)
    if args.action == 'validate':
        probes = validate_artifacts(root, expected, spec)
        print(json.dumps({'validated': True, 'checked_web_assets': len(probes)}))
        return 0
    assert __debug__, 'Refusing optimized Python'
    assert root.parent == RELEASES and release_name_pattern(spec, expected['commit']).fullmatch(root.name), \
        'Unexpected release path (must match spec.release_prefix)'
    period = datetime.now(timezone.utc).strftime('%Y-%m')
    with ExitStack() as stack:
        for path in LOCKS:
            descriptor = os.open(path, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW, 0o600)
            stack.callback(os.close, descriptor)
            import fcntl  # Linux 专用；放在此处使本文件在任意平台可导入（单测）
            fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
        if args.action == 'rollback':
            return rollback(root, spec, period)
        return deploy(root, expected, spec, period, args.action == 'preflight')


if __name__ == '__main__':
    assert __debug__, 'Refusing optimized Python'
    try:
        sys.exit(main())
    except AssertionError as error:
        sys.exit(str(error) or 'Preflight assertion failed')
