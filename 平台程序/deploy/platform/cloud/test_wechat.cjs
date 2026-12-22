'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { test } = require('node:test');

const APPID = 'wxe584f6fad7b54487';
const SHA = 'b'.repeat(40);
const VERSION = '1.0.20261222.215847';
const BASE = 'https://platform.zszhj.com/admin-api';
const ENV = `/* approved configuration */
module.exports = {
  // The native client points to the production platform.
  API_BASE: '${BASE}',
  ADMIN_WEB_BASE: 'https://platform.zszhj.com/admin',
  FR_HOST: '',
  STATIC_ASSET_BASE: 'https://example.invalid/',
};`;

// Always install a fake SDK beside the copied uploader. No network, real App key or actual CI module.
function fakeSdk() {
  const fs = require('node:fs');
  console.log('internal-package-output');
  console.error('untrusted-sdk-diagnostic');
  return {
    Project: class { constructor(options) { this.options = options; } },
    async upload({ project, robot, version, desc, setting }) {
      const { appid, projectPath, type, privateKeyPath } = project.options;
      if (process.env.UNRELATED_SECRET || privateKeyPath !== process.env.WX_KEY_PATH) throw Error('unexpected');
      fs.writeFileSync('invoked.json', JSON.stringify({ appid, projectPath, type, robot, version, desc, setting }));
      if (robot === 26) return undefined;
      if (robot === 27) return { errCode: 1, errMsg: 'untrusted-response' };
      if (robot === 28) process.exit(0);
      if (robot === 29) throw Error('UNTRUSTED_ERROR ' + privateKeyPath);
      if (robot === 30) await new Promise(resolve => setTimeout(resolve, 20000));
      return { subPackageInfo: [{ name: '__APP__', size: 100 }], internal: 'untrusted-response' };
    },
  };
}

function fixture(t) {
  const root = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'test-cloud-upload-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const script = path.join(root, 'wechat.cjs');
  fs.copyFileSync(path.join(__dirname, 'wechat.cjs'), script);
  const pkg = path.join(root, 'node_modules/miniprogram-ci');
  fs.mkdirSync(pkg, { recursive: true });
  fs.writeFileSync(path.join(pkg, 'package.json'), JSON.stringify({ version: '2.1.31' }));
  fs.writeFileSync(path.join(pkg, 'index.js'), 'module.exports = (' + fakeSdk.toString() + ')()');
  const project = path.join(root, 'wechat-project');
  const envFile = path.join(project, 'miniprogram/config/env.js');
  fs.mkdirSync(path.dirname(envFile), { recursive: true });
  fs.writeFileSync(envFile, ENV);
  fs.writeFileSync(path.join(project, 'miniprogram/app.json'), JSON.stringify({ pages: ['pages/home'] }));
  const config = path.join(project, 'project.config.json');
  fs.writeFileSync(config, JSON.stringify({
    appid: APPID, miniprogramRoot: 'miniprogram/', compileType: 'miniprogram', setting: { urlCheck: true }
  }));
  const key = path.join(root, 'fake-credential');
  fs.writeFileSync(key, 'test-placeholder-no-real-secret', { mode: 0o400 });
  const env = { WX_APPID: APPID, WX_KEY_PATH: key, WX_ROBOT: '2', UNRELATED_SECRET: 'not-for-the-sdk' };
  const args = [project, SHA, VERSION];
  const trace = path.join(root, 'invoked.json');
  function invoke(code, changes = {}, customArgs = args) {
    const result = spawnSync(process.execPath, [script, ...customArgs], {
      env: { ...env, ...changes }, encoding: 'utf8', timeout: 5000,
    });
    assert.equal(result.status, code, result.stderr + result.stdout);
    assert.equal(result.stderr, '');
    for (const value of [key, APPID, 'UNTRUSTED', 'internal-package', 'untrusted-', 'test-placeholder']) {
      assert.ok(!result.stdout.includes(value), 'leaked a private detail');
    }
    return JSON.parse(result.stdout);
  }
  return { script, project, envFile, pkg, key, config, trace, env, args, invoke };
}

test('uploads with the pinned project settings and robot, reporting only upload status', t => {
  const f = fixture(t);
  const receipt = f.invoke(0);
  assert.deepEqual(receipt, { status: 'uploaded', frontend: SHA, version: VERSION, robot: 2 });
  const recorded = JSON.parse(fs.readFileSync(f.trace));
  assert.deepEqual(recorded.setting, { useProjectConfig: true });
  assert.equal(recorded.type, 'miniProgram');
  assert.equal(recorded.projectPath, f.project);
  assert.equal(recorded.appid, APPID);
  assert.equal(recorded.robot, 2);
  assert.equal(recorded.version, VERSION);
  assert.ok(recorded.desc.includes(SHA.slice(0, 8)));
});

test('missing systemd credential or robot returns 20 and never invokes the SDK', t => {
  const f = fixture(t);
  for (const field of Object.keys(f.env).filter(key => key.startsWith('WX_'))) {
    assert.equal(f.invoke(20, { [field]: '' }).status, 'pending');
  }
  fs.unlinkSync(f.key);
  assert.equal(f.invoke(20).status, 'pending');
  assert.ok(!fs.existsSync(f.trace));
});

test('rejects malformed commit, version, project root, robot or mismatched AppID', t => {
  const f = fixture(t);
  for (const robot of ['0', '31', '2.1', '02', '1e1']) f.invoke(1, { WX_ROBOT: robot });
  f.invoke(1, { WX_APPID: 'wrong' });
  f.invoke(1, {}, ['.', SHA, VERSION]);
  f.invoke(1, {}, [f.project, 'main', VERSION]);
  f.invoke(1, {}, [f.project, SHA, '1.2.3\n']);
  fs.writeFileSync(f.config, JSON.stringify({ ...JSON.parse(fs.readFileSync(f.config)), appid: 'wrong' }));
  f.invoke(1);
  assert.ok(!fs.existsSync(f.trace));
});

test('rejects wrong or executable environment overrides without loading application source', t => {
  const f = fixture(t);
  for (const env of [
    ENV.replace(BASE, 'https://test.invalid/'),
    ENV.replace('/admin\',', '/another\','),
    ENV + "\nmodule.exports.API_BASE = 'https://test.invalid/';",
    ENV.replace('API_BASE:', "API_BASE: 'https://test.invalid/',\nAPI_BASE:"),
    ENV + '\nrequire("node:fs").writeFileSync(' + JSON.stringify(f.trace) + ', "ran");',
  ]) {
    fs.writeFileSync(f.envFile, env);
    f.invoke(1);
  }
  assert.ok(!fs.existsSync(f.trace));
});

test('rejects private config, extension accounts, project symlinks and exposed key files', t => {
  const f = fixture(t);
  for (const name of ['project.private.config.json', 'miniprogram/ext.json']) {
    const candidate = path.join(f.project, name);
    fs.writeFileSync(candidate, '{}');
    f.invoke(1);
    fs.unlinkSync(candidate);
  }
  const linked = path.join(f.project, 'miniprogram/linked');
  fs.symlinkSync(f.key, linked);
  f.invoke(1);
  fs.unlinkSync(linked);
  fs.symlinkSync(f.key, f.key + '.link');
  f.invoke(1, { WX_KEY_PATH: f.key + '.link' });
  fs.chmodSync(f.key, 0o644);
  f.invoke(1);
  assert.ok(!fs.existsSync(f.trace));
});

test('SDK error, unconfirmed exit and version drift cannot be recorded as success', t => {
  const f = fixture(t);
  for (const robot of ['26', '27', '28', '29']) assert.equal(f.invoke(1, { WX_ROBOT: robot }).status, 'failed');
  fs.unlinkSync(f.trace);
  fs.writeFileSync(path.join(f.pkg, 'package.json'), '{"version":"0.0.0"}');
  f.invoke(1);
  assert.ok(!fs.existsSync(f.trace));
});

test('a nonresponsive SDK is stopped and no successful receipt is issued', t => {
  const f = fixture(t);
  const result = require(f.script).run(f.args, { ...f.env, WX_ROBOT: '30' }, 750);
  assert.equal(result.code, 1);
  assert.equal(result.receipt.reason, 'upload_timeout');
  assert.ok(fs.existsSync(f.trace));
});
