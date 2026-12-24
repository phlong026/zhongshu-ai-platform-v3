const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const verify = require('./verify-package-resources.cjs');
const ROOT = path.resolve(__dirname, '..');
const { root: MINI, excludedBy } = require('./package-files.cjs')(ROOT);
const LIMIT = 2 * 1024 * 1024, RESERVE = 128 * 1024;

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'zs-package-budget-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function write(file, value) {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, value);
  }
  const config = { miniprogramRoot: 'miniprogram/', packOptions: { ignore: [] } };
  const saveConfig = () => write('project.config.json', JSON.stringify(config));
  saveConfig();
  write('miniprogram/app.json', JSON.stringify({ subPackages: [{ root: 'pages/a' }, { root: 'pages/b' }] }));
  write('miniprogram/pages/a/index.wxml', '');
  write('miniprogram/pages/b/index.wxml', '');
  return { root, write, config, saveConfig };
}

function nativeFixture(t) {
  const f = fixture(t);
  f.config.miniprogramRoot = 'src/';
  f.saveConfig();
  f.write('src/app.json', JSON.stringify({
    pages: ['pages/home/index'],
    subPackages: [{ root: 'pages/build', pages: ['home/index'] }],
    tabBar: { custom: true },
    usingComponents: { shared: '/components/shared/index' }
  }));
  function entry(base, usingComponents = {}) {
    f.write('src/' + base + '.json', JSON.stringify({ usingComponents }));
    for (const ext of ['js', 'wxml', 'wxss']) f.write('src/' + base + '.' + ext, '');
  }
  entry('pages/home/index', { header: '/components/brand-header/index' });
  entry('pages/build/home/index', { header: '../../../components/brand-header/index' });
  entry('custom-tab-bar/index');
  entry('components/shared/index');
  entry('components/brand-header/index', { icon: '../icon' });
  entry('components/icon/index', { parent: '../brand-header/index' });
  return f;
}

test('native files follow the configured source root, deduplicate cycles and respect folder boundaries', t => {
  const f = nativeFixture(t);
  f.write('src/components/brand/index.json', '{"component":true}');
  f.config.packOptions.ignore.push({ type: 'folder', value: 'components/brand' });
  f.saveConfig();
  assert.equal(verify(f.root).nativeFilesChecked, 6 * 4);
});

for (const [entry, source] of [
  ['pages/home/index', 'app.json pages'],
  ['pages/build/home/index', 'app.json subPackages'],
  ['components/brand-header/index', 'pages/home/index.json usingComponents.header'],
  ['components/icon/index', 'components/brand-header/index.json usingComponents.icon'],
  ['components/shared/index', 'app.json usingComponents.shared'],
  ['custom-tab-bar/index', 'app.json tabBar.custom']
]) {
  for (const ext of ['js', 'wxml', 'json', 'wxss']) {
    const file = entry + '.' + ext;
    test('native registration rejects excluded and missing ' + file, t => {
      const f = nativeFixture(t);
      f.config.packOptions.ignore.push({ type: 'file', value: file });
      f.saveConfig();
      assert.throws(() => verify(f.root), error => error.message.includes(source)
        && error.message.includes(file) && error.message.includes('packOptions.ignore[0]'));
      f.config.packOptions.ignore.length = 0;
      f.saveConfig();
      fs.unlinkSync(path.join(f.root, 'src', file));
      assert.throws(() => verify(f.root), error => error.message.includes(source)
        && error.message.includes(file) && error.message.includes('missing'));
    });
  }
}

test('a normalized folder exclusion reports the registration, every required file and the original rule', t => {
  const f = nativeFixture(t);
  const value = '/components\\brand-header/';
  f.config.packOptions.ignore.push({ type: 'folder', value });
  f.saveConfig();
  assert.throws(() => verify(f.root), error => {
    assert.match(error.message, /pages\/home\/index\.json usingComponents\.header/);
    assert.ok(error.message.includes('packOptions.ignore[0]') && error.message.includes(value));
    for (const ext of ['js', 'wxml', 'json', 'wxss']) {
      assert.ok(error.message.includes('components/brand-header/index.' + ext));
    }
    return true;
  });
});

test('relative image paths in either quote style resolve to their package or the main package', t => {
  const f = fixture(t);
  f.write('miniprogram/pages/a/assets/image.png', 'fixture');
  f.write('miniprogram/assets/shared.png', 'fixture');
  f.write('miniprogram/pages/a/index.wxml', `<image src='assets/image.png'/><image src="../../assets/shared.png"/>`);
  assert.equal(verify(f.root).resourceReferences, 2);
});

for (const kind of ['missing', 'excluded file', 'excluded folder', 'another package']) {
  test('relative image validation rejects ' + kind + ' even when other source files remain', t => {
    const f = fixture(t), target = kind === 'another package' ? 'pages/b/assets/image.png' : 'pages/a/assets/image.png';
    if (kind !== 'missing') f.write('miniprogram/' + target, 'fixture');
    if (kind.startsWith('excluded')) {
      f.config.packOptions.ignore.push({ type: kind === 'excluded file' ? 'file' : 'folder', value: kind === 'excluded file' ? target : 'pages/a/assets' });
      f.saveConfig();
      assert.ok(fs.existsSync(path.join(f.root, 'miniprogram', target)), 'excluded source is still archived on disk');
    }
    f.write('miniprogram/pages/a/index.wxml', `<image src="${kind === 'another package' ? '../b/assets/image.png' : 'assets/image.png'}"/>`);
    assert.throws(() => verify(f.root), kind === 'another package' ? /belongs to another package/ : /missing or excluded resource/);
  });
}

test('remote images stay external while both literal branches of a local image expression are checked', t => {
  const f = fixture(t);
  f.write('miniprogram/pages/a/index.wxml', `<image src="https://example.test/cover.png"/><image src='wxfile://temporary.png'/><image src="{{remoteUrl}}"/>`);
  assert.equal(verify(f.root).resourceReferences, 0);
  f.write('miniprogram/pages/a/assets/one.png', 'fixture');
  f.write('miniprogram/pages/a/index.wxml', `<image src="{{paid?'/pages/a/assets/one.png':'/pages/a/assets/two.png'}}"/>`);
  assert.throws(() => verify(f.root), /two\.png/);
});

for (const owner of ['main', 'pages/a']) {
  test(owner + ' keeps the agreed 128 KiB reserve after applying pack ignores', t => {
    const f = fixture(t), initial = verify(f.root), prefix = owner === 'main' ? '' : owner + '/';
    const size = LIMIT - RESERVE - initial.packages[owner];
    f.write('miniprogram/' + prefix + 'payload.bin', Buffer.alloc(size));
    f.write('miniprogram/' + prefix + 'archived.bin', Buffer.alloc(RESERVE));
    f.config.packOptions.ignore.push({ type: 'file', value: prefix + 'archived.bin' });
    f.saveConfig();
    assert.equal(verify(f.root).headroomBytes[owner], RESERVE, 'exactly the reserve is allowed; ignored archive is not counted');
    f.write('miniprogram/' + prefix + 'payload.bin', Buffer.alloc(size + 1));
    assert.throws(() => verify(f.root), /131071 bytes of headroom.*131072 bytes/);
    f.write('miniprogram/' + prefix + 'payload.bin', Buffer.alloc(LIMIT + 1));
    assert.throws(() => verify(f.root), /exceeds the 2 MiB project budget/);
  });
}

const app = require(path.join(MINI, 'app.json'));
const ownerOf = file => app.subPackages.find(pkg => file.startsWith(pkg.root + '/'))?.root || 'main';
const included = file => !excludedBy(file);
function images(nodes) { return nodes.flatMap(node => (node.tag === 'image' ? [node.attrs.src] : []).concat(images(node.children || []))); }
function checkImages(file, sources, expectedOwner) {
  assert.ok(sources.length, file + ': the tested branch must render images');
  return sources.map(src => {
    assert.equal(typeof src, 'string', file + ': image source is present');
    if (/^https:\/\//.test(src)) return src;
    const target = src.startsWith('/') ? src.slice(1) : path.posix.normalize(path.posix.join(path.posix.dirname(file), src));
    assert.ok(fs.existsSync(path.join(MINI, target)), file + ': missing ' + target);
    assert.ok(included(target), file + ': excluded from upload ' + target);
    assert.ok(ownerOf(target) === 'main' || ownerOf(target) === expectedOwner, file + ': cross-package image ' + target);
    return target;
  });
}

test('real guest, sales creation and engineering menus render included images without preloading another package', async () => {
  const { connect, render } = require('./role-page-runtime.cjs');
  const runtime = await connect();
  wx.loadSubpackage = () => { throw Error('Images cannot require preloading another subpackage'); };
  const guest = getCurrentPages().at(-1);
  const guestImages = checkImages('pages/home/index.wxml', images(render(guest.file, guest.data)), 'main');
  assert.ok(guestImages.includes('assets/home-engineer-icon.png'), 'dynamic engineering icon stays packed');
  assert.ok(guestImages.includes('assets/home-chart-icon.png'), 'dynamic management icon stays packed');
  const auth = require('../miniprogram/api/auth');
  auth.saveLogin({ accessToken: 'package-fixture', userId: 7 });
  auth.savePosts([{ postId: 11, userId: 7, orgId: 31, orgType: 'store', roleCode: 'engineer' }]);
  auth.switchPost(11);
  wx.request = () => {}; // Keep initial API loading state; the banner does not depend on API content.
  await runtime.callWxMethod('reLaunch', { url: '/pages/build/home/index' });
  const engineering = getCurrentPages().at(-1);
  assert.equal(engineering.route, 'pages/build/home/index');
  const rendered = checkImages('pages/build/home/index.wxml', images(render(engineering.file, engineering.data)), 'pages/build');
  assert.ok(rendered.includes('pages/build/assets/materials-banner.jpg'));
  assert.ok(!rendered.includes('assets/materials-banner.jpg'));
  auth.savePosts([{ postId: 22, userId: 7, orgId: 31, orgType: 'store', roleCode: 'sales' }]);
  auth.switchPost(22);
  await runtime.callWxMethod('reLaunch', { url: '/pages/home/index' });
  const sales = getCurrentPages().at(-1);
  assert.equal(sales.data.salesNative, true);
  // The deterministic renderer does not expand <include>; use the real included template with the page's real data.
  const salesTemplate = 'templates/sales-creation.wxml';
  const shortcuts = checkImages(salesTemplate, images(render(path.join(MINI, salesTemplate), sales.data)), 'main');
  for (const name of ['folder', 'works', 'tasks']) assert.ok(shortcuts.includes('assets/creation-' + name + '.png'));
  assert.ok(!shortcuts.includes('assets/creation-publish.png'), 'retired shortcut is not generated by the real page');
});

test('the real historical receipt renders its original record without retired cashier assets or actions', () => {
  const { render } = require('./role-page-runtime.cjs');
  const paymentFile = 'pages/workflow/commission/simulated-payment.wxml';
  const flat = nodes => nodes.flatMap(node => [node, ...flat(node.children || [])]);
  for (const status of ['PENDING', 'PAID']) {
    const nodes = render(path.join(MINI, paymentFile), { view:'receipt', paymentDetails:true,
      paymentOrder:{status,number:'原记录-7',submissionVersion:3,amountText:'¥1,000.00'} });
    assert.deepEqual(images(nodes), []);
    const all=flat(nodes),text=all.map(node=>node.text||'').join('');
    assert.match(text,/原记录-7/);assert.match(text,/V3/);assert.match(text,/1,000.00/);assert.match(text,/不计入实际收支/);
    assert.deepEqual(all.filter(node=>node.attrs?.bindtap).map(node=>node.attrs.bindtap),['togglePaymentDetails']);
  }
});

test('retired local reference-image cache remains stored while the old case entry follows the authorized API route', async () => {
  const { connect, render } = require('./role-page-runtime.cjs');
  const runtime = await connect(), auth = require('../miniprogram/api/auth');
  const businessKey = require('../miniprogram/utils/storage-keys').business;
  const reference = '/pages/workflow/assets/biz-reference-plan.jpg';
  const old = { version: 1, selected: 'archived-customer', customers: [{ id: 'archived-customer', plans: [{ sample: true, images: [reference] }] }] };
  wx.setStorageSync(businessKey, old);
  auth.saveLogin({ accessToken: 'package-legacy-cache', userId: 7 });
  auth.savePosts([{ postId: 11, userId: 7, orgId: 31, orgType: 'store', roleCode: 'sales' }]);
  auth.switchPost(11);
  const requests = [];
  wx.request = options => requests.push(options);
  await runtime.callWxMethod('reLaunch', { url: '/pages/workflow/explore/index?view=case&id=55' });
  const page = getCurrentPages().at(-1);
  assert.equal(page.route, 'design-migration/pages/library/detail');
  assert.ok(requests.some(request => request.url.endsWith('/franchise/design/flow')
    && request.data.method === 'GET' && request.data.path === '/cases/55'), 'the migrated page actually requests the API case through the existing design adapter');
  assert.ok(!images(render(page.file, page.data)).includes(reference));
  assert.ok(!JSON.stringify(page.data).includes('archived-customer'));
  assert.deepEqual(wx.getStorageSync(businessKey), old, 'package cleanup does not rewrite customer history');
  assert.equal(included(reference.slice(1)), false);
  assert.ok(fs.existsSync(path.join(MINI, reference)), 'original reference image stays archived in the repository');
});

test('all real pages and components register with only the files included in the upload', t => {
  // A registration against the working tree could silently load an excluded helper.
  const packed = fs.mkdtempSync(path.join(os.tmpdir(), 'zs-packed-mini-'));
  t.after(() => fs.rmSync(packed, { recursive: true, force: true }));
  fs.cpSync(MINI, packed, {
    recursive: true,
    filter: file => included(path.relative(MINI, file).split(path.sep).join('/'))
  });
  for (const name of [
    'budget-presentation', 'collection-commission', 'commission-attribution', 'customer-project-progress',
    'design-admin-workbench', 'design-finance-feedback', 'engineering-context', 'finance-workbench',
    'management-handover', 'page-visibility', 'performance', 'platform-loader', 'sales-todos'
  ]) {
    const file = 'utils/' + name + '.js';
    assert.ok(fs.existsSync(path.join(MINI, file)), file + ' remains available to fixtures');
    assert.equal(fs.existsSync(path.join(packed, file)), false, file + ' must not ship in main');
  }
  // Keep the WeChat globals and module cache isolated from the page runtime below.
  require('node:child_process').execFileSync(process.execPath, ['-e', `
    const fs = require('node:fs'), assert = require('node:assert/strict'), app = require('./app.json');
    const pages = app.pages.concat(app.subPackages.flatMap(p => p.pages.map(page => p.root + '/' + page)));
    const components = fs.readdirSync('.', { recursive: true })
      .filter(f => f.endsWith('.json') && require('./' + f).component)
      .map(f => f.slice(0, -5));
    for (const entry of [...pages, ...components]) {
      for (const ext of ['js', 'json', 'wxml', 'wxss']) {
        const file = entry + '.' + ext;
        assert.ok(fs.statSync(file).isFile(), 'missing in upload: ' + file);
      }
    }
    global.wx = { getStorageSync: () => '' };
    let registered = 0;
    global.App = global.Component = global.Page = () => registered++;
    for (const file of ['app', ...pages, ...components]) require('./' + file + '.js');
    assert.equal(registered, 1 + pages.length + components.length);
  `], { cwd: packed });
});

test('the finance workbench loads its private styles from its own package in the existing cascade', () => {
  const dir = 'pages/admin/finance-desk';
  const css = fs.readFileSync(path.join(MINI, dir, 'index.wxss'), 'utf8');
  const imports = [...css.matchAll(/@import\s*['"]([^'"]+)['"]/g)].map(match => path.posix.join(dir, match[1]));
  for (const [name, next] of [['project-books', 'book-layout'], ['finance-journey', 'ledger-ui']]) {
    const target = dir + '/' + name + '.wxss';
    const i = imports.indexOf(target);
    assert.ok(i >= 0, 'expected local import: ' + target);
    assert.equal(imports[i + 1], dir + '/' + next + '.wxss');
    assert.ok(included(target) && fs.existsSync(path.join(MINI, target)), target + ' must be packed');
    assert.equal(ownerOf(target), 'pages/admin');
    assert.equal(fs.existsSync(path.join(MINI, 'styles', name + '.wxss')), false, name + ' must not also ship in main');
  }
});
