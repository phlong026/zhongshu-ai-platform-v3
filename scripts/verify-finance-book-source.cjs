const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const Source = require('../miniprogram/pages/admin/finance-desk/book-source');
const customer = '9007199254740993', commission = '9007199254740995', book = '9007199254740997';
const first = '9007199254741001', second = '9007199254741003';
const event = (field, value) => ({ currentTarget: { dataset: { field } }, detail: { value: String(value) } });
const project = (value, extra = {}) => ({ scope: 'project:' + value, project_id: value, customer_id: customer, name: '工程 ' + value, ...extra });

function harness() {
  const state = { session: 1, sources: [{ id: customer, name: '原客户', phone: '13800000001', commission_id: commission }], posts: [], gets: [] };
  const http = {
    sessionGuard() { const session = state.session; return () => session === state.session; },
    requestGuard() { return this.sessionGuard(); },
    async get(url, query) { state.gets.push({ url, query }); if (state.read) return state.read(url, query); return { items: state.sources, hasMore: false }; },
    async post(url, body, headers) { state.posts.push(JSON.parse(JSON.stringify({ url, body, headers }))); return { id: book }; }
  };
  const page = { data: { workbenchBooks: [], wbForm: null }, options: {}, __financeReadEpoch: 1,
    setData(patch) { for (const [key, value] of Object.entries(patch)) { const parts = key.split('.'); let target = this.data; for (const part of parts.slice(0, -1)) target = target[part] ||= {}; target[parts.at(-1)] = value; } },
    loadPlatformFinance() {} };
  const module = { exports: {} }, api = { idemKey: prefix => prefix + '-fixed-key', receipts: async () => [] };
  const modules = {
    '../../../api/http': http, '../../../api/auth': { currentApiPost: () => ({ roleCode: 'finance' }) },
    '../../../utils/platform-finance': require('../miniprogram/utils/platform-finance'),
    '../../../utils/contract-stage-money': require('../miniprogram/utils/contract-stage-money'),
    '../../../utils/finance-workbench-view': require('../miniprogram/utils/finance-workbench-view'),
    '../../../utils/finance-date': require('../miniprogram/utils/finance-date'),
    '../../../utils/account': { localDate: () => '2026-11-28' },
    '../accounting/model': require('../miniprogram/pages/admin/accounting/model'), './book-source': Source,
    './allocation-candidates': require('../miniprogram/pages/admin/finance-desk/allocation-candidates')
  };
  vm.runInNewContext(fs.readFileSync('miniprogram/pages/admin/finance-desk/workbench.js', 'utf8'), {
    module, require: name => { if (!(name in modules)) throw Error('Unexpected dependency ' + name); return modules[name]; },
    wx: { showToast() {}, pageScrollTo() {} }, console
  });
  module.exports(page, api); const refreshWorkbench=page.loadWorkbench.bind(page);page.loadWorkbench = () => {}; page.loadFinanceProjects = () => {};
  return { page, state, http, refreshWorkbench };
}

test('new preliminary book requires its selected customer and submits the exact optional commission identity', async () => {
  const { page, state } = harness();
  await page.createFinanceBook(); page.wbInput(event('name', '设计前测量费'));
  await page.submitWorkbench(); assert.equal(state.posts.length, 0); assert.match(page.data.wbError, /来源客户/);
  page.pickBookSource(event('customerId', 0)); assert.equal(page.data.wbForm.customerId, customer);
  page.pickBookSource(event('commissionId', 1)); await page.submitWorkbench();
  assert.deepEqual(state.posts, [{ url: '/franchise/finance/workbench/books',
    body: { name: '设计前测量费', customerId: customer, commissionId: commission }, headers: { 'Idempotency-Key': 'book-fixed-key' } }]);
  assert.equal(page.data.wbForm, null);
});

test('known customer and commission stay locked and only their available original project is selectable', async () => {
  const { page, state } = harness(); page.data.bookScope = 'book:' + book;
  page.data.bookResult = { book: { id: book, name: '原前期账', customer_id: customer, commission_id: commission } };
  page.data.workbenchBooks = [project(first, { commission_id: commission }), project(second),
    project('9007199254741005', { customer_id: '77', commission_id: commission }),
    project('9007199254741007', { commission_id: commission, book_id: '88' }), { scope: 'company', name: '日常账' }];
  await page.linkFinanceBook();
  assert.deepEqual(state.gets[0].query, { customerId: customer });
  assert.deepEqual(page.data.wbForm.projectChoices.map(row => row.scope), ['project:' + first]);
  page.pickBookSource(event('commissionId', 0)); page.pickBookSource(event('customerId', 1));
  assert.equal(page.data.wbForm.commissionId, commission); assert.equal(page.data.wbForm.customerId, customer);
  await page.submitWorkbench();
  assert.equal(state.posts[0].url, '/franchise/finance/workbench/books/' + book + '/project/' + first);
  assert.deepEqual(state.posts[0].body, { customerId: customer, commissionId: commission });
});

test('legacy book fills its source in the existing link action and multiple customer projects require explicit selection', async () => {
  const { page, state } = harness(); page.data.bookScope = 'book:' + book;
  page.data.bookResult = { book: { id: book, name: '旧账' } };
  page.data.workbenchBooks = [project(first), project(second), project('99', { customer_id: '88' })];
  await page.linkFinanceBook(); page.pickBookSource(event('customerId', 0));
  assert.equal(page.data.wbForm.scope, ''); assert.equal(page.data.wbForm.projectChoices.length, 2);
  await page.submitWorkbench(); assert.equal(state.posts.length, 0); assert.match(page.data.wbError, /选择已有工程/);
  page.wbPick(event('scope', 1)); await page.submitWorkbench();
  assert.equal(state.posts[0].url, '/franchise/finance/workbench/books/' + book + '/project/' + second);
  assert.deepEqual(state.posts[0].body, { customerId: customer });
});

test('a late customer lookup cannot replace a newer search, reopened form, or hidden-page epoch', async () => {
  for (const transition of ['newer-search', 'reopened', 'hidden']) {
    const { page, state } = harness(), pending = [];
    state.read = () => new Promise(resolve => pending.push(resolve));
    const old = page.createFinanceBook();
    if (transition === 'hidden') { page.__financeReadEpoch++; page.__financeHidden = true; page.__financeHidden = false; }
    else {
      const current = transition === 'reopened' ? page.createFinanceBook() : page.searchBookSources();
      pending[1]({ items: [{ id: '88', name: '当前查询' }] }); await current;
    }
    const before = JSON.stringify(page.data.wbForm);
    pending[0]({ items: state.sources }); await old;
    assert.equal(JSON.stringify(page.data.wbForm), before, transition);
  }
});

test('customer lookup failure is retryable and changed work identity cannot submit its previous source', async () => {
  const { page, state } = harness(); state.read = () => { throw Error('网络中断'); };
  await page.createFinanceBook(); assert.equal(page.data.wbForm.sourceFailed, true);
  page.wbInput(event('name', '前期事项')); await page.submitWorkbench(); assert.equal(state.posts.length, 0);
  state.read = null; await page.searchBookSources(); page.pickBookSource(event('customerId', 0));
  state.session++; await page.submitWorkbench(); assert.equal(state.posts.length, 0); assert.match(page.data.wbError, /工作身份/);
});

test('returning from a hidden page restarts its pending source query and the same form can finish', async () => {
  for(const locked of [false,true])for(const settledWhileHidden of [false,true]){
    const { page, state, refreshWorkbench }=harness(),pending=[];let resolveBooks;
    page.data.bookScope='book:'+book;page.data.bookResult={book:{id:book,customer_id:customer}};
    state.read=url=>url.endsWith('/book-sources')?new Promise(resolve=>pending.push(resolve)):
      url.endsWith('/books')?new Promise(resolve=>resolveBooks=resolve):[];
    const original=locked?page.linkFinanceBook():page.createFinanceBook();
    page.__financeHidden=true;page.__financeReadEpoch++;
    if(settledWhileHidden){pending[0]({items:[{id:'77',name:'旧响应客户'}]});await original;}
    page.__financeHidden=false;
    // This is the existing onShow refresh, using the actual workbench implementation.
    const refresh=refreshWorkbench();assert.equal(pending.length,2);
    pending[1]({items:state.sources});await new Promise(resolve=>setImmediate(resolve));
    assert.equal(page.data.wbForm.sourceLoading,false);assert.equal(page.data.wbForm.sourceFailed,false);
    // A faster source response must still use the project list that finishes afterwards.
    resolveBooks([project(first)]);await refresh;
    if(!settledWhileHidden){pending[0]({items:[{id:'77',name:'旧响应客户'}]});await original;}
    assert.equal(page.data.wbForm.sourceOptions[0].id,customer);
    if(locked)assert.equal(page.data.wbForm.scope,'project:'+first);
    if(!locked){page.pickBookSource(event('customerId',0));page.wbInput(event('name','恢复后的前期账'));}
    await page.submitWorkbench();assert.equal(state.posts.length,1);assert.equal(page.data.wbForm,null);
  }
});

test('linked old book URL resolves its saved project and no longer offers a second link', async () => {
  const { page, state } = harness(); page.options.bookScope = 'book:' + book;
  state.read = url => url.endsWith('/books') ? [project(first)] : {
    book: { id: book, name: '原前期账', customer_id: customer, project_id: first }, entries: [],
    summary: { received_cents: '0', paid_cents: '0', committed_cents: '0' }, reimbursementIds: [], reimbursementBalanceComplete: true
  };
  await page.loadBookLedger();
  assert.equal(page.data.bookName, '原前期账'); assert.equal(page.data.canLinkBook, false);
  assert.match(page.data.bookExpensesUrl, new RegExp('id=' + first));
  await page.linkFinanceBook(); assert.equal(page.data.wbForm, null);
});

const { render } = require('./role-page-runtime.cjs');
const { summary, money } = require('../miniprogram/utils/finance-workbench-view');
const deskWxml = require('node:path').resolve(__dirname, '../miniprogram/pages/admin/finance-desk/index.wxml');
const flattenScreen = nodes => nodes.flatMap(node => [node, ...flattenScreen(node.children || [])]);
const screenText = node => flattenScreen([node]).map(x => x.text || '').join('').replace(/\s+/g, ' ').trim();
const card = (nodes, name) => {
  const node = nodes.find(x => (x.attrs?.class || '').split(/\s+/).includes(name));
  assert.ok(node, 'expected WXML section ' + name);
  return node;
};
const ledgerScreen = (fields = {}) => flattenScreen(render(deskWxml, {
  ready: true, view: 'book', platformApiMode: true, journeyEnabled: true, bookScope: 'project:' + first,
  journeyDeclaration: null, designReceiptForm: null, wbForm: null, registerType: '',
  bookResult: {}, bookFlowTab: 'cash', bookEntries: [], bookEmployeeRows: [], bookSummary: [],
  bookAccounting: null, bookAccountingUrl: '', bookStatus: '', bookEmployeeDetailsMissing: false,
  ledgerFundRows: [], ledgerFundHistory: [], ledgerFundPending: [], stats: [], ...fields
}));

test('财务对照 07：项目实际收付、应收应付及核算分别展示原账字段，登记与查看原单入口不变', () => {
  const facts = { received_cents: 320000, paid_cents: 516500, refunded_cents: 1000, expense_refunded_cents: 3000,
    receivable_cents: 14600, outstanding_cents: 21200 };
  const net = money(facts.received_cents + facts.expense_refunded_cents - facts.refunded_cents - facts.paid_cents);
  const url = '/pages/admin/accounting/index?projectId=' + first;
  const nodes = ledgerScreen({ bookSummary: summary(facts), bookNet: net, bookAccountingUrl: url,
    bookAccounting: { state: 'CURRENT', contractText: '¥4,820.00', costText: '6,032.00' },
    bookEntries: [{ key: 'ref-1', name: '前期定金原单', type: 'RECEIPT', date: '2026-12-01', sign: '+', amount: '320.00' }]
  });
  const cash = screenText(card(nodes, 'ledger-cash-summary'));
  const commitments = screenText(card(nodes, 'ledger-commitments'));
  const accounting = card(nodes, 'ledger-accounting');
  assert.ok(cash.includes('项目累计净收付') && cash.includes('¥' + net));
  assert.match(cash, /累计实收\s*¥3,200\.00.*累计实付\s*¥5,165\.00/);
  assert.doesNotMatch(cash, /利润|合同待收|项目待付|已确认成本/);
  assert.match(commitments, /合同待收\s*¥146\.00.*项目待付\s*¥212\.00/);
  assert.doesNotMatch(commitments, /累计实收|已确认成本/);
  assert.match(screenText(accounting), /项目核算.*已确认.*成本结构.*有效合同额\s*¥4,820\.00.*已确认成本\s*¥6,032\.00/);
  assert.equal(accounting.attrs.bindtap, 'go');
  assert.equal(accounting.attrs['data-url'], url);
  assert.ok(nodes.some(node => node.attrs?.bindtap === 'openLedgerSpending'));
  assert.ok(nodes.some(node => node.attrs?.bindtap === 'openLedgerReceipt'));
  assert.ok(nodes.some(node => node.attrs?.bindtap === 'openBookEntry' && node.attrs['data-key'] === 'ref-1'));
});

test('财务对照 07：未关联正式合同时不把未知待收当零，不丢失原定金抵扣或前期账入口', () => {
  const facts = summary({ received_cents: 30000, paid_cents: 0, receivable_cents: 0, outstanding_cents: 27000 });
  const nodes = ledgerScreen({ bookSummary: facts, bookNet: '300.00', bookDepositStage: '7771', bookFlowTab: 'employee',
    bookAccountingUrl: '/pages/admin/accounting/index?projectId=' + first,
    bookAccounting: { state: 'STALE', contractUnlinked: true, engineeringAgreedText: '—',
      contractNotice: '未关联正式合同，收据归属或状态待核，请财务核对工程登记和原收据。', contractText: '—', costText: '533.00' }
  });
  const text = screenText(card(nodes, 'ledger-commitments'));
  assert.match(text, /工程约定待收\s*—.*项目待付\s*¥270\.00.*未关联正式合同/);
  assert.doesNotMatch(text, /合同待收|¥0\.00/);
  assert.ok(nodes.some(node => node.attrs?.bindtap === 'openReceiptAllocation' && node.attrs['data-id'] === '7771'));
  const early = ledgerScreen({ bookScope: 'book:' + book, canLinkBook: true, bookSummary: facts, bookNet: '300.00' });
  assert.match(screenText(card(early, 'ledger-cash-summary')), /账本累计净收付/);
  assert.ok(early.some(node => node.attrs?.bindtap === 'linkFinanceBook'));
  assert.ok(!early.some(node => (node.attrs?.class || '').split(/\s+/).includes('ledger-accounting')));
});
