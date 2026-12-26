const test = require('node:test'), assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), vm = require('node:vm');
const { createRequire } = require('node:module');
const model = require('../miniprogram/pages/workflow/payment-plan/model');
const { render } = require('./role-page-runtime.cjs');
const root = path.resolve(__dirname, '..'), copy = value => JSON.parse(JSON.stringify(value));
const tick = () => new Promise(resolve => setImmediate(resolve));
function deferred() { let resolve, reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); return { promise, resolve, reject }; }
const event = (key, value, row) => ({ currentTarget: { dataset: { key, row } }, detail: { value } });
const tap = dataset => ({ currentTarget: { dataset } });
const flatten = nodes => nodes.flatMap(node => [node, ...flatten(node.children || [])]);
function plan(patch = {}) {
  return { contract: { id: '91', companyId: '9', customerId: '42', totalCents: 10000, revision: 3, status: 'WAIT_SIGN', paymentPlanVersion: 1 },
    customerName: '本店客户', canEdit: true, stages: [
      { stageId: '900719925474099991', label: '备料款', amountCents: 6000, collectedCents: 3000, trigger: 'BEFORE_START', sequence: 1 },
      { stageId: '900719925474099992', label: '完工款', amountCents: 4000, collectedCents: 0, trigger: 'ON_FINISH', sequence: 2 }
    ], ...patch };
}
function harness(options = {}) {
  let definition, generation = 1, token = 'token', key = 0;
  let post = { postId: '7', orgId: '9', orgType: 'store', roleCode: options.role || 'finance', permissions: options.permissions };
  const h = { state: plan(options.state), calls: [], navigations: [], toasts: [], previews: [], tickets: [], overrides: options.api || {} };
  const api = Object.fromEntries(['get', 'prepare', 'workflow', 'save', 'create', 'versions', 'draft', 'saveDraft', 'sign'].map(name => [name, async (...args) => {
    h.calls.push({ name, args: copy(args) });
    if (h.overrides[name]) return h.overrides[name](...args);
    if (name === 'get') return copy(h.state);
    if (name === 'workflow') return {customerId:'42',companyId:'9',customerName:'本店客户',steps:[]};
    if (name === 'draft') return copy(h.draftState || { customerId: '42', revision: 0, totalCents: null, stages: [], note: '' });
    if (name === 'saveDraft') {
      const body = args[1]; let allocated = 0;
      h.draftState = { customerId: args[0], revision: body.revision + 1, totalCents: body.totalCents, note: body.note,
        stages: body.stages.map((row, index) => { const amountCents = row.amountCents ?? (index === body.stages.length - 1 ? body.totalCents - allocated : model.ratioAmount(body.totalCents, row.ratioBps)); allocated += amountCents; return { ...row, amountCents, sequence: index + 1 }; }) };
      return copy(h.draftState);
    }
    if (name === 'prepare') return { contracts: [], requirements: [{ id: '31' }], quotes: [{ id: '81', customerId: '42', totalCents: 10000, customerName: '本店客户' }] };
    if (name === 'versions') return [{ version: 1, contract_revision: 3, total_cents: 10000, reason: '创建', created_at: '2026-11-25',
      stages: [{ id: '900719925474099991', label: '原约定', amount_cents: 10000, ratio_bps: 10000, trigger_type: 'ON_SIGN', sequence: 1 }] }];
    h.state.contract.revision += 1;
    return { contractId: '91' };
  }]));
  const http = { token: () => token, currentPostId: () => post?.postId || '' };
  const file = path.join(root, 'miniprogram/pages/workflow/payment-plan/index.js'), real = createRequire(file);
  const mocks = {
    '../../../api/http': http, '../../../api/auth': { currentApiPost: () => post },
    '../../../utils/contract-upload': { run: (...args) => h.upload(...args) },
    '../../../utils/b-asset-download': { downloadTicketFile: options => h.download(options) },
    '../../../utils/customer-journey-return': { returnToHandover: id => h.navigations.push({handover:id}) },
    '../../../utils/api-scope': () => JSON.stringify([generation, post?.postId, post?.orgId]),
    '../../../utils/page-navigation': { open: url => h.navigations.push({ url }), back: options => h.navigations.push({ back: options }) },
    '../../../utils/platform-crm': { commandKey: prefix => prefix + '-' + ++key }, './api': api
  };
  api.downloadEvidence = (...args) => { h.tickets.push(args); return h.ticket(...args); };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { Page: value => definition = value,
    require: name => name in mocks ? mocks[name] : real(name), console,
    getCurrentPages: () => options.stack || [],
    wx: { pageScrollTo: value => h.scroll = value.selector, showToast: value => h.toasts.push(value), showModal: value => h.modal = value,
      chooseMessageFile: value => h.selectedFile = value, chooseMedia: value => h.selectedPhoto = value,
      getFileSystemManager: () => ({ access: value => h.access ? h.access(value) : value.success() }),
      previewImage: value => h.previews.push({ type: 'image', value }),
      openDocument: value => h.previews.push({ type: 'document', value }) }
  }, { filename: file });
  const page = h.page = { ...definition, data: copy(definition.data), setData(patch, done) { Object.assign(this.data, copy(patch)); done?.(); } };
  page.onLoad(options.route || (options.create ? { customerId: '42' } : { contractId: '91' }));
  h.open = () => page.onShow(); h.callsFor = name => h.calls.filter(call => call.name === name);
  h.switchSession = (next = {}) => { generation += 1; post = { ...post, postId: String(7 + generation), ...next }; };
  h.logout = () => { token = ''; };
  h.edit = () => { page.startEdit(); page.input(event('reason', '已与客户确认新付款安排')); };
  h.nodes = () => flatten(render(file.replace(/\.js$/, '.wxml'), page.data));
  return h;
}

test('财务按合同读取付款计划，不触发客户列表、需求、预算；服务端只读不能编辑', async () => {
  const h = harness({ state: { canEdit: false } }); await h.open();
  assert.deepEqual(h.calls.map(c => c.name), ['get']); assert.equal(h.page.data.customerName, '本店客户');
  h.edit(); await h.page.submit();
  assert.equal(h.page.data.editing, false); assert.equal(h.callsFor('save').length, 0);
  assert.equal(h.nodes().some(n => n.attrs?.bindtap === 'startEdit'), false);
  assert.equal(h.nodes().some(n => n.tag === 'input'), false);
  h.state.contract.status = 'VOIDED'; h.state.canEdit = true; await h.page.load();
  assert.equal(h.page.data.context.canEdit, false);
});

test('已签合同从详情、旧链接和版本历史进入都只读，旧服务返回可编辑也不开放调整', async () => {
  for (const role of ['sales', 'sales-lead', 'boss', 'finance', 'finance-lead', 'project-manager', 'engineer', 'hq-admin']) {
    const h = harness({ role, route: { contractId: '91', edit: '1', history: '1' } });
    h.state.contract.status = 'SIGNED';
    await h.open(); await tick();
    assert.equal(h.page.data.context.canEdit, false);
    assert.equal(h.page.data.showHistory, true);
    h.page.viewVersion(tap({ version: '1' }));
    assert.equal(h.page.data.selectedVersion.rows[0].amountText, '100.00');
    h.page.closeVersion(); h.page.toggleHistory(); h.edit(); h.page.addRow();
    await h.page.submit(); await h.page.runPending();
    assert.equal(h.callsFor('save').length, 0); assert.equal(h.page.data.dirty, false);
    assert.equal(h.nodes().some(n => n.tag === 'input' || ['startEdit', 'submit', 'runPending'].includes(n.attrs?.bindtap)), false);
    assert.match(h.nodes().map(n => n.text || '').join(''), /施工合同已签署，付款计划已锁定/);
    assert.equal(h.page.data.summary.rows[0].collectedText, '30.00');
  }
  const h = harness({ create: true, role: 'sales', api: { prepare: async () => ({
    contracts: [{ contract: { id: '91', customerId: '42', status: 'SIGNED' } }], requirements: [], quotes: []
  }) } });
  h.state.contract.status = 'SIGNED'; await h.open(); h.edit(); await h.page.submit();
  assert.equal(h.page.contractId, '91'); assert.equal(h.page.data.context.canEdit, false);
  assert.equal(h.callsFor('create').length, 0); assert.equal(h.callsFor('save').length, 0);
});

test('旧页面发生签署或签前保存超时，丢弃未确认的调整并按签约原单展示', async () => {
  for (const mode of ['return', 'retry', 'during-save']) {
    const h = harness(); await h.open(); h.edit();
    h.page.input(event('label', '签前未保存的备注', '900719925474099991'));
    if (mode === 'retry') {
      h.overrides.save = async () => { throw { code: -1 }; };
      await h.page.submit();
      h.overrides.get = async () => { throw { code: -1, msg: '网络中断' }; };
      await h.page.runPending();
      assert.equal(h.callsFor('save').length, 1); assert.equal(h.page.data.uncertain, true);
      delete h.overrides.get;
    }
    h.state.contract.status = 'SIGNED'; h.state.contract.revision += 1;
    if (mode === 'return') { h.page.onHide(); await h.open(); }
    if (mode === 'retry') await h.page.runPending();
    if (mode === 'during-save') {
      h.overrides.save = async () => { throw { code: 409, msg: '施工合同已签署，付款计划已锁定' }; };
      await h.page.submit();
    }
    assert.equal(h.page.data.context.status, 'SIGNED'); assert.equal(h.page.data.context.canEdit, false);
    assert.equal(h.page._pending, null); assert.equal(h.page.data.uncertain, false);
    assert.equal(h.page.data.editing, false); assert.equal(h.page.data.dirty, false);
    assert.equal(h.page.data.form.rows[0].label, '备料款');
    h.state.contract.status = 'WAIT_SIGN'; await h.page.load();
    h.edit(); await h.page.submit(); await h.page.runPending();
    assert.equal(h.page.data.context.status, 'SIGNED'); assert.equal(h.callsFor('save').length, mode === 'return' ? 0 : 1);
  }
});

test('回页重新查证失败时旧表单不可提交，作废或未知状态均只读', async () => {
  const h = harness(); await h.open(); h.edit();
  h.page.onHide();
  const pending = deferred(); h.overrides.get = () => pending.promise; const reopening = h.open();
  await h.page.submit(); assert.equal(h.page.data.ready, false);
  pending.reject({ code: -1, msg: '暂时无法读取合同' }); await reopening;
  h.edit(); await h.page.submit();
  assert.equal(h.callsFor('save').length, 0);
  assert.equal(h.nodes().some(n => n.attrs?.bindtap === 'submit'), false);
  delete h.overrides.get;
  for (const status of ['VOIDED', 'COMPLETED', null]) {
    h.state.contract.status = status;
    await h.open(); h.edit(); await h.page.submit();
    assert.equal(h.page.data.context.canEdit, false); assert.equal(h.page.data.dirty, false);
    assert.equal(h.nodes().some(n => n.attrs?.bindtap === 'startEdit'), false);
    assert.equal(h.callsFor('save').length, 0);
  }
});

test('创建合同按任意期数提交统一比例，保留需求引用且不发送固定三期字段', async () => {
  const h = harness({ create: true, role: 'sales' }); await h.open();
  h.page.input(event('total', '100')); h.page.chooseMode(tap({ mode: 'RATIO' }));
  h.page.input(event('ratio', '30', 'new-1')); h.page.addRow();
  h.page.input(event('ratio', '70', 'new-2')); h.page.input(event('label', '主体封顶款', 'new-2'));
  h.page.trigger({ currentTarget: { dataset: { row: 'new-2' } }, detail: { value: '2' } });
  await h.page.submit();
  const body = h.callsFor('create')[0].args[0];
  assert.equal(body.customerId, '42'); assert.equal(body.requirementId, '31'); assert.equal(body.totalCents, 10000);
  assert.deepEqual(body.paymentStages.map(s => [s.stageId, s.ratioBps]), [[null, 3000], [null, 7000]]);
  assert.equal(body.paymentStages[1].trigger, 'ON_TOPPING'); assert.equal(body.paymentStages[1].nodeIndex, null);
  assert.ok(['signAfterCents', 'baseDoneCents', 'capDoneCents'].every(key => !(key in body)));
  assert.equal(h.page.data.editing, false); assert.equal(h.page.contractId, '91');
});

test('R22新合同不自动采用最新报价或默认整期付款，手工金额仍可独立签约', async () => {
  const h = harness({ create: true, role: 'sales' }); await h.open();
  assert.equal(h.page.data.form.total, ''); assert.equal(h.page.data.form.rows[0].amount, '');
  assert.equal(h.page.data.form.rows[0].ratio, ''); assert.equal(h.page.data.quoteSource, '');
  await h.page.submit(); assert.equal(h.callsFor('create').length, 0);
  h.page.input(event('total', '390000')); await h.page.submit();
  assert.equal(h.callsFor('create').length, 0, '填写总额不会替业务员填写付款节点');
  h.page.input(event('amount', '390000', 'new-1')); await h.page.submit();
  const body = h.callsFor('create')[0].args[0];
  assert.equal(body.totalCents, 39000000); assert.equal(body.paymentStages[0].amountCents, 39000000);
});

test('R22仅采用业务员选定的报价，总额不覆盖手工填写，付款比例须主动确认', async () => {
  const quotes = [{ id: '82', customerId: '42', totalCents: 52000000 }, { id: '81', customerId: '42', totalCents: 48000000 }];
  const h = harness({ role: 'sales', route: { customerId: '42', quoteId: '81' },
    api: { prepare: async () => ({ contracts: [], requirements: [], quotes: copy(quotes) }) } });
  await h.open(); assert.equal(h.page.data.form.total, '480000.00');
  assert.equal(h.page.data.form.rows[0].amount, ''); assert.equal(h.page.data.form.rows[0].ratio, '');
  assert.match(h.page.data.quoteSource, /480000/); await h.page.submit(); assert.equal(h.callsFor('create').length, 0);
  h.page.input(event('total', '470000')); quotes[1].totalCents = 49000000; await h.page.load();
  assert.equal(h.page.data.form.total, '470000');
  h.page.chooseMode(tap({ mode: 'RATIO' })); h.page.input(event('ratio', '100', 'new-1')); await h.page.submit();
  const body = h.callsFor('create')[0].args[0];
  assert.equal(body.totalCents, 47000000); assert.equal(body.paymentStages[0].ratioBps, 10000);
});

test('R22失效或其他客户报价不能回退到第一份，错误深链不能读取', async () => {
  for (const quotes of [[{ id: '82', customerId: '42', totalCents: 10000 }], [{ id: '81', customerId: '43', totalCents: 10000 }], [{ id: '81', customerId: '42', totalCents: 0 }]]) {
    const h = harness({ role: 'sales', route: { customerId: '42', quoteId: '81' },
      api: { prepare: async () => ({ contracts: [], requirements: [], quotes }) } });
    await h.open(); await h.page.submit(); assert.equal(h.page.data.ready, false); assert.equal(h.callsFor('create').length, 0);
    assert.match(h.page.data.error, /所选报价已不可用/);
  }
  for (const route of [{ customerId: '42', quoteId: 'invalid' }, { contractId: '91', quoteId: '81' }]) {
    const h = harness({ role: 'sales', route }); await h.open();
    assert.equal(h.calls.length, 0); assert.equal(h.page.data.ready, false);
  }
});

test('R22明确选报价时只带入所选金额，不悄悄调整已保存草案比例', async () => {
  const draft = { customerId: '42', revision: 3, totalCents: 20000, note: '原草案', stages: [
    { label: '原备料款', amountCents: 20000, ratioBps: 10000, trigger: 'BEFORE_START', sequence: 1 }
  ] };
  const h = harness({ role: 'sales', route: { customerId: '42', quoteId: '81' }, api: {
    prepare: async () => ({ contracts: [], requirements: [], quotes: [{ id: '81', customerId: '42', totalCents: 30000 }], draft })
  } });
  await h.open(); assert.equal(h.page.data.form.total, '300.00'); assert.equal(h.page.data.form.rows[0].ratio, '');
  assert.equal(h.page.data.draftSource, 0); assert.equal(draft.totalCents, 20000); assert.equal(h.callsFor('saveDraft').length, 0);
});

test('R22已填写后报价撤销或转属其他客户，保留填写供核对但阻止提交旧金额', async () => {
  for (const updated of [[], [{ id: '81', customerId: '43', totalCents: 10000 }]]) {
    const h = harness({ role: 'sales', route: { customerId: '42', quoteId: '81' } }); await h.open();
    h.page.input(event('amount', '100', 'new-1'));
    h.overrides.prepare = async () => ({ contracts: [], requirements: [], quotes: updated });
    await h.page.load(); await h.page.submit();
    assert.equal(h.page.data.form.rows[0].amount, '100'); assert.equal(h.page.data.conflict, true);
    assert.equal(h.page.editable(), false); assert.equal(h.callsFor('create').length, 0);
    assert.equal(h.nodes().find(n => n.attrs?.bindtap === 'submit').attrs.disabled, true);
  }
});

test('创建前资料加载失败和非销售岗位均不能提交空上下文合同', async () => {
  const h = harness({ create: true, role: 'sales', api: { prepare: async () => { throw { code: 400, msg: '需求资料不可用' }; } } });
  await h.open(); await h.page.submit(); assert.equal(h.page.data.ready, false); assert.equal(h.callsFor('create').length, 0);
  for (const role of ['finance', 'owner', 'engineering', 'hq-admin']) {
    const blocked = harness({ create: true, role }); await blocked.open(); await blocked.page.submit();
    assert.equal(blocked.calls.length, 0); assert.equal(blocked.page.data.ready, false);
  }
});

test('已有有效合同转到原计划，避免重复创建；合同和公司不匹配时拒绝展示', async () => {
  const h = harness({ create: true, role: 'sales', api: { prepare: async () => ({ contracts: [{ contract: { id: '91', customerId: '42', status: 'WAIT_SIGN' } }], requirements: [], quotes: [] }) } });
  await h.open(); assert.equal(h.page.contractId, '91'); assert.equal(h.page.data.creating, false); assert.equal(h.callsFor('create').length, 0);
  for (const patch of [{ id: '92' }, { companyId: '10' }, { customerId: 'not-a-customer' }]) {
    const denied = harness(); Object.assign(denied.state.contract, patch); await denied.open();
    assert.equal(denied.page.data.ready, false); assert.equal(denied.page.data.context, null); assert.match(denied.page.data.error, /不匹配/);
  }
});

test('调整和重排保留长stageId，已收节点不能删除，最多20期', async () => {
  const h = harness(); await h.open(); h.edit();
  h.page.removeRow(tap({ row: '900719925474099991' })); assert.equal(h.page.data.form.rows.length, 2);
  h.page.moveRow(tap({ row: '900719925474099992', direction: -1 })); await h.page.submit();
  const body = h.callsFor('save')[0].args[1];
  assert.equal(body.revision, 3); assert.deepEqual(body.stages.map(s => s.stageId), ['900719925474099992', '900719925474099991']);
  assert.deepEqual(body.stages.map(s => s.amountCents), [4000, 6000]); assert.ok(body.stages.every(s => s.ratioBps === undefined));
  h.edit(); for (let i = 0; i < 30; i += 1) h.page.addRow(); assert.equal(h.page.data.form.rows.length, 20);
  h.page.removeRow(tap({ row: h.page.data.form.rows.at(-1).key })); assert.equal(h.page.data.form.rows.length, 19);
});

test('保存结果未知时冻结原请求和幂等键，重试不接受已改输入或重复命令', async () => {
  const h = harness({ api: { save: async () => { throw { code: -1, msg: 'timeout' }; } } }); await h.open(); h.edit();
  h.page.input(event('label', '客户确认的备料款', '900719925474099991')); await h.page.submit();
  assert.equal(h.page.data.uncertain, true); h.page.input(event('total', '999')); h.page.addRow();
  h.page.navigationBack(); assert.equal(h.navigations.length, 0);
  await h.page.submit(); assert.equal(h.callsFor('save').length, 1);
  h.overrides.save = async () => ({ contractId: '91' }); await h.page.runPending();
  assert.deepEqual(h.callsFor('save')[1].args, h.callsFor('save')[0].args);
  assert.equal(h.callsFor('save')[1].args[1].totalCents, 10000); assert.equal(h.page.data.uncertain, false);
});

test('付款计划保存超时后切回页面仍显示原请求重试，刷新不换幂等键', async () => {
  const h = harness({ api: { save: async () => { throw { code: -1, msg: 'timeout' }; } } });
  await h.open(); h.edit(); await h.page.submit();
  const original = h.callsFor('save')[0], pending = h.page._pending;
  h.page.onHide(); await h.page.onShow();
  assert.equal(h.page.data.uncertain, true); assert.equal(h.page._pending, pending);
  assert.equal(h.page.data.error, '');
  const nodes = h.nodes(), retry = nodes.find(node => node.attrs?.bindtap === 'runPending');
  assert.ok(retry, '读取最新计划成功后仍需核对原保存结果');
  assert.match(nodes.map(node => node.text || '').join(''), /保存结果尚未确认/);
  assert.equal(retry.attrs.disabled, false);
  delete h.overrides.save; await h.page[retry.attrs.bindtap]();
  assert.deepEqual(h.callsFor('save')[1].args, original.args);
  assert.equal(h.page.data.uncertain, false); assert.equal(h.page._pending, null);
});

test('全额退款后的原收款节点仍有财务引用，不因净已收为零而允许删除', async () => {
  const h = harness(); h.state.stages[0].collectedCents = 0; h.state.stages[0].grossCents = 3000;
  h.state.stages[0].refundedCents = 3000; await h.open(); h.edit();
  assert.equal(h.page.data.summary.rows[0].removable, false);
  h.page.removeRow(tap({ row: '900719925474099991' }));
  assert.equal(h.page.data.form.rows.length, 2); assert.equal(h.page.data.form.rows[0].stageId, '900719925474099991');
});

test('明确拒绝保留可修正草稿；版本冲突载入最新后才可继续', async () => {
  const h = harness({ api: { save: async () => { throw { code: 400, msg: '此节点已有到账登记，不能删除' }; } } }); await h.open(); h.edit();
  await h.page.submit(); assert.equal(h.page.data.uncertain, false); assert.equal(h.page.data.dirty, true); assert.match(h.page.data.error, /到账登记/);
  h.overrides.save = async () => { throw { code: 1099000001, msg: '版本已变化' }; }; await h.page.submit();
  assert.equal(h.page.data.conflict, true); h.page.input(event('total', '200')); assert.equal(h.page.data.form.total, '100.00');
  assert.match(h.page.data.error, /合同/);
  h.state.contract.revision = 4; await h.page.reloadLatest();
  assert.equal(h.page.data.conflict, false); assert.equal(h.page.data.context.revision, 4);
  assert.equal(h.page.data.dirty, true); assert.equal(h.page.data.form.reason, '已与客户确认新付款安排');
  assert.equal(h.callsFor('save').length, 2);
  delete h.overrides.save; await h.page.submit();
  assert.equal(h.callsFor('save')[2].args[1].revision, 4);
});

test('写开始前挂起的同会话GET不能覆盖已保存结果或重置新版本', async () => {
  const h = harness(); await h.open(); const old = deferred(), stale = copy(h.state);
  h.overrides.get = () => old.promise; const reading = h.page.load(); h.edit();
  delete h.overrides.get; await h.page.submit(); assert.equal(h.page.data.context.revision, 4);
  old.resolve(stale); await reading; assert.equal(h.page.data.context.revision, 4);
  h.overrides.get = async () => stale; await h.page.load(); assert.equal(h.page.data.context.revision, 4);
});

test('同岗位刷新出现新版本保留草稿并要求重载，失去写权清除编辑状态', async () => {
  const h = harness(); await h.open(); h.edit(); h.page.input(event('label', '未保存的约定', '900719925474099991'));
  h.state.contract.revision = 4; await h.page.load();
  assert.equal(h.page.data.form.rows[0].label, '未保存的约定'); assert.equal(h.page.data.conflict, true);
  h.state.canEdit = false; await h.page.load();
  assert.equal(h.page.data.editing, false); assert.equal(h.page.data.dirty, false); assert.equal(h.page.data.form.rows[0].label, '备料款');
});

test('切岗后的迟到读取和写入不回填客户信息或触发另一身份刷新', async () => {
  const h = harness(), waiting = deferred(); await h.open(); h.edit();
  h.overrides.save = () => waiting.promise; const saving = h.page.submit(); h.switchSession({ orgId: '10' });
  const next = deferred(); h.overrides.get = () => next.promise; const opening = h.open();
  assert.equal(h.page.data.customerName, ''); assert.equal(h.page.data.form, null);
  waiting.resolve({ contractId: '91' }); await saving; assert.equal(h.callsFor('get').length, 2); assert.equal(h.toasts.length, 0);
  h.switchSession({ orgId: '11' }); next.resolve(copy(h.state)); await opening;
  assert.equal(h.page.data.customerName, ''); assert.equal(h.page.data.ready, false);
});

test('退出登录、领域撤权和合同不可读会清理草稿、历史及待确认命令', async () => {
  for (const code of [401, 403, 404, 1110000000, 1110000001, 1113000004]) {
    const h = harness(); await h.open(); h.edit(); await h.page.toggleHistory();
    h.overrides.get = async () => { throw { code, msg: '当前合同不可读' }; }; await h.page.load();
    assert.equal(h.page.data.customerName, ''); assert.equal(h.page.data.form, null); assert.equal(h.page.data.history.length, 0); assert.equal(h.page._pending, null);
  }
  const h = harness(); await h.open(); h.edit(); h.logout(); await h.open(); assert.equal(h.page.data.context, null); assert.equal(h.page.data.form, null);
});

test('变更记录只读，离开后的历史响应失效，返回会重载而不留下永久加载态', async () => {
  const h = harness(); await h.open(); await h.page.toggleHistory();
  assert.equal(h.page.data.history[0].rows[0].stageId, '900719925474099991');
  h.page.viewVersion(tap({ version: 1 })); assert.equal(h.page.data.selectedVersion.rows[0].label, '原约定');
  assert.equal(h.nodes().some(n => n.tag === 'input'), false);
  const delayed = deferred(); h.overrides.versions = () => delayed.promise; const reading = h.page.loadHistory(); h.page.onHide();
  delayed.resolve([]); await reading; assert.equal(h.page.data.historyLoading, false);
  delete h.overrides.versions; await h.open(); await tick(); assert.equal(h.page.data.history.length, 1); assert.equal(h.page.data.historyLoading, false);
  h.overrides.versions = async () => { throw { code: 403, msg: '权限已撤销' }; }; await h.page.loadHistory();
  assert.equal(h.page.data.context, null); assert.equal(h.page.data.selectedVersion, null);
});

test('原基础/封顶条件可保留或改新条件，新增节点不能选择旧专用条件，0元行不编造比例', async () => {
  const h = harness(); h.state.stages[0].trigger = 'LEGACY_BASE_DONE'; h.state.stages[0].stage = 'BASE_DONE';
  h.state.stages[1].trigger = 'LEGACY_TOPPING'; h.state.stages[1].stage = 'CAP_DONE';
  await h.open(); h.edit(); assert.equal(h.page.data.form.mode, 'AMOUNT');
  assert.equal(h.page.data.summary.rows[0].triggerLabel, '基础完工（原约定）');
  await h.page.submit(); assert.equal(h.callsFor('save')[0].args[1].stages[1].trigger, 'LEGACY_TOPPING');
  h.edit(); h.page.trigger({ currentTarget: { dataset: { row: '900719925474099991' } }, detail: { value: '2' } });
  h.page.input(event('nodeIndex', '3', '900719925474099991')); h.page.addRow();
  assert.equal(h.page.data.summary.rows.at(-1).triggerChoices.length, 4);
  h.state.stages[1].amountCents = 0; await h.page.load({ replace: true }); h.edit();
  assert.equal(h.page.data.form.rows[1].amount, '0.00'); assert.equal(h.page.data.form.rows[1].ratio, ''); assert.equal(h.page.data.summary.valid, false);
  assert.ok(h.nodes().some(n => n.text?.includes('原计划未约定此期金额')));
});

test('付款计划API使用合同专用详情、历史和更新路径及原幂等键', async () => {
  const calls = [], file = path.join(root, 'miniprogram/pages/workflow/payment-plan/api.js'), module = { exports: {} };
  const http = { get: async (...args) => { calls.push(['get', ...args]); return []; }, post: async (...args) => { calls.push(['post', ...args]); return {}; } };
  const sales = Object.fromEntries(['contracts', 'requirements', 'quotes'].map(name => [name, { list: async id => { calls.push([name, id]); return []; } }]));
  sales.contracts.create = async (...args) => calls.push(['create', ...args]);
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, require: name => name.endsWith('/http') ? http : sales });
  const api = module.exports; await api.get('91'); await api.versions('91'); await api.save('91', { revision: 3 }, 'original-key');
  await api.create({ paymentStages: [] }, 'create-key'); await api.prepare('42');
  assert.deepEqual(copy(calls.slice(0, 3)), [['get', '/franchise/sales/contracts/91/payment-plan'], ['get', '/franchise/sales/contracts/91/payment-plan/versions'], ['post', '/franchise/sales/contracts/91/payment-plan', { revision: 3 }, { 'Idempotency-Key': 'original-key' }]]);
  assert.deepEqual(copy(calls.slice(-4)), [['contracts', '42'], ['requirements', '42'], ['quotes', '42'], ['get', '/franchise/sales/customers/42/payment-plan-draft']]);
  sales.requirements.list = async () => null; await assert.rejects(api.prepare('42'), /不完整/);
});

function financeHarness() {
  const navigations = [], requests = [], dir = path.join(root, 'miniprogram/pages/admin/finance-desk');
  const http = { get: async url => { requests.push(url); return url.endsWith('/financial-stages') ? [
    { id: '900719925474099991', contract_id: '91', stage: 'STAGE_900719925474099991', label: '主体结构验收款', customer_name: '本店客户', amount_cents: 10000, collected_cents: 5000 }
  ] : url.endsWith('/collection-declarations') ? [{ id: '51', stage_id: '900719925474099991', contract_id: '91', stage: 'STAGE_900719925474099991', customer_name: '本店客户', amount_cents: 5000 }] : []; },
  requestGuard: () => () => true, sessionGuard: () => () => true, post: async (...args) => { requests.push(args); } };
  const auth = { currentApiPost: () => ({ roleCode: 'finance', orgType: 'store' }) }, api = { receipts: async () => [], idemKey: () => 'key' };
  const page = { data: { journeyEnabled: true, view: 'flows', financialStages: [], workbenchBooks: [], collectionDeclarations: [], reimbursementRows: [] }, options: {},
    setData(patch) { for (const [key, value] of Object.entries(patch)) { const bits = key.split('.'); let out = this.data; for (const bit of bits.slice(0, -1)) out = out[bit] || (out[bit] = {}); out[bits.at(-1)] = copy(value); } }, loadPlatformFinance() {}, refresh() {}, syncPlatformTasks() {}, loadDesignFees() {}, paySourceRow() {} };
  for (const name of ['workbench', 'journey']) {
    const file = path.join(dir, name + '.js'), real = createRequire(file), module = { exports: {} };
    vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, console, wx: { showToast() {}, pageScrollTo() {} }, require: n => n.endsWith('/api/http') ? http : n.endsWith('/api/auth') ? auth : n.endsWith('/account') ? { localDate: () => '2026-11-25' } : n.endsWith('/page-navigation') ? { open: url => navigations.push(url) } : real(n) });
    module.exports(page, api);
  }
  return { page, navigations, requests };
}

test('财务真实入口打开同一个计划页，不创建固定三期表单；收款和申报显示服务端节点名称', async () => {
  const h = financeHarness(); await h.page.loadWorkbench();
  assert.equal(h.page.data.financialStages[0].stageLabel, '主体结构验收款');
  assert.match(h.page.data.financialStages[0].label, /主体结构验收款/); assert.match(h.page.data.journeyDeclarations[0].name, /主体结构验收款/);
  const count = h.requests.length; h.page.openContractChange(tap({ id: '91' }));
  assert.deepEqual(h.navigations, ['/pages/workflow/payment-plan/index?contractId=91']); assert.equal(h.page.data.wbForm, undefined); assert.equal(h.page.__entryOrigin, undefined);
  h.page.openContractChange(tap({ id: '92' })); assert.equal(h.navigations.length, 1); assert.match(h.page.data.wbError, /刷新/);
  h.page.data.wbForm = { type: 'contractchange', name: '旧入口', contractId: '91' }; await h.page.submitWorkbench();
  assert.equal(h.requests.length, count); assert.equal(h.navigations.length, 2);
  h.page.collectJourneyStage(tap({ id: '900719925474099991' })); assert.equal(h.page.data.wbForm.stageLabel, '主体结构验收款');
});

test('原合同页新建与已有计划入口均指向动态页，保留原需求加载与业务权限校验', () => {
  let definition; const nav = [], file = path.join(root, 'miniprogram/pages/workflow/index.js');
  const mocks = { '../../utils/organization': { roles: {} }, '../../utils/view-container': { routeValue: x => x, fail() {} },
    '../../utils/platform-crm': { can: post => post.roleCode === 'sales' }, '../../api/http': { token: () => 'token' }, './views': { titles: {} },
    '../../utils/page-navigation': { open: url => nav.push(url) } };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { Page: p => definition = p, require: name => { if (!(name in mocks)) throw Error(name); return mocks[name]; }, console, wx: {} });
  const page = { ...definition, id: '42', __post: { roleCode: 'sales' }, data: { requirementsStatus: 'ready', salesContracts: [{ id: '91' }] }, setData(patch) { Object.assign(this.data, patch); } };
  page.openContractForm(); page.openPaymentPlan(tap({ id: '91' })); page.openPaymentPlan(tap({ id: '92' }));
  assert.deepEqual(nav, ['/pages/workflow/payment-plan/index?customerId=42&mode=sign', '/pages/workflow/payment-plan/index?contractId=91']);
  page.data.requirementsStatus = 'loading'; page.platformSubmitContract(); assert.equal(nav.length, 2);
  page.data.requirementsStatus = 'ready'; page.__post.roleCode = 'owner'; page.openContractForm(); assert.equal(nav.length, 2);
});

test('业务员返回空地图权限时仍可保存客户草案，说明必填且不创建合同', async () => {
  const h = harness({ role: 'sales', permissions: [], route: { customerId: '42', draft: '1' } }); await h.open();
  assert.deepEqual(h.calls.map(c => c.name), ['draft', 'workflow']); assert.equal(h.page.data.drafting, true);
  assert.equal(h.page.data.creating, false); assert.equal(h.page.data.form.total, '');
  assert.equal(h.nodes().some(n => n.attrs?.['data-key'] === 'signedDate'), false);
  assert.equal(h.nodes().some(n => n.attrs?.bindtap === 'toggleHistory'), false);
  h.page.input(event('total', '100.01')); h.page.input(event('amount', '100.01', 'new-1')); await h.page.submit();
  assert.equal(h.callsFor('saveDraft').length, 0); assert.match(h.page.data.error, /草案说明/);
  h.page.input(event('reason', '按客户协商记录')); await h.page.submit();
  const saved = h.callsFor('saveDraft')[0]; assert.equal(saved.args[0], '42');
  assert.equal(saved.args[1].revision, 0); assert.equal(saved.args[1].totalCents, 10001);
  assert.equal(h.callsFor('create').length, 0); assert.equal(h.callsFor('save').length, 0);
  assert.equal(h.page.data.context.revision, 1); assert.equal(h.page.data.dirty, false); assert.equal(h.page.contractId, '');
});

test('草案保存未知结果锁定原说明与幂等键，低版本和写前迟到读取不能回退结果', async () => {
  const h = harness({ role: 'sales', route: { customerId: '42', draft: '1' } }); await h.open();
  h.page.input(event('total', '100')); h.page.input(event('amount', '100', 'new-1')); h.page.input(event('reason', '初次沟通约定'));
  const read = deferred(); h.overrides.draft = () => read.promise; const loading = h.page.load();
  h.overrides.saveDraft = async () => { throw { code: -1, msg: 'timeout' }; };
  await h.page.submit(); assert.equal(h.page.data.uncertain, true);
  h.page.input(event('reason', '不能覆盖原请求')); await h.page.submit(); assert.equal(h.callsFor('saveDraft').length, 1);
  delete h.overrides.saveDraft; await h.page.runPending();
  assert.deepEqual(h.callsFor('saveDraft')[0].args, h.callsFor('saveDraft')[1].args);
  assert.equal(h.page.data.context.revision, 1); assert.equal(h.page.data.form.reason, '初次沟通约定');
  read.resolve({ customerId: '42', revision: 0, totalCents: null, stages: [], note: '' }); await loading;
  assert.equal(h.page.data.context.revision, 1); assert.equal(h.page.data.form.total, '100.00');
  await h.page.load(); assert.equal(h.page.data.context.revision, 1);
});

test('草案版本冲突保留填写，撤权/切岗清空；财务和总部不能创建客户草案', async () => {
  const h = harness({ role: 'sales', route: { customerId: '42', draft: '1' } }); await h.open();
  h.page.input(event('total', '100')); h.page.input(event('amount', '100', 'new-1')); h.page.input(event('reason', '待保存说明'));
  h.overrides.saveDraft = async () => { throw { code: 1099000001, msg: '草案已有更新' }; };
  await h.page.submit(); assert.equal(h.page.data.conflict, true); assert.equal(h.page.data.form.reason, '待保存说明');
  await h.page.submit(); assert.equal(h.callsFor('saveDraft').length, 1);
  h.overrides.draft = async () => { throw { code: 1110000000, msg: '客户已转交' }; };
  await h.page.load(); assert.equal(h.page.data.context, null); assert.equal(h.page.data.form, null);
  for (const role of ['finance', 'hq-admin']) {
    const denied = harness({ role, route: { customerId: '42', draft: '1' } }); await denied.open();
    assert.equal(denied.calls.length, 0); assert.equal(denied.page.data.ready, false);
  }
  const stale = deferred(), switched = harness({ role: 'sales', route: { customerId: '42', draft: '1' }, api: { draft: () => stale.promise } });
  const old = switched.open(); switched.switchSession({ orgId: '10', roleCode: 'finance' }); await switched.open();
  stale.resolve({ customerId: '42', revision: 0, stages: [], totalCents: null, note: '' }); await old;
  assert.equal(switched.page.data.context, null); assert.equal(switched.page.data.form, null);
});

test('新建合同优先带入已保存客户草案，保留草案本身并仍需显式创建合同', async () => {
  const h = harness({ role: 'sales', create: true, api: { prepare: async () => ({ contracts: [], requirements: [], quotes: [{ totalCents: 9999 }], draft: {
    customerId: '42', revision: 3, totalCents: 20000, note: '委托沟通', stages: [
      { label: '开工前材料款', amountCents: 20000, ratioBps: 10000, trigger: 'BEFORE_START', sequence: 1 }
    ]
  } }) } });
  await h.open(); assert.equal(h.page.data.form.total, '200.00'); assert.equal(h.page.data.form.rows[0].label, '开工前材料款');
  assert.equal(h.page.data.draftSource, 3); assert.equal(h.callsFor('create').length, 0);
  await h.page.submit(); assert.equal(h.callsFor('create')[0].args[0].paymentStages[0].stageId, null);
  assert.equal(h.callsFor('create')[0].args[0].totalCents, 20000); assert.equal(h.callsFor('saveDraft').length, 0);
});

test('草案API使用独立GET/PUT与原幂等键，不发送合同命令', async () => {
  const calls = [], file = path.join(root, 'miniprogram/pages/workflow/payment-plan/api.js'), module = { exports: {} };
  const http = Object.fromEntries(['get', 'put', 'post'].map(method => [method, async (...args) => { calls.push([method, ...copy(args)]); return {}; }]));
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { module, require: name => name.endsWith('/http') ? http : {} });
  await module.exports.draft('900719925474099999'); await module.exports.saveDraft('900719925474099999', { revision: 2, note: '约定' }, 'draft-same-key');
  assert.deepEqual(calls, [['get', '/franchise/sales/customers/900719925474099999/payment-plan-draft'], ['put', '/franchise/sales/customers/900719925474099999/payment-plan-draft', { revision: 2, note: '约定' }, { 'Idempotency-Key': 'draft-same-key' }]]);
});

const signingRoute = { mode: 'sign', customerId: '42' };

function quoteAndDraft() {
  const quote = { id: '81', customerId: '42', customerName: '本店客户', totalCents: '120000000', priceVersion: '客户报价 B' };
  const draft = { customerId: '42', revision: 3, totalCents: 120000000, note: '付款约定', stages:
    ['ON_SIGN', 'ON_START', 'ON_TOPPING', 'ON_FINISH'].map((trigger, i) => ({
      trigger, sequence: i + 1, label: ['合同签约', '工程开工', '主体封顶', '整房交付'][i],
      amountCents: [24000000, 12000000, 48000000, 36000000][i], ratioBps: [2000, 1000, 4000, 3000][i]
    })) };
  const source = { contracts: [], requirements: [{ id: '31' }], quotes: [{ ...quote, id: '82', priceVersion: '客户报价 A' }, quote], draft };
  const h = harness({ role: 'sales', route: { ...signingRoute, quoteId: '81' }, api: {
    prepare: async () => source,
    create: async body => {
      h.state.contract = { ...h.state.contract, totalCents: body.totalCents, revision: 1 };
      h.state.stages = body.paymentStages.map((row, i) => ({ ...row, stageId: String(100 + i), sequence: i + 1,
        amountCents: row.amountCents ?? model.ratioAmount(body.totalCents, row.ratioBps) }));
      return { contractId: '91', revision: 1, confirmedRevision: 1, status: 'WAIT_SIGN' };
    }
  } });
  const choose = plan => h.page.choosePlan(tap({ plan }));
  const text = () => h.nodes().map(n => n.text || '').join('');
  return { h, p: h.page, source, quote, draft, choose, text };
}

test('用这份报价先核对同额草案，沿用四期并保存重进，不重建、不改草案', async () => {
  const { h, p, draft, choose, text } = quoteAndDraft(), before = copy(draft);
  await h.open();
  assert.equal(p.data.form.rows.length, 4, '四期草案不能初始化为三期');
  assert.match(text(), /客户报价 B/); assert.doesNotMatch(text(), /客户报价 A/);
  assert.match(text(), /付款草案 V3/); assert.match(text(), /工程开工/);
  assert.match(text(), /沿用草案分期/); assert.match(text(), /使用默认三期/);
  await p.nextStep(); await p.submit(); await p.submitSignature();
  assert.equal(h.callsFor('create').length, 0); assert.equal(h.callsFor('sign').length, 0);
  choose('draft'); p.onHide(); await h.open();
  assert.equal(p.data.draftSource, 3); assert.equal(p.data.form.reason, '');
  assert.equal(p.data.panel, 'payment'); assert.equal(p.data.dirty, false);
  assert.deepEqual(p.data.summary.rows.map(r => r.amountCents), draft.stages.map(r => r.amountCents));
  await p.nextStep();
  const body = h.callsFor('create')[0].args[0];
  assert.deepEqual([body.customerId, body.requirementId, body.totalCents], ['42', '31', 120000000]);
  assert.deepEqual(body.paymentStages.map(r => [r.stageId, r.trigger, r.ratioBps]),
    draft.stages.map(r => [null, r.trigger, r.ratioBps]));
  assert.equal(body.paymentStages[3].afterDelivery, true);
  assert.equal(p.data.panel, 'signature'); assert.equal(p.contractId, '91');
  p.onHide(); await h.open(); await p.nextStep();
  assert.equal(p.data.context.contractId, '91');
  assert.deepEqual(p.data.summary.rows.map(r => r.amountCents), draft.stages.map(r => r.amountCents));
  assert.equal(h.callsFor('create').length, 1); assert.equal(h.callsFor('save').length, 0);
  assert.equal(h.callsFor('saveDraft').length, 0); assert.deepEqual(draft, before);
});

test('用这份报价尚未选择时回页展示新版本，已选择后不静默替换或复用过期草案', async () => {
  const { h, p, draft, choose, text } = quoteAndDraft();
  await h.open(); p.onHide(); draft.revision++; await h.open();
  assert.match(text(), /付款草案 V4/); choose('draft');
  p.onHide(); draft.revision++; await h.open();
  assert.equal(p.data.conflict, true); assert.equal(p.data.draftSource, 4);
  await p.nextStep(); assert.equal(h.callsFor('create').length, 0);
  await p.reloadLatest(); assert.match(text(), /付款草案 V5/);
  choose('standard'); p.onHide(); await h.open();
  assert.equal(p.data.draftSource, 0); assert.equal(p.data.form.rows.length, 3);
});

test('核对只列实际变化的来源，同一提示能列出多个变化，不泄露其他客户报价', async () => {
  for (const kind of ['quote', 'version', 'draft', 'removed', 'added', 'contract', 'requirement', 'all', 'other']) {
    const { h, p, draft, source, quote, choose, text } = quoteAndDraft();
    if (kind === 'added') source.draft = null;
    await h.open(); choose('draft');
    if (kind === 'quote' || kind === 'all') quote.totalCents = 130000000;
    if (kind === 'version') quote.budgetVersion = 2;
    if (kind === 'draft' || kind === 'all') draft.revision++;
    if (kind === 'removed') source.draft = null;
    if (kind === 'added') source.draft = draft;
    if (kind === 'contract' || kind === 'all') source.contracts = [h.state];
    if (kind === 'requirement') source.requirements[0].id = '32';
    if (kind === 'other') Object.assign(quote, { customerId: '43', totalCents: 45678900 });
    await p.nextStep();
    assert.equal(p.data.conflict, true, kind); assert.equal(h.callsFor('create').length, 0);
    assert.equal(h.nodes().filter(n => n.attrs?.bindtap === 'reloadLatest').length, 1);
    const message = p.data.error;
    assert.ok(text().includes(message));
    assert.equal(message.includes('报价'), ['quote', 'version', 'all', 'other'].includes(kind), kind);
    assert.equal(message.includes('付款草案'), ['draft', 'removed', 'added', 'all'].includes(kind), kind);
    assert.equal(message.includes('合同'), ['contract', 'all'].includes(kind), kind);
    if (kind === 'quote') assert.match(message, /1200000\.00.*1300000\.00/);
    if (kind === 'draft') assert.match(message, /V3.*V4/);
    if (kind === 'requirement') assert.match(message, /建房需求/);
    if (kind === 'other') assert.doesNotMatch(message, /456789/);
  }
});

test('草案更新后保留已填节点、日期、原件，带入另一节点的新值，再次确认才创建并能重进', async () => {
  const { h, p, draft, choose, text } = quoteAndDraft();
  await h.open(); choose('draft'); attachSignature(h);
  p.input(event('label', '开工确认款', 'draft-1')); p.input(event('dueDate', '2027-01-10', 'draft-1'));
  draft.revision++; draft.stages[2].label = '最新封顶款';
  p.onHide(); await h.open(); assert.match(p.data.error, /付款草案.*V3.*V4/);
  await p.reloadLatest();
  assert.equal(p.data.conflict, false); assert.equal(p.data.planChoice, null); assert.equal(p.data.dirty, true);
  assert.equal(p.data.draftSource, 4); assert.match(text(), /已保留.*分期.*签约日期/); assert.equal(h.modal, undefined);
  assert.deepEqual(p.data.form.rows.map(r => r.label), ['合同签约', '开工确认款', '最新封顶款', '整房交付']);
  assert.equal(p.data.form.rows[1].dueDate, '2027-01-10');
  assert.equal(p.data.signatureDate, '2026-11-20'); assert.equal(p.data.signatureAsset, '900719925474099999');
  assert.equal(h.callsFor('create').length, 0); assert.equal(h.callsFor('sign').length, 0);
  await p.nextStep(); p.onHide(); await h.open();
  assert.equal(h.callsFor('create').length, 1); assert.equal(h.callsFor('saveDraft').length, 0);
  assert.equal(p.data.form.rows[1].label, '开工确认款'); assert.equal(p.data.form.rows[2].label, '最新封顶款');
  assert.equal(p.data.form.rows[1].dueDate, '2027-01-10'); assert.equal(p.data.form.rows.length, 4);
});

test('新报价总额优先，比例随新总额重算，按金额保留填写但差额未补齐不能保存', async () => {
  for (const mode of ['RATIO', 'AMOUNT']) {
    const { h, p, quote, choose, text } = quoteAndDraft();
    await h.open(); choose('draft'); p.chooseMode(tap({ mode }));
    p.input(event('label', '签约首款', 'draft-0')); attachSignature(h);
    quote.totalCents = 130000000; await p.submitSignature(); await p.reloadLatest();
    assert.equal(p.data.form.total, '1300000.00'); assert.equal(p.data.form.mode, mode);
    assert.equal(p.data.form.rows[0].label, '签约首款'); assert.equal(p.data.form.rows.length, 4);
    assert.equal(p.data.signatureDate, '2026-11-20'); assert.equal(p.data.signatureAsset, '');
    assert.equal(p.data.draftSource, 0); assert.match(text(), /原件/);
    assert.equal(h.callsFor('create').length, 0); assert.equal(h.callsFor('sign').length, 0);
    if (mode === 'RATIO') {
      assert.equal(p.data.summary.rows[0].amountCents, 26000000); assert.match(text(), /重算/);
    } else {
      assert.equal(p.data.form.rows[0].amount, '240000.00'); assert.equal(p.data.summary.valid, false);
      await p.nextStep(); assert.equal(h.callsFor('create').length, 0); assert.match(p.data.error, /合计|之和/);
    }
  }
});

test('只填签约资料时更新报价也要保留日期，金额变更不得沿用旧原件；等值类型变化不误报', async () => {
  const { h, p, source, quote, choose } = quoteAndDraft();
  await h.open(); choose('draft'); attachSignature(h);
  source.requirements[0].id = 31; quote.totalCents = 120000000; quote.customerId = 42;
  await p.load(); assert.equal(p.data.conflict, false);
  quote.totalCents = 140000000; await p.submitSignature();
  assert.equal(p.data.conflict, true); await p.reloadLatest();
  assert.equal(p.data.signatureDate, '2026-11-20'); assert.equal(p.data.signatureAsset, '');
  assert.equal(p.data.form.total, '1400000.00'); assert.equal(p.data.form.rows.length, 4);
  assert.equal(h.callsFor('sign').length, 0); assert.equal(h.callsFor('create').length, 0);
});

test('草案改为按金额时不能静默丢弃本页比例，取消或切岗后旧确认不能生效', async () => {
  const { h, p, draft, choose } = quoteAndDraft();
  await h.open(); choose('draft'); p.input(event('ratio', '25', 'draft-0'));
  draft.revision++; draft.stages.forEach(r => { delete r.ratioBps; });
  await p.load(); const reloading = p.reloadLatest(); await tick();
  assert.match(h.modal.content, /分期方式|比例/);
  h.switchSession({ roleCode: 'finance' }); await h.open(); h.modal.success({ confirm: true }); await reloading;
  assert.equal(p.data.form, null); assert.equal(p.data.ready, false); assert.equal(h.callsFor('create').length, 0);
});

test('合同与草案重载按节点保留非冲突输入，服务端调整同一项须确认，取消或读取失败不丢输入', async () => {
  const h = harness({ role: 'sales', route: { ...signingRoute, contractId: '91' } }), p = h.page;
  await h.open(); attachSignature(h);
  p.input(event('label', '我的尾款', p.data.form.rows[1].key)); p.input(event('reason', '交付日确认'));
  h.state.contract.revision++; h.state.stages[1].label = '最新尾款';
  await p.load(); assert.match(p.data.error, /合同/);
  const loading = p.reloadLatest(); await tick();
  assert.match(h.modal.content, /名称/); h.modal.success({ confirm: false }); await loading;
  assert.equal(p.data.conflict, true); assert.equal(p.data.form.rows[1].label, '我的尾款');
  const retry = p.reloadLatest(); await tick(); h.modal.success({ confirm: true }); await retry;
  assert.equal(p.data.conflict, false); assert.equal(p.data.form.rows[1].label, '最新尾款');
  assert.equal(p.data.form.reason, '交付日确认'); assert.equal(p.data.signatureAsset, '900719925474099999');
  assert.equal(h.callsFor('save').length, 0); assert.equal(h.callsFor('sign').length, 0);
  const d = harness({ role: 'sales', route: { customerId: '42', draft: '1' } });
  d.draftState = quoteAndDraft().draft; await d.open(); d.page.input(event('reason', '保留草案说明'));
  d.draftState.revision++; d.draftState.stages[0].label = '签约新约定';
  await d.page.load(); assert.match(d.page.data.error, /付款草案.*V3.*V4/);
  d.overrides.draft = async () => { throw { code: -1, msg: '连接失败' }; };
  await d.page.reloadLatest(); assert.equal(d.page.data.conflict, true);
  assert.equal(d.page.data.form.reason, '保留草案说明');
  delete d.overrides.draft; await d.page.reloadLatest();
  assert.equal(d.page.data.form.rows[0].label, '签约新约定'); assert.equal(d.page.data.form.reason, '保留草案说明');
  assert.equal(d.page.data.conflict, false); assert.equal(d.callsFor('saveDraft').length, 0);
  await d.page.submit(); assert.equal(d.callsFor('saveDraft')[0].args[1].revision, 4);
});

test('别处新建合同只在明确确认后切换，旧的签约日期和原件不能跨合同复用', async () => {
  for (const fromQuote of [true, false]) {
    const { h, p, choose, source } = fromQuote ? quoteAndDraft() : (() => {
      const source = { contracts: [], quotes: [], requirements: [] };
      const h = harness({ role: 'sales', route: signingRoute, api: { prepare: async () => source } });
      return { h, p: h.page, choose: () => fillNewPlan(h), source };
    })();
    await h.open(); choose('draft'); attachSignature(h);
    p._acceptedOriginal = { ...p.originalTarget(), assetId: p.data.signatureAsset };
    source.contracts = [h.state]; await p.nextStep();
    assert.equal(h.callsFor('create').length, 0); assert.match(p.data.error, /合同/);
    p.reloadLatest(); assert.match(h.modal.content, /原件/); h.modal.success({ confirm: true }); await tick();
    assert.equal(p.contractId, '91'); assert.equal(p.data.signatureAsset, ''); assert.equal(p.data.signatureDate, '');
    assert.equal(p._acceptedOriginal, null); assert.equal(p.data.signatureDirty, false); assert.equal(p.data.dirty, false);
    await p.submitSignature(); assert.equal(h.callsFor('sign').length, 0);
  }
});

test('从客户直接签约也核对正式报价，查看分期不丢变更提示，重载后使用新总额', async () => {
  const workflow = await quoteWorkflow();
  const h = harness({ role: 'sales', route: signingRoute, api: { workflow: async () => workflow } }), p = h.page;
  await h.open(); assert.equal(p.data.form.total, '1200000.00');
  workflow.steps[0].fields.amountCents = '130000000';
  p.onHide(); await h.open(); assert.equal(p.data.form.total, '1300000.00');
  p.input(event('label', '新首款', 'new-1')); attachSignature(h);
  workflow.steps[0].fields.amountCents = '140000000'; await p.submitSignature();
  assert.equal(h.callsFor('create').length, 0); assert.match(p.data.error, /正式报价.*1300000.*1400000/);
  p.openStage(tap({ stage: 1 })); assert.match(p.data.error, /正式报价/);
  await p.reloadLatest();
  assert.equal(p.data.form.total, '1400000.00'); assert.equal(p.data.form.rows[0].label, '新首款');
  assert.equal(p.data.signatureAsset, ''); assert.equal(p.data.signatureDate, '2026-11-20');
});

test('本次已创建合同后签约遇到冲突，待签合同和分期匹配时保留原件及日期，不重复建单', async () => {
  const { h, p, choose } = quoteAndDraft(); await h.open(); choose('draft'); attachSignature(h);
  p._acceptedOriginal = { ...p.originalTarget(), assetId: p.data.signatureAsset };
  h.overrides.sign = async () => { throw { code: 409, msg: '版本已变化' }; };
  await p.submitSignature(); assert.equal(p.data.conflict, true); assert.equal(p.contractId, '91');
  await p.reloadLatest(); assert.equal(p.data.conflict, false); assert.equal(p.data.signatureDate, '2026-11-20');
  assert.equal(p.data.signatureAsset, '900719925474099999'); assert.ok(p.isOriginalTarget(p._acceptedOriginal));
  assert.equal(h.callsFor('create').length, 1); assert.equal(h.callsFor('sign').length, 1);
});

test('本次创建后合同被改价，重新读取不自动沿用变更前的签约原件', async () => {
  const { h, p, choose } = quoteAndDraft(); await h.open(); choose('draft'); attachSignature(h);
  h.overrides.sign = async () => {
    h.state.contract.totalCents = 130000000; h.state.contract.revision++;
    h.state.stages.forEach(row => { row.amountCents = 13000 * row.ratioBps; });
    throw { code: 409, msg: '合同版本变化' };
  };
  await p.submitSignature(); assert.equal(p.data.conflict, true); await p.reloadLatest();
  assert.equal(p.data.form.total, '1300000.00'); assert.equal(p.data.signatureAsset, '');
  assert.equal(h.callsFor('sign').length, 1);
});

test('取消选原件回页，普通刷新途中填入的签约日期不被迟到的合同覆盖', async () => {
  const h = harness({ role: 'sales', route: { ...signingRoute, contractId: '91' } }), p = h.page;
  await h.open(); p.chooseOriginal(tap({ source: 'file' })); p.onHide(); h.selectedFile.fail({ errMsg: 'cancel' });
  const read = deferred(); h.overrides.get = () => read.promise; const loading = h.open();
  p.setSignatureDate({ detail: { value: '2026-11-20' } }); assert.equal(p.data.signatureDirty, true);
  read.resolve(copy(h.state)); await loading;
  assert.equal(p.data.signatureDate, '2026-11-20'); assert.equal(p.data.signatureDirty, true);
});

test('同一合同换了原件，保留本次签约日期并展示最新原件，已放弃的调整不再要求填写原因', async () => {
  const h = harness({ role: 'sales', route: { ...signingRoute, contractId: '91' } }), p = h.page;
  h.state.contract.assetId = '301'; await h.open();
  p.setSignatureDate({ detail: { value: '2026-11-20' } });
  p.input(event('label', '第一笔', p.data.form.rows[0].key));
  h.state.contract.revision++; h.state.contract.assetId = '302'; h.state.stages[0].label = '新备料款';
  await p.load(); const loading = p.reloadLatest(); await tick();
  assert.match(h.modal.content, /第1期节点名称/); h.modal.success({ confirm: true }); await loading;
  assert.equal(p.data.form.rows[0].label, '新备料款'); assert.equal(p.data.dirty, false);
  assert.equal(p.data.signatureAsset, '302'); assert.equal(p.data.signatureDate, '2026-11-20');
  await p.nextStep(); assert.equal(p.data.panel, 'signature'); assert.equal(h.callsFor('save').length, 0);
});

test('原有待签合同总额变化，重载和再次回页都不能把旧原件自动填回来', async () => {
  const h = harness({ role: 'sales', route: { ...signingRoute, contractId: '91' } }), p = h.page;
  h.state.contract.assetId = '301'; await h.open();
  p.input(event('reason', '客户确认调整付款计划'));
  h.state.contract.revision++; h.state.contract.totalCents = 12000; h.state.stages[1].amountCents = 6000;
  await p.load(); await p.reloadLatest();
  assert.match(p.data.reloadNotice, /重新选择合同原件/);
  assert.equal(p.data.signatureAsset, ''); assert.equal(p.data.form.reason, '客户确认调整付款计划');
  p.onHide(); await h.open(); assert.equal(p.data.signatureAsset, '');
  assert.equal(h.callsFor('sign').length, 0);
});

test('草案移除时仅保留本页已填的分期，说明来源已失效且不写回草案', async () => {
  const { h, p, choose, source, text } = quoteAndDraft();
  await h.open(); choose('draft'); p.input(event('label', '已约定首款', 'draft-0'));
  source.draft = null; await p.nextStep(); await p.reloadLatest();
  assert.equal(p.data.form.rows[0].label, '已约定首款'); assert.equal(p.data.draftSource, 0);
  assert.match(text(), /原付款草案已不可用/); assert.equal(h.callsFor('saveDraft').length, 0);
  assert.equal(h.callsFor('create').length, 0);
});

test('用这份报价按金额沿用保留日期及交付条件，默认三期只能明确选用', async () => {
  for (const plan of ['draft', 'standard']) {
    const { h, p, draft, choose } = quoteAndDraft();
    draft.stages.forEach(row => { delete row.ratioBps; });
    Object.assign(draft.stages[1], { label: '约定日', trigger: 'DATE', dueDate: '2027-02-03', afterDelivery: true });
    await h.open(); choose(plan); await p.nextStep();
    const rows = h.callsFor('create')[0].args[0].paymentStages;
    if (plan === 'draft') {
      assert.deepEqual(rows.map(r => r.amountCents), draft.stages.map(r => r.amountCents));
      assert.deepEqual([rows[1].label, rows[1].trigger, rows[1].dueDate, rows[1].afterDelivery], ['约定日', 'DATE', '2027-02-03', true]);
    } else assert.deepEqual(rows.map(r => r.ratioBps), [3000, 4000, 3000]);
    assert.equal(p.data.panel, 'signature'); assert.equal(h.callsFor('saveDraft').length, 0);
  }
});

test('用这份报价遇到金额不符、客户不符或已有合同时不套用草案', async () => {
  const { h, p, quote, choose, text } = quoteAndDraft();
  quote.totalCents = 110000000; await h.open();
  assert.match(text(), /1100000\.00/); assert.match(text(), /1200000\.00/); assert.doesNotMatch(text(), /沿用草案分期/);
  choose('draft'); await p.nextStep(); assert.equal(h.callsFor('create').length, 0);
  choose('standard'); assert.equal(p.data.form.total, '1100000.00'); assert.equal(p.data.draftSource, 0);
  for (const key of ['draft', 'quote']) {
    const other = quoteAndDraft(); other[key].customerId = '43'; await other.h.open();
    assert.equal(other.p.data.ready, false); assert.doesNotMatch(other.text(), /沿用草案分期/);
    await other.p.nextStep(); assert.equal(other.h.callsFor('create').length, 0);
  }
  const active = quoteAndDraft(); active.source.contracts = [active.h.state]; await active.h.open();
  assert.equal(active.p.contractId, '91'); assert.equal(active.p.data.form.rows.length, 2);
  assert.doesNotMatch(active.text(), /沿用草案分期/); assert.equal(active.h.callsFor('create').length, 0);
});

test('用这份报价建单超时后冻结原请求，重试前发现草案更新或已有合同不重发不签约', async () => {
  for (const change of ['draft', 'contract', 'unchanged']) {
    const { h, p, draft, source, choose } = quoteAndDraft();
    await h.open(); choose('draft');
    const create = h.overrides.create;
    h.overrides.create = async () => { throw { code: -1 }; };
    if (change === 'draft') { attachSignature(h); await p.submitSignature(); }
    else await p.nextStep();
    assert.equal(p.data.uncertain, true);
    if (change === 'draft') draft.revision++;
    if (change === 'contract') source.contracts = [h.state];
    p.onHide(); await h.open();
    assert.ok(h.nodes().some(n => n.attrs?.bindtap === 'runPending'));
    h.overrides.create = create; await p.runPending();
    const creates = h.callsFor('create');
    if (change === 'unchanged') {
      assert.equal(creates.length, 2); assert.deepEqual(creates[0].args, creates[1].args);
      assert.equal(p.data.panel, 'signature');
    } else {
      assert.equal(creates.length, 1); assert.equal(h.callsFor('sign').length, 0);
      assert.equal(p.data.conflict, true); assert.equal(p.data.uncertain, false);
      if (change === 'contract') { await p.reloadLatest(); assert.equal(p.contractId, '91'); }
    }
  }
});

test('用这份报价核对中锁定编辑，切换身份或读取失败不写，多个合同可回去选择', async () => {
  const { h, p, choose, source } = quoteAndDraft();
  await h.open(); choose('draft');
  const check = deferred(); h.overrides.prepare = () => check.promise;
  const pending = p.nextStep(); await p.nextStep();
  const inputs = h.nodes().filter(n => n.tag === 'input');
  assert.ok(inputs.length && inputs.every(n => n.attrs.disabled));
  h.switchSession(); check.resolve(source); await pending;
  assert.equal(h.callsFor('create').length, 0);
  const retry = quoteAndDraft(); await retry.h.open(); retry.choose('draft');
  retry.h.overrides.prepare = async () => { throw { code: -1, msg: '读取失败' }; };
  await retry.p.nextStep(); assert.equal(retry.h.callsFor('create').length, 0);
  assert.equal(retry.p.editable(), true); assert.equal(retry.p.data.form.rows.length, 4);
  retry.h.overrides.prepare = async () => ({ ...retry.source, contracts: [retry.h.state, plan()] });
  await retry.p.load(); assert.ok(retry.h.nodes().some(n => n.attrs?.bindtap === 'chooseContract'));
  await retry.p.nextStep(); assert.equal(retry.h.callsFor('create').length, 0);
});

test('用这份报价在保存和直接签约前核对版本，变更后保留输入且零写入', async () => {
  for (const change of ['draft', 'quote', 'contract']) {
    const { h, p, draft, quote, source, choose } = quoteAndDraft();
    await h.open(); choose('draft');
    p.input(event('label', '签约首款', p.data.form.rows[0].key));
    if (change === 'draft') draft.revision++;
    if (change === 'quote') quote.totalCents = 130000000;
    if (change === 'contract') source.contracts = [h.state];
    if (change === 'quote') { attachSignature(h); await p.submitSignature(); }
    else await p.nextStep();
    assert.equal(p.data.conflict, true); assert.equal(p.data.form.rows[0].label, '签约首款');
    assert.equal(h.callsFor('create').length, 0); assert.equal(h.callsFor('sign').length, 0);
    assert.equal(h.callsFor('saveDraft').length, 0);
  }
});
const previewButton = h => h.nodes().find(node => node.attrs?.bindtap === 'previewOriginal');
const preview = h => {
  const button = previewButton(h);
  assert.ok(button);
  return h.page[button.attrs.bindtap]();
};
async function pickOriginal(h, source, path) {
  assert.ok(h.nodes().some(node => node.attrs?.bindtap === 'chooseOriginal' && node.attrs['data-source'] === source));
  h.page.chooseOriginal(tap({ source }));
  if (source === 'photo') return h.selectedPhoto.success({tempFiles:[{tempFilePath:path}]});
  return h.selectedFile.success({tempFiles:[{path, name:path.split('/').at(-1)}]});
}

test('07 只预览当前已验收的本机照片或 PDF，取消保留同一原件，替换成功后实际签约用新资产', async () => {
  const h = harness({ role: 'sales', route: { ...signingRoute, contractId: '91' }, api: { sign: async (id,body) => signed(body) } });
  const uploaded = deferred();
  h.upload = () => uploaded.promise;
  await h.open();
  assert.equal(previewButton(h), undefined);
  const selecting = pickOriginal(h,'photo','/temp/first.png');
  assert.equal(previewButton(h), undefined);
  uploaded.resolve({assetId:'201',fileName:'照片',mimeType:'image/png'});
  await selecting;
  await preview(h);
  assert.equal(h.previews.at(-1).value.urls[0],'/temp/first.png');
  h.page.chooseOriginal(tap({source:'file'}));
  h.selectedFile.fail({errMsg:'chooseMessageFile:fail cancel'});
  await preview(h);
  assert.equal(h.previews.at(-1).value.urls[0],'/temp/first.png');
  h.upload = async () => ({assetId:'202',fileName:'合同.pdf',mimeType:'application/pdf'});
  await pickOriginal(h,'file','/temp/second.pdf');
  await preview(h);
  assert.equal(h.previews.at(-1).value.filePath,'/temp/second.pdf');
  assert.equal(h.previews.at(-1).value.fileType,'pdf');
  assert.deepEqual(h.tickets,[]);
  h.page.setSignatureDate({detail:{value:'2026-11-20'}});
  await h.page.submitSignature();
  assert.equal(h.callsFor('sign')[0].args[1].assetId,'202');
  assert.deepEqual(h.navigations,[{handover:'42'}]);
});

test('07 预览挂起后切换面板或替换会废弃回调，新上传失败时不回到旧原件', async () => {
  const h = harness({ role: 'sales', route: { ...signingRoute, contractId: '91' } });
  h.upload = async () => ({assetId:'201',fileName:'照片',mimeType:'image/png'});
  await h.open();
  await pickOriginal(h,'photo','/temp/first.png');
  let access;
  h.access = value => access = value;
  const oldView = preview(h);
  h.page.switchPanel(tap({panel:'payment'}));
  h.page.switchPanel(tap({panel:'signature'}));
  access.success();
  await oldView;
  assert.deepEqual(h.previews,[]);
  const oldFile = preview(h);
  const replacement = deferred();
  h.upload = () => replacement.promise;
  const replacing = pickOriginal(h,'file','/temp/second.pdf');
  access.success();
  await oldFile;
  assert.deepEqual(h.previews,[]);
  h.page.switchPanel(tap({panel:'payment'}));
  replacement.reject(Error('上传网络失败'));
  await replacing;
  h.page.switchPanel(tap({panel:'signature'}));
  assert.equal(h.page.data.signatureAsset,'');
  assert.equal(h.page.data.uploadFailed,true);
  assert.equal(previewButton(h),undefined);
  await h.page.submitSignature();
  assert.equal(h.callsFor('sign').length,0);
  assert.equal(h.page.data.signatureAsset,'');
  h.upload = async () => ({assetId:'202',fileName:'合同.pdf',mimeType:'application/pdf'});
  await h.page.uploadOriginal();
  h.access = value => value.fail({errMsg:'access:fail no such file'});
  await preview(h);
  assert.match(h.page.data.originalPreviewError,/重新选择合同文件/);
  assert.deepEqual(h.previews,[]);
  assert.deepEqual(h.tickets,[]);
});

test('07 本机上传回执在切岗后失效，切换时待处理预览也不打开', async () => {
  const h = harness({ role: 'sales', route: { ...signingRoute, contractId: '91' } });
  const upload = deferred();
  h.upload = () => upload.promise;
  await h.open();
  const pending = pickOriginal(h,'file','/temp/second.pdf');
  h.switchSession();
  await h.open();
  upload.resolve({assetId:'202',fileName:'旧身份合同.pdf',mimeType:'application/pdf'});
  await pending;
  assert.equal(h.page.data.signatureAsset,'');
  assert.equal(previewButton(h),undefined);
  h.upload = async () => ({assetId:'203',fileName:'新身份合同.pdf',mimeType:'application/pdf'});
  await pickOriginal(h,'file','/temp/current.pdf');
  let access;
  h.access = value => access = value;
  const opening = preview(h);
  h.page.onHide();
  access.success();
  await opening;
  assert.deepEqual(h.previews,[]);
});

test('07 服务端当前原件只走合同专用票据，失效、请求失败或客户换岗期间无预览', async () => {
  const h = harness({role:'sales',route:{...signingRoute,contractId:'91'}});
  h.state.contract.assetId = '301';
  await h.open();
  h.ticket = async () => { throw { code: 1099000002, msg: '旧引用无效' }; };
  await preview(h);
  assert.match(h.page.data.originalPreviewError,/已失效/);
  h.ticket = async () => ({downloadUrl:'test/current'});
  h.download = async () => { throw Error('下载失败'); };
  await preview(h);
  assert.match(h.page.data.originalPreviewError,/下载失败/);
  assert.deepEqual(h.previews,[]);
  h.download = async () => ({tempFilePath:'/current.png',contentType:'image/png'});
  await preview(h);
  assert.equal(h.previews.at(-1).value.urls[0],'/current.png');
  const download = deferred();
  h.download = () => download.promise;
  const opening = preview(h);
  await tick();
  h.switchSession();
  h.state.contract.customerId = '43';
  await h.open();
  download.resolve({tempFilePath:'/old.png',contentType:'image/png'});
  await opening;
  assert.equal(h.previews.length,1);
  assert.equal(h.page.data.ready,false);
  assert.ok(h.tickets.every(([contractId,assetId])=>contractId==='91' && assetId==='301'));
});
const signed = body => ({ contractId: '91', revision: body.revision + 1, status: 'SIGNED',
  signedDate: body.signedDate, assetId: body.assetId });
function attachSignature(h) {
  h.page.setSignatureDate({ detail: { value: '2026-11-20' } });
  h.page.setData({ signatureAsset: '900719925474099999', signatureName: '原件.pdf', signatureDirty: true });
}
function fillNewPlan(h) {
  h.page.input(event('total', '100')); h.page.input(event('amount', '100', 'new-1'));
  h.page.trigger({ currentTarget: { dataset: { row: 'new-1' } }, detail: { value: '0' } });
}
test('07 无报价姓名时校验客户，查询失败或客户不符可重新加载', async () => {
  const h = harness({role:'sales', route:signingRoute, api:{
    prepare:async () => ({contracts:[], requirements:[], quotes:[]}),
    workflow:async () => { throw Error('网络暂不可用'); }
  }});
  await h.open();
  assert.equal(h.page.data.ready, false);
  assert.match(h.page.data.error, /客户姓名读取失败/);
  h.overrides.workflow = async () => ({customerId:'43',companyId:'9',customerName:'其他客户',steps:[]});
  await h.page.load();
  assert.equal(h.page.data.ready, false);
  assert.match(h.page.data.error, /当前客户不匹配/);
  delete h.overrides.workflow;
  await h.page.load();
  assert.equal(h.page.data.ready, true);
  assert.equal(h.page.data.customerName, '本店客户');
});

test('07 可带入本客户第06步已完成的外部报价金额，待定报价留空', async () => {
  for (const status of ['COMPLETED','DRAFT']) {
    const h = harness({role:'sales',route:signingRoute,api:{
      workflow:async () => ({customerId:'42',companyId:'9',customerName:'本店客户',
        steps:[{code:'QUOTATION',status,fields:{amountCents:'28000000',versionLabel:'V2'}}]})
    }});
    await h.open();
    assert.equal(h.page.data.form.total, status==='COMPLETED'?'280000.00':'');
    assert.equal(h.page.data.form.rows[0].amount,'');
    assert.equal(h.callsFor('create').length,0);
  }
});

test('07 只有客户编号时续办当前待签合同，原计划和金额无需重录，真实签约回到该客户工程移交', async () => {
  const h = harness({ role: 'sales', route: signingRoute, api: {
    prepare: async () => ({ contracts: [{ contract: { id: '91', customerId: '42', status: 'WAIT_SIGN' } }] }),
    sign: async (id, body) => signed(body)
  } });
  await h.open(); assert.equal(h.page.contractId, '91'); assert.equal(h.page.data.editing, true);
  assert.equal(h.page.data.form.total, '100.00'); assert.equal(h.page.data.summary.rows.length, 2);
  const confirm = h.nodes().find(n => n.attrs?.bindtap === 'submitSignature');
  assert.match(flatten([confirm]).map(node => node.text || '').join(''), /确认签约，去移交/); await h.page.submitSignature();
  assert.match(h.page.data.error, /实际签约日期/); assert.equal(h.callsFor('sign').length, 0);
  attachSignature(h); await h.page.submitSignature();
  assert.deepEqual(h.callsFor('sign')[0].args.slice(0,2), ['91',{revision:3,signedDate:'2026-11-20',assetId:'900719925474099999'}]);
  assert.equal(h.callsFor('create').length,0); assert.equal(h.callsFor('save').length,0);
  assert.deepEqual(h.navigations,[{handover:'42'}]);
});
test('07 首次创建及签约响应丢失，两个命令各自重用原请求且签约只使用已确认版本', async () => {
  let creates=0, signs=0;
  const h = harness({ role:'sales', route: signingRoute, api:{
    create: async body => {
      if (++creates===1) throw {code:-1};
      h.state.contract.revision=1;
      h.state.stages=body.paymentStages.map((row,i)=>({...row, stageId:String(i+1),amountCents:row.ratioBps}));
      return {contractId:'91',revision:1,confirmedRevision:1,status:'WAIT_SIGN'};
    },
    sign: async (id,body) => { if (++signs===1) throw {code:-1}; return signed(body); }
  } });
  await h.open(); fillNewPlan(h); attachSignature(h); await h.page.submitSignature();
  assert.equal(h.page.data.uncertain,true); assert.equal(signs,0);
  h.page.onHide(); await h.open(); await h.page.runPending();
  assert.equal(h.page.data.uncertain,true); assert.equal(creates,2); assert.equal(signs,1);
  assert.deepEqual(h.callsFor('create')[0].args,h.callsFor('create')[1].args);
  assert.ok(!('signedDate' in h.callsFor('create')[0].args[0]));
  h.page.setSignatureDate({detail:{value:'2026-11-21'}}); await h.page.runPending();
  assert.equal(creates,2); assert.equal(signs,2); assert.deepEqual(h.callsFor('sign')[0].args,h.callsFor('sign')[1].args);
  assert.equal(h.callsFor('sign')[1].args[1].revision,1); assert.deepEqual(h.navigations,[{handover:'42'}]);
});
test('07 付款版本受并发修改时保留表单并要求重新核对，绝不自动改用新版本签约', async () => {
  const h = harness({role:'sales',route:{...signingRoute,contractId:'91',focus:'paymentPlan'},api:{
    save: async () => ({contract:{id:'91',status:'WAIT_SIGN',revision:5},confirmedRevision:4})
  }});
  await h.open(); assert.equal(h.page.data.panel,'payment'); attachSignature(h);
  h.page.input(event('label','变更期次','900719925474099991')); h.page.input(event('reason','客户确认调整'));
  await h.page.submitSignature(); assert.equal(h.page.data.conflict,true); assert.equal(h.callsFor('save').length,1);
  assert.equal(h.callsFor('sign').length,0); assert.deepEqual(h.navigations,[]);
});
test('07 从客户入口打开已签合同为只读，链接客户不匹配、错误签约回执均不能跳转', async () => {
  const h=harness({role:'sales',route:signingRoute,api:{prepare:async()=>({contracts:[{contract:{id:'91',customerId:'42',status:'SIGNED'}}]})}});
  h.state.contract.status='SIGNED'; await h.open(); assert.equal(h.page.data.editing,false); await h.page.submitSignature();
  assert.equal(h.callsFor('create').length,0); assert.ok(h.nodes().some(n=>n.attrs?.bindtap==='openEvidence'));
  const wrong=harness({role:'sales',route:{...signingRoute,customerId:'43',contractId:'91'}});
  await wrong.open(); assert.equal(wrong.page.data.ready,false); assert.match(wrong.page.data.error,/不匹配/);
  const other=harness({role:'sales',route:{...signingRoute,contractId:'91'},api:{sign:async(id,body)=>({...signed(body),assetId:'89'})}});
  await other.open(); attachSignature(other); await other.page.submitSignature();
  assert.deepEqual(other.navigations,[]); assert.equal(other.page.data.conflict,true);
});
test('付款草案保存完成按发起步骤返回，不新建合同、不自动签约', async()=>{
  for(const step of ['CONTRACT','QUOTATION']){
    const h=harness({role:'sales',route:{draft:'1',customerId:'42',fromStep:step},
      stack:[{route:'pages/customer-flow/index',customerId:'42',selectedCode:step},{}]});
    await h.open(); fillNewPlan(h); h.page.input(event('reason','客户确认约定')); await h.page.submit();
    assert.deepEqual(copy(h.navigations),[{back:{skipLocal:true,fallback:'/pages/customer-flow/index?customerId=42&step='+step}}]);
    assert.equal(h.callsFor('saveDraft').length,1); assert.equal(h.callsFor('create').length+h.callsFor('sign').length,0);
  }
});

test('未改动的历史三期允许保留零额未约定节点，改约仍逐期校验', async () => {
  const h = harness({role:'sales', route:{...signingRoute,contractId:'91'},api:{sign:async(id,body)=>signed(body)}});
  h.state.stages[0].amountCents=10000; h.state.stages[1].amountCents=0; h.state.stages[1].trigger='MANUAL';
  await h.open(); attachSignature(h); await h.page.submitSignature();
  assert.equal(h.callsFor('save').length,0); assert.equal(h.callsFor('sign').length,1);
  const changed=copy(h.page.data.form); assert.match(model.signedPlanIssue(changed,false).message,/第2期/);
});
test('移交与草案同时标记来源时回到发起步骤，栈中的其他客户不会被唤起',async()=>{
  const h=harness({role:'sales',route:{draft:'1',customerId:'42',fromStep:'CONTRACT',fromHandover:'42'},
    stack:[{route:'pages/customer-flow/index',customerId:'43',selectedCode:'CONTRACT'},{}]});
  await h.open(); fillNewPlan(h); h.page.input(event('reason','按客户约定')); await h.page.submit();
  assert.deepEqual(h.navigations,[{url:'/pages/customer-flow/index?customerId=42&step=CONTRACT'}]);
});
test('选取已签合同原件后，仅已验收资产可用于签约，PDF与相册共用验收过程',async()=>{
  const h=harness({role:'sales',route:{...signingRoute,contractId:'91'},api:{sign:async(id,body)=>signed(body)}});
  await h.open(); h.page.setSignatureDate({detail:{value:'2026-11-20'}});
  h.page.chooseOriginal(tap({source:'file'}));
  assert.deepEqual(copy(h.selectedFile.extension),['pdf','jpg','jpeg','png']);
  const uploaded=deferred(); h.upload=()=>uploaded.promise;
  h.selectedFile.success({tempFiles:[{path:'/signed.pdf',name:'合同原件.pdf'}]});
  await h.page.submitSignature(); assert.equal(h.page.data.uploading,true); assert.equal(h.callsFor('sign').length,0);
  uploaded.resolve({assetId:'133',fileName:'合同原件.pdf'}); await tick();
  await h.page.submitSignature(); assert.equal(h.callsFor('sign')[0].args[1].assetId,'133');
});

test('实际签订日期的 picker 本体覆盖整行并保留行尾触发器',()=>{
  const wxml=fs.readFileSync(path.join(root,'miniprogram/pages/workflow/payment-plan/index.wxml'),'utf8');
  const wxss=fs.readFileSync(path.join(root,'miniprogram/pages/workflow/payment-plan/index.wxss'),'utf8');
  assert.match(wxml,/<picker[^>]*class="sign-date-row zs-select-control"[^>]*value="{{signatureDate\|\|today}}"[^>]*bindchange="setSignatureDate"[\s\S]*?class="plan-fact sign-date-content"/);
  assert.match(wxml,/class="sign-date-trigger zs-select-trigger"/);
  assert.doesNotMatch(wxml,/class="plan-link zs-select-trigger"/);
  assert.match(wxss,/\.sign-date-row\s*\{[^}]*display:block[^}]*width:100%/);
  assert.match(wxss,/\.sign-date-content\s*\{[^}]*display:grid[^}]*grid-template-columns:/);
  assert.match(wxss,/\.sign-date-trigger\s*\{[^}]*justify-content:flex-end/);
  assert.doesNotMatch(wxss,/\.sign-date-trigger\s*\{[^}]*padding-right:/);
});

test('空签订日期只用今日定位日历，取消不回填，确认后才更新',async()=>{
  const h=harness({role:'sales',route:{mode:'sign',contractId:'91'}}); await h.open();
  assert.equal(h.page.data.signatureDate,''); assert.equal(h.page.data.signatureDirty,false);
  h.page.setSignatureDate({detail:{value:''}});
  assert.equal(h.page.data.signatureDate,''); assert.equal(h.page.data.signatureDirty,false);
  h.page.setSignatureDate({detail:{value:'2026-12-03'}});
  assert.equal(h.page.data.signatureDate,'2026-12-03'); assert.equal(h.page.data.signatureDirty,true);
});

const quoteWorkflow = async () => ({ customerId: '42', companyId: '9', customerName: '本店客户',
  steps: [{code: 'QUOTATION', status: 'COMPLETED', fields: {amountCents: '120000000'}}] });
test('草案和签约共用四个付款节点，带入正式报价三期，插入开工保留原比例', async () => {
  for (const route of [signingRoute, {customerId:'42',draft:'1'}]) {
    const h = harness({role:'sales',route,api:{workflow:quoteWorkflow}}); await h.open();
    const p = h.page;
    assert.equal(p.data.form.total,'1200000.00');
    assert.deepEqual(copy(p.data.summary.rows[0].triggerChoices.map(t=>t.label)),['合同签约','工程开工','主体封顶','整房交付']);
    assert.deepEqual(copy(p.data.summary.rows.map(r=>[r.label,r.amountText])),[['合同签约','360000.00'],['主体封顶','480000.00'],['整房交付','360000.00']]);
    p.addRow();
    assert.deepEqual(copy(p.data.form.rows.map(r=>[r.trigger,r.ratio])),[['ON_SIGN','30'],['ON_START',''],['ON_TOPPING','40'],['ON_FINISH','30']]);
    p.input(event('ratio','10',p.data.form.rows[1].key)); p.input(event('ratio','20',p.data.form.rows[0].key));
    assert.equal(p.data.summary.valid,true);
    assert.ok(!h.nodes().some(n=>n.attrs?.['data-key']==='nodeIndex'));
    assert.equal(h.callsFor('create').length,0);
  }
});
test('付款未填全时金额按实际比例预览，末期仅在恰好100%补分', () => {
  const form=model.initial(120000000,true); form.mode='RATIO'; form.rows.length=1; form.rows[0].ratio='30';
  assert.equal(model.preview(form).rows[0].amountText,'360000.00');
  form.total=''; form.rows[0].ratio='100';
  assert.doesNotMatch(model.preview(form).balanceText,/已分配/);
});
function located(h,field) {
  assert.equal(h.scroll,'#plan-'+field);
  assert.ok(h.nodes().some(n=>n.attrs?.id==='plan-'+field),field+' 必须可见');
  assert.equal(h.nodes().filter(n=>n.attrs?.bindtap==='reloadLatest').length,0);
}
test('下一步展开首个漏填项，保留所有分期和凭证且没有载入最新入口', async () => {
  const h=harness({role:'sales',route:signingRoute}); await h.open(); const p=h.page;
  assert.equal(p.data.panel,'payment'); await p.nextStep(); located(h,'total');
  p.input(event('total','1200000')); p.input(event('ratio','',p.data.form.rows[1].key));
  await p.nextStep(); located(h,'value-1'); assert.equal(h.callsFor('create').length,0);
  p.input(event('ratio','40',p.data.form.rows[1].key));
  await p.submitSignature(); located(h,'signedDate'); p.reloadLatest(); assert.equal(h.modal,undefined);
  p.setSignatureDate({detail:{value:'2026-11-20'}}); await p.submitSignature(); located(h,'asset');
  assert.equal(p.data.form.rows.length,3); assert.equal(p.data.form.total,'1200000');
  const draft=harness({role:'sales',route:{draft:'1',customerId:'42'},api:{workflow:quoteWorkflow}});
  await draft.open(); await draft.page.submit(); located(draft,'reason');
});
test('下一步先保存待签合同，返回再继续不重建，日期数组正常确认',async()=>{
  const h=harness({role:'sales',route:signingRoute,api:{workflow:quoteWorkflow,
    create:async body=>{
      h.state.contract={...h.state.contract,totalCents:body.totalCents,revision:1};
      h.state.stages=body.paymentStages.map((r,i)=>({...r,stageId:String(i+100),sequence:i+1,amountCents:model.ratioAmount(body.totalCents,r.ratioBps)}));
      return {contractId:'91',revision:1,confirmedRevision:1,status:'WAIT_SIGN'};
    }, sign:async(id,body)=>({...signed(body),signedDate:[2026,11,20]})}});
  await h.open(); const p=h.page; await p.nextStep();
  assert.equal(p.data.panel,'signature'); assert.equal(p.data.context.revision,1); assert.equal(h.callsFor('sign').length,0);
  p.onHide(); await h.open(); p.switchPanel(tap({panel:'payment'})); await p.nextStep();
  assert.equal(h.callsFor('create').length,1); assert.equal(h.callsFor('save').length,0);
  attachSignature(h); const reads=h.callsFor('get').length; await p.submitSignature();
  assert.deepEqual(h.navigations,[{handover:'42'}]); assert.equal(h.callsFor('get').length,reads);
});
test('签约响应丢失仅查原合同一次，逐项核对版本、日期、原件和分期，真实差异只提示一次',async()=>{
  for(const mismatch of ['', 'asset','date','customer','revision','version','stage','amount']){
    const h=harness({role:'sales',route:{...signingRoute,contractId:'91'},api:{sign:async(id,body)=>{
      Object.assign(h.state.contract,{status:'SIGNED',revision:4,signedDate:[2026,11,20],assetId:body.assetId},
        {asset:{assetId:'99'},date:{signedDate:'2026-11-21'},customer:{customerId:'99'},revision:{revision:5},version:{paymentPlanVersion:2},amount:{totalCents:12000}}[mismatch]);
      if(mismatch==='stage') h.state.stages[0].trigger='ON_START';
      throw {code:-1};
    }}});
    await h.open(); attachSignature(h); await h.page.submitSignature();
    assert.equal(h.callsFor('sign').length,1); assert.equal(h.callsFor('get').length,2);
    assert.equal(h.navigations.length,mismatch?0:1,mismatch);
    if(mismatch && mismatch!=='customer'){
      assert.equal(h.page.data.conflict,true,mismatch);
      assert.equal(h.nodes().filter(n=>n.attrs?.bindtap==='reloadLatest').length,1);
    }
  }
});

test('填写中遇到别处新建的待签合同先保留本页输入，明确选择后才替换', async () => {
  const h = harness({role:'sales',route:signingRoute}); await h.open();
  h.page.input(event('total', '1200000'));
  h.overrides.prepare = async () => ({contracts:[h.state]});
  h.page.onHide(); await h.open();
  assert.equal(h.page.data.form.total,'1200000'); assert.equal(h.page.data.conflict,true);
  assert.equal(h.nodes().filter(n=>n.attrs?.bindtap==='reloadLatest').length,1);
  h.page.reloadLatest(); h.modal.success({confirm:false});
  assert.equal(h.page.data.form.rows.length,3);
  h.page.reloadLatest(); h.modal.success({confirm:true}); await tick();
  assert.equal(h.page.data.form.total,'100.00'); assert.equal(h.page.data.conflict,false);
});
test('待签分期调整缺少原因时下一步保留三期并定位原因', async () => {
  const h = harness({role:'sales',route:{...signingRoute,contractId:'91'}}); await h.open();
  h.page.addRow(); h.page.input(event('amount','50',h.page.data.form.rows[0].key));
  h.page.input(event('amount','10',h.page.data.form.rows[1].key));
  await h.page.nextStep(); located(h,'reason'); assert.equal(h.callsFor('save').length,0);
  assert.equal(h.page.data.form.rows.length,3);
});

test('老合同的完工款不能因查看或调整其他期而自动变成交付后支付', async () => {
  const h = harness({role:'sales',route:{...signingRoute,contractId:'91'}});
  h.state.stages[1].afterDelivery=false;
  await h.open(); const p=h.page;
  assert.equal(p.data.summary.rows[1].triggerLabel, '工程完工（原约定）');
  assert.equal(p.data.summary.rows[1].afterDelivery, false);
  p.input(event('reason','只调整说明'));
  const body = model.payload(p.data.form, {contractId:'91',revision:3});
  assert.equal(body.stages[1].afterDelivery,false);
  assert.equal(model.samePlan(p.data.form,model.detail(h.state,'91','9').form),true);
  const r=p.data.summary.rows[1];
  p.trigger(event('trigger',String(r.triggerChoices.findIndex(t=>t.label==='整房交付')),r.key));
  assert.equal(p.data.summary.rows[1].afterDelivery,true);
  assert.equal(model.samePlan(p.data.form,model.detail(h.state,'91','9').form),false);
});
