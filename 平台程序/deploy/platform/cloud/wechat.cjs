'use strict';

// Invoke only on a private, manifest-verified wechat-project directory.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const APPID = 'wxe584f6fad7b54487';
const SDK_DIR = path.join(__dirname, 'node_modules/miniprogram-ci');
const SDK_VERSION = '2.1.31';
const UPLOAD_LIMIT_MS = 600000;
const PROJECT_FIELDS = new Set(['appid', 'compileType', 'miniprogramRoot', 'projectname', 'description',
  'libVersion', 'setting', 'packOptions', 'watchOptions', 'condition', 'simulatorPluginLibVersion', 'editorSetting']);
const BUILD_FLAGS = new Set(['urlCheck', 'es6', 'postcss', 'minified', 'minifyWXSS', 'minifyWXML', 'enhance',
  'compileWorklet', 'uglifyFileName', 'uploadWithSourceMap', 'disableUseStrict', 'condition',
  'ignoreUploadUnusedFiles', 'ignoreDevUnusedFiles']);

function check(ok) {
  if (!ok) throw Error('invalid input');
}

function checkTree(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = item.name.toLowerCase();
    check(!name.startsWith('.') && !name.startsWith('babel.config.') && !name.startsWith('postcss.config.') &&
          name !== 'package.json' && name !== 'node_modules');
    const file = path.join(dir, item.name);
    if (item.isDirectory()) checkTree(file);
    else check(item.isFile() && fs.lstatSync(file).nlink === 1);
  }
}

function emptyList(value) {
  return Array.isArray(value) && value.length === 0;
}

function checkBuildConfig(project) {
  // This native project uses only the built-in compiler. No hooks, npm builds or injected plugins.
  check(Object.keys(project).every(key => PROJECT_FIELDS.has(key)));
  const { useCompilerPlugins = false, localPlugins = false, packNpmManually = false,
    packNpmRelationList = [], babelSetting = {}, ...flags } = project.setting;
  check(useCompilerPlugins === false && localPlugins === false && packNpmManually === false);
  check(emptyList(packNpmRelationList) && emptyList(project.packOptions?.include ?? []));
  check(Object.entries(flags).every(([key, value]) => BUILD_FLAGS.has(key) && typeof value === 'boolean'));
  check(Object.entries(babelSetting).every(([key, value]) =>
    key === 'outputPath' ? value === '' : ['ignore', 'disablePlugins'].includes(key) && emptyList(value)));
}

function checkProduction(source) {
  // Recognize only the current static env.js syntax. Never execute code from the package.
  let code = source.trim();
  if (code.startsWith('/*')) {
    const end = code.indexOf('*/');
    check(end >= 2);
    code = code.slice(end + 2);
  }
  const lines = code.split(/[\r\n\u2028\u2029]/u).map(line => line.trim())
    .filter(line => line && !line.startsWith('//'));
  check(lines.shift() === 'module.exports = {' && lines.pop() === '};');
  const fields = new Map();
  for (const line of lines) {
    const match = /^([A-Z_]+): '([^'\\]*)',$/.exec(line);
    check(match && !fields.has(match[1]));
    fields.set(match[1], match[2]);
  }
  check(fields.get('API_BASE') === 'https://platform.zszhj.com/admin-api');
  check(fields.get('ADMIN_WEB_BASE') === 'https://platform.zszhj.com/admin');
}

function privateMode(key, info) {
  if ((info.mode & 0o077) === 0) return true;
  // systemd may grant DynamicUser read access with an ACL. Its mask is reflected in group bits.
  return info.uid === 0 && info.gid === 0 && (info.mode & 0o777) === 0o440 &&
    path.dirname(path.dirname(key)) === '/run/credentials' && path.dirname(key).endsWith('.service') &&
    path.basename(key) === 'wechat';
}

function validate(args, env) {
  const [root, frontend, version] = args;
  check(args.length === 3 && path.isAbsolute(root) && path.resolve(root) === fs.realpathSync(root));
  check(/^[0-9a-f]{40}$/.test(frontend) && version.length <= 32 && /^[0-9]+(?:\.[0-9]+){2,3}$/.test(version));
  check(env.WX_APPID === APPID && env.WX_ROBOT === '1');
  check(env.HOME === path.dirname(root) && env.TMPDIR === env.HOME && process.cwd() === env.HOME);
  check((fs.statSync(env.HOME).mode & 0o077) === 0);
  const key = env.WX_KEY_PATH;
  check(path.isAbsolute(key) && fs.realpathSync(key) === key && !key.startsWith(path.resolve(root) + path.sep));
  const info = fs.lstatSync(key);
  check(info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= 16384 && privateMode(key, info));
  fs.accessSync(key, fs.constants.R_OK);

  const mini = path.join(root, 'miniprogram');
  check(fs.readdirSync(root).length === 2 && !fs.existsSync(path.join(mini, 'ext.json')));
  checkTree(root);
  const project = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
  check(project.compileType === 'miniprogram' && project.appid === APPID &&
        project.miniprogramRoot === 'miniprogram/' && project.setting?.urlCheck === true);
  checkBuildConfig(project);
  const app = JSON.parse(fs.readFileSync(path.join(mini, 'app.json'), 'utf8'));
  check(Array.isArray(app.pages) && app.pages.length > 0);
  checkProduction(fs.readFileSync(path.join(mini, 'config/env.js'), 'utf8'));
}

function positiveInteger(value) {
  return Number.isSafeInteger(value) && value > 0;
}

function packageSizes(response) {
  check(Array.isArray(response?.subPackageInfo) && !response.errCode && !response.errcode);
  const sizes = new Map();
  for (const { name, size } of response.subPackageInfo) {
    check(typeof name === 'string' && name.trim() && !sizes.has(name) && positiveInteger(size));
    sizes.set(name, size);
  }
  const main = sizes.get('__APP__');
  const total = sizes.get('__FULL__');
  check(main && total && total >= main);
  // __FULL__ summarizes all packages. Do not double-count it as an extra package.
  return [main, total, sizes.size - 1];
}

async function upload(args, onProgressUpdate) {
  validate(args, process.env);
  const [projectPath, frontend, version] = args;
  check(JSON.parse(fs.readFileSync(path.join(SDK_DIR, 'package.json'), 'utf8')).version === SDK_VERSION);
  const ci = require(SDK_DIR);
  const project = new ci.Project({
    appid: APPID, type: 'miniProgram', projectPath,
    privateKeyPath: process.env.WX_KEY_PATH, ignores: ['node_modules/**/*'],
  });
  const response = await ci.upload({
    project, version, robot: Number(process.env.WX_ROBOT), desc: 'V3 main ' + frontend.slice(0, 12),
    // Keep this a single direct transfer. The SDK otherwise changes transport above 5 MiB.
    setting: { useProjectConfig: true }, threads: 1, useCOS: false, onProgressUpdate,
  });
  return packageSizes(response);
}

function run(args, env, timeout = UPLOAD_LIMIT_MS) {
  if (!env.WX_APPID || !env.WX_ROBOT || !env.WX_KEY_PATH || !fs.existsSync(env.WX_KEY_PATH)) {
    return { code: 20, receipt: { status: 'pending', reason: 'wechat_not_configured' } };
  }
  // Do not forward SDK logs, private responses, proxy variables, NODE_OPTIONS or other service secrets.
  const isolated = { ZS_UPLOAD_CHILD: '1' };
  for (const name of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'WX_APPID', 'WX_ROBOT', 'WX_KEY_PATH']) {
    if (env[name]) isolated[name] = env[name];
  }
  // The SDK creates a compiler cache relative to cwd. Its installation remains read-only.
  const started = Date.now();
  const child = spawnSync(process.execPath, [__filename, ...args], {
    cwd: env.HOME, env: isolated, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 160,
  });
  const events = (child.output?.[3] || '').split('\n');
  const [status, ...values] = events.pop().split(' ');
  const timings = {};
  const first = Number(events[0]);
  if (Number.isSafeInteger(first) && first >= 0 && first <= timeout) {
    timings.stage = events[1] === 'done' ? 'receipt' : 'transfer';
    timings.compile_ms = first;
    timings.elapsed_ms = Date.now() - started;
  }
  const [main_bytes, total_bytes, package_count] = values.map(Number);
  if (child.error || child.status !== 0 || status !== 'uploaded' || values.length !== 3 ||
      ![main_bytes, total_bytes, package_count].every(positiveInteger) || total_bytes < main_bytes) {
    const reason = child.error?.code === 'ETIMEDOUT' ? 'upload_timeout' : 'upload_unconfirmed';
    return { code: 1, receipt: { status: 'failed', reason, ...timings } };
  }
  return { code: 0, receipt: { status: 'uploaded', frontend: args[1], version: args[2], robot: 1,
    main_bytes, total_bytes, package_count, ...timings } };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (process.env.ZS_UPLOAD_CHILD === '1') {
    const start = Date.now();
    let sending = false;
    function progress(item) {
      if (!['upload', '上传'].includes(item?.message)) return;
      if (item.status === 'doing' && !sending) {
        sending = true;
        fs.writeSync(3, (Date.now() - start) + '\n');
      } else if (item.status === 'done' && sending) {
        fs.writeSync(3, 'done\n');
      }
    }
    upload(args, progress).then(sizes => {
      fs.writeSync(3, 'uploaded ' + sizes.join(' '));
      process.exit(0);
    }).catch(() => process.exit(1));
  } else {
    const result = run(args, process.env);
    process.stdout.write(JSON.stringify(result.receipt) + '\n');
    process.exitCode = result.code;
  }
}

module.exports = { run, privateMode, UPLOAD_LIMIT_MS };
