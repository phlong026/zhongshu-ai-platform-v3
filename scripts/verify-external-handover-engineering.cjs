const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), vm = require('node:vm'), { createRequire } = require('node:module');
global.wx = { getStorageSync: () => '', getSystemInfoSync: () => ({}) };
const { projectView } = require('../miniprogram/utils/platform-engineering');
const root = path.resolve(__dirname, '..'), copy = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; }
function load(file, mocks, globals = {}) { const filename = path.join(root, file), real = createRequire(filename), module = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), { module, require: name => name in mocks ? mocks[name] : real(name), ...globals }, { filename }); return module.exports; }
function bundle() { return { detail: { id: '55', name: '本店工程', handoverMode: 'EXTERNAL', canReadHandover: true, sourceCommissionId: '91', externalHandoverVersion: 2, contractAssetId: '700', nodes: [],
  documents: ['900719925474099999', '101', '102', '103'].map((fileRef, index) => ({ name: ['外部设计成果', '外部施工图', '专业审核依据', '客户确认凭据'][index], fileRef })) } }; }
function response() { return { commissionId: '91', projectId: '55', mode: 'EXTERNAL', packets: [{ version: 2, status: 'ACCEPTED', files: ['RESULT', 'DRAWING', 'REVIEW', 'CONFIRMATION'].map((slot, index) => ({ slot, assetId: ['900719925474099999', '101', '102', '103'][index], title: slot })) }] }; }
function harness(options = {}) {
  let definition, generation = 1, sequence = 0; const h = { calls: [], previews: [], notices: [], state: response(), bundle: bundle(), overrides: options };
  const post = { postId: '8', userId: '8', orgId: '9', orgType: 'store', roleCode: 'engineer' };
  const http = { get: async url => { h.calls.push(['GET', url]); return options.get ? options.get(url) : copy(h.state); },
    post: async (...args) => { h.calls.push(['POST', ...args]); return options.post ? options.post(...args) : { downloadUrl: 'https://store.test/authorized' }; },
    token: () => 'token', currentPostId: () => post.postId, sessionGeneration: () => generation,
    sessionGuard: () => { const g = generation; return () => g === generation; }, requestGuard: () => { const s = ++sequence, g = generation; return () => s === sequence && g === generation; } };
  const globals = { wx: { showToast: value => h.notices.push(value), previewImage: value => h.previews.push(value), openDocument: value => h.previews.push(value) } };
  const helper = load('miniprogram/pages/build/external-handover.js', { '../../api/http': http, '../../utils/api-scope': () => 'scope-' + generation,
    '../../utils/b-asset-download': { downloadTicketFile: options.download || (async () => ({ tempFilePath: '/scope-file.pdf', contentType: 'application/pdf' })) } }, globals);
  const P = { loadProject: () => options.loadProject ? options.loadProject() : Promise.resolve(copy(h.bundle)),
    recordView: options.recordView || (value => { const p = projectView(value.detail); return { p, docs: p.documents, form: {}, fields: [], actions: [], links: [], events: [], collections: [] }; }),
    online: () => true, errorText: error => String(error.msg || error.message || 'failed'), idemFingerprint: () => 'stable', perform: options.perform || (async () => ({})) };
  const documents = load('miniprogram/pages/build/record/documents.js', { '../../../api/http': http, '../external-handover': helper,
    '../../../api/franchise/commission': load('miniprogram/api/franchise/commission.js', {'../http':http}),
    '../../../utils/b-asset-download': { downloadTicketFile: options.download || (async () => ({tempFilePath:'/project.pdf',contentType:'application/pdf'})) } }, {...globals,console});
  const mocks = { './documents': documents, '../../../utils/platform-engineering': P, '../external-handover': helper, '../../../api/http': http,
    '../../../api/auth': { currentApiPost: () => post }, '../../../utils/view-container': { makeFormHandlers: () => ({}) },
    '../../../api/franchise/engineering': { cameras: { list: async () => [] }, assets: { downloadTicket: async id => { h.calls.push(['GENERIC', id]); return { downloadUrl: 'https://store.test/generic' }; } } },
    '../../../utils/organization': { has: () => false }, '../../../utils/account': { localDate: () => '2026-11-25' } };
  load('miniprogram/pages/build/record/index.js', mocks, { ...globals, Page: value => definition = value });
  h.page = { ...definition, id: '55', data: copy(definition.data), setData(value) { Object.assign(this.data, copy(value)); } };
  h.switchPost = changes => Object.assign(post, changes);
  h.page.data.view = 'documents'; h.open = () => h.page.refreshOnline(true); h.helper = helper; h.switchSession = () => { generation++; }; return h;
}

test('real projectView numeric fileRef is rebound through authorized accepted packet without numeric coercion or generic URL', async () => {
  const h = harness(); assert.equal(projectView(h.bundle.detail).documents[0].file.assetId, undefined); await h.open();
  const docs = h.page.data.docs; assert.equal(docs.length, 5); assert.equal(docs[0].file.assetId, '900719925474099999');
  assert.equal(docs[0].file.externalVersion, 2); assert.equal(docs[0].file.slot, 'RESULT'); assert.equal(docs[0].file.commissionId, '91');
  assert.equal(docs[4].file.assetId, '700'); assert.equal(docs[4].file.externalHandover, undefined); assert.equal(h.page.data.externalHandoverVersion, 2);
  await h.page.preview({ currentTarget: { dataset: { file: docs[0].file } } });
  assert.deepEqual(h.calls.filter(row => row[0] === 'POST'), [['POST', '/franchise/commissions/91/external-handover/versions/2/assets/RESULT/download-tickets']]);
  assert.equal(h.calls.some(row => row[0] === 'GENERIC'), false); assert.equal(h.calls.filter(row => row[0] === 'GET').length, 2); assert.equal(h.previews.length, 1);
});

test('mismatched project/version/file scope clears the old project and refuses any fallback download', async () => {
  for (const mutate of [h => h.state.projectId = '56', h => h.state.packets[0].version = 3, h => h.bundle.detail.documents[0].fileRef = '999', h => h.bundle.detail.documents[0].fileRef = 900719925474099999]) {
    const h = harness(); h.page.data.p = { name: 'old private project' }; h.page.data.form = { note: 'old draft' }; mutate(h); await h.open();
    assert.equal(h.page.data.p, null); assert.deepEqual(h.page.data.form, {}); assert.equal(h.page.data.docs?.length || 0, 0); assert.equal(h.calls.some(row => row[0] === 'POST' || row[0] === 'GENERIC'), false);
  }
  const h = harness(); await h.open(); await h.page.previewAsset({ currentTarget: { dataset: { assetId: '900719925474099999' } } }); assert.equal(h.calls.some(row => row[0] === 'GENERIC' || row[0] === 'POST'), false);
});

test('engineering transfer while bytes are downloading causes fresh authorization to clear the entire private page', async () => {
  const h = harness({ download: async () => { h.overrides.get = async () => { throw { code: 404, msg: '工程已转交' }; }; return { tempFilePath: '/old.pdf', contentType: 'application/pdf' }; } });
  await h.open(); h.page.data.expenseRows = [{ amount: 'private' }]; h.page.data.samplePreview = { text: 'old private note' };
  await h.page.previewAsset({ currentTarget: { dataset: h.page.data.docs[1].file } });
  assert.equal(h.previews.length, 0); assert.equal(h.page.data.p, null); assert.equal(h.page.data.docs.length, 0); assert.equal(h.page.data.expenseRows.length, 0); assert.equal(h.page.data.samplePreview, null); assert.equal(h.page.data.externalHandoverUrl, '');
});

test('late project read and write cannot repopulate cleared data after same-session scope revocation', async () => {
  const h = harness(); await h.open(); const reading = deferred(); h.overrides.loadProject = () => reading.promise; const request = h.page.refreshOnline(false);
  h.helper.clear(h.page, '工程资料权限已变化'); reading.resolve(copy(h.bundle)); await request;
  assert.equal(h.page.data.p, null); assert.equal(h.page.data.docs.length, 0);
  const write = deferred(), writer = harness({ perform: () => write.promise }); await writer.open(); const pending = writer.page.performOnline('expense-register', { note: 'old' });
  writer.helper.clear(writer.page, '工程已转交'); write.resolve({}); await pending; assert.equal(writer.page.data.p, null); assert.equal(writer.notices.length, 0); assert.equal(writer.page.data.busy, false);
});

test('revoking external documents also invalidates a pending formal payment-plan command', async () => {
  const h = harness(), write = deferred(); await h.open();
  const payment = load('miniprogram/pages/build/payment-plan.js', {
    '../../api/http': {}, '../../api/franchise/engineering': { plan: { prepare: () => write.promise } }
  }, { wx: { showToast: value => h.notices.push(value) } });
  h.page.__paymentPending = { action: 'prepare', projectId: '55', body: { paymentPlanVersion: 3 }, key: 'original-key', alive: () => true };
  const pending = payment.retry(h.page), previousRead = h.page.__paymentRead;
  assert.equal(h.page.data.busy, true);
  h.helper.clear(h.page, '工程资料权限已变化');
  assert.equal(h.page.__paymentPending, null); assert.ok(h.page.__paymentRead > previousRead);
  write.resolve({ id: '55' }); await pending;
  assert.equal(h.page.data.p, null); assert.equal(h.page.data.busy, false); assert.equal(h.notices.length, 0);
});

test('switching roles or hiding before authorized bytes arrive never opens the previous file', async () => {
  for (const hide of [false, true]) {
    const download = deferred(), h = harness({ download: () => download.promise }); await h.open(); const pending = h.page.previewAsset({ currentTarget: { dataset: h.page.data.docs[0].file } }); await tick();
    if (hide) h.page.onHide(); else h.switchSession(); download.resolve({ tempFilePath: '/late.pdf', contentType: 'application/pdf' }); await pending;
    assert.equal(h.previews.length, 0); assert.equal(h.calls.filter(row => row[0] === 'GET').length, 1);
  }
});

test('legacy engineering projects do not request external handover or change dispatch-scoped files', async () => {
  const h = harness(); h.bundle.detail.handoverMode = 'LEGACY'; h.bundle.detail.documents = [{ name: '历史施工图', fileRef: JSON.stringify({ assetId: '11', commissionId: '91', dispatchSeq: 2, slot: 'DRAWING' }) }];
  await h.open(); assert.deepEqual(h.calls,[['GET','/franchise/engineering/55/payment-plan?includeDocuments=true']]); assert.equal(h.page.data.docs[0].file.dispatchSeq, 2); assert.equal(h.page.data.externalHandoverUrl, '');
});

function directProject(h) {
  h.bundle.detail = {...h.bundle.detail,handoverMode:'CUSTOMER_DIRECT',customerId:'77',sourceCommissionId:null,
    sourceCustomerHandoverId:'91',customerHandoverVersion:2,documents:[
      {kind:'CUSTOMER_HANDOVER',name:'设计文件',fileRef:'900719925474099999'},
      {kind:'CUSTOMER_HANDOVER',name:'报价文件',fileRef:'102'},
      {kind:'MANUAL',name:'现场笔记',fileRef:JSON.stringify({text:'原工程的笔记'})}
    ]};
  h.state={mode:'DIRECT',projectId:'55',customerId:'77',packets:[{version:2,status:'ACCEPTED',
    designFiles:[{assetId:'900719925474099999',title:'图纸.pdf',stepCode:'HOUSE_SELECTION'}],
    quoteFiles:[{assetId:'102',title:'报价.pdf',stepCode:'QUOTATION'}]
  }]};
}
test('工程待接收及已建档项目直接打开本客户移交，原件使用已接收版本的下载权限',async()=>{
  const route=require('../miniprogram/utils/home-source-url');
  assert.equal(route({source_type:'customer_handover',source_id:'91',customer_id:'77'},'engineering'),'/pages/external-handover/index?customerId=77');
  assert.equal(route({source_type:'customer_handover',source_id:'91'},'engineering'),'');
  const h=harness();directProject(h);await h.open();
  const docs=h.page.data.docs;
  assert.equal(h.page.data.externalHandoverUrl,'/pages/external-handover/index?customerId=77');
  for (const doc of docs.slice(0,2)) await h.page.preview({currentTarget:{dataset:{file:doc.file}}});
  assert.deepEqual(h.calls.filter(row=>row[0]==='POST').map(row=>row[1]),[
    '/franchise/customers/77/engineering-handover/versions/2/materials/HOUSE_SELECTION/assets/900719925474099999/download-tickets',
    '/franchise/customers/77/engineering-handover/versions/2/materials/QUOTATION/assets/102/download-tickets'
  ]);
  assert.equal(h.previews.length,2);assert.ok(!h.calls.some(row=>row[0]==='GENERIC'));
  assert.equal(docs[2].file.text,'原工程的笔记');assert.equal(docs[3].file.assetId,'700');
});
test('工程档案用八步原件的真实类型打开表格，DXF 不进入图片或 PDF 预览',async()=>{
  const requests=[];
  const h=harness({download:async options=>{
    requests.push(options);
    return {tempFilePath:'/private',contentType:requests.length===1?'application/vnd.ms-excel':'image/vnd.dxf'};
  }});
  directProject(h);
  await h.open();
  for(const row of h.page.data.docs.slice(0,2)) await h.page.preview({currentTarget:{dataset:{file:row.file}}});
  assert.equal(h.previews[0].fileType,'xls');
  assert.equal(h.previews.length,1);
  assert.match(h.page.data.error,/图纸|CAD/);
  assert.deepEqual(requests.map(r=>r.timeout),[120000,120000]);
  assert.ok(!h.calls.some(row=>row[0]==='GENERIC'));
});
test('直接移交只暴露有权访问的原件，其他客户和未接受的版本不会打开',async()=>{
  const h=harness();directProject(h);h.bundle.detail.canReadHandover=false;await h.open();
  assert.equal(h.calls.length,0);assert.equal(h.page.data.externalHandoverUrl,'');
  assert.deepEqual(h.page.data.docs.map(doc=>doc.name),['现场笔记','工程合同附件']);
  for(const change of [h=>h.state.customerId='78',h=>h.state.packets[0].status='RETURNED',h=>h.state.packets[0].designFiles=[]]){
    const h=harness();directProject(h);await h.open();const file=h.page.data.docs[0].file;
    change(h);await h.page.preview({currentTarget:{dataset:{file}}});
    assert.equal(h.previews.length,0);assert.equal(h.page.data.p,null);
  }
});

test('limited engineering detail keeps basic project visible while missing/false canReadHandover never reads or shows packet files', async () => {
  for (const permission of [false, undefined]) {
    const h = harness(); h.bundle.detail.canReadHandover = permission; h.bundle.detail.contractAssetId = null;
    await h.open(); assert.equal(h.page.data.p.name, '本店工程'); assert.equal(h.page.data.docs.length, 0); assert.equal(h.page.data.p.documents.length, 0);
    assert.equal(h.page.data.externalHandoverUrl, ''); assert.equal(h.calls.length, 0);
  }
});

function acceptedTerms() {
  return { source:'CONTRACT', customerId:'77', companyId:'9', contractId:'800', contractPlanVersion:3,
    revision:5, totalCents:20000, stages:[{sequence:1,label:'签约款',amountCents:20000,trigger:'ON_SIGN'}] };
}
function contractSection() {
  return {code:'CONTRACT', recordId:'800', occurredOn:null, files:[{assetId:'701',title:'施工合同原件'}]};
}
test('设计委托工程按已接收版本展示签约原件和付款快照，原件使用随包业务资料票据', async () => {
  const h=harness(), accepted=h.state.packets[0];
  Object.assign(h.bundle.detail,{customerId:'77',saleContractId:'800'});
  accepted.businessMaterials={sections:[contractSection()]};
  accepted.paymentPlan=acceptedTerms();
  accepted.note='施工交底采用本版建筑图';
  accepted.drawingVersion='施工图 V3';
  h.state.submissionTerms={plan:{...acceptedTerms(),contractPlanVersion:9}};
  await h.open();
  const {groups,source,plan}=h.page.data.materialsView;
  assert.equal(source,'设计委托移交');
  assert.equal(h.page.data.materialsView.handoverTitle,'工程移交');
  assert.deepEqual(groups.map(group=>group.title),['合同与付款计划','设计图纸','测量与交底','其他资料']);
  assert.equal(plan.version,3);
  assert.match(groups[1].rows.find(row=>row.file.slot==='DRAWING').meta,/施工图 V3/);
  assert.equal(plan.rows[0].amountText,'200.00');
  assert.ok(groups[2].rows.some(row=>row.file.text===accepted.note));
  const original=groups[0].rows.find(row=>row.file.assetId==='701');
  await h.page.preview({currentTarget:{dataset:{file:original.file}}});
  assert.deepEqual(h.calls.filter(row=>row[0]==='POST').map(row=>row[1]),
    ['/franchise/commissions/91/external-handover/versions/2/business-materials/CONTRACT/701/download-tickets']);
  assert.equal(h.previews.length,1);
});

test('直接移交保留正式设计及报价来源，历史工程资料保留原文和已登记的版本', async () => {
  const h=harness();directProject(h);
  h.bundle.detail.documents[2].version='原卷 2019';
  h.state.packets[0].businessMaterials={sections:[contractSection(),{code:'MEASUREMENT',occurredOn:[2026,11,12],files:[{assetId:'709',title:'现场测量原件'}]}]};
  h.state.packets[0].designFiles[0].versionLabel='已确认方案 V6';
  h.bundle.detail.documents.push({kind:'CUSTOMER_HANDOVER',fileRef:'709',name:'现场测量原件'});
  await h.open();
  const view=h.page.data.materialsView;
  assert.equal(view.source,'业务直接移交');
  assert.equal(view.handoverTitle,'业务移交');
  assert.equal(view.groups[1].rows[0].file.assetId,'900719925474099999');
  assert.match(view.groups[1].rows[0].meta,/已确认方案 V6/);
  assert.equal(view.groups[2].rows[0].date,'2026-11-12');
  assert.equal(view.groups[3].rows[0].file.assetId,'102');
  assert.equal(view.legacy[0].meta,'原卷 2019');
  assert.equal(view.legacy[0].file.text,'原工程的笔记');
});

test('项目资料按实际来源区分同名附件，并按原期次显示金额和日期', async () => {
  const h = harness();
  directProject(h);
  Object.assign(h.bundle.detail, { saleContractId:'800', contractAssetId:'700' });
  const accepted = h.state.packets[0];
  const photo = assetId => ({ assetId, title:'现场照片' });
  accepted.businessMaterials = { sections:[
    { code:'MEASUREMENT', title:'现场测量', occurredOn:'2026-12-07', files:[photo('710')] },
    { code:'INTRODUCTION', title:'店面讲解', occurredOn:'2026-12-07', files:[photo('711')] },
    { code:'SUPPLEMENT', title:'邀约进店 · 附加资料', occurredOn:'2026-12-07', files:[photo('712'), photo('713')] },
    contractSection()
  ] };
  accepted.paymentPlan = { ...acceptedTerms(), totalCents:50000000, stages:[
    { sequence:1, trigger:'BEFORE_START', dueDate:'2026-12-08', amountCents:15000000 },
    { sequence:2, trigger:'NODE_COMPLETED', nodeIndex:2, dueDate:'2027-12-09', amountCents:20000000 },
    { sequence:3, trigger:'NODE_COMPLETED', nodeIndex:3, dueDate:'2026-12-10', amountCents:15000000 }
  ] };
  await h.open();
  const { groups, plan } = h.page.data.materialsView;
  assert.deepEqual(groups[0].rows.map(row => row.file.assetId), ['701', '700']);
  const photos = groups.flatMap(group => group.rows).filter(row => row.name === '现场照片');
  assert.deepEqual(photos.map(row => [row.file.assetId, row.meta, row.date, row.ordinal]), [
    ['710', '现场测量 · 移交版本 V2', '2026-12-07', undefined],
    ['711', '店面讲解 · 移交版本 V2', '2026-12-07', undefined],
    ['712', '邀约进店 · 附加资料 · 移交版本 V2', '2026-12-07', 1],
    ['713', '邀约进店 · 附加资料 · 移交版本 V2', '2026-12-07', 2]
  ]);
  assert.ok(groups.every(group => !group.empty));
  assert.deepEqual(plan.rows.map(row => row.dueDate), ['2026-12-08', '2027-12-09', '2026-12-10']);
  assert.equal(plan.rows[1].condition, '工程节点完成');
  assert.equal(plan.rows[1].nodeLabel, '节点 2');
  assert.equal(plan.rows[1].amountText, '200,000.00');
  assert.equal(plan.totalText, '500,000.00');
});

test('查档沿工程保存的合同编号读取原计划，合同已变更时只提示核对', async () => {
  const h=harness();
  Object.assign(h.bundle.detail,{handoverMode:null,documents:[],customerId:'77',saleContractId:'800',contractAssetId:null});
  h.overrides.get=async () => ({contractChanged:true,needsRefresh:true,
    paymentPlan:{...acceptedTerms(),contractId:'801',version:5,assetId:'777'}});
  await h.open();
  assert.equal(h.page.data.materialsView.plan,null);
  assert.match(h.page.data.materialsView.notice,/合同/);
  assert.equal(h.page.data.materialsView.groups[0].rows.length,0);
});

test('按合同查档的资料页展示本工程正式付款计划及签约原件', async () => {
  const h=harness();
  Object.assign(h.bundle.detail,{handoverMode:null,documents:[],customerId:'77',saleContractId:'800',contractAssetId:null});
  h.overrides.get=async () => ({contractChanged:false,needsRefresh:false,signedDocumentAssetId:'701',
    paymentPlan:{contractId:'800',version:4,totalCents:30000,assetId:'701',
      stages:[{id:'82',key:'FIRST',sequence:1,label:'合同款',amountCents:30000,trigger:'ON_SIGN'}]}});
  await h.open();
  assert.deepEqual(h.calls,[['GET','/franchise/engineering/55/payment-plan?includeDocuments=true']]);
  assert.equal(h.page.data.materialsView.groups[0].rows[0].file.assetId,'701');
  assert.equal(h.page.data.materialsView.plan.rows[0].amountText,'300.00');
  assert.equal(h.page.data.materialsView.plan.version,4);
});

test('签约文件目录与本工程合同不一致时要求重新核对', async () => {
  const h=harness();h.bundle.detail.saleContractId='800';
  h.state.packets[0].businessMaterials={sections:[{...contractSection(),recordId:'802'}]};
  await h.open();
  assert.equal(h.page.data.p,null);
  assert.match(h.page.data.error,/合同/);
});

test('按合同复用的原工程可同时读取旧版本原件、移交原件和电子交底', async () => {
  const h=harness(), historic={name:'原工程归档图', fileRef:JSON.stringify({
    name:'原施工图',assetId:'482',commissionId:'75',dispatchSeq:4,slot:'DRAWING'
  })};
  h.bundle.detail.sourceType='MANUAL';
  h.bundle.detail.documents.unshift({...historic,version:'图纸 V4'},{...historic,version:'复核 V5'},
    {name:'存量纸档',fileRef:'纸档登记',version:''});
  await h.open();
  assert.deepEqual(h.page.data.materialsView.legacy.map(row=>row.meta),['图纸 V4','复核 V5','']);
  assert.equal(h.page.data.materialsView.legacy[2].available,false);
  assert.equal(h.page.data.materialsView.legacy[1].file.dispatchSeq,4);
  assert.ok(h.page.data.materialsView.groups[1].rows.some(row=>row.file.slot==='DRAWING'));
});

test('打开历史原文前重新读取工程授权，已移出的资料不再打开', async () => {
  const h=harness();directProject(h);await h.open();
  const event={currentTarget:{dataset:{group:'legacy',key:1}}};
  await h.page.previewProjectDocument(event);
  assert.equal(h.page.data.samplePreview.text,'原工程的笔记');
  h.page.data.samplePreview=null;
  h.bundle.detail.documents=h.bundle.detail.documents.filter(doc=>doc.kind!=='MANUAL');
  await h.page.previewProjectDocument(event);
  assert.equal(h.page.data.samplePreview,null);
  assert.equal(h.page.data.materialsView.fileNotice.group,'legacy');
  assert.match(h.page.data.materialsView.fileNotice.message,/资料已变化/);
  assert.equal(h.page.data.materialsView.groups.length,4);
});

test('同一签约资产只显示可点开的移交原件', async () => {
  const h=harness();
  Object.assign(h.bundle.detail,{customerId:'77',saleContractId:'800',contractAssetId:'701'});
  h.state.packets[0].businessMaterials={sections:[contractSection()]};
  h.bundle.detail.sourceType='MANUAL';
  h.bundle.detail.documents.push({kind:'DOCUMENT',name:'原工程签约底档',version:'签约底档 V1',
    fileRef:JSON.stringify({name:'签约扫描',assetId:'701'})},
    {kind:'DOCUMENT',name:'同件另外下发',version:'下发 V3',fileRef:JSON.stringify({assetId:'701',commissionId:'91',dispatchSeq:3,slot:'DRAWING'})});
  await h.open();
  const rows=h.page.data.materialsView.groups[0].rows.filter(row=>row.file.assetId==='701');
  assert.equal(rows.length,1);
  const dispatch=h.page.data.materialsView.legacy.filter(row=>row.file.assetId==='701');
  assert.deepEqual(dispatch.map(row=>row.meta),['下发 V3']);
  assert.match(rows[0].meta,/签约底档 V1/);
  await h.page.previewProjectDocument({currentTarget:{dataset:{group:'contract',key:rows[0].key}}});
  assert.equal(h.previews.length,1);
  assert.match(h.calls.find(row=>row[0]==='POST')[1],/business-materials\/CONTRACT\/701\/download-tickets$/);
  await h.page.previewProjectDocument({currentTarget:{dataset:{group:'legacy',key:dispatch[0].key}}});
  assert.equal(h.previews.length,2);
  assert.equal(h.calls.filter(row=>row[0]==='POST').at(-1)[1],'/franchise/commissions/91/dispatches/3/files/DRAWING/download-tickets');
});

test('付款计划暂时不可用时仍可读已有历史档案，重试成功后撤权清理资料', async () => {
  const h=harness();
  Object.assign(h.bundle.detail,{handoverMode:null,customerId:'77',saleContractId:'800',contractAssetId:null,
    documents:[{name:'测量记录',version:'V1',fileRef:JSON.stringify({name:'测量记录',text:'现场记录'})}]});
  h.overrides.get=async()=>{throw {code:503,msg:'服务暂不可用'};};
  await h.open();
  assert.equal(h.page.data.materialsView.legacy.length,1);
  assert.equal(h.page.data.materialsView.retryPlan,true);
  await h.page.previewProjectDocument({currentTarget:{dataset:{group:'legacy',key:1}}});
  assert.equal(h.page.data.samplePreview.text,'现场记录');
  h.overrides.get=async()=>({contractChanged:true});
  await h.page.reloadProject();
  assert.equal(h.page.data.materialsView.retryPlan,false);
  h.overrides.get=async()=>{throw {code:1099000002,msg:'无权查看'};};
  await h.page.reloadProject();
  assert.equal(h.page.data.p,null);
  assert.equal(h.page.data.materialsView,null);
  assert.equal(h.page.data.samplePreview,null);
});

test('工程经办人从查档资料点击签约原件时绑定当前工程签票并打开 PDF', async () => {
  const h=harness();
  Object.assign(h.bundle.detail,{handoverMode:null,customerId:'77',saleContractId:'800',contractAssetId:null,documents:[]});
  h.overrides.get=async()=>({contractChanged:false,needsRefresh:false,signedDocumentAssetId:'701',paymentPlan:{contractId:'800',version:1,totalCents:100,assetId:'701',
    stages:[{id:'82',key:'FIRST',sequence:1,label:'签约',amountCents:100,trigger:'ON_SIGN'}]}});
  await h.open();
  await h.page.previewProjectDocument({currentTarget:{dataset:{group:'contract',key:1}}});
  assert.ok(h.calls.some(row=>row[0]==='POST'&&row[1]==='/franchise/engineering/55/documents/701/download-tickets'), JSON.stringify({calls:h.calls,error:h.page.data.error,view:h.page.data.materialsView}));
  assert.equal(h.previews.length,1);
});

test('原工程同计划两条供货从第二条直达，第二条收齐后清空到货操作', async () => {
  const h=harness({recordView:require('../miniprogram/utils/platform-engineering').recordView});
  Object.assign(h.bundle.detail,{handoverMode:null,managerUserId:'8',documents:[]});
  h.bundle.materials={plans:[{materialPlanId:'20',nodeId:'10',arrival:'部分到货',lines:[
    {materialId:'21',supplyId:'31',name:'钢材',unit:'吨',quantity:4,remaining:4},
    {materialId:'22',supplyId:'32',name:'砖',unit:'块',quantity:8,remaining:3}
  ]}]};
  h.page.onLoad({view:'material',id:'55',planId:'20',homeSupply:'32'});
  await h.open();
  assert.deepEqual(h.page.data.form.supplyOptions.map(row=>row.id),['32']);
  assert.equal(h.page.data.form.supplyId,'32');
  assert.match(h.page.data.form.supplyLabel,/砖/);
  assert.ok(h.page.data.actions.some(row=>row.action==='arrival'));
  h.bundle.materials.plans[0].lines[1].remaining=0;
  await h.open();
  assert.deepEqual(h.page.data.form.supplyOptions,[]);
  assert.equal(h.page.data.form.supplyId,'');
  assert.equal(h.page.data.actions.some(row=>row.action==='arrival'),false);
  assert.deepEqual(h.page.data.fields,[]);
});

function historicalProject(h) {
  Object.assign(h.bundle.detail,{handoverMode:null,contractAssetId:null,documents:[
    {name:'工程原始记录',version:'V1',fileRef:JSON.stringify({text:'历史工程原文'})}
  ]});
}
const historyClick={currentTarget:{dataset:{group:'legacy',key:1}}};

test('工程详情先返回无权时清除普通工程资料与正在展示的原文', async () => {
  const h=harness();
  historicalProject(h);
  await h.open();
  await h.page.previewProjectDocument(historyClick);
  assert.equal(h.page.data.samplePreview.text,'历史工程原文');
  h.overrides.loadProject=async()=>{throw {code:1099000002,msg:'无权查看工程'};};
  await h.open();
  assert.equal(h.page.data.materialsView,null);
  assert.equal(h.page.data.samplePreview,null);
  assert.equal(h.page.data.p,null);
  assert.match(h.page.data.error,/无权/);
});

test('同组织换岗时立即清除资料，迟到的原岗读取和原入口均不能恢复内容', async () => {
  const h=harness(), oldRead=deferred();
  historicalProject(h);
  h.page.onShow();
  await tick();
  await h.page.previewProjectDocument(historyClick);
  assert.equal(h.page.data.samplePreview.text,'历史工程原文');
  h.overrides.loadProject=()=>oldRead.promise;
  const pending=h.page.previewProjectDocument(historyClick);
  h.switchPost({postId:'10',roleCode:'sales',permissions:[]});
  h.overrides.loadProject=async()=>{throw {code:403,msg:'没有该操作权限'};};
  h.page.onShow();
  assert.equal(h.page.data.materialsView,null);
  assert.equal(h.page.data.samplePreview,null);
  await h.page.previewProjectDocument(historyClick);
  oldRead.resolve(copy(h.bundle)); await pending;
  await tick();
  assert.equal(h.page.data.materialsView,null);
  assert.equal(h.page.data.samplePreview,null);
  assert.equal(h.page.data.p,null);
  assert.equal(h.previews.length,0);
});

test('已接收旧设计委托仅展示服务器准入的签约文件，原工程附件与其相同也只出现一次', async () => {
  const h=harness();
  Object.assign(h.bundle.detail,{handoverMode:'LEGACY',sourceCommissionId:'91',customerId:'77',saleContractId:'800',contractAssetId:'701',
    documents:[{name:'现场原文',version:'V1',fileRef:JSON.stringify({text:'原文'})}]});
  let allowed=true;
  h.overrides.get=async()=>({contractChanged:false,needsRefresh:false,signedDocumentAssetId:allowed?'701':null,
    paymentPlan:{contractId:'800',version:1,totalCents:100,assetId:'701',stages:[{id:'82',key:'FIRST',sequence:1,label:'签约',amountCents:100,trigger:'ON_SIGN'}]}});
  await h.open();
  assert.equal(h.page.data.materialsView.source,'设计委托移交');
  assert.equal(h.page.data.materialsView.groups[0].rows.length,1);
  const event={currentTarget:{dataset:{group:'contract',key:1}}};
  await h.page.previewProjectDocument(event);
  assert.equal(h.previews.length,1);
  h.overrides.post=async()=>{allowed=false;throw {code:1099000002,msg:'当前签约原件不可查看'};};
  await h.page.previewProjectDocument(event);
  assert.equal(h.page.data.p.id,'55');
  assert.equal(h.page.data.materialsView.groups[0].rows.length,0);
  assert.equal(h.page.data.materialsView.legacy.length,1);
  assert.match(h.page.data.materialsView.fileNotice.message,/原件/);
});

test('随包签约票据单件拒绝时保留工程与其他图纸，重试沿用同一版本，工程撤权仍清页',async()=>{
  for (const direct of [false,true]) {
    const h=harness();
    if (direct) directProject(h);
    Object.assign(h.bundle.detail,{customerId:'77',saleContractId:'800'});
    h.state.packets[0].businessMaterials={sections:[contractSection()]};
    await h.open();
    const event={currentTarget:{dataset:{group:'contract',key:h.page.data.materialsView.groups[0].rows.find(row=>row.file.assetId==='701').key}}};
    h.overrides.post=async()=>{throw {code:1099000002,msg:'该原件暂不可读'};};
    await h.page.previewProjectDocument(event);
    assert.equal(h.page.data.p?.id,'55');
    const view=h.page.data.materialsView;
    assert.ok(view.groups.find(group=>group.key==='design').rows.length);
    assert.equal(view.fileNotice.group,'contract');
    assert.match(view.fileNotice.message,/原件/);
    assert.equal(view.fileNotice.retryKey,event.currentTarget.dataset.key);
    assert.equal(h.previews.length,0);
    h.overrides.post=async()=>({downloadUrl:'https://store.test/authorized'});
    await h.page.previewProjectDocument(event);
    assert.equal(h.previews.length,1);
    assert.ok(!h.page.data.materialsView.fileNotice);
    const tickets=h.calls.filter(row=>row[0]==='POST').map(row=>row[1]);
    assert.equal(tickets[0],tickets[1]);
    assert.match(tickets[0],/versions\/2\/.*CONTRACT.*701\/download-tickets$/);
    h.overrides.post=async()=>{throw {code:1099000002,msg:'原件拒绝'};};
    h.overrides.loadProject=async()=>{throw {code:1099000002,msg:'工程已转交'};};
    await h.page.previewProjectDocument(event);
    assert.equal(h.page.data.materialsView,null);
    assert.equal(h.page.data.p,null);
  }
});

test('按合同查档把同资产版本登记附在授权原件上，不同原件及独立下发版本继续可查',async()=>{
  const h=harness();
  const archive=(assetId,version,ref={})=>({name:'工程签约底档',kind:'DOCUMENT',version,fileRef:JSON.stringify({assetId,...ref})});
  Object.assign(h.bundle.detail,{handoverMode:'LEGACY',sourceCommissionId:'91',customerId:'77',saleContractId:'800',contractAssetId:'701',
    documents:[archive('701','登记 V1'),archive('701','登记 V2'),archive('710','旧扫描 V1'),archive('701','独立下发 V3',{commissionId:'91',dispatchSeq:3,slot:'DRAWING'})]});
  h.overrides.get=async()=>({contractChanged:false,needsRefresh:false,signedDocumentAssetId:'701',projectContractAssetId:'701',
    paymentPlan:{contractId:'800',version:2,assetId:'701',totalCents:100,stages:[{id:'82',key:'FIRST',sequence:1,label:'签约',amountCents:100,trigger:'ON_SIGN'}]}});
  await h.open();
  const view=h.page.data.materialsView,rows=view.groups[0].rows;
  assert.equal(rows.length,1);
  assert.deepEqual(view.legacy.map(row=>row.meta),['旧扫描 V1','独立下发 V3']);
  assert.match(rows[0].meta,/正式施工合同/);
  assert.match(rows[0].meta,/登记 V1/);
  assert.match(rows[0].meta,/登记 V2/);
  assert.equal(view.source,'设计委托移交');
  await h.page.previewProjectDocument({currentTarget:{dataset:{group:'contract',key:rows[0].key}}});
  assert.deepEqual(h.calls.filter(row=>row[0]==='POST'),[['POST','/franchise/engineering/55/documents/701/download-tickets']]);
  assert.equal(h.previews.length,1);
});
