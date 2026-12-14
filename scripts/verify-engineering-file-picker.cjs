const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

function harness(route) {
  const source = path.resolve(__dirname, '../miniprogram', route + '.js');
  const real = createRequire(source);
  const pickers = {};
  const notices = [];
  const checked = [], saved = [];
  let definition, generation = 1;
  let qualified = false;
  const post = { postId: '7', orgId: '9', userId: '11', tenantId: '1', orgType: 'store', roleCode: 'engineer',
    permissions: ['franchise:engineering:write'] };
  const wx = {
    showActionSheet: value => pickers.sheet = value,
    chooseMedia: value => pickers.media = value,
    chooseMessageFile: value => pickers.chat = value,
    saveFile: value => value.success({ savedFilePath: '/saved' + value.tempFilePath }),
    showToast: value => notices.push(value.title),
    getStorageSync() {}
  };
  const dependencies = {
    '../../../api/http': { token: () => 'test', currentPostId: () => post.postId, sessionGuard() {
      const current = generation;
      return () => generation === current;
    } },
    '../../../api/auth': { currentApiPost: () => post },
    '../../../utils/api-scope': () => String(generation),
    '../../../utils/sample-files': { release: () => true, displayFile: file => file },
    '../../../api/franchise/engineering': {
      projects: { get: async () => ({ id: '1', managerUserId: '11', status: 'IN_PROGRESS' }) },
      uploadVoucher: async (path, type) => { saved.push([path,type]); return '100'; },
      materials: {
        summary: async () => ({ projectId: '1', plans: [{ materialPlanId: '2', lines: [
          { materialId: '3', supplyId: '4', availableQuantity: 0, consumedQuantity: 0, movements: [],
            receipts: [{id:'6',quality:'REJECTED',qualified}], pendingReships: [{ id: '5' }] }
        ] }] }),
        async arrival(supply, body) { saved.push([supply,body]); qualified = true; }
      }
    }
  };
  dependencies[route.includes('/record/') ? '../material-flow/entry' : './entry'] = {
    async validatePhoto(file, name) {
      checked.push([file, name]);
      if (file.endsWith('.pdf')) throw Error('请选择 JPG 或 PNG 图片');
      return 'png';
    }
  };
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), { Page: value => definition = value, wx,
    require: name => dependencies[name] || real(name) });
  const page = { ...definition, data: structuredClone(definition.data), setData(patch) {
    for (const [key, value] of Object.entries(patch)) {
      const [parent, child] = key.split('.');
      if (child) (this.data[parent] ||= {})[child] = value;
      else this.data[parent] = value;
    }
  } };
  const wxml = fs.readFileSync(source.replace(/\.js$/, '.wxml'), 'utf8');
  return { page, pickers, notices, checked, saved, switchSession: () => generation++,
    tap(handler, dataset = {}) {
      assert.ok(wxml.includes('bindtap="' + handler + '"'));
      return page[handler]({ currentTarget: { dataset } });
    } };
}

test('工程到货从相册或聊天选择，非取消错误保留原凭据，重选成功清提示且限图片', async () => {
  const h = harness('pages/build/record/index');
  h.page.onLoad({ id: '1', view: 'material', planId: '2' });
  assert.equal(h.page.data.view, 'material');
  const pick = index => {
    h.tap('upload', { key: 'file' });
    h.pickers.sheet.success({ tapIndex: index });
    return index === 0 ? h.pickers.media : h.pickers.chat;
  };
  await pick(0).success({ tempFiles: [{ tempFilePath: '/first.png' }] });
  const initial = h.page.data.form.file;
  assert.equal(initial.path, '/saved/first.png');
  pick(0).fail({ errMsg: 'chooseMedia:fail cancel' });
  pick(1).fail({ errMsg: 'chooseMessageFile:fail cancel' });
  assert.deepEqual(h.notices, []);
  pick(0).fail({ errMsg: 'chooseMedia:fail auth deny' });
  assert.match(h.notices.at(-1), /相册或相机权限/);
  const chat = pick(1);
  assert.deepEqual(Array.from(chat.extension), ['jpg', 'jpeg', 'png']);
  chat.fail({ errMsg: 'chooseMessageFile:fail system error' });
  assert.match(h.notices.at(-1), /从微信聊天重新选择/);
  assert.equal(h.page.data.form.file, initial);
  await pick(1).success({ tempFiles: [{ path: '/wrong.pdf', name: 'wrong.pdf' }] });
  assert.equal(h.page.data.form.file, initial);
  await pick(1).success({ tempFiles: [{ path: '/second.png', name: 'second.png' }] });
  assert.equal(h.page.data.form.file.path, '/saved/second.png');
  assert.equal(h.page.data.error, '');
  const stale = pick(0);
  h.switchSession();
  const toastCount = h.notices.length;
  stale.fail({ errMsg: 'chooseMedia:fail auth deny' });
  assert.equal(h.notices.length, toastCount);
});

test('补发原单的照片控件保留原图，取消不提示，失败指引查相册权限，重选成功', async () => {
  const h = harness('pages/build/material-flow/index');
  h.page.onLoad({ project: '1', plan: '2', material: '3' });
  await h.page.onShow();
  h.tap('pickReship', { id: '5' });
  assert.equal(h.page.data.selectedReship, '5');
  const pick = () => { h.tap('choosePhoto'); return h.pickers.media; };
  await pick().success({ tempFiles: [{ tempFilePath: '/first.png' }] });
  pick().fail({ errMsg: 'chooseMedia:fail cancel' });
  assert.equal(h.page.data.error, '');
  assert.deepEqual(h.notices, []);
  pick().fail({ errMsg: 'chooseMedia:fail auth deny' });
  assert.match(h.page.data.error, /相册或相机权限/);
  assert.equal(h.page.data.photo, '/first.png');
  assert.deepEqual(Array.from(pick().mediaType), ['image']);
  await pick().success({ tempFiles: [{ tempFilePath: '/new.png' }] });
  assert.equal(h.page.data.photo, '/new.png');
  assert.equal(h.page.data.error, '');
});

test('质检复验照片失败有提示，取消保留前图，重选后按原收货单保存并回读', async () => {
  const h = harness('pages/build/issues/index');
  h.page.onLoad({project:'1',supply:'4',receipt:'6'});
  await h.page.load();
  assert.equal(h.page.data.editable,true);
  const pick = () => { h.tap('photo'); return h.pickers.media; };
  assert.deepEqual(Array.from(pick().mediaType),['image']);
  pick().success({tempFiles:[{tempFilePath:'/first.png'}]});
  pick().fail({errMsg:'chooseMedia:fail cancel'});
  assert.deepEqual(h.notices,[]);
  pick().fail({errMsg:'chooseMedia:fail auth deny'});
  assert.match(h.notices.at(-1),/相册或相机权限/);
  assert.equal(h.page.data.photo,'/first.png');
  pick().success({tempFiles:[{tempFilePath:'/retry.png'}]});
  assert.equal(h.page.data.error,'');
  h.page.input({currentTarget:{dataset:{field:'note'}},detail:{value:'隔离复验'}});
  await h.tap('save',{action:'quality'});
  assert.equal(h.page.data.selected.status,'已验收');
  assert.equal(h.page.data.editable,false);
  assert.deepEqual(JSON.parse(JSON.stringify(h.saved)), [
    ['/retry.png','ENG_SITE_PHOTO'],
    ['4',{qualityResolution:{receiptId:'6',note:'隔离复验',fileAssetId:'100'}}]
  ]);
});

// Site-record upload retries share this existing engineering file-picker suite.
{
  const test = require('node:test');
  const assert = require('node:assert/strict');
  const Site = require('../miniprogram/pages/build/record/site-record');

  function setup() {
    let gen = 1, failed = false, lost = false;
    const uploads = [], receipts = [];
    const http = { currentPostId: () => 1, sessionGeneration: () => gen, token: () => '' };
    const form = { date: '2026-12-14', note: '基础检查',
      files: Array.from({length: 9}, (_, i) => ({ path: 'photo-' + i })) };
    const view = () => ({ view:'node', own:true, node:{id:'3'}, actions:[{action:'site'}],
      form:{...form}, fileNames:{}, siteRecords:[] });
    const page = { id:'2', __identity:'1:1', data:view(),
      setData(values) { Object.assign(this.data, values); },
      fail(message) { throw Error(message); },
      async refreshOnline() { this.data = view(); Site.reconcile(this, this.data, {id:'2'}, http); } };
    const api = {
      async uploadVoucher(path) {
        uploads.push(path);
        if (!failed && path === 'photo-8') { failed = true; throw Error('timeout'); }
        return path;
      },
      site: { async create(...args) {
        receipts.push(args);
        if (lost) { lost = false; throw Error('response lost'); }
        return { records: [], createdId: '123' };
      } }
    };
    return { uploads, receipts, page, http, api, form,
      begin: () => Site.begin(page, http, api, page.data.form, page.data.node),
      lose: () => { lost = true; },
      nextSession: () => { gen++; page.__identity = '1:' + gen; page.__siteContext = ''; } };
  }

  test('partial retry transmits only the missing attachment and creates once in original order', async () => {
    const f = setup();
    await f.begin();
    assert.equal(f.receipts.length, 0);
    assert.equal(f.page.data.form.files.length, 9);
    await f.begin();
    const paths = f.form.files.map(row => row.path);
    assert.deepEqual(f.uploads, [...paths, paths[8]]);
    assert.equal(f.receipts.length, 1);
    assert.deepEqual(f.receipts[0][3], paths);
  });

  test('changing a picture or the session prevents reuse of prior upload IDs', async () => {
    for (const change of [
      f => { f.page.data.form.files = [{path:'replacement'}, ...f.form.files.slice(1)]; },
      f => f.nextSession()
    ]) {
      const f = setup();
      await f.begin();
      change(f);
      await f.begin();
      assert.equal(f.uploads.length, 18);
      assert.equal(f.receipts.length, 1);
    }
  });

  test('lost create reply retries the same body and key without more uploads', async () => {
    const f = setup();
    await f.begin();
    f.lose();
    await f.begin();
    assert.equal(f.page.data.siteCanRetry, true);
    await Site.retry(f.page, f.http, f.api);
    assert.equal(f.uploads.length, 10);
    assert.equal(f.receipts.length, 2);
    assert.deepEqual(f.receipts[0], f.receipts[1]);
  });
}
