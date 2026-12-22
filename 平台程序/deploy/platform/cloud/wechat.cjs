'use strict';

// Invoke only on a private, manifest-verified wechat-project directory.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const APPID = 'wxe584f6fad7b54487';
const SDK_DIR = path.join(__dirname, 'node_modules/miniprogram-ci');
const SDK_VERSION = '2.1.31';

function check(ok) {
  if (!ok) throw Error('invalid input');
}

function checkTree(dir) {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, item.name);
    if (item.isDirectory()) checkTree(file);
    else check(item.isFile() && fs.lstatSync(file).nlink === 1);
  }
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

function validate(args, env) {
  const [root, frontend, version] = args;
  check(args.length === 3 && path.isAbsolute(root) && path.resolve(root) === fs.realpathSync(root));
  check(/^[0-9a-f]{40}$/.test(frontend) && version.length <= 32 && /^[0-9]+(?:\.[0-9]+){2,3}$/.test(version));
  check(env.WX_APPID === APPID && /^(?:[1-9]|[12][0-9]|30)$/.test(env.WX_ROBOT));
  const key = env.WX_KEY_PATH;
  check(path.isAbsolute(key) && fs.realpathSync(key) === key && !key.startsWith(path.resolve(root) + path.sep));
  const info = fs.lstatSync(key);
  check(info.isFile() && info.nlink === 1 && info.size > 0 && info.size <= 16384 && (info.mode & 0o077) === 0);
  fs.accessSync(key, fs.constants.R_OK);

  const mini = path.join(root, 'miniprogram');
  check(fs.readdirSync(root).length === 2 && !fs.existsSync(path.join(mini, 'ext.json')));
  checkTree(root);
  const project = JSON.parse(fs.readFileSync(path.join(root, 'project.config.json'), 'utf8'));
  check(project.compileType === 'miniprogram' && project.appid === APPID &&
        project.miniprogramRoot === 'miniprogram/' && project.setting?.urlCheck === true);
  const app = JSON.parse(fs.readFileSync(path.join(mini, 'app.json'), 'utf8'));
  check(Array.isArray(app.pages) && app.pages.length > 0);
  checkProduction(fs.readFileSync(path.join(mini, 'config/env.js'), 'utf8'));
}

async function upload(args) {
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
    setting: { useProjectConfig: true }, onProgressUpdate() {},
  });
  check(response && typeof response === 'object' && !response.errCode && !response.errcode);
}

function run(args, env, timeout = 180000) {
  if (!env.WX_APPID || !env.WX_ROBOT || !env.WX_KEY_PATH || !fs.existsSync(env.WX_KEY_PATH)) {
    return { code: 20, receipt: { status: 'pending', reason: 'wechat_not_configured' } };
  }
  // Do not forward SDK logs, private responses, proxy variables, NODE_OPTIONS or other service secrets.
  const isolated = { ZS_UPLOAD_CHILD: '1' };
  for (const name of ['PATH', 'HOME', 'TMPDIR', 'LANG', 'WX_APPID', 'WX_ROBOT', 'WX_KEY_PATH']) {
    if (env[name]) isolated[name] = env[name];
  }
  const child = spawnSync(process.execPath, [__filename, ...args], {
    cwd: __dirname, env: isolated, stdio: ['ignore', 'ignore', 'ignore', 'pipe'],
    timeout, killSignal: 'SIGKILL', encoding: 'utf8', maxBuffer: 64,
  });
  if (child.error || child.status !== 0 || child.output?.[3] !== 'uploaded') {
    const reason = child.error?.code === 'ETIMEDOUT' ? 'upload_timeout' : 'upload_unconfirmed';
    return { code: 1, receipt: { status: 'failed', reason } };
  }
  return { code: 0, receipt: { status: 'uploaded', frontend: args[1], version: args[2], robot: Number(env.WX_ROBOT) } };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  if (process.env.ZS_UPLOAD_CHILD === '1') {
    upload(args).then(() => {
      fs.writeSync(3, 'uploaded');
      process.exit(0);
    }).catch(() => process.exit(1));
  } else {
    const result = run(args, process.env);
    process.stdout.write(JSON.stringify(result.receipt) + '\n');
    process.exitCode = result.code;
  }
}

module.exports = { run };
