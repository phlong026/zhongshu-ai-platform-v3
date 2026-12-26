// 启动与切页体验的回归保护：冷启动骨架、按岗位预下载分包、底栏两态图常驻、头部首帧高度、会话键读取合并。
// 这些是 Node 侧的结构与行为断言，不能替代真机上的观感验收。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('path');
const vm = require('node:vm');
const { createRequire } = require('node:module');
const ROOT = path.resolve(__dirname, '..');
const MINI = path.join(ROOT, 'miniprogram');
const read = file => fs.readFileSync(path.join(MINI, file), 'utf8');
const fresh = file => { const id = require.resolve(path.join(MINI, file)); delete require.cache[id]; return require(id); };
const post = (roleCode, postId = 31) => ({ postId, userId: 9, orgId: 5, roleCode, orgType: roleCode === 'hq-admin' ? 'headquarters' : 'store' });
const { connect, render } = require('./role-page-runtime.cjs');
const flat = nodes => nodes.flatMap(node => [node, ...flat(node.children || [])]);
const images = nodes => flat(nodes).filter(node => node.tag === 'image').map(node => ({ src: node.attrs.src, on: String(node.attrs.class || '').split(/\s+/).includes('is-on') }));
const text = nodes => flat(nodes).filter(node => node.tag === '#text').map(node => node.text).join('');

// ---------- 分包预下载 ----------
test('runtime-18: 分包异步失败可在下一次显示时重试，不自动连发', t => {
  const Preload = fresh('utils/subpackage-preload.js');
  const requests = [];
  const saved = global.wx;
  t.after(() => { global.wx = saved; });
  global.wx = {loadSubpackage(options) { requests.push(options); }};
  Preload.preload(['pages/build']);
  assert.equal(requests.length, 1);
  requests[0].fail?.({errMsg:'offline'});
  assert.equal(requests.length, 1);
  Preload.preload(['pages/build']);
  assert.equal(requests.length, 2);
  requests[0].fail?.({errMsg:'stale'});
  Preload.preload(['pages/build']);
  assert.equal(requests.length, 2, '旧请求不能清掉新一轮占位');
});

test('runtime-18: 只求值当前业务 Tab 对应的实现', () => {
  for (const kind of ['creation','customers']) {
    const evaluated = [], module = {exports:{}};
    vm.runInNewContext(read('utils/sales-native-tab.js'), {module, Page(){}, require(id) {
      if (id === './page-navigation') return {salesTabs:{}};
      if (id === '../api/http') return {token:()=>''};
      evaluated.push(id);
      return () => ({data:{}});
    }});
    module.exports.register(kind, {data:{}});
    assert.deepEqual(evaluated, ['./sales-' + kind + '-page']);
  }
});
test('预下载用的分包清单与 app.json 保持一致', () => {
  const Preload = fresh('utils/subpackage-preload.js');
  assert.deepEqual([...Preload.ROOTS].sort(), require('../miniprogram/app.json').subPackages.map(pkg => pkg.root).sort());
});

test('页面路径只归入所属分包，主包页面与相近前缀不会误判', () => {
  const Preload = fresh('utils/subpackage-preload.js');
  assert.equal(Preload.packageOf('/pages/build/home/index'), 'pages/build');
  assert.equal(Preload.packageOf('/design-migration/pages/library/index?case=1'), 'design-migration');
  assert.equal(Preload.packageOf('/pages/home-metrics/index'), 'pages/home-metrics');
  assert.equal(Preload.packageOf('/pages/home/index'), '', '主包首页不属于任何分包');
  assert.equal(Preload.packageOf('/pages/design/index'), 'pages/design');
  assert.equal(Preload.packageOf(''), '');
});

test('按上次登录的岗位预取落地工作台所在分包；原生的落地页与无岗位不预取', () => {
  const Preload = fresh('utils/subpackage-preload.js');
  assert.equal(Preload.landingPackage(post('engineer')), 'pages/build');
  assert.equal(Preload.landingPackage(post('project-manager')), 'pages/build');
  assert.equal(Preload.landingPackage(post('owner')), 'pages/admin');
  assert.equal(Preload.landingPackage(post('finance')), 'pages/admin');
  assert.equal(Preload.landingPackage(post('hq-admin')), 'pages/headquarters');
  assert.equal(Preload.landingPackage(post('sales')), '', '业务岗落地页是原生 Tab');
  assert.equal(Preload.landingPackage(null), '');
});

test('同一分包每个进程只发起一次预下载，环境不支持时静默跳过', () => {
  const Preload = fresh('utils/subpackage-preload.js');
  const launched = [];
  global.wx = { loadSubpackage: options => launched.push(options.name) };
  assert.deepEqual(Preload.preload(['pages/build', 'pages/build', '', 'pages/admin']), ['pages/build', 'pages/admin']);
  assert.deepEqual(Preload.preload(['pages/build']), [], '已发起过的分包不重复下载');
  assert.deepEqual(launched, ['pages/build', 'pages/admin']);
  delete global.wx.loadSubpackage;
  assert.deepEqual(Preload.preload(['pages/studio']), []);
  delete global.wx;
});

// ---------- 冷启动骨架（结构） ----------
const home = path.join(MINI, 'pages/home/index.wxml');
const guest = { salesNative: false, resuming: false, resumeSlow: false, roles: [{ name: '业务', description: '内容获客', icon: 'team' }], steps: [{ name: '创作获客', icon: 'home-video-icon' }] };

test('任职复核期间只渲染静态骨架：不出图片、不出现未登录首页的内容', () => {
  const nodes = render(home, { ...guest, resuming: true });
  assert.deepEqual(images(nodes), [], '骨架不依赖任何图片资源');
  const all = text(nodes);
  assert.ok(!all.includes('立即登录'), '已登录用户不该看到登录入口');
  assert.ok(!all.includes('了解平台'), '也不该看到平台介绍');
  assert.ok(!all.includes('正在进入工作台'), '复核很快时不出现加载提示');
  assert.ok(flat(nodes).some(node => String(node.attrs?.class || '').split(/\s+/).includes('launch-page')), '骨架与工作台同底色');
});

test('复核超过阈值才出现一行提示', () => {
  assert.ok(text(render(home, { ...guest, resuming: true, resumeSlow: true })).includes('正在进入工作台'));
});

test('续期故障：普通入口和业务原生 Tab 都只出现一条可选完整编号及原重试按钮', () => {
  const resumeId = 'gateway_503.'.padEnd(64, 'x');
  for (const salesNative of [false, true]) {
    const nodes = render(home, { ...guest, salesNative, creationStatus: 'failed', resuming: !salesNative, resumeFailed: !salesNative, resumeId });
    assert.equal(text(nodes).split(resumeId).length - 1, 1);
    assert.equal(flat(nodes).filter(node => node.attrs?.bindtap === 'login').length, 1);
    assert.ok(text(nodes).includes('点此重试'));
    assert.ok(!text(nodes).includes('立即登录'));
    assert.ok(flat(nodes).some(node => node.attrs?.class === 'launch-hint' && 'selectable' in node.attrs));
  }
  const missing = text(render(home, { ...guest, resuming: true, resumeFailed: true, resumeId: '' }));
  assert.ok(!missing.includes('编号'));
  assert.ok(missing.includes('点此重试'));
});

test('未登录访客仍然看到带图的平台首页和登录入口', () => {
  const { STATIC_ASSET_BASE } = require('../miniprogram/config/env');
  const nodes = render(home, { ...guest, staticBase: STATIC_ASSET_BASE });
  assert.ok(images(nodes).some(image => image.src === STATIC_ASSET_BASE + '/home-hero.jpg'));
  assert.ok(text(nodes).includes('立即登录'));
});

// ---------- 冷启动流程（真实页面生命周期） ----------
async function launchSales(role, pathName = 'pages/home/index', query = {}) {
  await connect({ lifecycles: true });
  const auth = require('../miniprogram/api/auth');
  auth.saveLogin({ accessToken: 'sales-launch-fixture', userId: 9 });
  auth.savePosts([post(role)]);
  auth.switchPost(31);
  const requests = [];
  wx.request = options => requests.push(options);
  vm.runInNewContext(read('app.js'), {
    App: definition => Object.assign(getApp(), definition), wx, require: createRequire(path.join(MINI, 'app.js'))
  });
  getApp().onLaunch({ path: pathName, query });
  wx.reLaunch({ url: '/' + pathName + '?' + new URLSearchParams(query) });
  return async (confirmedRole = role) => {
    const index = requests.findIndex(req => req.url.endsWith('/platform/posts/mine'));
    assert.notEqual(index, -1, '必须复核当前任职');
    requests.splice(index, 1)[0].success({ statusCode: 200, data: { code: 0, data: [post(confirmedRole)] } });
    await new Promise(resolve => setImmediate(resolve));
  };
}

for (const role of ['sales', 'sales-lead']) {
  test(role + ' 正常冷启动先到业务工作台，主动切换仍可打开创作', async () => {
    const confirmPost = await launchSales(role);
    const entry = getCurrentPages().at(-1);
    assert.equal(entry.route, 'pages/home/index');
    assert.ok(!flat(render(home, entry.data)).some(n => n.attrs?.bindtap === 'extract'));
    await confirmPost();
    assert.equal(getCurrentPages().at(-1).route, 'pages/business/index');
    assert.notEqual(entry.data.creationStatus, 'ready');
    wx.switchTab({ url: '/pages/home/index' });
    await confirmPost();
    const creation = getCurrentPages().at(-1);
    assert.equal(creation.route, 'pages/home/index');
    assert.ok(flat(render(home, creation.data)).some(n => n.attrs?.bindtap === 'extract'));
  });
}

test('业务岗冷启动按服务端复核后的实际岗位进入工作台', async () => {
  const confirmPost = await launchSales('sales');
  await confirmPost('engineer');
  assert.equal(getCurrentPages().at(-1).route, 'pages/build/home/index');
});

test('业务工作台跳转失败可重试，成功后复用同一个 Tab 仍能主动进入创作', async () => {
  const confirmPost = await launchSales('sales');
  const page = getCurrentPages().at(-1);
  const attempts = [];
  wx.switchTab = options => attempts.push(options);
  await confirmPost();
  assert.equal(attempts[0].url, '/pages/business/index');
  attempts[0].fail();
  assert.ok(text(render(home, page.data)).includes('点此重试'));
  const retry = page.login();
  await confirmPost();
  await retry;
  assert.equal(attempts[1].url, '/pages/business/index');
  page.onHide();
  attempts[1].success();
  const open = page.onShow();
  await confirmPost();
  await open;
  assert.equal(page.data.creationStatus, 'ready');
  assert.equal(attempts.length, 2, '手动进入不能又弹回工作台');
});

test('从其他页面启动后首次点击创作不触发首页跳转', async () => {
  const confirmPost = await launchSales('sales', 'pages/business/index');
  wx.switchTab({ url: '/pages/home/index' });
  await confirmPost();
  assert.equal(getCurrentPages().at(-1).data.creationStatus, 'ready');
});

test('业务岗明确指定创作编辑器时保留入口', async () => {
  const confirmPost = await launchSales('sales', 'pages/home/index', { editor: '1' });
  await confirmPost();
  const page = getCurrentPages().at(-1);
  assert.equal(page.data.creationStatus, 'ready');
  assert.equal(page.data.sheet, 'editor');
});

test('已登录冷启动：停留骨架 → 并行预下载落地分包 → 任职复核通过后进入工作台', async () => {
  fresh('utils/subpackage-preload.js'); // 预下载记录按进程去重，这里从全新进程状态开始
  await connect({ lifecycles: true });
  const auth = require('../miniprogram/api/auth');
  const http = require('../miniprogram/api/http');
  auth.saveLogin({ accessToken: 'launch-fixture', userId: 9 });
  auth.savePosts([post('engineer')]);
  auth.switchPost(31);
  const loaded = [], requests = [];
  wx.loadSubpackage = options => loaded.push(options.name);
  wx.request = options => requests.push(options); // 任职复核先挂起
  const homePage = getCurrentPages().at(-1);
  const shown = homePage.onShow();
  assert.equal(homePage.data.resuming, true, '复核期间停留在骨架');
  assert.deepEqual(loaded, ['pages/build'], '落地分包在复核返回前就已开始下载');
  assert.equal(getCurrentPages().at(-1), homePage, '复核未返回时不跳转');
  const mine = requests.find(request => request.url.endsWith('/platform/posts/mine'));
  assert.ok(mine, '首页仍以后端任职复核为准');
  mine.success({ statusCode: 200, data: { code: 0, data: [post('engineer')] } });
  await shown;
  assert.equal(getCurrentPages().at(-1).route, 'pages/build/home/index');
  assert.equal(http.token(), 'launch-fixture');
});

test('弱网时导航发起后仍保留骨架；失败可重试且迟到回调不覆盖新尝试', async () => {
  await connect({ lifecycles: true });
  const auth = require('../miniprogram/api/auth');
  const http = require('../miniprogram/api/http');
  auth.saveLogin({ accessToken: 'slow-launch-fixture', userId: 9 });
  auth.savePosts([post('engineer')]);
  auth.switchPost(31);
  const requests = [], navigations = [];
  wx.request = options => requests.push(options);
  wx.reLaunch = options => navigations.push(options); // 模拟下载分包时源页面仍可见
  const page = getCurrentPages().at(-1);
  const enter = async (attempt) => {
    requests[attempt].success({ statusCode: 200, data: { code: 0, data: [post('engineer')] } });
    await Promise.resolve();
  };

  const first = page.onShow();
  await enter(0);
  await first;
  assert.equal(navigations[0].url, '/pages/build/home/index');
  assert.equal(page.data.resuming, true, '下载前不得闪回访客首页');
  assert.ok(!text(render(home, page.data)).includes('立即登录'));
  navigations[0].fail();
  assert.equal(page.data.resumeFailed, true);
  assert.ok(text(render(home, page.data)).includes('点此重试'));

  const retry = page.login();
  await enter(1);
  await retry;
  assert.equal(navigations.length, 2);
  navigations[0].fail();
  assert.equal(page.data.resumeFailed, false);
  assert.equal(page.data.resuming, true);
  page.onHide();
  navigations[1].fail();
  assert.equal(page.data.resumeFailed, false);
  assert.equal(page.data.resuming, false);
  assert.equal(http.token(), 'slow-launch-fixture');
});

test('没有登录态时不预下载，也不进入骨架', async () => {
  await connect({ lifecycles: true });
  const loaded = [];
  wx.loadSubpackage = options => loaded.push(options.name);
  const page = getCurrentPages().at(-1);
  await page.onShow();
  assert.deepEqual(loaded, []);
  assert.equal(page.data.resuming, false);
  assert.equal(getCurrentPages().at(-1).route, 'pages/home/index');
});

// ---------- 底栏：两态图常驻、只提交变化 ----------
test('底栏常态与选中图同时渲染，只用透明度切换', () => {
  const file = path.join(MINI, 'custom-tab-bar/index.wxml');
  const tabs = [{ key: 'home', text: '首页', index: 0 }, { key: 'customers', text: '客户', index: 7, customIcon: '/assets/team.png' }];
  // 单张自定义图没有两态，始终可见；未选中时由外层的 muted-icon 置灰，不能把它隐藏。
  const custom = { src: '/assets/team.png', on: true };
  const idle = images(render(file, { tabs, selected: 0, hidden: false }));
  assert.deepEqual(idle, [{ src: '/assets/tab-home.png', on: false }, { src: '/assets/tab-home-active.png', on: true }, custom]);
  const active = images(render(file, { tabs, selected: 7, hidden: false }));
  assert.deepEqual(active, [{ src: '/assets/tab-home.png', on: true }, { src: '/assets/tab-home-active.png', on: false }, custom]);
  assert.equal(flat(render(file, { tabs, selected: 7, hidden: false })).some(node => String(node.attrs?.class || '').includes('muted-icon')), false);
  assert.ok(flat(render(file, { tabs, selected: 0, hidden: false })).some(node => String(node.attrs?.class || '').split(/\s+/).includes('muted-icon')), '未选中的自定义图保持置灰');
  assert.deepEqual(render(file, { tabs, selected: 0, hidden: true }).filter(node => node.tag !== '#text'), [], '弹层打开时整条底栏不渲染');
});

test('老板底栏同样两态常驻；单张图始终可见', () => {
  const tabs = [{ key: 'owner-home', page: 'home', text: '工作台', index: 10, image: '/assets/tab-home.png', activeImage: '/assets/tab-home-active.png' },
    { key: 'owner-business', page: 'business', text: '业务', index: 11, image: '/assets/owner-nav-business.png', activeImage: '/assets/owner-nav-business-active.png' },
    { key: 'owner-finance', page: 'finance', text: '财务', index: 12, image: '/assets/money.png', activeImage: '' }];
  assert.deepEqual(images(render(path.join(MINI, 'pages/admin/owner-nav/index.wxml'), { active: 'business', tabs })),
    [{ src: '/assets/tab-home.png', on: true }, { src: '/assets/tab-home-active.png', on: false }, { src: '/assets/owner-nav-business.png', on: false }, { src: '/assets/owner-nav-business-active.png', on: true }, { src: '/assets/money.png', on: true }]);
});

test('底栏 refresh 只提交变化项，页面每次 onShow 不整表重设', async () => {
  await connect();
  let definition;
  const previous = global.Component;
  global.Component = value => { definition = value; };
  try { fresh('custom-tab-bar/index.js'); } finally { global.Component = previous; }
  assert.ok(definition, '底栏组件定义已注册');
  const writes = [];
  const bar = { ...definition.methods, data: { ...definition.data }, properties: { activeIndex: -1, nested: false },
    setData(patch) { Object.assign(this.data, JSON.parse(JSON.stringify(patch))); writes.push(JSON.parse(JSON.stringify(patch))); } };
  bar.refresh();
  assert.equal(writes.length, 1);
  assert.equal(writes[0].tabs.length, 2, '访客底栏为首页与我的');
  assert.ok(!('selected' in writes[0]), '计算出的选中项与默认值一致时不重复提交');
  bar.refresh();
  assert.equal(writes.length, 1, '状态未变时不重设');
  bar.properties.activeIndex = 4;
  bar.refresh();
  assert.deepEqual(writes[1], { selected: 4 }, '只提交选中项');
});

// ---------- 头部：首帧即真实状态栏高度 ----------
test('头部组件的首帧高度取自真实窗口信息，而不是各自的占位默认值', () => {
  const windowInfo = { statusBarHeight: 47, windowWidth: 390 };
  const windowModule = require.resolve(path.join(MINI, 'utils/window-info.js'));
  const saved = { getApp: global.getApp, wx: global.wx };
  global.getApp = () => ({ globalData: { windowInfo } });
  global.wx = { getWindowInfo: () => windowInfo, getSystemInfoSync: () => windowInfo };
  try {
    for (const file of ['components/brand-header/index.js', 'components/creation-header/index.js', 'components/business-header/index.js', 'pages/admin/header/index.js', 'pages/admin/owner-header/index.js', 'pages/build/header/index.js', 'pages/account/header/index.js']) {
      delete require.cache[windowModule];
      let definition;
      vm.runInNewContext(read(file), { Component: value => { definition = value; }, require: createRequire(path.join(MINI, file)), console });
      assert.equal(definition.data.statusHeight, 47, file);
    }
    delete require.cache[windowModule];
    global.getApp = () => ({ globalData: {} });
    let definition;
    vm.runInNewContext(read('components/brand-header/index.js'), { Component: value => { definition = value; }, require: createRequire(path.join(MINI, 'components/brand-header/index.js')), console });
    assert.equal(definition.data.statusHeight, 47, '没有缓存窗口信息时回退到实时读取');
  } finally {
    delete require.cache[windowModule];
    global.getApp = saved.getApp; global.wx = saved.wx;
  }
});

// ---------- 会话键读取合并 ----------
test('同一段同步代码内会话键每个只读一次 storage，模块内写入即时可见，模块外写入下一段可见', async () => {
  const storage = new Map();
  let reads = 0;
  global.wx = {
    getStorageSync(key) { reads++; return storage.has(key) ? JSON.parse(JSON.stringify(storage.get(key))) : ''; },
    setStorageSync(key, value) { storage.set(key, JSON.parse(JSON.stringify(value))); },
    removeStorageSync(key) { storage.delete(key); },
    request(options) { options.success({ statusCode: 200, data: { code: 0, data: null } }); },
    getDeviceInfo: () => ({ platform: 'ios' }), getSystemInfoSync: () => ({ platform: 'ios' })
  };
  const http = fresh('api/http.js');
  const auth = fresh('api/auth.js');
  http.saveSession({ token: 'token-a', postId: 'post-a', tenantId: '3', userId: 'user-a', refreshToken: 'refresh-a', expiresTime: Date.now() + 3600000 });
  auth.savePosts([post('engineer')]);
  await new Promise(resolve => setImmediate(resolve)); // 写入同样进入合并缓存，从新的同步段开始计数
  reads = 0;
  for (let round = 0; round < 20; round++) { http.token(); http.currentPostId(); http.tenantId(); auth.currentApiPost(); }
  assert.equal(reads, 4, 'token / 岗位 / 租户 / 任职列表各读一次，其余全部命中合并结果');
  await new Promise(resolve => setImmediate(resolve));
  reads = 0;
  http.request('GET', '/probe/one');
  http.request('GET', '/probe/two');
  assert.equal(reads, 4, '两次请求共读 4 次（含续登凭据一次），而不是每次请求各读 6 次');
  await new Promise(resolve => setImmediate(resolve));
  reads = 0;
  auth.savePosts([post('engineer'), post('owner', 32)]);
  assert.equal(reads, 0, '模块内写入走同一入口，不产生额外读取');
  const list = auth.apiPosts();
  list.push(post('finance', 33));
  assert.equal(auth.apiPosts().length, 2, '读取返回的是副本，调用方改动不会串进缓存');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(http.token(), 'token-a');
  http.saveSession({ token: 'token-b' });
  assert.equal(http.token(), 'token-b', '模块内写入同一段内可见');
  assert.equal(storage.get(http.TOKEN_KEY), 'token-b');
  await new Promise(resolve => setImmediate(resolve));
  storage.set(http.TOKEN_KEY, 'written-outside');
  assert.equal(http.token(), 'written-outside', '模块外写入下一段同步代码可见');
  http.removeStorage(http.TOKEN_KEY);
  assert.equal(storage.has(http.TOKEN_KEY), false);
  assert.equal(http.token(), '');
  delete global.wx;
});
