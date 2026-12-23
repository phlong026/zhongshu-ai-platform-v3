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
function fakeSdk(reply) {
  const fs = require('node:fs');
  console.log('internal-package-output');
  console.error('untrusted-sdk-diagnostic');
  return {
    Project: class { constructor(options) { this.options = options; } },
    async upload({ project, robot, version, desc, setting, threads, useCOS, onProgressUpdate }) {
      const { appid, projectPath, type, privateKeyPath } = project.options;
      if (process.env.UNRELATED_SECRET || privateKeyPath !== process.env.WX_KEY_PATH) throw Error('unexpected');
      fs.writeFileSync('invoked.json', JSON.stringify({ appid, projectPath, type, robot, version, desc,
        setting, threads, useCOS, cwd: process.cwd(), tmpdir: process.env.TMPDIR }));
      return reply(onProgressUpdate);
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
  function setReply(reply) {
    fs.writeFileSync(path.join(pkg, 'index.js'), 'module.exports = (' + fakeSdk.toString() + ')(' + reply + ')');
  }
  setReply(() => ({ subPackageInfo: [
    { name: '__APP__', size: 100 }, { name: 'pages/work', size: 90 }, { name: '__FULL__', size: 190 },
  ], internal: 'untrusted-response' }));
  const work = path.join(root, 'private-home');
  fs.mkdirSync(work, { mode: 0o700 });
  const project = path.join(work, 'wechat-project');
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
  const env = { HOME: work, TMPDIR: work, WX_APPID: APPID, WX_KEY_PATH: key,
    WX_ROBOT: '1', UNRELATED_SECRET: 'not-for-the-sdk' };
  const args = [project, SHA, VERSION];
  const trace = path.join(work, 'invoked.json');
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
  return { script, project, envFile, pkg, key, config, trace, env, args, invoke, setReply };
}

test('uploads in a private working directory and reports only approved package metadata', t => {
  const f = fixture(t);
  const receipt = f.invoke(0);
  assert.deepEqual(receipt, { status: 'uploaded', frontend: SHA, version: VERSION, robot: 1,
    main_bytes: 100, total_bytes: 190, package_count: 2 });
  const recorded = JSON.parse(fs.readFileSync(f.trace));
  assert.equal(recorded.cwd, f.env.HOME);
  assert.equal(recorded.tmpdir, f.env.HOME);
  assert.equal(recorded.threads, 1);
  assert.equal(recorded.useCOS, false);
  assert.deepEqual(recorded.setting, { useProjectConfig: true });
  assert.equal(recorded.type, 'miniProgram');
  assert.equal(recorded.projectPath, f.project);
  assert.equal(recorded.appid, APPID);
  assert.equal(recorded.robot, 1);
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
  for (const robot of ['0', '2', '31', '2.1', '02', '1e1']) f.invoke(1, { WX_ROBOT: robot });
  f.invoke(1, { WX_APPID: 'wrong' });
  f.invoke(1, {}, ['.', SHA, VERSION]);
  f.invoke(1, {}, [f.project, 'main', VERSION]);
  f.invoke(1, {}, [f.project, SHA, '1.2.3\n']);
  fs.writeFileSync(f.config, JSON.stringify({ ...JSON.parse(fs.readFileSync(f.config)), appid: 'wrong' }));
  f.invoke(1);
  assert.ok(!fs.existsSync(f.trace));
});

test('rejects unsafe SDK work directories before loading the SDK', t => {
  const f = fixture(t);
  f.invoke(1, { HOME: '' });
  f.invoke(1, { HOME: f.project });
  f.invoke(1, { TMPDIR: f.project });
  fs.chmodSync(f.env.HOME, 0o755);
  f.invoke(1);
  assert.ok(!fs.existsSync(f.trace));
});

test('rejects build hooks, custom compilers and package entry points before calling the SDK', t => {
  const f = fixture(t);
  const config = JSON.parse(fs.readFileSync(f.config));
  for (const changes of [
    { scripts: { beforeUpload: 'node script.js' } }, { hooks: {} }, { pluginRoot: '../' },
    { setting: { urlCheck: true, useCompilerPlugins: ['sass'] } },
    { setting: { urlCheck: true, localPlugins: true } },
    { setting: { urlCheck: true, babelSetting: { outputPath: '../' } } },
    { setting: { urlCheck: true, packNpmRelationList: [{ packageJsonPath: '../' }] } },
  ]) {
    fs.writeFileSync(f.config, JSON.stringify({ ...config, ...changes }));
    f.invoke(1);
  }
  fs.writeFileSync(f.config, JSON.stringify(config));
  for (const name of ['package.json', '.babelrc', 'babel.config.js', 'postcss.config.cjs', 'node_modules']) {
    const file = path.join(f.project, 'miniprogram', name);
    fs.writeFileSync(file, '{}');
    f.invoke(1);
    fs.unlinkSync(file);
  }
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

test('a missing, malformed or negative package receipt is never confirmed', t => {
  const f = fixture(t);
  const main = { name: '__APP__', size: 100 };
  const full = { name: '__FULL__', size: 150 };
  for (const response of [
    {}, { subPackageInfo: [] }, { subPackageInfo: [main] }, { subPackageInfo: [full] },
    { subPackageInfo: [main, full, main] }, { subPackageInfo: [main, full, null] },
    { subPackageInfo: [main, { ...full, size: 50 }] },
    { subPackageInfo: [main, { ...full, size: '150' }] },
    { subPackageInfo: [{ ...main, size: 0 }, full] },
    { subPackageInfo: [{ ...main, size: -1 }, full] },
    { subPackageInfo: [main, full, { name: 'other', size: 0.25 }] },
    { errcode: 1, subPackageInfo: [main, full] }, { errCode: 1, subPackageInfo: [main, full] },
  ]) {
    f.setReply('() => (' + JSON.stringify(response) + ')');
    assert.deepEqual(f.invoke(1), { status: 'failed', reason: 'upload_unconfirmed' });
  }
});

test('SDK error, unconfirmed exit and version drift cannot be recorded as success', t => {
  const f = fixture(t);
  for (const reply of [() => undefined, () => process.exit(0), () => { throw Error('UNTRUSTED_ERROR'); }]) {
    f.setReply(reply);
    assert.equal(f.invoke(1).status, 'failed');
  }
  fs.unlinkSync(f.trace);
  fs.writeFileSync(path.join(f.pkg, 'package.json'), '{"version":"0.0.0"}');
  f.invoke(1);
  assert.ok(!fs.existsSync(f.trace));
});

test('a nonresponsive SDK is stopped and no successful receipt is issued', t => {
  const f = fixture(t);
  f.setReply(() => new Promise(resolve => setTimeout(resolve, 20000)));
  const result = require(f.script).run(f.args, f.env, 750);
  assert.equal(result.code, 1);
  assert.equal(result.receipt.reason, 'upload_timeout');
  assert.ok(fs.existsSync(f.trace));
});

test('only a root-owned systemd credential may carry the dynamic user ACL mask', () => {
  const { privateMode } = require('./wechat.cjs');
  const key = '/run/credentials/run-abc.service/wechat';
  const info = { uid: 0, gid: 0, mode: 0o100440 };
  assert.equal(privateMode(key, info), true);
  assert.equal(privateMode('/tmp/any.key', info), false);
  assert.equal(privateMode('/run/credentials/run-abc.service/other', info), false);
  for (const change of [{ mode: 0o644 }, { mode: 0o460 }, { uid: 99 }, { gid: 67 }]) {
    assert.equal(privateMode(key, { ...info, ...change }), false);
  }
});

test('record only the upload stage and durations when a direct transfer stalls', t => {
  const f = fixture(t);
  f.setReply(progress => {
    progress({ message: 'untrusted-diagnostic', status: 'doing' });
    progress({ message: 'upload', status: 'doing', id: 'UNTRUSTED' });
    return new Promise(resolve => setTimeout(resolve, 20000));
  });
  const tool = require(f.script);
  assert.equal(tool.UPLOAD_LIMIT_MS, 600000);
  const result = tool.run(f.args, f.env, 900);
  assert.equal(result.receipt.reason, 'upload_timeout');
  assert.equal(result.receipt.stage, 'transfer');
  assert.ok(Number.isSafeInteger(result.receipt.compile_ms));
  assert.ok(result.receipt.elapsed_ms >= result.receipt.compile_ms);
  assert.doesNotMatch(JSON.stringify(result), /UNTRUSTED|untrusted/);
});

test('a completed transfer still requires validated package sizes', t => {
  const f = fixture(t);
  f.setReply(progress => {
    progress({ message: '上传', status: 'doing' });
    progress({ message: '上传', status: 'done' });
    return {};
  });
  const receipt = f.invoke(1);
  assert.equal(receipt.stage, 'receipt');
  assert.equal(receipt.status, 'failed');
  assert.equal(receipt.reason, 'upload_unconfirmed');
});
