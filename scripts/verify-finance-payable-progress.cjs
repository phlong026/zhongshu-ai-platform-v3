const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const ROOT = path.resolve(__dirname, '..');
const financeFile = path.join(ROOT, 'miniprogram/pages/admin/finance-desk/design-finance.js');

function platformFinance() {
  const file = path.join(ROOT, 'miniprogram/utils/platform-finance.js');
  delete require.cache[require.resolve(file)];
  return require(file);
}

function setPath(target, key, value) {
  const parts = key.split('.');
  let cursor = target;
  for (let i = 0; i < parts.length - 1; i += 1) cursor = cursor[parts[i]] = cursor[parts[i]] || {};
  cursor[parts.at(-1)] = value;
}

function financeRows() {
  return {
    payables: [
      { id: '9007199254740991', name: '主工程材料款', status: '进行中', totalCents: 21000 },
      { id: '9007199254740992', name: '另一应付', status: '进行中', totalCents: 9000 }
    ],
    payments: [
      { id: 'p-1', payableId: '9007199254740991', status: '已核实', amountCents: 10000, pendingLinkCents: 2000 },
      { id: 'p-void', payableId: '9007199254740991', status: '已作废', amountCents: 5000, pendingLinkCents: 0 },
      { id: 'p-2', payableId: '9007199254740992', status: '已核实', amountCents: 5000 },
      { id: 'p-other', payableId: '9007199254740993', status: '已核实', amountCents: 8800 }
    ],
    refunds: [
      { id: 'f-1', paymentId: 'p-1', refundDirection: 'expense', status: '已核实', amountCents: 3000 },
      { id: 'f-void', paymentId: 'p-1', refundDirection: 'expense', status: '已作废', amountCents: 1000 },
      { id: 'f-client', paymentId: 'p-1', refundDirection: 'client', status: '已核实', amountCents: 2000 },
      { id: 'f-2', paymentId: 'p-2', refundDirection: 'expense', status: '已核实', amountCents: 1000 },
      { id: 'f-other', paymentId: 'p-other', refundDirection: 'expense', status: '已核实', amountCents: 800 }
    ]
  };
}

function designFinanceHarness(api) {
  let generation = 1;
  const module = { exports: {} };
  const realRequire = createRequire(financeFile);
  const http = {
    requestGuard() { const current = generation; return () => current === generation; },
    sessionGuard() { const current = generation; return () => current === generation; }
  };
  vm.runInNewContext(fs.readFileSync(financeFile, 'utf8'), {
    module,
    require(request) {
      if (request === '../../../utils/finance-workbench-view') return require('../miniprogram/utils/finance-workbench-view'); return request.endsWith('/api/http') ? http : realRequire(request); },
    wx: { showToast() {} }
  }, { filename: financeFile });
  const page = {
    data: { flowTab: 'payables', keyword: '', rows: [] },
    setData(patch) { for (const [key, value] of Object.entries(patch)) setPath(this.data, key, value); },
    loadPlatformFinance() {}
  };
  module.exports(page, api);
  return { page, invalidate() { generation += 1; } };
}

function financeDeskHarness(data) {
  const file = path.join(ROOT, 'miniprogram/pages/admin/finance-desk/index.js');
  const source = fs.readFileSync(file, 'utf8');
  let page;
  const api = {
    receipts: async () => [],
    payments: async () => data.payments,
    refunds: async () => data.refunds,
    bankFlows: async () => [],
    payables: async () => data.payables,
    reconciliation: async month => ({ month })
  };
  const http = {
    token: () => 'TEST ONLY', currentPostId: () => 'post-1', sessionGeneration: () => 1,
    requestGuard: () => () => true, get: async () => ({ nickname: 'TEST ONLY 财务' })
  };
  vm.runInNewContext(source, {
    Page(definition) { page = definition; },
    require(request) {
      if (request === '../../../utils/finance-workbench-view') return require('../miniprogram/utils/finance-workbench-view');
      if (request === '../../../utils/finance-desk') return { url: () => '' };
      if (request === '../../../utils/access') return { context: () => ({}) };
      if (request === '../../../utils/page-navigation') return {};
      if (request === '../../../api/auth') return { currentApiPost: () => ({ roleCode: 'finance', orgType: 'store', orgName: 'TEST ONLY 门店' }) };
      if (request === '../../../api/finance') return api;
      if (request === '../../../api/http') return http;
      if (request === '../../../utils/api-scope') return () => 'finance-test-scope';
      if (request === '../../../utils/platform-finance') return platformFinance();
      if (request.endsWith('/platform-todos-page')) return { ...require('../miniprogram/utils/platform-todos-page'), refresh() {} };
      if (request.endsWith('/work-reports-page')) return { init() {}, invalidate() {}, load() { return Promise.resolve(); } };
      if (request.endsWith('/franchise/performance')) return { operating: {} };
      if (request.endsWith('/fr-web-link')) return {};
      if (request.endsWith('/view-container')) return { routeValue: value => value || '' };
      if(request==='../../../utils/account')return {localDate:()=> '2026-12-18'};
      if(request==='../../../utils/finance-home-period')return require('../miniprogram/utils/finance-home-period');
      throw new Error('unexpected require: ' + request);
    },
    console, Date, Promise
  }, { filename: file });
  page.data = { ...page.data, view: 'desk' };
  page.setData = patch => { for (const [key, value] of Object.entries(patch)) setPath(page.data, key, value); };
  return page;
}

async function flush() {
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
}

test('payable progress derives exact net paid without relying on paidCents from payable rows', () => {
  const PF = platformFinance();
  const data = financeRows();
  const rows = PF.payableProgress(data.payables, data.payments, data.refunds);
  assert.deepEqual(rows.map(row => ({ id: row.id, paid: row.paidCents, remaining: row.remainingCents })), [
    { id: '9007199254740991', paid: 7000, remaining: 14000 },
    { id: '9007199254740992', paid: 4000, remaining: 5000 }
  ]);
});

test('报销仅冲减原垫付款的有效员工退回，不随报销单数反复核对退款', () => {
  const payment = { id: 7, payableId: 'A', status: '已核实', fundingType: 'EMPLOYEE', amountCents: 900 };
  const bill = { id: 'r7', sourceType: 'reimbursement', sourceRef: '7', totalCents: 900, status: '进行中' };
  const refund = { paymentId: '7', status: '已核实', refundDirection: 'expense', fundingType: 'EMPLOYEE', amountCents: 80 };
  const payments = [payment, { ...payment, id: '8' }, { ...payment, id: '9', deleted: true }];
  const bills = [bill, { ...bill, id: 'r8', sourceRef: '8' }, { ...bill, id: 'r9', sourceRef: '9' },
    { ...bill, id: 'void', status: '已作废' }];
  let checks = 0;
  const refunds = [refund, { ...refund, amountCents: 20 }, { ...refund, paymentId: 8 },
    { ...refund, replaced_by_id: 'f2' }, { ...refund, status: '已作废' },
    { ...refund, fundingType: 'COMPANY' }, { ...refund, refundDirection: 'client' }]
    .map(row => ({ ...row, get status() { checks++; return row.status; } }));
  const rows = platformFinance().payableProgress(bills, payments, refunds);
  assert.deepEqual(rows.map(row => row.remainingCents), [800, 820, 0, 0]);
  assert.ok(checks <= refunds.length, '应在遍历退款时同时核对员工退回');
});

test('同一垫付款多次退回时按已校验的分值累计', () => {
  const bill = { id: 'r', sourceType: 'reimbursement', sourceRef: 'p', totalCents: 900, status: '进行中' };
  const payment = { id: 'p', payableId: 'a', status: '已核实', fundingType: 'EMPLOYEE', amountCents: 900 };
  const refunds = ['80', '20'].map(amountCents => ({
    paymentId: 'p', status: '已核实', refundDirection: 'expense', fundingType: 'EMPLOYEE', amountCents
  }));
  assert.equal(platformFinance().payableProgress([bill], [payment], refunds)[0].remainingCents, 800);
});

test('no payment remains payable, full linked payment closes it, and unrelated facts never cross payable ids', () => {
  const PF = platformFinance();
  const payable = [{ id: '9007199254740991', status: '进行中', totalCents: 21000 }];
  assert.deepEqual(PF.payableProgress(payable, [], [])[0], {
    ...payable[0], paidCents: 0, remainingCents: 21000, canPay: true, canAssign: false
  });
  const full = PF.payableProgress(payable, [
    { id: 'right', payableId: payable[0].id, status: '已核实', amountCents: 21000 },
    { id: 'other', payableId: '9007199254740992', status: '已核实', amountCents: 999999 }
  ], [{ id: 'other-refund', paymentId: 'other', refundDirection: 'expense', status: '已核实', amountCents: 1 }])[0];
  assert.equal(full.paidCents, 21000);
  assert.equal(full.remainingCents, 0);
  assert.equal(full.canPay, false);
});

test('malformed complete API data fails closed instead of inventing zero paid progress', () => {
  const PF = platformFinance();
  assert.throws(() => PF.payableProgress([], null, []), /付款数据/);
  assert.throws(() => PF.payableProgress([{ id: '1', totalCents: 100 }], [
    { id: 'p', payableId: '1', status: '已核实', amountCents: 100, pendingLinkCents: 101 }
  ], []), /待关联金额/);
});

test('payables source rows load payments and refunds once and show registration for a new payable', async () => {
  const data = financeRows();
  const calls = [];
  const api = {
    payables: async () => { calls.push('payables'); return data.payables; },
    payments: async () => { calls.push('payments'); return data.payments; },
    refunds: async () => { calls.push('refunds'); return data.refunds; }
  };
  const { page } = designFinanceHarness(api);
  await page.loadFinanceSourceRows();
  assert.deepEqual(calls.sort(), ['payables', 'payments', 'refunds']);
  assert.equal(page.data.rows[0].canPay, true);
  assert.equal(page.data.rows[0].amountText, '¥140.00');
  assert.match(page.data.rows[0].detail, /已付 ¥70\.00/);
});

test('reimbursement source rows show the same net as employee accounts; missing or late receipts never imply a zero', async () => {
  const recovery = { id: '9007199254740993', status: '已登记', sourceType: 'manual', sourceRef: 'employee-recovery:9', amountCents: 50000 };
  const api = {
    payables: async () => [{ id: '9', sourceType: 'reimbursement', sourceRef: '3', totalCents: 240000, status: '进行中' }],
    payments: async () => [
      { id: '3', payableId: '1', status: '已核实', fundingType: 'EMPLOYEE', amountCents: 240000 },
      { id: '4', payableId: '9', status: '已核实', fundingType: 'COMPANY', amountCents: 240000 }
    ],
    receipts: async () => [recovery],
    refunds: async () => [{ id: '8', receiptId: recovery.id, status: '已核实', refundDirection: 'client', amountCents: 10000 }]
  };
  const { page } = designFinanceHarness(api);
  await page.loadFinanceSourceRows();
  assert.equal(page.data.rows[0].amountText, '¥400.00');
  assert.equal(page.data.rows[0].canPay, true);
  assert.match(page.data.rows[0].detail, /净归还 ¥400\.00/);
  const originals = api.payments;
  api.payments = async () => (await originals()).map(row => ({ ...row, status: '已作废' }));
  await page.loadFinanceSourceRows();
  assert.equal(page.data.rows[0].amountText, '¥0.00');
  assert.equal(page.data.rows[0].canPay, false);
  api.payments = originals;
  api.receipts = async () => null;
  await page.loadFinanceSourceRows();
  assert.match(page.data.platformNotice, /归还/);
  assert.equal(page.data.rows.length, 0);
  const late = designFinanceHarness({ ...api, receipts: async () => { late.invalidate(); return [recovery]; } });
  await late.page.loadFinanceSourceRows();
  assert.equal(late.page.data.rows.length, 0);
  const switched = designFinanceHarness({ ...api, receipts: async () => {
    switched.page.data.flowTab = 'receivables';
    switched.page.data.rows = [{ id: 'other-tab' }];
    throw new Error('late receipt failure');
  } });
  await switched.page.loadFinanceSourceRows();
  assert.equal(switched.page.data.rows[0].id, 'other-tab');
});

test('source rows preserve their error state and late-session guard when supporting finance facts fail or arrive late', async () => {
  const data = financeRows();
  const failed = designFinanceHarness({
    payables: async () => data.payables,
    payments: async () => { throw new Error('TEST ONLY 付款列表失败'); },
    refunds: async () => data.refunds
  });
  await failed.page.loadFinanceSourceRows();
  assert.equal(failed.page.data.platformNotice, 'TEST ONLY 付款列表失败');
  let resolve;
  const late = designFinanceHarness({
    payables: () => new Promise(done => { resolve = done; }),
    payments: async () => [],
    refunds: async () => []
  });
  const loading = late.page.loadFinanceSourceRows();
  late.invalidate();
  resolve(data.payables);
  await loading;
  assert.deepEqual(late.page.data.rows, []);
});

test('full finance payable picker uses the same net progress and excludes fully paid options', async () => {
  const data = financeRows();
  const page = financeDeskHarness(data);
  page.loadPlatformFinance();
  await flush();
  assert.deepEqual(page.data.platformRegister.payables.map(row => ({
    id: row.id, paid: row.paidCents, remaining: row.remainingCents
  })), [
    { id: '9007199254740991', paid: 7000, remaining: 14000 },
    { id: '9007199254740992', paid: 4000, remaining: 5000 }
  ]);
  assert.match(page.data.platformRegister.payables[0].label, /未付 ¥140\.00/);

  const completed = financeDeskHarness({
    payables: [{ id: 'full', name: '已结清原单', status: '进行中', totalCents: 21000 }],
    payments: [{ id: 'payment-full', payableId: 'full', status: '已核实', amountCents: 21000 }],
    refunds: []
  });
  completed.loadPlatformFinance();
  await flush();
  assert.deepEqual(completed.data.platformRegister.payables, []);
});

test('full finance load exposes malformed progress as degraded instead of a false unpaid picker row', async () => {
  const page = financeDeskHarness({
    payables: [{ id: 'bad', status: '进行中', totalCents: 21000 }],
    payments: [{ id: 'bad-payment', payableId: 'bad', status: '已核实', amountCents: 100, pendingLinkCents: 101 }],
    refunds: []
  });
  page.loadPlatformFinance();
  await flush();
  assert.equal(page.data.platformFinance.status, 'degraded');
  assert.match(page.data.platformFinance.message, /待关联金额/);
  assert.equal(page.data.platformRegister, null);
});

test('未结退料只暂停有精确标识的原应付，不清零余额或改变别单可付', async () => {
  const raw=financeRows();raw.payables[0]={...raw.payables[0],stage:'engineering',materialReturnHold:true};
  const PF=platformFinance();
  const [held,other]=PF.payableProgress(raw.payables,raw.payments,raw.refunds);
  assert.equal(held.canPay,false);assert.equal(held.paidCents,7000);assert.equal(held.remainingCents,14000);
  assert.equal(other.canPay,true);assert.equal(other.remainingCents,5000);
  const api={payables:async()=>raw.payables,payments:async()=>raw.payments,refunds:async()=>raw.refunds};
  const {page}=designFinanceHarness(api);await page.loadFinanceSourceRows();
  assert.deepEqual(Array.from(page.data.rows,r=>({status:r.status,canPay:r.canPay})),
    [{status:'退料待核实',canPay:false},{status:'进行中',canPay:true}]);
});
