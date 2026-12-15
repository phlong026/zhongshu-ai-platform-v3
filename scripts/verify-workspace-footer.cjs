// WXSS 结构契约；检测单位与回退顺序，不冒充微信内核真机测量。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '../miniprogram');
const read = file => fs.readFileSync(path.join(root, file), 'utf8');
function styles(file) {
  return read(file).replace(/@import\s+['"]([^'"]+)['"]\s*;/g,
    (_, dependency) => styles(path.join(path.dirname(file), dependency))).replace(/\/\*[\s\S]*?\*\//g, '');
}
function rules(file, selector) {
  const blocks = [...styles(file).matchAll(/([^{}]+)\{([^{}]*)\}/g)];
  return blocks.filter(([, names]) => names.split(',').some(s => s.trim() === selector))
    .map(([, , body]) => body.replace(/\s+/g, '')).join(';');
}
function checkBottom(css, fallback) {
  const plain = css.indexOf('padding-bottom:' + fallback + 'rpx');
  const old = css.indexOf('padding-bottom:calc(' + fallback + 'rpx+constant(safe-area-inset-bottom))');
  const modern = css.indexOf('padding-bottom:calc(' + fallback + 'rpx+env(safe-area-inset-bottom))');
  assert.ok(plain >= 0 && old > plain && modern > old, '缺少基础值或旧版、现代安全区回退次序有误：' + css);
}

test('微信自定义栏与老板分包底栏各保留图标、字号，使用等高点击区与相同安全区', () => {
  const { tabBar } = JSON.parse(read('app.json'));
  assert.equal(tabBar.custom, true, '微信原生系统栏不能再套此自定义高度');
  assert.equal(tabBar.list.length, 5);
  for (const [file, bar, item, icon, image, line] of [
    ['custom-tab-bar/index.wxss', '.tabbar', '.tab', '.tab-icon', 40, 24],
    ['pages/admin/owner-nav/index.wxss', '.boss-nav', '.boss-nav-item', '.boss-nav-icon', 44, 36]
  ]) {
    assert.match(rules(file, icon), new RegExp('height:' + image + 'rpx'));
    const hit = rules(file, item), shell = rules(file, bar);
    assert.match(hit, new RegExp('line-height:' + line + 'rpx'));
    assert.match(hit, /min-height:85rpx/);
    assert.match(shell, /padding-top:14rpx/);
    assert.match(shell, /border-top:1rpx/);
    checkBottom(shell, 12);
    assert.doesNotMatch(shell, /safe-area-inset-bottom\)-/);
  }
});

test('实际有底栏的页面有统一占位，旧内核不支持 env 时仍有底部空间', () => {
  for (const selector of ['.page.home-page', '.page.workbench-page', '.page.profile-page', '.page.engineering-home',
    '.page.projects-page', '.record-page.project-home', '.fin-page', '.dashboard',
    '.owner-page', '.wb .body', '.directory .body', '.hq-content.hq-with-nav']) {
    checkBottom(rules('app.wxss', selector), 140);
  }
  checkBottom(rules('pages/build/home/index.wxss', '.page.materials-page'), 140);
  assert.doesNotMatch(rules('pages/build/record/index.wxss', '.page.materials-page'), /140rpx/);
  assert.doesNotMatch(rules('app.wxss', '.page'), /140rpx/, '无底栏表单不要全局加高');
  assert.doesNotMatch(rules('pages/home/index.wxss', '.home-page'), /safe-area-inset-bottom\)-/);
  for (const sel of ['.home-content', '.launch-body']) assert.match(rules('pages/home/index.wxss', sel), /overflow-y:auto/);
});

test('首页仅在外层为底栏占位，工程、业务和嵌套财务首页不得重复累计安全区', () => {
  const rule = '.wb-root .wb-content.wb-content';
  for (const file of ['pages/build/home/index.wxss', 'pages/business/index.wxss', 'pages/admin/finance-desk/index.wxss']) {
    assert.match(rules(file, rule), /padding:20rpx24rpx0(?:;|$)/);
    assert.doesNotMatch(rules(file, rule), /safe-area-inset-bottom/);
  }
  const inner = rules('pages/admin/finance-desk/index.wxss', '.fin-page .fin-home');
  assert.match(inner, /min-height:0/);
  assert.match(inner, /padding-bottom:0/);
});

// 真实的加载顺序是 app → 页级 @import → 页样式。后载同名选择器的 padding 简写也会重写底边。
test('老板首页/部门与无底栏渠道明细分开；材料详情不套用工程 Tab 留白', () => {
  for (const page of ['home/index', 'department/index']) {
    const file = 'pages/admin/' + page;
    assert.match(read(file + '.wxml'), /<owner-nav\b/);
    assert.doesNotMatch(rules(file + '.wxss', '.dashboard'), /(?:^|;)padding(?:-bottom)?:/);
  }
  assert.match(rules('pages/admin/department/channel.wxss', '.channel-page'), /padding-bottom:calc\(36rpx\+env/);
  assert.doesNotMatch(read('pages/admin/department/channel.wxml'), /<owner-nav\b/);
  assert.doesNotMatch(rules('app.wxss', '.page.materials-page'), /140rpx/);
  assert.match(rules('pages/build/materials/index.wxss', '.engineering-desk'), /padding-bottom:calc\(140rpx\+env/);
  assert.match(rules('app.wxss', '.record-page.record-page'), /padding-bottom:calc\(32rpx\+env/);
  assert.match(rules('pages/build/record/index.wxss', '.record-page.has-actions'), /padding-bottom:calc\(176rpx\+env/);
});

test('财务首屏与项目账只留一份安全区，独立固定操作条和键盘态保持自己的位置', () => {
  const file = 'pages/admin/finance-desk/index.wxss';
  assert.doesNotMatch(rules(file, '.fin-page'), /padding-bottom:/);
  assert.match(rules(file, '.fin-content'), /padding:20rpxvar\(--zs-space-page\)36rpx/);
  assert.match(rules(file, '.fin-content .journey'), /padding-bottom:20rpx/);
  const fixed = rules(file, '.ledger-subpage .ledger-submit');
  assert.match(fixed, /position:fixed/);
  assert.match(fixed, /padding:12rpx26rpxcalc\(16rpx\+env\(safe-area-inset-bottom\)\)/);
  assert.match(rules(file, '.ledger-subpage.ledger-editing .ledger-submit'), /position:static/);
});

test('禁用整页滚动的原生创作页保留内部滚动，末条作品与两种底栏末项仍可点击', () => {
  const { render } = require('./role-page-runtime.cjs');
  const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
  const buttons = (file, data) => flatten(render(path.join(root, file), data)).filter(node => node.tag === 'button');
  const contents = buttons('templates/sales-creation.wxml', { recent: [{ id: 'a' }, { id: 'b' }] });
  assert.equal(contents.at(-1).attrs['data-id'], 'b');
  assert.equal(contents.at(-1).attrs.bindtap, 'editRecent');
  if (JSON.parse(read('pages/home/index.json')).disableScroll) {
    const css = rules('pages/home/index.wxss', '.creation-page.center-page');
    assert.match(css, /height:100vh/);
    assert.match(css, /overflow-y:auto/);
  }
  const { navigation } = require('../miniprogram/utils/organization');
  const tabs = role => navigation({ active: true, loggedIn: true, api: true, role, orgType: 'store' }).tabs;
  const native = buttons('custom-tab-bar/index.wxml', { tabs: tabs('sales'), selected: 1, hidden: false }).at(-1);
  const ownerTabs = tabs('boss').map(tab => ({ ...tab, page: tab.key.slice(6) }));
  const owner = buttons('pages/admin/owner-nav/index.wxml', { tabs: ownerTabs, active: 'home' }).at(-1);
  assert.equal(native.attrs.bindtap, 'switchTab');
  assert.equal(Number(native.attrs['data-index']), 4);
  assert.equal(owner.attrs.bindtap, 'go');
  assert.equal(owner.attrs['data-page'], 'profile');
});
