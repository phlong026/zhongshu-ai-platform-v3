const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const ROOT = path.resolve(__dirname, '../miniprogram');
const TOKEN = 'zs-api-token-v1', RESUME = 'zs-api-resume-v1';
const post = (id = 11, roleCode = 'sales') => ({ postId: id, orgId: 31, orgType:'store', roleCode });
const good = data => ({ statusCode: 200, data: { code: 0, data } });
const expired = () => Date.now() - 1000;
const future = () => Date.now() + 3600000;
const issued = (suffix = 'A', expiresTime = expired()) => ({ userId: 77, accessToken: 'access-' + suffix, refreshToken: 'refresh-' + suffix, expiresTime, password: 'never-store-this-password' });
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
const tick = () => new Promise(r => setImmediate(r));

// 每次 boot 都重新加载真实模块，只共享微信 storage，模拟杀进程后冷启动。
function boot(storage = new Map(), transport = () => good([post()])) {
  const requests = [], navigated = [], cache = new Map();
  let definition;
  const wx = {
    getStorageSync: key => storage.get(key) || '', setStorageSync: (key, value) => storage.set(key, value),
    removeStorageSync: key => storage.delete(key), getAccountInfoSync: () => ({ miniProgram: { appId: 'wx-fixture' } }),
    getDeviceInfo: () => ({ platform: 'ios' }), getSystemInfoSync: () => ({ platform: 'ios' }),
    reLaunch: options => navigated.push(options.url), switchTab: options => navigated.push(options.url),
    showToast() {},
    request(options) { requests.push(options); Promise.resolve().then(() => transport(options)).then(
      result => result && result.fail ? options.fail(result.fail) : options.success(result), error => options.fail(error)); },
    uploadFile(options) { requests.push(options); Promise.resolve().then(() => transport(options)).then(
      result => options.success({ ...result, data: JSON.stringify(result.data) }), error => options.fail(error)); }
  };
  const org = { ...require('../miniprogram/utils/organization'), apiContext: p => p, navigation: p => ({ tabs: [{ url: p.roleCode === 'boss' ? '/pages/admin/index?view=home' : '/pages/business/index', native: p.roleCode !== 'boss' }] }) };
  function load(file) {
    file = path.resolve(ROOT, file); if (!path.extname(file)) file += '.js';
    if (cache.has(file)) return cache.get(file).exports;
    const module = { exports: {} }; cache.set(file, module);
    const requireLocal = id => {
      const resolved = path.resolve(path.dirname(file), id);
      if (resolved === path.join(ROOT, 'utils/access')) return { context: () => ({ loggedIn: false }) };
      if (resolved === path.join(ROOT, 'utils/organization')) return org;
      return load(resolved);
    };
    vm.runInNewContext('(function(require,module,exports){' + fs.readFileSync(file, 'utf8') + '\n})',
      { wx, console, Date, Promise, setTimeout, clearTimeout, Page: p => { definition = p; }, getCurrentPages: () => [] }, { filename: file })(requireLocal, module, module.exports);
    return module.exports;
  }
  const auth = load('api/auth.js'), http = load('api/http.js');
  function home() { load('pages/home/index.js'); return { ...definition, data: { ...definition.data }, setData(patch) { Object.assign(this.data, patch); }, getTabBar: () => null }; }
  return { auth, http, home, storage, requests, navigated };
}

test('勾选后冷启动：过期访问凭据自动刷新、复核任职并恢复老板的原岗位', async () => {
  const first = boot(); first.auth.saveLogin(issued()); first.auth.savePosts([post(), post(12, 'boss')]); first.http.saveSession({ postId: 12 });
  assert.equal(JSON.stringify([...first.storage]).includes('never-store-this-password'), false);
  const cold = boot(first.storage, o => o.url.endsWith('/refresh-token') ? good(issued('renewed', future())) : good([post(), post(12, 'boss')]));
  await cold.home().onShow();
  assert.equal(cold.http.token(), 'access-renewed');
  assert.equal(cold.auth.currentApiPost().postId, 12);
  assert.deepEqual(cold.navigated, ['/pages/admin/index?view=home']);
  const refresh = cold.requests[0]; assert.ok(refresh.url.endsWith('/system/auth/refresh-token'));
  assert.equal(refresh.data, 'refreshToken=refresh-A'); assert.equal(refresh.header.Authorization, undefined);
  assert.equal(refresh.header['content-type'], 'application/x-www-form-urlencoded');
  assert.equal(cold.requests[1].header.Authorization, 'Bearer access-renewed');
});

test('有效登录冷启动不要求密码，也不额外刷新令牌；员工直接进入业务工作台', async () => {
  const first = boot(); first.auth.saveLogin(issued('A', future()));
  const cold = boot(first.storage); await cold.home().onShow();
  assert.equal(cold.requests.length, 1); assert.ok(cold.requests[0].url.endsWith('/posts/mine'));
  assert.deepEqual(cold.navigated, ['/pages/business/index']);
});

test('未勾选：当前运行可使用和续期，冷启动不保留登录凭据', async () => {
  const env = boot(undefined, o => o.url.endsWith('/refresh-token') ? good(issued('renewed', future())) : good('ok'));
  env.auth.saveLogin(issued(), { remember: false });
  assert.equal(env.storage.has(TOKEN), false); assert.equal(env.storage.has(RESUME), false);
  assert.equal(await env.http.get('/platform/example'), 'ok'); assert.equal(env.http.token(), 'access-renewed');
  const cold = boot(env.storage); await cold.home().onShow(); assert.equal(cold.http.token(), ''); assert.equal(cold.requests.length, 0);
});

test('并发业务请求只续期一次；同用户续期保留岗位和请求守卫', async () => {
  const pending = deferred(); const env = boot(undefined, o => o.url.endsWith('/refresh-token') ? pending.promise : good('ok'));
  env.auth.saveLogin(issued()); env.http.saveSession({ postId: 11 }); const alive = env.http.sessionGuard();
  const requests = [env.http.get('/one'), env.http.get('/two'), env.http.get('/three')]; await tick();
  assert.equal(env.requests.length, 1); pending.resolve(good(issued('new', future()))); await Promise.all(requests);
  assert.equal(env.requests.filter(o => o.url.endsWith('/refresh-token')).length, 1);
  assert.equal(env.http.currentPostId(), 11); assert.equal(alive(), true);
});

for (const statusCode of [200, 401]) test('服务器认证过期 ' + statusCode + '：自动续期并只重试一次', async () => {
  let business = 0; const env = boot(undefined, o => o.url.endsWith('/refresh-token') ? good(issued('new', future())) : ++business === 1 ? { statusCode, data: { code: 401 } } : good('ok'));
  env.auth.saveLogin(issued('A', future())); assert.equal(await env.http.get('/protected'), 'ok');
  assert.equal(env.requests.length, 3); assert.equal(env.navigated.length, 0);
});

test('续期后的迟到旧 401 使用新令牌重试，不再重复续期', async () => {
  const late = deferred(); let calls = 0;
  const env = boot(undefined, o => o.url.endsWith('/refresh-token') ? good(issued('new', future())) : ++calls === 1 ? late.promise : calls === 2 ? { statusCode: 401 } : good('ok'));
  env.auth.saveLogin(issued('A', future())); const a = env.http.get('/slow'); const b = env.http.get('/fast');
  await b; late.resolve({ statusCode: 200, data: { code: 401 } }); await a;
  assert.equal(env.requests.filter(o => o.url.endsWith('/refresh-token')).length, 1);
});

test('30 天凭据失效或被吊销：清理持久会话并引导重新登录', async () => {
  const env = boot(undefined, () => ({ statusCode: 200, data: { code: 400, msg: '无效的刷新令牌' } }));
  env.auth.saveLogin(issued()); const results = await Promise.allSettled([env.http.get('/one'), env.http.get('/two')]);
  assert.ok(results.every(r => r.status === 'rejected' && r.reason.code === 401));
  assert.equal(env.storage.has(TOKEN), false); assert.equal(env.storage.has(RESUME), false); assert.equal(env.navigated.length, 1);
});

for (const failure of [{ fail: { errMsg: 'offline' } }, { statusCode: 503, data: { code: 503 } }]) test('网络或服务暂时不可用时保留记住的会话，稍后可恢复', async () => {
  let broken = true; const env = boot(undefined, o => broken ? failure : o.url.endsWith('/refresh-token') ? good(issued('new', future())) : good('ok'));
  env.auth.saveLogin(issued()); await assert.rejects(env.http.get('/protected'));
  assert.equal(env.http.token(), 'access-A'); assert.ok(env.storage.has(RESUME)); assert.equal(env.navigated.length, 0);
  broken = false; assert.equal(await env.http.get('/protected'), 'ok');
});

for (const [statusCode, code] of [[503, 503], [200, 503], [503, 401]]) test('续期暂不可用：显示完整诊断编号，点击重试恢复原账号 ' + statusCode + '/' + code, async () => {
  const requestId = 'a1B2.c3-D4_X-more'.padEnd(64, 'x');
  let down = true;
  const env = boot(undefined, request => down
    ? { statusCode, header: { 'X-ReQuEsT-Id': requestId }, data: { code, msg: '不向用户暴露网关原文' } }
    : request.url.endsWith('/refresh-token') ? good(issued('new', future())) : good([post()]));
  env.auth.saveLogin(issued());
  const page = env.home();
  const pending = page.onShow();
  await assert.rejects(env.auth.restoreSession(), error => {
    assert.equal(error.requestId, requestId);
    assert.equal(error.code, code);
    assert.doesNotMatch(error.message, /网关原文/);
    return true;
  });
  await pending;
  assert.equal(page.data.resumeId, requestId);
  assert.equal(page.data.resumeFailed, true);
  assert.equal(env.requests.length, 1);
  assert.equal(env.http.token(), 'access-A');
  assert.equal(env.navigated.length, 0);
  down = false;
  await page.login();
  assert.equal(page.data.resumeId, '');
  assert.equal(env.http.token(), 'access-new');
  assert.deepEqual(env.navigated, ['/pages/business/index']);
});

test('续期断网、编号缺失或无效时仍可重试；限流和路由错误也不展示编号', async () => {
  for (const failure of [
    { fail: { errMsg: 'offline' } }, { statusCode: 503, data: { requestId: 'body-only' } },
    ...[null, undefined, '', 'not a valid ID', 'x'.repeat(65)].map(value => ({ statusCode: 503, header: { 'x-request-id': value } })),
    ...[404, 429, 600].map(statusCode => ({ statusCode, header: { 'X-Request-Id': 'not-a-server-fault' } }))
  ]) {
    const env = boot(undefined, () => failure);
    env.auth.saveLogin(issued());
    const page = env.home();
    const pending = page.onShow();
    await assert.rejects(env.auth.restoreSession(), error => {
      assert.equal(error.requestId, undefined);
      assert.doesNotMatch(error.message, /编号/);
      return true;
    });
    await pending;
    assert.equal(page.data.resumeFailed, true);
    assert.ok(!page.data.resumeId);
    assert.equal(env.http.token(), 'access-A');
    assert.ok(env.storage.has(RESUME));
    assert.equal(env.navigated.length, 0);
  }
});

test('缓存业务岗的原生 Tab：相同失败只展示一处编号，重试无编号时不残留旧值', async () => {
  const ids = ['srv-retry-00001', 'srv-retry-00002', ''];
  const env = boot(undefined, () => ({ statusCode: 503, header: { 'x-request-id': ids.shift() } }));
  env.auth.saveLogin(issued()); env.auth.savePosts([post()]); env.http.saveSession({ postId: 11 });
  const page = env.home(); page.onLoad();
  assert.equal(page.data.salesNative, true);
  const first = page.onShow();
  await Promise.all([first, page.onShow()]);
  assert.equal(env.requests.length, 1);
  assert.equal(page.data.resumeId, 'srv-retry-00001');
  await page.login();
  assert.equal(page.data.resumeId, 'srv-retry-00002');
  await page.login();
  assert.ok(!page.data.resumeId);
  assert.equal(env.requests.length, 3);
  assert.equal(env.http.token(), 'access-A');
});

test('离开页面后的续期错误不得展示上一轮编号', async () => {
  const pending = deferred(); const env = boot(undefined, () => pending.promise); env.auth.saveLogin(issued());
  const page = env.home(); const result = page.onShow(); page.onHide();
  pending.resolve({ statusCode: 503, header: { 'X-Request-Id': 'expired-page' } });
  await result; assert.ok(!page.data.resumeId);
});

test('主动退出清除访问和续登凭据，迟到续登不能恢复已退出账号', async () => {
  const pending = deferred(); const env = boot(undefined, () => pending.promise); env.auth.saveLogin(issued());
  const result = assert.rejects(env.http.get('/protected'), error => error.silent === true); await tick(); env.auth.logout();
  pending.resolve(good(issued('late', future()))); await result;
  assert.equal(env.http.token(), ''); assert.equal(env.storage.has(RESUME), false);
  const cold = boot(env.storage); await cold.home().onShow(); assert.equal(cold.requests.length, 0);
});

test('旧账号在途续登不得覆盖新账号凭据、岗位或持久化选项', async () => {
  const pending = deferred(); const env = boot(undefined, () => pending.promise); env.auth.saveLogin(issued());
  const result = assert.rejects(env.http.get('/old'), error => error.silent === true); await tick();
  env.auth.saveLogin({ ...issued('B', future()), userId: 88 }, { remember: false }); env.auth.savePosts([post(22, 'boss')]); env.http.saveSession({ postId: 22 });
  pending.resolve(good(issued('late', future()))); await result;
  assert.equal(env.http.token(), 'access-B'); assert.equal(env.auth.currentApiPost().postId, 22); assert.equal(env.storage.has(RESUME), false);
});

test('切岗期间同一凭据的服务端续期串行，旧结果作废且新岗位正常完成请求', async () => {
  const pending = deferred(); let refreshes = 0;
  const env = boot(undefined, o => o.url.endsWith('/refresh-token') ? ++refreshes === 1 ? pending.promise : good(issued('second', future())) : good('ok'));
  env.auth.saveLogin(issued()); const old = assert.rejects(env.http.get('/old'), e => e.silent === true); await tick();
  env.http.saveSession({ postId: 22 }); const next = env.http.get('/new'); await tick(); assert.equal(refreshes, 1);
  pending.resolve(good(issued('first', future()))); await old; assert.equal(await next, 'ok');
  assert.equal(refreshes, 2); assert.equal(env.http.currentPostId(), 22); assert.equal(env.http.token(), 'access-second');
});

test('不接受续登响应切换用户', async () => {
  const env = boot(undefined, () => good({ ...issued('wrong', future()), userId: 88 })); env.auth.saveLogin(issued());
  await assert.rejects(env.http.get('/protected'), e => e.code === 401); assert.equal(env.http.token(), '');
});

test('续期后仍然 401 不循环请求', async () => {
  const env = boot(undefined, o => o.url.endsWith('/refresh-token') ? good(issued('new', future())) : { statusCode: 401 });
  env.auth.saveLogin(issued('A', future())); await assert.rejects(env.http.get('/protected'), e => e.code === 401);
  assert.equal(env.requests.length, 3); assert.equal(env.http.token(), '');
});

test('独立钱包会话不续期或清除平台登录', async () => {
  const env = boot(undefined, () => ({ statusCode: 401 })); env.auth.saveLogin(issued());
  await assert.rejects(env.http.request('GET', '/wallet', null, { Authorization: 'Bearer wallet' }, { skipSessionGuard: true }), e => e.code === 401);
  assert.equal(env.requests.length, 1); assert.equal(env.http.token(), 'access-A');
});

test('头像上传在认证过期时续期并重试', async () => {
  let uploads = 0; const env = boot(undefined, o => o.url.endsWith('/refresh-token') ? good(issued('new', future())) : ++uploads === 1 ? { statusCode: 200, data: { code: 401 } } : good('https://example.test/avatar.png'));
  env.auth.saveLogin(issued('A', future())); assert.equal(await env.http.upload('/infra/file/upload', 'wxfile://fixture'), 'https://example.test/avatar.png');
  assert.equal(uploads, 2); assert.equal(env.requests.length, 3);
});

test('启动复核没有有效任职时，不能依靠旧岗位缓存进入工作台', async () => {
  const env = boot(undefined, () => good([])); env.auth.saveLogin(issued('A', future())); env.auth.savePosts([post()]);
  await env.home().onShow(); assert.equal(env.http.token(), ''); assert.equal(env.auth.apiPosts().length, 0);
  assert.deepEqual(env.navigated, ['/pages/account/index?view=login']);
});

test('启动复核期间离开首页，不抢回用户导航', async () => {
  const pending = deferred(); const env = boot(undefined, () => pending.promise); env.auth.saveLogin(issued('A', future()));
  const page = env.home(); const result = page.onShow(); page.onHide(); pending.resolve(good([post()])); await result;
  assert.equal(env.navigated.length, 0); assert.ok(env.http.token());
});

test('启动复核期间退出，不写回旧任职', async () => {
  const pending = deferred(); const env = boot(undefined, () => pending.promise); env.auth.saveLogin(issued('A', future()));
  const result = assert.rejects(env.auth.restoreSession(), e => e.silent === true); env.auth.logout(); pending.resolve(good([post()])); await result;
  assert.equal(env.auth.apiPosts().length, 0); assert.equal(env.http.token(), '');
});

test('协议、账号匹配等公开请求不携带旧令牌，不抢占或清除正在恢复的账号', async () => {
  const env = boot(undefined, () => ({ statusCode: 200, data: { code: 401 } })); env.auth.saveLogin(issued());
  await assert.rejects(env.auth.loginPolicy(), e => e.code === 401);
  assert.equal(env.requests.length, 1); assert.equal(env.requests[0].header.Authorization, undefined);
  assert.equal(env.requests[0].header['X-Post-Id'], undefined); assert.equal(env.http.token(), 'access-A');
  assert.ok(env.storage.has(RESUME)); assert.equal(env.navigated.length, 0);
});

test('后端无时区的到期时间按北京时间解析，冷启动仍可续登', async () => {
  const env = boot(undefined, o => o.url.endsWith('/refresh-token') ? good(issued('new', future())) : good('ok'));
  env.auth.saveLogin(issued('A', '2026-01-01T12:34:56'));
  assert.equal(env.storage.get(RESUME).expiresAt, Date.parse('2026-01-01T12:34:56+08:00'));
  assert.equal(await env.http.get('/protected'), 'ok'); assert.equal(env.http.token(), 'access-new');
});

// 同时核对真实 WXML，不只看编号字段：无编号并不代表已就绪。
function homeView(page) {
  const { render } = require('./role-page-runtime.cjs');
  const flat = nodes => nodes.flatMap(n => [n, ...flat(n.children || [])]);
  const nodes = flat(render(path.join(ROOT, 'pages/home/index.wxml'), page.data));
  return {
    content: nodes.some(n => n.attrs?.bindtap === 'extract'),
    retry: nodes.filter(n => n.attrs?.bindtap === 'login').length,
    text: nodes.map(n => n.text || '').join('')
  };
}
function creationHome(transport, expires = expired()) {
  const env = boot(undefined, transport);
  env.auth.saveLogin(issued('A', expires));
  env.auth.savePosts([post()]); env.http.saveSession({ postId: 11 });
  const page = env.home(); page.onLoad({});
  return { env, page };
}

test('业务岗主动打开创作页：首次任职复核完成前没有创作按钮，成功后同岗热切不再闪出骨架', async () => {
  const first = deferred(), second = deferred();
  let count = 0;
  const { page } = creationHome(() => ++count === 1 ? first.promise : second.promise, future());
  assert.equal(homeView(page).content, false, '首帧不能用岗位缓存当就绪');
  const initial = page.onShow();
  assert.equal(homeView(page).content, false);
  first.resolve(good([post()])); await initial;
  assert.equal(homeView(page).content, true);
  page.onHide();
  const hot = page.onShow();
  assert.equal(homeView(page).content, true, '同岗热切保留本人已确认内容');
  second.resolve(good([post()])); await hot;
  assert.equal(homeView(page).content, true);
  assert.equal(count, 2, '同岗也要继续复核');
});

test('缓存业务岗：503 带编号 → 点击重试等待 → 503 无编号 → 再重试恢复，不能误闪创作', async () => {
  const second = deferred(); let count = 0;
  const { env, page } = creationHome(request => {
    if (!request.url.endsWith('/refresh-token')) return good([post()]);
    count++;
    if (count === 1) return { statusCode: 503, header: { 'x-request-id': 'srv-retry-00001' } };
    return count === 2 ? second.promise : good(issued('renewed', future()));
  });
  await page.onShow();
  assert.match(homeView(page).text, /srv-retry-00001/);
  assert.equal(homeView(page).retry, 1);
  const retry = page.login();
  const pending = homeView(page);
  assert.doesNotMatch(pending.text, /srv-retry-00001|立即登录/);
  assert.equal(pending.content, false, '清旧编号不能放开创作');
  assert.equal(pending.retry, 0);
  second.resolve({ statusCode: 503, header: {} }); await retry;
  const failed = homeView(page);
  assert.equal(failed.content, false);
  assert.equal(failed.retry, 1);
  assert.doesNotMatch(failed.text, /编号|立即登录/);
  await page.login();
  assert.equal(homeView(page).content, true);
  assert.equal(homeView(page).retry, 0);
  assert.equal(env.http.token(), 'access-renewed');
});

test('业务岗首轮无编号或断网仍可重试，隐藏、退出及切换会话时抛弃迟到回执', async () => {
  for (const failure of [{ statusCode: 503 }, { fail: { errMsg: 'offline' } }]) {
    const { page } = creationHome(() => failure);
    await page.onShow();
    assert.equal(homeView(page).content, false);
    assert.equal(homeView(page).retry, 1);
    assert.doesNotMatch(homeView(page).text, /编号/);
  }
  for (const action of ['hide', 'unload', 'logout', 'switch']) {
    const pending = deferred();
    const { env, page } = creationHome(() => pending.promise);
    const result = page.onShow(); await tick();
    if (action === 'hide') page.onHide();
    if (action === 'unload') page.onUnload();
    if (action === 'logout') env.auth.logout();
    if (action === 'switch') env.auth.saveLogin({ ...issued('B', future()), userId: 99 });
    pending.resolve(good(issued('late', future()))); await result;
    assert.equal(homeView(page).content, false, action);
    assert.equal(page.__nativeReady, false);
    if (action === 'switch') assert.equal(env.http.token(), 'access-B');
    if (action === 'logout') assert.equal(env.http.token(), '');
  }
});

test('业务岗同页换店复核期间不沿用旧内容，失败后不残留原本已通过的状态', async () => {
  const pending = deferred(); let count = 0;
  const { page, env } = creationHome(() => ++count === 1 ? good([post()]) : pending.promise, future());
  await page.onShow(); assert.equal(homeView(page).content, true);
  page.onHide();
  env.auth.savePosts([{ ...post(22), orgId: 42 }]); env.http.saveSession({ postId: 22 });
  const shown = page.onShow();
  assert.equal(homeView(page).content, false);
  pending.resolve({ statusCode: 503 }); await shown;
  assert.equal(homeView(page).content, false);
  assert.equal(homeView(page).retry, 1);
});

test('同岗热切复核期间可以编辑本地输入，不发起提取也不重放；通过后一次点击正常复位', async () => {
  const pending = deferred(); const staff = { ...post(), userId: 77 }; let calls = 0;
  const { page, env } = creationHome(request => {
    if (request.url.endsWith('/posts/mine')) return ++calls === 1 ? good([staff]) : pending.promise;
    return { statusCode: 503 };
  }, future());
  await page.onShow();
  page.onHide(); const next = page.onShow(); await tick();
  page.inputLink({ detail: { value: 'https://example.invalid/clip' } });
  await page.extract();
  const sent = () => env.requests.filter(request => request.url.endsWith('/links/parse')).length;
  assert.equal(sent(), 0);
  assert.equal(page.data.extracting, false);
  pending.resolve(good([staff])); await next;
  assert.equal(sent(), 0, '用户未再点击不能自动启动提取');
  await page.extract();
  assert.equal(sent(), 1);
  assert.equal(page.data.extracting, false);
});

test('后台更换在职岗位：自动复核一次，任职持续变化时可手动重试而非无限重载', async () => {
  let count = 0;
  const { page } = creationHome(() => good([post(++count === 1 ? 12 : 13)]), future());
  await page.onShow();
  assert.equal(count, 2);
  assert.equal(homeView(page).retry, 1);
  assert.equal(homeView(page).content, false);
  await page.login();
  assert.equal(count, 3);
  assert.equal(homeView(page).content, true);
});
