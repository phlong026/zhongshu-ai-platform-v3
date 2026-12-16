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

test('老板从原生我的连点到工程只 push 一次；分包之间 replace；回原生走 switchTab', t => {
  const h = navigation(t, 'boss'), profile = h.mount(4);
  assert.equal(profile.bar.data.ownerFooter, true);
  profile.tap(10); profile.tap(11); profile.tap(12); h.tick();
  assert.equal(profile.bar.data.selected, 4, '目标页面提交前仍只高亮我的');
  assert.deepEqual(h.flights.map(r => [r.kind, r.url]), [['push', '/pages/admin/department/index?area=engineering']]);
  profile.hide(); const department = h.mount(12, true); h.flights[0].complete(); h.tick();
  department.tap(4); department.tap(10); h.tick();
  assert.equal(h.flights[1].kind, 'replace');
  assert.equal(h.flights[1].url, '/pages/admin/home/index');
  department.detach(); const owner = h.mount(10, true); h.flights[1].complete(); h.tick();
  owner.tap(4); h.tick();
  assert.equal(h.flights[2].kind, 'native');
  assert.equal(h.flights[2].url, '/pages/profile/index');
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
  assert.equal(profile.bar.data.ownerFooter, false, '总部老板自己的原生栏目布局不改变');
  profile.hide();
  Object.assign(h.state.post, { roleCode:'boss', orgType:'store', postId:'boss-post' });
  profile.show();
  assert.equal(profile.bar.data.ownerFooter, true);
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
