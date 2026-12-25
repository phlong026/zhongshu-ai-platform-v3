'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRequire } = require('node:module');

const FlowPage = require('../miniprogram/pages/admin/finance-desk/finance-flow-page');
const JourneyView = require('../miniprogram/pages/admin/finance-desk/finance-journey-view');
const PF = require('../miniprogram/utils/platform-finance');

const deferred = () => {
  let resolve, reject;
  const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
  return { promise, resolve, reject };
};
const flush = () => new Promise(resolve => setImmediate(resolve));
const row = (id, type = 'PAYMENT', date = '2026-12-12') => ({
  id: String(id), key: (type === 'RECEIPT' ? 'r-' : type === 'PAYMENT' ? 'p-' : 'f-') + id,
  type, sourceKind: type === 'RECEIPT' ? 'receipt' : type === 'PAYMENT' ? 'payment' : 'refund',
  date, amountCents: 12345, sign: type === 'RECEIPT' ? '+' : '−', name: '流水' + id,
  scope: 'company', projectName: '', counterparty: '对方', sourceLabel: '其他费用',
  accountName: '公司银行账户', transactionNo: 'T' + id, status: '已核实',
  canRefund: true, canVoid: type === 'PAYMENT'
});

function harness() {
  const calls = [], pending = [], patches = [], state = { scope: 'post-1', session: 1 };
  const api = {
    flows(params) {
      calls.push({ kind: 'flows', params: { ...params } });
      const request = deferred(); pending.push(request); return request.promise;
    },
    flowSummary(params) {
      calls.push({ kind: 'summary', params: { ...params } });
      const request = deferred(); pending.push(request); return request.promise;
    }
  };
  const page = {
    data: { view: 'flows', flowTab: 'ledger', flowScope: 'period', selectedMonth: '2026-12',
      keyword: '', journeyDirection: 'all', journeyCashRows: [], journeyCashTotal: 0,
      journeyTotals: null, platformLedger: [], ledgerAllCount: 0, ledgerError: '' },
    __financeIdentity: state.scope, __financeReadEpoch: 1, __disposed: false, __financeHidden: false,
    setData(patch) {
      patches.push(structuredClone(patch));
      for (const [path, value] of Object.entries(patch)) {
        const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.'); let target = this.data;
        for (const part of parts.slice(0, -1)) target = target[part] || (target[part] = {});
        target[parts.at(-1)] = value;
      }
    },
    financeReadGuard() {
      const scope = state.scope, session = state.session, epoch = this.__financeReadEpoch;
      return () => !this.__disposed && !this.__financeHidden && state.scope === scope &&
        state.session === session && this.__financeIdentity === scope && this.__financeReadEpoch === epoch;
    },
    financeReadError(error) { this.deniedError = error; },
    openMessageSource() { this.messageSourceOpens = (this.messageSourceOpens || 0) + 1; }
  };
  FlowPage.attach(page, api, { pageSize: 100, searchDelay: 5 });
  return { page, calls, pending, patches, state };
}
const primeSummary = (h, revision = 'rev-1') => {
  h.page.__financeFlowSummaryRevision = revision;
  h.page.data.journeyTotals = { incoming: '0.00', outgoing: '0.00', net: '0.00' };
};

function actionHarness(rows) {
  const file = path.resolve(__dirname, '../miniprogram/pages/admin/finance-desk/platform-actions.js');
  const module = { exports: {} };
  const realRequire = createRequire(file);
  const modals = [], writes = [], refreshes = [], contractReads = [];
  const financeApi = {
    idemKey: scope => scope + '-key',
    voidRefund: (...args) => { writes.push({ kind: 'voidRefund', args }); return Promise.resolve(); },
    revisions: () => Promise.resolve([]),
    contractReceiptCorrection: id => { contractReads.push(id); return Promise.resolve({ revisionVersion: 7, amountCents: 12900, stageId: '2', stages: [{ stageId: '2', label: '首款' }], history: [] }); },
    reviseReceipt: (...args) => { writes.push({ kind: 'reviseReceipt', args }); return Promise.resolve(); }
  };
  const page = {
    data: {
      view: 'flows', flowTab: 'ledger', refundVoidable: true, busy: false, registerBusy: false,
      wbBusy: false, paymentPending: false, declarationPending: false, platformLedger: rows
    },
    _refundRows: rows.filter(item => item.sourceKind === 'refund'),
    __journeyCash: rows,
    __financeFacts: null, __financeIdentity: 'post-1',
    __disposed: false,
    __financeHidden: false,
    wbGeneration: 1,
    setData(patch) {
      for (const [key, value] of Object.entries(patch)) {
        const parts = key.split('.'); let target = this.data;
        for (const part of parts.slice(0, -1)) target = target[part] || (target[part] = {});
        target[parts.at(-1)] = value;
      }
    },
    loadPlatformFinance(force) { refreshes.push(force); },
    syncJourneyForm() {}
  };
  const context = {
    module, exports: module.exports, console,
    wx: {
      showModal(options) { modals.push(options); },
      showToast() {}
    },
    require(request) {
      if (request === '../../../api/http') return { sessionGuard: () => () => true, currentPostId: () => 'post-1' };
      if (request === '../../../api/auth') return { currentApiPost: () => ({ roleCode: 'finance-lead' }) };
      if (request === '../../../utils/api-scope') return () => 'post-1';
      if (request === './payment-recovery') return () => {};
      return realRequire(request);
    }
  };
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), context, { filename: file });
  module.exports(page, financeApi, PF);
  return { page, modals, writes, refreshes, contractReads };
}

const refundRow = overrides => ({
  id: '401', key: 'f-401', sourceKind: 'refund', type: 'REFUND', category: '退款', status: '已核实',
  amountCents: 3000, date: '2026-12-11', receiptId: '101', refundDirection: 'client', fundingType: 'COMPANY',
  canCorrect: true, ...overrides
});

test('首屏只取一页流水和独立汇总，保留原单操作字段', async () => {
  const h = harness();
  const loading = h.page.loadFinanceFlows({ reset: true, withSummary: true });
  assert.deepEqual(h.calls, [
    { kind: 'flows', params: { pageNo: 1, pageSize: 100, month: '2026-12', keyword: '', direction: 'all' } },
    { kind: 'summary', params: { month: '2026-12' } }
  ]);
  h.pending[0].resolve({ list: [row('9007199254740993')], total: 151, pageNo: 1, pageSize: 100, revision: 'rev-1' });
  h.pending[1].resolve({ incomingCents: 50000, outgoingCents: 12345, netCents: 37655, revision: 'rev-1' });
  await loading;
  assert.equal(h.page.data.journeyCashRows.length, 1);
  assert.equal(h.page.data.journeyCashRows[0].id, '9007199254740993');
  assert.equal(h.page.data.journeyCashRows[0].key, 'p-9007199254740993');
  assert.equal(h.page.data.journeyCashRows[0].amount, '123.45');
  assert.equal(h.page.data.journeyCashRows[0].transaction_no, 'T9007199254740993');
  assert.equal(h.page.data.journeyCashRows[0].canRefund, true);
  assert.equal(h.page.data.platformLedger[0].id, 'p-9007199254740993');
  assert.equal(h.page.data.journeyCashTotal, 151);
  assert.deepEqual(h.page.data.journeyTotals, { incoming: '500.00', outgoing: '123.45', net: '376.55' });
  assert.equal(h.page.messageSourceOpens, 1);
});

test('无效汇总不能按零元显示或提前写入翻页版本', async () => {
  const h = harness();
  const loading = h.page.loadFinanceFlows();
  h.pending[0].resolve({ list: [row('1')], total: 1, pageNo: 1, pageSize: 100, revision: 'x' });
  h.pending[1].resolve({ incomingCents: null, outgoingCents: 0, netCents: 0, revision: 'x' });
  await loading;
  assert.match(h.page.data.ledgerError, /汇总/);
  assert.equal(h.page.__financeFlowRevision, undefined);
  assert.equal(h.page.data.journeyTotals, null);
});

test('新筛选加载失败后不能把第二页追加到旧筛选', async () => {
  const h = harness();
  primeSummary(h);
  const loading = h.page.loadFinanceFlows({ withSummary: false });
  h.pending[0].resolve({ list: [row('3')], total: 2, pageNo: 1, pageSize: 100, revision: 'rev-1' });
  await loading;
  h.page.data.keyword = '运输';
  const refresh = h.page.loadFinanceFlows({ withSummary: false });
  h.pending[1].reject(new Error('网络超时'));
  await refresh;
  h.page.loadMoreLedger();
  assert.equal(h.calls.length, 2);
  assert.match(h.page.data.ledgerError, /网络超时/);
});

test('首屏 revision 首次不符时整组重读一次并采用同版结果', async () => {
  const h = harness();
  const loading = h.page.loadFinanceFlows({ reset: true, withSummary: true });
  h.pending[0].resolve({ list: [row('1')], total: 1, pageNo: 1, pageSize: 100, revision: 'old-page' });
  h.pending[1].resolve({ incomingCents: 0, outgoingCents: 0, netCents: 0, revision: 'old-summary' });
  await flush();
  assert.deepEqual(h.calls.map(call => call.kind), ['flows', 'summary', 'flows', 'summary']);
  h.pending[2].resolve({ list: [row('2', 'RECEIPT')], total: 1, pageNo: 1, pageSize: 100, revision: 'stable' });
  h.pending[3].resolve({ incomingCents: 12345, outgoingCents: 0, netCents: 12345, revision: 'stable' });
  await loading;
  assert.deepEqual(h.page.data.journeyCashRows.map(item => item.key), ['r-2']);
  assert.equal(h.page.data.journeyTotals.net, '123.45');
});

test('首屏 revision 连续两次不符时封闭失败且不再重读', async () => {
  const h = harness();
  const loading = h.page.loadFinanceFlows({ reset: true, withSummary: true });
  h.pending[0].resolve({ list: [row('1')], total: 1, pageNo: 1, pageSize: 100, revision: 'page-1' });
  h.pending[1].resolve({ incomingCents: 0, outgoingCents: 0, netCents: 0, revision: 'summary-1' });
  await flush();
  h.pending[2].resolve({ list: [row('2')], total: 1, pageNo: 1, pageSize: 100, revision: 'page-2' });
  h.pending[3].resolve({ incomingCents: 0, outgoingCents: 0, netCents: 0, revision: 'summary-2' });
  await loading;
  assert.equal(h.calls.length, 4);
  assert.match(h.page.data.ledgerError, /流水已变化/);
  assert.equal(h.page.data.journeyCashRows.length, 0);
});

test('流水关键词连续输入只发最后一次查询', async () => {
  const h = harness();
  primeSummary(h, 'stable');
  for (const keyword of ['供', '供应', '供应商']) {
    h.page.setData({ keyword });
    h.page.queueFinanceFlowSearch();
  }
  await new Promise(resolve => setTimeout(resolve, 15));
  assert.equal(h.calls.filter(call => call.kind === 'flows').length, 1);
  assert.equal(h.calls[0].params.keyword, '供应商');
  h.pending[0].resolve({ list: [row('3')], total: 1, pageNo: 1, pageSize: 100, revision: 'stable' });
  await h.page.__financeFlowLoading;
});

test('分页 DTO 与旧 cashRows 的展示和操作字段逐项等价', () => {
  const receipts = [
    { id: '101', status: '已登记', amountCents: 10000, receivedDate: '2026-12-10', name: '客户首款',
      category: '合同回款', sourceType: 'business', accountName: '银行A', transactionNo: 'R-101', voucherFileId: '701' },
    { id: '102', status: '已登记', amountCents: 5000, receivedDate: '2026-12-09', name: '员工归还',
      sourceRef: 'employee-recovery:9', sourceType: 'manual', accountName: '现金', transactionNo: 'R-102', voucherFileId: '702' }
  ];
  const payables = [{ id: '301', stage: 'engineering', category: '材料采购', recipient: '供应商甲', sourceType: 'manual' }];
  const payments = [{ id: '201', payableId: '301', status: '已核实', fundingType: 'COMPANY', amountCents: 8000,
    payDate: '2026-12-08', accountName: '银行B', transactionNo: 'P-201', voucherFileId: '703' }];
  const refunds = [
    { id: '401', receiptId: '101', status: '已核实', amountCents: 3000, date: '2026-12-11', refundDirection: 'client', fundingType: 'COMPANY', transactionNo: 'F-401', voucherFileId: '704' },
    { id: '402', receiptId: '102', status: '已核实', amountCents: 1000, date: '2026-12-10', refundDirection: 'client', fundingType: 'COMPANY', transactionNo: 'F-402', voucherFileId: '705' },
    { id: '403', paymentId: '201', status: '已核实', amountCents: 500, date: '2026-12-09', refundDirection: 'expense', fundingType: 'COMPANY', transactionNo: 'F-403', voucherFileId: '706' }
  ];
  const facts = { receipts, payments, payables, refunds };
  const legacy = JourneyView.cashRows(facts, [], [], 'finance-lead');
  assert.equal(legacy.find(item => item.key === 'r-101').statusText, '已退 ¥30.00');
  assert.equal(legacy.find(item => item.key === 'r-102').statusText, '净归还 ¥40.00');
  const fields = ['key', 'label', 'category', 'tone', 'statusText', 'funding_type', 'account_name', 'transaction_no',
    'voucher_file_id', 'source_type', 'sourceLabel', 'amount', 'amount_cents', 'sign', 'type', 'scope', 'name',
    'counterparty', 'canRefund', 'canRevise', 'canVoid', 'canCorrect', 'refundableCents', 'employeeRecovery',
    'employeeRecoveryRefund', 'fundMovement', 'internalTransfer'];
  for (const expected of legacy) {
    const dto = {
      id: expected.id, key: expected.key, type: expected.type, sourceKind: expected.sourceKind, date: expected.date,
      name: expected.name, projectName: expected.projectName, counterparty: expected.counterparty,
      sourceLabel: expected.sourceLabel, accountName: expected.account_name, transactionNo: expected.transaction_no,
      voucherFileId: expected.voucher_file_id, status: expected.status, sourceType: expected.source_type,
      payableId: expected.payableId, receiptId: expected.receiptId, paymentId: expected.paymentId,
      amountCents: expected.amount_cents, sign: expected.sign, scope: expected.scope,
      fundingType: expected.funding_type, refundDirection: expected.refundDirection,
      employeeRecovery: expected.employeeRecovery, employeeRecoveryRefund: expected.employeeRecoveryRefund,
      fundMovement: expected.fundMovement, internalTransfer: expected.internalTransfer,
      refundableCents: expected.refundableCents, label: expected.label, category: expected.category,
      canRefund: expected.canRefund, canRevise: expected.canRevise, canVoid: expected.canVoid, canCorrect: expected.canCorrect
    };
    const actual = FlowPage.present(dto);
    assert.deepEqual(Object.fromEntries(fields.map(field => [field, actual[field]])),
      Object.fromEntries(fields.map(field => [field, expected[field]])), expected.key);
  }
});

test('分页 DTO 的员工归还误退只作废，不误入客户退款重登', async () => {
  const dto = refundRow({ receiptId: '102', employeeRecoveryRefund: true });
  const h = actionHarness([dto]);
  h.page.openCorrection({ currentTarget: { dataset: { id: dto.key } } });
  assert.equal(h.modals.length, 1);
  assert.equal(h.modals[0].title, '作废员工归还误退');
  h.modals[0].success({ confirm: true, content: '录错员工归还退款' });
  await flush();
  assert.deepEqual(h.writes, [{ kind: 'voidRefund', args: ['401', '员工归还误退：录错员工归还退款', 'refund-void-key'] }]);
  assert.equal(h.page.data.registerType, undefined);
  assert.deepEqual(h.refreshes, [true]);
});

test('分页 DTO 的普通退款更正沿用来源 ID、幂等 key 并强制刷新', async () => {
  const receipt = { id: '101', key: 'r-101', sourceKind: 'receipt', projectName: '项目甲', name: '客户首款' };
  const dto = refundRow();
  const h = actionHarness([receipt, dto]);
  h.page.openCorrection({ currentTarget: { dataset: { id: dto.key } } });
  assert.equal(h.modals.length, 1);
  assert.equal(h.modals[0].title, '作废并重登退款');
  h.modals[0].success({ confirm: true });
  await flush();
  assert.deepEqual(h.writes, [{ kind: 'voidRefund', args: ['401', '更正重登', 'refund-void-key'] }]);
  assert.equal(h.page.data.registerType, 'refund');
  assert.equal(h.page.data.registerForm.receiptId, '101');
  assert.equal(h.page.data.registerForm.replacesId, '401');
  assert.deepEqual(h.refreshes, [true]);
});

test('分页 DTO 的收款修订沿用来源 ID、版本并在成功后强制刷新', async () => {
  const flow = FlowPage.present({ id: '101', key: 'r-101', sourceKind: 'receipt', type: 'RECEIPT',
    label: '收款', revisionVersion: 7, amountCents: 10000, employeeRecovery: false, canRevise: true });
  const dto = { ...flow, id: flow.key, amountText: '+¥' + flow.amount, dateText: flow.date };
  const h = actionHarness([dto]);
  await h.page.openRevision({ currentTarget: { dataset: { id: dto.key } } });
  assert.equal(h.page.data.revisionForm.receiptId, '101');
  assert.equal(h.page.data.revisionForm.baseRevisionVersion, 7);
  h.page.setData({ 'revisionForm.amount': '120.50', 'revisionForm.note': '核对合同后调整' });
  await h.page.submitRevision();
  assert.deepEqual(h.writes, [{ kind: 'reviseReceipt', args: ['101', 7, 12050, '核对合同后调整'] }]);
  assert.deepEqual(h.refreshes, [true]);
  assert.equal(h.page.data.registerType, '');
});

test('第二页回传首屏 revision，只追加列表不重算汇总', async () => {
  const h = harness();
  let loading = h.page.loadFinanceFlows({ reset: true, withSummary: true });
  h.pending[0].resolve({ list: [row('3')], total: 2, pageNo: 1, pageSize: 100, revision: 'rev-7' });
  h.pending[1].resolve({ incomingCents: 0, outgoingCents: 12345, netCents: -12345, revision: 'rev-7' });
  await loading;
  loading = h.page.loadMoreLedger();
  assert.deepEqual(h.calls.at(-1), { kind: 'flows', params: {
    pageNo: 2, pageSize: 100, month: '2026-12', keyword: '', direction: 'all', revision: 'rev-7'
  } });
  assert.equal(h.calls.filter(call => call.kind === 'summary').length, 1);
  h.pending.at(-1).resolve({ list: [row('2')], total: 2, pageNo: 2, pageSize: 100, revision: 'rev-7' });
  await loading;
  assert.deepEqual(h.page.data.journeyCashRows.map(item => item.id), ['3', '2']);
  assert.equal(h.page.data.journeyTotals.net, '-123.45');
  const appendPatch = h.patches.at(-1);
  assert.equal(Object.hasOwn(appendPatch, 'journeyCashRows'), false);
  assert.equal(Object.hasOwn(appendPatch, 'platformLedger'), false);
  assert.equal(appendPatch['journeyCashRows[1]'].id, '2');
  assert.equal(appendPatch['platformLedger[1]'].id, 'p-2');
});

test('续页重复 key 若内容变化则拒绝整页，不覆盖已展示数据', async () => {
  const h = harness();
  primeSummary(h);
  let loading = h.page.loadFinanceFlows({ reset: true, withSummary: false });
  h.pending[0].resolve({ list: [row('3')], total: 2, pageNo: 1, pageSize: 100, revision: 'rev-1' });
  await loading;
  loading = h.page.loadMoreLedger();
  h.pending[1].resolve({ list: [{ ...row('3'), amountCents: 999 }], total: 2, pageNo: 2, pageSize: 100, revision: 'rev-1' });
  await loading;
  assert.deepEqual(h.page.data.journeyCashRows.map(item => item.amountCents), [12345]);
  assert.match(h.page.data.ledgerError, /数据不一致/);
});

test('关键字、方向、换月和切岗都不能被旧请求覆盖', async () => {
  const h = harness();
  primeSummary(h, 'new');
  const old = h.page.loadFinanceFlows({ reset: true, withSummary: false });
  h.page.setData({ keyword: '新搜索', journeyDirection: 'in', selectedMonth: '2026-11' });
  const current = h.page.loadFinanceFlows({ reset: true, withSummary: false });
  assert.deepEqual(h.calls.at(-1).params, { pageNo: 1, pageSize: 100, month: '2026-11', keyword: '新搜索', direction: 'in' });
  h.pending[1].resolve({ list: [row('2', 'RECEIPT', '2026-11-01')], total: 1, pageNo: 1, pageSize: 100, revision: 'new' });
  await current;
  h.pending[0].resolve({ list: [row('1')], total: 1, pageNo: 1, pageSize: 100, revision: 'old' });
  await old;
  assert.deepEqual(h.page.data.journeyCashRows.map(item => item.id), ['2']);

  const switched = h.page.loadFinanceFlows({ reset: true, withSummary: false });
  h.state.scope = 'post-2'; h.state.session++;
  h.pending.at(-1).resolve({ list: [row('9')], total: 1, pageNo: 1, pageSize: 100, revision: 'stale-post' });
  await switched;
  assert.deepEqual(h.page.data.journeyCashRows.map(item => item.id), ['2']);
});

test('筛选首页 revision 变化时才重取独立汇总', async () => {
  const h = harness();
  let loading = h.page.loadFinanceFlows({ reset: true, withSummary: true });
  h.pending[0].resolve({ list: [row('3')], total: 1, pageNo: 1, pageSize: 100, revision: 'rev-1' });
  h.pending[1].resolve({ incomingCents: 0, outgoingCents: 12345, netCents: -12345, revision: 'rev-1' });
  await loading;
  h.page.setData({ keyword: '新筛选' });
  loading = h.page.loadFinanceFlows({ reset: true, withSummary: false });
  h.pending[2].resolve({ list: [row('2')], total: 1, pageNo: 1, pageSize: 100, revision: 'rev-2' });
  await flush();
  assert.deepEqual(h.calls.at(-1), { kind: 'summary', params: { month: '2026-12' } });
  h.pending[3].resolve({ incomingCents: 50000, outgoingCents: 0, netCents: 50000, revision: 'rev-2' });
  await loading;
  assert.equal(h.page.data.journeyTotals.net, '500.00');
  assert.equal(h.calls.filter(call => call.kind === 'summary').length, 2);
});

test('首屏汇总未完成就筛选时按新 revision 补取汇总', async () => {
  const h = harness();
  const old = h.page.loadFinanceFlows({ reset: true, withSummary: true });
  h.page.setData({ keyword: '立即筛选' });
  const current = h.page.loadFinanceFlows({ reset: true, withSummary: false });
  h.pending[2].resolve({ list: [row('2')], total: 1, pageNo: 1, pageSize: 100, revision: 'rev-new' });
  await flush();
  assert.deepEqual(h.calls.at(-1), { kind: 'summary', params: { month: '2026-12' } });
  h.pending[3].resolve({ incomingCents: 0, outgoingCents: 12345, netCents: -12345, revision: 'rev-new' });
  await current;
  h.pending[0].resolve({ list: [row('1')], total: 1, pageNo: 1, pageSize: 100, revision: 'rev-old' });
  h.pending[1].resolve({ incomingCents: 50000, outgoingCents: 0, netCents: 50000, revision: 'rev-old' });
  await old;
  assert.equal(h.page.data.journeyTotals.net, '-123.45');
  assert.deepEqual(h.page.data.journeyCashRows.map(item => item.id), ['2']);
});

test('入账后的强制刷新替换首屏并更新独立汇总', async () => {
  const h = harness();
  let loading = h.page.loadFinanceFlows({ reset: true, withSummary: true });
  h.pending[0].resolve({ list: [row('1')], total: 1, pageNo: 1, pageSize: 100, revision: 'before' });
  h.pending[1].resolve({ incomingCents: 0, outgoingCents: 12345, netCents: -12345, revision: 'before' });
  await loading;
  loading = h.page.loadFinanceFlows({ reset: true, withSummary: true });
  h.pending[2].resolve({ list: [row('2', 'RECEIPT'), row('1')], total: 2, pageNo: 1, pageSize: 100, revision: 'after' });
  h.pending[3].resolve({ incomingCents: 12345, outgoingCents: 12345, netCents: 0, revision: 'after' });
  await loading;
  assert.deepEqual(h.page.data.journeyCashRows.map(item => item.key), ['r-2', 'p-1']);
  assert.equal(h.page.data.journeyCashTotal, 2);
  assert.deepEqual(h.page.data.journeyTotals, { incoming: '123.45', outgoing: '123.45', net: '0.00' });
  assert.deepEqual(h.calls.slice(-2).map(call => call.kind), ['flows', 'summary']);
});

test('revision 冲突保留已展示首页并明确要求刷新', async () => {
  const h = harness();
  primeSummary(h);
  let loading = h.page.loadFinanceFlows({ reset: true, withSummary: false });
  h.pending[0].resolve({ list: [row('3')], total: 2, pageNo: 1, pageSize: 100, revision: 'rev-1' });
  await loading;
  loading = h.page.loadMoreLedger();
  h.pending[1].reject({ status: 409, msg: '流水已变化，请刷新后重试' });
  await loading;
  assert.deepEqual(h.page.data.journeyCashRows.map(item => item.id), ['3']);
  assert.equal(h.page.data.ledgerError, '流水已变化，请刷新后重试');
});

test('消息路由按来源和原单精确取一条，不扫描所有分页', async () => {
  const h = harness(); let opened;
  h.page.openJourneyCash = event => { opened = event.currentTarget.dataset.key; };
  const loading = h.page.loadFinanceFlowTarget('payment', '9007199254740993');
  assert.deepEqual(h.calls, [{ kind: 'flows', params: {
    pageNo: 1, pageSize: 1, sourceKind: 'payment', sourceId: '9007199254740993'
  } }]);
  h.pending[0].resolve({ list: [row('9007199254740993')], total: 1, pageNo: 1, pageSize: 1, revision: 'target' });
  await loading; await flush();
  assert.equal(opened, 'p-9007199254740993');
  assert.equal(h.calls.length, 1);
});

test('分页或原单读取被拒绝时交回统一权限失效处理', async () => {
  const h = harness();
  const loading = h.page.loadFinanceFlows({ reset: true, withSummary: false });
  const denied = { statusCode: 403, message: '当前岗位无权访问' };
  h.pending[0].reject(denied);
  await loading;
  assert.equal(h.page.deniedError, denied);
  assert.equal(h.calls.length, 1);
  assert.equal(h.page.data.journeyCashRows.length, 0);
});

function messageHarness(dto) {
  const h = actionHarness([]);
  const { page } = h;
  page.ledgerSource = [];
  page.data.journeyCashRows = [];
  page.data.journeyCashTotal = 123;
  page.data.ledgerPage = 1;
  let current = true;
  page.financeReadGuard = () => () => current;
  page.openJourneyCash = e => { h.opened = e.currentTarget.dataset.key; };
  FlowPage.attach(page, {
    flows: async () => ({ list: [dto], pageNo: 1, pageSize: 1, total: 1, revision: 'single' })
  });
  const open = () => page.loadFinanceFlowTarget(dto.sourceKind, dto.id);
  return { ...h, open, expire() { current = false; }, get opened() { return h.opened; } };
}

test('跨页消息可对精确原单执行收款修订、付款撤销和退款更正，单笔不混入分页', async () => {
  for (const [dto, action, title] of [
    [{ ...row('501', 'RECEIPT'), category: '收款', status: '已登记', canRevise: true, revisionVersion: 3 }, 'openRevision'],
    [row('601'), 'openPaymentVoid', '撤销付款'],
    [refundRow({ scope: 'company' }), 'openCorrection', '作废并重登退款'],
    [refundRow({ scope: 'company', employeeRecoveryRefund: true }), 'openCorrection', '作废员工归还误退']
  ]) {
    const h = messageHarness(dto);
    await h.open();
    const { page } = h;
    assert.equal(h.opened, dto.key);
    await page[action]({ currentTarget: { dataset: { id: dto.key } } });
    if (title) assert.equal(h.modals[0]?.title, title);
    else {
      assert.equal(page.data.revisionForm?.receiptId, '501');
      assert.equal(page.data.revisionForm.baseRevisionVersion, 3);
    }
    assert.deepEqual([page.data.journeyCashRows, page.data.platformLedger, page.ledgerSource, page.__journeyCash, page._refundRows],
      [[], [], [], [], []]);
    assert.equal(page.data.journeyCashTotal, 123);
    assert.equal(page.data.ledgerPage, 1);
    assert.equal(page.__financeFlowRevision, undefined);
  }
});

test('跨页消息拒绝错单、无权限、过期身份和已切走的更正确认', async () => {
  for (const [kind, id] of [['receipt', '601'], ['payment', '602']]) {
    const h = messageHarness(row('601'));
    await h.page.loadFinanceFlowTarget(kind, id);
    assert.equal(h.opened, undefined);
    assert.equal(h.page.__journeyCash.length, 0);
  }
  for (const [dto, action] of [
    [{ ...row('501', 'RECEIPT'), category: '收款', canRevise: false }, 'openRevision'],
    [{ ...row('601'), canVoid: false }, 'openPaymentVoid'],
    [refundRow({ canCorrect: false }), 'openCorrection']
  ]) {
    const h = messageHarness(dto);
    await h.open();
    await h.page[action]({ currentTarget: { dataset: { id: dto.key } } });
    assert.equal(h.modals.length, 0);
    assert.equal(h.page.data.registerType, undefined);
    assert.equal(h.writes.length, 0);
  }
  const h = messageHarness(refundRow({ scope: 'company' }));
  await h.open();
  h.page.openCorrection({ currentTarget: { dataset: { id: 'f-401' } } });
  assert.equal(h.modals.length, 1);
  h.expire();
  h.modals[0].success({ confirm: true });
  await flush();
  h.page.openCorrection({ currentTarget: { dataset: { id: 'f-401' } } });
  assert.equal(h.modals.length, 1);
  assert.equal(h.writes.length, 0);
});

test('旧方向或搜索结果只作占位；筛选失败后原位重试才开放列表', async () => {
  const h = harness(); primeSummary(h);
  const result = (data, revision = 'rev-1') => ({ list: [data], total: 2, pageNo: 1, pageSize: 100, revision });
  const first = h.page.loadFinanceFlows({ withSummary: false });
  h.pending[0].resolve(result(row('101', 'RECEIPT'))); await first;
  h.page.data.keyword = '乙';
  h.page.queueFinanceFlowSearch();
  assert.equal(h.page.data.ledgerListStale, true);
  assert.deepEqual(h.page.data.journeyCashRows.map(r => r.key), ['r-101']);
  await new Promise(resolve => setTimeout(resolve, 15));
  const read = h.page.__financeFlowLoading;
  h.pending[1].reject(new Error('网络超时')); await read;
  assert.equal(h.page.data.ledgerListStale, true);
  const retry = h.page.retryLedgerList();
  assert.equal(h.calls.at(-1).params.keyword, '乙');
  h.pending[2].resolve(result(row('202'))); await retry;
  assert.equal(h.page.data.ledgerListStale, false);
  assert.deepEqual(h.page.data.journeyCashRows.map(r => r.key), ['p-202']);
});

test('409 不再请求过期第二页；保留筛选从第一页重读，普通超时可重试原续页', async () => {
  const h = harness(); primeSummary(h);
  Object.assign(h.page.data, { keyword: '乙', journeyDirection: 'out' });
  let read = h.page.loadFinanceFlows({ withSummary: false });
  h.pending[0].resolve({ list: [row('1')], total: 2, pageSize: 100, pageNo: 1, revision: 'rev-1' });
  await read;
  read = h.page.loadMoreLedger(); h.pending[1].reject(new Error('网络超时')); await read;
  assert.equal(h.page.data.ledgerListStale, false);
  read = h.page.loadMoreLedger(); h.pending[2].reject({ code: 409, msg: '流水已变化' }); await read;
  assert.equal(h.page.data.ledgerListStale, true);
  await h.page.loadMoreLedger(); assert.equal(h.calls.length, 3);
  const retry = h.page.retryLedgerList(); h.page.retryLedgerList();
  assert.deepEqual(h.calls.slice(3).map(c => c.params), [{ pageNo: 1, pageSize: 100, month: '2026-12', keyword: '乙', direction: 'out' }]);
  h.pending[3].resolve({ list: [row('2')], total: 2, pageSize: 100, pageNo: 1, revision: 'rev-2' });
  await flush();
  assert.deepEqual(h.calls.at(-1), { kind: 'summary', params: { month: '2026-12' } });
  h.pending[4].resolve({ incomingCents: 500, outgoingCents: 0, netCents: 500, revision: 'rev-2' }); await retry;
  read = h.page.loadMoreLedger();
  assert.equal(h.calls.at(-1).params.revision, 'rev-2');
  h.pending[5].resolve({ list: [row('3')], total: 2, pageSize: 100, pageNo: 2, revision: 'rev-2' }); await read;
  assert.deepEqual(h.page.data.journeyCashRows.map(r => r.key), ['p-2', 'p-3']);
});

// Use native journey methods and the real action handlers together. The initial
// visible page can arrive before the workbench that unlocks a message route.
function sameKeyMessageHarness(oldDto, stale = true) {
  const h = actionHarness([]), { page } = h, cached = FlowPage.present(oldDto);
  page.__journeyCash = [cached];
  page._refundRows = oldDto.sourceKind === 'refund' ? [cached] : [];
  page.ledgerSource = page.data.platformLedger = [{ ...cached, id: cached.key, amountText: cached.sign + '¥' + cached.amount }];
  Object.assign(page.data, { journeyEnabled: true, platformFinance: { status: 'ready' }, ledgerListStale: stale,
    journeyCashRows: [cached], journeyCashTotal: 2, flowScope: 'period', selectedMonth: '2026-12', keyword: '乙', journeyDirection: 'out' });
  page.options = { messageType: 'fin_' + oldDto.sourceKind, messageObject: oldDto.id };
  page.__messageWorkbenchReady = false;
  const file = path.resolve(__dirname, '../miniprogram/pages/admin/finance-desk/journey.js');
  const module = { exports: {} }, realRequire = createRequire(file);
  const noOp = () => {};
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), {
    module, exports: module.exports, wx: { pageScrollTo: noOp, showToast: noOp }, console,
    require(request) {
      if (request === '../../../api/http') return { requestGuard: () => () => true, get: async () => ({ entries: [] }) };
      if (request === './receipt-options' || request === './receipt-directory') return { attach: noOp };
      if (request === './ledger-ui') return noOp;
      return realRequire(request);
    }
  }, { filename: file });
  module.exports(page, {}); page.syncJourneyForm = noOp;
  let active = true;
  page.financeReadGuard = () => () => active;
  const calls = [], pending = [];
  FlowPage.attach(page, { flows(params) { calls.push(params); const d = deferred(); pending.push(d); return d.promise; },
    flowSummary: async () => ({ incomingCents: 20000, outgoingCents: 10000, netCents: 10000, revision: 'v2' }) });
  const open = () => { page.__messageWorkbenchReady = true; return page.openMessageSource(); };
  return { ...h, calls, pending, open, expire() { active = false; } };
}
const single = dto => ({ pageNo: 1, pageSize: 1, total: dto ? 1 : 0, revision: 'target', list: dto ? [dto] : [] });

test('同 ID 消息等待工作台就绪时，不得误开失效缓存；筛选首屏与原单请求独立', async () => {
  const old = { ...row('101', 'RECEIPT'), scope: 'contract:1', amountCents: 10000, canRefund: true };
  const fresh = { ...old, amountCents: 12900, canRefund: false };
  const h = sameKeyMessageHarness(old), { page } = h;
  await page.openMessageSource(); assert.equal(h.calls.length, 0);
  await page.openJourneyCash({ currentTarget: { dataset: { key: old.key, ledgerList: 1 } } });
  assert.equal(page.data.bookEntryDetail, undefined);
  const target = h.open();
  assert.deepEqual(h.calls[0], { pageNo: 1, pageSize: 1, sourceKind: 'receipt', sourceId: '101' });
  assert.equal(page.__messageSourceOpened, undefined);
  const read = page.loadFinanceFlows({ withSummary: false }); // debounce fires while the exact target is in flight
  h.pending[0].resolve(single(fresh)); await target;
  assert.equal(page.data.bookEntryDetail.amountCents, 12900);
  assert.equal(page.data.bookEntryDetail.canRefund, false);
  assert.equal(page.data.bookEntryDetail.financeMessageSource, true);
  let refundOpened = 0; page.openRegister = () => { refundOpened++; };
  page.refundBookEntry(); assert.equal(refundOpened, 0);
  assert.equal(page.data.journeyCashRows[0].amountCents, 10000);
  h.pending[1].reject(new Error('搜索超时')); await read;
  assert.equal(page.__messageSourceOpened, true);
  assert.equal(page.data.bookEntryDetail.amountCents, 12900);
  assert.equal(h.calls.length, 2);
});

test('同 ID 消息未命中、拒绝或身份失效，不开旧原单；有效正常缓存不多请求', async () => {
  const old = { ...row('101', 'RECEIPT'), scope: 'contract:1', amountCents: 10000 };
  for (const mode of ['empty','denied','late']) {
    const h = sameKeyMessageHarness(old), read = h.open();
    if (mode === 'empty') h.pending[0].resolve(single(null));
    else if (mode === 'denied') h.pending[0].reject({ code: 403, msg: '无权' });
    else { h.expire(); h.pending[0].resolve(single(old)); }
    await read;
    assert.equal(h.page.data.bookEntryDetail, undefined);
    assert.equal(h.page.__messageSourceOpened, undefined);
    if (mode === 'empty') assert.match(h.page.data.ledgerError, /未找到可查看的原始流水/);
    assert.equal(h.calls.length, 1);
  }
  const normal = sameKeyMessageHarness(old, false); await normal.open();
  assert.equal(normal.calls.length, 0);
  assert.equal(normal.page.data.bookEntryDetail.amountCents, 10000);
  assert.equal(normal.page.data.bookEntryDetail.financeMessageSource, undefined);
});

test('同 ID 消息详情后续动作遵循独立原单，不回落旧缓存金额或权限', async () => {
  for (const [old, fresh, action] of [
    [{ ...row('501','RECEIPT'), sourceType: 'business', canRevise: true, revisionVersion: 1 }, { ...row('501','RECEIPT'), sourceType: 'manual', canRevise: true, amountCents: 12900, revisionVersion: 3 }, 'openRevision'],
    [row('601'), { ...row('601'), canVoid: false }, 'openPaymentVoid'],
    [refundRow({ scope: 'company' }), refundRow({ scope: 'company', canCorrect: false }), 'openCorrection']
  ]) {
    const h = sameKeyMessageHarness(old), read = h.open();
    h.pending[0].resolve(single(fresh)); await read;
    await h.page[action]({ currentTarget: { dataset: { id: old.key } } });
    if (action === 'openRevision') assert.equal(h.page.data.revisionForm.baseRevisionVersion, 3);
    else assert.equal(h.modals.length, 0);
    assert.equal(h.writes.length, 0);
    assert.equal(h.page.data.journeyCashRows[0].amountCents, old.amountCents);
  }
  const old = row('601'), fresh = { ...old, amountCents: 12900 };
  const h = sameKeyMessageHarness(old), open = h.open(); h.pending[0].resolve(single(fresh)); await open;
  // A completed new list read may replace the cached row; it must not retarget the message detail.
  let list = h.page.loadFinanceFlows({ withSummary: false });
  h.pending[1].resolve({ list: [old], total: 1, pageNo: 1, pageSize: 100, revision: 'v2' }); await list;
  h.page.openPaymentVoid({ currentTarget: { dataset: { id: old.key } } });
  assert.ok(h.modals[0].content.includes('¥129.00'));
  h.expire();
  h.modals[0].success({ confirm: true, content: '测试' });
  assert.equal(h.writes.length, 0);
});

test('消息收款修订以已核原单识别合同款，不沿用旧收款来源或旧操作权限', async () => {
  const old = { ...row('501','RECEIPT'), scope: 'contract:1', sourceType: 'manual', canRevise: true, revisionVersion: 1 };
  const fresh = { ...old, sourceType: 'business', canRevise: true, revisionVersion: 7 };
  for (const allowed of [true,false]) {
    const h = sameKeyMessageHarness(old), read = h.open();
    h.pending[0].resolve(single({ ...fresh, canRevise: allowed })); await read;
    await h.page.openRevision({ currentTarget: { dataset: { id: old.key } } });
    assert.deepEqual(h.contractReads, allowed?['501']:[]);
    assert.equal(h.page.data.revisionForm?.contract, allowed?true:undefined);
    assert.equal(h.page.data.revisionForm?.baseRevisionVersion, allowed?7:undefined);
  }
});
