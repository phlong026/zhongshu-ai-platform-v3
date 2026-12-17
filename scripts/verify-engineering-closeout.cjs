const test = require('node:test');
const assert = require('node:assert/strict');
const {join} = require('node:path');
const {connect, render} = require('./role-page-runtime.cjs');

const id = '9007199254740993';
const path = '/pages/build/record/index?id=' + id;
const flush = async () => {
  for (let i = 0; i < 8; i++) await new Promise(resolve => setImmediate(resolve));
};

async function fixture(role = "engineer") {
  const runtime = await connect({lifecycles:true});
  const auth = require('../miniprogram/api/auth');
  const post = {postId:'91', userId:'7', orgId:'19', orgType:'store', roleCode:role,
    permissions:[]};
  auth.saveLogin({accessToken:'closeout-fixture', userId:'7'});
  auth.savePosts([post]); auth.switchPost(post.postId);
  const detail = {id, name:'林宅', status:'READY_DELIVER', managerUserId:'7', actualStartAt:'2026-11-20',
    nodes:[{id:'801', name:'竣工验收', status:'DONE', completedAt:'2026-11-25'}], closure:{}};
  const state = {detail, writes:[], modals:[], detailReads:0, post, auth, runtime, plans:[], stages:[
    {stage:'stage:41', stageId:'41', label:'主体进度款', expectedCents:1000, confirmedCents:1000, remainingCents:0, afterDelivery:false},
    {stage:'stage:42', stageId:'42', label:'交付后保留款', expectedCents:1000, confirmedCents:0, remainingCents:100, afterDelivery:true}
  ]};
  wx.showModal = options => state.modals.push(options);
  state.ticketRequests = [];
  wx.request = req => {
    const route = new URL(req.url).pathname;
    if (route.endsWith('/engineering-handover')) {
      state.packetReads = (state.packetReads || 0) + 1;
      return setImmediate(() => req.success({statusCode:200,data:{code:1099000002,msg:'无权查看客户移交资料'}}));
    }
    const send = data => setImmediate(() => req.success({statusCode:200, data:{code:0,data}}));
    if (req.method === 'POST' && route.endsWith('/download-tickets')) {
      state.ticketRequests.push(req);
      return;
    }
    if (route.endsWith('/projects/contract-filing')) {
      state.capabilityReads = (state.capabilityReads || 0) + 1;
      if (state.holdCapability) return void (state.releaseCapability = () => send(true));
      if (state.denyCapability) return setImmediate(() => req.success({statusCode:200,data:{code:403,msg:'无写权限'}}));
      return send(true);
    }
    if (req.method === 'POST') {
      const action = route.split('/').at(-1);
      state.writes.push({action, body:req.data, key:req.header['Idempotency-Key']});
      if (state.holdWrite) return void (state.releaseWrite = () => send({}));
      if (state.rejectWrite) return setImmediate(() => req.success({statusCode:200,data:state.rejectWrite}));
      if (state.timeout) return setImmediate(() => req.fail({errMsg:'request:fail timeout'}));
      if (state.rejectGate) {
        state.stages[0].confirmedCents = 800;
        state.stages[0].remainingCents = 200;
        return setImmediate(() => req.success({statusCode:200,data:state.gateEnvelope ||
          {code:1115000007,msg:'资金或材料门禁未满足'}}));
      }
      if (action === 'deliver') {
        detail.status = 'DELIVERED';
        Object.assign(detail.closure, {deliveredAt:req.data.date, recipient:req.data.recipient,
          fileAssetId:req.data.fileAssetId, ownerAssetId:req.data.ownerAssetId, deliverNote:req.data.note});
      } else if (action === 'settle') {
        Object.assign(detail.closure, {settledAt:req.data.date, settleNote:req.data.note, settleAssetId:req.data.assetId});
      } else if (action === 'archive') {
        detail.status = 'ARCHIVED';
        detail.closure.archivedAt = '2026-11-26';
      }
      return send({});
    }
    if (route.endsWith('/'+detail.id)) {
      state.detailReads++;
      return send(detail);
    }
    if (route.endsWith('/collections') && state.collectionsTimeout) return setImmediate(() => req.fail({errMsg:'request:fail timeout'}));
    if (route.endsWith('/collections') && state.denyCollections) {
      return setImmediate(() => req.success({statusCode:200,data:{code:403,msg:'无权访问该资源'}}));
    }
    if (route.endsWith('/collections')) return send({stages:state.stages, records:[], declarations:[],...state.roofCollections});
    if (route.endsWith('/materials/summary')) return send({plans:state.plans});
    if (route.endsWith('/settle-summary')) {
      state.settlementReads = (state.settlementReads || 0) + 1;
      return send({materialsTotalCents:1200, materialsPaidCents:800, materialsRemainingCents:400});
    }
    if (route.endsWith('/plan/history')) return send([{version:2,nodes:'[{"nodeIndex":1,"name":"原竣工验收","startDate":"2026-11-23","endDate":"2026-11-25","status":"DONE"}]'}]);
    return send([]);
  };
  state.open = async (view = 'closure') => {
    await runtime.callWxMethod('reLaunch',{url:path+'&view='+view});
    await flush();
    return getCurrentPages().at(-1);
  };
  state.screen = () => runtime.currentPage();
  return state;
}

test('财务可查直交工程的收支，旧版错误的移交标记也不会触发原件请求', async () => {
  const f = await fixture('finance-lead');
  Object.assign(f.detail, {handoverMode:'CUSTOMER_DIRECT', canReadHandover:true,
    customerId:'9', sourceCustomerHandoverId:'10', customerHandoverVersion:1,
    documents:[{kind:'CUSTOMER_HANDOVER', fileRef:'1101', name:'报价资料'}]});
  f.detail.closure.deliveredAt = '2026-11-25';
  for (const view of ['closure','payments','expenses','materials']) {
    const page = await f.open(view);
    assert.equal(page.data.error, '');
    assert.equal(page.data.p.id, id);
    assert.equal(page.data.docs.length, 0);
    assert.equal(page.data.p.documents.length, 0);
    assert.equal(page.data.externalHandoverUrl, '');
    assert.equal(f.packetReads || 0, 0);
    if (view === 'closure') {
      assert.equal(page.data.settle.materialsTotalText, '¥ 12');
      assert.equal(page.data.closureLedger, true);
      assert.equal(page.data.own, false);
    }
  }
});

test('在建项目款项、材料和费用不读取移交原件或结算，款项被拒时保留明确提示并清空旧项目', async () => {
  for (const role of ['finance','finance-lead']) {
    const f = await fixture(role);
    Object.assign(f.detail, {status:'IN_PROGRESS', handoverMode:'CUSTOMER_DIRECT', canReadHandover:true,
      customerId:'9', sourceCustomerHandoverId:'10', customerHandoverVersion:1});
    f.auth.savePosts([{...f.post, permissions:['franchise:engineering:query','franchise:fin:register']}]);
    for (const view of ['expenses','materials','payments']) {
      const page = await f.open(view);
      assert.equal(page.data.error,'');
      assert.equal(page.data.p.id,id);
    }
    assert.equal(f.packetReads || 0,0);
    assert.equal(f.settlementReads || 0,0);
    const toasts = [];
    wx.showToast = e => toasts.push(e.title);
    f.denyCollections = true;
    const page = getCurrentPages().at(-1);
    await page.refreshOnline();
    assert.equal(page.data.p,null);
    assert.match(page.data.error,/无权查看项目款项/);
    assert.deepEqual(toasts,[]);
    f.denyCollections = false;
    await page.refreshOnline();
    assert.equal(page.data.error,'');
    assert.equal(page.data.p.id,id);
  }
});

async function settlementFixture() {
  const f = await fixture('finance');
  Object.assign(f.detail.closure,{deliveredAt:'2026-11-25', settledAt:'2026-11-26', settleAssetId:'902'});
  const downloads = [], opened = [], toasts = [];
  wx.downloadFile = request => {
    downloads.push(request);
    return {onHeadersReceived(listener){listener({header:{'Content-Type':'application/pdf'}});}};
  };
  wx.getFileSystemManager = () => ({statSync:() => ({size:8}), readFileSync:() => '%PDF-1.4'});
  wx.openDocument = options => opened.push(options.filePath);
  wx.previewImage = options => opened.push(...options.urls);
  wx.showToast = options => toasts.push(options.title);
  const page = await f.open();
  const proof = await settlementProof(f);
  return {...f, page, proof, downloads, opened, toasts};
}

async function settlementProof(f) {
  const screen = await f.screen();
  if (!await screen.$('[data-settlement-proof]')) await (await screen.$('[data-step="settlement"]')).tap();
  const proof = await screen.$('[data-settlement-proof]');
  assert.ok(proof);
  return proof;
}

function respondToTicket(request, failed = false) {
  request.success({statusCode:200, data:failed
    ? {code:403, msg:'出票失败'}
    : {code:0, data:{downloadUrl:'/admin-api/franchise/assets/902/content?token=fixture'}}});
}

function respondToDownload(request, failed = false) {
  if (failed) request.fail({errMsg:'下载结算凭据失败'});
  else request.success({statusCode:200,tempFilePath:'receipt.pdf'});
}

test('财务点结算凭据只从当前项目申请查阅且不登记账目', async () => {
  const f = await settlementFixture();
  const preview = f.proof.tap();
  assert.deepEqual(f.ticketRequests.map(request => new URL(request.url).pathname),
    ['/admin-api/franchise/engineering/'+id+'/documents/902/download-tickets']);
  respondToTicket(f.ticketRequests[0]);
  await flush();
  assert.equal(f.downloads.length, 1);
  respondToDownload(f.downloads[0]);
  await preview;
  assert.deepEqual(f.opened, ['receipt.pdf']);
  assert.equal(f.page.data.error, '');
  await f.page.previewAsset({currentTarget:{dataset:{assetId:'903',settlementProof:true}}});
  assert.equal(f.ticketRequests.length, 1);
  assert.deepEqual(f.writes,[]);
});

const away = f => f.runtime.callWxMethod('navigateTo', {url:path+'&view=archive'});
const returnToSettlement = async f => {
  await away(f);
  await f.runtime.callWxMethod('navigateBack');
  await flush();
  assert.equal(getCurrentPages().at(-1), f.page);
  assert.equal(f.page.data.p.settlement.assetId, '902');
};

test('离页返回后再次点击当前结算凭据可以正常打开', async () => {
  const f = await settlementFixture();
  await returnToSettlement(f);
  const preview = (await settlementProof(f)).tap();
  assert.equal(f.ticketRequests.length, 1);
  respondToTicket(f.ticketRequests[0]);
  await flush();
  assert.equal(f.downloads.length, 1);
  respondToDownload(f.downloads[0]);
  await preview;
  assert.deepEqual(f.opened, ['receipt.pdf']);
});

const settlementContextChanges = [
  ['切岗', f => {
    const nextPost = {...f.post, postId:'92', roleCode:'engineer'};
    f.auth.savePosts([f.post, nextPost]);
    f.auth.switchPost(nextPost.postId);
  }],
  ['离页且仍然隐藏', away],
  ['离页返回同一页面', returnToSettlement],
  ['原页面卸载', async f => {
    assert.notEqual(await f.open(), f.page);
  }],
  ['切换项目且凭据编号相同', async f => {
    f.detail.id = '9007199254740995';
    f.page.onLoad({id:f.detail.id, view:'closure'});
    await f.page.refresh();
    assert.equal(f.page.data.p.id, f.detail.id);
    assert.equal(f.page.data.p.settlement.assetId, '902');
  }],
  ['刷新后当前结算凭据变更', async f => {
    f.detail.closure.settleAssetId = '903';
    await f.page.refresh();
    assert.equal(f.page.data.p.settlement.assetId, '903');
  }]
];

for (const [context, changeContext] of settlementContextChanges) {
  for (const stage of ['出票', '下载']) {
    for (const failed of [false, true]) {
      test(`${context}后忽略结算凭据的迟到${stage}${failed?'失败':'成功'}`, async () => {
        const f = await settlementFixture();
        const preview = f.proof.tap();
        assert.equal(f.ticketRequests.length, 1);
        const downloading = stage === '下载';
        if (downloading) {
          respondToTicket(f.ticketRequests[0]);
          await flush();
          assert.equal(f.downloads.length, 1, '切换前已开始下载');
        }
        await changeContext(f);
        const activePage = getCurrentPages().at(-1);
        const [previousError, activeError] = [f.page.data.error, activePage.data.error];
        if (downloading) respondToDownload(f.downloads[0], failed);
        else respondToTicket(f.ticketRequests[0], failed);
        await flush();
        assert.equal(f.downloads.length, downloading ? 1 : 0, '过期票据不能发起下载');
        await preview;
        assert.deepEqual(f.opened, []);
        assert.equal(f.page.data.error, previousError);
        assert.equal(activePage.data.error, activeError);
        assert.deepEqual(f.toasts, []);
      });
    }
  }
}

test('后段旧链接与主页入口都进入同页，并按服务器阶段展开', async () => {
  const f = await fixture();
  for (const view of ['closure&tab=archive', 'settlement', 'archive', 'delivery']) {
    const page = await f.open(view);
    assert.equal(page.data.view, 'closure');
    assert.equal(page.data.closureOpen, 'delivery');
    assert.deepEqual(page.data.closure.steps.map(step => step.key), ['delivery','settlement','archive']);
    assert.deepEqual(page.data.actions.map(row => row.action), ['deliver']);
  }
  f.detail.closure.deliveredAt = '2026-11-26';
  const page = await f.open('delivery');
  assert.equal(page.data.closureOpen, 'settlement');
  assert.deepEqual(page.data.actions.map(row => row.action), ['settle']);
});

test('地图权限为空的同一负责岗点按结算，缺说明和服务端拒绝时停在原页，成功后重进并归档', async () => {
  const f = await fixture('project-manager');
  f.detail.status = 'DELIVERED';
  f.detail.managerUserId = '8';
  f.detail.assignedEngineerUserId = f.post.userId;
  f.detail.closure.deliveredAt = '2026-11-25';
  f.stages[1].confirmedCents = f.stages[1].expectedCents;
  f.stages[1].remainingCents = 0;
  const toasts = [];
  wx.showToast = ({title}) => toasts.push(title);
  assert.equal((await f.open('overview')).data.hub.action.title, '登记工程结算');
  let page = await f.open();
  // An included WXML file must import the templates it calls.
  const form = render(join(__dirname,'../miniprogram/pages/build/record/closeout.wxml'),page.data);
  const markup = JSON.stringify(form,(key,value)=>key==='parent'?undefined:value);
  assert.match(markup, /"tag":"picker","attrs":\{"mode":"date"/);
  assert.match(markup, /"tag":"textarea","attrs":\{[^}]*"data-key":"note"/);
  const press = async () => (await (await f.screen()).$('.closeout-confirm')).tap();
  const confirm = async () => {
    await press();
    f.modals.shift().success({confirm:true});
    await flush();
  };
  assert.equal(page.data.own, true);
  await press();
  assert.equal(page.data.error, '请填写结算确认说明');
  assert.deepEqual(f.writes, []);
  page.setData({'form.note':'已复核净实收'});
  f.rejectWrite = {code:1115000009,msg:'请在交付后确认项目结算'};
  await confirm();
  assert.match(page.data.error, /尾段顺序不正确/);
  assert.equal(page.data.closureOpen, 'settlement');
  assert.equal(page.data.p.settlement, null);
  assert.equal(page.data.form.note, '已复核净实收');
  f.rejectWrite = null;
  await confirm();
  assert.equal(toasts.at(-1), '已在线保存');
  assert.equal(f.writes[0].key, f.writes[1].key);
  assert.equal(page.data.closureOpen, 'archive');
  page = await f.open('closure&tab=archive');
  assert.equal(page.data.p.settlement.note, '已复核净实收');
  await confirm();
  page = await f.open('closure&tab=archive');
  assert.equal(page.data.p.archived, true);
  assert.equal(page.data.own, false);
  assert.equal(await (await f.screen()).$('.closeout-confirm'), null);
  assert.deepEqual(f.writes.map(write => write.action), ['settle','settle','archive']);
});

test('即使工程读回成功，岗位写授权拒绝、同店非负责人和组织不匹配也都保持只读', async () => {
  const f = await fixture();
  f.detail.status = 'DELIVERED';
  f.detail.closure.deliveredAt = '2026-11-25';
  f.post.permissions = ['franchise:engineering:write'];
  f.auth.savePosts([f.post]);
  f.denyCapability = true;
  for (const detail of [{}, {managerUserId:'8'}, {managerUserId:'7',companyId:'20'}]) {
    Object.assign(f.detail,detail);
    const page = await f.open();
    assert.equal(page.data.p.delivery.date,'2026-11-25');
    assert.equal(page.data.own,false);
    assert.equal(await (await f.screen()).$('.closeout-confirm'),null);
    await page.performOnline('settle',{note:'越权'});
    f.denyCapability = false;
  }
  assert.equal(f.capabilityReads,1);
  assert.deepEqual(f.writes,[]);
});

test('切岗或离开并返回后，旧岗位写资格和旧结算回执不更新可见页面', async () => {
  const f = await fixture();
  f.detail.status = 'DELIVERED';
  f.detail.closure.deliveredAt = '2026-11-25';
  f.holdCapability = true;
  let page = await f.open();
  assert.equal(typeof f.releaseCapability,'function');
  const finance = {...f.post,postId:'92',roleCode:'finance'};
  f.auth.savePosts([f.post,finance]);
  f.auth.switchPost(finance.postId);
  f.releaseCapability();
  await flush();
  assert.equal(page.data.own,false);
  assert.equal(await (await f.screen()).$('.closeout-confirm'),null);

  f.auth.switchPost(f.post.postId);
  f.holdCapability = false;
  page = await f.open();
  page.setData({'form.note':'合成说明'});
  f.holdWrite = true;
  const toasts = [];
  wx.showToast = ({title}) => toasts.push(title);
  await (await (await f.screen()).$('.closeout-confirm')).tap();
  f.modals.shift().success({confirm:true});
  assert.equal(typeof f.releaseWrite,'function');
  await away(f);
  await f.runtime.callWxMethod('navigateBack');
  await flush();
  assert.equal(getCurrentPages().at(-1),page);
  f.releaseWrite();
  await flush();
  assert.deepEqual(toasts,[]);
  assert.equal(page.data.busy,false);
  assert.equal(page.data.closureOpen,'settlement');
});

test('开工、节点、材料和净实收缺项定位到当前工程，欠款不能由另一期超收抵销', async () => {
  const f = await fixture();
  f.detail.actualStartAt = null;
  f.detail.nodes[0].status = 'IN_PROGRESS';
  f.plans = [{materialPlanId:'51', nodeId:'801', lines:[{materialId:'52', supplyId:'53', name:'钢筋', remaining:4}]}];
  f.stages[0].confirmedCents = 750;
  f.stages[0].remainingCents = 250;
  f.stages.push({stage:'stage:43', stageId:'43', label:'上期已超收', expectedCents:500, confirmedCents:1000, remainingCents:0, afterDelivery:false});
  const page = await f.open('closure&tab=archive');
  const links = page.data.closure.blockers.map(row => row.url);
  assert.equal(links.length, 4);
  assert.ok(links.every(url => new URL(url,'https://local.invalid').searchParams.get('id') === id));
  assert.match(links[0], /view=start/);
  assert.match(links[1], /nodeId=801/);
  assert.match(links[2], /homeSupply=53/);
  assert.match(links[3], /installmentId=41/);
  assert.equal(page.data.closureOpen, 'delivery');
  await page.performOnline('deliver', {date:'2026-11-26',recipient:'业主',file:{path:'a.png'}});
  await page.performOnline('settle', {note:'越序'});
  await page.performOnline('archive', {});
  assert.deepEqual(f.writes, []);
});

test('后端已待交付时，历史停用节点不阻断工程交付', async () => {
  const f = await fixture();
  f.detail.nodes.push({id:'802',name:'历史节点',status:'PENDING',active:false});
  const page = await f.open();
  assert.deepEqual(page.data.closure.blockers, []);
  assert.deepEqual(page.data.actions.map(row=>row.action), ['deliver']);
});

test('同页逐步确认、上传两种凭据、超时同键重试并在归档后保留只读入口', async t => {
  const f = await fixture();
  const api = require('../miniprogram/api/franchise/engineering');
  t.mock.method(api, 'uploadVoucher', async file => file === '签收.png' ? '901' : '902');
  const page = await f.open();
  const confirm = async () => {
    const button = await (await f.screen()).$('.closeout-confirm');
    assert.ok(button);
    await button.tap();
    await button.tap();
    assert.equal(f.modals.length, 1);
    f.modals.shift().success({confirm:true});
    await flush();
  };
  page.setData({'form.date':'2026-11-26','form.recipient':'业主','form.file':{path:'签收.png'},'form.note':'钥匙已移交'});
  f.timeout = true;
  await confirm();
  assert.equal(page.data.closureOpen, 'delivery');
  f.timeout = false;
  await confirm();
  assert.ok(f.writes[0].key);
  assert.equal(f.writes[0].key, f.writes[1].key);
  assert.deepEqual(f.writes[1].body, {date:'2026-11-26',recipient:'业主',fileAssetId:'901',ownerAssetId:'901',note:'钥匙已移交'});
  assert.equal(page.data.closureOpen, 'settlement');
  assert.equal(page.data.form.note, '');
  page.setData({'form.date':'2026-11-26','form.note':'核对原账','form.file':{path:'结算.png'}});
  await confirm();
  assert.equal(f.writes[2].body.assetId, '902');
  assert.equal(page.data.p.settlement.assetId, '902');
  assert.equal(page.data.closureOpen, 'archive');
  await confirm();
  assert.equal(getCurrentPages().at(-1), page);
  assert.deepEqual(f.writes.map(write => write.action), ['deliver','deliver','settle','archive']);
  assert.equal(page.data.p.archived, true);
  assert.equal(page.data.p.delivery.ownerAssetId, '901');
  assert.equal(await (await f.screen()).$('.closeout-confirm'), null);
  assert.ok(await (await f.screen()).$('.closeout-documents'));
  await (await (await f.screen()).$('.closeout-plan-history')).tap();
  await flush();
  assert.deepEqual(page.data.closureHistory.rows.map(row=>[row.version,row.nodes[0].name]), [[2,'原竣工验收']]);
});

test('签收信息不足时不写入，后端拒绝交付后刷新缺款且停留原阶段', async t => {
  const f = await fixture();
  const api = require('../miniprogram/api/franchise/engineering');
  const upload = t.mock.method(api, 'uploadVoucher', async () => '901');
  const page = await f.open();
  page.setData({'form.date':'2026-11-24','form.recipient':'业主','form.file':{path:'签收.png'}});
  const press = async () => (await (await f.screen()).$('.closeout-confirm')).tap();
  await press();
  assert.match(page.data.error, /不能早于最后施工完成日期/);
  page.setData({'form.date':'2026-11-26','form.file':null});
  await press();
  assert.match(page.data.error, /请选择业主签收凭据/);
  assert.equal(f.modals.length, 0);
  assert.equal(upload.mock.callCount(), 0);
  page.setData({'form.file':{path:'签收.png'}});
  f.rejectGate = true;
  await press();
  f.modals.shift().success({confirm:true});
  await flush();
  assert.equal(f.writes.length, 1);
  assert.equal(page.data.closureOpen, 'delivery');
  assert.match(page.data.closure.blockers[0].url, /installmentId=41/);
  assert.equal(await (await f.screen()).$('.closeout-confirm'), null);
});


test('结构化交付错误兼容原提示和详情重读，并保留原供货事项', async t => {
  const f = await fixture();
  const api = require('../miniprogram/api/franchise/engineering');
  t.mock.method(api, 'uploadVoucher', async () => '901');
  const code = 1115000007;
  const msg = '门禁未满足（资金或材料条件未收齐）';
  const blockers = [{kind:'material',materialPlanId:'72',materialId:'73',supplyId:'74',
    name:'钢筋',spec:'HRB400',unit:'吨',requiredQuantity:10,qualifiedQuantity:4,shortfallQuantity:6}];
  f.gateEnvelope = {code,msg,data:{code,msg,blockers}};
  f.rejectGate = true;
  const page = await f.open();
  const readsBefore = f.detailReads;
  page.setData({'form.date':'2026-11-26','form.recipient':'业主','form.file':{path:'签收.png'}});
  await (await (await f.screen()).$('.closeout-confirm')).tap();
  f.modals.shift().success({confirm:true});
  await flush();
  assert.equal(f.detailReads, readsBefore + 1);
  assert.equal(page.data.error, '请先处理交付缺项');
  assert.equal(page.data.closureOpen, 'delivery');
  assert.match(page.data.closure.blockers[0].text, /钢筋.*HRB400.*差量 6 吨/);
  assert.match(page.data.closure.blockers[0].url, /planId=72.*homeSupply=74.*materialId=73/);
});

test('F07 历史约定核实后的待收仅供展示，交付操作沿用原登记门槛', async () => {
  const f = await fixture();
  const stage = {stage:'START', engineeringAgreement:true, agreementTermId:'31'};
  f.stages = [{...stage, expectedCents:'60000', confirmedCents:'40000', remainingCents:'20000',
    legacyDeliveryPending:false}];
  const page = await f.open();
  assert.deepEqual(page.data.actions.map(row=>row.action), ['deliver']);
  assert.match(page.data.closureFinance.note, /交付按原登记/);
  f.stages = [{...stage, engineeringAgreementNeedsReview:true, agreementExpectedCents:60000,
    legacyDeliveryPending:true}];
  const blocked = await f.open();
  assert.equal(blocked.data.closure.blockers.length, 1);
  assert.doesNotMatch(blocked.data.closure.blockers[0].text, /净实收|差额/);
  assert.deepEqual(f.writes, []);
});

test('F07 交付无核实回执仅提示核对原收据，不推断期数或改变交付门槛', async () => {
  const f = await fixture();
  f.stages = [{stage:'START',expectedCents:60000,confirmedCents:40000,remainingCents:20000}];
  f.detail.status = 'DELIVERED';
  f.detail.closure.deliveredAt = '2026-11-26';
  let page = await f.open();
  const tree=render(join('miniprogram','pages','build','record','index.wxml'),page.data);
  const visible=nodes=>nodes.map(node=>(node.text||'')+visible(node.children||[])).join('');
  assert.match(visible(tree),/收款 · 请核对原收据/);
  assert.doesNotMatch(visible(tree),/期待财务确认收齐|当前期次无待收余额/);
  assert.deepEqual(page.data.actions.map(row=>row.action),['settle']);

  f.detail.status = 'READY_DELIVER';
  f.detail.closure.deliveredAt = null;
  page = await f.open();
  assert.equal(page.data.installments[0].oldReceivableView,true);
  assert.equal(page.data.installments[0].collectible,true);
  assert.equal(page.data.closure.blockers.length,1);
  assert.deepEqual(page.data.actions,[]);
  assert.match(page.data.closure.blockers[0].text,/请核对原收据/);
  assert.doesNotMatch(page.data.closure.blockers[0].text,/净实收|差额/);
  assert.deepEqual(f.writes,[]);
});

test('B02 原合同缺失时保留原单核对入口，不误指为已欠款或待交付',()=>{
 const view=require('../miniprogram/pages/build/record/closeout');
 const rows=view.serverBlockers({code:1115000007,data:{blockers:[{kind:'payment-review'}]}},'101');
 assert.equal(rows.length,1);assert.match(rows[0].text,/原单/);assert.match(rows[0].url,/view=payments/);
});

test('B02 线上封顶撤回只在服务端同人同岗同工程同节点已核后恢复入口，提交仍以当次响应为准',async()=>{
 const f=await fixture();
 Object.assign(f.detail.nodes[0],{milestone:'TOPPING',nodeIndex:9,name:'主体封顶'});
 const check={projectId:id,nodeId:'801',userId:'7',postId:'91',cleared:true,reason:''};
 f.roofCollections={receivableView:'verified-v1',records:[{stage:'CAP_DONE',id:'901'}]};
 const open=()=>f.open('node&nodeId=801');
 assert.equal((await open()).data.canReopen,false);
 for(const invalid of [{cleared:false},{cleared:'true'},{reason:'未复核'},{projectId:'102'},{nodeId:'802'},{userId:'8'},{postId:'92'}]){
   f.roofCollections.toppingReopen={...check,...invalid};
   assert.equal((await open()).data.canReopen,false);
 }
 f.roofCollections.toppingReopen=check;
 f.roofCollections.receivableView='unknown';
 assert.equal((await open()).data.canReopen,false);
 f.roofCollections.receivableView='verified-v1';
 const page=await open();
 assert.equal(page.data.canReopen,true);
 f.rejectWrite={code:1115000003,msg:'封顶款未核清，请财务核对原单后再撤回'};
 await page.performOnline('node-reopen',{nodeId:'801',nodeReason:'记录需调整'},page.data.node);
 assert.match(page.data.error,/核对原单/);
 assert.equal(page.data.node.status,'已完成');
 const before=page.data.node;
 f.collectionsTimeout=true;
 await page.refreshOnline(false);
 await page.performOnline('node-reopen',{nodeId:'801',nodeReason:'记录需调整'},before);
 assert.equal(page.data.p,null);
 assert.deepEqual(f.writes.map(x=>x.action),['reopen']);
 const P=require('../miniprogram/utils/platform-engineering');
 assert.doesNotMatch(P.errorText(f.rejectWrite,'node-correct'),/核对原单/);
 assert.doesNotMatch(P.errorText({...f.rejectWrite,msg:'其他内部消息'},'node-reopen'),/其他内部消息/);
});
