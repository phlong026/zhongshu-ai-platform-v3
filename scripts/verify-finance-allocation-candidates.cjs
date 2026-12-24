const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Allocation = require('./allocation-candidates-oracle.cjs');

const customerId = '9007199254740995';
const contractId = '9007199254740993';
const projectId = '9007199254741001';
const projectBookId = '9007199254741005';
const preBookId = '9007199254741007';
const commissionId = '9007199254741011';
const stage = {
  id: '9007199254741021', contract_id: contractId, customer_id: customerId,
  customer_name: '张先生', amount_cents: 100000, collected_cents: 20000
};
const targetProject = {
  scope: 'project:' + projectId, project_id: projectId, sale_contract_id: contractId,
  customer_id: customerId, commission_id: commissionId, book_id: projectBookId, name: '张先生一号工程'
};
const preBook = {
  scope: 'book:' + preBookId, book_id: preBookId, customer_id: customerId,
  commission_id: commissionId, name: '前期设计定金账'
};
const otherProject = {
  scope: 'project:9007199254741002', project_id: '9007199254741002',
  sale_contract_id: '9007199254740994', customer_id: customerId,
  commission_id: '9007199254741012', book_id: '9007199254741008', name: '张先生二号工程'
};
const receipt = (id, extra) => ({
  id, status: '已登记', sourceType: 'manual', sourceRef: null,
  amountCents: 20000, customerId, projectId: null, bookId: null,
  name: '前期定金', receivedDate: '2026-11-28', ...(extra || {})
});
const run = (receipts, refunds = [], books = [targetProject, preBook, otherProject], targetStage = stage) =>
  Allocation.candidates({ stageId: targetStage.id, stages: [targetStage], receipts, refunds, books });

test('only same-customer and same-project manual receipts or valid unassigned prepayments are offered', () => {
  const rows = [
    receipt('same-project', { projectId }),
    receipt('linked-book', { bookId: projectBookId }),
    receipt('preliminary-book', { bookId: preBookId }),
    receipt('same-customer-unlinked', { customerId }),
    receipt('unassigned', { customerId: null }),
    receipt('wrong-customer', { customerId: 'other' }),
    receipt('wrong-project', { projectId: otherProject.project_id }),
    receipt('wrong-book', { bookId: otherProject.book_id }),
    receipt('already-allocated', { sourceType: 'business', sourceRef: 'sale-allocation:1' }),
    receipt('has-source-ref', { sourceRef: 'legacy-source' }),
    receipt('not-registered', { status: '待登记' }),
    receipt('not-manual', { sourceType: 'design' })
  ];
  const result = run(rows);
  assert.equal(result.blocked, false);
  assert.deepEqual(result.items.map(row => row.id).sort(), [
    'linked-book', 'preliminary-book', 'same-customer-unlinked', 'same-project', 'unassigned'
  ]);
  assert.equal(result.items.find(row => row.id === 'unassigned').originLabel, '未关联客户/工程（请核对凭证）');
  assert.equal(result.items.find(row => row.id === 'preliminary-book').originLabel, '前期账本 · 前期设计定金账');
});

test('未关联工程时排除其他工程已占用的委托，保留退款差额、来源和顺序', () => {
  const occupied = {
    scope: 'book:used', bookId: 'used', customerId, commissionId: otherProject.commission_id
  };
  const result = run([
    receipt('safe-a', { bookId: preBookId }),
    receipt('unsafe', { bookId: occupied.bookId }),
    receipt('safe-b', { bookId: preBookId })
  ], [{ receiptId: 'safe-a', amountCents: 30, status: '已核实' }], [preBook, otherProject, occupied]);
  assert.equal(result.blocked, false);
  assert.equal(result.remainingCents, 80000);
  assert.deepEqual(result.items.map(row =>
    [row.id, row.availableAmountCents, row.refundedAmountCents, row.originLabel]), [
    ['safe-b', 20000, 0, '前期账本 · 前期设计定金账'],
    ['safe-a', 19970, 30, '前期账本 · 前期设计定金账']
  ]);
});

test('another contract allocation excludes only the affected book, not a same-contract allocation', () => {
  const cleanBook = { ...preBook, scope: 'book:9007199254741098', book_id: '9007199254741098', name: '其他未占用账本' };
  const old = (bookId, allocatedContract) => receipt('9007199254741211', {
    bookId, sourceType: 'business', sourceRef: 'sale-allocation:' + allocatedContract + ':9007199254741311:9007199254741211'
  });
  const pending = [
    receipt('pending-same-book', { bookId: preBookId }),
    receipt('pending-clean-book', { bookId: cleanBook.book_id }),
    receipt('pending-no-book')
  ];
  const books = [targetProject, preBook, cleanBook];
  const other = run([old(preBookId, otherProject.sale_contract_id), ...pending], [], books);
  assert.deepEqual(other.items.map(row => row.id).sort(), ['pending-clean-book', 'pending-no-book']);
  const same = run([old(preBookId, contractId), ...pending], [], books);
  assert.deepEqual(same.items.map(row => row.id).sort(), ['pending-clean-book', 'pending-no-book', 'pending-same-book']);
});

test('verified refunds reduce the available amount; fully refunded and over-stage amounts are excluded', () => {
  const rows = [
    receipt('partial', { amountCents: 50000 }),
    receipt('full', { amountCents: 30000 }),
    receipt('over-stage', { amountCents: 100000 })
  ];
  const refunds = [
    { receiptId: 'partial', amountCents: 20000, status: '已核实' },
    { receiptId: 'full', amountCents: 30000, status: '已核实' },
    { receiptId: 'over-stage', amountCents: 10000, status: '已核实' },
    { receiptId: 'partial', amountCents: 10000, status: '已作废' }
  ];
  const result = run(rows, refunds);
  assert.deepEqual(result.items.map(row => row.id), ['partial']);
  assert.equal(result.items[0].availableAmountCents, 30000);
  assert.equal(result.items[0].refundedAmountCents, 20000);
});

test('unlinked commission books cannot be offered when their commission belongs to another project', () => {
  const wrongCommissionBook = {
    scope: 'book:9007199254741031', book_id: '9007199254741031',
    customer_id: customerId, commission_id: otherProject.commission_id, name: '其他委托账'
  };
  const result = run([receipt('wrong-commission', { bookId: wrongCommissionBook.book_id })],
    [], [targetProject, preBook, otherProject, wrongCommissionBook]);
  assert.equal(result.items.length, 0);
});

test('a contract with multiple projects is blocked instead of guessing which project owns the deposit', () => {
  const second = { ...targetProject, scope: 'project:9007199254741032', project_id: '9007199254741032' };
  const result = run([receipt('candidate')], [], [targetProject, second, preBook]);
  assert.equal(result.blocked, true);
  assert.match(result.hint, /多个工程/);
  assert.equal(result.items.length, 0);
});

test('a fully collected stage is not eligible for allocation', () => {
  const settled = { ...stage, amount_cents: 100000, collected_cents: 100000 };
  const result = run([receipt('candidate')], [], [targetProject], settled);
  assert.equal(result.blocked, false);
  assert.equal(result.items.length, 0);
  assert.match(result.hint, /已收齐/);
});

test('unlinked prepayment is accepted before engineering is filed, but a project-bound receipt is not', () => {
  const noProjectStage = { ...stage, contract_id: '9007199254741099' };
  const noProjectBook = { scope: 'book:9007199254741101', book_id: '9007199254741101',
    customer_id: customerId, commission_id: null, name: '客户前期账' };
  const result = run([
    receipt('unlinked-book', { bookId: noProjectBook.book_id }),
    receipt('project-bound', { projectId })
  ], [], [noProjectBook, targetProject], noProjectStage);
  assert.deepEqual(result.items.map(row => row.id), ['unlinked-book']);
});

test('unsafe numeric IDs fail closed instead of being rounded into another receipt', () => {
  const unsafeId = 9007199254740993;
  const result = run([receipt(unsafeId)]);
  assert.equal(result.items.length, 0);
});

test('unsafe refund receipt identity blocks the selector rather than undercounting refunds', () => {
  const unsafeReceiptId = 9007199254740993;
  const result = run([receipt('safe-id')], [{ receiptId: unsafeReceiptId, amountCents: 10000, status: '已核实' }]);
  assert.equal(result.blocked, true);
  assert.match(result.hint, /标识无法安全识别/);
});

test('front-end selector is wired to the domain filter and the form exposes loading, empty and retry states', () => {
  const workbench = fs.readFileSync('miniprogram/pages/admin/finance-desk/workbench.js', 'utf8');
  const wxml = fs.readFileSync('miniprogram/pages/admin/finance-desk/workbench.wxml', 'utf8');
  const journey = require('node:path').resolve('miniprogram/pages/admin/finance-desk/journey.wxml');
  assert.match(workbench, /\/franchise\/sales\/stages\/'\+encodeURIComponent\(target\)\+'\/allocation-receipts/);
  assert.doesNotMatch(workbench, /api\.(receipts|refunds)\(\)/);
  assert.match(wxml, /allocationReceiptsLoading/);
  assert.match(wxml, /allocationReceiptsError/);
  assert.match(wxml, /allocationReceiptHint/);
  const {render}=require('./role-page-runtime.cjs');
  const flat=nodes=>nodes.flatMap(node=>[node,...flat(node.children||[])]);
  const stages=[
    {id:'9007199254741234',contractId,stageName:'可抵扣的原期次',hasRemaining:true,balanceKnown:true,canAllocate:true},
    {id:'9007199254741235',contractId,stageName:'原期次未授权',hasRemaining:true,balanceKnown:true,canAllocate:false}
  ];
  const nodes=flat(render(journey,{view:'flows',flowTab:'receivables',receivableCards:[{grouped:true,owner:'原业主',stages}]}));
  const allocation=nodes.filter(node=>node.attrs?.bindtap==='openReceiptAllocation');
  assert.deepEqual(allocation.map(node=>node.attrs['data-id']),[stages[0].id]);
});

function allocationWorkbench() {
  const source = fs.readFileSync('miniprogram/pages/admin/finance-desk/workbench.js', 'utf8');
  const BookView = require('../miniprogram/utils/finance-workbench-view');
  const FinanceDate = require('../miniprogram/utils/finance-date');
  const Money = require('../miniprogram/utils/platform-finance');
  const Accounting = require('../miniprogram/pages/admin/accounting/model');
  const posts = [];
  const http = {
    sessionGuard: () => () => true,
    requestGuard: () => () => true,
    post: async (path, body, headers) => {
      posts.push({ path, body: { ...body }, key: headers['Idempotency-Key'] });
    },
    get: async path => {
      assert.equal(path, '/franchise/sales/stages/stage-1/allocation-receipts');
      return { items: [{
        id: 'receipt-1', name: '前期定金', availableAmountCents: 40000,
        refundedAmountCents: 10000, originLabel: '张先生一号工程', receivedDate: '2026-11-28'
      }], hint: '', blocked: false, remainingCents: 100000 };
    }
  };
  const auth = { currentApiPost: () => ({ roleCode: 'finance' }) };
  const modules = {
    '../../../utils/contract-stage-money': require('../miniprogram/utils/contract-stage-money'),
    '../../../utils/finance-workbench-view': BookView,
    '../../../utils/finance-date': FinanceDate,
    '../../../api/http': http,
    '../../../api/auth': auth,
    '../../../utils/platform-finance': Money,
    '../accounting/model': Accounting
  };
  const mod = { exports: {} };
  vm.runInNewContext(source, {
    module: mod,
    require: name => {
      if (!(name in modules)) throw new Error('Unexpected dependency ' + name);
      return modules[name];
    },
    wx: { showToast() {}, pageScrollTo() {} },
    console
  });
  const api = {
    idemKey: prefix => 'test-' + prefix
  };
  const page = {
    data: {
      wbForm: null, wbBusy: false, paymentPending: false,
      financialStages: [{ ...stage, id: 'stage-1', amount_cents: 100000, collected_cents: 0 }],
      workbenchBooks: [targetProject], allocationReceipts: []
    },
    __financeReadEpoch: 1,
    setData(patch) {
      Object.keys(patch).forEach(key => {
        const parts = key.split('.');
        let target = this.data;
        parts.slice(0, -1).forEach(part => { target = target[part] || (target[part] = {}); });
        target[parts[parts.length - 1]] = patch[key];
      });
    }
  };
  mod.exports(page, api);
  page.loadWorkbench = page.loadPlatformFinance = () => {};
  return { page, http, posts };
}

test('opening the real workbench form loads only current-contract candidates and keeps the exact receipt ID', async () => {
  const { page, posts } = allocationWorkbench();
  await page.openReceiptAllocation({ currentTarget: { dataset: { id: 'stage-1' } } });
  assert.equal(page.data.wbForm.stageId, 'stage-1');
  assert.equal(page.data.allocationReceipts.length, 1);
  assert.equal(page.data.allocationReceipts[0].id, 'receipt-1');
  assert.equal(page.data.allocationReceipts[0].availableAmountCents, 40000);
  page.wbPick({ currentTarget: { dataset: { field: 'receiptId' } }, detail: { value: '0' } });
  assert.equal(page.data.wbForm.receiptId, 'receipt-1');
  await Promise.all([page.submitWorkbench(), page.submitWorkbench()]);
  assert.deepEqual(posts, [{
    path: '/franchise/sales/stages/stage-1/allocate-receipt/receipt-1', body: {}, key: 'test-allocate'
  }], page.data.wbError);
  assert.equal(page.data.wbForm, null);
  assert.equal(page.data.wbError, '');
});

test('a selected receipt cannot be submitted after the form changes stage', async () => {
  const { page, posts } = allocationWorkbench();
  await page.openReceiptAllocation({ currentTarget: { dataset: { id: 'stage-1' } } });
  page.wbPick({ currentTarget: { dataset: { field: 'receiptId' } }, detail: { value: '0' } });
  page.setData({ 'wbForm.stageId': 'stage-2' });
  await page.submitWorkbench();
  assert.equal(posts.length, 0);
  assert.match(page.data.wbError, /不符合当前合同归属/);
});

test('the candidate endpoint cannot supply receipts for a different stage', async () => {
  const { page, http } = allocationWorkbench();
  http.get = async () => ({ items: [{ id: 'receipt-1', stageId: 'stage-2', availableAmountCents: 40000 }] });
  await page.openReceiptAllocation({ currentTarget: { dataset: { id: 'stage-1' } } });
  assert.equal(page.data.allocationReceipts.length, 0);
  assert.equal(page.data.allocationReceiptsLoading, false);
  assert.match(page.data.allocationReceiptsError, /刷新后重试/);
});

const { render } = require('./role-page-runtime.cjs');
const { summary } = require('../miniprogram/utils/finance-workbench-view');
const { monthPatch } = require('../miniprogram/pages/admin/finance-desk/ledger-ui');
const deskWxml = require('node:path').resolve(__dirname, '../miniprogram/pages/admin/finance-desk/index.wxml');
const flattenScreen = nodes => nodes.flatMap(node => [node, ...flattenScreen(node.children || [])]);
const screenText = node => flattenScreen([node]).map(x => x.text || '').join('').replace(/\s+/g, ' ').trim();
const card = (nodes, name) => {
  const node = nodes.find(x => (x.attrs?.class || '').split(/\s+/).includes(name));
  assert.ok(node, 'expected WXML section ' + name);
  return node;
};
const ledgerScreen = (fields = {}) => flattenScreen(render(deskWxml, {
  ready: true, view: 'book', platformApiMode: true, journeyEnabled: true, bookScope: 'company',
  journeyDeclaration: null, designReceiptForm: null, wbForm: null, registerType: '',
  bookResult: {}, bookFlowTab: 'cash', bookEntries: [], bookEmployeeRows: [], bookSummary: [],
  bookAccounting: null, bookAccountingUrl: '', bookStatus: '', bookEmployeeDetailsMissing: false,
  ledgerFundRows: [], ledgerFundHistory: [], ledgerFundPending: [], stats: [], ...fields
}));

test('财务对照 08：日常费用和实际收支使用同月已有值，互转可从往来区回查且保留旧流水', () => {
  const rows = [
    { key: 'c1', date: '2026-12-10', type: 'PAYMENT', amount_cents: 600000, name: '公司实付' },
    { key: 'c2', date: '2026-12-10', type: 'CONFIRMED_ENGINEERING_COST', amount_cents: 450000, name: '费用归集' },
    { key: 'c3', date: '2026-12-12', type: 'RECEIPT', amount_cents: 100000, category: '账户互转', fundMovementLeg: true, name: '互转入账' },
    { key: 'c4', date: '2026-11-22', type: 'RECEIPT', amount_cents: 500000, name: '非当前月份' }
  ];
  const data = { bookScope: 'company', bookName: '公司日常账', bookResult: { ledgerBusinessVersion: 1 },
    bookSummary: summary({ outstanding_cents: 23000 }), ledgerFundReceivable: '106.00',
    ledgerFundHistory: [{ id: '9007199254741777', label: '账户互转', date: '2026-12-12', amount: '1,000.00' }]
  };
  const draw = tab => ledgerScreen({ ...data, bookFlowTab: tab, ...monthPatch('company', rows, tab, '2026-12', false,
    { incomingCents: '0', outgoingCents: '600000', costCents: '450000', externalTransfersExcluded: true }) });
  const cash = draw('cash');
  assert.match(screenText(card(cash, 'ledger-daily-expense')), /本月日常费用\s*¥4,500\.00/);
  assert.match(screenText(card(cash, 'ledger-company-cash')), /实际收支.*实收\s*¥0\.00.*实付\s*¥6,000\.00.*收支净额\s*−¥6,000\.00/);
  assert.match(screenText(card(cash, 'ledger-queue')), /待付款\s*¥230\.00.*押金及借支待收回\s*¥106\.00.*费用分摊/);
  assert.ok(!cash.some(node => node.attrs?.bindtap === 'findFundMovement'));
  assert.ok(cash.some(node => node.attrs?.bindtap === 'openBookEntry' && node.attrs['data-key'] === 'c3'), '保留账户互转的原流水');
  const costs = draw('cost');
  assert.ok(costs.some(node => node.attrs?.['data-key'] === 'c2'));
  assert.ok(!costs.some(node => node.attrs?.['data-key'] === 'c3'));
  const fund = draw('employee');
  const lookup = card(fund, 'ledger-fund-lookup');
  assert.match(screenText(lookup), /查原单/);
  assert.ok(flattenScreen([lookup]).some(n => n.attrs?.bindinput === 'editFundLookup' && n.attrs.maxlength === '19'));
  const original = fund.find(node => node.attrs?.bindtap === 'findFundMovement' && node.attrs['data-id'] === '9007199254741777');
  assert.ok(original);
  assert.match(screenText(original), /账户互转\s*·\s*¥1,000\.00.*查看原单/);
  assert.match(screenText(card(fund, 'ledger-fund-section')), /资金往来.*互转不计入日常费用/);
  assert.ok(fund.some(node => node.attrs?.bindchange === 'changeLedgerMonth' && node.attrs.value === '2026-12'));
});

test('财务对照 08：日常账未读全仍是待核无金额，旧版本不出现登记资金往来入口', () => {
  const nodes = ledgerScreen({ bookScope: 'company', bookResult: { ledgerBusinessVersion: 0 }, bookFlowTab: 'employee',
    ...monthPatch('company', [], 'employee', '2026-11', true) });
  assert.match(screenText(card(nodes, 'ledger-daily-expense')), /本月日常费用\s*—/);
  assert.match(screenText(card(nodes, 'ledger-company-cash')), /实收\s*—.*实付\s*—.*收支净额\s*—/);
  assert.match(screenText(card(nodes, 'ledger-overview')), /当前月份明细未读全/);
  assert.ok(!nodes.some(node => ['chooseLedgerFundKind', 'findFundMovement'].includes(node.attrs?.bindtap)));
});
