const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const model = require('../miniprogram/pages/customer-flow/model');
const root = path.join(__dirname, '..');
const copy = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
const deferred = () => { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; };
const event = (key, value) => ({ currentTarget: { dataset: { key } }, detail: { value } });
function confirmInvitation(page) {
  page.pick(event('contactMethod', 1));
  page.pick(event('invitationResult', 1));
  page.input(event('appointmentDate', nextFollowOn));
  page.input(event('appointmentTime', '14:00'));
}
// 客户当前约定的下次跟进日期（未过期），新记录没单独约定时沿用它。
const nextFollowOn = new Date(Date.now() + 3 * 86400e3 + 8 * 3600e3).toISOString().slice(0, 10);
function workflow(patch = {}) {
  return { workflowId: null, customerId: '42', customerName: '本店客户', companyId: '9', templateVersion: 1,
    status: 'ACTIVE', revision: 0, completedCount: 0, totalSteps: 8, progressPercent: 0, nextFollowOn, canChangeStatus: true,
    currentStepCode: 'INVITATION', nextStepCode: 'INTRODUCTION', canWrite: true,
    steps: model.STEPS.map((s, i) => ({ code: s.code, name: s.name, order: i + 1, status: 'TODO', revision: 0,
      occurredOn: null, note: '', fields: {}, attachments: [], completedAt: null, canWrite: i < 6, canComplete: i < 6,
      canReopen: false, completionErrors: [], source: i < 6 ? 'MANUAL' : i === 6 ? 'CONTRACT' : 'ENGINEERING' })),
    events: [], hasMoreEvents: false, ...patch };
}
function harness(options = {}) {
  let definition, session = 1, post = { postId: '7', orgType: 'store', roleCode: 'sales', brandId: '3', ...options.post }, keyCount = 0;
  const calls = [], requests = [], navigations = [], toasts = [];
  const h = { state: workflow(), calls, requests, navigations, toasts, overrides: options.api || {} };
  const respond = async (name, ...args) => {
    calls.push({ name, args: copy(args) });
    if (h.overrides[name]) return h.overrides[name](...args);
    if (name === 'get') return copy(h.state);
    if (name === 'status') { h.state.revision += 1; h.state.status = args[1].status; h.state.reconsulted = false; return copy(h.state); }
    if (['entryCustomer','entryProfile','entrust','handover'].includes(name)) return null;
    if (name === 'records') return { list: [], total: 0 };
    if (name === 'listQuotes') return [];
    if (name === 'quoteOriginals') return {items:[]};
    if (name === 'download') return { downloadUrl: 'https://storage.test/file', expiresAt: '2026-11-25T12:00:00Z' };
    const step = h.state.steps.find(s => s.code === args[1]);
    h.state.revision += 1;
    if (name === 'correct') {
      const correction = args[2];
      Object.assign(step, copy(correction.save), {status:correction.complete?'COMPLETED':'DRAFT',
        canWrite:!correction.complete,canComplete:!correction.complete,canReopen:correction.complete});
      h.state.completedCount = h.state.steps.filter(row=>['COMPLETED','SKIPPED'].includes(row.status)).length;
      h.state.progressPercent = h.state.completedCount * 12.5;
      h.state.currentStepCode = h.state.steps.find(row=>!['COMPLETED','SKIPPED'].includes(row.status))?.code || null;
    }
    if (name === 'save') Object.assign(step, copy(args[2]), { status: 'DRAFT' });
    if (name === 'complete') {
      Object.assign(step, { status: 'COMPLETED', canWrite: false, canComplete: false, canReopen: true });
      h.state.completedCount += 1; h.state.progressPercent = h.state.completedCount * 12.5;
      const pending = h.state.steps.filter(row => !['COMPLETED', 'SKIPPED'].includes(row.status));
      h.state.currentStepCode = pending[0]?.code || null; h.state.nextStepCode = pending[1]?.code || null;
    }
    if (name === 'reopen') Object.assign(step, { status: 'DRAFT', canWrite: true, canReopen: false });
    return copy(h.state);
  };
  // 加载真实 API 模块，只在 HTTP 边界替换服务端；不存在的 API 方法必须直接暴露为测试失败。
  const request = async (method, url, body, headers) => {
    requests.push(copy({ method, url, body, headers }));
    if (method === 'GET' && url === '/platform/profile/mine') return respond('entryProfile');
    const receipt = /^\/franchise\/commissions\/([^/]+)\/external-handover$/.exec(url);
    if (method === 'GET' && receipt) return respond('handover', receipt[1]);
    const match = /^\/franchise\/customers\/([^/]+)(.*)$/.exec(url);
    assert.ok(match, 'unexpected request: ' + method + ' ' + url);
    const id = decodeURIComponent(match[1]), route = match[2], key = headers?.['Idempotency-Key'];
    if (method === 'GET') {
      if (route === '') return respond('entryCustomer', id);
      if (route === '/workflow') return respond('get', id);
      if (route === '/workflow/quotes') return respond('listQuotes', id);
      if (route === '/workflow/quotation-file-candidates') return respond('quoteOriginals', id);
      if (route === '/workflow/records') return respond('records', id, body.pageNo);
      if (route === '/engineering-handover') return respond('engineeringHandover',id);
      if (route === '/external-entrust') return respond('entrust', id);
    }
    if (method === 'POST' && route === '/workflow/status') return respond('status', id, body, key);
    const step = /^\/workflow\/steps\/([^/]+)(.*)$/.exec(route);
    if (step) {
      const code = decodeURIComponent(step[1]);
      if (method === 'PUT' && step[2] === '') return respond('save', id, code, body, key);
      if (method === 'POST' && step[2] === '/complete') return respond('complete', id, code, body, key);
      if (method === 'POST' && step[2] === '/skip') return respond('skipVisit', id, body, key);
      if (method === 'GET' && step[2] === '/correction-form') return respond('correctionForm', id, code);
      if (method === 'POST' && step[2] === '/correct') return respond('correct', id, code, body, key);
      if (method === 'POST' && step[2] === '/reopen') return respond('reopen', id, code, body, key);
      const asset = /^\/assets\/([^/]+)\/download-tickets$/.exec(step[2]);
      if (method === 'POST' && asset) return respond('download', id, code, decodeURIComponent(asset[1]));
    }
    throw Error('unexpected request: ' + method + ' ' + url);
  };
  const http = { token: () => 'token', currentUserId: () => options.loginUser || '', currentPostId: () => post?.postId || '',
    get: (url, query) => request('GET', url, query), post: (url, body, headers) => request('POST', url, body, headers),
    put: (url, body, headers) => request('PUT', url, body, headers) };
  const loadApi = (file, dependencies, globals = {}) => {
    const module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(path.join(root, file), 'utf8'), { ...globals, module, require: name => {
      if (!(name in dependencies)) throw Error(name);
      return dependencies[name];
    } });
    return module.exports;
  };
  const crm = loadApi('miniprogram/api/franchise/crm.js', { '../http': http });
  const api = loadApi('miniprogram/pages/customer-flow/api.js', { '../../api/http': http, '../../api/franchise/crm': crm });
  const requires = {
    '../../api/http': http, '../../api/auth': { currentApiPost: () => post }, '../../utils/api-scope': () => JSON.stringify([session, post?.postId]),
    '../../utils/page-navigation': { open: url => navigations.push({ url }), back: value => navigations.push({ back: value }) },
    '../../utils/customer-journey-return': {
      returnToHandover: id => navigations.push({handover:id}), returnToCustomer: id => navigations.push({customer:id})
    },
    './visit-entry': require('../miniprogram/pages/customer-flow/visit-entry'),
    '../../utils/platform-crm': { commandKey: prefix => prefix + '-' + ++keyCount }, './api': api, './model': model,
    './status-sheet': require('../miniprogram/pages/customer-flow/status-sheet'),
    '../../utils/finance-date': require('../miniprogram/utils/finance-date'),
    './upload': { run: options.upload || (async () => ({ assetId: '800', title: '资料.pdf', mimeType: 'application/pdf' })) },
    '../../utils/business-document': require('../miniprogram/utils/business-document'),
    '../../utils/b-asset-download': { downloadTicketFile: options.download || (async () => ({ tempFilePath: '/download.pdf', contentType: 'application/pdf' })) }
  };
  const wx = { showToast: value => toasts.push(value), showModal: value => h.modal = value, showActionSheet: value => { h.actionSheet = value; },
    onBeforeAppRoute: listener => { h.beforeRoute = listener; },
    offBeforeAppRoute: listener => { if (h.beforeRoute === listener) h.beforeRoute = null; },
    navigateTo: value => navigations.push(value), chooseMessageFile: value => h.filePicker = value,
    shareFileMessage: value => h.share = value, saveFileToDisk: value => h.saveFile = value,
    getDeviceInfo: () => ({platform:options.platform || 'ios'}),
    chooseMedia: value => h.mediaPicker = value, previewImage: value => h.preview = value, openDocument: value => h.preview = value };
  if (options.routeMethods === 'none' || options.routeMethods === 'off-only') delete wx.onBeforeAppRoute;
  if (options.routeMethods === 'none' || options.routeMethods === 'on-only') delete wx.offBeforeAppRoute;
  // 状态弹层模块由 Node 直接加载，不在页面 vm 里；让它看到同一份 wx 桩（小程序运行时 wx 是全局）。
  global.wx = wx;
  requires['./quote-originals'] = loadApi('miniprogram/pages/customer-flow/quote-originals.js', requires, {wx});
  vm.runInNewContext(fs.readFileSync(path.join(root, 'miniprogram/pages/customer-flow/index.js'), 'utf8'), {
    Page: value => definition = value, require: name => { if (!(name in requires)) throw Error(name); return requires[name]; }, wx, console, getCurrentPages: () => h.pageStack || []
  });
  // 与真实 setData 一致：支持 'statusSheet.reasonCode' 这类路径键。
  h.createPage = query => {
    const page = { ...definition, data: copy(definition.data), setData(patch,done) {
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.split('.'); let target = this.data;
        while (parts.length > 1) { const part = parts.shift(); target = target[part] || (target[part] = {}); }
        target[parts[0]] = copy(value);
      }
      done?.();
    } };
    page.onLoad(query);
    return page;
  };
  const page = h.page = h.createPage({ customerId: options.customerId || '42', step: options.step || '', status: options.status || '', ...options.entry });
  h.switchSession = () => { session += 1; post = { postId: String(7 + session), roleCode: 'sales', brandId: '4' }; };
  h.open = () => page.onShow();
  h.callsFor = name => calls.filter(call => call.name === name);
  return h;
}

test('从同客资料入口或移交补件进入，保存成功返回发起页，其他客户参数无效', async () => {
  for (const [entry, destination] of [
    [{fromHandover:'42'}, {handover:'42'}], [{fromCustomer:'42',fileSlot:'designFile'}, {customer:'42'}],
    [{fromHandover:'24',fileSlot:'wrong'}, null]
  ]) {
    const h=harness({step:'QUOTATION',entry}); await h.open();
    assert.equal(h.page.data.fileTarget || '',entry.fileSlot==='designFile'?'flow-field-designFile':'');
    h.page.input(event('note','已核对上传资料'));
    await h.page.submit({currentTarget:{dataset:{action:'save'}}});
    assert.equal(h.callsFor('save').length,1);
    assert.deepEqual(h.navigations,destination?[destination]:[]);
  }
});

test('第03步外部定制由客户确认实际方向，标准户型和旧外部资料仍可选择', async () => {
  const h = harness({ step: 'HOUSE_SELECTION' }); await h.open();
  const picker = () => h.page.data.fields.find(row => row.key === 'selectionMode');
  assert.ok(picker());
  assert.equal(h.page.data.fields.some(row => row.type === 'reference'), true);
  h.page.chooseReference();
  const originalPicker = h.navigations.at(-1);
  h.page.pick(event('selectionMode', 1));
  assert.equal(h.page.data.fields.some(row => row.type === 'reference'), false);
  assert.ok(h.page.data.fields.some(row => row.key === 'customDirection' && row.type === 'textarea'));
  originalPicker.events.workflowReference({ caseId: '7001', title: '旧目录回调' });
  assert.equal(h.page.data.form.fields.referenceCaseId, '');
  h.page.input(event('customDirection', '一层无台阶，老人房朝南'));
  h.page.toggle(event('confirmed', true));
  assert.match(h.page.data.form.occurredOn, /^\d{4}-\d{2}-\d{2}$/);
  h.page.input(event('customDirection', '一层无台阶，厨房临院'));
  assert.equal(h.page.data.form.fields.confirmed, false);
  h.page.toggle(event('confirmed', true));
  await h.page.submit({currentTarget:{dataset:{action:'complete'}}});
  const body = h.callsFor('save')[0].args[2];
  assert.deepEqual(body.fields, { selectionMode: 'EXTERNAL_CUSTOM', customDirection: '一层无台阶，厨房临院', confirmed: true });
  assert.deepEqual(body.attachments, []);
  const old = harness({ step: 'HOUSE_SELECTION' });
  Object.assign(old.state.steps[2], { status: 'COMPLETED', canWrite: false, fields: { selectionResult: '沿用纸质方案', confirmed: true },
    attachments: [{assetId:'7002',title:'原户型.pdf'}] });
  await old.open();assert.equal(old.page.data.form.attachments[0].assetId, '7002');assert.equal(old.page.data.form.fields.selectionMode, '');
});

test('现场测量可登记朝向和高差，已核对旧单保留空值，历史读取本版数据', async () => {
  const { render } = require('./role-page-runtime.cjs');
  const h = harness({ step: 'MEASUREMENT' });
  await h.open();
  const page = h.page, template = path.join(root,'miniprogram/pages/customer-flow/index.wxml');
  const flatten = nodes => nodes.flatMap(node => [node,...flatten(node.children || [])]);
  const inputs = flatten(render(template,page.data));
  assert.ok(inputs.some(node => node.tag === 'picker' && node.attrs['data-key'] === 'orientation'));
  for (const key of ['orientation','siteElevationNote']) page.pickSuggestion(event(key,model.choices('MEASUREMENT',key).indexOf(model.customChoice)));
  assert.ok(flatten(render(template,page.data)).some(node => node.tag === 'textarea' && node.attrs['data-key'] === 'siteElevationNote'));
  assert.equal(page.data.form.fields.orientation,''); assert.equal(page.data.form.fields.siteElevationNote,'');
  page.toggle(event('checked',true));
  page.input(event('orientation','南偏东 15°')); page.input(event('siteElevationNote','屋后 T 形路口高 0.45 米'));
  assert.equal(page.data.form.fields.checked,false);
  page.toggle(event('checked',true));
  await page.submit({currentTarget:{dataset:{action:'save'}}});
  const body = h.callsFor('save')[0].args[2];
  assert.equal(body.fields.orientation,'南偏东 15°'); assert.equal(body.fields.siteElevationNote,'屋后 T 形路口高 0.45 米');
  assert.equal(body.fields.checked,true);
  page.setData({records:model.records([{id:'81',stepCode:'MEASUREMENT',type:'SAVE',fields:{orientation:'正南',siteElevationNote:'旧测北界高 0.20 米'}}])});
  page.viewRecord({currentTarget:{dataset:{id:'81'}}});
  assert.ok(page.data.activeRecord.details.some(row => row.value === '正南'));
  assert.ok(page.data.activeRecord.details.some(row => row.value === '旧测北界高 0.20 米'));
  assert.equal(h.callsFor('complete').length,0);
});

test('第03步主动切回标准户型才提交清除标记，普通标准记录不带标记', async () => {
  const h = harness({ step: 'HOUSE_SELECTION' });
  Object.assign(h.state.steps[2], { status: 'DRAFT', canWrite: true, occurredOn: '2026-11-25',
    fields: { selectionMode: 'EXTERNAL_CUSTOM', customDirection: '保留老人房朝南', confirmed: true } });
  await h.open();
  h.page.pick(event('selectionMode', 0));
  assert.equal(h.page.data.form.fields.confirmed, false);
  assert.equal(h.page.data.form.occurredOn, '');
  h.page.input(event('selectionResult', '切回标准户型'));
  await h.page.submit({currentTarget:{dataset:{action:'save'}}});
  const body = h.callsFor('save')[0].args[2];
  assert.equal(body.fields.selectionMode, '');
  assert.equal(Object.hasOwn(body.fields, 'customDirection'), false);
  assert.equal(body.fields.confirmed, false);
  assert.equal(body.occurredOn, null);
  const standard = harness({ step: 'HOUSE_SELECTION' }); await standard.open();
  standard.page.input(event('selectionResult', '原本就是标准方案'));
  await standard.page.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(Object.hasOwn(standard.callsFor('save')[0].args[2].fields,'selectionMode'), false);
});

test('进度卡与全部步骤按原单状态显示，跨步补录与切换保留草稿', async () => {
  const { render } = require('./role-page-runtime.cjs');
  const h = harness();
  h.state.steps[2].status = 'COMPLETED';
  Object.assign(h.state, { completedCount: 1, progressPercent: 12.5 });
  await h.open();
  const page = h.page;
  const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
  const controls = () => flatten(render(path.join(root, 'miniprogram/pages/customer-flow/index.wxml'), page.data));
  const named = name => controls().filter(node => (node.attrs?.class || '').split(/\s+/).includes(name));
  assert.equal(controls().find(node => node.tag === 'progress').attrs.percent, 12.5);
  assert.equal(named('journey-row').length, 0);
  assert.equal(page.data.workflow.currentStepName, model.definition('INVITATION').name);
  page.input(event('note', '到店前再联系'));
  page.showJourney();
  assert.equal(named('journey-row').length, 8);
  assert.equal(named('journey-row-done').length, 1);
  page.selectStep({ currentTarget: { dataset: { code: 'CONTRACT' } } });
  assert.equal(page.data.journeyOpen, false);
  assert.equal(page.data.step.code, 'CONTRACT');
  assert.equal(page.data.workflow.currentStepName, model.definition('INVITATION').name);
  page.selectStep({ currentTarget: { dataset: { code: 'INVITATION' } } });
  assert.equal(page.data.form.note, '到店前再联系');
  assert.equal(page.data.dirty, true);
  assert.equal(h.callsFor('save').length + h.callsFor('complete').length, 0);
  page.data.uncertain = true;
  page.showJourney();
  assert.equal(page.data.journeyOpen, false);
});

test('八步都完成后默认查看开工原单，单一未完成步骤保留待办状态', async () => {
  const h = harness();
  for (const step of h.state.steps) step.status = 'COMPLETED';
  Object.assign(h.state, { completedCount: 8, progressPercent: 100, currentStepCode: null, nextStepCode: null });
  await h.open();
  assert.equal(h.page.data.step.code, 'START');
  assert.equal(h.page.data.workflow.currentStepName, '业务八步完成');
  h.state.completedCount = 7;
  h.state.currentStepCode = 'START';
  h.state.nextStepCode = null;
  h.state.steps[7].status = 'TODO';
  await h.page.load();
  assert.equal(h.page.data.workflow.completedCount, 7);
  assert.equal(h.page.data.workflow.currentStepName, '开工大吉');
  h.page.showJourney();
  h.page.clear();
  assert.equal(h.page.data.journeyOpen, false);
});

test('step six uses an exact quote for this customer and submits a communication without entering amounts or uploading a file', async () => {
  const quote = { id: '900719925474099999', customerId: '42', companyId: '9', totalCents: '1234500',
    budgetVersion: 3, priceVersion: '门店价目', createTime: Date.parse('2026-11-24T16:05:00Z') };
  const h = harness({ step: 'QUOTATION', api: { listQuotes: async () => [
    { ...quote, id: '888', customerId: '43' }, quote, { ...quote, id: '777', companyId: '8' },
    { ...quote, id: '776', totalCents: '0' }
  ] } });
  await h.open();
  await tick();
  const { render } = require('./role-page-runtime.cjs');
  const file = path.join(root, 'miniprogram/pages/customer-flow/index.wxml');
  const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
  const controls = () => flatten(render(file, h.page.data));
  assert.ok(!controls().some(node => node.attrs?.bindchange === 'chooseQuote'));
  assert.ok(controls().some(node => node.attrs?.bindtap === 'chooseEvidence'));
  h.page.showQuoteDialog({currentTarget:{dataset:{dialog:'systemQuote'}}});
  assert.ok(controls().some(node => node.attrs?.bindchange === 'chooseQuote'));
  assert.ok(controls().some(node => node.attrs?.bindtap === 'openBudget'));
  assert.deepEqual(h.page.data.quoteOptions.map(item => item.id), [quote.id]);
  assert.match(h.page.data.quoteOptions[0].label, /^2026-11-25/);
  const seconds = quote.createTime / 1000 + 0.345;
  assert.match(model.quoteOptions([{ ...quote, createTime: seconds }], '42', '9')[0].label, /^2026-11-25/);
  assert.equal(model.dateTime(seconds), '2026-11-25 00:05');
  h.page.chooseQuote({ detail: { value: '0' } });
  assert.equal(h.page.data.form.fields.amountCents, '12345.00');
  assert.ok(!h.page.data.fields.some(field => field.key === 'amountCents'));
  h.page.closeQuoteDialog();
  assert.ok(controls().some(node => node.attrs?.bindchange === 'pickQuoteResult'));
  h.page.openLinkedQuote();
  assert.equal(h.navigations.at(-1).url, '/pages/workflow/quote-export/index?quote-id=' + quote.id + '&source=customer-flow&customerId=42');
  h.page.quoteCommunicated({ currentTarget: { dataset: { result: '已发给客户' } } });
  assert.match(h.page.data.form.occurredOn, /^\d{4}-\d{2}-\d{2}$/);
  await h.page.submit({ currentTarget: { dataset: { action: 'complete' } } });
  const [save] = h.callsFor('save');
  assert.deepEqual(save.args[2].fields, { quoteId: quote.id, communicated: true, result: '已发给客户', designFileAssetId: '', designFileName: '' });
  assert.deepEqual(save.args[2].attachments, []);
  assert.equal(h.callsFor('complete').length, 1);
});

test('更换报价原单清除旧沟通日期和结果，历史查看仍打开当时的原单', async () => {
  const oldId = '900719925474099991', nextId = '900719925474099992';
  const original = { quoteId: oldId, amountCents: '12345', versionLabel: 'V1', communicated: true, result: '客户要求调整' };
  const record = { id: '901', stepCode: 'QUOTATION', type: 'COMPLETE', fields: original, occurredOn: '2026-11-01', attachments: [] };
  const h = harness({ step: 'QUOTATION', api: {
    listQuotes: async () => [{ id: nextId, companyId: '9', customerId: '42', totalCents: 25000, budgetVersion: 2 }],
    records: async () => ({ list: [record], total: 1 })
  } });
  Object.assign(h.state.steps[5], { fields: original, status: 'DRAFT', occurredOn: '2026-11-01' });
  await h.open(); await tick();
  h.page.chooseQuote({ detail: { value: 0 } });
  assert.match(h.modal.content, /重置沟通日期、结果和已说明状态/);
  h.modal.success({confirm:true});
  assert.deepEqual([h.page.data.form.fields.communicated, h.page.data.form.fields.result, h.page.data.form.occurredOn], [false, '', '']);
  h.page.quoteCommunicated({ currentTarget: { dataset: { result: '已向客户讲解' } } });
  assert.equal(h.page.data.form.occurredOn, require('../miniprogram/utils/finance-date').day(Date.now()));
  await h.page.toggleHistory();
  h.page.viewRecord({ currentTarget: { dataset: { id: record.id } } });
  assert.ok(h.page.data.activeRecord.details.some(row => row.value === '客户要求调整'));
  const { render } = require('./role-page-runtime.cjs');
  const flatten = rows => rows.flatMap(row => [row, ...flatten(row.children || [])]);
  const link = flatten(render(path.join(root, 'miniprogram/pages/customer-flow/index.wxml'), h.page.data))
    .find(row => row.attrs?.bindtap === 'openLinkedQuote');
  assert.ok(link, '历史报价须提供原版本的查看入口');
  h.page.openLinkedQuote();
  assert.equal(h.navigations.at(-1).url, '/pages/workflow/quote-export/index?quote-id=' + oldId + '&source=customer-flow&customerId=42');
  h.page.closeRecord();
  h.page.openLinkedQuote();
  assert.equal(h.navigations.at(-1).url, '/pages/workflow/quote-export/index?quote-id=' + nextId + '&source=customer-flow&customerId=42');
});

test('关联正式报价前可核对替换影响，取消和重复选择保留表单', async () => {
  const quote = { id:'9001', customerId:'42', companyId:'9', totalCents:85000, budgetVersion:2 };
  const h = harness({step:'QUOTATION', api:{listQuotes:async()=>[quote]}});
  Object.assign(h.state.steps[5], {
    status:'DRAFT', occurredOn:'2026-11-01',
    fields:{amountCents:'73000', versionLabel:'外部 V1', scope:'主体施工', communicated:true,
      result:'已发给客户', designFileAssetId:'801', quoteFileAssetId:'802'},
    attachments:[{assetId:'803',title:'沟通记录.pdf'}]
  });
  await h.open();
  await tick();
  const p = h.page;
  p.showQuoteDialog({currentTarget:{dataset:{dialog:'systemQuote'}}});
  const pick = {detail:{value:0}};
  const before = copy(p.data.form);
  p.chooseQuote(pick);
  for (const impact of ['V2，¥850.00','移除本步当前的报价文件','清空已填写的报价范围','重置沟通日期、结果和已说明状态']) {
    assert.ok(h.modal.content.includes(impact), impact);
  }
  h.modal.success({confirm:false});
  assert.deepEqual(copy(p.data.form),before);
  p.chooseQuote(pick);
  const stale = h.modal;
  p.closeQuoteDialog();
  stale.success({confirm:true});
  assert.deepEqual(copy(p.data.form),before);
  p.showQuoteDialog({currentTarget:{dataset:{dialog:'systemQuote'}}});
  p.chooseQuote(pick);
  h.modal.success({confirm:true});
  assert.deepEqual(copy(p.data.form.fields),{
    ...before.fields,quoteId:'9001',amountCents:'850.00',versionLabel:'V2',scope:'',
    communicated:false,result:'',quoteFileAssetId:'',quoteFileName:''
  });
  assert.deepEqual(copy(p.data.form.attachments),before.attachments);
  assert.equal(p.data.form.occurredOn,'');
  assert.equal(p.data.form.clearQuoteFile,true);
  const linked = copy(p.data.form);
  p.chooseQuote(pick);
  p.removeQuote();
  h.modal.success({confirm:false});
  assert.deepEqual(copy(p.data.form),linked);
  assert.equal(h.callsFor('save').length,0);
});

test('第06步只填写沟通日期时，换报价须确认且不会沿用旧日期', async () => {
  const date = '2026-11-20';
  const options = [
    {id:'9001', customerId:'42', companyId:'9', totalCents:85000, budgetVersion:2},
    {id:'9002', customerId:'42', companyId:'9', totalCents:95000, budgetVersion:3}
  ];
  for (const [beforeId, afterId, apply] of [
    ['', '9001', p => p.chooseQuote({detail:{value:0}})],
    ['9001', '9002', p => p.chooseQuote({detail:{value:1}})],
    ['9001', '', p => p.removeQuote()]
  ]) {
    const h = harness({step:'QUOTATION', api:{listQuotes:async()=>options}});
    Object.assign(h.state.steps[5], {status:'DRAFT', occurredOn:date,
      fields:{quoteId:beforeId, communicated:false, result:'', designFileAssetId:'801'}});
    await h.open(); await tick();
    const p = h.page;
    p.showQuoteDialog({currentTarget:{dataset:{dialog:'systemQuote'}}});
    if (beforeId) {
      const originalModal = h.modal;
      p.chooseQuote({detail:{value:0}});
      assert.equal(h.modal, originalModal, '重复选择同一原单不用重新确认');
      assert.equal(p.data.form.occurredOn, date);
    }
    apply(p);
    assert.equal(p.data.form.fields.quoteId,beforeId,'确认前不更改关联');
    assert.match(h.modal?.content || '', /清空已填写的沟通日期/);
    h.modal.success({confirm:false});
    assert.equal(p.data.form.occurredOn,date);
    assert.equal(p.data.form.fields.quoteId,beforeId);
    apply(p);
    h.modal.success({confirm:true});
    assert.equal(p.data.form.occurredOn,'');
    assert.equal(p.data.form.fields.quoteId,afterId);
    assert.equal(p.data.form.fields.designFileAssetId,'801');
    assert.equal(h.callsFor('save').length,0);
  }
});

function exportHarness() {
  const quoteId = '900719925474099991', customerId = '42', rootPath = path.join(root, 'miniprogram/pages/workflow/quote-export');
  const snapshot = { quoteId, customerId, version: quoteId, quoteVersionLabel: 'V3 · 门店价目', name: '客户姓名',
    total: 10800, mainTotal: 10800, decorTotal: 0, main: [{ label: '主体', valueCents: 10800 }], decor: [] };
  const state = { current: '100', urls: [], removed: [], shared: [], get: async () => snapshot };
  const http = { token: () => 'session', currentPostId: () => state.current,
    get: async url => { state.urls.push(url); return state.get(url); } };
  const auth = { currentApiPost: () => ({ postId: state.current, brandId: '1' }) };
  const wx = { env: { USER_DATA_PATH: '/user' },
    getFileSystemManager: () => ({ unlink: arg => state.removed.push(arg.filePath), copyFile: arg => arg.success() }),
    previewImage: arg => state.shared.push(arg.current), shareFileMessage: arg => {state.shared.push(arg.filePath); arg.success();},
    showActionSheet: options => {state.menu=options;} };
  const module = {exports: {}};
  vm.runInNewContext(fs.readFileSync(path.join(rootPath, 'workflow-access.js'), 'utf8'), {
    module, wx, require: dependency => {
      if (dependency === '../../../api/http') return http;
      if (dependency === '../../../api/auth') return auth;
      if (dependency === '../../../utils/api-scope') return () => 'post-' + state.current;
      throw Error(dependency);
    }
  });
  const sheet = require('../miniprogram/pages/workflow/quote-export/sheet');
  let definition;
  vm.runInNewContext(fs.readFileSync(path.join(rootPath, 'index.js'), 'utf8'), { wx, Page: value => { definition=value; },
    require: dependency => ({ './workflow-access': module.exports, './sheet': sheet, '../../../api/http': http })[dependency] || {} });
  const page = { ...definition, data: copy(definition.data), setData(value) { Object.assign(this.data, value); } };
  async function open(source='customer-flow', id=customerId) {
    await page.onLoad({ 'quote-id': quoteId, source, customerId:id }); await page.onShow();
  }
  function seedFiles() {
    page.jpeg='/jpeg'; page.setData({image:'/png',pdfFile:'/pdf'});
    for (const name of ['/jpeg','/png','/pdf']) page.guard.keep(page.ticket(),name);
  }
  return {page, state, open, seedFiles, snapshot, sheet, quoteId, customerId};
}

test('第六步查看与导出使用同一客户的冻结报价版本，交易域原有票据仍可用', async () => {
  for (const source of ['customer-flow', '']) {
    const {page, state, open, sheet, quoteId} = exportHarness(); await open(source);
    const prefix=source ? '/franchise/customers/42/workflow/quotes/' : '/franchise/sales/quotes/';
    assert.deepEqual(state.urls,[prefix+quoteId+'/export-sheet']);
    assert.equal(page.data.allowed,true);
    const expected=source?'正式建造报价 V3 · 门店价目':'建造参考预算 V'+quoteId;
    assert.equal(page.data.label,expected); assert.equal(page.data.total,sheet.money(10800));
    assert.ok(sheet.filename(page.doc,'pdf').includes(source?'V3 · 门店价目':'V'+quoteId));
    const canvasText = [];
    const context = new Proxy({ measureText: text => ({ width: String(text).length * 6 }), fillText: text => canvasText.push(text) },
      {get:(target,key)=>target[key]??(()=>{})});
    require('../miniprogram/pages/workflow/quote-export/render').render(context,page.doc);
    assert.ok(canvasText.includes(expected));
  }
});

test('客户转交后预览、刷新、图片、PDF和转发逐次复核，清掉文档及所有临时文件', async () => {
  for (const action of ['preview','generate','exportImage','exportPdf','sharePdf']) {
    const {page,state,open,seedFiles}=exportHarness(); await open();seedFiles();
    state.get=async()=>{throw Error('客户不存在或无权访问');};
    await page[action]();
    assert.equal(state.urls.length,2,action); assert.equal(page.doc,null); assert.equal(page.data.allowed,false);
    assert.equal(page.data.image,''); assert.equal(page.data.pdfFile,''); assert.equal(page.data.label,'');
    assert.deepEqual(state.removed.sort(),['/jpeg','/pdf','/png']); assert.deepEqual(state.shared,[]);
  }
  const {page,state,open,seedFiles}=exportHarness();await open();seedFiles();await page.exportImage();
  state.get=async()=>{throw Error('已转交');};await state.menu.success({tapIndex:1});
  assert.equal(state.urls.length,3);assert.deepEqual(state.shared,[]);assert.equal(page.doc,null);
});

test('隐藏即清除客户报价，过期响应不能重现旧客户，切岗及不匹配的原单均收口', async () => {
  const {page,state,open,seedFiles,snapshot}=exportHarness();await open();seedFiles();
  let finish;state.get=()=>new Promise(resolve=>{finish=resolve;});const waiting=page.preview();
  await tick();page.onHide();assert.equal(page.doc,null);state.current='101';
  state.get=async()=>({...snapshot,name:'新授权结果'});await page.onShow();finish(snapshot);await waiting;
  assert.equal(page.doc.name,'新授权结果');assert.deepEqual(state.shared,[]);
  state.current='102';await page.sharePdf();assert.equal(page.doc,null);assert.equal(page.data.image,'');
  state.get=async()=>({...snapshot,customerId:'41'});await page.onShow();assert.match(page.data.error,/不匹配/);
  const broken=exportHarness();await broken.open('customer-flow','');assert.equal(broken.state.urls.length,0);
  assert.equal(broken.page.data.allowed,false);assert.match(broken.page.data.error,/链接/);
});

test('外部正式报价改版或替换文件须重新登记沟通，原单选填的附件不影响已有沟通', async () => {
  const h = harness({ step: 'QUOTATION' });
  const oldDate = '2026-11-01';
  const external = { amountCents: '17000', scope: '主体', versionLabel: '外部 V1', communicated: true, result: '已讲解' };
  const step = h.state.steps[5];
  Object.assign(step, { fields: external, occurredOn: oldDate, attachments: [{ assetId: '201', title: '原版报价.pdf' }] });
  await h.open();
  h.page.input(event('note', '补充备注'));
  assert.equal(h.page.data.form.occurredOn, oldDate);
  h.page.input(event('versionLabel', '外部 V2'));
  assert.deepEqual([h.page.data.form.fields.communicated, h.page.data.form.fields.result, h.page.data.form.occurredOn], [false, '', '']);
  await h.page.load({ replace: true });
  await h.page.startUpload({ name: '新版报价.pdf', path: '/local/q.pdf' });
  assert.equal(h.page.data.form.attachments.length, 2);
  assert.equal(h.page.data.form.fields.communicated, false);
  Object.assign(step, { fields: { ...external, quoteId: '7701' } });
  await h.page.load({ replace: true });
  await h.page.startUpload({ name: '补充说明.pdf', path: '/local/n.pdf' });
  assert.equal(h.page.data.form.fields.communicated, true);
  assert.equal(h.page.data.form.occurredOn, oldDate);
  h.page.removeQuote();
  assert.match(h.modal.content, /移除本步当前的沟通凭据/);
  h.modal.success({confirm:true});
  assert.deepEqual(h.page.data.form.attachments, []);
  assert.equal(h.page.data.form.fields.communicated, false);
  Object.assign(step, { fields: external, occurredOn: oldDate, attachments: [] });
  await h.page.load({ replace: true });
  await h.page.startUpload({ name: '首次正式报价.pdf', path: '/local/first.pdf' });
  assert.equal(h.page.data.form.fields.communicated, true);
  assert.equal(h.page.data.form.occurredOn, oldDate);
});

test('05测量没有设计委托或设计合同入口，06默认展示设计和报价原件及全部必办字段', async () => {
  const {render}=require('./role-page-runtime.cjs');
  const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children||[])]);
  const controls=h=>flatten(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),h.page.data));
  const m=harness({step:'MEASUREMENT'});await m.open();
  assert.ok(!controls(m).some(node=>node.attrs?.bindtap==='openEntrust'||node.attrs?.['data-slot']==='designContract'));
  for(const readonly of [false,true]) {
    const h=harness({step:'QUOTATION'});h.state.canWrite=!readonly;
    h.state.steps[2]={...h.state.steps[2],status:'COMPLETED',fields:{confirmed:true},attachments:[{assetId:'1234',title:'方案 A.pdf'}]};
    await h.open();const nodes=controls(h), labels=nodes.map(node=>node.text||'').join('');
    for(const label of ['设计文件','报价文件','金额','版本','报价范围','沟通日期','下次跟进','沟通结果','已向客户说明','办理说明','快速测算']) assert.ok(labels.includes(label),label);
    assert.equal(labels.includes('关联本客户正式报价'), !readonly);
    assert.equal(labels.includes('查看系统报价'), readonly);
    assert.ok(!nodes.some(node=>node.attrs?.bindchange==='pickPanel'));
    assert.ok(nodes.some(node=>node.tag==='step-supplements'));
    assert.ok(nodes.some(node=>node.attrs?.bindtap==='previewFile'&&node.attrs?.['data-source']==='HOUSE_SELECTION'&&node.attrs?.['data-id']==='1234'));
    await h.page.previewReusedDesign({detail:{value:0}});
    assert.deepEqual(h.callsFor('download').at(-1).args,['42','HOUSE_SELECTION','1234']);
    assert.equal(h.callsFor('save').length+h.callsFor('complete').length+h.callsFor('entrust').length,0);
  }
});

test('07 正式合同签后直达本客户工程移交，首次打开不创建委托', async () => {
  const h=harness({step:'CONTRACT',api:{engineeringHandover:async()=>({customerId:'42',mode:'DIRECT',status:'READY'})}});
  h.state.supportsDirectEngineeringHandover=true;h.state.steps[6].status='COMPLETED';
  await h.open();await tick();
  assert.equal(h.page.data.handoverCard.statusLabel,'待移交工程');
  assert.equal(h.callsFor('entrust').length,0);
  h.page.openHandoverCard();assert.equal(h.navigations.at(-1).url,'/pages/external-handover/index?customerId=42');
  assert.equal(h.callsFor('save').length+h.callsFor('complete').length,0);
});

test('工程移交读取失败可重试，历史已提交包仍按版本查看', async () => {
  const h=harness({step:'CONTRACT',api:{engineeringHandover:async()=>{throw Error('网络失败');}}});
  h.state.supportsDirectEngineeringHandover=true;await h.open();await tick();
  assert.ok(h.page.data.handoverError);assert.equal(h.page.data.handoverCard,null);
  h.overrides.engineeringHandover=async()=>({customerId:'42',mode:'DIRECT',legacyCommissionId:'811'});
  h.overrides.handover=async()=>({customerId:'42',commissionId:'811',status:'ACCEPTED',currentPacket:{status:'ACCEPTED',version:3,managerName:'李工'}});
  await h.page.retryHandover();assert.equal(h.page.data.handoverCard.accepted,true);
  h.page.openHandoverCard();assert.equal(h.navigations.at(-1).url,'/pages/external-handover/index?commissionId=811');
});

test('第08步业务岗保留真实开工事实，无工程查询权限时进入当前客户工程移交', async () => {
  const { render } = require('./role-page-runtime.cjs'), flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
  for (const post of [{ roleCode: 'sales' }, { roleCode: 'sales-lead' }, { roleCode: 'boss', permissions: [] }]) {
    const h = harness({ step: 'START', post }); h.state.steps[7].fields = { projectId: '77', actualStartAt: '2026-11-24', status: 'STARTED' }; await h.open();
    h.page.openSource(); assert.equal(h.navigations.at(-1).url, '/pages/external-handover/index?customerId=42');
    assert.ok(h.page.data.facts.some(fact => fact.value === '2026-11-24')); assert.equal(h.page.data.step.canWrite, false);
    const button = flatten(render(path.join(root, 'miniprogram/pages/customer-flow/index.wxml'), h.page.data)).find(node => node.attrs?.bindtap === 'openSource');
    assert.match(button.children.map(node => node.text || '').join(''), /查看工程移交/);
  }
});

test('第08步具有工程查询权限的门店岗位可进入真实工程，只有项目编号不代表工程读权', async () => {
  for (const roleCode of ['boss', 'engineer', 'finance']) {
    const h = harness({ step: 'START', post: { roleCode, permissions: ['franchise:engineering:query'] } }); h.state.steps[7].fields.projectId = '77'; await h.open();
    h.page.openSource(); assert.equal(h.navigations.at(-1).url, '/pages/build/record/index?view=overview&id=77'); assert.equal(h.page.data.step.canReadEngineering, true);
    assert.equal(h.callsFor('save').length + h.callsFor('complete').length, 0);
  }
});

test('相关办理入口对未保存填写给出提示，保存结果未知或切岗后不跳转', async () => {
  const h = harness({ step: 'QUOTATION' }); await h.open(); h.page.input(event('note', '测量资料尚未保存'));
  h.page.openBudget(); assert.equal(h.navigations.length, 0); assert.ok(h.modal); h.modal.success({ confirm: true }); assert.equal(h.navigations.length, 1);
  h.page.data.uncertain = true; h.page.openBudget(); assert.equal(h.navigations.length, 1);
  h.page.data.uncertain = false; h.page.openBudget(); h.switchSession(); h.modal.success({ confirm: true }); assert.equal(h.navigations.length, 1);
  assert.equal(h.callsFor('save').length + h.callsFor('complete').length, 0);
});

test('未保存提示打开后进入提交或上传状态，确认不跳转', async () => {
  for (const state of ['busy', 'uploading', 'uncertain']) {
    const h = harness({ step: 'QUOTATION' }); await h.open(); h.page.input(event('note', '尚未保存'));
    h.page.openBudget(); assert.ok(h.modal); h.page.data[state] = true; h.modal.success({ confirm: true });
    assert.equal(h.navigations.length, 0, state);
  }
});

test('保存未齐资料只产生草稿，不本地推进百分比；完成先保存再交服务端验证', async () => {
  const h = harness(); await h.open();
  h.page.input(event('note', '本次仅联系，待确定到店时间'));
  await h.page.submit({ currentTarget: { dataset: { action: 'save' } } });
  assert.equal(h.callsFor('save').length, 1); assert.equal(h.callsFor('complete').length, 0);
  assert.equal(h.page.data.workflow.progressPercent, 0); assert.equal(h.page.data.step.status, 'DRAFT');
  await h.page.submit({ currentTarget: { dataset: { action: 'complete' } } });
  assert.equal(h.callsFor('complete').length, 0, '未确认时客户端阻止误提交');
  confirmInvitation(h.page);
  h.overrides.complete = async () => { throw { code: 400, message: '请补充约定到店时间' }; };
  await h.page.submit({ currentTarget: { dataset: { action: 'complete' } } });
  assert.equal(h.callsFor('save').length, 2); assert.equal(h.callsFor('complete').length, 1);
  assert.equal(h.page.data.step.status, 'DRAFT'); assert.equal(h.page.data.workflow.progressPercent, 0);
  assert.match(h.page.data.error, /约定到店/); assert.equal(h.page.data.uncertain, false);
});

test('完成成功采用服务端进度和revision，不要求按顺序办理', async () => {
  const h = harness({ step: 'QUOTATION' }); await h.open();
  h.page.input(event('amountCents', '123456.78')); h.page.input(event('versionLabel', 'V2'));
  const form=copy(h.page.data.form);form.attachments=[{assetId:'800',title:'报价.pdf'}];h.page.change(form);
  h.page.input(event('scope','主体报价'));h.page.input(event('result','客户已知悉'));h.page.input(event('occurredOn',dayText(0)));h.page.toggle(event('communicated',true));
  await h.page.submit({ currentTarget: { dataset: { action: 'complete' } } });
  const save = h.callsFor('save')[0], complete = h.callsFor('complete')[0];
  assert.equal(save.args[1], 'QUOTATION'); assert.equal(save.args[2].fields.amountCents, '12345678');
  assert.equal(save.args[2].revision, 0); assert.equal(complete.args[2].revision, 1);
  assert.notEqual(save.args[3], complete.args[3]);
  assert.equal(h.page.data.workflow.progressPercent, 12.5);
  assert.equal(h.page.data.workflow.steps.find(step => step.code === 'QUOTATION').status, 'COMPLETED');
  assert.equal(h.page.data.step.code, 'CONTRACT');
  assert.equal(h.page.data.workflow.currentStepCode,'INVITATION','跨步办理仍保留服务端真实进度');
});

test('完成请求超时后只重试同一完成命令，不重复保存或允许修改其内容', async () => {
  const h = harness(); await h.open(); let attempts = 0;
  confirmInvitation(h.page);
  h.overrides.complete = async () => {
    if (++attempts === 1) throw { code: -1, message: 'timeout' };
    const result = copy(h.state); result.revision = 2; result.completedCount = 1; result.progressPercent = 12.5;
    Object.assign(result.steps[0], { status: 'COMPLETED', canWrite: false }); return result;
  };
  await h.page.submit({ currentTarget: { dataset: { action: 'complete' } } });
  assert.equal(h.page.data.uncertain, true);
  h.page.input(event('note', '不可悄悄更改')); assert.equal(h.page.data.form.note, '');
  await h.page.runPending();
  assert.equal(h.callsFor('save').length, 1); assert.equal(h.callsFor('complete').length, 2);
  assert.deepEqual(h.callsFor('complete')[0].args, h.callsFor('complete')[1].args);
  assert.equal(h.page.data.workflow.progressPercent, 12.5); assert.equal(h.page.data.uncertain, false);
});

test('保存超时原body和幂等键重试；确定的领域错误不会错误锁为未知结果', async () => {
  const h = harness(); await h.open(); let attempts = 0;
  h.page.input(event('note', '固定的首次填写'));
  h.overrides.save = async () => { if (++attempts === 1) throw { code: 503, message: 'gateway timeout' }; return workflow({ revision: 1 }); };
  await h.page.submit(); assert.equal(h.page.data.uncertain, true);
  h.page.input(event('note', '不应进入重试内容')); await h.page.runPending();
  assert.deepEqual(h.callsFor('save')[0].args, h.callsFor('save')[1].args);
  h.overrides.save = async () => { throw { code: 1099000000, message: '幂等键已被使用' }; };
  h.page.input(event('note', '再次沟通'));
  await h.page.submit(); assert.equal(h.page.data.uncertain, false); assert.match(h.page.data.error, /幂等键/);
});

test('保存或完成结果未知时切回页面仍可点击重试，保留原命令且不再保存一次', async () => {
  const { render } = require('./role-page-runtime.cjs');
  const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
  for (const action of ['save', 'complete']) {
    const h = harness(); await h.open();
    h.page.input(event('note', '待核对的原始记录'));
    if (action === 'complete') confirmInvitation(h.page);
    h.overrides[action] = async () => { throw { code: -1, message: 'timeout' }; };
    await h.page.submit({ currentTarget: { dataset: { action } } });
    const original = h.callsFor(action)[0], pending = h.page._pending;
    h.page.onHide(); await h.page.onShow();
    assert.equal(h.page.data.uncertain, true); assert.equal(h.page._pending, pending);
    assert.equal(h.page.data.error, '', '正常刷新可清除旧读取错误');
    const nodes = flatten(render(path.join(root, 'miniprogram/pages/customer-flow/index.wxml'), h.page.data));
    const retry = nodes.find(node => node.attrs?.bindtap === 'runPending');
    assert.ok(retry, '未确认命令的重试入口不能依赖读取错误');
    assert.match(nodes.map(node => node.text || '').join(''), /保存结果尚未确认/);
    assert.equal(retry.attrs.disabled, false);
    delete h.overrides[action]; await h.page[retry.attrs.bindtap]();
    assert.deepEqual(h.callsFor(action)[1].args, original.args);
    assert.equal(h.callsFor('save').length, action === 'save' ? 2 : 1);
    assert.equal(h.page.data.uncertain, false); assert.equal(h.page._pending, null);
  }
});

test('版本冲突保留填写并停止写入，确认载入最新后才能继续', async () => {
  const h = harness(); await h.open(); h.page.input(event('note', '仍需保留的填写'));
  h.overrides.save = async () => { throw { code: 409, message: '记录已更新' }; };
  await h.page.submit();
  assert.equal(h.page.data.conflict, true); assert.equal(h.page.data.form.note, '仍需保留的填写');
  await h.page.submit(); assert.equal(h.callsFor('save').length, 1);
  h.state.revision = 3; h.state.steps[0].note = '另一同事的记录';
  h.page.reloadLatest(); h.modal.success({ confirm: true }); await tick();
  assert.equal(h.page.data.conflict, false); assert.equal(h.page.data.dirty, false);
  assert.equal(h.page.data.form.note, '另一同事的记录');
});

test('切岗清空旧客户数据与草稿，迟到读取和写入都不能覆盖新会话', async () => {
  const oldGet = deferred(), h = harness({ api: { get: () => oldGet.promise } });
  const first = h.open(); h.switchSession(); h.overrides.get = async () => workflow({ customerName: '新品牌客户' });
  await h.open(); oldGet.resolve(workflow({ customerName: '旧品牌客户' })); await first;
  assert.equal(h.page.data.workflow.customerName, '新品牌客户');
  const oldSave = deferred(); h.overrides.save = () => oldSave.promise;
  h.page.input(event('note', '旧身份草稿')); const saving = h.page.submit();
  h.switchSession(); await h.open(); oldSave.resolve(workflow({ customerName: '旧写入响应', revision: 1 })); await saving;
  assert.equal(h.page.data.workflow.customerName, '新品牌客户'); assert.equal(h.page.data.form.note, '');
  assert.equal(h.page.data.dirty, false); assert.equal(h.page.data.busy, false);
});

test('同会话写入使既有读取失效，迟到GET和旧revision不能覆盖已保存内容', async () => {
  const h = harness(); await h.open(); const pendingGet = deferred();
  h.overrides.get = () => pendingGet.promise; const refreshing = h.page.load();
  h.page.input(event('note', '刚保存的新记录')); await h.page.submit();
  pendingGet.resolve(workflow()); await refreshing;
  assert.equal(h.page.data.workflow.revision, 1); assert.equal(h.page.data.form.note, '刚保存的新记录');
  h.overrides.get = async () => workflow(); await h.page.load();
  assert.equal(h.page.data.workflow.revision, 1); assert.equal(h.page.data.form.note, '刚保存的新记录');
  assert.equal(h.page.data.refreshing, false);
});

for (const code of [1110000000, 1110000001]) {
  test('客户转交/撤写权限领域码' + code + '清除旧数据、草稿与本地附件，拒绝迟到历史', async () => {
    const h = harness(); await h.open(); h.page.input(event('note', '之前有权查看的资料'));
    h.page._localFiles = { '88': '/private.pdf' };
    const pendingHistory = deferred(); h.overrides.records = () => pendingHistory.promise;
    const history = h.page.loadHistory(true);
    h.overrides.get = async () => { throw { code, message: '客户已转交或权限已撤销' }; };
    await h.page.load();
    pendingHistory.resolve({ list: [{ id: '1', stepCode: 'INVITATION', fields: {}, attachments: [], note: '旧历史' }], total: 1 });
    await history;
    assert.equal(h.page.data.workflow, null); assert.equal(h.page.data.form, null); assert.equal(h.page.data.records.length, 0);
    assert.deepEqual(copy(h.page._drafts), {}); assert.deepEqual(copy(h.page._localFiles), {});
    const writing = harness(); await writing.open(); writing.page.input(event('note', '待提交草稿'));
    writing.overrides.save = async () => { throw { code, message: '禁止编辑该客户' }; }; await writing.page.submit();
    assert.equal(writing.page.data.workflow, null); assert.equal(writing.page.data.uncertain, false); assert.equal(writing.page._pending, null);
  });
}

test('403读取或历史查询失败清除敏感内容，失效的深链接不请求客户', async () => {
  const invalid = harness({ customerId: 'not-a-customer' }); await invalid.open();
  assert.equal(invalid.calls.length, 0); assert.match(invalid.page.data.error, /链接无效/);
  const h = harness(); await h.open(); h.page.input(event('note', '私有草稿'));
  h.overrides.records = async () => { throw { code: 403, message: '访问已撤销' }; };
  await h.page.toggleHistory(); assert.equal(h.page.data.workflow, null); assert.equal(h.page.data.form, null);
  assert.deepEqual(copy(h.page._drafts), {}); assert.match(h.page.data.error, /撤销/);
});

test('07/08只读真实事实且没有完成按钮；预算入口仍携带客户上下文', async () => {
  const h = harness(); await h.open();
  h.state.steps[6].fields = { contractId: '81', signedDate: '2026-11-25', totalCents: '30000000', assetId: '90' };
  h.state.steps[7].fields = { projectId: '91', actualStartAt: '2026-11-25T02:00:00Z', managerUserId: '18' };
  h.page.applyWorkflow(h.state);
  const { render } = require('./role-page-runtime.cjs'), file = path.join(root, 'miniprogram/pages/customer-flow/index.wxml');
  const flatten = nodes => nodes.flatMap(n => [n, ...flatten(n.children || [])]);
  for (const code of ['CONTRACT', 'START']) {
    h.page.select(code); await h.page.submit({ currentTarget: { dataset: { action: 'complete' } } });
    assert.equal(h.callsFor('save').length, 0); assert.equal(h.callsFor('complete').length, 0);
    assert.ok(!flatten(render(file, h.page.data)).some(n => n.attrs?.bindtap === 'submit'));
    h.page.openSource();
  }
  assert.equal(h.navigations[0].url, '/pages/workflow/payment-plan/index?customerId=42&mode=sign&contractId=81');
  assert.equal(h.navigations[1].url, '/pages/external-handover/index?customerId=42');
  h.page.select('QUOTATION'); h.page.openBudget();
  assert.equal(h.navigations[2].url, '/design-migration/pages/budget/quick?customerId=42');
  h.page.openSalesQuote(); assert.equal(h.navigations.at(-1).url, '/pages/workflow/index?view=budget&id=42');
});

test('第07步为合同签约，设计合同归档后待办，签署施工合同后回看原单', async () => {
  const h = harness({ step: 'CONTRACT' });
  await h.open();
  const { render } = require('./role-page-runtime.cjs');
  const file = path.join(root, 'miniprogram/pages/customer-flow/index.wxml');
  const renderedText = node => node.text || (node.children || []).map(renderedText).join('');
  const visible = () => render(file, h.page.data).map(renderedText).join('');
  assert.equal(h.page.data.step.name, '合同签约');
  assert.match(visible(), /办理施工合同/);
  Object.assign(h.state.steps[6], { status: 'COMPLETED', fields: { contractId: '8101', signedDate: '2026-11-25', totalCents: '100000' } });
  Object.assign(h.state, { completedCount: 1, progressPercent: 12.5 });
  h.page.applyWorkflow(h.state);
  assert.equal(h.page.data.step.statusLabel, '已完成');
  assert.match(visible(), /8101/);
  assert.match(visible(), /查看施工合同/);
  assert.doesNotMatch(visible(), /设计服务合同可归入设计委托档案/);
});

test('文本输入长度和后端契约一致，避免保存时才发现已超限', async () => {
  const h = harness({ step: 'QUOTATION' }); await h.open();
  const { render } = require('./role-page-runtime.cjs'), file = path.join(root, 'miniprogram/pages/customer-flow/index.wxml');
  const flatten = nodes => nodes.flatMap(n => [n, ...flatten(n.children || [])]);
  const controls = () => flatten(render(file, h.page.data));
  assert.ok(controls().some(n => n.attrs?.['data-key'] === 'scope' && n.attrs.bindchange === 'pickSuggestion'));
  h.page.pickSuggestion(event('scope',3));h.page.pickSuggestion(event('result',3));
  assert.equal(Number(controls().find(n => n.attrs?.['data-key'] === 'scope').attrs.maxlength), 1000);
  assert.equal(Number(controls().find(n => n.attrs?.['data-key'] === 'result').attrs.maxlength), 1000);
  h.page.select('INTRODUCTION');
  h.page.pickSuggestion(event('requirements',model.choices('INTRODUCTION','requirements').indexOf(model.customChoice)));
  assert.equal(Number(controls().find(n => n.tag==='textarea' && n.attrs?.['data-key'] === 'requirements').attrs.maxlength), 4000);
  assert.equal(controls().find(n => n.attrs?.['data-key'] === 'receptionist').attrs.maxlength, 1000);
});

test('查看完整历史版本和历史附件使用节点受控下载，分页失败可重试', async () => {
  const record = { id: '10', stepCode: 'QUOTATION', type: 'SAVE', fields: { amountCents: '123456', versionLabel: 'V1', scope: '主体工程' },
    attachments: [{ assetId: '88', title: 'V1报价.pdf' }], createdAt: '2026-11-25T01:00:00Z', actorName: '经办甲' };
  let page2Attempts = 0;
  const h = harness({ api: { records: async (_id, pageNo) => {
    if (pageNo === 1) return { list: [record], total: 2 };
    if (++page2Attempts === 1) throw { code: -1, message: '加载未完成' };
    return { list: [record, { ...record, id: '11' }], total: 2 };
  } } });
  await h.open(); await h.page.toggleHistory(); await h.page.moreHistory();
  assert.equal(h.page.data.records.length, 1); assert.match(h.page.data.historyError, /加载/);
  await h.page.retryHistory(); assert.equal(h.page.data.records.length, 2); assert.equal(h.page.data.historyMore, false);
  h.page.viewRecord({ currentTarget: { dataset: { id: '10' } } });
  assert.equal(h.page.data.activeRecord.details.find(f => f.label === '正式报价金额').value, '1234.56');
  await h.page.previewFile({ currentTarget: { dataset: { id: '88' } } });
  assert.deepEqual(h.callsFor('download')[0].args, ['42', 'QUOTATION', '88']); assert.equal(h.preview.filePath, '/download.pdf');
});

test('上传失败不能切步或提交，重试成功关联资产后才能保存', async () => {
  let attempts = 0;
  const h = harness({ upload: async () => { if (++attempts === 1) throw Error('上传网络中断'); return { assetId: '800', title: '外部方案.pdf' }; } });
  await h.open(); h.page.select('HOUSE_SELECTION'); await h.page.startUpload({ path: '/local.pdf', name: '外部方案.pdf' });
  assert.equal(h.page.data.uploadFailed, true); await h.page.submit(); assert.equal(h.callsFor('save').length, 0);
  h.page.selectStep({ currentTarget: { dataset: { code: 'INVITATION' } } }); assert.equal(h.page.selectedCode, 'HOUSE_SELECTION');
  await h.page.retryUpload(); assert.equal(h.page.data.form.attachments[0].assetId, '800');
  await h.page.submit(); assert.equal(h.callsFor('save')[0].args[2].attachments[0].assetId, '800');
});

test('灵感选择回传保留其他填写，切岗后的选择回传被拒绝', async () => {
  const h = harness({ step: 'HOUSE_SELECTION' }); await h.open();
  h.page.input(event('selectionResult', '客户希望增加卧室')); h.page.chooseReference();
  const picker = h.navigations[0]; assert.match(picker.url, /pick=workflow&customerId=42/);
  picker.events.workflowReference({ caseId: '801', title: '庭院三层' });
  assert.equal(h.page.data.form.fields.referenceCaseId, '801'); assert.equal(h.page.data.form.fields.selectionResult, '客户希望增加卧室');
  h.switchSession(); await h.open(); picker.events.workflowReference({ caseId: '802', title: '旧身份回传' });
  assert.equal(h.page.data.form.fields.referenceCaseId, '');
});

test('客户列表仅剩开工待办时以 currentStepCode 显示开工大吉，不把 nextStepCode=null 当作全部完成', () => {
  const crm = require('../miniprogram/utils/platform-crm');
  const row = crm.customerRow({
    id: '900719925474099999', name: '待开工客户', createTime: 0, lastFollowAt: 1,
    workflow: {
      status: 'ACTIVE', completedCount: 7, totalSteps: 8, progressPercent: 87.5,
      currentStepCode: 'START', nextStepCode: null,
      start: { status: 'TODO', fields: { projectId: '77', commissionStatus: 'ACCEPTED' } }
    }
  }, { canWrite: true, today: '2026-11-27' });
  assert.equal(row.stageName, '开工大吉');
  assert.equal(row.progress, '7/8步 · 87.5%');
  assert.equal(row.engineeringHint, '工程已接收，待实际开工');
  assert.equal(row.off, false);
  assert.notEqual(row.stageName, '业务八步完成');
});

test('客户列表使用批量内联摘要，下次跟进日期读客户表，按钮统一进八步页', () => {
  const crm = require('../miniprogram/utils/platform-crm');
  const row = crm.customerRow({ id: '900719925474099999', name: '客户', createTime: 0, lastFollowAt: 1, nextVisitDate: [2026, 12, 1],
    workflow: { status: 'ACTIVE', completedCount: 3, totalSteps: 8, progressPercent: 37.5, currentStepName: '带看工地', nextContactOn: '2026-11-27' } }, { canWrite: true, today: '2026-11-25' });
  assert.equal(row.stageName, '带看工地'); assert.equal(row.appointment, '2026-12-01'); assert.match(row.detail, /12-01/);
  assert.equal(row.workflow.nextContactOn, '2026-11-27', '八步邀约日期保持在原摘要');
  assert.equal(row.progress, '3/8步 · 37.5%'); assert.equal(row.action, '客户跟进'); assert.equal(row.off, false);
  assert.equal(row.workflow.progressPercent, 37.5); assert.equal(row.flowUrl, '/pages/customer-flow/index?customerId=900719925474099999');
  assert.match(row.url, /pages\/workflow\/index\?view=customer/); assert.doesNotMatch(row.url, /modal=follow/);
});

test('流失与暂缓的客户置灰且不进到期催办；暂缓未来日期仍可查看；再次咨询的流失客户突出显示', () => {
  const crm = require('../miniprogram/utils/platform-crm');
  const day = '2026-11-26';
  const lost = crm.customerRow({ id: '1', name: '刘先生', lastFollowAt: 1, workflow: { status: 'LOST', statusReason: '选了同行', completedCount: 4, totalSteps: 8, progressPercent: 50 } }, { today: day });
  assert.equal(lost.stageName, '已流失'); assert.equal(lost.cue, '选了同行'); assert.equal(lost.off, true); assert.equal(lost.action, '查看 / 恢复');
  const paused = crm.customerRow({ id: '2', name: '陈先生', lastFollowAt: 1, nextVisitDate: [2027, 3, 15], workflow: { status: 'PAUSED', completedCount: 2, totalSteps: 8, progressPercent: 25 } }, { today: day });
  assert.equal(paused.stageName, '暂缓'); assert.equal(paused.cue, '暂缓'); assert.equal(paused.detail, '暂缓 · 原定 03-15 再联系'); assert.equal(paused.off, true);
  const again = crm.customerRow({ id: '3', name: '周先生', lastFollowAt: 1, workflow: { status: 'LOST', reconsulted: true, completedCount: 2, totalSteps: 8, progressPercent: 25 } }, { today: day });
  assert.equal(again.cue, '再次咨询'); assert.equal(again.cueTone, 'tone-warning');
  const overdue = crm.customerRow({ id: '4', name: '钱女士', lastFollowAt: 1, nextVisitDate: [2026, 11, 24], workflow: { status: 'ACTIVE', completedCount: 2, totalSteps: 8, progressPercent: 25 } }, { today: day });
  assert.equal(overdue.cue, '逾期 2 天');
  assert.deepEqual(crm.tabFilter([overdue, lost, paused, again], 'due', { today: day }).map(row => row.id), ['4']);
  assert.deepEqual(crm.tabFilter([overdue, lost, paused, again], 'appointments', { today: day }).map(row => row.id), ['2']);
  const follow = require('../miniprogram/pages/workflow/customer-follow');
  assert.deepEqual(follow.railView({ currentStepCode: 'HOUSE_SELECTION', steps: [{ code: 'INVITATION', status: 'COMPLETED' }, { code: 'INTRODUCTION', status: 'COMPLETED' }, { code: 'HOUSE_SELECTION', status: 'TODO' }] }).map(row => row.active), [false, false, true]);
  const timeline = follow.timelineView({ list: [{ id: '9', stepCode: 'INTRODUCTION', type: 'CONSULT', note: '想了解两层报价', createdAt: Date.now(), actorName: '李业务', attachments: [] }], total: 9 });
  assert.equal(timeline.timeline[0].title, '店面讲解 · 再次咨询'); assert.equal(timeline.timeline[0].kind, 'lead'); assert.equal(timeline.timelineMore, true); assert.equal(timeline.timelineTotal, 9);
  // 时间线行显示业务发生日期；业务日期早于录入日标「补录」，无业务日期回退录入时刻。
  const backdated = follow.timelineView({ list: [
    { id: '10', stepCode: 'MEASUREMENT', type: 'COMPLETE', occurredOn: '2026-11-20', createdAt: '2026-12-01T02:00:00Z', actorName: '张业务', attachments: [] },
    { id: '11', stepCode: 'INVITATION', type: 'SUPPLEMENT', occurredOn: null, createdAt: '2026-12-01T02:00:00Z', actorName: '张业务', attachments: [] }
  ], total: 2 });
  assert.equal(backdated.timeline[0].time, '11-20'); assert.equal(backdated.timeline[0].backdated, true);
  assert.equal(backdated.timeline[1].backdated, false); assert.match(backdated.timeline[1].time, /^\d\d-\d\d \d\d:\d\d$/);
});

test('明确未上传后页面允许换票重传，保留文件字节并清除原票据；切岗后不能重传', async () => {
  let attempts = 0, original;
  const bytes = new ArrayBuffer(4);
  const h = harness({ upload: async pending => {
    if (++attempts === 1) {
      original = pending;
      Object.assign(pending, { bytes, mimeType: 'application/pdf', ticket: { assetId: '811' }, putAttempted: true, restartRequired: true });
      throw { code: 1071000001, msg: '资产尚未上传完成，请重试' };
    }
    assert.notEqual(pending, original); assert.equal(pending.bytes, bytes); assert.equal(pending.file, original.file);
    assert.equal(pending.ticket, undefined); assert.equal(pending.putAttempted, undefined);
    return { assetId: '812', title: '现场测量.pdf', mimeType: 'application/pdf' };
  } });
  await h.open(); await h.page.startUpload({ path: '/file.pdf', name: '现场测量.pdf' });
  assert.equal(h.page.data.uploadFailed, true); assert.equal(h.page.data.uploadRestartAllowed, true);
  await h.page.restartUpload();
  assert.equal(attempts, 2); assert.equal(h.page.data.form.attachments[0].assetId, '812');
  assert.equal(h.page.data.uploadRestartAllowed, false); assert.equal(h.page.data.uploadFailed, false);
  h.page._pendingFile = original; h.switchSession(); await h.page.restartUpload(); assert.equal(attempts, 2);
  const wxml = fs.readFileSync(path.join(root, 'miniprogram/pages/customer-flow/index.wxml'), 'utf8');
  assert.match(wxml, /wx:if="\{\{uploadRestartAllowed\}\}"[^>]+bindtap="restartUpload"/);
  assert.match(wxml, /wx:if="\{\{uploadRetryable\}\}"[^>]+bindtap="retryUpload"/);
});


test('新办理日取上海当天，快捷到店含具体日期时间，确认与历史留给经办人', async () => {
  const entry = require('../miniprogram/pages/customer-flow/visit-entry');
  const before = Date.parse('2026-11-26T15:59:59.000Z'), after = before + 1000;
  const h = harness(), raw = h.state.steps[0], a = model.form(raw), b = model.form(raw);
  entry.defaultDate(raw, a, before); entry.defaultDate(raw, b, after);
  assert.equal(a.occurredOn, '2026-11-26'); assert.equal(b.occurredOn, '2026-11-27');
  assert.deepEqual(entry.appointmentTimes(before)[0], { date: '2026-11-27', time: '09:00', label: '明天 11-27 09:00' });
  await h.open(); const page = h.page;
  const choose = (kind,index=0) => page.chooseVisitEntry({ currentTarget: { dataset: { kind,index } } });
  assert.equal(page.data.form.fields.invitationResult, ''); assert.equal(page.data.form.appointmentDate, '');
  choose('time'); assert.equal(page.data.form.appointmentDate, page.data.visitTimes[0].date); assert.equal(page.data.form.appointmentTime, page.data.visitTimes[0].time);
  assert.equal(page.data.form.fields.invitationResult, ''); assert.equal(h.callsFor('save').length+h.callsFor('complete').length,0);
  page.input(event('occurredOn','')); page.select('SITE_VISIT'); page.select('INVITATION'); assert.equal(page.data.form.occurredOn,'');
  const historical={...raw,status:'DRAFT',revision:2,occurredOn:'2026-11-15'}; const old=model.form(historical);entry.defaultDate(historical,old,after);assert.equal(old.occurredOn,'2026-11-15');
  const unknown={...historical,occurredOn:null}, blank=model.form(unknown);entry.defaultDate(unknown,blank,after);assert.equal(blank.occurredOn,'');
  assert.ok(!h.callsFor('save').length && !h.callsFor('complete').length);
});

test('讲解仅带同一客户档案与当前任职本人的资料，可编辑反馈且不会保存', async () => {
  const profile=deferred(), customer=deferred(), h=harness({step:'INTRODUCTION',post:{userId:'9007199254740993121',orgId:'9'},loginUser:'9007199254740993121',
    api:{entryProfile:()=>profile.promise,entryCustomer:()=>customer.promise}});
  await h.open();profile.resolve({id:'9007199254740993121',nickname:'孙老师'});customer.resolve({customer:{id:'42',summary:'两层半、老人房在一楼'}});await tick();
  const p=h.page;assert.equal(p.data.form.fields.receptionist,'孙老师');assert.equal(p.data.form.fields.requirements,'两层半、老人房在一楼');assert.equal(p.data.dirty,false);
  p.input(event('feedback','已看展厅'));const feedbackEvent={currentTarget:{dataset:{kind:'feedback',index:0}}};p.chooseVisitEntry(feedbackEvent);p.chooseVisitEntry(feedbackEvent);
  assert.equal(p.data.form.fields.feedback,'已看展厅\n想进一步了解');p.input(event('feedback','家人讨论后再联系'));assert.equal(p.data.form.fields.feedback,'家人讨论后再联系');
  assert.deepEqual(h.callsFor('entryCustomer')[0].args,['42']);assert.equal(h.callsFor('entryProfile').length,1);assert.equal(h.callsFor('save').length+h.callsFor('complete').length,0);
  const mismatch=harness({step:'INTRODUCTION',post:{userId:'55',orgId:'9'},loginUser:'55',api:{entryCustomer:async()=>({customer:{id:'43',summary:'其他客户'}}),entryProfile:async()=>({id:'56',nickname:'他人'})}});
  await mismatch.open();await tick();assert.equal(mismatch.page.data.form.fields.requirements,'');assert.equal(mismatch.page.data.form.fields.receptionist,'');
});

test('迟到的客户摘要按自定义需求展开，业务员已主动开始自定义时不再打断',async()=>{
  const customer=deferred(),h=harness({step:'INTRODUCTION',api:{entryCustomer:()=>customer.promise}});
  await h.open();
  const summary='三代同堂，老人房在一层\n保留南向院落';
  customer.resolve({customer:{id:'42',companyId:'9',summary}});await tick();
  assert.equal(h.page.data.form.fields.requirements,summary);
  assert.equal(h.page.data.expanded.requirements,true);
  assert.equal(h.page.data.fields.find(row=>row.key==='requirements').choiceIndex,
    model.choices('INTRODUCTION','requirements').indexOf(model.customChoice));

  const late=deferred(),manual=harness({step:'INTRODUCTION',api:{entryCustomer:()=>late.promise}});
  await manual.open();
  manual.page.pickSuggestion(event('requirements',model.choices('INTRODUCTION','requirements').indexOf(model.customChoice)));
  assert.equal(manual.page.data.dirty,false);
  late.resolve({customer:{id:'42',companyId:'9',summary:'后台稍后返回的摘要'}});await tick();
  assert.equal(manual.page.data.form.fields.requirements,'');
  assert.equal(manual.page.data.expanded.requirements,true);
});

test('讲解预填失败提示手填，任职失效时关闭当前流程', async () => {
  const options = {step:'INTRODUCTION',post:{userId:'55',orgId:'9'},loginUser:'55'};
  const network = harness({...options, api:{entryProfile:async()=>{throw Error('网络暂不可用');}}});
  await network.open(); await tick();
  assert.equal(network.page.data.form.fields.receptionist, '');
  assert.ok(network.toasts.some(toast => toast.title === '接待人读取失败，请手动填写'));
  const expired = harness({...options, api:{entryProfile:async()=>{throw {code:401,message:'请重新登录'};}}});
  await expired.open(); await tick();
  assert.equal(expired.page.data.workflow, null);
  assert.equal(expired.page.data.error, '请重新登录');
});

test('现场测量自动带入本客户登记地址，手填和已有实测地址优先', async () => {
  const customer=deferred(),h=harness({step:'MEASUREMENT',post:{userId:'20',orgId:'9'},loginUser:'20',
    api:{entryCustomer:()=>customer.promise,entryProfile:async()=>{throw Error('测量步骤不应请求个人档案');}}});
  await h.open();assert.deepEqual(h.callsFor('entryCustomer')[0].args,['42']);
  customer.resolve({customer:{id:'42',province:'湖北省',city:'武汉市',district:'洪山区',town:'关山街道',village:'周店村',addressDetail:'12号'}});await tick();
  assert.equal(h.page.data.form.fields.address,'湖北省 武汉市 洪山区 关山街道 周店村 12号');assert.equal(h.page.data.dirty,false);
  assert.equal(h.callsFor('entryProfile').length,0);assert.equal(h.callsFor('save').length+h.callsFor('complete').length,0);
  const late=deferred(),l=harness({step:'MEASUREMENT',api:{entryCustomer:()=>late.promise}});
  await l.open();l.page.input(event('address','现场改在村委会对面'));late.resolve({customer:{id:'42',province:'湖北省',city:'武汉市'}});await tick();
  assert.equal(l.page.data.form.fields.address,'现场改在村委会对面');
  const mismatch=harness({step:'MEASUREMENT',api:{entryCustomer:async()=>({customer:{id:'43',province:'湖南省'}})}});
  await mismatch.open();await tick();assert.equal(mismatch.page.data.form.fields.address,'');
  const old=harness({step:'MEASUREMENT'});Object.assign(old.state.steps[4],{status:'DRAFT',revision:3,fields:{address:'实测在南侧新址'}});await old.open();
  assert.equal(old.callsFor('entryCustomer').length,0);assert.equal(old.page.data.form.fields.address,'实测在南侧新址');
});

test('测量优先使用本流程登记地址，客户详情不可用也能带入且不覆盖用户清空', async () => {
  const h=harness({step:'MEASUREMENT',api:{entryCustomer:async()=>{throw Error('客户详情不可用');}}});
  h.state.registrationAddress='重登的新地址';
  await h.open();await tick();
  assert.equal(h.page.data.form.fields.address,'重登的新地址');
  assert.equal(h.page.data.dirty,false);
  h.page.input(event('address',''));
  h.page.select('SITE_VISIT');h.page.select('MEASUREMENT');
  assert.equal(h.page.data.form.fields.address,'');
  assert.equal(h.callsFor('entryCustomer').length,0);
  assert.equal(h.toasts.length,0);
  const legacy=harness({step:'MEASUREMENT',api:{entryCustomer:async()=>({customer:{id:'42',city:'主档地址'}})}});
  legacy.state.registrationAddress='  ';
  await legacy.open();await tick();
  assert.equal(legacy.page.data.form.fields.address,'主档地址');
});

test('从带看完成后直接进入测量时使用本次回执的登记地址', async () => {
  const h=harness({step:'SITE_VISIT'});
  for(const step of h.state.steps.slice(0,3)) Object.assign(step,{status:'COMPLETED',canWrite:false});
  h.state.registrationAddress='最新登记的地点';
  await h.open();
  h.page.input(event('occurredOn',dayText(0)));h.page.input(event('siteName','某施工案例'));h.page.input(event('feedback','现场已讲解'));
  await h.page.submit({currentTarget:{dataset:{action:'complete'}}});
  assert.equal(h.page.selectedCode,'MEASUREMENT');
  assert.equal(h.page.data.form.fields.address,'最新登记的地点');
  assert.equal(h.callsFor('entryCustomer').length,0);
});

test('测量先填日期、测量人或勾选核对，迟到的登记地址仍补入草稿并要求重新核对', async () => {
  const source=deferred(), h=harness({step:'MEASUREMENT',api:{entryCustomer:()=>source.promise}});
  await h.open();
  const page=h.page;
  page.input(event('occurredOn','2026-10-03'));
  page.input(event('measurer','经办人'));
  page.toggle(event('checked',true));
  source.resolve({customer:{id:'42',companyId:'9',village:'青山村',addressDetail:'三组'}});
  await tick();
  assert.equal(page.data.form.fields.address,'青山村 三组');
  assert.equal(page.data.fields.find(row=>row.key==='address').value,'青山村 三组');
  assert.equal(page.data.form.fields.checked,false);
  assert.equal(page.data.completionIssues.some(item=>item.key==='address'),false);
  assert.equal(page.data.completionIssues.some(item=>item.key==='checked'),true);
  assert.equal(page.data.dirty,true);
  page.select('SITE_VISIT');page.select('MEASUREMENT');
  assert.equal(page.data.form.fields.address,'青山村 三组');
  assert.equal(page.data.form.fields.measurer,'经办人');
  assert.equal(page.data.form.occurredOn,'2026-10-03');
  assert.equal(page.data.form.fields.checked,false);
  assert.equal(h.callsFor('entryCustomer').length,1);
  await page.submit();
  assert.equal(h.callsFor('save')[0].args[2].fields.address,'青山村 三组');
});

test('测量原件上传前、中、后返回的地址均与附件一起保留', async () => {
  for (const when of ['before','during','after']) {
    const source=deferred(), upload=deferred();
    const h=harness({step:'MEASUREMENT',api:{entryCustomer:()=>source.promise},upload:()=>upload.promise});
    const fill=async()=>{source.resolve({customer:{id:'42',city:'示例市'}});await tick();};
    await h.open();
    if(when==='before') await fill();
    const pending=h.page.startUpload({path:'/example.pdf',name:'测量资料.pdf'});
    if(when==='during') await fill();
    upload.resolve({assetId:'800',title:'测量资料.pdf',mimeType:'application/pdf'});
    await pending;
    if(when==='after') await fill();
    assert.equal(h.page.data.form.fields.address,'示例市',when);
    assert.equal(h.page.data.form.attachments[0].assetId,'800');
    assert.equal(h.page.data.dirty,true);
    h.page.select('SITE_VISIT');h.page.select('MEASUREMENT');
    assert.equal(h.page.data.form.fields.address,'示例市',when);
    assert.equal(h.page.data.form.attachments[0].assetId,'800');
  }
});

test('已保存的可写测量草稿缺地址时补齐，已完成和只读记录保持原样', async () => {
  const h=harness({step:'MEASUREMENT',api:{entryCustomer:async()=>({customer:{id:'42',city:'示例市'}})}});
  Object.assign(h.state.steps[4],{status:'DRAFT',revision:3,fields:{width:'12',checked:true},attachments:[{assetId:'81',title:'原件'}]});
  await h.open();await tick();
  assert.equal(h.page.data.form.fields.address,'示例市');
  assert.equal(h.page.data.form.fields.checked,false);
  assert.equal(h.page.data.form.fields.width,'12');
  assert.equal(h.page.data.form.attachments[0].assetId,'81');
  assert.equal(h.page.data.dirty,false);
  assert.equal(h.callsFor('save').length,0);
  for (const patch of [{status:'DRAFT',canWrite:false},{status:'COMPLETED',canWrite:false,canReopen:true}]) {
    const old=harness({step:'MEASUREMENT'});
    Object.assign(old.state.steps[4],patch);
    await old.open();
    if(patch.canReopen) old.page.reopen();
    assert.equal(old.callsFor('entryCustomer').length,0);
  }
});

test('实测地址主动清空后，迟到的客户资料、切换步骤和保存回显不重新填入', async () => {
  const source=deferred(),h=harness({step:'MEASUREMENT',api:{entryCustomer:()=>source.promise}});
  await h.open();
  h.page.input(event('address','临时地址'));h.page.input(event('address',''));
  source.resolve({customer:{id:'42',city:'示例市'}});await tick();
  assert.equal(h.page.data.form.fields.address,'');
  h.page.select('SITE_VISIT');h.page.select('MEASUREMENT');await tick();
  assert.equal(h.page.data.form.fields.address,'');
  await h.page.submit();await tick();
  assert.equal(h.page.data.form.fields.address,'');
  assert.equal(h.callsFor('entryCustomer').length,1);
});

test('重新显示测量页时只使用本次客户详情，保留未保存的其他字段，权限失效则清空', async () => {
  const first=deferred(),latest=deferred();
  const h=harness({step:'MEASUREMENT',api:{entryCustomer:()=>first.promise}});
  await h.open();
  h.page.input(event('width','13'));
  h.page.onHide();
  h.overrides.entryCustomer=()=>latest.promise;
  await h.open();
  first.resolve({customer:{id:'42',city:'旧地址'}});await tick();
  assert.equal(h.page.data.form.fields.address,'');
  latest.resolve({customer:{id:'42',city:'新地址'}});await tick();
  assert.equal(h.page.data.form.fields.address,'新地址');
  assert.equal(h.page.data.form.fields.width,'13');
  assert.equal(h.page.data.dirty,true);
  const revoked=harness({step:'MEASUREMENT',api:{entryCustomer:async()=>{throw {code:403,message:'无权限'};}}});
  await revoked.open();await tick();
  assert.equal(revoked.page.data.workflow,null);
});

test('测量地址迟到时，不跨步骤、岗位、公司或保存中的请求写表单', async () => {
  for (const scenario of ['step','session','company','saving']) {
    const source=deferred(),saving=deferred();
    const h=harness({step:'MEASUREMENT',api:{entryCustomer:()=>source.promise,save:()=>saving.promise}});
    await h.open();
    h.page.input(event('measurer','经办人'));
    if(scenario==='step') h.page.select('SITE_VISIT');
    if(scenario==='session') h.switchSession();
    const pending=scenario==='saving'?h.page.submit():null;
    source.resolve({customer:{id:'42',companyId:scenario==='company'?'10':'9',city:'示例市'}});await tick();
    assert.equal(h.page.data.form.fields.address,'',scenario);
    if(scenario==='saving') {
      assert.equal(h.callsFor('save')[0].args[2].fields.address,'');
      saving.reject({code:409,message:'版本冲突'});await pending;
    }
  }
});

test('切公司、已有历史、用户开始输入后，迟到的默认来源均不覆盖草稿', async () => {
  const source=deferred(), me=deferred();const h=harness({step:'INTRODUCTION',post:{userId:'20',orgId:'9'},loginUser:'20',api:{entryCustomer:()=>source.promise,entryProfile:()=>me.promise}});
  await h.open();h.page.input(event('requirements','手填新的需求'));source.resolve({customer:{id:'42',summary:'过期'}});me.resolve({id:'20',nickname:'自动名'});await tick();
  assert.equal(h.page.data.form.fields.requirements,'手填新的需求');assert.equal(h.page.data.form.fields.receptionist,'');
  const returned=deferred(),p=harness({step:'INTRODUCTION',api:{entryCustomer:()=>returned.promise}});await p.open();p.switchSession();returned.resolve({customer:{id:'42',summary:'旧岗'}});await tick();assert.equal(p.page.data.form.fields.requirements,'');
  const old=harness({step:'INTRODUCTION'});Object.assign(old.state.steps[1],{status:'DRAFT',revision:4,occurredOn:'2026-10-01',fields:{feedback:'先前'}});await old.open();assert.equal(old.callsFor('entryCustomer').length,0);assert.equal(old.page.data.form.fields.receptionist,'');assert.equal(old.page.data.form.occurredOn,'2026-10-01');
  const ro=harness({step:'INTRODUCTION'});ro.state.canWrite=false;await ro.open();assert.equal(ro.callsFor('entryCustomer').length,0);assert.equal(ro.page.data.form.occurredOn,'');assert.deepEqual(ro.page.data.visitFeedback,[]);
});

test('带看仅选本客户已办快照，排除草稿和其他步骤，分页与手填反馈均可用', async () => {
  const first={id:'9007199254740993133',stepCode:'SITE_VISIT',type:'COMPLETE',fields:{siteName:'一号工地',address:'杨柳村'}}, second={...first,id:'9007199254740993134',fields:{siteName:'二号工地',address:'河西'}};
  const h=harness({step:'SITE_VISIT',api:{records:async(id,p)=>{assert.equal(id,'42');assert.equal(p,2);return{total:23,list:[first,second,{...first,customerId:'88',id:'55',fields:{siteName:'他客工地'}}]};}}});
  h.state.events=[first,{...first,id:'20',type:'SAVE',fields:{siteName:'拟带看'}},{...second,stepCode:'MEASUREMENT'}];h.state.hasMoreEvents=true;await h.open();
  assert.deepEqual(h.page.data.visitSites.map(s=>s.name),['一号工地']);await h.page.moreVisitSites();assert.deepEqual(h.page.data.visitSites.map(s=>s.name),['一号工地','二号工地']);
  h.page.chooseVisitEntry({currentTarget:{dataset:{kind:'site',index:1}}});assert.equal(h.page.data.form.fields.siteName,'二号工地');assert.equal(h.page.data.form.fields.address,'河西');
  h.page.chooseVisitEntry({currentTarget:{dataset:{kind:'feedback',index:0}}});h.page.input(event('feedback','业主希望下周再看基础做法'));assert.equal(h.page.data.form.fields.feedback,'业主希望下周再看基础做法');assert.equal(h.callsFor('save').length+h.callsFor('complete').length,0);
  const none=harness({step:'SITE_VISIT'});await none.open();assert.deepEqual(none.page.data.visitSites,[]);none.page.input(event('siteName','手填地点'));assert.equal(none.page.data.form.fields.siteName,'手填地点');
});


test('当前客户读权撤回会清除建议，较早历史失败可重试且不能覆写另一客户', async () => {
  const h=harness({step:'INTRODUCTION',api:{entryCustomer:async()=>{throw {code:1110000001,message:'客户已转交'};}}});
  await h.open();await tick();assert.equal(h.page.data.workflow,null);assert.equal(h.page.data.form,null);assert.deepEqual(h.page.data.visitSites,[]);
  const held=deferred(), history=harness({step:'SITE_VISIT',api:{records:()=>held.promise}});
  history.state.hasMoreEvents=true;await history.open();const pending=history.page.moreVisitSites();history.page.select('INVITATION');
  held.resolve({total:25,list:[{id:'198',stepCode:'SITE_VISIT',type:'COMPLETE',fields:{siteName:'上一步记录'}}]});await pending;assert.deepEqual(history.page.data.visitSites,[]);
  const render = require('./role-page-runtime.cjs').render, file = path.join(root,'miniprogram/pages/customer-flow/index.wxml');
  const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
  assert.ok(!flatten(render(file,history.page.data)).some(n=>n.attrs?.['data-kind']==='time'));
  history.page.pick(event('invitationResult', 1));
  assert.ok(flatten(render(file,history.page.data)).some(n=>n.attrs?.['data-kind']==='time' && n.attrs?.bindtap==='chooseVisitEntry'));
  history.state.canWrite=false;await history.open();assert.ok(!flatten(render(file,history.page.data)).some(n=>n.attrs?.bindtap==='chooseVisitEntry'));
});

test('带看由经办人填写原因后主动跳过，续办复用原命令，业务和总部显示原事实', async () => {
  const h = harness({step:'SITE_VISIT'}), page = h.page;
  const reason = '客户已现场看过自家工程，决定本次免带看';
  const createdAt = 1795691044.078718, evidence = {reason, actorUserId:'42', actorName:'张工', actorPostId:'18'};
  const receipt = {id:'9007199254740998123',stepCode:'SITE_VISIT',type:'SKIP',note:reason,createdAt,actorUserId:'42',actorName:'张工',fields:{visitSkip:evidence}};
  let calls = 0;
  h.overrides.skipVisit = async () => {
    if (++calls === 1) throw Error('回执丢失');
    Object.assign(h.state, {revision:1,completedCount:1,progressPercent:12.5,currentStepCode:'MEASUREMENT',events:[receipt]});
    Object.assign(h.state.steps[3], {status:'SKIPPED',revision:1,note:reason,fields:{visitSkip:evidence},completedAt:createdAt,canWrite:false,canComplete:false,canReopen:true});
    return copy(h.state);
  };
  h.overrides.records = async () => ({list:[receipt],total:1});
  await h.open(); page.skipVisit(); assert.equal(h.modal.confirmText,'跳过带看');
  await h.modal.success({confirm:false,content:reason}); assert.equal(h.callsFor('skipVisit').length,0);
  page.skipVisit(); await h.modal.success({confirm:true,content:'  '}); assert.match(page.data.error,/原因/);
  page.skipVisit(); await h.modal.success({confirm:true,content:reason}); assert.equal(page.data.uncertain,true);
  await page.runPending(); const attempts=h.callsFor('skipVisit');
  assert.deepEqual(attempts[0].args,attempts[1].args);assert.deepEqual(attempts[0].args[1],{revision:0,reason});
  assert.equal(page.data.workflow.completedCount,1); assert.equal(page.data.step.code,'MEASUREMENT');
  page.select('SITE_VISIT'); assert.equal(page.data.step.statusLabel,'已跳过');
  assert.deepEqual(page.data.facts.map(f=>f.value),[reason,'张工','2026-11-26 19:04']);
  assert.equal(h.callsFor('complete').length,0);assert.equal(h.callsFor('save').length,0);
  await page.toggleHistory(); page.viewRecord({currentTarget:{dataset:{id:receipt.id}}});
  assert.equal(page.data.activeRecord.actionLabel,'已跳过带看');assert.deepEqual(page.data.activeRecord.details,[]);
  const hq = require('../miniprogram/pages/headquarters/model');
  const readonly = copy(h.state);readonly.canWrite=false;
  for(const step of readonly.steps) Object.assign(step,{canWrite:false,canReopen:false,canComplete:false});
  const view = hq.customer({id:'42',companyId:'9',readOnly:true,workflow:readonly},()=>{throw Error('跳过没有现场原件')});
  assert.equal(view.steps[3].status,'已跳过');assert.equal(view.steps[3].note,reason);
  assert.deepEqual(view.steps[3].fields.map(f=>f.value),['张工','2026-11-26 19:04']);
  assert.equal(hq.records([receipt],'42',()=>{})[0].type,'已跳过带看');
});

test('其他步骤、已实际带看及过期的免带看弹窗均不能发出跳过命令', async () => {
  const other=harness({step:'INTRODUCTION'});await other.open();other.page.skipVisit();assert.equal(other.modal,undefined);
  const h=harness({step:'SITE_VISIT'});await h.open();h.page.skipVisit();const modal=h.modal;
  h.switchSession();await modal.success({confirm:true,content:'原页面'});assert.equal(h.callsFor('skipVisit').length,0);
  const done=harness({step:'SITE_VISIT'});Object.assign(done.state.steps[3],{status:'COMPLETED',canWrite:false,fields:{siteName:'实地看过'}});
  await done.open();done.page.skipVisit();assert.equal(done.modal,undefined);assert.equal(done.page.data.step.statusLabel,'已带看');
  const draft=harness({step:'SITE_VISIT'});await draft.open();draft.page.input(event('siteName','刚输入的现场'));draft.page.skipVisit();
  assert.equal(draft.modal,undefined);assert.equal(draft.page.data.form.fields.siteName,'刚输入的现场');
});

// ===== 下次跟进日期与流程状态（八步流程是客户跟进的唯一事实来源） =====
const dayText = offset => require('../miniprogram/utils/platform-crm').toDate(Date.now() + offset * 86400000);

test('讲解沿用已约提醒，允许不安排下次跟进，过期提醒仍须修正', async () => {
  const h=harness({step:'INTRODUCTION'});await h.open();
  assert.equal(h.page.data.form.nextFollowOn,nextFollowOn);
  h.page.input(event('nextFollowOn','2000-01-01'));await h.page.submit({currentTarget:{dataset:{action:'save'}}});
  assert.match(h.page.data.error,/下次跟进日期不能早于今天/);assert.equal(h.callsFor('save').length,0);
  h.page.input(event('nextFollowOn',dayText(0)));await h.page.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('save')[0].args[2].nextFollowOn,dayText(0));
  for (const [k,v] of Object.entries({nextFollowOn:'',occurredOn:dayText(0),receptionist:'李经理',requirements:'自住新建',feedback:'想进一步了解'})) h.page.input(event(k,v));
  assert.ok(h.page.data.readyToFinish);
  await h.page.submit({currentTarget:{dataset:{action:'complete'}}});
  assert.equal(h.callsFor('save').at(-1).args[2].nextFollowOn,null);assert.equal(h.callsFor('complete').length,1);
});

test('标记流失：必选原因，“其他”须自填；按服务端当前流程版本提交并刷新', async () => {
  const h = harness(); await h.open();
  h.page.journeyState();
  assert.equal(h.actionSheet.itemList.join(','), '暂缓跟进,标记流失');
  h.actionSheet.success({ tapIndex: 1 });
  assert.equal(h.page.data.statusSheet.kind, 'lost');
  await h.page.submitStatus(); assert.match(h.page.data.statusSheet.error, /请选择流失原因/);
  assert.equal(h.callsFor('status').length, 0);
  assert.equal(h.state.status, 'ACTIVE');
  h.page.statusPick({ currentTarget: { dataset: { code: 'COMPETITOR' } } });
  await h.page.submitStatus();
  assert.deepEqual(h.callsFor('status')[0].args.slice(0, 2), ['42', { status: 'LOST', reasonCode: 'COMPETITOR', reason: '', revision: h.state.revision - 1 }]);
  const request = h.requests.find(row => row.method === 'POST');
  assert.equal(request.url, '/franchise/customers/42/workflow/status');
  assert.deepEqual(request.body, h.callsFor('status')[0].args[1]);
  assert.equal(request.headers['Idempotency-Key'], h.callsFor('status')[0].args[2]);
  assert.ok(request.headers['Idempotency-Key']);
  assert.equal(h.state.status, 'LOST'); assert.equal(h.page.data.statusSheet, null);
  assert.ok(h.toasts.some(text => text.title === '已标记流失'));
  assert.equal(h.callsFor('get').length, 3, '首次加载、提交前取版本、成功后刷新各读取一次');

  const other = harness(); await other.open();
  other.page.openStatus({ currentTarget: { dataset: { kind: 'lost' } } });
  other.page.statusPick({ currentTarget: { dataset: { code: 'OTHER' } } });
  await other.page.submitStatus(); assert.match(other.page.data.statusSheet.error, /请填写流失原因/);
  other.page.statusInput({ detail: { value: ' 选了同村施工队 ' } });
  await other.page.submitStatus();
  assert.equal(other.callsFor('status')[0].args[1].reason, '选了同村施工队');
  other.page.closeStatus(); assert.equal(other.page.data.statusSheet, null);
});

test('暂缓须填写原因和晚于今天的再联系日期；已暂缓或已流失时流程状态可恢复', async () => {
  const h = harness(); await h.open();
  h.page.openStatus({ currentTarget: { dataset: { kind: 'paused' } } });
  await h.page.submitStatus(); assert.match(h.page.data.statusSheet.error, /请填写暂缓原因/);
  h.page.statusInput({ detail: { value: '等宅基地批复' } });
  h.page.statusDate({ detail: { value: dayText(0) } });
  await h.page.submitStatus(); assert.match(h.page.data.statusSheet.error, /晚于今天/);
  assert.equal(h.callsFor('status').length, 0);
  h.page.statusDate({ detail: { value: dayText(30) } });
  await h.page.submitStatus();
  assert.deepEqual(h.callsFor('status')[0].args[1], { status: 'PAUSED', reason: '等宅基地批复', nextFollowOn: dayText(30), revision: h.state.revision - 1 });
  assert.equal(h.state.status, 'PAUSED');
  h.page.journeyState(); assert.equal(h.actionSheet.itemList.join(','), '恢复跟进');
  h.actionSheet.success({ tapIndex: 0 });
  assert.equal(h.page.data.statusSheet.kind, 'resume');
  await h.page.submitStatus();
  assert.deepEqual(h.callsFor('status')[1].args[1], { status: 'ACTIVE', revision: h.state.revision - 1 });
  assert.equal(h.state.status, 'ACTIVE');

  const lost = harness(); lost.state.status = 'LOST'; await lost.open();
  lost.page.journeyState(); lost.actionSheet.success({ tapIndex: 0 }); await lost.page.submitStatus();
  assert.equal(lost.callsFor('status')[0].args[1].status, 'ACTIVE');
  assert.equal(lost.page.data.workflow.status, 'ACTIVE');
});

test('带 status 参数进入时自动打开对应弹层，只打开一次；不可办理的客户不打开', async () => {
  const h = harness({ status: 'lost' }); await h.open();
  assert.equal(h.page.data.statusSheet.kind, 'lost');
  await h.page.load({ replace: true }); assert.equal(h.page.data.statusSheet.kind, 'lost', '之后的刷新不再重复弹出或关闭');
  h.page.closeStatus(); await h.page.load({ replace: true }); assert.equal(h.page.data.statusSheet, null);
  const readonly = harness({ status: 'lost' }); Object.assign(readonly.state, { canChangeStatus: false }); await readonly.open();
  assert.equal(readonly.page.data.statusSheet, null);
  readonly.page.openStatus({ currentTarget: { dataset: { kind: 'lost' } } });
  assert.equal(readonly.page.data.statusSheet, null);
});

test('状态提交结果未知时保留原键重试，确定失败时提示原因', async () => {
  const h = harness(); await h.open();
  h.page.openStatus({ currentTarget: { dataset: { kind: 'paused' } } });
  h.page.statusInput({ detail: { value: '等批复' } }); h.page.statusDate({ detail: { value: dayText(9) } });
  h.overrides.status = async () => { h.state.revision += 1; throw { code: -1 }; };
  await h.page.submitStatus();
  assert.equal(h.page.data.statusSheet.busy, false); assert.match(h.page.data.statusSheet.error, /未收到保存确认/);
  const readCount=h.callsFor('get').length;
  h.page.statusInput({ detail: { value: '不能替换旧请求的内容' } });
  h.overrides.status = async () => { throw { code: 409, message: '流程已更新，请刷新后重试' }; };
  await h.page.submitStatus();
  assert.deepEqual(h.callsFor('status')[1].args, h.callsFor('status')[0].args, '回执丢失后只重发原日期、原原因、原版本和原编号');
  assert.equal(h.callsFor('get').length,readCount,'结果未知时不重新取版本');
  assert.match(h.page.data.statusSheet.error, /已更新，请刷新后重新确认/);
  delete h.overrides.status;
  await h.page.submitStatus();
  assert.equal(h.callsFor('status').length, 2, '刷新不写状态');
  h.page.openStatus({ currentTarget: { dataset: { kind: 'paused' } } });
  h.page.statusInput({ detail: { value: '等批复' } }); h.page.statusDate({ detail: { value: dayText(9) } });
  await h.page.submitStatus();
  assert.notEqual(h.callsFor('status')[2].args[2], h.callsFor('status')[0].args[2], '确定失败后换新的幂等键');
  assert.equal(h.page.data.statusSheet, null);
});

test('状态已保存但回执丢失，重试找回原结果且不再执行变更', async () => {
  const h=harness(); await h.open();
  h.page.openStatus({ currentTarget: { dataset: { kind: 'lost' } } });
  h.page.statusPick({ currentTarget: { dataset: { code: 'PRICE' } } });
  let original, writes=0;
  h.overrides.status=async (...args) => {
    if (!original) {
      original=copy(args);
      h.state.status='LOST'; h.state.revision += 1; writes += 1;
      throw { code: -1 };
    }
    assert.deepEqual(args,original);
    return copy(h.state);
  };
  await h.page.submitStatus();
  assert.equal(h.page.data.statusSheet.pending,true);
  assert.equal(writes,1);
  await h.page.submitStatus();
  assert.equal(writes,1);
  assert.equal(h.page.data.statusSheet,null);
  const requests = h.requests.filter(row => row.method === 'POST');
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[1], requests[0], '真实 HTTP 请求保留首次日期、版本、内容和 Idempotency-Key');
});

test('状态 revision 冲突保留填写直到刷新，重新打开才可用新版提交', async () => {
  const h = harness(); await h.open();
  h.page.openStatus({ currentTarget: { dataset: { kind: 'paused' } } });
  h.page.statusInput({ detail: { value: '等审批' } });
  await h.page.submitStatus();
  assert.equal(h.callsFor('status').length, 0, '缺必要日期不提交');
  h.page.statusDate({ detail: { value: dayText(3) } });
  h.overrides.status = async () => { h.state.revision = 4; throw { code: 409, message: '流程已更新，请刷新后重试' }; };
  await h.page.submitStatus();
  assert.equal(h.state.status, 'ACTIVE');
  assert.equal(h.page.data.workflow.status, 'ACTIVE');
  assert.equal(h.page.data.statusSheet.reasonText, '等审批');
  assert.match(h.page.data.statusSheet.error, /已更新，请刷新后重新确认/);
  assert.equal(h.page.data.statusSheet.pending, false);
  assert.equal(h.page.__statusCommand, null);
  delete h.overrides.status;
  await h.page.submitStatus();
  assert.equal(h.callsFor('status').length, 1, '刷新不写状态');
  assert.equal(h.page.data.workflow.revision, 4);
  h.page.openStatus({ currentTarget: { dataset: { kind: 'paused' } } });
  h.page.statusInput({ detail: { value: '等审批' } }); h.page.statusDate({ detail: { value: dayText(3) } });
  await h.page.submitStatus();
  const [first, retry] = h.callsFor('status');
  assert.equal(first.args[1].revision, 0);
  assert.equal(retry.args[1].revision, 4);
  assert.notEqual(retry.args[2], first.args[2]);
  assert.equal(h.page.data.workflow.status, 'PAUSED');
});

test('旧恢复弹层不会覆盖同事刚标记的流失，刷新并重新确认才会保存', async () => {
  const h = harness(); Object.assign(h.state, { status: 'PAUSED', revision: 17 }); await h.open();
  const event = { currentTarget: { dataset: { kind: 'resume' } } };
  h.page.openStatus(event);
  Object.assign(h.state, { status: 'LOST', revision: 18 });
  await h.page.submitStatus();
  assert.equal(h.page.data.workflow.status, 'PAUSED', '初次点击没有替员工确认他还没看到的状态');
  assert.equal(h.state.status, 'LOST');
  assert.equal(h.callsFor('status').length, 0);
  assert.match(h.page.data.statusSheet.error, /已更新，请刷新后重新确认/);
  await h.page.submitStatus();
  assert.equal(h.callsFor('status').length, 0, '刷新没有写入');
  assert.equal(h.page.data.workflow.status, 'LOST');
  assert.equal(h.page.data.statusSheet, null);
  h.page.openStatus(event);
  await h.page.submitStatus();
  assert.deepEqual(h.callsFor('status')[0].args[1], { status: 'ACTIVE', revision: 18 });
  assert.equal(h.state.status, 'ACTIVE');
});

test('状态读取或提交后切换客户/岗位，迟到响应不能污染当前客户或新的弹层', async () => {
  for (const phase of ['get', 'status']) {
    for (const change of ['customer', 'post']) {
      for (const rejected of [false, true]) {
        const h = harness(); await h.open();
        h.page.openStatus({ currentTarget: { dataset: { kind: 'lost' } } });
        h.page.statusPick({ currentTarget: { dataset: { code: 'PRICE' } } });
        const held = deferred(); h.overrides[phase] = () => held.promise;
        const pending = h.page.submitStatus(); await tick();
        delete h.overrides[phase];
        if (change === 'customer') { h.page.clear(); h.page.onLoad({ customerId: '43' }); }
        else h.switchSession();
        h.state = workflow({ customerId: h.page.customerId, customerName: '当前客户' });
        await h.open();
        h.page.openStatus({ currentTarget: { dataset: { kind: 'paused' } } });
        h.page.statusInput({ detail: { value: '当前填写' } });
        const expected = copy(h.page.data);
        if (rejected) held.reject({ code: 409, message: '旧客户的冲突' });
        else held.resolve(workflow({ status: 'LOST', revision: 99, customerName: '旧客户' }));
        await pending;
        assert.deepEqual(copy(h.page.data), expected, [phase, change, rejected].join('/'));
        assert.equal(h.toasts.length, 0);
        assert.equal(h.callsFor('status').length, phase === 'status' ? 1 : 0, '旧客户的迟到读取不得继续提交');
      }
    }
  }
});

test('八步页模板包含下次跟进日期、可点的流程状态和状态弹层', async () => {
  const { render } = require('./role-page-runtime.cjs');
  const h = harness(); await h.open();
  const template = path.join(root, 'miniprogram/pages/customer-flow/index.wxml'), flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
  const nodes = flatten(render(template, h.page.data));
  assert.ok(nodes.some(node => node.tag === 'picker' && node.attrs['data-key'] === 'nextFollowOn'));
  assert.ok(!nodes.some(node => node.attrs && node.attrs.bindtap === 'journeyState'));
  h.page.showJourney();
  assert.ok(flatten(render(template,h.page.data)).some(node => node.attrs?.bindtap === 'journeyState'));
  h.page.hideJourney();
  assert.equal(nodes.some(node => node.attrs && node.attrs.bindtap === 'statusPick'), false, '未打开时不渲染弹层');
  h.page.openStatus({ currentTarget: { dataset: { kind: 'lost' } } });
  const sheet = flatten(render(template, h.page.data));
  for (const handler of ['statusPick', 'closeStatus', 'submitStatus']) assert.ok(sheet.some(node => node.attrs && node.attrs.bindtap === handler), handler);
  assert.equal(sheet.filter(node => node.attrs && node.attrs.bindtap === 'statusPick').length, h.page.data.lostReasons.length);
  // “其他”和“暂缓”才出现原因输入框；暂缓另有再联系日期
  h.page.statusPick({ currentTarget: { dataset: { code: 'OTHER' } } });
  assert.ok(flatten(render(template, h.page.data)).some(node => node.tag === 'textarea' && node.attrs.bindinput === 'statusInput'));
  h.page.closeStatus(); h.page.openStatus({ currentTarget: { dataset: { kind: 'paused' } } });
  const paused = flatten(render(template, h.page.data));
  assert.ok(paused.some(node => node.tag === 'textarea' && node.attrs.bindinput === 'statusInput'));
  assert.ok(paused.some(node => node.tag === 'picker' && node.attrs.bindchange === 'statusDate'));
});

test('05测量步骤可登记设计合同：上传写入fields、可预览移除，不占通用附件列表', async () => {
  const h = harness({ step: 'MEASUREMENT', upload: async pending => ({ assetId: '800', title: pending.file.name, mimeType: 'application/pdf' }) });
  await h.open();
  h.page.chooseSlotFile({ currentTarget: { dataset: { slot: 'designFile' } } });
  assert.equal(h.filePicker, undefined, '设计文件槽位不属于测量步骤');
  h.page.chooseSlotFile({ currentTarget: { dataset: { slot: 'designContract' } } });
  assert.ok(h.filePicker, '选择器已打开');
  h.filePicker.success({ tempFiles: [{ name: '设计服务合同.pdf', path: '/local/contract.pdf', size: 1024 }] });
  for (let i = 0; i < 10 && h.page.data.form.fields.designContractAssetId !== '800'; i++) await tick();
  assert.equal(h.page.data.form.fields.designContractAssetId, '800');
  assert.equal(h.page.data.form.fields.designContractName, '设计服务合同.pdf');
  assert.equal(h.page.data.form.attachments.length, 0, '槽位文件不进通用附件列表');
  await h.page.submit({ currentTarget: { dataset: { action: 'save' } } });
  const body = h.callsFor('save')[0].args[2];
  assert.equal(body.fields.designContractAssetId, '800');
  assert.equal(body.fields.designContractName, '设计服务合同.pdf');
  assert.equal(body.attachments, undefined || body.attachments.length === 0 ? body.attachments : body.attachments, '通用附件保持为空');
  assert.deepEqual(body.attachments, []);
  const pickerBefore = h.filePicker;
  h.page.chooseSlotFile({ currentTarget: { dataset: { slot: 'designContract' } } });
  assert.equal(h.filePicker, pickerBefore, '已登记后不再打开选择器');
  delete h.page._localFiles['800'];
  await h.page.previewFile({ currentTarget: { dataset: { id: '800' } } });
  assert.deepEqual(h.callsFor('download').at(-1).args, ['42', 'MEASUREMENT', '800'], '槽位文件走本步下载票据');
  h.page.removeSlotFile({ currentTarget: { dataset: { slot: 'designContract' } } });
  assert.equal(h.page.data.form.fields.designContractAssetId, '');
  await h.page.submit({ currentTarget: { dataset: { action: 'save' } } });
  assert.equal(h.callsFor('save')[1].args[2].fields.designContractAssetId, '', '移除后显式提交空值清除');
});

test('06报价设计文件独立于报价原单：换原单与改外部报价都保留，历史查看可回看', async () => {
  const h = harness({ step: 'QUOTATION', upload: async pending => ({ assetId: '800', title: pending.file.name, mimeType: 'application/pdf' }) });
  h.overrides.listQuotes = async () => [{ id: '9001', customerId: '42', companyId: '9', totalCents: 128000, budgetVersion: 2, createTime: '2026-11-20T10:00:00Z' }];
  await h.open(); await tick();
  await h.page.startUpload({ path: '/local/design.pdf', name: '别墅设计方案V1.pdf' }, model.SLOTS.designFile);
  assert.equal(h.page.data.form.fields.designFileAssetId, '800');
  h.page.chooseQuote({ detail: { value: 0 } });
  assert.equal(h.page.data.form.fields.quoteId, '9001');
  assert.equal(h.page.data.form.fields.designFileAssetId, '800', '关联正式报价不清设计文件');
  h.page.removeQuote();
  h.modal.success({confirm:true});
  assert.equal(h.page.data.form.fields.designFileAssetId, '800', '改用外部报价保留设计文件');
  assert.equal(h.page.data.form.attachments.length, 0);
  await h.page.startUpload({ path: '/local/design2.pdf', name: '别墅设计方案V2.pdf' }, model.SLOTS.designFile);
  assert.equal(h.page.data.form.fields.communicated, false, '更换设计文件不重置报价沟通');
  assert.equal(h.page.data.form.fields.designFileName, '别墅设计方案V2.pdf');
  await h.page.submit({ currentTarget: { dataset: { action: 'save' } } });
  const body = h.callsFor('save')[0].args[2];
  assert.equal(body.fields.designFileAssetId, '800');
  assert.equal(body.fields.designFileName, '别墅设计方案V2.pdf');
  h.page.setData({ records: model.records([{ id: '91', stepCode: 'QUOTATION', type: 'SAVE', fields: { quoteId: '9001', designFileAssetId: '801', designFileName: '历史设计文件.pdf' }, attachments: [] }]) });
  h.page.viewRecord({ currentTarget: { dataset: { id: '91' } } });
  assert.ok(h.page.data.activeRecord.details.some(row => row.label === '设计文件' && row.value === '历史设计文件.pdf'));
  assert.ok(h.page.data.activeRecord.attachments.some(file => file.assetId === '801' && file.title === '历史设计文件.pdf'));
});

const customerFileExtensions = ['pdf','jpg','jpeg','png','dwg','dxf','doc','docx','xls','xlsx'];
test('测量原件和办理凭据都可选择 CAD 与 Office，页面标明单个文件的限额', async () => {
  const {render}=require('./role-page-runtime.cjs');
  const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children||[])]);
  for (const step of ['HOUSE_SELECTION','MEASUREMENT','INTRODUCTION']) {
    const h=harness({step});
    await h.open();
    h.page.chooseFile();
    assert.deepEqual(copy(h.filePicker.extension),customerFileExtensions);
    const hint=flatten(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),h.page.data)).map(n=>n.text || '').join(' ');
    for (const value of ['DWG','DXF','Word','Excel','300 MB']) assert.ok(hint.includes(value),step+' '+value);
  }
});

test('第06步本机 CAD 需确认后才转发，步骤切换和撤销文件会使旧确认失效', async () => {
  for (const change of ['none','switch','remove','session','cancel']) {
    const h=harness({step:'QUOTATION',upload:async()=>({assetId:'800',title:'结构图.DWG',mimeType:'image/vnd.dwg'})});
    await h.open();
    await h.page.startUpload({path:'/local/raw',name:'结构图.DWG'},model.SLOTS.designFile);
    await h.page.previewFile({currentTarget:{dataset:{id:'800'}}});
    assert.equal(h.preview,undefined);
    assert.equal(h.share,undefined);
    assert.equal(h.modal.confirmText,'转发文件');
    const confirm=h.modal.success;
    if(change==='switch')h.page.select('MEASUREMENT');
    if(change==='remove')h.page.removeSlotFile({currentTarget:{dataset:{slot:'designFile'}}});
    if(change==='session')h.switchSession();
    confirm({confirm:change!=='cancel'});
    if(change==='none')assert.deepEqual(copy(h.share),{filePath:'/local/raw',fileName:'结构图.DWG'});
    else assert.equal(h.share,undefined,change);
    assert.equal(h.callsFor('download').length,0);
  }
});

test('凭票回看的 Word 和 Excel 传入文档类型，电脑端 DXF 可确认保存',async()=>{
  for (const ext of ['doc','docx','xls','xlsx','dxf']) {
    const h=harness({step:'MEASUREMENT',platform:'windows',download:async()=>({tempFilePath:'/tmp/file',contentType:'application/octet-stream'})});
    h.state.steps[4].attachments=[{assetId:'89',title:'测量记录.'+ext.toUpperCase()}];
    await h.open();
    await h.page.previewFile({currentTarget:{dataset:{id:'89'}}});
    assert.deepEqual(h.callsFor('download')[0].args,['42','MEASUREMENT','89']);
    if (ext==='dxf') {
      assert.equal(h.preview,undefined);assert.equal(h.saveFile,undefined);
      h.modal.success({confirm:true});assert.equal(h.saveFile.filePath,'/tmp/file');assert.equal(h.share,undefined);
    } else assert.deepEqual(copy(h.preview),{filePath:'/tmp/file',fileType:ext,showMenu:true});
  }
});

test('专用资料拍照后按上传识别的类型预览，无需先保存或重新下载', async () => {
  const h = harness({ step: 'QUOTATION', upload: async pending => pending.file.name
    ? { assetId: '801', title: pending.file.name, mimeType: 'application/pdf' }
    : { assetId: '800', title: '现场照片', mimeType: 'image/jpeg' } });
  await h.open();
  h.page.chooseSlotPhoto({ currentTarget: { dataset: { slot: 'designFile' } } });
  h.mediaPicker.success({ tempFiles: [{ tempFilePath: '/local/camera', size: 1024 }] });
  await tick();
  await h.page.previewFile({ currentTarget: { dataset: { id: '800' } } });
  assert.deepEqual(copy(h.preview), { urls: ['/local/camera'] });
  assert.equal(h.callsFor('download').length, 0);

  h.page.removeSlotFile({ currentTarget: { dataset: { slot: 'designFile' } } });
  await h.page.startUpload({ path: '/local/plan.pdf', name: '方案.pdf' }, model.SLOTS.designFile);
  await h.page.previewFile({ currentTarget: { dataset: { id: '801' } } });
  assert.equal(h.preview.filePath, '/local/plan.pdf');
  assert.equal(h.preview.showMenu, true);
  assert.equal(h.callsFor('download').length, 0);
});

test('第06步取消后可重选，跨步返回和前一次选择的回调不能覆盖新资料', async () => {
  const uploaded = [];
  const h = harness({ step: 'QUOTATION', upload: async pending => {
    uploaded.push(pending.file.path || pending.file.tempFilePath);
    return { assetId: '800', title: '设计文件.png', mimeType: 'image/png' };
  } });
  await h.open();
  const p = h.page, slot = { currentTarget: { dataset: { slot: 'designFile' } } };
  const photo = { tempFiles: [{ tempFilePath: '/new.png' }] };
  p.openQuoteUpload(slot);
  p.chooseSlotFile(slot);
  const cancelled = h.filePicker;
  cancelled.fail({ errMsg: 'chooseMessageFile:fail cancel' });
  assert.equal(p.data.error, '');
  p.openQuoteUpload(slot);
  p.chooseSlotPhoto(slot);
  const expired = h.mediaPicker;
  p.select('MEASUREMENT');
  p.select('QUOTATION');
  expired.success(photo);
  p.openQuoteUpload(slot);
  p.chooseSlotPhoto(slot);
  assert.deepEqual(copy(h.mediaPicker.sourceType), ['album']);
  cancelled.success({ tempFiles: [{ path: '/old.pdf' }] });
  await h.mediaPicker.success(photo);
  assert.deepEqual(uploaded, ['/new.png']);
  assert.equal(p.data.form.fields.designFileAssetId, '800');
  assert.deepEqual(p.data.form.attachments, []);
});

test('第06步两个正式栏分别调用拍照、相册和微信选文件，取消静默且失败可在原栏重试', async () => {
  const sources = [
    ['chooseSlotCamera','chooseMedia','camera','拍照失败，请重试','微信的相机权限'],
    ['chooseSlotPhoto','chooseMedia','album','从相册选图片失败，请重试','微信的相册权限'],
    ['chooseSlotFile','chooseMessageFile','','从微信选文件失败，请重试','请授权后重试']
  ];
  for (const slot of ['designFile','quoteFile']) {
    for (const [choose, api, source, failed, denied] of sources) {
      const uploads = [];
      const h = harness({step:'QUOTATION', upload:async pending => {
        uploads.push(pending.slot.asset);
        return {assetId:'890',title:'资料',mimeType:source?'image/jpeg':'application/pdf'};
      }});
      const p = h.page, event = {currentTarget:{dataset:{slot}}};
      await h.open();
      p.openQuoteUpload(event);
      p[choose](event);
      const picker = () => source ? h.mediaPicker : h.filePicker;
      if (source) assert.deepEqual(copy(picker().sourceType),[source]);
      else assert.deepEqual(copy(picker().extension),customerFileExtensions);
      picker().fail({errMsg:api+':fail cancel'});
      assert.equal(p.data.error,'');
      assert.equal(p.data.quoteDialog,'');
      p.openQuoteUpload(event);
      p[choose](event);
      picker().fail({errMsg:api+':fail unavailable'});
      assert.equal(p.data.quoteDialog,'upload');
      assert.equal(p.data.quoteUploadSlot,slot);
      assert.equal(p.data.quotePickerError,failed);
      p[choose](event);
      picker().fail({errMsg:api+':fail auth deny'});
      assert.ok(p.data.quotePickerError.includes(denied));
      assert.deepEqual(uploads,[]);
      p[choose](event);
      await picker().success({tempFiles:[{path:'/isolated-file'}]});
      assert.equal(p.data.form.fields[slot+'AssetId'],'890');
      assert.deepEqual(uploads,[slot+'AssetId']);
    }
  }
});

test('历史测量设计合同可回看，现行报价原件在报价主页面办理', async () => {
  const { render } = require('./role-page-runtime.cjs');
  const template = path.join(root, 'miniprogram/pages/customer-flow/index.wxml'), flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
  const h = harness({ step: 'MEASUREMENT' }); await h.open();
  let nodes = flatten(render(template, h.page.data));
  assert.equal(nodes.some(node => node.attrs?.['data-slot'] === 'designContract'),false);
  assert.equal(nodes.some(node => node.attrs && node.attrs['data-slot'] === 'designFile'), false, '测量步骤不渲染设计文件槽位');
  h.page.select('QUOTATION');
  nodes = flatten(render(template, h.page.data));
  assert.ok(nodes.some(node => node.attrs && node.attrs.bindtap === 'openQuoteUpload' && node.attrs['data-slot'] === 'designFile'));
  h.page.setData({ form: { ...h.page.data.form, fields: { ...h.page.data.form.fields, designFileAssetId: '801', designFileName: '设计文件.pdf' } } });
  nodes = flatten(render(template, h.page.data));
  assert.ok(nodes.some(node => node.attrs && node.attrs.bindtap === 'removeSlotFile' && node.attrs['data-slot'] === 'designFile'), '已登记后出现移除按钮');
});

test('带看选择原因直接跳过；下一步骤已有未保存草稿仍可核对', async () => {
  const h = harness({step:'MEASUREMENT'}); await h.open();
  h.page.input(event('measurer','保留经办人'));
  h.page.select('SITE_VISIT');
  h.page.setVisitMode({currentTarget:{dataset:{mode:'skip'}}});
  h.page.pickSkipReason({detail:{value:0}});
  h.overrides.skipVisit = async () => {
    Object.assign(h.state,{revision:1,currentStepCode:'MEASUREMENT',nextStepCode:'QUOTATION',completedCount:1,progressPercent:12.5});
    Object.assign(h.state.steps[3],{status:'SKIPPED',canWrite:false});
    return copy(h.state);
  };
  await h.page.skipVisit();
  assert.equal(h.callsFor('skipVisit')[0].args[1].reason,'客户暂不需要带看');
  assert.equal(h.page.data.step.code,'MEASUREMENT');
  assert.equal(h.page.data.form.fields.measurer,'保留经办人');
  assert.equal(h.page.data.conflict,true);
});
test('已接收的移交回执与实际开工凭据各自打开对应原单', async () => {
  const h = harness({step:'START',post:{roleCode:'engineer',permissions:['franchise:engineering:query']},api:{
    entrust:async()=>({customerId:'42',commissionId:'11',status:'ACCEPTED'}),
    handover:async()=>({customerId:'42',commissionId:'11',status:'ACCEPTED',currentPacket:{version:2,status:'ACCEPTED',managerName:'李工',decidedAt:'2026-11-28T08:00:00+08:00'}})
  }});
  Object.assign(h.state.steps[7],{status:'COMPLETED',fields:{projectId:'123',startNodeId:'456',actualStartAt:'2026-11-30T08:00:00+08:00',commissionId:'11'}});
  await h.open();await tick();h.page.openSource();
  assert.equal(h.navigations.at(-1).url,'/pages/build/record/index?view=node&id=123&nodeId=456');
  assert.ok(h.page.data.handoverCard.receipt.some(row=>row.label==='工程接收人'&&row.value==='李工'));
  h.page.openHandoverCard();assert.equal(h.navigations.at(-1).url,'/pages/external-handover/index?commissionId=11');
});
test('外部报价只要与原件一起完成即可进入移交清单，系统试算或草稿不能冒充', async () => {
  const h=harness();const quote=h.state.steps[5];
  Object.assign(quote,{status:'COMPLETED',occurredOn:'2026-11-28',fields:{amountCents:'68000000',versionLabel:'V2',scope:'主体',result:'已讲解',communicated:true},attachments:[{assetId:'199',title:'报价V2.pdf'}]});
  const line=()=>model.handoverChecklist(h.state,null).items.find(row=>row.key==='quote');
  assert.equal(line().done,true);assert.equal(line().detail,'已登记');
  quote.status='DRAFT';assert.equal(line().done,false);quote.status='COMPLETED';quote.attachments=[];assert.equal(line().done,false);
});

test('合同已签、开工尚未发生时先办理移交，已接收后可直达08',async()=>{
  const h=harness({api:{entrust:async()=>({customerId:'42',status:'EXTERNAL_READY',commissionId:'99'})}});
  for(const step of h.state.steps.slice(0,7))Object.assign(step,{status:'COMPLETED',canWrite:false});
  Object.assign(h.state,{currentStepCode:'START',nextStepCode:null,completedCount:7,progressPercent:87.5});
  await h.open();await tick();assert.equal(h.page.data.step.code,'CONTRACT');
  assert.equal(h.page.data.workflow.currentStepCode,'START');
  h.overrides.entrust=async()=>({customerId:'42',status:'ACCEPTED',commissionId:'99'});
  h.overrides.handover=async()=>({customerId:'42',status:'ACCEPTED',commissionId:'99',currentPacket:{status:'ACCEPTED',version:1}});
  await h.page.load();await tick();
  const {render}=require('./role-page-runtime.cjs'),flat=nodes=>nodes.flatMap(node=>[node,...flat(node.children||[])]);
  const button=flat(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),h.page.data)).find(node=>node.attrs?.['data-code']==='START'&&node.attrs?.bindtap==='selectStep');
  assert.ok(button);h.page.selectStep({currentTarget:{dataset:{code:'START'}}});await tick();assert.equal(h.page.data.step.code,'START');
});
test('未确认邀约可存草稿，确认且约定到店后才点亮完成，并按服务端返回转到讲解',async()=>{
  const h=harness();await h.open();
  assert.equal(h.page.data.readyToFinish,false);
  h.page.pick(event('contactMethod',1));h.page.pick(event('invitationResult',1));
  h.page.input(event('appointmentDate','2026-12-03'));h.page.input(event('appointmentTime','14:00'));
  assert.equal(h.page.data.readyToFinish,true);
  h.page.pick(event('invitationResult',0));
  assert.equal(h.page.data.readyToFinish,false);assert.equal(h.page.data.form.appointmentDate,'');
  await h.page.submit({currentTarget:{dataset:{action:'save'}}});assert.equal(h.page.data.step.code,'INVITATION');
  h.page.pick(event('invitationResult',1));h.page.input(event('appointmentDate','2026-12-03'));h.page.input(event('appointmentTime','14:00'));
  await h.page.submit({currentTarget:{dataset:{action:'complete'}}});assert.equal(h.page.data.step.code,'INTRODUCTION');
});

test('邀约空白不制造跟进：暂不进店保存一次，确认且约好时间后无需回访日期即可进入讲解', async () => {
  const {render} = require('./role-page-runtime.cjs');
  const h = harness(), p = h.page;
  h.state.nextFollowOn = null;
  await h.open();
  const fire = action => p.submit({currentTarget:{dataset:{action}}});
  const flatten = nodes => nodes.flatMap(node => [node,...flatten(node.children || [])]);
  const button = action => flatten(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),p.data))
    .find(node => node.attrs?.['data-action'] === action);
  assert.equal(button('save').attrs.disabled, true);
  await fire('save'); assert.equal(h.callsFor('save').length, 0);
  p.pick(event('contactMethod', 1)); p.pick(event('invitationResult', 2));
  assert.equal(button('complete'), undefined);
  assert.equal(button('save').attrs.disabled, false);
  assert.match(p.data.invitation.hint, /客户确认.*店面讲解/);
  await fire('save');
  assert.equal(p.data.step.status, 'DRAFT'); assert.equal(p.data.workflow.completedCount, 0);
  assert.equal(button('save').attrs.disabled, true);
  p.input(event('note','临时补充')); p.input(event('note',''));
  assert.equal(p.data.dirty,false);
  await fire('save'); assert.equal(h.callsFor('save').length, 1);
  p.pick(event('invitationResult', 1));
  assert.match(p.data.invitation.hint, /到店日期、到店时间/);
  assert.equal(button('complete').attrs.disabled, false);
  await fire('complete');
  assert.equal(p.data.missingTarget,'flow-field-appointmentAt');
  assert.equal(h.callsFor('save').length,1);
  p.input(event('appointmentDate', nextFollowOn));
  assert.match(p.data.invitation.hint, /请选择到店时间/);
  p.input(event('appointmentTime','14:00'));
  assert.equal(button('complete').attrs.disabled, false);
  assert.equal(p.data.form.nextFollowOn, '');
  await fire('save'); assert.equal(h.callsFor('save').length, 2);
  assert.equal(h.callsFor('save').at(-1).args[2].nextFollowOn, null);
  await fire('complete');
  assert.equal(h.callsFor('save').length, 2, '完成未改动的已保存草稿不重复生成保存事件');
  assert.equal(h.callsFor('complete').length, 1); assert.equal(p.data.step.code,'INTRODUCTION');
});

test('已保存邀约补填一半到店时间时，切换步骤不丢草稿、不误显示已保存', async () => {
  const {render} = require('./role-page-runtime.cjs');
  const flatten = nodes => nodes.flatMap(node => [node,...flatten(node.children || [])]);
  for (const [first, value, other, rest] of [
    ['appointmentDate', nextFollowOn, 'appointmentTime', '14:00'],
    ['appointmentTime', '14:00', 'appointmentDate', nextFollowOn]
  ]) {
    const h = harness(), p = h.page;
    h.state.nextFollowOn = null;
    Object.assign(h.state.steps[0], {status:'DRAFT', occurredOn:dayText(0),
      fields:{contactMethod:'微信',invitationResult:'CONFIRMED'}});
    await h.open();
    assert.equal(p.data.invitation.saved, true);
    p.input(event(first, value));
    assert.equal(p.data.dirty, true);
    assert.equal(p.data.invitation.saved, false);
    const save = flatten(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'), p.data))
      .find(node => node.attrs?.['data-action'] === 'save');
    assert.equal(save.attrs.disabled, true);
    await p.submit();
    assert.equal(h.callsFor('save').length, 0, '不把缺一半的预约当作已保存');
    const switchTo = code => p.selectStep({currentTarget:{dataset:{code}}});
    switchTo('INTRODUCTION'); assert.equal(p.data.step.code, 'INTRODUCTION');
    switchTo('INVITATION');
    assert.equal(p.data.form[first], value);
    assert.equal(p.data.invitation.saved, false);
    p.input(event(other, rest));
    assert.equal(p.data.invitation.canSave, true);
    await p.submit();
    assert.equal(h.callsFor('save').length, 1);
    assert.equal(h.callsFor('save')[0].args[2].fields.appointmentAt, nextFollowOn+'T14:00');
    assert.equal(p.data.invitation.saved, true);
  }
});

test('改为待确认即撤销旧预约提示，保留讲解的实际到店事实与已完成邀约更正', async () => {
  const h = harness(), p = h.page;
  Object.assign(h.state.steps[0], {status:'DRAFT', occurredOn:dayText(-2), nextFollowOn:dayText(-1),
    fields:{contactMethod:'电话',invitationResult:'CONFIRMED',appointmentAt:dayText(-1)+'T10:00'}});
  h.state.nextFollowOn = null;
  await h.open();
  assert.equal(p.data.invitation.overdue, true); assert.equal(p.data.form.nextFollowOn, '');
  p.pick(event('invitationResult',0));
  assert.equal(p.data.invitation.overdue, false); assert.equal(p.data.invitation.appointmentText,'');
  await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('save')[0].args[2].fields.appointmentAt, '');
  Object.assign(h.state.steps[0], {status:'COMPLETED',canWrite:false,canReopen:true,nextFollowOn:dayText(-1),
    fields:{contactMethod:'电话',invitationResult:'CONFIRMED',appointmentAt:dayText(-1)+'T10:00'}});
  Object.assign(h.state.steps[1], {status:'COMPLETED',occurredOn:dayText(-1)});
  h.state.supportsAtomicCorrection = true;
  p.select('INVITATION'); await p.load(); p.reopen();
  assert.equal(p.data.form.nextFollowOn,'', '更正旧邀约时可不另约回访');
  assert.equal(p.data.correcting,true); assert.equal(p.data.invitation.actualText,dayText(-1));
  p.pick(event('invitationResult',2));
  assert.equal(p.data.invitation.actualText,dayText(-1)); assert.equal(p.data.invitation.overdue,false);
  p.inputCorrectionReason({detail:{value:'按客户最新反馈更正'}});
  await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('correct').length,1);
  assert.equal(h.callsFor('correct')[0].args[2].complete,false);
  assert.equal(h.state.steps[1].status,'COMPLETED');
});

test('旧草稿的过期回访不会随完成动作写回客户，已撤销的到店时间不会在再次确认时复用', async () => {
  const h = harness(), p = h.page;
  h.state.nextFollowOn = nextFollowOn;
  Object.assign(h.state.steps[0], {status:'DRAFT', occurredOn:dayText(-2), nextFollowOn:dayText(-1),
    fields:{contactMethod:'电话',invitationResult:'CONFIRMED',appointmentAt:dayText(1)+'T10:00'}});
  await h.open();
  assert.equal(p.data.form.nextFollowOn,nextFollowOn);
  await p.submit({currentTarget:{dataset:{action:'complete'}}});
  assert.equal(h.callsFor('save').length,1); assert.equal(h.callsFor('save')[0].args[2].nextFollowOn,nextFollowOn);
  assert.equal(h.callsFor('complete').length,1);
  const old = harness();
  Object.assign(old.state.steps[0], {status:'DRAFT',occurredOn:dayText(-2),
    fields:{contactMethod:'微信',invitationResult:'DECLINED',appointmentAt:dayText(-1)+'T10:00'}});
  await old.open(); old.page.pick(event('invitationResult',1));
  assert.equal(old.page.data.invitation.overdue,false);
  assert.equal(old.page.data.form.appointmentDate,''); assert.equal(old.page.data.readyToFinish,false);
});

test('有缺失编号的旧邀约及未完成上传均能查看和修改，只在实际提交时校验文件', async () => {
  const h = harness(), p = h.page;
  Object.assign(h.state.steps[0], {status:'DRAFT', occurredOn:dayText(-2), fields:{invitationResult:'PENDING'},
    attachments:[{name:'旧凭据.pdf'},{assetId:'91',title:'有效凭据.pdf'},null]});
  await h.open();
  assert.equal(p.data.error,''); assert.equal(p.data.step.status,'DRAFT');
  assert.deepEqual(Array.from(p.data.form.attachments, f=>f.title), ['旧凭据.pdf','有效凭据.pdf','附件']);
  assert.equal(p.data.invitation.saved,true);
  await p.submit(); assert.equal(h.callsFor('save').length,0);
  p.input(event('note','已重新核对凭据')); await p.submit();
  assert.match(p.data.error,/资料尚未上传/); assert.equal(h.callsFor('save').length,0);
  p.removeFile({currentTarget:{dataset:{id:'',index:2}}});
  assert.deepEqual(Array.from(p.data.form.attachments, f=>f.title), ['旧凭据.pdf','有效凭据.pdf']);
  p.removeFile({currentTarget:{dataset:{id:'',index:0}}});
  await p.submit(); assert.equal(h.callsFor('save').length,1);
  assert.deepEqual(h.callsFor('save')[0].args[2].attachments,[{assetId:'91',title:'有效凭据.pdf'}]);
  assert.equal(p.data.invitation.saved,true);
  const local = copy(p.data.form);
  local.attachments.push({title:'上传中的凭据.jpg'});
  p.change(local);
  assert.equal(p.data.invitation.saved,false); assert.equal(p.data.dirty,true);
  await p.submit(); assert.match(p.data.error,/资料尚未上传/);
  assert.equal(h.callsFor('save').length,1);
});

function completedMeasurement(atomic = true) {
  const h = harness({step:'MEASUREMENT'});
  Object.assign(h.state,{supportsAtomicCorrection:atomic,completedCount:1,progressPercent:12.5});
  Object.assign(h.state.steps[4],{status:'COMPLETED',canWrite:false,canReopen:true,occurredOn:'2026-11-20',note:'原说明',
    fields:{address:'原乡镇地址',measurer:'李工',width:'8',depth:'11',area:'88',checked:true},
    attachments:[{assetId:'51',title:'原测量.pdf'}]});
  return h;
}

test('从06报价实际入口选用既有测量原件，保存后再次打开保留文件编号与名称',async()=>{
  const id='900719925474099991', title='报价交底.pdf';
  const h=harness({step:'QUOTATION',api:{quoteOriginals:()=>({items:[
    {assetId:id,title,source:'MEASUREMENT_FILE',stepCode:'MEASUREMENT',allowedSlots:['quoteFile']}
  ]})}});
  h.state.supportsQuotationFileCandidates=true;
  await h.open();await tick();
  const {render}=require('./role-page-runtime.cjs'), template=path.join(root,'miniprogram/pages/customer-flow/index.wxml');
  const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
  const controls=()=>flat(render(template,h.page.data));
  const open = async node => {
    assert.ok(node);
    await h.page[node.attrs.bindtap]({currentTarget:{dataset:{slot:node.attrs['data-slot']}}});
  };
  const button=(handler,slot)=>controls().find(n=>n.attrs?.bindtap===handler&&n.attrs['data-slot']===slot);
  assert.ok(!controls().some(n=>n.attrs?.bindtap==='openQuoteOriginals'));
  for (const slot of ['designFile','quoteFile']) {
    const row=controls().find(n=>n.attrs?.id==='flow-field-'+slot);
    assert.match(row.attrs.class, /q-row q-file-row/);
    const upload=flat(row.children).find(n=>n.attrs?.bindtap==='openQuoteUpload');
    assert.equal(upload.attrs.class,'q-action');
    await open(upload);
    const existing=button('openQuoteOriginals',slot);
    assert.equal(existing.attrs.class,'flow-secondary');
    await open(existing);
    assert.equal(h.page.data.quoteOriginalSlot,slot);
    assert.equal(h.page.data.quoteOriginalItems.length,slot==='designFile'?0:1);
    if (slot==='designFile') {
      await open(button('openQuoteUpload',slot));
      assert.equal(h.page.data.quoteDialog,'upload');
      h.page.closeQuoteDialog();
    }
  }
  const select=controls().find(n=>n.attrs?.bindtap==='assignQuoteOriginal'&&n.attrs['data-id']===id);assert.ok(select);
  h.page[select.attrs.bindtap]({currentTarget:{dataset:{id:select.attrs['data-id']}}});
  await h.page.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('save')[0].args[2].fields.quoteFileAssetId,id);
  assert.equal(h.page.data.form.fields.quoteFileName,title);
});

test('已有文件入口遵守能力开关和只读状态', async () => {
  const h=harness({step:'QUOTATION'});
  h.state.supportsDirectEngineeringHandover=true;
  const {render}=require('./role-page-runtime.cjs');
  const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children||[])]);
  const controls=()=>flatten(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),h.page.data));
  await h.open();
  h.page.openQuoteUpload({currentTarget:{dataset:{slot:'quoteFile'}}});
  assert.ok(controls().some(node=>node.attrs?.bindtap==='chooseSlotFile'));
  assert.ok(!controls().some(node=>node.attrs?.bindtap==='openQuoteOriginals'));
  h.state.supportsQuotationFileCandidates=true;
  h.state.canWrite=false;
  await h.page.load({replace:true});
  assert.ok(!controls().some(node=>['openQuoteUpload','openQuoteOriginals'].includes(node.attrs?.bindtap)));
});
test('重新填写直接打开原表单，跨步返回保留编辑与原因，取消不更改原件和进度',async()=>{
  const h=completedMeasurement();await h.open();
  const p=h.page, original=copy(p.data.form);
  p.reopen();assert.equal(h.modal,undefined);assert.equal(p.data.correcting,true);assert.equal(p.data.step.canWrite,true);
  assert.deepEqual(p.data.form,original);p.inputCorrectionReason(event('correctionReason','复测'));p.input(event('measurer','王工'));
  p.select('INVITATION');p.select('MEASUREMENT');
  assert.equal(p.data.correctionReason,'复测');assert.equal(p.data.form.fields.measurer,'王工');
  p.cancelCorrection();assert.equal(p.data.correcting,false);assert.equal(p.data.step.canReopen,true);assert.deepEqual(p.data.form,original);
  for(const name of ['reopen','save','correct','complete'])assert.equal(h.callsFor(name).length,0);
  assert.equal(p.data.workflow.completedCount,1);
});
test('原子更正失败保留旧完成记录，断线按原请求重试一次并停留在已保存草稿',async()=>{
  const h=completedMeasurement();await h.open();
  const p=h.page;p.reopen();p.input(event('note','新测量说明'));
  await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('correct').length,0);assert.match(p.data.error,/更正原因/);
  p.inputCorrectionReason(event('correctionReason','复核实测'));
  h.overrides.correct=async()=>{throw {code:400,message:'校验未通过'};};
  await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(p.data.step.status,'COMPLETED');assert.equal(p.data.form.note,'新测量说明');assert.equal(p.data.workflow.completedCount,1);
  h.overrides.correct=async()=>{throw {code:-1,message:'回执丢失'};};
  await p.submit({currentTarget:{dataset:{action:'save'}}});assert.equal(p.data.uncertain,true);
  p.cancelCorrection();p.inputCorrectionReason(event('correctionReason','不能改'));assert.equal(p.data.correctionReason,'复核实测');
  delete h.overrides.correct;await p.runPending();
  const attempts=h.callsFor('correct').slice(1);assert.deepEqual(attempts[0].args,attempts[1].args);
  assert.equal(attempts[1].args[2].save.revision,0);assert.equal(attempts[1].args[2].complete,false);
  assert.equal(p.data.correcting,false);assert.equal(p.data.step.code,'MEASUREMENT');assert.equal(p.data.step.status,'DRAFT');
  assert.equal(p.data.workflow.completedCount,0);assert.equal(h.callsFor('reopen').length+h.callsFor('save').length,0);
});
test('已跳过带看从只读校正接口带回私有草稿，不将跳过原因当作实访记录',async()=>{
  const h=harness({step:'SITE_VISIT'});h.state.supportsAtomicCorrection=true;
  Object.assign(h.state.steps[3],{status:'SKIPPED',canWrite:false,canReopen:true,note:'原跳过原因',fields:{visitSkip:{reason:'免看'}}});
  h.overrides.correctionForm=async()=>({revision:0,occurredOn:'2026-11-01',fields:{siteName:'旧工地',feedback:'复核'},attachments:[{assetId:'23',title:'草稿.pdf'}],note:'未提交现场记录'});
  await h.open();h.page.reopen();await tick();assert.equal(h.callsFor('correctionForm').length,1);
  assert.equal(h.page.data.form.fields.siteName,'旧工地');assert.equal(h.page.data.form.note,'未提交现场记录');
  assert.equal(h.page.data.form.attachments[0].assetId,'23');assert.equal(h.page.data.step.canWrite,true);
  h.page.inputCorrectionReason(event('correctionReason','现场已带看'));await h.page.submit({currentTarget:{dataset:{action:'complete'}}});
  const req=h.callsFor('correct')[0].args[2];
  assert.equal(req.complete,true);assert.equal(req.reason,'现场已带看');assert.equal(req.save.fields.siteName,'旧工地');assert.equal(req.save.fields.visitSkip,undefined);
  assert.equal(h.page.data.workflow.steps[3].status,'COMPLETED');assert.equal(h.page.data.step.code,h.page.data.workflow.currentStepCode);
});
test('旧服务在确认保存时才重开，保存失败和重试不会再次重开',async()=>{
  const h=completedMeasurement(false);await h.open();const p=h.page;p.reopen();p.inputCorrectionReason(event('correctionReason','重新测量'));p.input(event('note','新说明'));
  h.overrides.save=async()=>{throw {code:400,message:'请修改表单'};};
  await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('reopen').length,1);assert.equal(p.data.correcting,false);assert.equal(p.data.form.note,'新说明');assert.equal(p.data.dirty,true);
  delete h.overrides.save;await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('reopen').length,1);assert.equal(h.callsFor('correct').length,0);assert.equal(p.data.step.code,'MEASUREMENT');
});
test('并发更新的更正草稿必须核对，迟到的旧读取不覆盖已取消的带看',async()=>{
  const h=completedMeasurement();await h.open();h.page.reopen();h.page.inputCorrectionReason(event('correctionReason','现场复核'));
  h.state.revision++;await h.page.load();assert.equal(h.page.data.conflict,true);
  await h.page.submit({currentTarget:{dataset:{action:'save'}}});assert.equal(h.callsFor('correct').length,0);
  h.page.cancelCorrection();assert.equal(h.page.data.correcting,false);
  const deferredRead=deferred(),old=harness({step:'SITE_VISIT',api:{correctionForm:()=>deferredRead.promise}});
  old.state.supportsAtomicCorrection=true;Object.assign(old.state.steps[3],{status:'SKIPPED',canWrite:false,canReopen:true,note:'免看'});
  await old.open();old.page.reopen();old.page.cancelCorrection();deferredRead.resolve({revision:0,fields:{siteName:'迟到的原草稿'}});await tick();
  assert.equal(old.page.data.step.skipped,true);assert.equal(old.page.data.correcting,false);assert.equal(old.page.data.form.fields.siteName,'');
});

test('旧服务的已跳过步骤只有明确恢复后才重开，只读投影不会覆盖隐藏原草稿',async()=>{
  const h=harness({step:'SITE_VISIT'});
  Object.assign(h.state.steps[3],{status:'SKIPPED',canWrite:false,canReopen:true,note:'未带看',fields:{visitSkip:{reason:'免看'}}});
  h.overrides.reopen=async()=>{
    h.state.revision++;
    Object.assign(h.state.steps[3],{status:'DRAFT',canWrite:true,canReopen:false,note:'原草稿',fields:{siteName:'旧工地'},attachments:[{assetId:'23',title:'旧资料'}]});
    return copy(h.state);
  };
  await h.open();h.page.reopen();
  assert.equal(h.page.data.legacySkipped,true);assert.equal(h.page.data.step.canWrite,false);
  h.page.inputCorrectionReason(event('correctionReason','到访'));h.page.cancelCorrection();assert.equal(h.callsFor('reopen').length,0);
  h.page.reopen();h.page.inputCorrectionReason(event('correctionReason','重新带看'));await h.page.restoreSkipped();
  assert.equal(h.callsFor('reopen').length,1);assert.equal(h.callsFor('correct').length+h.callsFor('save').length+h.callsFor('correctionForm').length,0);
  assert.equal(h.page.data.correcting,false);assert.equal(h.page.data.form.fields.siteName,'旧工地');assert.equal(h.page.data.form.attachments[0].assetId,'23');
});
test('更正确认回执损坏可使用原命令恢复，迟到的文件选择不会更改已取消的表单',async()=>{
  const h=completedMeasurement();await h.open();h.page.reopen();h.page.chooseFile();const chosen=h.filePicker;
  h.page.cancelCorrection();chosen.success({tempFiles:[{name:'迟到.pdf',path:'/late.pdf'}]});await tick();
  assert.equal(h.page.data.form.attachments.length,1);assert.equal(h.page.data.dirty,false);
  h.page.reopen();h.page.inputCorrectionReason(event('correctionReason','复核'));
  h.overrides.correct=async()=>({customerId:'42',steps:[]});
  await h.page.submit({currentTarget:{dataset:{action:'complete'}}});assert.equal(h.page.data.uncertain,true);assert.equal(h.page.data.busy,false);
  delete h.overrides.correct;await h.page.runPending();
  assert.deepEqual(h.callsFor('correct')[0].args,h.callsFor('correct')[1].args);
  assert.equal(h.page.data.uncertain,false);assert.equal(h.page.data.step.code,h.state.currentStepCode);
});

test('01–08 日常办理、只读、重新填写共同展开核心字段、原件与说明，长内容可上下滑动',async()=>{
  const {render}=require('./role-page-runtime.cjs');
  const flatten=rows=>rows.flatMap(row=>[row,...flatten(row.children||[])]);
  const pathToPage=path.join(root,'miniprogram/pages/customer-flow/index.wxml');
  const renderPage=p=>flatten(render(pathToPage,p.data));
  const files=Array.from({length:10},(_,i)=>({assetId:String(i+100),title:'测量原件'+i+'.pdf'}));
  for(const readonly of [false,true]) {
    const h=harness(),p=h.page;
    h.state.steps[0].fields={invitationResult:'CONFIRMED',appointmentAt:'2026-12-10T10:30'};
    h.state.steps[4].attachments=files;
    h.state.steps[4].fields={address:'上庄乡'.repeat(35)};
    h.state.canWrite=!readonly;
    await h.open();
    for (const step of h.state.steps) {
      p.select(step.code);await tick();
      const nodes=renderPage(p),labels=nodes.map(node=>node.text||'').join(''),has=f=>nodes.some(f);
      assert.ok(has(n=>n.tag==='scroll-view'&&n.attrs.class==='flow-viewport'&&n.attrs['show-scrollbar']===false));
      assert.ok(!has(n=>['pickPanel','shiftPanel','toggleSection'].includes(n.attrs?.bindtap||n.attrs?.bindchange)),step.code);
      assert.ok(has(n=>n.tag==='step-supplements'),step.code);
      if (step.order<=5) {
        p.data.fields.filter(f=>f.type!=='reference').forEach(f=>assert.ok(labels.includes(f.label),step.code+f.key));
        assert.ok(has(n=>n.text==='办理说明'),step.code);
        if (readonly) {
          assert.ok(has(n=>n.attrs?.['data-label']==='办理说明'),step.code);
          for (const row of nodes.filter(n=>n.children?.some(child=>child.attrs?.class?.split(' ').includes('flow-value')))) {
            assert.doesNotMatch(row.attrs.class, /(?:^| )(?:has-select|custom-field)(?: |$)/,step.code);
          }
        }
        assert.ok(labels.includes(step.order===3?'外部方案':step.order===5?'测量原件':'本次办理凭据'));
        assert.ok(has(n=>n.attrs?.['data-key']==='nextFollowOn'),step.code);
        if(!readonly)assert.ok(has(n=>n.attrs?.['data-action']==='save')&&has(n=>n.attrs?.['data-action']==='complete'));
      }
      if (step.code==='MEASUREMENT') {
        const ids=nodes.filter(n=>n.attrs?.bindtap==='previewFile').map(n=>n.attrs['data-id']);
        assert.deepEqual(ids,files.map(f=>f.assetId));if(readonly)assert.ok(labels.includes('上庄乡'.repeat(35)));
      }
      if (step.code==='CONTRACT')assert.ok(labels.includes('签约资料')&&labels.includes('移交工程'));
      if (step.code==='START')assert.ok(labels.includes('实际开工')&&labels.includes('工程移交回执'));
    }
  }
  const h=harness({step:'MEASUREMENT'});Object.assign(h.state.steps[4],{status:'COMPLETED',canReopen:true,fields:{address:'山西乡',checked:true},attachments:files});
  await h.open();await h.page.reopen();
  const controls=renderPage(h.page);
  for(const key of ['correctionReason','address','width','depth','floors','area','orientation','siteElevationNote','checked','note','nextFollowOn']) assert.ok(controls.some(n=>n.attrs?.['data-key']===key),key);
  assert.ok(controls.some(n=>n.attrs?.bindtap==='previewFile'));
});
test('系统报价专用报价原件独立上传、更换和移除，保留历史沟通凭据',async()=>{
 const h=harness({step:'QUOTATION',upload:async p=>({assetId:'887',title:p.file.name,mimeType:'application/pdf'})});
 h.state.supportsDirectEngineeringHandover=true;
 Object.assign(h.state.steps[5],{fields:{quoteId:'750',versionLabel:'V1',amountCents:'10000'},attachments:[{assetId:'8',title:'沟通记录.jpg'}]});
 await h.open();
 const slot={currentTarget:{dataset:{slot:'quoteFile'}}};
 h.page.chooseSlotFile(slot);h.filePicker.success({tempFiles:[{name:'系统正式报价.pdf',path:'/local/quote.pdf',size:100}]});
 for(let i=0;i<10&&!h.page.data.form.fields.quoteFileAssetId;i++)await tick();
 await h.page.submit({currentTarget:{dataset:{action:'save'}}});
 const first=h.callsFor('save')[0].args[2];assert.equal(first.fields.quoteId,'750');assert.equal(first.fields.quoteFileAssetId,'887');assert.deepEqual(first.attachments,[{assetId:'8',title:'沟通记录.jpg'}]);
 h.page.removeSlotFile(slot);await h.page.submit({currentTarget:{dataset:{action:'save'}}});
 assert.equal(h.callsFor('save')[1].args[2].fields.quoteFileAssetId,'');
});

test('新版06完成检查两类独立原件，系统原单与沟通凭据不替代报价文件，03设计原件可沿用',async()=>{
  const h=harness({step:'QUOTATION'}),p=h.page;
  h.state.supportsDirectEngineeringHandover=true;
  h.state.steps[2]={...h.state.steps[2],status:'COMPLETED',fields:{confirmed:true,referenceCaseId:'197'},attachments:[{assetId:'19',title:'实际上传方案.pdf'}]};
  Object.assign(h.state.steps[5],{occurredOn:'2026-11-18',fields:{quoteId:'9',versionLabel:'V2',amountCents:'600000',communicated:true,result:'已发给客户'},attachments:[{assetId:'201',title:'沟通记录.jpg'}]});
  h.overrides.save=async(id,code,body)=>{
    h.state.revision+=1;
    Object.assign(h.state.steps[5],body,{fields:{...body.fields,versionLabel:'V2',amountCents:'600000'},status:'DRAFT'});
    return copy(h.state);
  };
  await h.open();assert.equal(p.data.readyToFinish,false);assert.equal(p.data.quoteMaterials.hasDesign,true);assert.equal(p.data.quoteMaterials.hasQuote,false);
  await p.submit({currentTarget:{dataset:{action:'complete'}}});
  assert.match(p.data.error,/报价文件/);assert.equal(h.callsFor('save').length,0);assert.equal(h.callsFor('complete').length,0);
  await p.submit({currentTarget:{dataset:{action:'save'}}});assert.equal(h.callsFor('save').length,1);
  const edited=copy(p.data.form);edited.fields.quoteFileAssetId='19';p.change(edited);assert.equal(p.data.quoteMaterials.duplicated,true);
  assert.equal(p.data.readyToFinish,false);
  const corrected=copy(p.data.form);corrected.fields.quoteFileAssetId='30';p.change(corrected);
  p.quoteCommunicated({currentTarget:{dataset:{result:'已发给客户'}}});
  assert.equal(p.data.readyToFinish,true);
  await p.submit({currentTarget:{dataset:{action:'complete'}}});assert.equal(h.callsFor('complete').length,1);assert.equal(p.data.step.code,'CONTRACT');
});

test('第06步外部报价使用独立原件槽，PDF单独可完成，历史附件仍可查看', async () => {
  const {render}=require('./role-page-runtime.cjs');
  const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
  const renderPage=page=>flatten(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),page.data));
  const h=harness({step:'QUOTATION',upload:async()=>({assetId:'82',title:'外部报价.pdf',mimeType:'application/pdf'})}), p=h.page;
  h.state.supportsDirectEngineeringHandover=true;
  Object.assign(h.state.steps[2],{status:'COMPLETED',fields:{confirmed:true},attachments:[{assetId:'81',title:'设计.pdf'}]});
  Object.assign(h.state.steps[5],{occurredOn:'2026-11-18',nextFollowOn,
    fields:{amountCents:'600000',scope:'主体',versionLabel:'V2',communicated:true,result:'已发给客户'},attachments:[]});
  await h.open();
  assert.equal(p.data.readyToFinish,false);
  const slot=renderPage(p).find(n=>n.attrs?.bindtap==='openQuoteUpload' && n.attrs?.['data-slot']==='quoteFile');
  assert.ok(slot,'未关联系统报价也应显示专用上传');
  const pick = {currentTarget:{dataset:{slot:slot.attrs['data-slot']}}};
  p.openQuoteUpload(pick);
  assert.ok(renderPage(p).some(n=>n.attrs?.bindtap==='chooseSlotPhoto' && n.attrs?.['data-slot']==='quoteFile'));
  p.chooseSlotFile(pick);
  h.filePicker.success({tempFiles:[{name:'外部报价.pdf',path:'/local/external.pdf'}]});
  for(let i=0;i<10&&!p.data.form.fields.quoteFileAssetId;i++) await tick();
  assert.equal(p.data.readyToFinish,true);
  await p.submit({currentTarget:{dataset:{action:'complete'}}});
  const saved=h.callsFor('save')[0].args[2];
  assert.equal(saved.fields.quoteFileAssetId,'82'); assert.deepEqual(saved.attachments,[]);
  assert.equal(h.callsFor('complete').length,1);
  const old=harness({step:'QUOTATION'});
  old.state.supportsDirectEngineeringHandover=true;
  Object.assign(old.state.steps[2],h.state.steps[2]);
  Object.assign(old.state.steps[5],{occurredOn:'2026-11-18',nextFollowOn,
    fields:{amountCents:'600000',scope:'主体',versionLabel:'V1',communicated:true,result:'已发给客户'},
    attachments:[{assetId:'83',title:'历史报价.pdf'}]});
  await old.open();
  assert.equal(old.page.data.readyToFinish,true);
  const legacy=renderPage(old.page).find(n=>n.attrs?.bindtap==='previewFile' && n.attrs?.['data-id']==='83');
  assert.ok(legacy,'仅一份的历史报价原件直接可见');
  await old.page.previewFile({currentTarget:{dataset:{id:'83'}}});
  assert.ok(old.callsFor('download').some(call=>call.args[1]==='QUOTATION'&&call.args[2]==='83'));
});

test('第06步从相册或微信选件返回，前后两种回调顺序都只写一次正式槽', async () => {
  for (const photo of [true,false]) for (const arrivesHidden of [true,false]) {
    const file=photo?{tempFilePath:'/isolated-design.png'}:{path:'/isolated-quote.pdf',name:'隔离报价.pdf'};
    const uploads=[];
    const h=harness({step:'QUOTATION',upload:async pending=>{
      uploads.push([pending.file.tempFilePath||pending.file.path,pending.slot.asset]);
      return {assetId:'99',title:'隔离原件',mimeType:photo?'image/png':'application/pdf'};
    }}),p=h.page;
    h.pageStack=[p];
    h.state.supportsDirectEngineeringHandover=true;
    await h.open();
    const slot=photo?'designFile':'quoteFile', ev={currentTarget:{dataset:{slot}}};
    p.openQuoteUpload(ev);
    if(photo)p.chooseSlotPhoto(ev);else p.chooseSlotFile(ev);
    const callback=(photo?h.mediaPicker:h.filePicker).success;
    p.onHide();
    const read=deferred();
    h.overrides.get=()=>read.promise;
    if(arrivesHidden)callback({tempFiles:[file]});
    const show=p.onShow();
    if(!arrivesHidden)callback({tempFiles:[file]});
    assert.deepEqual(uploads,[]);
    read.resolve(copy(h.state));
    await show;
    await callback({tempFiles:[file]});
    await tick();
    assert.deepEqual(uploads,[[file.tempFilePath||file.path,slot+'AssetId']]);
    assert.equal(p.data.form.fields[slot+'AssetId'],'99');
    assert.deepEqual(copy(p.data.form.attachments),[]);
  }
});

test('第06步返回选件时换页、离开、换岗、步骤版本已动或重读失败均不上传', async () => {
  for (const reason of ['route','leave','role','revision','error','permission']) {
    const uploads=[];
    const h=harness({step:'QUOTATION',upload:async pending=>{uploads.push(pending);}}),p=h.page;
    h.pageStack=[p];
    h.state.supportsDirectEngineeringHandover=true;
    await h.open();
    p.chooseSlotFile({currentTarget:{dataset:{slot:'quoteFile'}}});
    const callback=h.filePicker.success;
    p.onHide();
    if(reason==='route')h.pageStack=[p,{}];
    if(reason==='leave')p.onUnload();
    if(reason==='role')h.switchSession();
    if(reason==='revision')h.state.revision++;
    if(reason==='permission')h.state.steps[5].canWrite=false;
    if(reason==='error')h.overrides.get=()=>{throw Error('隔离重读失败');};
    callback({tempFiles:[{path:'/isolated-quote.pdf'}]});
    h.pageStack=[p];
    await p.onShow();
    await tick();
    assert.deepEqual(uploads,[],reason);
    assert.equal(p.data.form?.fields?.quoteFileAssetId||'', '',reason);
  }
});

test('第06步离开客户时栈顶尚未切换，回到原页也不能复用迟到的选择结果', async () => {
  for (const arrivesHidden of [true, false]) {
    const uploads = [];
    const h = harness({ step: 'QUOTATION', upload: async pending => { uploads.push(pending); } });
    const p = h.page;
    h.pageStack = [p];
    await h.open();
    p.chooseSlotFile({ currentTarget: { dataset: { slot: 'quoteFile' } } });
    const callback = h.filePicker.success;
    const result = { tempFiles: [{ path: '/isolated-quote.pdf' }] };

    h.beforeRoute({ openType: 'navigateTo' });
    p.onHide();
    assert.equal(h.pageStack.at(-1), p, '离开时栈顶仍是原客户');
    h.pageStack.push({ customerId: '43' });
    if (arrivesHidden) await callback(result);
    h.beforeRoute({ openType: 'navigateBack' });
    h.pageStack.pop();
    await p.onShow();
    if (!arrivesHidden) await callback(result);

    assert.deepEqual(uploads, []);
    assert.equal(p.data.form.fields.quoteFileAssetId, '');
    assert.equal(h.requests.filter(request => request.method !== 'GET').length, 0);
    p.onUnload();
    assert.equal(h.beforeRoute, null);
  }
});

test('第06步缺少成对路由监听时，返回原客户也不接收隐藏之前的选件', async () => {
  for (const routeMethods of ['none', 'on-only', 'off-only']) {
    for (const timing of ['away', 'refreshing', 'refreshed']) {
      const uploads = [];
      const h = harness({ step:'QUOTATION', routeMethods, upload:async pending => { uploads.push(pending); } });
      const p = h.page;
      h.pageStack = [p];
      await h.open();
      p.chooseSlotFile({ currentTarget:{ dataset:{ slot:'quoteFile' } } });
      const deliver = () => h.filePicker.success({ tempFiles:[{ path:'/old.pdf' }] });
      assert.equal(h.beforeRoute, undefined, '缺少解绑时不能留下全局监听');
      p.onHide();
      h.pageStack.push(h.createPage({ customerId:'43', step:'QUOTATION' }));
      if (timing === 'away') await deliver();
      h.pageStack.pop();
      const read = deferred();
      h.overrides.get = () => read.promise;
      const show = p.onShow();
      if (timing === 'refreshing') await deliver();
      assert.deepEqual(uploads, []);
      read.resolve(copy(h.state));
      await show;
      if (timing === 'refreshed') await deliver();
      assert.deepEqual(uploads, []);
      assert.equal(p.data.form.fields.quoteFileAssetId, '');
      assert.equal(h.requests.filter(request => request.method !== 'GET').length, 0);
      assert.equal(h.modal, undefined, '已知跨客户回调不能进入确认');
    }
  }
});

test('第06步旧基础库同客户返回后可确认相册和会话文件，发票前标明客户与栏位', async () => {
  for (const routeMethods of ['none', 'on-only', 'off-only']) {
    for (const photo of [true, false]) {
      const uploads = [];
      const h = harness({ step:'QUOTATION', routeMethods, upload:async pending => {
        uploads.push(pending.file.path);
        return { assetId:'99', title:'合成文件', mimeType:photo ? 'image/png' : 'application/pdf' };
      } });
      const p = h.page, slot = photo ? 'designFile' : 'quoteFile';
      h.pageStack = [p];
      await h.open();
      p[photo ? 'chooseSlotPhoto' : 'chooseSlotFile']({ currentTarget:{ dataset:{ slot } } });
      const select = photo ? h.mediaPicker : h.filePicker;
      p.onHide();
      await p.onShow();
      const file = { path:photo ? '/sample.png' : '/sample.pdf', name:photo ? 'sample.png' : 'sample.pdf' };
      await select.success({ tempFiles:[file] });
      await select.success({ tempFiles:[file] });
      assert.deepEqual(uploads, []);
      assert.ok(h.modal.content.includes('本店客户'));
      assert.ok(h.modal.content.includes(model.SLOTS[slot].fallback));
      assert.ok(h.modal.content.includes(file.name));
      await h.modal.success({ confirm:true });
      await h.modal.success({ confirm:true });
      assert.deepEqual(uploads, [file.path]);
      assert.equal(p.data.form.fields[slot+'AssetId'], '99');
    }
  }
});

test('第06步旧基础库取消确认或确认时客户、岗位、版本已变化都不上传', async () => {
  for (const change of ['cancel','customer','role','revision']) {
    const uploads = [];
    const h = harness({ step:'QUOTATION', routeMethods:'none', upload:async pending => { uploads.push(pending); } });
    const p = h.page;
    h.pageStack = [p];
    await h.open();
    p.chooseSlotFile({ currentTarget:{ dataset:{ slot:'quoteFile' } } });
    p.onHide();
    await p.onShow();
    await h.filePicker.success({ tempFiles:[{ path:'/old.pdf' }] });
    const confirmation = h.modal;
    if (change === 'customer') {
      p.onHide();
      h.pageStack.push(h.createPage({ customerId:'43', step:'QUOTATION' }));
      h.pageStack.pop();
      await p.onShow();
    } else if (change === 'role') h.switchSession();
    else if (change === 'revision') {
      h.state.revision += 1;
      await p.load();
    }
    await confirmation.success({ confirm:change !== 'cancel' });
    assert.deepEqual(uploads, [], change);
    assert.equal(p.data.form.fields.quoteFileAssetId, '', change);
  }
});

test('第06步兼容旧基础库同页相册、聊天文件和隐藏期间取消', async () => {
  for (const photo of [true, false]) {
    const uploads = [];
    const h = harness({ step:'QUOTATION', routeMethods:'none', upload:async pending => {
      uploads.push(pending.file.path);
      return { assetId:'99', title:'合成文件', mimeType:photo ? 'image/png' : 'application/pdf' };
    } });
    const p = h.page, slot = photo ? 'designFile' : 'quoteFile';
    h.pageStack = [p];
    await h.open();
    const pick = () => {
      p[photo ? 'chooseSlotPhoto' : 'chooseSlotFile']({ currentTarget:{ dataset:{ slot } } });
      return photo ? h.mediaPicker : h.filePicker;
    };
    const cancelled = pick();
    p.onHide();
    await p.onShow();
    cancelled.fail({ errMsg:'choose:fail cancel' });
    assert.equal(p.data.error, '');
    const current = pick();
    const selected = { tempFiles:[{ path:photo ? '/sample.png' : '/sample.pdf' }] };
    await current.success(selected);
    await current.success(selected);
    assert.deepEqual(uploads, [selected.tempFiles[0].path]);
    assert.equal(p.data.form.fields[slot+'AssetId'], '99');
  }
});

test('第06步上传中断切回后，三种恢复入口仍可继续处理原报价文件',async()=>{
  const {render}=require('./role-page-runtime.cjs');
  const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children||[])]);
  const template=path.join(root,'miniprogram/pages/customer-flow/index.wxml');
  const slot={currentTarget:{dataset:{slot:'quoteFile'}}};
  for(const [mode,actions] of [
    ['uncertain',['retryUpload','discardUpload']],
    ['missing',['restartUpload','discardUpload']],
    ['rejected',['discardUpload']]
  ]){
    const calls=[];
    const h=harness({step:'QUOTATION',upload:async pending=>{
      calls.push({prior:pending.ticket?.assetId||'',path:pending.file.path});
      if(calls.length===1){
        pending.ticket={assetId:'801'};
        if(mode==='missing')pending.restartRequired=true;
        if(mode==='rejected')pending.rejected=true;
        throw Error('隔离上传失败');
      }
      return {assetId:pending.ticket?.assetId||'802',title:'隔离报价.pdf',mimeType:'application/pdf'};
    }}),p=h.page;
    h.state.supportsDirectEngineeringHandover=true;
    await h.open();
    p.chooseSlotFile(slot);
    await h.filePicker.success({tempFiles:[{name:'隔离报价.pdf',path:'/isolated.pdf'}]});
    const controls=()=>flatten(render(template,p.data)).map(node=>node.attrs?.bindtap)
      .filter(name=>['retryUpload','restartUpload','discardUpload'].includes(name));
    assert.deepEqual(controls(),actions,mode+'失败时');
    p.onHide();
    await h.open();
    assert.equal(p.data.error,'','成功重读会清除通用错误文字');
    assert.deepEqual(controls(),actions,mode+'返回后');
    if(mode==='rejected'){
      p[controls()[0]]();
      assert.equal(calls.length,1);
      assert.equal(p.data.uploadFailed,false);
      p.openQuoteUpload(slot);
      assert.equal(p.data.quoteDialog,'upload');
    }else{
      await p[controls()[0]]();
      assert.equal(calls[1].prior,mode==='uncertain'?'801':'');
      assert.equal(calls[1].path,'/isolated.pdf');
      assert.equal(p.data.form.fields.quoteFileAssetId,mode==='uncertain'?'801':'802');
    }
  }
});

test('移除外部正式报价后截图仅作沟通凭据，保存重开仍阻止第06步完成', async () => {
  const today=require('../miniprogram/utils/finance-date').day(Date.now());
  const h=harness({step:'QUOTATION'}), p=h.page;
  const summary=require('../miniprogram/utils/customer-quote-files').documentSummary;
  h.state.supportsDirectEngineeringHandover=true;
  Object.assign(h.state.steps[2],{status:'COMPLETED',fields:{confirmed:true},attachments:[{assetId:'101',title:'设计.pdf'}]});
  const row=h.state.steps[5], evidence={assetId:'103',title:'沟通截图.png'};
  Object.assign(row,{status:'DRAFT',occurredOn:today,nextFollowOn,
    fields:{amountCents:'600000',scope:'主体',versionLabel:'V1',communicated:true,result:'已发给客户',quoteFileAssetId:'102',quoteFileName:'正式报价.pdf'},
    attachments:[evidence]});
  h.overrides.save=async(_id,_code,body)=>{
    h.state.revision+=1;
    const fields={...body.fields,quoteFileSlotUsed:true};
    if (!fields.quoteFileAssetId) delete fields.quoteFileAssetId;
    Object.assign(row,body,{fields,status:'DRAFT',revision:h.state.revision});
    return copy(h.state);
  };
  await h.open();
  assert.equal(p.data.quoteMaterials.hasQuote,true);
  p.removeSlotFile({currentTarget:{dataset:{slot:'quoteFile'}}});
  assert.equal(p.data.quoteMaterials.hasQuote,false);
  p.input(event('occurredOn',today));
  p.quoteCommunicated({currentTarget:{dataset:{result:'已发给客户'}}});
  assert.equal(p.data.readyToFinish,false);
  await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('save')[0].args[2].fields.quoteFileAssetId,'');
  assert.deepEqual(h.callsFor('save')[0].args[2].attachments,[evidence]);
  await h.open();
  assert.equal(summary(h.state).quoteFile,'待上传');
  assert.equal(p.data.quoteMaterials.hasQuote,false);
  const {render}=require('./role-page-runtime.cjs');
  const flat=nodes=>nodes.flatMap(n=>[n,...flat(n.children||[])]);
  const controls=()=>flat(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),p.data));
  assert.ok(!controls().some(n=>n.attrs?.bindtap==='previewFile' && n.attrs?.['data-id']==='103'));
  assert.ok(controls().some(n=>n.attrs?.bindtap==='showQuoteDialog' && n.attrs?.['data-dialog']==='evidence'));
  p.showQuoteDialog({currentTarget:{dataset:{dialog:'evidence'}}});
  assert.ok(controls().some(n=>n.attrs?.bindtap==='previewFile' && n.attrs?.['data-id']==='103'));
  await p.submit({currentTarget:{dataset:{action:'complete'}}});
  assert.equal(h.callsFor('complete').length,0);
  assert.match(p.data.error,/报价文件/);
});

test('选型结果点选、人工确认和版本生成保留真实业务状态',async()=>{
  const h=harness({step:'HOUSE_SELECTION'});h.state.supportsAutomaticDocumentVersions=true;await h.open();
  const p=h.page, key='selectionResult';
  const options=model.choices('HOUSE_SELECTION',key);
  p.pickSuggestion(event(key,options.indexOf('待客户确认')));assert.equal(p.data.form.fields.confirmed,false);
  p.toggle(event('confirmed',true));assert.equal(p.data.form.fields.selectionResult,'客户已确认方案');
  p.toggle(event('confirmed',false));assert.equal(p.data.form.fields.selectionResult,'待客户确认');
  p.pickSuggestion(event(key,options.indexOf(model.customChoice)));p.input(event(key,'销售转述客户可能意向'));
  assert.equal(p.data.form.fields.confirmed,false);
  p.pickSuggestion(event(key,options.indexOf('客户已确认方案')));assert.equal(p.data.form.fields.confirmed,true);
  assert.equal(p.data.form.occurredOn,p.data.todayStr);
  p.pickSuggestion(event(key,options.indexOf('需要调整方案')));assert.equal(p.data.form.fields.confirmed,false);
  await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.ok(!Object.hasOwn(h.callsFor('save')[0].args[2].fields,'versionLabel'));
  assert.equal(h.callsFor('save')[0].args[2].fields.selectionResult,'需要调整方案');
});

test('可编辑旧选型草稿的待确认结果不会显示已确认开关',async()=>{
  const h=harness({step:'HOUSE_SELECTION'});
  Object.assign(h.state.steps[2],{status:'DRAFT',fields:{selectionResult:'待客户确认',confirmed:true}});
  await h.open();assert.equal(h.page.data.form.fields.confirmed,false);
  h.page.toggle(event('confirmed',true));assert.equal(h.page.data.form.fields.selectionResult,'客户已确认方案');
});

test('现场测量直接提交时按页面顺序定位缺项且保留已填内容',async()=>{
  const h=harness({step:'MEASUREMENT'});await h.open();const p=h.page;
  const complete={currentTarget:{dataset:{action:'complete'}}};
  p.input(event('address','青山村'));p.input(event('width','12'));
  await p.submit(complete);
  assert.equal(p.data.missingTarget,'flow-field-attachments');
  const filled=copy(p.data.form);filled.attachments=[{assetId:'81',title:'测量.pdf'}];filled.occurredOn=dayText(0);p.change(filled);
  await p.submit(complete);
  assert.equal(p.data.missingTarget,'flow-field-measurer');
  assert.equal(p.data.form.fields.width,'12');assert.equal(h.callsFor('save').length,0);
  const {render}=require('./role-page-runtime.cjs');const flatten=nodes=>nodes.flatMap(n=>[n,...flatten(n.children||[])]);
  const nodes=flatten(render(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),p.data));
  assert.match(nodes.find(n=>n.attrs?.id==='flow-field-measurer').attrs.class,/flow-invalid/);
  assert.equal(nodes.some(n=>n.attrs?.bindtap==='reloadLatest'),false);
  p.input(event('measurer','王工'));p.input(event('depth','10'));p.input(event('area','120'));p.toggle(event('checked',true));
  await p.submit(complete);assert.equal(h.callsFor('complete').length,1);
});

test('各步办理说明支持预设及原文，缺项定位准确，报价只引用系统原单，付款入口留在07', async()=>{
  const h=harness({step:'INTRODUCTION'});h.state.supportsAutomaticDocumentVersions=true;
  h.state.supportsDirectEngineeringHandover=true;await h.open();const p=h.page;
  const file=path.join(root,'miniprogram/pages/customer-flow/index.wxml'),{render}=require('./role-page-runtime.cjs');
  const flatten=nodes=>nodes.flatMap(node=>[node,...flatten(node.children||[])]);
  const nodes=()=>flatten(render(file,p.data));
  const notes=[];
  for (const code of ['INVITATION','INTRODUCTION','HOUSE_SELECTION','SITE_VISIT','MEASUREMENT','QUOTATION']) {
    p.select(code);const labels=p.data.noteChoices;notes.push(labels[0]);
    assert.ok(nodes().some(n=>n.tag==='picker' && n.attrs['data-key']==='note'));
    p.pickSuggestion(event('note',0));assert.equal(p.data.form.note,labels[0]);
    p.pickSuggestion(event('note',labels.indexOf(model.customChoice)));assert.ok(nodes().some(n=>n.tag==='textarea' && n.attrs['data-key']==='note'));
    p.input(event('note','现场原话 '+code));assert.equal(p.data.form.note,'现场原话 '+code);
    for(const issue of p.data.completionIssues) {
      assert.ok(nodes().some(n=>n.attrs?.id==='flow-field-'+issue.key),code+issue.key);
    }
    if (p.data.completionIssues.length) {
      const key=p.data.completionIssues[0].key;
      p.locateMissing({currentTarget:{dataset:{key}}});
      assert.equal(nodes().find(n=>n.tag==='scroll-view'&&n.attrs.class==='flow-viewport').attrs['scroll-into-view'],'flow-field-'+key);
    }
  }
  assert.equal(new Set(notes).size,notes.length);
  assert.ok(!nodes().some(n=>n.attrs?.bindtap==='openPaymentDraft'));
  p.select('CONTRACT');assert.ok(nodes().some(n=>n.attrs?.bindtap==='openPaymentDraft'));
});

test('06自动版本首次可完成、手填版本可覆盖；指定同一旧报价原件保留沟通，换件须重新核对',async()=>{
  const h=harness({step:'QUOTATION'});h.state.supportsAutomaticDocumentVersions=true;
  Object.assign(h.state.steps[5],{occurredOn:'2026-11-18',fields:{amountCents:'68000000',scope:'主体施工',result:'已向客户讲解',communicated:true},
    attachments:[{assetId:'199',title:'原报价.pdf'}]});
  await h.open();const p=h.page;p.clearFollowUp();
  assert.equal(p.data.readyToFinish,true);
  const saved=model.payload('QUOTATION',p.data.form,p.data.workflow.revision,p.data.workflow);
  assert.ok(!Object.hasOwn(saved.fields,'versionLabel'));assert.equal(saved.nextFollowOn,null);
  let next=copy(p.data.form);Object.assign(next.fields,{quoteFileAssetId:'199',quoteFileName:'原报价.pdf'});p.change(next);
  assert.equal(p.data.form.fields.communicated,true);assert.equal(p.data.form.occurredOn,'2026-11-18');
  next=copy(p.data.form);Object.assign(next.fields,{quoteFileAssetId:'211',quoteFileName:'新版报价.pdf'});p.change(next);
  assert.equal(p.data.form.fields.communicated,false);assert.equal(p.data.form.fields.result,'');
  p.input(event('versionLabel','供应商修订 B'));await p.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('save')[0].args[2].fields.versionLabel,'供应商修订 B');
});

test('已有预设和正式报价重新进入时，所有 picker 定位到真实当前项', async()=>{
  const intro=harness({step:'INTRODUCTION'});
  Object.assign(intro.state.steps[1],{status:'DRAFT',note:'已介绍服务范围',fields:{
    receptionist:'孙老师',requirements:'改善居住',feedback:'稍后再联系'
  }});
  await intro.open();
  assert.equal(intro.page.data.fields.find(row=>row.key==='requirements').choiceIndex,1);
  assert.equal(intro.page.data.fields.find(row=>row.key==='feedback').choiceIndex,2);
  assert.equal(intro.page.data.pickerIndexes.note,1);
  intro.page.pickSuggestion(event('requirements',model.choices('INTRODUCTION','requirements').indexOf(model.customChoice)));
  intro.page.pickFeedback({detail:{value:intro.page.data.feedbackChoices.indexOf(model.customChoice)}});
  intro.page.pickSuggestion(event('note',intro.page.data.noteChoices.indexOf(model.customChoice)));
  assert.equal(intro.page.data.fields.find(row=>row.key==='requirements').choiceIndex,3);
  assert.equal(intro.page.data.fields.find(row=>row.key==='feedback').choiceIndex,3);
  assert.equal(intro.page.data.pickerIndexes.note,3);

  const external=harness({step:'QUOTATION'});
  Object.assign(external.state.steps[5],{status:'DRAFT',fields:{
    amountCents:'250000',scope:'主体及装修',versionLabel:'V2',communicated:true,result:'客户要求调整'
  }});
  await external.open();
  assert.equal(external.page.data.pickerIndexes.scope,1);
  assert.equal(external.page.data.pickerIndexes.result,2);

  const quoteId='900719925474099992';
  const quote=harness({step:'QUOTATION',api:{listQuotes:async()=>[
    {id:'900719925474099991',customerId:'42',companyId:'9',totalCents:'100000',budgetVersion:1},
    {id:quoteId,customerId:'42',companyId:'9',totalCents:'250000',budgetVersion:2}
  ]}});
  Object.assign(quote.state.steps[5],{status:'DRAFT',note:'已解释报价范围',fields:{
    quoteId,amountCents:'250000',versionLabel:'V2',communicated:true,result:'已向客户讲解'
  }});
  await quote.open();await tick();
  assert.deepEqual(quote.page.data.pickerIndexes,{note:1,scope:0,result:1,linkedResult:1,quote:1});
  const quoteTemplate=fs.readFileSync(path.join(root,'miniprogram/pages/customer-flow/quote.wxml'),'utf8');
  const dialogTemplate=fs.readFileSync(path.join(root,'miniprogram/pages/customer-flow/quote-dialog.wxml'),'utf8');
  assert.match(quoteTemplate,/value="\{\{pickerIndexes\.linkedResult\}\}" bindchange="pickQuoteResult"/);
  assert.match(dialogTemplate,/value="\{\{pickerIndexes\.quote\}\}" bindchange="chooseQuote"/);
});

test('历史自定义原文自动展开并在无关改动后原样保存，未知旧枚举不伪装成首项', async()=>{
  const requirements='三代同堂，老人房在一层\n保留南向院落';
  const feedback='客户希望先核对宅基地红线，再和家人确定';
  const note='讲解了结构差异\n下周带图纸复核';
  const h=harness({step:'INTRODUCTION'});
  Object.assign(h.state.steps[1],{status:'DRAFT',note,fields:{receptionist:'孙老师',requirements,feedback}});
  await h.open();
  assert.deepEqual(h.page.data.expanded,{requirements:true,feedback:true,note:true});
  const rows=Object.fromEntries(h.page.data.fields.map(row=>[row.key,row]));
  assert.equal(rows.requirements.choiceIndex,model.choices('INTRODUCTION','requirements').indexOf(model.customChoice));
  assert.equal(rows.feedback.choiceIndex,h.page.data.feedbackChoices.indexOf(model.customChoice));
  h.page.input(event('receptionist','李老师'));
  await h.page.submit({currentTarget:{dataset:{action:'save'}}});
  const saved=h.callsFor('save')[0].args[2];
  assert.equal(saved.fields.requirements,requirements);
  assert.equal(saved.fields.feedback,feedback);
  assert.equal(saved.note,note);

  const legacy=model.form({code:'INVITATION',fields:{contactMethod:'短信',invitationResult:'PENDING'}});
  const contact=model.fieldRows('INVITATION',legacy).find(row=>row.key==='contactMethod');
  assert.equal(contact.optionLabel,'短信');
  assert.equal(contact.optionIndex,0);
});

test('跨步骤补资料沿用客户最新跟进日，不以旧步骤日期覆盖新约；无约不恢复',async()=>{
  for(const step of ['INVITATION','INTRODUCTION']) {
    const h=harness({step});const row=h.state.steps.find(item=>item.code===step);
    Object.assign(row,{status:'DRAFT',occurredOn:dayText(-1),nextFollowOn:dayText(8),
      fields: step==='INVITATION'?{contactMethod:'微信',invitationResult:'PENDING'}:{receptionist:'张业务'}});
    h.state.nextFollowOn=dayText(2);
    await h.open();
    assert.equal(h.page.data.form.nextFollowOn,dayText(2));
    h.page.input(event('note','补资料'));
    await h.page.submit({currentTarget:{dataset:{action:'save'}}});
    const saved=h.callsFor('save')[0].args[2];
    assert.equal(saved.nextFollowOn,dayText(2));
    assert.equal(saved.expectedNextFollowOn,dayText(2));
    assert.equal(model.form({...row,canWrite:true},null).nextFollowOn,'');
    assert.equal(model.form({...row,canWrite:false,nextFollowOn:dayText(8)},dayText(2)).nextFollowOn,dayText(8));
  }
});
test('改约页本地草稿与外部新约同时存在时，保存仍携带旧基线，不静默换约',async()=>{
  const h=harness({step:'INTRODUCTION'});h.state.nextFollowOn=dayText(4);
  await h.open();h.page.input(event('note','补讲解记录'));
  h.page.select('MEASUREMENT');
  h.page.data.workflow.nextFollowOn=dayText(7);
  h.page.select('INTRODUCTION');
  await h.page.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('save')[0].args[2].expectedNextFollowOn,dayText(4));
});
test('接待页明确区分暂存与已到店，暂存不调用完成接口',async()=>{
  const h=harness({step:'INTRODUCTION'});await h.open();
  h.page.input(event('note','等客户到店'));await h.page.submit({currentTarget:{dataset:{action:'save'}}});
  assert.equal(h.callsFor('save').length,1);assert.equal(h.callsFor('complete').length,0);
  const markup=fs.readFileSync(path.join(root,'miniprogram/pages/customer-flow/index.wxml'),'utf8');
  assert.match(markup,/暂存[^<]{0,16}不计到店/);assert.match(markup,/确认已到店/);
});

test('逾期提醒仅在主动清除时取消，普通暂存、切步骤和原子更正保持同一规则', async () => {
  for (const correcting of [false, true]) for (const action of ['keep', 'clear', 'reschedule']) {
    const h = correcting ? completedMeasurement() : harness({step:'INTRODUCTION'});
    h.state.nextFollowOn = dayText(-1);
    await h.open();
    const p = h.page;
    if (correcting) {
      p.reopen();
      p.inputCorrectionReason(event('correctionReason','复核资料'));
    }
    p.input(event('note','仅补充说明'));
    if (action !== 'keep') p.clearFollowUp();
    if (action === 'reschedule') p.input(event('nextFollowOn',dayText(2)));
    p.select('INVITATION');
    p.select(correcting ? 'MEASUREMENT' : 'INTRODUCTION');
    await p.submit();
    const saved = correcting ? h.callsFor('correct')[0].args[2].save : h.callsFor('save')[0].args[2];
    assert.equal(saved.clearNextFollowOn, action === 'clear' ? true : undefined, action);
    assert.equal(saved.expectedNextFollowOn, action === 'keep' ? undefined : dayText(-1));
    assert.equal(saved.nextFollowOn, action === 'reschedule' ? dayText(2) : null);
  }
});
