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
  return { page, pickers, notices, checked, saved, dependencies, wx, switchSession: () => generation++,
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
      files: Array.from({length: 9}, (_, i) => ({ path: 'photo-' + i, size:1024 })) };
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

  test('runtime-14: 现场图限双路、乱序局部失败只补缺图且原序入单', async () => {
    const f = setup(), attempts = [];
    let active = 0, peak = 0;
    f.api.uploadVoucher = async path => {
      attempts.push(path);
      peak = Math.max(peak, ++active);
      await new Promise(resolve => setImmediate(resolve));
      active--;
      if (path === 'photo-1' && attempts.filter(p => p === path).length === 1) throw Error('timeout');
      return 'asset:' + path;
    };
    await f.begin();
    assert.equal(peak, 2);
    assert.equal(active, 0, '失败后必须收拢飞行中的上传');
    assert.equal(f.receipts.length, 0);
    await f.begin();
    assert.equal(attempts.filter(x => x === 'photo-0').length, 1);
    assert.equal(attempts.filter(x => x === 'photo-1').length, 2);
    assert.equal(attempts.filter(x => x === 'photo-2').length, 1);
    assert.deepEqual(f.receipts[0][3], f.form.files.map(x => 'asset:' + x.path));
    assert.equal(f.receipts.length, 1);
  });

  test('runtime-14: 现场拍照与聊天文件保留调度字节数，不把无大小文件假定为小图', async () => {
    const h=harness('pages/build/record/index');
    h.page.onLoad({id:'1',view:'node'});
    h.page.setData({siteEntry:true,form:{files:[]}});
    h.tap('upload',{key:'file'});h.pickers.sheet.success({tapIndex:0});
    h.pickers.media.success({tempFiles:[
      {tempFilePath:'/large.jpg',size:10*1024*1024},{tempFilePath:'/unknown.png'}
    ]});
    h.tap('upload',{key:'file'});h.pickers.sheet.success({tapIndex:1});
    h.pickers.chat.success({tempFiles:[{name:'small.png',path:'/small.png',size:65536}]});
    assert.deepEqual(Array.from(h.page.data.form.files,file=>file.size),[10*1024*1024,undefined,65536]);
  });

  test('runtime-14: 5MiB 边界可并发，超过、10MiB 与大小未知单路，按原序保存',async()=>{
    const f=setup(),MiB=1024*1024;
    const sizes=[1,5*MiB,5*MiB,5*MiB+1,2*MiB,10*MiB,undefined,1,2*MiB];
    f.form.files.forEach((file,i)=>file.size=sizes[i]);
    let active=0,peak=0;const pairs=[];
    f.api.uploadVoucher=async path=>{
      if(active)pairs.push(path);
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;return path;
    };
    await f.begin();
    assert.equal(peak,2);
    assert.deepEqual(pairs,['photo-2','photo-8']);
    assert.deepEqual(f.receipts[0][3],f.form.files.map(file=>file.path));
    assert.equal(f.receipts.length,1);
  });

  test('runtime-14: 三张 10MiB 全程单路，中断后原草稿保尺寸且不重传已确认图',async()=>{
    const f=setup(),requests=[];
    f.form.files.length=3;
    f.form.files.forEach(file=>file.size=10*1024*1024);
    let active=0,peak=0,fail=true;
    f.api.uploadVoucher=async path=>{
      requests.push(path);
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setImmediate(resolve));
      active--;
      if(path==='photo-1'&&fail){fail=false;throw Error('timeout');}
      return path;
    };
    await f.begin();
    assert.equal(f.receipts.length,0);
    assert.deepEqual(requests,['photo-0','photo-1']);
    assert.ok(f.page.data.form.files.every(file=>file.size===10*1024*1024));
    await f.begin();
    assert.equal(peak,1);
    assert.deepEqual(requests,['photo-0','photo-1','photo-1','photo-2']);
    assert.deepEqual(f.receipts[0][3],['photo-0','photo-1','photo-2']);
    assert.equal(f.receipts.length,1);
  });

  test('runtime-14: 上传间换岗不续传、不创建现场单', async () => {
    const f = setup(), attempts = [];
    f.api.uploadVoucher = async path => {
      attempts.push(path);
      await new Promise(resolve => setImmediate(resolve));
      f.nextSession();
      return path;
    };
    await f.begin();
    assert.equal(attempts.length, 1);
    assert.equal(f.receipts.length, 0);
  });

  test('现场图首张确认后换岗：不再启动下一对，不跨身份落单', async () => {
    const f=setup(), requests=[];
    f.api.uploadVoucher=async path=>{
      requests.push(path);
      if(path==='photo-1') {
        await new Promise(resolve=>setImmediate(resolve));
        f.nextSession();
      }
      return path;
    };
    await f.begin();
    assert.deepEqual(requests,['photo-0','photo-1','photo-2']);
    assert.equal(f.receipts.length,0);
  });

  test('runtime-14: 同一现场展开三次做在途去重、三路预览，换岗不回填', async () => {
    const { page, wx, dependencies, switchSession } = harness('pages/build/record/index');
    const photos=Array.from({length:9},(_,i)=>({assetId:String(i+1)}));
    page.id='42';page.recordScope=()=> 'same';page.data.nodeThumbnails={};
    wx.downloadFile=()=>{};
    let active=0,peak=0,started=0,writes=0;
    dependencies['../../../api/franchise/engineering'].assets={downloadTicket:async id=>{
      started++; peak=Math.max(peak,++active);
      return {downloadUrl:id};
    }};
    dependencies['../../../utils/b-asset-download']={downloadTicketFile:async({downloadUrl})=>{
      await new Promise(resolve=>setImmediate(resolve));active--;
      return {contentType:'image/jpeg',tempFilePath:'wxfile://'+downloadUrl};
    }};
    const set=page.setData.bind(page);
    page.setData=patch=>{writes++;set(patch);};
    await Promise.all([page.loadSitePhotos(photos),page.loadSitePhotos(photos),page.loadSitePhotos(photos)]);
    assert.equal(peak,3);
    assert.equal(started,9);
    assert.equal(Object.keys(page.data.nodeThumbnails).length,9);
    assert.ok(writes<=3);
    const oldProject=page.loadSitePhotos([{assetId:'12'}]);page.id='43';await oldProject;
    assert.equal(page.data.nodeThumbnails['12'],undefined);
    const oldEpoch=page.loadSitePhotos([{assetId:'11'}]);page.__accessEpoch=1;await oldEpoch;
    assert.equal(page.data.nodeThumbnails['11'],undefined);
    const old=page.loadSitePhotos([{assetId:'10'}]);switchSession();await old;
    assert.equal(page.data.nodeThumbnails['10'],undefined);
  });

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
