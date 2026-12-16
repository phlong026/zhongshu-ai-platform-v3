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

test('门店老板四个页面共用同一底栏样式、按钮和图标，切换只改选中态', () => {
  const { render } = require('./role-page-runtime.cjs');
  const { navigation } = require('../miniprogram/utils/organization');
  const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
  const hasClass = (node, name) => (node.attrs?.class || '').split(/\s+/).includes(name);
  const native = 'custom-tab-bar/index.wxml', owner = 'pages/admin/owner-nav/index.wxml';
  const packedRoots = JSON.parse(read('app.json')).subPackages.map(pkg => pkg.root + '/');
  const ignore = require('../project.config.json').packOptions.ignore;
  function footer(file, data) {
    const nodes = flatten(render(path.join(root, file), data));
    const bars = nodes.filter(node => hasClass(node, 'boss-nav') || hasClass(node, 'tabbar'));
    assert.equal(bars.length, 1, '只渲染一条底栏');
    assert.ok(hasClass(bars[0], 'boss-nav'), file + ' 必须使用现有老板样式');
    return flatten(bars[0].children).filter(node => node.tag === 'button').map(button => ({
      label: button.attrs['aria-label'], to: button.attrs['data-index'], page: button.attrs['data-page'],
      selected: hasClass(button, 'active'), tap: button.attrs.bindtap,
      images: flatten(button.children).filter(node => node.tag === 'image').map(image =>
        [image.attrs.src, hasClass(image, 'is-on')])
    }));
  }
  for (const role of ['boss', 'owner']) {
    const nav = navigation({ role, orgType: 'store', loggedIn: true, active: true, api: true });
    assert.deepEqual(nav.tabs.map(tab => tab.text), ['工作台', '业务', '工程', '我的']);
    const views = [
      ...['home', 'business', 'engineering'].map(active => footer(owner, { tabs: nav.tabs, active })),
      footer(native, { ...nav, selected: 4, hidden: false })
    ];
    for (const [index, buttons] of views.entries()) {
      assert.deepEqual(buttons.map(button => button.selected), views.map((_, i) => i === index));
      assert.deepEqual(buttons.map(button => button.label), ['工作台', '业务', '工程', '我的']);
      assert.deepEqual(buttons.map(button => Number(button.to)), [10, 11, 12, 4]);
      assert.ok(buttons.every(button => button.tap === 'go'));
      const pictures = buttons.map(button => button.images.map(([src]) => src));
      assert.deepEqual(pictures, views[0].map(button => button.images.map(([src]) => src)));
      assert.deepEqual(pictures.map(sources => sources.length), [2, 2, 2, 2]);
      assert.ok(buttons.every(button => button.images.filter(([, on]) => on).length === 1));
      for (const src of pictures.flat()) {
        const file = src.slice(1);
        assert.ok(src.startsWith('/assets/'));
        assert.ok(!packedRoots.some(pkg => file.startsWith(pkg)), '原生我的不能引用分包资源');
        assert.ok(!ignore.some(rule => rule.type === 'file' && rule.value === file));
        assert.ok(fs.existsSync(path.join(root, file)), src);
      }
    }
    assert.deepEqual(views[3][1].images.map(([src]) => src), [
      '/assets/owner-nav-business.png', '/assets/owner-nav-business-active.png'
    ], '保留老板原有业务图标，不换成通用图标');
  }
  for (const selector of ['.boss-nav', '.boss-nav-item', '.boss-nav-icon', '.boss-nav-img',
    '.boss-nav-img.is-on', '.boss-nav-item.active', '.boss-nav-item .muted']) {
    const css = rules('pages/admin/owner-nav/index.wxss', selector);
    assert.ok(css, selector);
    assert.equal(rules('custom-tab-bar/index.wxss', selector), css, selector);
  }
});

test('原生底栏老板皮肤只给活动门店老板，其他角色和停用岗位保留原样', () => {
  const { render } = require('./role-page-runtime.cjs');
  const { navigation } = require('../miniprogram/utils/organization');
  const file = path.join(root, 'custom-tab-bar/index.wxml');
  for (const [role, orgType, active, loggedIn] of [
    ['boss', 'headquarters', true, true], ['hq-admin', 'headquarters', true, true],
    ['finance', 'headquarters', true, true], ['finance-lead', 'store', true, true],
    ['sales', 'store', true, true], ['engineer', 'store', true, true],
    ['owner', 'store', false, true], ['boss', 'store', true, false],
    ['unmapped', 'store', true, true]
  ]) {
    const nav = navigation({ role, orgType, active, loggedIn, api: true });
    const bars = render(file, { ...nav, selected: 4, hidden: false }).filter(node => node.tag === 'view');
    assert.equal(bars.length, 1, role);
    assert.ok(bars[0].attrs.class.split(/\s+/).includes('tabbar'), role);
  }
});

test('batch2: 门店财务三栏每项只绘一次同源图标，按压及选中不缩不换图；总部老板紧凑而门店老板保持原尺寸', () => {
 const { navigation }=require('../miniprogram/utils/organization');
 const { render }=require('./role-page-runtime.cjs');
 const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
 const cfg=(role,orgType)=>navigation({role,orgType,api:true,loggedIn:true,active:true});
 const styleOf=(role,orgType)=>cfg(role,orgType).stableFinanceFooter;
 assert.equal(styleOf('finance','store'),true);
 assert.equal(styleOf('finance-lead','store'),true);
 assert.equal(!!styleOf('finance','headquarters'),false);
 assert.equal(!!styleOf('sales','store'),false);
 const nav=cfg('finance','store');
 const stem='custom-tab-bar/index.wxml';
 const draw=selected=>flatten(render(path.join(root,stem),{...nav,selected,hidden:false}));
 const images=nodes=>nodes.filter(n=>n.tag==='image').map(n=>n.attrs.src);
 const a=draw(16),b=draw(4);
 assert.equal(images(a).length,3);
 assert.deepEqual(images(a),images(b));
 assert.ok(a.filter(n=>n.tag==='button').every(n=>n.attrs['hover-class']==='finance-pressed'));
 assert.doesNotMatch(rules('custom-tab-bar/index.wxss','.tab.finance-pressed'),/opacity|transform/);
 assert.match(rules('custom-tab-bar/index.wxss','.tab.finance-pressed'),/background/);
 assert.equal(cfg('boss','headquarters').compactOwnerFooter,true);
 assert.equal(!!cfg('hq-admin','headquarters').compactOwnerFooter,false);
 assert.equal(!!cfg('boss','store').compactOwnerFooter,false);
 assert.match(rules('pages/admin/owner-nav/index.wxss','.boss-nav.owner-compact .boss-nav-icon'),/width:40rpx;height:40rpx/);
 assert.match(rules('pages/admin/owner-nav/index.wxss','.boss-nav-icon'),/width:44rpx;height:44rpx/);
});
