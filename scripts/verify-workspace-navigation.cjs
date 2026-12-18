// Real tab components and role routes, a virtual clock, no device/network.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), vm = require('node:vm');
const O = require('../miniprogram/utils/organization');
const read = path => fs.readFileSync(require.resolve('../miniprogram/' + path), 'utf8');

function navigation(t, roleCode = 'sales', orgType = 'store') {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const state = { generation: 1, post: { roleCode, orgType, orgId: 'shop', postId: 'post', tenantId: 'tenant' } };
  const config = () => O.navigation({ active: true, loggedIn: true, api: true, role: state.post.roleCode, orgType: state.post.orgType });
  const tabs = () => config().tabs;
  const app = { globalData: {} }, flights = [], messages = [], writes = [], local = [];
  const route = kind => options => { flights.push({ kind, ...options }); };
  const wx = { navigateTo: route('push'), redirectTo: route('replace'), switchTab: route('native'),
    pageScrollTo() {}, showToast: ({ title }) => messages.push(title) };
  let page, component;
  const auth = { currentApiPost: () => state.post }, http = { sessionGeneration: () => state.generation };
  const module = { exports: {} };
  const dependencies = id => {
    if (id.endsWith('/auth')) return auth;
    if (id.endsWith('/http')) return http;
    if (id.endsWith('/workbench-nav')) return config;
    if (id.endsWith('/workspace-navigation')) return module.exports;
    return {};
  };
  const globals = { module, require: dependencies, wx, getCurrentPages: () => page ? [page] : [], getApp: () => app, setTimeout, clearTimeout };
  vm.runInNewContext(read('utils/workspace-navigation.js'), globals);
  const tick = (ms = 100) => t.mock.timers.tick(ms);
  function mount(index, owner = false, methods = {}, tabProperties = {}) {
    const target = tabs().find(tab => tab.index === index);
    const [path, query] = target.url.split('?');
    const componentFile = owner ? 'pages/admin/owner-nav/index.js' : 'custom-tab-bar/index.js';
    vm.runInNewContext(read(componentFile), { ...globals, Component: definition => { component = definition; } });
    const bound = component;
    const instance = { ...bound.methods, data: structuredClone(bound.data),
      properties: { active: target.key.replace(/^owner-/, ''), activeIndex: target.native ? -1 : index, nested: !target.native, ...tabProperties },
      setData(patch) { Object.assign(this.data, patch); writes.push({ ...patch }); } };
    page = { route: path.slice(1), options: Object.fromEntries(new URLSearchParams(query)), data: {},
      getTabBar: () => target.native ? instance : null, ...methods };
    bound.lifetimes.attached.call(instance);
    bound.pageLifetimes.show.call(instance);
    return { page, bar: instance, hide: () => bound.pageLifetimes.hide?.call(instance), detach: () => bound.lifetimes.detached?.call(instance),
      show: () => bound.pageLifetimes.show.call(instance),
      tap(i) {
        if (owner) return instance.go({ currentTarget: { dataset: { page: tabs().find(tab => tab.index === i).key.slice(6) } } });
        const e = { currentTarget: { dataset: { index: i } } };
        return instance.data.ownerFooter ? instance.go(e) : instance.switchTab(e);
      } };
  }
  function localView(index, allow = true) {
    const h = mount(index, false, { switchWorkspaceTab(tab) {
      if (tab.native) return false;
      if (allow) { local.push(tab.index); this.data.navigationIndex = tab.index; }
      return true;
    } });
    h.commit = () => { h.bar.properties.activeIndex = h.page.data.navigationIndex; component.properties.activeIndex.observer.call(h.bar); };
    return h;
  }
  function finance() {
    let definition;
    vm.runInNewContext(read('pages/admin/finance-desk/index.js'), { ...globals, Page: d => { definition = d; } });
    return mount(16, false, { ...definition, data: { ...definition.data, view: 'desk' }, setData(p) { Object.assign(this.data, p); } });
  }
  return { state, app, flights, messages, writes, local, mount, localView, finance, tick,
    leave() { page = { route: 'pages/account/index', options: {} }; } };
}

test('财务四种提交锁均拦截切换，不抢亮账本、不重复提交', t => {
  const h = navigation(t, 'finance'), { page, bar, tap } = h.finance();
  h.writes.length = 0;
  for (const lock of ['wbBusy', 'registerBusy', 'busy', 'declarationPending']) {
    page.data[lock] = true;
    tap(17); h.tick();
    assert.equal(page.data.view, 'desk');
    assert.equal(bar.data.selected, 16, lock + ': 被拦下时底栏仍须指向财务首页');
    page.data[lock] = false;
  }
  assert.deepEqual(h.writes, []);
  assert.deepEqual(h.flights, []);
});

test('工程同页 20 连点只执行末次，真实 activeIndex 到达后才能高亮；重复选中保留深链返回', t => {
  const h = navigation(t, 'engineer'), tab = h.localView(2);
  for (let i = 0; i < 20; i++) { tab.tap(i % 2 ? 9 : 8); h.tick(15); }
  assert.equal(tab.bar.data.selected, 2);
  h.tick();
  assert.deepEqual(h.local, [9]);
  assert.equal(tab.bar.data.selected, 2, '页面回执之前不能从点击倒推高亮');
  tab.commit(); assert.equal(tab.bar.data.selected, 9);
  tab.tap(8); tab.tap(9); h.tick();
  assert.deepEqual(h.local, [9], '点回原栏取消未发出的意图');
  tab.page.hasWorkspaceSubpage = () => true;
  tab.tap(9); h.tick();
  assert.deepEqual(h.local, [9, 9]);
  assert.equal(h.flights.length, 0);
});

test('业务原生 20 连点不经过中间路由；完成前只亮当前页，到达后保持单一选中', t => {
  const h = navigation(t), source = h.mount(1);
  for (let i = 0; i < 20; i++) { source.tap(i % 2 ? 7 : 5); h.tick(20); }
  h.tick();
  assert.deepEqual(h.flights.map(r => r.url), ['/pages/management/index']);
  assert.equal(h.flights[0].kind, 'native');
  assert.equal(source.bar.data.selected, 1);
  source.hide();
  const target = h.mount(7); h.flights[0].complete(); h.tick();
  assert.equal(target.bar.data.selected, 7);
  assert.deepEqual(h.writes.filter(p => 'selected' in p).map(p => p.selected), [1, 7], '没有过渡错亮');
  target.tap(7); h.tick();
  assert.equal(h.flights.length, 1);
});

test('老板从外部原生我的连点，只进入一次新工作台的工程面板', t => {
  const h = navigation(t, 'boss'), profile = h.mount(4);
  assert.equal(profile.bar.data.ownerFooter, true);
  profile.tap(10); profile.tap(11); profile.tap(12); h.tick();
  assert.equal(profile.bar.data.selected, 4, '目标页面提交前仍只高亮我的');
  assert.deepEqual(h.flights.map(r => [r.kind, r.url]), [['push', '/pages/admin/home/index?area=engineering']]);
  profile.hide(); const department = h.mount(12, true); h.flights[0].complete(); h.tick();
  assert.equal(department.page.route, 'pages/admin/home/index');
  assert.equal(department.page.options.area, 'engineering');
  department.tap(12); h.tick();
  assert.equal(h.flights.length, 1, '目标页重复点击同一项不重新进栈');
  assert.equal(h.app.globalData.workspaceNavigating, false);
});

test('我的页挂起后按最新岗位切换底栏，不复用上个门店老板的皮肤', t => {
  const h = navigation(t, 'owner'), profile = h.mount(4);
  assert.equal(profile.bar.data.ownerFooter, true);
  assert.equal(profile.bar.data.selected, 4);
  h.writes.length = 0;
  profile.bar.refresh();
  assert.deepEqual(h.writes, [], '没有变化时不重绘按钮或皮肤');
  profile.hide();
  Object.assign(h.state.post, { roleCode:'sales', postId:'sales-post' });
  profile.bar.refresh();
  assert.deepEqual(h.writes, [], '挂起时不回写');
  profile.show();
  assert.equal(h.writes.length, 1);
  assert.equal(profile.bar.data.ownerFooter, false);
  assert.deepEqual(Array.from(profile.bar.data.tabs, tab => tab.text), ['首页', '创作', '客户', '我的']);
  assert.equal(profile.bar.data.selected, 4);
  profile.hide();
  Object.assign(h.state.post, { roleCode:'boss', orgType:'headquarters', postId:'hq-post' });
  profile.show();
  assert.equal(profile.bar.data.ownerFooter, true, '总部老板改用其独立紧凑底栏');
  assert.equal(profile.bar.data.compactOwnerFooter,true,'没有沿用上一门店老板的 44rpx 皮肤');
  profile.hide();
  Object.assign(h.state.post, { roleCode:'boss', orgType:'store', postId:'boss-post' });
  profile.show();
  assert.equal(profile.bar.data.ownerFooter, true);
  assert.equal(profile.bar.data.compactOwnerFooter,false,'回店后不复用总部老板紧凑皮肤');
  assert.deepEqual(Array.from(profile.bar.data.tabs, tab => tab.text), ['工作台', '业务', '工程', '我的']);
  assert.equal(profile.bar.data.selected, 4);
});

test('老板从资金原单打开只读项目账，嵌套公用栏不被改成老板的我的栏', t => {
  const h = navigation(t, 'boss');
  const ledger = h.mount(4, false, {
    route: 'pages/admin/finance-desk/index', options: { view: 'project', readOnly: '1', id: '123' }
  }, { activeIndex: 17, nested: true });
  assert.equal(ledger.bar.data.ownerFooter, false);
  assert.equal(ledger.bar.data.selected, 17, '修复不改变二级页已有选中值');
  const detail = h.mount(4, false, { route: 'pages/admin/finance-desk/index' });
  assert.equal(detail.bar.data.ownerFooter, false, '即使调用方漏传 nested，也不替换二级页皮肤');
  const nested = h.mount(4, false, {}, { nested: true });
  assert.equal(nested.bar.data.ownerFooter, false, '嵌套实例只走原渲染分支');
  assert.equal(h.mount(4).bar.data.ownerFooter, true, '真正的原生我的仍用老板皮肤');
});

test('微信切换已发出时只保留最新意图；回调早于目标页时不在旧页执行', t => {
  const h = navigation(t, 'engineer'), old = h.localView(2);
  old.tap(4); h.tick();
  old.tap(8); old.tap(9); h.tick();
  assert.equal(h.flights.length, 1);
  h.flights[0].complete(); h.tick();
  assert.deepEqual(h.local, [], '不能在即将隐藏的原工程页开启材料请求');
  old.hide(); h.mount(4); h.tick();
  assert.deepEqual(h.flights.map(r => r.kind), ['native', 'push']);
  assert.equal(h.flights[1].url, '/pages/build/projects/index?destination=materials');
  h.flights[0].complete(); h.tick();
  assert.equal(h.flights.length, 2);
  h.mount(9); h.flights[1].complete(); h.tick();
  assert.equal(h.app.globalData.workspaceNavigating, false);
});

test('失败后清锁，重试正常。迟到失败和重复 complete 不影响新请求', t => {
  const h = navigation(t), old = h.mount(1);
  old.tap(7); h.tick();
  h.flights[0].fail(); h.flights[0].complete(); h.tick();
  assert.equal(old.bar.data.selected, 1);
  assert.equal(h.messages.length, 1);
  old.tap(5); h.tick();
  h.flights[0].fail(); h.flights[0].complete();
  assert.equal(h.messages.length, 1);
  assert.equal(h.app.globalData.workspaceNavigating, true);
  h.mount(5); h.flights[1].complete(); h.tick();
  assert.equal(h.app.globalData.workspaceNavigating, false);
});

test('离开、卸载、切岗、换店、失效和外部返回后，旧手势或晚到导航不再接管页面', t => {
  const h = navigation(t), a = h.mount(1);
  a.tap(5); a.hide(); h.tick();
  a.tap(5); h.tick();
  a.show(); a.tap(5); a.detach(); h.tick();
  const b = h.mount(1); b.tap(5); h.state.generation++; h.tick();
  const c = h.mount(1); c.tap(5); h.state.post.orgId = 'another'; h.tick();
  const d = h.mount(1); d.tap(5); h.state.post.roleCode = 'engineer'; h.tick();
  assert.deepEqual(h.flights, []);
  const e = h.mount(2); e.tap(4); h.tick(); e.tap(9);
  e.hide(); h.leave(); h.flights[0].complete(); h.tick();
  assert.equal(h.flights.length, 1, '外部返回后不能从无关页面再打开材料');
  const f = h.mount(2); f.tap(4); h.tick(); f.tap(8);
  h.state.generation++; h.mount(4); h.flights[1].complete(); h.tick();
  assert.equal(h.flights.length, 2);
});


test('总部老板原生工程页 onShow 保留角色映射 12，不再覆盖为工程岗 2', t => {
  const h = navigation(t, 'boss', 'headquarters'), { page, bar } = h.mount(12);
  let definition;
  vm.runInNewContext(read('pages/engineering/index.js'), { Page: d => { definition = d; },
    require(id) {
      if (id.endsWith('/auth')) return { currentApiPost: () => h.state.post };
      if (id.endsWith('/http')) return { token: () => true };
      if (id.endsWith('/dashboard')) return require('../miniprogram/utils/dashboard');
      if (id.endsWith('/organization')) return O;
      if (id.endsWith('/access')) return { context: () => ({}) };
      if (id.endsWith('/workbench-nav')) return () => ({ tabs: bar.data.tabs });
      if (id.endsWith('/platform-todos-page')) return { refresh() {} };
      throw Error(id);
    } });
  definition.onShow.call({ getTabBar: page.getTabBar, setData() {}, refreshProjectCounts() {} });
  assert.equal(bar.data.selected, 12);
});

test('原生在途的末次点击与目标刚出现时的新点击合并，避免紧接着再次切页', t => {
  const h = navigation(t), source = h.mount(1);
  source.tap(7); h.tick(); source.tap(5);
  source.hide(); const next = h.mount(7);
  h.flights[0].complete(); next.tap(4); h.tick();
  assert.deepEqual(h.flights.map(r => r.url), ['/pages/management/index', '/pages/profile/index']);
});

test('已到达的页面被隐藏或外部退回原页时不再执行排队请求，也不挡下一次点击', t => {
  const h = navigation(t, 'engineer'), source = h.localView(2);
  source.tap(4); h.tick(); source.tap(9); source.hide();
  const next = h.mount(4); next.hide(); h.flights[0].complete(); h.tick();
  assert.equal(h.flights.length, 1);
  next.show(); next.tap(8); h.tick();
  assert.equal(h.flights[1].url, '/pages/build/projects/index');
  next.hide(); next.show(); next.tap(2); h.tick();
  assert.equal(h.flights[2].url, '/pages/build/home/index');
  h.flights[1].complete(); h.tick();
  assert.equal(h.app.globalData.workspaceNavigating, true);
});

test('同序号不同岗位、已打开弹层及已提交其他视图均能取消旧操作', t => {
  const h = navigation(t, 'hq-admin', 'headquarters'), previous = h.mount(21);
  h.state.post.roleCode = 'finance';
  previous.tap(22); h.tick();
  assert.deepEqual(h.flights, []);
  const current = h.localView(21);
  current.tap(22); current.bar.data.hidden = true; h.tick();
  assert.deepEqual(h.local, []);
  current.bar.data.hidden = false;
  current.tap(22); current.page.data.navigationIndex = 4; current.commit(); h.tick();
  assert.deepEqual(h.local, []);
});

test('总部账本上下文未就绪时没有错亮，路由无回调只解锁不自动重试', t => {
  const h = navigation(t, 'finance', 'headquarters');
  let definition;
  vm.runInNewContext(read('pages/headquarters/index.js'), { Page: d => { definition = d; },
    require: id => id.endsWith('/model') ? { SECTIONS: [{ key: 'books' }] } : {} });
  const HQ = h.mount(21, false, { ...definition, data: { activeIndex: 21, section: 'finance' } });
  HQ.tap(22); h.tick();
  assert.equal(HQ.bar.data.selected, 21);
  assert.equal(HQ.page.data.section, 'finance');
  HQ.tap(4); h.tick();
  assert.equal(h.flights[0].kind, 'replace');
  h.tick(6000);
  assert.equal(h.flights.length, 1);
  assert.equal(h.app.globalData.workspaceNavigating, false);
  HQ.tap(4); h.tick();
  assert.equal(h.flights.length, 2);
});

for (const last of [2, 9, 4]) {
  test('工程页先提交项目，旧回执不得吞掉跨窗最后一击 ' + last, t => {
    const h = navigation(t, 'engineer'), p = h.localView(2);
    p.tap(8); h.tick(75);
    assert.deepEqual(h.local, [8]);
    assert.equal(p.bar.data.selected, 2);
    p.tap(last); h.tick(8); p.commit(); h.tick(90);
    assert.equal(p.bar.data.selected, 8, '未收到最后回执前，不能替页面改高亮');
    if (last === 4) {
      assert.deepEqual(h.local, [8]);
      assert.deepEqual(h.flights.map(f => [f.kind, f.url]), [['native', '/pages/profile/index']]);
    } else {
      assert.deepEqual(h.local, [8, last]);
      p.commit(); assert.equal(p.bar.data.selected, last);
      assert.deepEqual(h.flights, []);
    }
  });
}

test('工程同页 20 次慢回执：只认页面正在看的内容，不重复执行已受理的意图', t => {
  const h = navigation(t, 'engineer'), p = h.localView(2);
  const expected = [];
  for (let i = 0; i < 20; i++) {
    const index = [8, 2, 9][i % 3];
    expected.push(index);
    p.tap(index); h.tick(8); if (i) p.commit(); h.tick(67);
    assert.deepEqual(h.local, expected);
  }
  p.tap(2); h.tick(90); p.commit();
  assert.deepEqual(h.local, expected);
  assert.equal(p.bar.data.selected, 2);
});

test('跨窗回执不能越过离页、换岗、令牌更新或外部视图接管', t => {
  const h = navigation(t, 'engineer');
  for (const reason of ['hide', 'post', 'session', 'external']) {
    const p = h.localView(2);
    p.tap(8); h.tick(75); p.tap(4);
    if (reason === 'hide') p.hide();
    if (reason === 'post') h.state.post.postId += '-new';
    if (reason === 'session') h.state.generation++;
    if (reason === 'external') p.page.data.navigationIndex = 9;
    p.commit(); h.tick();
    assert.deepEqual(h.flights, [], reason);
  }
});

test('财务、总部及老板同页视图均以各自的已提交内容接收回点，不抢亮', t => {
  const h = navigation(t, 'finance');
  function check(first, next, fields, owner = false) {
    const opened = [];
    const p = h.mount(first, owner, {
      data: { ...fields[first] },
      switchWorkspaceTab(tab) {
        opened.push(tab.index);
        Object.assign(this.data, fields[tab.index]);
        return true;
      }
    });
    p.tap(next); h.tick(75); p.tap(first); h.tick(10);
    if (owner) p.bar.properties.active = fields[next].area;
    else p.bar.properties.activeIndex = next;
    p.bar.refresh(); h.tick();
    assert.deepEqual(opened, [next, first]);
  }
  check(16, 17, { 16: { view: 'desk' }, 17: { view: 'projects' } });
  h.state.post.orgType = 'headquarters';
  check(21, 22, { 21: { activeIndex: 21 }, 22: { activeIndex: 22 } });
  Object.assign(h.state.post, { roleCode: 'boss', orgType: 'store' });
  check(11, 12, { 11: { area: 'business' }, 12: { area: 'engineering' } }, true);
});

test('门店老板工作台四个底栏入口两两切换时只更换可见面板，不打开新页面', async t => {
  const { connect, render } = require('./role-page-runtime.cjs');
  const r = await connect({ lifecycles: true });
  const auth = require('../miniprogram/api/auth');
  auth.saveLogin({ accessToken: 'workspace-nav-test', userId: 7 });
  auth.savePosts([{ postId: 11, userId: 7, orgId: 31, orgType: 'store', roleCode: 'boss' }]);
  auth.switchPost(11);
  wx.request = () => {}; // No real backend is called.
  await r.callWxMethod('reLaunch', { url: '/pages/admin/home/index' });
  const page = getCurrentPages().at(-1);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const nativeRoutes = [];
  for (const method of ['navigateTo', 'redirectTo', 'switchTab', 'reLaunch']) {
    wx[method] = opts => nativeRoutes.push([method, opts.url]);
  }
  let definition;
  const previous = global.Component;
  global.Component = d => { definition = d; };
  const comp = require.resolve('../miniprogram/pages/admin/owner-nav/index');
  delete require.cache[comp];
  try { require(comp); } finally { global.Component = previous; }
  const bar = { ...definition.methods, data: structuredClone(definition.data), properties: { active: 'home' },
    setData(patch) { Object.assign(this.data, patch); } };
  definition.lifetimes.attached.call(bar);
  const tabs = ['home', 'business', 'engineering', 'profile'];
  function tap(name) {
    bar.go({ currentTarget: { dataset: { page: name } } });
    t.mock.timers.tick(100);
    assert.deepEqual(nativeRoutes, [], '切换一级 Tab 不应调用任何原生跨页路由');
    assert.equal(getCurrentPages().at(-1), page, '工作台页面实例始终相同');
    assert.equal(page.data.ownerArea, name);
    const flat=nodes=>nodes.flatMap(node=>[node,...flat(node.children||[])]);
    const nodes=flat(render(page.file,page.data));
    const navs=nodes.filter(node=>node.tag==='owner-nav');
    assert.equal(navs.length,1,'没有第二条底栏盖在当前页上');
    assert.equal(navs[0].attrs.active,name);
    const tags=['home-overview','owner-department-pane','owner-profile-pane'];
    const shown=nodes.filter(node=>tags.includes(node.tag));
    const tag=name==='home'?tags[0]:name==='profile'?tags[2]:tags[1];
    assert.deepEqual(shown.map(node=>node.tag),[tag],'只展示目标面板');
    if (tag===tags[1]) assert.equal(shown[0].attrs.area,name);
    bar.properties.active = page.data.ownerArea;
    definition.properties.active.observer.call(bar);
  }
  tap('business');
  for (const from of tabs) {
    for (const to of tabs) { tap(from); tap(to); }
  }
  assert.equal(getCurrentPages().length, 1);
  definition.lifetimes.detached.call(bar);
});

async function ownerShell({ role = 'owner', deepArea = 'home', request = () => {} } = {}) {
  const { connect } = require('./role-page-runtime.cjs');
  const runtime = await connect({lifecycles:true}), auth = require('../miniprogram/api/auth');
  auth.saveLogin({accessToken:'workspace-shell-tests', userId:7});
  const post=(postId,orgId,roleCode)=>({postId,userId:7,orgId,orgType:'store',roleCode});
  auth.savePosts([post(11,31,role),post(12,32,'boss'),post(13,31,'sales')]); auth.switchPost(11);
  wx.request=request;
  await runtime.callWxMethod('reLaunch',{url:'/pages/admin/home/index?area='+deepArea});
  return {runtime,auth,page:getCurrentPages().at(-1)};
}

function ownerPane(name, area) {
  let definition;
  const original=global.Component;
  global.Component=d=>{definition=d;};
  const file=require.resolve('../miniprogram/pages/admin/'+name);
  delete require.cache[file];
  try {require(file);} finally {global.Component=original;}
  const pane={...definition.methods,data:structuredClone(definition.data),properties:{active:true,area},
    setData(patch){Object.assign(this.data,patch);}};
  definition.lifetimes.attached.call(pane);
  return {pane,active(value){pane.properties.active=value;definition.properties.active.observer.call(pane);},
    hide(){definition.pageLifetimes.hide.call(pane);},show(){definition.pageLifetimes.show.call(pane);},
    detach(){definition.lifetimes.detached.call(pane);}};
}

async function flushOwnerReads() { for (let i=0;i<12;i++) await new Promise(clear=>setImmediate(clear)); }
const tickShell = (page,area)=>page.switchWorkspaceTab({key:'owner-'+area});

test('老板深链进入同宿主工程面板：只加载工程、保持独立滚动，返回和过期回调不抢位置', async () => {
  const req=[];
  const {page,auth}=await ownerShell({deepArea:'engineering',request:options=>req.push(options)});
  assert.equal(page.data.ownerArea,'engineering');
  assert.equal(page.data.ownerHomeMounted,false);
  assert.equal(page.data.navigationIndex,12);
  assert.equal(req.length,0,'打开工程深链不能抢先请求首页');
  const callbacks=[], calls=[];
  const setter=page.setData;
  page.setData=function(p,cb){setter.call(this,p);if(cb)callbacks.push(cb);};
  wx.pageScrollTo=o=>calls.push(o);
  page.onPageScroll({scrollTop:260});
  assert.equal(tickShell(page,'business'),true);
  const old=callbacks.shift();
  assert.equal(tickShell(page,'profile'),true);
  old();
  assert.equal(calls.length,0,'旧面板的迟到渲染回调不能恢复滚动');
  callbacks.shift()(); assert.equal(calls[0].scrollTop,0);
  page.onPageScroll({scrollTop:400}); // 旧视图迟到的 scroll 不能存进 Profile。
  calls[0].complete();
  page.ownerWorkspaceTouch({currentTarget:{dataset:{pane:'engineering'}}});
  page.onPageScroll({scrollTop:555});
  assert.equal(page.__navigationScrollTop,0,'两个旧事件晚于 complete 也不能覆盖目标栏');
  page.ownerWorkspaceTouch({currentTarget:{dataset:{pane:'profile'}}});
  page.onPageScroll({scrollTop:90});
  assert.equal(tickShell(page,'engineering'),true);
  callbacks.shift()();
  assert.equal(calls[1].scrollTop,260);
  assert.equal(calls[1].duration,0);
  calls[1].complete();
  page.ownerWorkspaceTouch({currentTarget:{dataset:{pane:'engineering'}}});
  page.onPageScroll({scrollTop:275});
  page.onHide();page.onShow();
  callbacks.shift()(); assert.equal(calls.at(-1).scrollTop,275,'普通详情返回后还在原面板和位置');
  calls.at(-1).complete();
  assert.equal(page.data.ownerArea,'engineering');
  assert.equal(page.options.area,'engineering','深转原路由保存当前面板而不是初始面板');
  tickShell(page,'profile');
  page.ownerWorkspaceTouch({currentTarget:{dataset:{pane:'profile'}}}); callbacks.shift()();
  assert.equal(calls.length,3,'用户开始触摸后不强制恢复旧位置');
  const prior=page.data.ownerPanels.map(x=>x.id);
  auth.switchPost(12);
  page.onShow();
  assert.equal(page.data.ownerArea,'home');
  assert.deepEqual(page.data.ownerPanels,[]);
  callbacks.shift()();
  assert.equal(calls.at(-1).scrollTop,0,'换店后不能保持旧店的页内定位');
  calls.at(-1).complete();
  tickShell(page,'profile');
  assert.ok(!prior.includes(page.data.ownerPanels[0].id),'跨组织不复用旧面板实例');
});

test('同一组织业务 A1→工程→业务 A2：隐藏的请求被废弃，旧回包不上屏', async t => {
  const {page}=await ownerShell({deepArea:'business'});
  const http=require('../miniprogram/api/http'), requests=[];
  t.mock.method(http,'get',(url,args)=>new Promise(resolve=>requests.push({url,args,resolve})));
  const b=ownerPane('department/workspace','business');
  const a1=requests.slice();
  assert.ok(a1.some(item=>item.url==='/franchise/home/team'&&item.args.area==='business'));
  tickShell(page,'engineering'); b.active(false);
  const e=ownerPane('department/workspace','engineering');
  assert.ok(requests.some(item=>item.url==='/franchise/home/team'&&item.args.area==='engineering'));
  tickShell(page,'business'); e.active(false);
  const before=requests.length; b.active(true); const a2=requests.slice(before);
  assert.ok(a2.some(item=>item.url==='/franchise/home/team'&&item.args.area==='business'),'恢复可见后发出新的 A2');
  function settle(rows,name) {
    for(const item of rows) {
      if(item.url==='/franchise/home/team')item.resolve([{id:name,name}]);
      else if(item.url.endsWith('/team/focus'))item.resolve({rows:[],total:0,more:false});
      else item.resolve({metrics:{}});
    }
  }
  settle(a2,'A2');await flushOwnerReads();
  assert.equal(b.pane.data.members[0]?.name,'A2');
  settle(a1,'A1');await flushOwnerReads();
  assert.equal(b.pane.data.members[0]?.name,'A2','旧任活请求不能覆盖现任活数据');
  b.detach();e.detach();
});

test('门店 A 的业务隔离到个人资料，换门店或非老板后禁止渲染 A 的迟到内容', async t => {
  for (const nextPost of [12,13]) {
    const {page, auth}=await ownerShell({deepArea:'business'});
    const http=require('../miniprogram/api/http'), pending=[];
    const fixture=t.mock.method(http,'get',(url,args)=>new Promise(resolve=>pending.push({url,args,resolve})));
    const b=ownerPane('department/workspace','business');
    tickShell(page,'profile'); b.active(false);
    const mine=ownerPane('home/workspace-profile','profile');
    assert.equal(mine.pane.data.ownerPaneReady,true);
    assert.equal(mine.pane.data.loggedIn,true);
    assert.equal(mine.pane.data.ownerProfile,true);
    page.onHide(); mine.hide(); auth.switchPost(nextPost);
    mine.show();page.onShow();
    for(const row of pending) {
      if(row.url==='/franchise/home/team')row.resolve([{id:'old-A',name:'old-A'}]);
      else if(row.url.endsWith('/team/focus'))row.resolve({rows:[],total:0,more:false});
      else row.resolve({metrics:{},nickname:'old-A'});
    }
    await flushOwnerReads();
    assert.equal(page.data.ownerArea,'home');
    assert.deepEqual(page.data.ownerPanels,[]);
    assert.equal(b.pane.data.members.some(m=>m.id==='old-A'),false);
    assert.equal(mine.pane.data.ownerPaneReady,false);
    assert.notEqual(mine.pane.data.name,'old-A');
    if (nextPost===13) {
      assert.equal(page.data.ownerWorkspaceAccess,'switch');
      tickShell(page,'business'); // 恢复后旧点击被丢弃，不把非老板带进旧入口。
      assert.equal(page.data.ownerArea,'home');
      assert.deepEqual(page.data.ownerPanels,[]);
      assert.doesNotThrow(()=>page.department({currentTarget:{dataset:{page:'business'}}}));
    }
    b.detach();mine.detach();fixture.mock.restore();
  }
});

test('旧工程直达链接仍可打开详情，回到原页保留成员筛选', async () => {
  const request=o=>{
    const uri=new URL(o.url).pathname.replace('/admin-api','');
    const body=uri==='/franchise/home'?{metrics:{}}:uri==='/franchise/home/team'?[
      {id:'42',name:'负责人',assigned:1,pending:1}
    ]:uri==='/franchise/home/team/focus'?{rows:[],total:0,more:false}:
      uri==='/franchise/home/team/42'&&o.data.kind==='pending'?{
        rows:[{id:'456',project_id:'123',node_id:'456',kind:'overdue',title:'逾期节点'}],total:1,more:false
      }:uri==='/franchise/home/team/42'?{rows:[],total:0,more:false}:{};
    o.success({statusCode:200,data:{code:0,data:body}});
  };
  const {runtime}=await ownerShell({request});
  await runtime.callWxMethod('reLaunch',{url:'/pages/admin/department/index?area=engineering'});
  const page=getCurrentPages().at(-1), routes=[];
  await flushOwnerReads();
  assert.equal(page.route,'pages/admin/department/index');
  assert.equal(page.data.area,'engineering');
  assert.equal(page.data.viewReady,true);
  page.showMember({currentTarget:{dataset:{id:'42'}}});
  page.selectKind({currentTarget:{dataset:{kind:'pending'}}});
  await flushOwnerReads();
  const push=wx.navigateTo;
  wx.navigateTo=o=>{routes.push(o.url);return push(o);};
  const pending=await (await runtime.currentPage()).$('button[data-source="member"]');
  assert.ok(pending);
  await pending.tap();
  assert.deepEqual(routes,['/pages/build/record/index?id=123&view=node&nodeId=456']);
  assert.equal(getCurrentPages().length,2,'原单详情仍正常 push');
  await runtime.callWxMethod('navigateBack',{delta:1});
  assert.equal(getCurrentPages().at(-1),page);
  assert.equal(page.data.selected.id,'42');
  assert.equal(page.data.kind,'pending');
});

test('部门换月不改变老板首页的已选期间，返回仍保留同日同岗位快照', async () => {
  const {page}=await ownerShell();
  const dashboard=require('../miniprogram/pages/admin/dashboard');
  const ownerPeriod=require('../miniprogram/utils/owner-home-period');
  const scope=require('../miniprogram/utils/api-scope')();
  const current=page.platPeriod, window=ownerPeriod.request('week');
  const finance={...dashboard.financeSummary(),large:[{key:'net',value:'5550'}]};
  const board={...dashboard.homeMetrics(),large:[{key:'signed',value:'777'}]};
  assert.notEqual(current,'2020-01');
  page.setData({homeFinanceTab:'ledger',ownerRange:'week',financeWindow:window,finance,board,
    contributions:[{title:'当前项目核算'}],overdueRows:[{key:'current'}]});
  tickShell(page,'business');
  dashboard.period(scope,'2020-01');
  tickShell(page,'home');
  assert.equal(dashboard.period(scope),'2020-01','旧部门的月份独立保留');
  assert.equal(page.platPeriod,current,'首页今天状态不能被旧部门换月污染');
  assert.equal(page.data.ownerRange,'week');
  assert.deepEqual(page.data.financeWindow,window);
  assert.equal(page.data.finance.large[0].value,'5550');
  assert.equal(page.data.board.large[0].value,'777');
  assert.deepEqual(page.data.overdueRows,[{key:'current'}]);
  assert.deepEqual(page.data.contributions,[{title:'当前项目核算'}]);
});

test('仍在老板同页时后台更换有效任职，工作台首次点击立即读取新组织', async () => {
  const reads=[];
  const {page,auth}=await ownerShell({deepArea:'engineering',request:options=>reads.push(options)});
  const before=reads.length;
  auth.switchPost(12); // 接口重新选择任职，不触发原生 onShow。
  assert.equal(tickShell(page,'home'),true);
  assert.equal(page.data.ownerArea,'home');
  assert.equal(page.__ownerHidden,false,'合法新岗位的首页不可留在隐藏状态');
  assert.ok(reads.length>before,'首次切到新岗位后必须重新读工作台');
  assert.deepEqual(page.data.ownerPanels,[]);
  assert.ok(page.data.ownerHomeMounted);
});

test('后台改为另一门店的有效任职，仍选中的工作台被再点时也必须重新读', async t => {
  const reads=[];
  const {page,auth}=await ownerShell({role:'boss',request:options=>reads.push(options)});
  page.setData({desk:{actor:{companyId:'31'},name:'旧门店'}});
  let definition;
  const previous=global.Component;
  global.Component=d=>{definition=d;};
  const file=require.resolve('../miniprogram/pages/admin/owner-nav/index');
  delete require.cache[file];
  try { require(file); } finally { global.Component=previous; }
  const bar={...definition.methods,data:structuredClone(definition.data),properties:{active:'home'},
    setData(p){Object.assign(this.data,p);}};
  definition.lifetimes.attached.call(bar);
  const before=reads.length;
  t.mock.timers.enable({apis:['setTimeout']});
  const tap=()=>{bar.go({currentTarget:{dataset:{page:'home'}}});t.mock.timers.tick(100);};
  tap();
  assert.equal(reads.length,before,'同任职重复点击不发请求');
  auth.switchPost(12);
  tap();
  assert.ok(reads.length>before,'新门店不能被当成重复点击');
  assert.notEqual(page.data.desk?.actor?.companyId,'31');
  assert.notEqual(page.data.desk?.name,'旧门店');
  assert.equal(page.data.ownerArea,'home');
  definition.lifetimes.detached.call(bar);
});

test('隐藏首页请求报告岗位撤销时，可见业务面板即刻移除旧组织已就绪内容', async () => {
  const reads=[];
  const {page,auth}=await ownerShell({role:'boss',request:options=>reads.push(options)});
  const pathOf=o=>new URL(o.url).pathname.replace('/admin-api','');
  function respond(o,data,code=0) { o.success({statusCode:200,data:{code,data}}); }
  const oldHome=reads.find(o=>pathOf(o)==='/platform/profile/mine');
  assert.ok(oldHome);
  tickShell(page,'business');
  const before=reads.length, b=ownerPane('department/workspace','business');
  const businessReads=reads.slice(before);
  for (const o of businessReads) {
    const path=pathOf(o);
    if(path==='/franchise/home/team')respond(o,[{id:'old-a',name:'仅旧门店可见'}]);
    else if(path==='/franchise/home/team/focus')respond(o,{rows:[],total:0,more:false});
    else respond(o,{metrics:{}});
  }
  await flushOwnerReads();
  assert.equal(b.pane.data.members[0]?.id,'old-a','先验证旧组织名单确实已上屏');
  respond(oldHome,null,1103000002);
  const posts=reads.find(o=>pathOf(o)==='/platform/posts/mine');
  assert.ok(posts,'隐藏旧请求也执行真实任职恢复链');
  assert.equal(page.data.ownerWorkspaceAccess,'recovering');
  assert.deepEqual(page.data.ownerPanels,[],'不用等新岗位返回就立即清除已渲染的旧组织标签');
  assert.equal(page.data.ownerHomeMounted,false);
  b.detach();
  respond(posts,[{postId:13,userId:7,orgId:32,orgType:'store',roleCode:'sales'}]);
  await flushOwnerReads();
  assert.equal(auth.currentApiPost()?.roleCode,'sales');
  assert.equal(page.data.ownerWorkspaceAccess,'switch');
  assert.deepEqual(page.data.ownerPanels,[]);
  assert.equal(page.data.ownerHomeMounted,false,'非老板不能看到或重读老板工作台');
});

test('任职复核返回协议异常保留凭据并给重试，后续合法备用老板使用新门店内容', async () => {
  const reads=[];
  const {page,auth}=await ownerShell({role:'boss',request:options=>reads.push(options)});
  const isPosts=o=>o.url.endsWith('/platform/posts/mine');
  const send=(o,data)=>o.success({statusCode:200,data:{code:0,data}});
  const p=auth.recoverPostInvalid(11);
  assert.equal(page.data.ownerWorkspaceAccess,'recovering');
  send(reads.find(isPosts),{list:[]});
  await assert.rejects(p,error=>error.protocol===true);
  assert.equal(page.data.ownerWorkspaceAccess,'retry');
  assert.equal(page.data.ownerHomeMounted,false);
  assert.equal(auth.currentApiPost()?.postId,11);
  page.retryOwnerWorkspacePost();
  const request=reads.filter(isPosts).at(-1);
  assert.equal(page.data.ownerWorkspaceAccess,'recovering');
  const before=reads.length;
  send(request,[{postId:12,userId:7,orgId:39,orgType:'store',roleCode:'owner'}]);
  await flushOwnerReads();
  assert.equal(auth.currentApiPost()?.orgId,39);
  assert.equal(page.data.ownerWorkspaceAccess,'');
  assert.equal(page.data.ownerArea,'home');
  assert.equal(page.data.ownerHomeMounted,true);
  assert.ok(reads.slice(before).some(o=>String(o.header['X-Post-Id'])==='12'));
});

test('任职复核期间打开正常详情，旧工作台不主动拉回；返回时只展示新任职提示', async () => {
  const reads=[];
  const {page,runtime,auth}=await ownerShell({role:'boss',request:options=>reads.push(options)});
  const p=auth.recoverPostInvalid(11);
  assert.equal(page.data.ownerWorkspaceAccess,'recovering');
  await runtime.callWxMethod('navigateTo',{url:'/pages/account/announcements/index'});
  const detail=getCurrentPages().at(-1);
  assert.notEqual(detail,page);
  reads.find(o=>o.url.endsWith('/platform/posts/mine')).success({statusCode:200,data:{code:0,
    data:[{postId:13,userId:7,orgId:39,orgType:'store',roleCode:'sales'}]}});
  await p;
  assert.equal(auth.currentApiPost()?.roleCode,'sales');
  assert.equal(getCurrentPages().at(-1),detail,'迟到岗位返回不能抢返回栈');
  await runtime.callWxMethod('navigateBack',{delta:1});
  assert.equal(getCurrentPages().at(-1),page);
  assert.equal(page.data.ownerWorkspaceAccess,'switch');
  assert.deepEqual(page.data.ownerPanels,[]);
  assert.equal(page.data.ownerHomeMounted,false);
});

test('任职协议异常在详情页收到，返回老板页不挂死在重新确认状态', async () => {
  const reads=[];
  const {page,runtime,auth}=await ownerShell({role:'boss',request:options=>reads.push(options)});
  const p=auth.recoverPostInvalid(11);
  await runtime.callWxMethod('navigateTo',{url:'/pages/account/announcements/index'});
  const detail=getCurrentPages().at(-1);
  reads.find(o=>o.url.endsWith('/platform/posts/mine')).success({statusCode:200,data:{code:0,data:{list:[]}}});
  await assert.rejects(p,error=>error.protocol===true);
  assert.equal(getCurrentPages().at(-1),detail,'不能主动跳回隐藏页');
  await runtime.callWxMethod('navigateBack',{delta:1});
  assert.equal(getCurrentPages().at(-1),page);
  assert.equal(page.data.ownerWorkspaceAccess,'retry');
  assert.equal(page.data.ownerHomeMounted,false);
});

test('详情自身触发任职变化后，返回前老板工作台时不以销售岗读取老板域', async () => {
  const reads=[];
  const {page,runtime,auth}=await ownerShell({role:'boss',request:options=>reads.push(options)});
  tickShell(page,'business');
  await runtime.callWxMethod('navigateTo',{url:'/pages/account/announcements/index'});
  const detail=getCurrentPages().at(-1);
  assert.notEqual(detail,page);
  const p=auth.recoverPostInvalid(11);
  reads.find(o=>o.url.endsWith('/platform/posts/mine')).success({statusCode:200,data:{code:0,
    data:[{postId:13,userId:7,orgId:39,orgType:'store',roleCode:'sales'}]}});
  await p;
  const before=reads.length;
  await runtime.callWxMethod('navigateBack',{delta:1});
  assert.equal(getCurrentPages().at(-1),page);
  assert.equal(page.data.ownerWorkspaceAccess,'switch');
  assert.deepEqual(page.data.ownerPanels,[]);
  assert.equal(page.data.ownerHomeMounted,false);
  assert.equal(reads.length,before,'不触发老板工作台的刷新请求');
});

test('batch2: footer variants really follow the active scope and nested route, not just a template flag',t=>{
 const store=navigation(t,'finance','store'),f=store.mount(16);
 assert.equal(f.bar.data.stableFinanceFooter,true);
 assert.equal(store.mount(16,false,{}, {nested:false}).bar.data.stableFinanceFooter,false);
 store.state.post={...store.state.post,roleCode:'finance-lead',orgType:'headquarters'};
 f.bar.refresh();
 assert.equal(f.bar.data.stableFinanceFooter,false);
 assert.equal(f.bar.data.ownerFooter,false);
});

test('batch2: HQ owner matches compact skin and selected native tabs while store owner keeps its original footer',t=>{
 const h=navigation(t,'boss','headquarters');
 for(const index of [10,11,12,4]){
  const m=h.mount(index,index===10);
  assert.equal(m.bar.data.compactOwnerFooter,true);
  if(index!==10){
   assert.equal(m.bar.data.ownerFooter,true);
   assert.equal(m.bar.data.selected,index);
  }
 }
 assert.equal(h.mount(4,false,{}, {nested:true}).bar.data.compactOwnerFooter,false);
 h.state.post={...h.state.post,orgType:'store'};
 assert.equal(h.mount(4).bar.data.compactOwnerFooter,false);
 assert.equal(h.mount(4).bar.data.ownerFooter,true);
});
